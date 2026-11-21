// Extended (labeler-only) detectors: one firing case and one quiet case per tag, on hand-built rounds.
const { detectExtendedSituations, sideHasLost } = require('../src/services/extendedDetectors');

// Positions are in game units (100 per metre). Subject "me" is on Blue.
const P = (id, team, x, y, view = null) => ({ player_puuid: id, player_display_name: `${id}#t`, player_team: team, location: { x, y }, view_radians: view });
const K = (ms, killer, kTeam, victim, vTeam, at, snap = [], weapon = 'Vandal') => ({
  round: 1, kill_time_in_round: ms,
  killer_puuid: killer, killer_display_name: `${killer}#t`, killer_team: kTeam,
  victim_puuid: victim, victim_display_name: `${victim}#t`, victim_team: vTeam,
  victim_death_location: at, damage_weapon_name: weapon, player_locations_on_kill: snap
});
const eco = (id, loadout, extra = {}) => ({ player_puuid: id, economy: { loadout_value: loadout, remaining: 0, armor: { name: 'Heavy Armor' }, weapon: { name: 'Vandal' }, ...extra } });
const run = (killEvents, opts = {}) => detectExtendedSituations({
  matchId: 'm', roundNum: 1, side: 'attack', role: 'Duelist', team: 'Blue',
  playerPuuid: 'me', playerRiotId: 'me#t', killEvents, ...opts
}).map(s => s.tag);

