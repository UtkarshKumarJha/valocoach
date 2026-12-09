"""Round win-chance training set from data/label_pool/matches and data/train_pool/matches (Henrik matches already
normalized by the backend adapter; train_pool files are gzipped).

One row per moment with positions: right after each kill and at each plant. Label: the attacking team won the round.
Slots 0-4 are that round's attackers, 5-9 its defenders. The victim keeps its position with alive=0, so the
"before this kill" and "without this player" questions are the same row with one alive flag flipped.
Each positioned player (and a planted spike) also gets its callout area ("B Main") and zone (A/B/C/Mid/Attacker Side/
Defender Side) from valorant-api.com's public map data: the nearest callout to the player's spot.
Split by match (hash of matchId): about 80% train, 10% val, 10% test.

Run: ml/.venv/bin/python ml/winprob/build_dataset.py  ->  ml/data/winprob/states.npz + vocab.json
"""
import gzip
import json
import math
import urllib.request
import zlib
from collections import Counter
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parents[2]
SOURCES = [ROOT / 'data' / 'label_pool' / 'matches', ROOT / 'data' / 'train_pool' / 'matches']
MAPS_URL = 'https://valorant-api.com/v1/maps'
OUT = ROOT / 'ml' / 'data' / 'winprob'
QUEUES = {'competitive', 'premier', 'unrated'}  # standard 13-to-win rounds; swiftplay/spike rush play differently
SLOT_FEATURES = ['alive', 'has_pos', 'x', 'y', 'view_sin', 'view_cos', 'loadout']
SCALARS = ['t_ms', 'planted', 'since_plant_ms', 'plant_x', 'plant_y', 'round_num']
SPIKE_MS = 45000


def side(team, rnd):
    red_attacks = rnd <= 12 or (rnd > 24 and rnd % 2 == 1)
    return 'att' if (team == 'Red') == red_attacks else 'def'


def split_of(match_id):
    h = zlib.crc32(match_id.encode()) % 10
    return 2 if h == 0 else 1 if h == 1 else 0  # 0 train, 1 val, 2 test


def round_rows(m, r, kills, agents, stats):
    rn = r['round_num']
    roster = {p['puuid']: p for p in m['all_players']}
    order = sorted(roster, key=lambda p: (side(roster[p]['team'], rn) != 'att', p))
    if sum(side(roster[p]['team'], rn) == 'att' for p in order) != 5:
        stats['skip_round_not_5v5'] += 1
        return
    slot = {p: i for i, p in enumerate(order)}
    agent = [agents.setdefault(roster[p]['character'], len(agents)) for p in order]
    loadout = np.full(10, np.nan, np.float32)
    for s in r.get('player_stats') or []:
        if s.get('player_puuid') in slot:
            loadout[slot[s['player_puuid']]] = (s.get('economy') or {}).get('loadout_value') or np.nan

    plant = (r.get('plant_events') or [None])[0]
    plant_t = plant['plant_time_in_round'] if plant else None
    defuse_t = next((d.get('defuse_time_in_round') for d in r.get('defuse_events') or []), None)
    over_t = defuse_t if defuse_t is not None else (plant_t + SPIKE_MS if plant_t is not None else math.inf)
    att_won = side(r['winning_team'], rn) == 'att'
    if plant:
        stats['plants_by_attackers' if side(plant['planted_by']['team'], rn) == 'att' else 'plants_by_defenders'] += 1

    events = [(k['kill_time_in_round'], 1, k) for k in kills] + ([(plant_t, 0, plant)] if plant else [])
    dead = set()
    for t, is_kill, e in sorted(events, key=lambda x: (x[0], x[1])):
        if t > over_t:
            break  # kills after a defuse or detonation are post-round
        killer = victim = -1
        if is_kill:
            if e['victim_puuid'] not in slot:
                continue
            # shortcut: a revived player (Sage/Clove) counts as alive again only once they kill or die; upgrade if res-heavy rounds matter
            dead.discard(e['killer_puuid'])
            dead.add(e['victim_puuid'])
            killer, victim = slot.get(e['killer_puuid'], -1), slot[e['victim_puuid']]
            locs = e.get('player_locations_on_kill') or []
        else:
            locs = e.get('player_locations') or []
        planted = plant_t is not None and plant_t <= t
        alive = np.array([p not in dead for p in order])
        if not alive[5:].any() or (not alive[:5].any() and not planted):
            break  # round already decided by elimination
        x = np.zeros((10, len(SLOT_FEATURES)), np.float32)
        x[:, 0] = alive
        x[:, 6] = loadout
        for loc in locs:
            i = slot.get(loc.get('player_puuid'))
            if i is None or not loc.get('location'):
                continue
            v = loc.get('view_radians') or 0.0
            x[i, 1:6] = [1, loc['location']['x'], loc['location']['y'], math.sin(v), math.cos(v)]
        sc = [t, planted, t - plant_t if planted else 0,
              plant['location']['x'] if planted else 0, plant['location']['y'] if planted else 0, rn]
        yield x, agent, sc, att_won, killer, victim, rn, is_kill


