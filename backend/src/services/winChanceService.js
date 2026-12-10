/**
 * Round win chance (model D from ml/winprob, trees in config/winprob_model.json) and the two moments it finds:
 *   costliest death   the player died, their team lost a round it led at 80%+, and no death of theirs cost more
 *   biggest swing kill the same kill seen from the killer's side: their team came back from 20% or less and won
 * A port of ml/winprob/build_dataset.py round_rows, baseline.py d_features and swings.py; the parity test
 * (tests/winChance.test.js) holds it to the Python features and chances.
 */
const MODEL = require('../config/winprob_model.json');

const SPIKE_MS = 45000;
const ISOLATED_UNITS = 2000;
const COLLAPSE_AT = 0.8;
const QUEUES = new Set(['competitive', 'premier', 'unrated']);

const side = (team, rnd) => ((team === 'Red') === (rnd <= 12 || (rnd > 24 && rnd % 2 === 1)) ? 'att' : 'def');

function nearestZone(x, y, c) {
  if (!c) return 0;
  let best = Infinity, zone = 0;
  for (let i = 0; i < c.xy.length; i++) {
    const d = Math.hypot(x - c.xy[i][0], y - c.xy[i][1]);
    if (d < best) { best = d; zone = c.zone[i]; }
  }
  return zone;
}

const mean = a => (a.length ? a.reduce((s, v) => s + v, 0) / a.length : NaN);
const minOr = a => (a.length ? Math.min(...a) : NaN);

/** The 46 model-D inputs for one moment. slots: 10 x [alive, has_pos, x, y, view_sin, view_cos, loadout]. */
function features(mapName, slots, sc) {
  const alive = slots.map(s => s[0] > 0);
  const ok = slots.map(s => s[0] > 0 && s[1] > 0);
  const planted = sc[1] > 0;
  const loadout = slots.map((s, i) => (alive[i] && s[6] != null && !Number.isNaN(s[6]) ? s[6] : 0));
  const sum = (a, from) => a.slice(from, from + 5).reduce((s, v) => s + v, 0);
  const mapOneHot = new Array(MODEL.n_map_slots).fill(0);
  mapOneHot[MODEL.maps[mapName]] = 1;
  const base = [sum(alive.map(Number), 0), sum(alive.map(Number), 5), sc[0] / 1000, planted ? 1 : 0, sc[2] / 1000,
    sum(loadout, 0), sum(loadout, 5), ...mapOneHot];

  // Nearest alive teammate and enemy for each positioned player (Infinity when there is none)
  const mate = new Array(10).fill(Infinity), enemy = new Array(10).fill(Infinity);
  for (let i = 0; i < 10; i++) {
    if (!ok[i]) continue;
    for (let j = 0; j < 10; j++) {
      if (j === i || !ok[j]) continue;
      const d = Math.hypot(slots[i][2] - slots[j][2], slots[i][3] - slots[j][3]);
      if ((i < 5) === (j < 5)) mate[i] = Math.min(mate[i], d); else enemy[i] = Math.min(enemy[i], d);
    }
  }
  const isolated = ok.map((o, i) => o && mate[i] > ISOLATED_UNITS);
  const finite = (a, from) => a.slice(from, from + 5).filter(Number.isFinite);
  // Python takes a plain min here, so one player with no enemy in sight makes the feature missing
  const closestEnemy = enemy.every(Number.isFinite) ? Math.min(...enemy) : NaN;
  const spike = slots.map((s, i) => (ok[i] && planted ? Math.hypot(s[2] - sc[3], s[3] - sc[4]) : NaN));
  const notNaN = a => a.filter(v => !Number.isNaN(v));
  const position = [sum(isolated.map(Number), 0), sum(isolated.map(Number), 5), closestEnemy,
    mean(finite(mate, 0)), mean(finite(mate, 5)), mean(notNaN(spike.slice(0, 5))), minOr(notNaN(spike.slice(5)))];

  const callouts = MODEL.callouts[mapName];
  const zone = slots.map(s => (s[1] > 0 ? nearestZone(s[2], s[3], callouts) : 0));
  const counts = [];
  for (const from of [0, 5]) {
    for (let z = 1; z < MODEL.n_zones; z++) counts.push(zone.slice(from, from + 5).filter((v, k) => v === z && ok[from + k]).length);
  }
  const plantZone = new Array(MODEL.n_zones).fill(0);
  plantZone[planted ? nearestZone(sc[3], sc[4], callouts) : 0] = 1;
  return [...base, ...position, ...counts, ...plantZone];
}

/** Chance the attacking side wins, from model D's trees (xgboost compares float32 values; so does this). */
function attackChance(x) {
  let margin = MODEL.base_margin;
  for (const t of MODEL.trees) {
    let n = 0;
    while (t.left[n] !== -1) {
      const v = x[t.feature[n]];
      n = v == null || Number.isNaN(v) ? (t.default_left[n] ? t.left[n] : t.right[n])
        : Math.fround(v) < t.cond[n] ? t.left[n] : t.right[n];
    }
    margin += t.cond[n];
  }
  return 1 / (1 + Math.exp(-margin));
}

