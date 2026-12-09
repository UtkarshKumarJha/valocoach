/**
 * Label Pool: background crawler + stratified round server for the dev Round Labeler.
 *
 * Variety: crawls Henrik v4 match lists for seed accounts (owner, friends, pros) and snowballs through
 * every player met (owner's teammates, opponents, their opponents...). The next account to crawl is the
 * one whose source and rank band are least represented, so labels spread across ranks, roles and maps.
 *
 * Supply follows demand: the crawler only runs while someone has asked for a round in the last
 * ACTIVE_WINDOW_MS, one list call (10 full matches) at a time through the shared token bucket.
 * Never runs inside a request. Everything lives under data/label_pool (gitignored: real names/PUUIDs).
 */

const fs = require('fs');
const crypto = require('crypto');
const path = require('path');
const valorantApiService = require('./valorantApiService');
const { globalTokenBucket, LIST_CALL_COST } = require('./ingestionQueue');
const { normalizeV4Match } = require('../adapters/v4PayloadAdapter');
const { isSupportedQueue, getTierBand } = require('../config/telemetryConfig');
const { getCandidateSituations, buildRadarSnapshot, getLabels } = require('./devTelemetryService');
const { groupKillsByRound, getSideForRound } = require('./situationDetectors');

const POOL_DIR = path.resolve(__dirname, '..', '..', '..', 'data', 'label_pool');
const MATCH_DIR = path.join(POOL_DIR, 'matches');
const STATE_FILE = path.join(POOL_DIR, 'state.json');
const INDEX_FILE = path.join(POOL_DIR, 'candidates.jsonl');
const STORE_CACHE_FILE = path.resolve(__dirname, '..', '..', 'data', 'store_cache.json');
// Turning points and throws from the win-chance model (ml/winprob/swings.py); absent until that script has run
const WINPROB_FLAGS_FILE = path.resolve(__dirname, '..', '..', '..', 'ml', 'data', 'winprob', 'flags.jsonl');
const WINPROB_TAGS = { throw: 'ROUND_THROW', turning_point: 'TURNING_POINT' };

const CRAWL_COST = LIST_CALL_COST;     // token units per list call (see ingestionQueue)
const MIN_CRAWL_GAP_MS = 20 * 1000;    // at most ~3 list calls/min, leaving budget for real user syncs
const ACTIVE_WINDOW_MS = 10 * 60 * 1000;
const LEASE_MS = 10 * 60 * 1000;       // a served round is held for its rater so friends don't get duplicates
const MAX_POOL_MATCHES = 5000;
const FRONTIER_CAP = 8000;
const SEED_RECRAWL_MS = 24 * 60 * 60 * 1000; // seeds (pros, friends) get re-crawled daily for new games
const SOURCES = ['owner', 'friend', 'pro', 'teammate', 'leaderboard', 'snowball'];
const DEFAULT_REGION = process.env.LABEL_POOL_REGION || 'ap';

let state = null;        // { seeds, frontier, crawled, matchSources, lastError, lastFetchAt }
let candidateById = new Map();
let candidates = null;   // [{ id, sid, matchId, puuid, riotId, bucket, category, tag, role, side, map, rankBand, source, round }]
let labeledIds = null;   // Set of candidate ids already labeled
let bucketLabelCounts = null;
let matchLabelCounts = null;
const leases = new Map();
let lastActivityAt = 0;
let crawling = false;
let lastCrawlAt = 0;
const matchCache = new Map();

const keyOf = e => (e.puuid || e.riotId || '').toLowerCase();

function ensureDirs() {
  fs.mkdirSync(MATCH_DIR, { recursive: true });
}

function saveState() {
  ensureDirs();
  fs.writeFileSync(STATE_FILE, JSON.stringify(state), 'utf8');
}

function readMatch(matchId) {
  if (matchCache.has(matchId)) return matchCache.get(matchId);
  const file = path.join(MATCH_DIR, `${matchId}.json`);
  if (!fs.existsSync(file)) return null;
  const rec = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (matchCache.size > 50) matchCache.delete(matchCache.keys().next().value);
  matchCache.set(matchId, rec);
  return rec;
}