describe('extended detectors', () => {
  test('THREW_ADVANTAGE: died untraded while up 2+ (5v3); quiet at 5v4 or when traded', () => {
    const ks = [K(10000, 'b2', 'Blue', 'r1', 'Red', { x: 0, y: 0 }), K(20000, 'r2', 'Red', 'me', 'Blue', { x: 0, y: 0 })];
    expect(run(ks)).not.toContain('THREW_ADVANTAGE'); // 5v4 is not enough
    const two = [K(9000, 'b3', 'Blue', 'r3', 'Red', { x: 0, y: 0 }), ...ks];
    expect(run(two)).toContain('THREW_ADVANTAGE'); // 5v3
    expect(run([...two, K(22000, 'b4', 'Blue', 'r2', 'Red', { x: 0, y: 0 })])).not.toContain('THREW_ADVANTAGE');
  });

  test('THREW_ADVANTAGE counts who is really alive, so a revived enemy (Clove ult) is not "dead"', () => {
    // By deaths it looks 3v1; the snapshot at the kill shows 2 enemies (one came back) -> only up by one
    const deaths = [K(1000, 'r1', 'Red', 'b4', 'Blue', { x: 0, y: 0 }), K(2000, 'r1', 'Red', 'b5', 'Blue', { x: 0, y: 0 }),
      K(3000, 'b2', 'Blue', 'r2', 'Red', { x: 0, y: 0 }), K(4000, 'b2', 'Blue', 'r3', 'Red', { x: 0, y: 0 }), K(5000, 'b2', 'Blue', 'r1', 'Red', { x: 0, y: 0 }),
      K(5500, 'b3', 'Blue', 'r4', 'Red', { x: 0, y: 0 })];
    const snap = [P('b2', 'Blue', 0, 0), P('b3', 'Blue', 0, 0), P('r1', 'Red', 0, 0), P('r5', 'Red', 0, 0), { ...P('me', 'Blue', 0, 0), isVictim: true }];
    const death = K(9000, 'r1', 'Red', 'me', 'Blue', { x: 0, y: 0 }, snap);
    expect(run([...deaths, death])).not.toContain('THREW_ADVANTAGE');
    const snap3v1 = snap.filter(p => p.player_puuid !== 'r5');
    expect(run([...deaths, K(9000, 'r1', 'Red', 'me', 'Blue', { x: 0, y: 0 }, snap3v1)])).toContain('THREW_ADVANTAGE');
  });

  test('FED_OFF_TEAMMATE: same killer, teammate died 2 s earlier and 5 m away; quiet after 4 s', () => {
    const mate = K(10000, 'r1', 'Red', 'b2', 'Blue', { x: 0, y: 0 });
    expect(run([mate, K(12000, 'r1', 'Red', 'me', 'Blue', { x: 500, y: 0 })])).toContain('FED_OFF_TEAMMATE');
    expect(run([mate, K(14000, 'r1', 'Red', 'me', 'Blue', { x: 500, y: 0 })])).not.toContain('FED_OFF_TEAMMATE');
  });

  test('STAYED_AFTER_KILL vs CHASED_AFTER_KILL from how far the subject moved after their kill', () => {
    const mine = K(10000, 'me', 'Blue', 'r1', 'Red', { x: 0, y: 500 }, [P('me', 'Blue', 0, 0)]);
    expect(run([mine, K(13000, 'r2', 'Red', 'me', 'Blue', { x: 100, y: 0 })])).toContain('STAYED_AFTER_KILL');
    const chased = run([mine, K(13000, 'r2', 'Red', 'me', 'Blue', { x: 1000, y: 0 })]);
    expect(chased).toContain('CHASED_AFTER_KILL');
    expect(chased).not.toContain('STAYED_AFTER_KILL');
  });

  test('BUNCHED_DEATH: teammate died 1 s apart and 3 m away to a different enemy', () => {
    const ks = [K(10000, 'r1', 'Red', 'b2', 'Blue', { x: 0, y: 0 }), K(11000, 'r2', 'Red', 'me', 'Blue', { x: 300, y: 0 })];
    expect(run(ks)).toContain('BUNCHED_DEATH');
    expect(run([ks[0], K(11000, 'r2', 'Red', 'me', 'Blue', { x: 3000, y: 0 })])).not.toContain('BUNCHED_DEATH');
  });

  test('SWING_INTO_TWO: two enemies within 30 m looking at the subject; quiet when one looks away', () => {
    const at = { x: 0, y: 0 };
    const twoWatching = [P('r1', 'Red', 1000, 0, Math.PI), P('r2', 'Red', 0, 1000, -Math.PI / 2)];
    expect(run([K(20000, 'r1', 'Red', 'me', 'Blue', at, twoWatching)])).toContain('SWING_INTO_TWO');
    const oneAway = [P('r1', 'Red', 1000, 0, Math.PI), P('r2', 'Red', 0, 1000, Math.PI / 2)];
    expect(run([K(20000, 'r1', 'Red', 'me', 'Blue', at, oneAway)])).not.toContain('SWING_INTO_TWO');
  });

  test('SWING_INTO_OP: Operator kill from 25 m, not from 10 m', () => {
    const op = d => [K(20000, 'r1', 'Red', 'me', 'Blue', { x: 0, y: 0 }, [P('r1', 'Red', d, 0)], 'Operator')];
    expect(run(op(2500))).toContain('SWING_INTO_OP');
    expect(run(op(1000))).not.toContain('SWING_INTO_OP');
  });

  test('WRONG_RANGE: bought a Spectre and died at 30 m; fine at 10 m', () => {
    const stats = [eco('me', 2950, { weapon: { name: 'Spectre' } })];
    const at = d => [K(20000, 'r1', 'Red', 'me', 'Blue', { x: 0, y: 0 }, [P('r1', 'Red', d, 0)])];
    expect(run(at(3000), { playerStats: stats })).toContain('WRONG_RANGE');
    expect(run(at(1000), { playerStats: stats })).not.toContain('WRONG_RANGE');
  });

  test('DIED_TO_ECO and ECO_HERO from both loadouts', () => {
    const death = [K(20000, 'r1', 'Red', 'me', 'Blue', { x: 0, y: 0 })];
    expect(run(death, { playerStats: [eco('me', 4700), eco('r1', 1200)] })).toContain('DIED_TO_ECO');
    expect(run(death, { playerStats: [eco('me', 4700), eco('r1', 4500)] })).not.toContain('DIED_TO_ECO');
    const kill = [K(20000, 'me', 'Blue', 'r1', 'Red', { x: 0, y: 0 })];
    expect(run(kill, { playerStats: [eco('me', 800), eco('r1', 4700)] })).toContain('ECO_HERO');
    expect(run(kill, { playerStats: [eco('me', 3900), eco('r1', 4700)] })).not.toContain('ECO_HERO');
  });

  test('NO_ARMOR_WITH_CREDITS: gun bought, no armor, 1500 left; quiet with heavy armor', () => {
    const death = [K(20000, 'r1', 'Red', 'me', 'Blue', { x: 0, y: 0 })];
    expect(run(death, { playerStats: [eco('me', 3000, { armor: null, remaining: 1500 })] })).toContain('NO_ARMOR_WITH_CREDITS');
    expect(run(death, { playerStats: [eco('me', 3000, { remaining: 1500 })] })).not.toContain('NO_ARMOR_WITH_CREDITS');
  });

  test('round decided: defenders lose 38 s after the plant, attackers at 97 s with no plant', () => {
    expect(sideHasLost('defense', 78000, 40000)).toBe(true);
    expect(sideHasLost('defense', 70000, 40000)).toBe(false);
    expect(sideHasLost('attack', 97000, null)).toBe(true);
    expect(sideHasLost('attack', 97000, 60000)).toBe(false);
  });

  test('FAILED_SAVE (defender died with a rifle after the defuse was impossible) and EXIT_FRAG (attacker kill then)', () => {
    const plantEvents = [{ round_time_in_ms: 40000, location: { x: 0, y: 0 } }];
    const lateDeath = [K(80000, 'r1', 'Red', 'me', 'Blue', { x: 9000, y: 0 })];
    expect(run(lateDeath, { side: 'defense', plantEvents, playerStats: [eco('me', 4700)] })).toContain('FAILED_SAVE');
    const earlyDeath = [K(60000, 'r1', 'Red', 'me', 'Blue', { x: 9000, y: 0 })];
    expect(run(earlyDeath, { side: 'defense', plantEvents, playerStats: [eco('me', 4700)] })).not.toContain('FAILED_SAVE');
    expect(run([K(80000, 'me', 'Blue', 'r1', 'Red', { x: 9000, y: 0 })], { plantEvents })).toContain('EXIT_FRAG');
  });

  test('spike tags: SAT_ON_SPIKE, DIED_ON_DEFUSE, DEFUSE_DENIED_KILL', () => {
    const plantEvents = [{ round_time_in_ms: 40000, location: { x: 0, y: 0 } }];
    expect(run([K(50000, 'r1', 'Red', 'me', 'Blue', { x: 300, y: 0 })], { plantEvents })).toContain('SAT_ON_SPIKE');
    const onDefuse = run([K(50000, 'r1', 'Red', 'me', 'Blue', { x: 100, y: 0 }, [P('b2', 'Blue', 5000, 0)])], { side: 'defense', plantEvents });
    expect(onDefuse).toContain('DIED_ON_DEFUSE');
    expect(onDefuse).not.toContain('RETAKE_TRICKLE');
    expect(run([K(50000, 'me', 'Blue', 'r1', 'Red', { x: 200, y: 0 })], { plantEvents })).toContain('DEFUSE_DENIED_KILL');
    expect(run([K(30000, 'me', 'Blue', 'r1', 'Red', { x: 200, y: 0 })], { plantEvents })).not.toContain('DEFUSE_DENIED_KILL');
  });

  test('RETAKE_TRICKLE vs RETAKE_TOGETHER_KILL from the nearest living teammate', () => {
    const plantEvents = [{ round_time_in_ms: 40000, location: { x: 0, y: 0 } }];
    const death = mateX => [K(50000, 'r1', 'Red', 'me', 'Blue', { x: 5000, y: 0 }, [P('b2', 'Blue', mateX, 0)])];
    expect(run(death(8000), { side: 'defense', plantEvents })).toContain('RETAKE_TRICKLE');
    expect(run(death(5500), { side: 'defense', plantEvents })).not.toContain('RETAKE_TRICKLE');
    const kill = [K(50000, 'me', 'Blue', 'r1', 'Red', { x: 2000, y: 0 }, [P('me', 'Blue', 5000, 0), P('b2', 'Blue', 5500, 0)])];
    expect(run(kill, { side: 'defense', plantEvents })).toContain('RETAKE_TOGETHER_KILL');
  });

  test('missing positions never pass a "near" check', () => {
    const ks = [K(10000, 'r1', 'Red', 'b2', 'Blue', null), K(11000, 'r1', 'Red', 'me', 'Blue', null)];
    const tags = run(ks, { side: 'defense', plantEvents: [{ round_time_in_ms: 5000, location: { x: 0, y: 0 } }] });
    for (const t of ['FED_OFF_TEAMMATE', 'BUNCHED_DEATH', 'DIED_ON_DEFUSE', 'SAT_ON_SPIKE', 'STAYED_AFTER_KILL', 'CHASED_AFTER_KILL']) expect(tags).not.toContain(t);
  });

  test('a spike explosion (recorded as killing yourself) is never a kill', () => {
    const plantEvents = [{ round_time_in_ms: 40000, location: { x: 0, y: 0 } }];
    const boom = K(85000, 'me', 'Blue', 'me', 'Blue', { x: 1600, y: 0 }, [], null);
    const tags = run([boom], { plantEvents, playerStats: [eco('me', 800)] });
    for (const t of ['EXIT_FRAG', 'ECO_HERO', 'DEFUSE_DENIED_KILL']) expect(tags).not.toContain(t);
  });

  test('unknown side or team detects nothing', () => {
    const ks = [K(20000, 'r1', 'Red', 'me', 'Blue', { x: 0, y: 0 })];
    expect(run(ks, { side: 'unknown' })).toEqual([]);
    expect(run(ks, { team: null })).toEqual([]);
  });
});

