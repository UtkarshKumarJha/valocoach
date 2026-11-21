/**
 * Extended situation detectors (label-pool only).
 *
 * These run in the Round labeler so humans can check them. They are NOT counted in the player report
 * (habitAggregator) until labels show they are accurate and each has an opportunity definition.
 * Every rule uses only fields Henrik v4 fills in: kill order/time/positions, alive players' view angles,
 * kill weapon, per-round buy (loadout_value, remaining, weapon, armor) and plant/defuse events.
 * Not usable: the victim's view angle (always missing), per-round utility and damage (always empty).
 */

const { FEATURE_VERSION } = require('../config/telemetryConfig');
const { calculateDistance, wrapAngleToPi, getEventClockDisplay } = require('./situationDetectors');

const EXTENDED_TAGS = {
  THREW_ADVANTAGE: 'flaw',
  FED_OFF_TEAMMATE: 'flaw',
  CHASED_AFTER_KILL: 'flaw',
  STAYED_AFTER_KILL: 'flaw',
  BUNCHED_DEATH: 'flaw',
  SWING_INTO_TWO: 'flaw',
  SWING_INTO_OP: 'flaw',
  WRONG_RANGE: 'flaw',
  DIED_TO_ECO: 'flaw',
  NO_ARMOR_WITH_CREDITS: 'flaw',
  FAILED_SAVE: 'flaw',
  SAT_ON_SPIKE: 'flaw',
  DIED_ON_DEFUSE: 'flaw',
  RETAKE_TRICKLE: 'flaw',
  ECO_HERO: 'positive',
  DEFUSE_DENIED_KILL: 'positive',
  RETAKE_TOGETHER_KILL: 'positive',
  EXIT_FRAG: 'info'
};

const T = {
  TRADE_MS: 5000,           // same window as the core trade detectors
  ADVANTAGE: 2,             // "up in numbers" = at least 2 more alive (up by 1 fired on 23% of kills)
  FEED_MS: 3000,
  FEED_NEAR_M: 15,
  AFTER_KILL_MS: 6000,
  STAYED_M: 3,
  CHASED_M: 8,
  BUNCHED_MS: 2000,
  BUNCHED_M: 5,
  WATCH_DEG: 10,            // an enemy "is looking at you" when their view is within 10 degrees of you
  WATCH_RANGE_M: 25,        // (20 deg / 30 m fired on a third of all kills: enemies near a fight face it)
  OP_RANGE_M: 20,
  FULL_BUY: 3900,
  ECO_BUY: 2000,
  GUN_BUY: 2900,
  SPARE_CREDITS: 1000,
  SPIKE_NEAR_M: 3,
  SAT_SPIKE_M: 5,
  RETAKE_NEAR_M: 15,
  LAST_DEFUSE_MS: 38000,    // 45 s spike minus a 7 s full defuse
  LAST_PLANT_MS: 97000      // 100 s round minus a 4 s plant (rounded up)
};

// Range a bought gun loses at: [min metres, max metres]
const RANGE_LIMITS = {
  Bucky: [0, 12], Judge: [0, 12], Shorty: [0, 8],
  Stinger: [0, 25], Spectre: [0, 25],
  Operator: [6, Infinity]
};

// Metres between two positions; Infinity when either is missing, so a missing position never passes a "near" check
const distM = (a, b) => { const d = calculateDistance(a, b); return d == null ? Infinity : d / 100; };
const round1 = x => Number(x.toFixed(1));
const deg = rad => round1(rad * (180 / Math.PI));

/** True when the side `loserSide` can no longer win the round at `timeMs` (spike or round clock). */
function sideHasLost(loserSide, timeMs, plantTimeMs) {
  if (loserSide === 'defense') return plantTimeMs != null && timeMs >= plantTimeMs + T.LAST_DEFUSE_MS;
  if (loserSide === 'attack') return (plantTimeMs == null || timeMs < plantTimeMs) && timeMs >= T.LAST_PLANT_MS;
  return false;
}