function refreshLabelIndex() {
  labeledIds = new Set();
  bucketLabelCounts = {};
  matchLabelCounts = {};
  for (const l of getLabels()) {
    if (!l.candidate_id) continue;
    labeledIds.add(l.candidate_id);
    const c = candidateById.get(l.candidate_id);
    if (c) {
      bucketLabelCounts[c.bucket] = (bucketLabelCounts[c.bucket] || 0) + 1;
      matchLabelCounts[c.matchId] = (matchLabelCounts[c.matchId] || 0) + 1;
    }
  }
}

/** Adds a player met in a match to the frontier (deduped, capped; snowball entries are dropped first). */
function addToFrontier(entry) {
  const k = keyOf(entry);
  if (!k || state.crawled[k] || state.frontier.some(f => keyOf(f) === k)) return;
  state.frontier.push(entry);
  if (state.frontier.length > FRONTIER_CAP) {
    const idx = state.frontier.findIndex(f => f.source === 'snowball');
    state.frontier.splice(idx >= 0 ? idx : 0, 1);
  }
}

/** Builds labeling candidates for all 10 players of a match and appends the new ones to the index. */
function indexMatch(rec, keep = () => true) {
  const m = rec.match;
  const lines = [];
  for (const p of m.all_players || []) {
    const riotId = `${p.name}#${p.tag}`;
    let data;
    try {
      data = getCandidateSituations({ matchData: m, matchId: m.matchId, playerRiotId: riotId });
    } catch {
      continue;
    }
    if (data.subject.toLowerCase() !== riotId.toLowerCase()) continue;
    for (const s of data.situations) {
      if (!keep(s)) continue;
      const c = {
        id: crypto.createHash('sha1').update(`${m.matchId}|${p.puuid}|${s.id}`).digest('hex').slice(0, 16), // opaque: no PUUID reaches the browser
        sid: s.id,
        matchId: m.matchId,
        puuid: p.puuid,
        riotId,
        bucket: s.category === 'flagged' ? s.detector_tag : s.category.toUpperCase(),
        category: s.category,
        tag: s.detector_tag || null,
        role: data.role || 'Unknown',
        side: s.side,
        map: m.map,
        rankBand: getTierBand(p.tier) || 'Unranked',
        source: rec.source,
        round: s.round
      };
      if (candidateById.has(c.id)) continue;
      candidates.push(c);
      candidateById.set(c.id, c);
      lines.push(JSON.stringify(c));
    }
  }
  if (lines.length) fs.appendFileSync(INDEX_FILE, lines.join('\n') + '\n', 'utf8');
}

/** Stores one normalized match in the pool and grows the frontier from its players. */
function addMatch(normalized, source, region, fetchedFor) {
  const matchId = normalized.matchId;
  if (!matchId || state.matchSources[matchId]) return false;
  const rec = { source, region, fetchedFor, fetchedAt: new Date().toISOString(), match: normalized };
  ensureDirs();
  fs.writeFileSync(path.join(MATCH_DIR, `${matchId}.json`), JSON.stringify(rec), 'utf8');
  state.matchSources[matchId] = source;
  indexMatch(rec);

  const ownerTeam = source === 'owner'
    ? (normalized.all_players || []).find(p => p.puuid === normalized.player_puuid)?.team
    : null;
  for (const p of normalized.all_players || []) {
    if (!p.puuid || p.puuid === normalized.player_puuid) continue;
    const s = ownerTeam && p.team === ownerTeam ? 'teammate' : 'snowball';
    addToFrontier({ puuid: p.puuid, region, source: s, tier: p.tier || 'Unranked', addedAt: Date.now() });
  }
  return true;
}

/** Imports the owner's already-synced matches (zero API cost) on first run. */
function bootstrapFromStoreCache() {
  if (!fs.existsSync(STORE_CACHE_FILE)) return;
  try {
    const cache = JSON.parse(fs.readFileSync(STORE_CACHE_FILE, 'utf8'));
    for (const [riotId, list] of Object.entries(cache.matches || {})) {
      const region = cache.players?.[riotId]?.region || DEFAULT_REGION;
      for (const m of Object.values(list || {})) {
        if (isSupportedQueue(m).supported) addMatch(m, 'owner', region, riotId);
      }
    }
  } catch (err) {
    console.warn('[labelPool] Could not import store cache:', err.message);
  }
}