/** Kill moments of one round, as build_dataset.round_rows builds them: slots, scalars, killer/victim slot. */
function* roundMoments(m, r, kills, order, slot) {
  const rn = r.round_num;
  const loadout = new Array(10).fill(NaN);
  for (const s of r.player_stats || []) {
    if (slot.has(s.player_puuid)) loadout[slot.get(s.player_puuid)] = s.economy?.loadout_value || NaN;
  }
  const plant = (r.plant_events || [])[0] || null;
  const plantT = plant ? plant.plant_time_in_round : null;
  const defuseT = (r.defuse_events || []).find(d => d.defuse_time_in_round != null)?.defuse_time_in_round;
  const overT = defuseT != null ? defuseT : plantT != null ? plantT + SPIKE_MS : Infinity;

  const events = kills.map(k => [k.kill_time_in_round, 1, k]);
  if (plant) events.push([plantT, 0, plant]);
  events.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const dead = new Set();
  for (const [t, isKill, e] of events) {
    if (t > overT) break; // kills after a defuse or detonation are post-round
    let killer = -1, victim = -1, locs;
    if (isKill) {
      if (!slot.has(e.victim_puuid)) continue;
      // shortcut: a revived player counts as alive again only once they kill or die (same as the Python builder)
      dead.delete(e.killer_puuid);
      dead.add(e.victim_puuid);
      killer = slot.has(e.killer_puuid) ? slot.get(e.killer_puuid) : -1;
      victim = slot.get(e.victim_puuid);
      locs = e.player_locations_on_kill || [];
    } else {
      locs = e.player_locations || [];
    }
    const planted = plantT != null && plantT <= t;
    const alive = order.map(p => !dead.has(p));
    if (!alive.slice(5).some(Boolean) || (!alive.slice(0, 5).some(Boolean) && !planted)) break; // decided by elimination
    const slots = alive.map((a, i) => [a ? 1 : 0, 0, 0, 0, 0, 0, loadout[i]]);
    for (const loc of locs) {
      const i = slot.get(loc.player_puuid);
      if (i === undefined || !loc.location) continue;
      const v = loc.view_radians || 0;
      slots[i].splice(1, 5, 1, loc.location.x, loc.location.y, Math.sin(v), Math.cos(v));
    }
    const sc = [t, planted ? 1 : 0, planted ? t - plantT : 0, planted ? plant.location.x : 0, planted ? plant.location.y : 0, rn];
    if (isKill) yield { t, slots, sc, killer, victim, kill: e };
  }
}

/**
 * The deciding kill of every collapse round in one match (one per round at most):
 * { round, t, victim_puuid, killer_puuid (null unless an enemy got it), victim_team: {before, after, peak}, kill }
 */
function decidingKills(m) {
  if (!QUEUES.has(m.queue) || (m.all_players || []).length !== 10 || !(m.map in MODEL.maps)) return [];
  const kills = new Map();
  for (const k of m.kill_events || []) kills.set(k.round, [...(kills.get(k.round) || []), k]);
  const out = [];
  for (const r of m.rounds || []) {
    if (!r.winning_team || r.end_type === 'Surrendered') continue;
    const rn = r.round_num;
    const roster = new Map(m.all_players.map(p => [p.puuid, p]));
    const order = [...roster.keys()].sort((a, b) =>
      (side(roster.get(a).team, rn) !== 'att') - (side(roster.get(b).team, rn) !== 'att') || (a < b ? -1 : a > b ? 1 : 0));
    if (order.filter(p => side(roster.get(p).team, rn) === 'att').length !== 5) continue;
    const slot = new Map(order.map((p, i) => [p, i]));
    const attWon = side(r.winning_team, rn) === 'att';

    const moments = [];
    for (const mo of roundMoments(m, r, kills.get(rn) || [], order, slot)) {
      if (mo.victim < 0) continue;
      const after = attackChance(features(m.map, mo.slots, mo.sc));
      const revived = mo.slots.map((s, i) => (i === mo.victim ? [1, ...s.slice(1)] : s));
      const before = attackChance(features(m.map, revived, mo.sc));
      const victimAtt = mo.victim < 5;
      const vBefore = victimAtt ? before : 1 - before, vAfter = victimAtt ? after : 1 - after;
      moments.push({ mo, vBefore, vAfter, victimWon: victimAtt === attWon });
    }
    // The losing team's best moment this round: a collapse round if it reached COLLAPSE_AT
    const loserPeak = Math.max(-Infinity, ...moments.flatMap(x => (x.victimWon ? [1 - x.vBefore, 1 - x.vAfter] : [x.vBefore, x.vAfter])));
    if (loserPeak < COLLAPSE_AT) continue;
    let best = null;
    for (const x of moments) {
      if (x.victimWon || x.vBefore < 0.5) continue;
      if (!best || x.vBefore - x.vAfter > best.vBefore - best.vAfter) best = x;
    }
    if (!best) continue;
    const { mo } = best;
    const enemyKill = mo.killer >= 0 && (mo.killer < 5) !== (mo.victim < 5);
    out.push({ round: rn, t: mo.t, victim_puuid: order[mo.victim], killer_puuid: enemyKill ? order[mo.killer] : null,
      victim_team: { before: best.vBefore, after: best.vAfter, peak: loserPeak }, kill: mo.kill });
  }
  return out;
}

// Matches never change once played: remember each match's deciding kills
const cache = new Map();
const CACHE_MAX = 2000;
function decidingKillsCached(m) {
  if (!m.matchId) return decidingKills(m);
  if (!cache.has(m.matchId)) {
    if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value);
    cache.set(m.matchId, decidingKills(m));
  }
  return cache.get(m.matchId);
}

module.exports = { features, attackChance, decidingKills: decidingKillsCached, _internals: { decidingKills, side } };