describe('labeler wiring', () => {
  const { getCandidateSituations, appendVerdict } = require('../src/services/devTelemetryService');
  const fixture = require('./fixtures/match1.json');

  test('extended detectors become flagged candidates pinned to their exact kill', () => {
    const subjects = (fixture.all_players || []).map(p => `${p.name}#${p.tag}`);
    const ext = subjects.flatMap(id => getCandidateSituations({ matchData: fixture, matchId: 'match1', playerRiotId: id }).situations).filter(s => s.extended);
    expect(ext.length).toBeGreaterThan(0);
    for (const s of ext) {
      expect(s.category).toBe('flagged');
      expect(s.id).toMatch(new RegExp(`_${s.detector_tag}_\\d+$`));
      expect(s.snapshot).not.toBeNull();
    }
  });

  test('radar keeps ally colours on frames after the judged player died', () => {
    const { buildRadarSnapshot } = require('../src/services/devTelemetryService');
    const blue = fixture.all_players.find(p => p.team === 'Blue');
    const later = fixture.kill_events.find(k => k.victim_puuid !== blue.puuid && k.killer_puuid !== blue.puuid && k.victim_team === 'Red');
    const fakeDead = { ...later, player_locations_on_kill: later.player_locations_on_kill.filter(p => p.player_puuid !== blue.puuid) };
    const snap = buildRadarSnapshot(fakeDead, fixture, `${blue.name}#${blue.tag}`, blue.puuid);
    expect(snap.allPlayers.every(p => p.isAlly === (p.team === 'Blue'))).toBe(true);
  });

  test('verdicts reject unknown decision / motive / numbers before anything is written', async () => {
    const base = { matchId: 'm', round: 1, human_label: 'X', justified: 'Y', confidence: 3 };
    await expect(appendVerdict({ ...base, decision: 'great' })).rejects.toThrow(/decision/);
    await expect(appendVerdict({ ...base, motive: 'money' })).rejects.toThrow(/motive/);
    await expect(appendVerdict({ ...base, numbers: '9v1' })).rejects.toThrow(/numbers/);
    await expect(appendVerdict({ ...base, phase: 'mid' })).rejects.toThrow(/phase/);
  });
});