// Parses line by line from the raw bytes: the index passed 500 MB, and Node cannot hold a string over ~512 MB.
function readJsonLines(file) {
  const buf = fs.readFileSync(file);
  const out = [];
  for (let start = 0; start < buf.length;) {
    let end = buf.indexOf(10, start);
    if (end === -1) end = buf.length;
    const line = buf.toString('utf8', start, end).trim();
    if (line) out.push(JSON.parse(line));
    start = end + 1;
  }
  return out;
}

function init() {
  if (state) return;
  ensureDirs();
  state = fs.existsSync(STATE_FILE)
    ? JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'))
    : { seeds: [], frontier: [], crawled: {}, matchSources: {}, lastError: null, lastFetchAt: null };
  candidates = fs.existsSync(INDEX_FILE) ? readJsonLines(INDEX_FILE) : [];
  candidateById = new Map(candidates.map(c => [c.id, c]));
  loadWinprobFlags();
  if (Object.keys(state.matchSources).length === 0) {
    bootstrapFromStoreCache();
    saveState();
  }
  backfillExtended();
  refreshLabelIndex();
}

/**
 * Adds the win-chance model's flags as labeling candidates. Kept out of the index file: rebuilt from flags.jsonl on
 * every start (ids are stable, so labels keep matching). Name, role, rank and map come from an indexed candidate of
 * the same player in the same match; flags whose player has none are skipped.
 */
function loadWinprobFlags() {
  if (!fs.existsSync(WINPROB_FLAGS_FILE)) return;
  const flags = readJsonLines(WINPROB_FLAGS_FILE);
  const ref = new Map(flags.map(f => [`${f.matchId}|${f.subject_puuid}`, null]));
  for (const c of candidates) {
    const k = `${c.matchId}|${c.puuid}`;
    if (ref.get(k) === null) ref.set(k, c);
  }
  for (const f of flags) {
    const r = ref.get(`${f.matchId}|${f.subject_puuid}`);
    const tag = WINPROB_TAGS[f.kind];
    if (!r || !tag) continue;
    const c = {
      id: crypto.createHash('sha1').update(`winprob|${f.matchId}|${f.subject_puuid}|${f.kind}|${f.t_ms}`).digest('hex').slice(0, 16),
      sid: `winprob_${f.kind}_${Math.floor(f.t_ms)}`,
      matchId: f.matchId, puuid: f.subject_puuid, riotId: r.riotId,
      bucket: tag, category: 'flagged', tag,
      role: r.role, side: null, map: r.map, rankBand: r.rankBand, source: r.source, round: f.round,
      winprob: f
    };
    if (candidateById.has(c.id)) continue;
    candidates.push(c);
    candidateById.set(c.id, c);
  }
}

/** The situation a winprob flag stands for, shaped like a detector situation so the card is built the same way. */
function winprobSituation(c, m) {
  const f = c.winprob;
  const sec = f.t_ms / 1000;
  const mmss = x => `${Math.floor(x / 60)}:${String(Math.floor(x % 60)).padStart(2, '0')}`;
  const pct = x => `${Math.round(x * 100)}%`;
  const throwFlag = f.kind === 'throw';
  return {
    polarity: throwFlag ? 'flaw' : 'positive',
    agent: (m.all_players || []).find(p => p.puuid === c.puuid)?.character || 'Unknown',
    elapsed: mmss(sec),
    elapsedSec: Number(sec.toFixed(1)),
    clockDisplay: `${mmss(sec)} elapsed (${mmss(Math.max(0, 100 - sec))} on-clock)`,
    evidence: {
      'their team, just before': pct(f.team_before),
      'their team, just after': pct(f.team_after),
      [throwFlag ? 'their team, best this round' : 'their team, worst this round']: pct(f.team_peak),
      model: 'win chance D (players alive, time, spike, money, map, positions, zones)'
    }
  };
}

// Bump when any detector or the agent-role table changes: every pooled match is re-indexed once and
// only candidates not already in the index are added (ids are stable, so existing labels keep matching)
const EXTENDED_INDEX_VERSION = 3; // 2: man-advantage counts revives; 3: Miks/Hush/Veto roles fixed

