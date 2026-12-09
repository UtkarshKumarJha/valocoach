#!/usr/bin/env node
/**
 * Crawls extra competitive matches for the win-chance model (ml/winprob) into data/train_pool (gitignored: real names/PUUIDs).
 * Kept apart from the labeler pool on purpose: the labeler's index (data/label_pool/candidates.jsonl) is close to
 * Node's 512 MB string limit, and these matches need no labeling candidates.
 * Starts from the labeler's frontier, snowballs through every player met, skips matches either pool already has.
 * One 10-match list call at a time through the shared Henrik token bucket (about 2-3 calls a minute on a basic key),
 * so a backend running at the same time shares the budget.
 *
 * Usage: node scripts/crawl_training_matches.js [targetNewMatches=10000]   Stop any time (kill/Ctrl-C): progress is saved.
 */
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const ROOT = path.resolve(__dirname, '..');
require(path.join(ROOT, 'backend/node_modules/dotenv')).config({ path: path.join(ROOT, 'backend/.env') });
const api = require(path.join(ROOT, 'backend/src/services/valorantApiService'));
const { globalTokenBucket, LIST_CALL_COST } = require(path.join(ROOT, 'backend/src/services/ingestionQueue'));
const { normalizeV4Match } = require(path.join(ROOT, 'backend/src/adapters/v4PayloadAdapter'));
const { isSupportedQueue } = require(path.join(ROOT, 'backend/src/config/telemetryConfig'));

const LABEL_POOL = path.join(ROOT, 'data/label_pool');
const POOL = path.join(ROOT, 'data/train_pool');
const MATCH_DIR = path.join(POOL, 'matches');
const STATE_FILE = path.join(POOL, 'state.json');
const FRONTIER_CAP = 20000;
const MAX_ERRORS_IN_A_ROW = 20;
const OUTAGE_WAIT_MS = 10 * 60 * 1000;
const target = Number(process.argv[2]) || 10000;

fs.mkdirSync(MATCH_DIR, { recursive: true });
const keyOf = e => (e.puuid || e.riotId || '').toLowerCase();
const state = fs.existsSync(STATE_FILE)
  ? JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'))
  : (() => {
    const lp = JSON.parse(fs.readFileSync(path.join(LABEL_POOL, 'state.json'), 'utf8'));
    return { frontier: lp.frontier.filter(keyOf), crawled: { ...lp.crawled }, added: 0, calls: 0 };
  })();
const have = new Set([...fs.readdirSync(path.join(LABEL_POOL, 'matches')), ...fs.readdirSync(MATCH_DIR)].map(f => f.split('.')[0]));
const queued = new Set(state.frontier.map(keyOf));
const save = () => fs.writeFileSync(STATE_FILE, JSON.stringify(state));

async function crawlOnce() {
  const acct = state.frontier.splice(Math.floor(Math.random() * state.frontier.length), 1)[0];
  const k = keyOf(acct);
  queued.delete(k);
  state.crawled[k] = Date.now();
  await globalTokenBucket.acquire(LIST_CALL_COST);
  state.calls++;
  let res;
  try {
    res = acct.puuid
      ? await api.fetchPlayerMatchesByPuuidV4(acct.region, acct.puuid, 0, 10, 'pc', 'competitive')
      : await api.fetchPlayerMatchesV4(acct.region, ...acct.riotId.split('#'), 0, 10, 'pc', 'competitive');
  } catch (err) {
    const status = err.response?.status;
    if (status === 429) {
      await globalTokenBucket.handle429(err.response?.headers?.['retry-after'] || 30);
      delete state.crawled[k];
      state.frontier.push(acct);
      queued.add(k);
      return { error: false };
    }
    return { error: status !== 404, status };
  }
  let added = 0;
  for (const raw of res?.data || []) {
    const id = raw?.metadata?.match_id;
    if (!id || have.has(id) || !isSupportedQueue(raw).supported) continue;
    let match;
    try {
      match = normalizeV4Match(raw, acct.puuid || acct.riotId);
    } catch {
      continue;
    }
    const rec = { source: 'train_crawl', region: raw.metadata.region || acct.region, fetchedAt: new Date().toISOString(), match };
    fs.writeFileSync(path.join(MATCH_DIR, `${id}.json.gz`), zlib.gzipSync(JSON.stringify(rec)));
    have.add(id);
    added++;
    for (const p of match.all_players || []) {
      const pk = (p.puuid || '').toLowerCase();
      if (!pk || state.crawled[pk] || queued.has(pk) || state.frontier.length >= FRONTIER_CAP) continue;
      state.frontier.push({ puuid: p.puuid, region: rec.region, source: 'snowball', tier: p.tier || 'Unranked' });
      queued.add(pk);
    }
  }
  state.added += added;
  return { error: false, added };
}

(async () => {
  console.log(`Training crawl: ${state.added} added so far, target ${target}, frontier ${state.frontier.length}, ${have.size} matches known`);
  let errorsInARow = 0;
  while (state.added < target && state.frontier.length) {
    const r = await crawlOnce();
    save();
    errorsInARow = r.error ? errorsInARow + 1 : 0;
    if (r.status === 401 || r.status === 403) {
      console.error(`Stopping: Henrik refused the key (HTTP ${r.status}). Check HENRIK_API_KEY.`);
      process.exit(1);
    }
    if (errorsInARow >= MAX_ERRORS_IN_A_ROW) {
      // timeouts and 5xx: Henrik or the network is down for a while; wait instead of giving up overnight
      console.error(`${new Date().toISOString()} ${MAX_ERRORS_IN_A_ROW} failed calls in a row; waiting ${OUTAGE_WAIT_MS / 60000} min`);
      await new Promise(res => setTimeout(res, OUTAGE_WAIT_MS));
      errorsInARow = 0;
    }
    if (r.added !== undefined) console.log(`${new Date().toISOString()} +${r.added}  total ${state.added}/${target}  calls ${state.calls}  frontier ${state.frontier.length}`);
  }
  console.log(state.frontier.length ? 'Target reached.' : 'Frontier empty.');
})();