function detectExtendedSituations({
  matchId, roundNum, side, role, team,
  killEvents = [], playerStats = [], plantEvents = [],
  playerPuuid, playerRiotId, teamSize = 5
}) {
  const out = [];
  if (!team || (side !== 'attack' && side !== 'defense')) return out;
  const idLower = (playerRiotId || '').toLowerCase().trim();
  const isMe = (pu, name) => Boolean((playerPuuid && pu === playerPuuid) || (name && name.toLowerCase() === idLower));
  const enemySide = side === 'attack' ? 'defense' : 'attack';
  const kills = killEvents;
  const plant = plantEvents[0] || null;
  const plantTimeMs = plant?.round_time_in_ms ?? null;
  const spikeLoc = plant?.location || null;
  const econ = new Map(playerStats.map(ps => [ps.player_puuid, ps.economy || {}]));
  const loadout = puuid => (econ.has(puuid) ? Number(econ.get(puuid).loadout_value || 0) : null);
  const timeOf = k => Number(k.kill_time_in_round || 0);
  // Survivors at the kill (the adapter appends the victim to the snapshot)
  const alive = k => (k.player_locations_on_kill || []).filter(p => p.player_puuid !== k.victim_puuid && !p.isVictim && p.location);
  const aliveBefore = (i, t) => teamSize - kills.slice(0, i).filter(k => k.victim_team === t).length;

  const push = (tag, k, evidence) => out.push({
    matchId, round: roundNum, side, role, tag,
    polarity: EXTENDED_TAGS[tag],
    killTimeMs: timeOf(k),
    evidence: { elapsedSec: round1(timeOf(k) / 1000), ...evidence },
    clockDisplay: getEventClockDisplay(timeOf(k), plantTimeMs),
    feature_version: FEATURE_VERSION
  });

  kills.forEach((k, i) => {
    const t = timeOf(k);
    const postPlant = plantTimeMs != null && t >= plantTimeMs;
    const killerSnap = (k.player_locations_on_kill || []).find(p => p.player_puuid === k.killer_puuid);
    const duelM = distM(killerSnap?.location, k.victim_death_location);
    const duelDistM = Number.isFinite(duelM) ? duelM : null;

    // ---------- the subject died ----------
    if (isMe(k.victim_puuid, k.victim_display_name)) {
      const deathLoc = k.victim_death_location;
      const mates = alive(k).filter(p => p.player_team === team);
      const enemies = alive(k).filter(p => p.player_team !== team);
      const mateDists = mates.map(p => distM(p.location, deathLoc)).filter(Number.isFinite);
      const nearestMateM = mateDists.length ? Math.min(...mateDists) : null;
      const traded = kills.slice(i + 1).some(n => timeOf(n) - t <= T.TRADE_MS && n.victim_puuid === k.killer_puuid && n.killer_team === team);

      // Count who is really there (snapshot + the subject): death counts miss Clove/Sage revives
      const mine = enemies.length || mates.length ? mates.length + 1 : aliveBefore(i, team);
      const theirs = enemies.length || mates.length ? enemies.length : aliveBefore(i, k.killer_team);
      if (mine - theirs >= T.ADVANTAGE && !traded) push('THREW_ADVANTAGE', k, { alive: `${mine}v${theirs}`, traded: false });

      const fed = kills.slice(0, i).reverse().find(p => t - timeOf(p) <= T.FEED_MS && p.killer_puuid === k.killer_puuid &&
        p.victim_team === team && distM(p.victim_death_location, deathLoc) <= T.FEED_NEAR_M);
      if (fed) push('FED_OFF_TEAMMATE', k, { secondsAfterTeammate: round1((t - timeOf(fed)) / 1000), metresFromTeammate: round1(distM(fed.victim_death_location, deathLoc)) });

      const myKill = kills.slice(0, i).reverse().find(p => isMe(p.killer_puuid, p.killer_display_name) && t - timeOf(p) <= T.AFTER_KILL_MS);
      const mySnapAtKill = myKill && (myKill.player_locations_on_kill || []).find(p => isMe(p.player_puuid, p.player_display_name));
      if (mySnapAtKill?.location && deathLoc) {
        const movedM = distM(mySnapAtKill.location, deathLoc);
        const ev = { secondsAfterOwnKill: round1((t - timeOf(myKill)) / 1000), metresMoved: round1(movedM) };
        if (movedM <= T.STAYED_M) push('STAYED_AFTER_KILL', k, ev);
        else if (movedM >= T.CHASED_M) push('CHASED_AFTER_KILL', k, ev);
      }

      const bunched = kills.find(p => p !== k && p.victim_team === team && Math.abs(timeOf(p) - t) <= T.BUNCHED_MS &&
        distM(p.victim_death_location, deathLoc) <= T.BUNCHED_M);
      if (bunched) push('BUNCHED_DEATH', k, { metresApart: round1(distM(bunched.victim_death_location, deathLoc)), secondsApart: round1(Math.abs(timeOf(bunched) - t) / 1000) });

      const watching = enemies.filter(e => {
        if (e.view_radians == null) return false;
        if (distM(e.location, deathLoc) > T.WATCH_RANGE_M) return false;
        const bearing = Math.atan2(deathLoc.y - e.location.y, deathLoc.x - e.location.x);
        return deg(wrapAngleToPi(bearing - e.view_radians)) <= T.WATCH_DEG;
      });
      if (watching.length >= 2) push('SWING_INTO_TWO', k, { enemiesLookingAtYou: watching.length });

      if (k.damage_weapon_name === 'Operator' && duelDistM != null && duelDistM >= T.OP_RANGE_M) push('SWING_INTO_OP', k, { distanceMeters: round1(duelDistM) });

      const myEco = econ.get(playerPuuid) || {};
      const myGun = myEco.weapon?.name;
      const limits = RANGE_LIMITS[myGun];
      if (limits && duelDistM != null && (duelDistM < limits[0] || duelDistM > limits[1])) {
        push('WRONG_RANGE', k, { boughtWeapon: myGun, distanceMeters: round1(duelDistM) });
      }

      const myLoadout = loadout(playerPuuid);
      const killerLoadout = loadout(k.killer_puuid);
      if (myLoadout >= T.FULL_BUY && killerLoadout != null && killerLoadout <= T.ECO_BUY) {
        push('DIED_TO_ECO', k, { yourLoadout: myLoadout, killerLoadout });
      }

      const armorName = myEco.armor?.name || null;
      if ((!armorName || /light/i.test(armorName)) && Number(myEco.remaining || 0) >= T.SPARE_CREDITS && myLoadout >= T.GUN_BUY) {
        push('NO_ARMOR_WITH_CREDITS', k, { armor: armorName || 'none', creditsLeft: Number(myEco.remaining) });
      }

      if (sideHasLost(side, t, plantTimeMs) && myLoadout >= T.FULL_BUY) {
        push('FAILED_SAVE', k, { yourLoadout: myLoadout, reason: side === 'defense' ? 'too late to defuse' : 'too late to plant' });
      }

      if (postPlant && spikeLoc) {
        const toSpikeM = distM(spikeLoc, deathLoc);
        if (side === 'attack' && toSpikeM <= T.SAT_SPIKE_M) push('SAT_ON_SPIKE', k, { metresFromSpike: round1(toSpikeM) });
        if (side === 'defense' && toSpikeM <= T.SPIKE_NEAR_M) push('DIED_ON_DEFUSE', k, { metresFromSpike: round1(toSpikeM) });
        else if (side === 'defense' && nearestMateM != null && nearestMateM > T.RETAKE_NEAR_M) {
          push('RETAKE_TRICKLE', k, { nearestTeammateMeters: round1(nearestMateM), teammatesAlive: mates.length });
        }
      }
    }

    // ---------- the subject got the kill ----------
    // (spike explosions and falls are recorded as the victim killing themselves: not a kill)
    if (isMe(k.killer_puuid, k.killer_display_name) && k.killer_puuid !== k.victim_puuid) {
      const myLoadout = loadout(playerPuuid);
      const victimLoadout = loadout(k.victim_puuid);
      if (myLoadout != null && myLoadout <= T.ECO_BUY && victimLoadout >= T.FULL_BUY) push('ECO_HERO', k, { yourLoadout: myLoadout, victimLoadout });

      if (sideHasLost(enemySide, t, plantTimeMs)) push('EXIT_FRAG', k, { reason: enemySide === 'defense' ? 'too late to defuse' : 'too late to plant' });

      if (postPlant && spikeLoc && side === 'attack' && distM(spikeLoc, k.victim_death_location) <= T.SPIKE_NEAR_M) {
        push('DEFUSE_DENIED_KILL', k, { metresFromSpike: round1(distM(spikeLoc, k.victim_death_location)) });
      }

      if (postPlant && side === 'defense' && killerSnap?.location) {
        const mateDists = alive(k).filter(p => p.player_team === team && !isMe(p.player_puuid, p.player_display_name))
          .map(p => distM(p.location, killerSnap.location)).filter(Number.isFinite);
        if (mateDists.length && Math.min(...mateDists) <= T.RETAKE_NEAR_M) {
          push('RETAKE_TOGETHER_KILL', k, { nearestTeammateMeters: round1(Math.min(...mateDists)) });
        }
      }
    }
  });

  return out;
}

module.exports = { detectExtendedSituations, EXTENDED_TAGS, sideHasLost, THRESHOLDS: T };