/** One-time pass per version: adds candidates that newer detectors or role fixes produce for pooled matches. */
function backfillExtended() {
  if (state.extendedIndexVersion === EXTENDED_INDEX_VERSION) return;
  const files = fs.readdirSync(MATCH_DIR).filter(f => f.endsWith('.json'));
  const before = candidates.length;
  console.log(`[labelPool] Re-checking ${files.length} pooled matches for new rounds to label (one time)...`);
  for (const f of files) {
    try {
      indexMatch(JSON.parse(fs.readFileSync(path.join(MATCH_DIR, f), 'utf8')));
    } catch (err) {
      console.warn(`[labelPool] Skipped ${f}: ${err.message}`);
    }
  }
  state.extendedIndexVersion = EXTENDED_INDEX_VERSION;
  saveState();
  console.log(`[labelPool] Added ${candidates.length - before} rounds to label.`);
}

/** Picks the next account: least-represented source first, then least-represented rank band. */
function pickNextAccount() {
  const now = Date.now();
  const dueSeeds = state.seeds.filter(s => now - (state.crawled[keyOf(s)] || 0) > SEED_RECRAWL_MS);
  const pool = [...dueSeeds, ...state.frontier];
  if (!pool.length) return null;

  const roundsBySource = {};
  const roundsByBand = {};
  for (const c of candidates) {
    roundsBySource[c.source] = (roundsBySource[c.source] || 0) + 1;
    roundsByBand[c.rankBand] = (roundsByBand[c.rankBand] || 0) + 1;
  }
  const sourceOrder = SOURCES.filter(s => pool.some(e => e.source === s))
    .sort((a, b) => (roundsBySource[a] || 0) - (roundsBySource[b] || 0));
  const fromSource = pool.filter(e => e.source === sourceOrder[0]);
  const band = e => getTierBand(e.tier) || 'Unranked';
  fromSource.sort((a, b) => (roundsByBand[band(a)] || 0) - (roundsByBand[band(b)] || 0));
  return fromSource[0];
}

async function fetchMatchList(acct) {
  if (acct.puuid) return valorantApiService.fetchPlayerMatchesByPuuidV4(acct.region, acct.puuid, 0, 10);
  const [name, tag] = acct.riotId.split('#');
  return valorantApiService.fetchPlayerMatchesV4(acct.region, name, tag, 0, 10);
}

/** One crawl step: fetch 10 recent matches of the next account and add the supported ones. */
async function crawlOnce() {
  const acct = pickNextAccount();
  if (!acct) {
    state.lastError = 'Nothing to crawl: add a seed account';
    return;
  }
  const k = keyOf(acct);
  state.frontier = state.frontier.filter(f => keyOf(f) !== k);
  state.crawled[k] = Date.now();

  await globalTokenBucket.acquire(CRAWL_COST);
  let res;
  try {
    res = await fetchMatchList(acct);
  } catch (err) {
    const status = err.response?.status;
    if (status === 429) {
      await globalTokenBucket.handle429(err.response?.headers?.['retry-after'] || 30);
      delete state.crawled[k];
      state.frontier.push(acct); // retry later
    }
    state.lastError = `Fetch failed${status ? ` (HTTP ${status})` : ''} for a ${acct.source} account`;
    return;
  }

  let added = 0;
  let skipped = 0;
  for (const raw of res?.data || []) {
    if (!raw?.metadata) continue;
    if (!isSupportedQueue(raw).supported) { skipped++; continue; }
    try {
      const normalized = normalizeV4Match(raw, acct.puuid || acct.riotId);
      if (addMatch(normalized, acct.source, raw.metadata.region || acct.region, k)) added++;
    } catch {
      skipped++;
    }
  }
  state.lastFetchAt = new Date().toISOString();
  state.lastError = null;
  state.lastResult = { source: acct.source, added, skipped };
}

/** Starts the background loop if someone is labeling. Safe to call on every request. */
function ensureCrawler() {
  if (crawling || process.env.LABEL_POOL_CRAWL === 'off') return;
  crawling = true;
  (async () => {
    try {
      while (Date.now() - lastActivityAt < ACTIVE_WINDOW_MS && Object.keys(state.matchSources).length < MAX_POOL_MATCHES) {
        const wait = MIN_CRAWL_GAP_MS - (Date.now() - lastCrawlAt);
        if (wait > 0) await new Promise(r => setTimeout(r, wait));
        lastCrawlAt = Date.now();
        await crawlOnce();
        saveState();
      }
    } catch (err) {
      state.lastError = 'Crawler stopped unexpectedly';
      console.error('[labelPool] crawler error:', err.message);
    } finally {
      crawling = false;
    }
  })();
}