def load_callouts():
    """{map name: (xy array, area ids, zone ids)}, plus the area and zone vocabularies (id 0 = unknown)."""
    cache = OUT / 'maps.json'
    if not cache.exists():
        urllib.request.urlretrieve(MAPS_URL, cache)
    areas, zones, out = ['unknown'], ['unknown'], {}
    for m in json.loads(cache.read_text())['data']:
        cs = m.get('callouts') or []
        if not cs:
            continue
        for c in cs:
            for vocab, name in ((areas, f"{m['displayName']}|{c['superRegionName']} {c['regionName']}"), (zones, c['superRegionName'])):
                if name not in vocab:
                    vocab.append(name)
        out[m['displayName']] = (np.array([[c['location']['x'], c['location']['y']] for c in cs], np.float32),
                                 np.array([areas.index(f"{m['displayName']}|{c['superRegionName']} {c['regionName']}") for c in cs]),
                                 np.array([zones.index(c['superRegionName']) for c in cs]))
    return out, areas, zones


def nearest_callout(xy, known, callouts):
    """Area and zone ids of the callout nearest to each point; 0 where the point is unknown or the map has no callouts."""
    area, zone = np.zeros(xy.shape[:-1], np.int16), np.zeros(xy.shape[:-1], np.int16)
    if callouts is None:
        return area, zone
    pts, area_ids, zone_ids = callouts
    i = np.linalg.norm(xy[..., None, :] - pts, axis=-1).argmin(-1)
    return np.where(known, area_ids[i], 0), np.where(known, zone_ids[i], 0)


def read_match(f):
    raw = gzip.decompress(f.read_bytes()) if f.suffix == '.gz' else f.read_bytes()
    return json.loads(raw)['match']


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    stats, maps, agents, match_ids = Counter(), {}, {}, []
    cols = {k: [] for k in ['slots', 'agent', 'scalars', 'y', 'killer', 'victim', 'round', 'is_kill', 'map', 'match', 'split']}
    seen = set()
    for f in sorted(f for src in SOURCES if src.exists() for f in src.iterdir() if f.name.endswith(('.json', '.json.gz'))):
        try:
            m = read_match(f)
        except (ValueError, KeyError, OSError):
            stats['skip_unreadable'] += 1
            continue
        if m['matchId'] in seen:
            stats['skip_duplicate'] += 1
            continue
        seen.add(m['matchId'])
        if m.get('queue') not in QUEUES or len(m.get('all_players') or []) != 10:
            stats['skip_queue_or_roster'] += 1
            continue
        kills_by_round = {}
        for k in m.get('kill_events') or []:
            kills_by_round.setdefault(k['round'], []).append(k)
        mi, mp, sp = len(match_ids), maps.setdefault(m['map'], len(maps)), split_of(m['matchId'])
        match_ids.append(m['matchId'])
        stats['matches'] += 1
        for r in m.get('rounds') or []:
            if not r.get('winning_team') or r.get('end_type') == 'Surrendered':
                stats['skip_round_no_winner'] += 1
                continue
            stats['rounds'] += 1
            for x, agent, sc, y, killer, victim, rn, is_kill in round_rows(m, r, kills_by_round.get(r['round_num'], []), agents, stats):
                for k, v in zip(cols, [x, agent, sc, y, killer, victim, rn, is_kill, mp, mi, sp]):
                    cols[k].append(v)

    assert stats['plants_by_attackers'] > 99 * stats['plants_by_defenders'], 'side mapping is wrong'
    arr = {k: np.asarray(v) for k, v in cols.items()}
    arr['slots'] = arr['slots'].astype(np.float32)
    arr['scalars'] = arr['scalars'].astype(np.float32)
    callouts, areas, zones = load_callouts()
    n = len(arr['y'])
    arr['area'], arr['zone'] = np.zeros((n, 10), np.int16), np.zeros((n, 10), np.int16)
    arr['plant_area'], arr['plant_zone'] = np.zeros(n, np.int16), np.zeros(n, np.int16)
    for name, mid in maps.items():
        rows = np.flatnonzero(arr['map'] == mid)
        c = callouts.get(name)
        arr['area'][rows], arr['zone'][rows] = nearest_callout(arr['slots'][rows][:, :, 2:4], arr['slots'][rows][:, :, 1] > 0, c)
        arr['plant_area'][rows], arr['plant_zone'][rows] = nearest_callout(arr['scalars'][rows][:, 3:5], arr['scalars'][rows][:, 1] > 0, c)
    np.savez_compressed(OUT / 'states.npz', **arr)
    (OUT / 'vocab.json').write_text(json.dumps({'maps': maps, 'agents': agents, 'match_ids': match_ids, 'areas': areas, 'zones': zones,
                                                 'slot_features': SLOT_FEATURES, 'scalars': SCALARS}))
    s = arr['slots']
    alive = s[:, :, 0] > 0
    pos_ok = ((s[:, :, 1] > 0) | ~alive).all(1)
    print(dict(stats))
    print(f"rows {len(arr['y'])} (kills {int(arr['is_kill'].sum())}, plants {int((~arr['is_kill'].astype(bool)).sum())})")
    print(f"attack win rate {arr['y'].mean():.3f}; rows with every alive player positioned {pos_ok.mean():.3f}")
    print('rows per split (train/val/test):', np.bincount(arr['split']).tolist())
    print(f"positioned players placed in an area {(arr['area'][s[:, :, 1] > 0] > 0).mean():.3f}; zones {zones[1:]}")
    inv = {v: k for k, v in maps.items()}
    print('rows per map:', {inv[i]: int(n) for i, n in enumerate(np.bincount(arr['map']))})


if __name__ == '__main__':
    main()