function addSeed({ riotId, region, source }) {
  init();
  if (!/^[^#]{1,32}#[^#]{1,8}$/.test(riotId || '')) throw new Error('Riot ID must look like Name#Tag');
  if (!['owner', 'friend', 'pro'].includes(source)) throw new Error('source must be owner, friend or pro');
  const r = String(region || DEFAULT_REGION).toLowerCase();
  if (!['ap', 'eu', 'na', 'kr', 'latam', 'br'].includes(r)) throw new Error('region must be ap, eu, na, kr, latam or br');
  const entry = { riotId: riotId.trim(), region: r, source };
  if (!state.seeds.some(s => keyOf(s) === keyOf(entry))) state.seeds.push(entry);
  saveState();
  return state.seeds;
}

// Strips names/PUUIDs: labelers see agents and teams only.
function anonymizeSnapshot(snap) {
  if (!snap) return null;
  const strip = p => ({
    character: p.character, team: p.team, location: p.location, view_radians: p.view_radians,
    isSubject: p.isSubject, isKiller: p.isKiller, isVictim: p.isVictim, isAlly: p.isAlly
  });
  const agentOf = name => snap.allPlayers.find(p => p.name === name)?.character || 'Unknown';
  return {
    map: snap.map,
    allPlayers: snap.allPlayers.map(strip),
    combatDistanceMeters: snap.combatDistanceMeters,
    minAllyDistanceMeters: snap.minAllyDistanceMeters,
    killer: { agent: agentOf(snap.killer?.name), team: snap.killer?.team, weapon: snap.killer?.weapon, weaponType: snap.killer?.weaponType },
    victim: { agent: agentOf(snap.victim?.name), team: snap.victim?.team, location: snap.victim?.location }
  };
}

// Evidence fields like killer/victim/allyVictim hold Riot IDs: show the agent instead.
function anonymizeEvidence(evidence, m) {
  const agentById = new Map((m.all_players || []).map(p => [`${p.name}#${p.tag}`.toLowerCase(), p.character]));
  const out = {};
  for (const [k, v] of Object.entries(evidence || {})) {
    out[k] = typeof v === 'string' && agentById.has(v.toLowerCase()) ? agentById.get(v.toLowerCase()) : v;
  }
  return out;
}

/** Full card for the UI: the situation plus every kill of that round as a scrubbable timeline. */
function hydrate(c) {
  const rec = readMatch(c.matchId);
  if (!rec) return null;
  const m = rec.match;
  const s = c.winprob
    ? winprobSituation(c, m)
    : getCandidateSituations({ matchData: m, matchId: m.matchId, playerRiotId: c.riotId }).situations.find(x => x.id === c.sid);
  if (!s) return null;

  const roundKills = groupKillsByRound(m.kill_events || []).get(c.round) || [];
  const r = (m.rounds || []).find((x, i) => (x.round_num || i + 1) === c.round) || {};
  const plantMs = (r.plant_events || [])[0]?.round_time_in_ms ?? null;
  const agentByPuuid = new Map((m.all_players || []).map(p => [p.puuid, p.character]));
  const subjectTeam = (m.all_players || []).find(p => p.puuid === c.puuid)?.team;

  // Once the spike is down it is part of every later moment's snapshot (kills, plant, defuse)
  const plantLoc = r.plant_events?.[0]?.location || null;
  const kills = roundKills.map(k => {
    const postPlant = plantMs != null && Number(k.kill_time_in_round || 0) >= plantMs;
    return {
      kind: 'kill',
      timeMs: Number(k.kill_time_in_round || 0),
      postPlant,
      assists: (k.assistants || []).map(a => agentByPuuid.get(a?.puuid)).filter(Boolean),
      snapshot: { ...anonymizeSnapshot(buildRadarSnapshot(k, m, c.riotId, c.puuid)), spike: postPlant ? plantLoc : null }
    };
  });
  // Situation ids end in the kill's index (borderline/unflagged) or its floored ms (flagged): pin the exact kill
  const idxMatch = c.sid.match(/_(?:borderline|unflagged|unflagged_frag)_(\d+)$/);
  const msMatch = c.sid.match(/_(\d+)$/);
  let focusKill = idxMatch ? Number(idxMatch[1]) : kills.findIndex(t => Math.floor(t.timeMs) === Number(msMatch?.[1]));
  if (focusKill < 0 || focusKill >= kills.length) {
    focusKill = Math.max(0, kills.findIndex(t => Math.abs(t.timeMs / 1000 - s.elapsedSec) < 0.05));
  }
  if (kills[focusKill]) kills[focusKill].focus = true;

  // Plant / defuse moments: v4 records a full position snapshot for them too. About a third of pooled
  // matches (all owner matches) lack it, so the map and the spike are always drawn; players only when known.
  const spikeEvents = [['plant', r.plant_events], ['defuse', r.defuse_events]].flatMap(([kind, evs]) => (evs || []).map(ev => ({
    kind,
    timeMs: Number(ev.round_time_in_ms || 0),
    postPlant: kind === 'defuse',
    site: ev.site || null,
    snapshot: {
      map: m.map,
      spike: plantLoc || ev.location || null,
      allPlayers: (ev.player_locations || []).map(pl => ({
        character: agentByPuuid.get(pl.player_puuid) || 'Unknown',
        team: pl.player_team,
        location: pl.location,
        view_radians: pl.view_radians,
        isSubject: pl.player_puuid === c.puuid,
        isAlly: pl.player_team === subjectTeam
      }))
    }
  })));
  const timeline = [...kills, ...spikeEvents].sort((a, b) => a.timeMs - b.timeMs);
  const focusIndex = Math.max(0, timeline.findIndex(t => t.focus));

  // Utility is only recorded as whole-match totals per player (no positions, no per-round counts)
  const rounds = (m.rounds || []).length || 1;
  const utility = (m.all_players || []).filter(p => p.ability_casts).map(p => {
    const total = Object.values(p.ability_casts).reduce((a, v) => a + (Number(v) || 0), 0);
    return { agent: p.character, isAlly: p.team === subjectTeam, isSubject: p.puuid === c.puuid, total, perRound: Number((total / rounds).toFixed(1)) };
  });

  // Score going into this round, from the judged player's side (this round's result stays hidden)
  const before = (m.rounds || []).filter((x, i) => (x.round_num || i + 1) < c.round && x.winning_team);
  const score = subjectTeam ? {
    us: before.filter(x => x.winning_team === subjectTeam).length,
    them: before.filter(x => x.winning_team !== subjectTeam).length
  } : null;

  // What each player bought this round (buy phase; pickups later in the round are not recorded)
  const teamByPuuid = new Map((m.all_players || []).map(p => [p.puuid, p.team]));
  const buys = (r.player_stats || []).filter(ps => ps.economy?.loadout_value != null).map(ps => ({
    agent: agentByPuuid.get(ps.player_puuid) || 'Unknown',
    isAlly: teamByPuuid.get(ps.player_puuid) === subjectTeam,
    isSubject: ps.player_puuid === c.puuid,
    weapon: ps.economy.weapon?.name || null,
    armor: ps.economy.armor?.name || null,
    loadout: Number(ps.economy.loadout_value) || 0,
    credits: ps.economy.remaining != null ? Number(ps.economy.remaining) : null
  }));

  return {
    candidate_id: c.id,
    matchId: c.matchId,
    category: c.category,
    detector_tag: c.tag,
    polarity: s.polarity,
    map: m.map,
    round: c.round,
    side: c.side || getSideForRound(subjectTeam, c.round),
    agent: s.agent,
    role: c.role,
    rank_band: c.rankBand,
    source: c.source,
    elapsed: s.elapsed,
    clockDisplay: s.clockDisplay,
    plantTimeMs: plantMs,
    // Where the spike sits once planted, so every post-plant moment can show it (not just the plant frame)
    spike: r.plant_events?.[0]?.location ? { location: r.plant_events[0].location, site: r.plant_events[0].site || null } : null,
    evidence: anonymizeEvidence(s.evidence, m),
    timeline,
    focusIndex,
    utility: utility.length ? utility : null,
    score,
    buys: buys.length ? buys : null
  };
}

/**
 * Next round for a rater. Bucket (detector tag / UNFLAGGED / BORDERLINE) with the fewest labels first,
 * so rare detectors get labeled too; within it, the match with the fewest labels; random among ties.
 */
function nextRound({ rater, focus }) {
  init();
  lastActivityAt = Date.now();
  ensureCrawler();

  const now = Date.now();
  const leased = id => {
    const l = leases.get(id);
    return l && now - l.at < LEASE_MS && l.rater !== rater;
  };
  let avail = candidates.filter(c => !labeledIds.has(c.id) && !leased(c.id));
  if (focus) avail = avail.filter(c => c.bucket === focus);
  if (!avail.length) return null;

  const byBucket = {};
  for (const c of avail) (byBucket[c.bucket] = byBucket[c.bucket] || []).push(c);
  const buckets = Object.keys(byBucket);
  const minB = Math.min(...buckets.map(b => bucketLabelCounts[b] || 0));
  const bucketChoices = buckets.filter(b => (bucketLabelCounts[b] || 0) === minB);
  const inBucket = byBucket[bucketChoices[Math.floor(Math.random() * bucketChoices.length)]];
  const minM = Math.min(...inBucket.map(c => matchLabelCounts[c.matchId] || 0));
  const choices = inBucket.filter(c => (matchLabelCounts[c.matchId] || 0) === minM);

  for (let tries = 0; tries < 5 && choices.length; tries++) {
    const i = Math.floor(Math.random() * choices.length);
    const card = hydrate(choices[i]);
    if (card) {
      leases.set(card.candidate_id, { rater, at: now });
      return card;
    }
    choices.splice(i, 1);
  }
  return null;
}

/** Call after a verdict is saved so the same round is never served again. */
/** Full card for one candidate id (for LLM opinions), or null. */
function cardById(candidateId) {
  init();
  const c = candidateById.get(candidateId);
  return c ? hydrate(c) : null;
}

function markLabeled(candidateId) {
  init();
  if (!candidateId || labeledIds.has(candidateId)) return;
  labeledIds.add(candidateId);
  leases.delete(candidateId);
  const c = candidateById.get(candidateId);
  if (c) {
    bucketLabelCounts[c.bucket] = (bucketLabelCounts[c.bucket] || 0) + 1;
    matchLabelCounts[c.matchId] = (matchLabelCounts[c.matchId] || 0) + 1;
  }
}

function countBy(list, key) {
  const out = {};
  for (const x of list) out[x[key]] = (out[x[key]] || 0) + 1;
  return out;
}

function getStatus() {
  init();
  const labels = getLabels().filter(l => l.candidate_id);
  const unlabeled = candidates.filter(c => !labeledIds.has(c.id));
  return {
    crawler: {
      running: crawling,
      active: Date.now() - lastActivityAt < ACTIVE_WINDOW_MS,
      lastFetchAt: state.lastFetchAt,
      lastResult: state.lastResult || null,
      lastError: state.lastError,
      frontierBySource: countBy(state.frontier, 'source'),
      seeds: state.seeds
    },
    pool: {
      matches: Object.keys(state.matchSources).length,
      matchesBySource: countBy(Object.entries(state.matchSources).map(([, s]) => ({ s })), 's'),
      roundsReady: unlabeled.length,
      readyByBucket: countBy(unlabeled, 'bucket'),
      readyByRankBand: countBy(unlabeled, 'rankBand')
    },
    labels: {
      total: labels.length,
      byRater: countBy(labels, 'rater'),
      byBucket: bucketLabelCounts,
      unsure: labels.filter(l => l.human_label === 'UNSURE').length
    }
  };
}

/** Bulk-add accounts (e.g. a scraped player list) to the frontier; returns how many were new. */
function addAccounts(entries, source) {
  init();
  const before = state.frontier.length;
  for (const e of entries) addToFrontier({ riotId: e.riotId, region: e.region || DEFAULT_REGION, source, tier: e.tier || 'Unranked', addedAt: Date.now() });
  saveState();
  return state.frontier.length - before;
}

/** Rebuild the labeled-set after labels arrive from Mongo (no-op before the pool is loaded). */
function refreshLabels() {
  if (candidates) refreshLabelIndex();
}

module.exports = { init, addAccounts, refreshLabels, nextRound, cardById, markLabeled, addSeed, getStatus, ensureCrawler, _internals: { addMatch, pickNextAccount, readJsonLines } };
