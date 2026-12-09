"""Turning-point kills and round throws from model D, on held-out (test) matches only.

Each kill's swing: the win chance right after it minus the chance in the same moment with the victim still alive.
A collapse round: the team that lost it was at >= COLLAPSE_AT at some kill. Its deciding kill is the losing team's death
with the biggest drop while that team was still ahead (>= 50% before it). One kill, two players:
  throw          the victim (their team lost a round it was clearly winning)
  turning point  the killer (their team came back and won)
"Flip from behind to ahead" alone was tried first: it flags 14% of all kills, in 63% of rounds, so it says nothing.
Writes ml/data/winprob/flags.jsonl for kills in matches the labeler can show (data/label_pool).

Run: ml/.venv/bin/python ml/winprob/swings.py
"""
import json
from pathlib import Path

import numpy as np

import baseline as B
from build_dataset import side

ROOT = Path(__file__).resolve().parents[2]
OUT = ROOT / 'ml' / 'data' / 'winprob'
POOL = ROOT / 'data' / 'label_pool' / 'matches'
COLLAPSE_AT = 0.8

model = B.fit(B.d_features())
D, S = B.D, B.S
rows = np.flatnonzero((D['is_kill'] > 0) & (D['victim'] >= 0) & (B.SPLIT == 2))
victim, killer = D['victim'][rows], D['killer'][rows]
before_s = S[rows].copy()
before_s[np.arange(len(rows)), victim, 0] = 1
p_after = model.predict_proba(B.d_features(rows))[:, 1]
p_before = model.predict_proba(B.d_features(rows, before_s))[:, 1]

victim_att = victim < 5
att_won = B.Y[rows] == 1
victim_team_before = np.where(victim_att, p_before, 1 - p_before)
victim_team_after = np.where(victim_att, p_after, 1 - p_after)
drop = victim_team_before - victim_team_after  # what the kill took from the victim's team = what it gave the killer's
victim_team_won = victim_att == att_won
enemy_kill = (killer >= 0) & ((killer < 5) != victim_att)

killer_team_before, killer_team_after = 1 - victim_team_before, 1 - victim_team_after
key = D['match'][rows].astype(np.int64) * 100 + D['round'][rows]

# The losing team's chance at every moment we see (before and after each kill); its peak marks a collapse round
loser_before = np.where(victim_team_won, killer_team_before, victim_team_before)
loser_after = np.where(victim_team_won, killer_team_after, victim_team_after)
_, round_idx = np.unique(key, return_inverse=True)
loser_peak = np.zeros(round_idx.max() + 1)
np.maximum.at(loser_peak, round_idx, np.maximum(loser_before, loser_after))
candidate = ~victim_team_won & (victim_team_before >= 0.5) & (loser_peak[round_idx] >= COLLAPSE_AT)
best_drop = np.full(round_idx.max() + 1, -1.0)
np.maximum.at(best_drop, round_idx[candidate], drop[candidate])
deciding = candidate & (drop == best_drop[round_idx])
throw = deciding
turning = deciding & enemy_kill

# Self-check: "before" (victim put back) should read close to the previous kill's "after" in the same round
same_round_next = np.flatnonzero(key[1:] == key[:-1]) + 1
gap = np.abs(p_before[same_round_next] - p_after[same_round_next - 1])
print(f"test kills {len(rows)}; 'victim alive' vs previous moment: median gap {np.median(gap):.3f}, 90th pct {np.percentile(gap, 90):.3f}")
print(f"swing per kill (points): median {np.median(drop) * 100:.1f}, 90th pct {np.percentile(drop, 90) * 100:.1f}, "
      f"max {drop.max() * 100:.1f}; negative swings {np.mean(drop < 0):.3f}")
first = np.r_[True, key[1:] != key[:-1]]
print(f"opening kills: average swing {drop[first].mean() * 100:.1f} points")
n_rounds = len(np.unique(key))
print(f"collapse rounds (loser at >= {COLLAPSE_AT:.0%}): {np.mean(loser_peak >= COLLAPSE_AT):.1%} of {n_rounds}; "
      f"deciding kills found in {len(np.unique(key[deciding]))}")
print(f"deciding kill swing: median {np.median(drop[deciding]) * 100:.1f} points; "
      f"by a real enemy kill {np.mean(enemy_kill[deciding]):.1%} (the rest: spike, fall, own team)")
per_player_match = deciding.sum() / len(np.unique(D['match'][rows])) / 5
print(f"throws per player per match ~{per_player_match:.2f} (same for turning points)")

vocab = json.loads((OUT / 'vocab.json').read_text())
written = 0
with open(OUT / 'flags.jsonl', 'w') as f:
    for i, kind in [(i, 'throw') for i in np.flatnonzero(throw)] + [(i, 'turning_point') for i in np.flatnonzero(turning)]:
        r = rows[i]
        match_id = vocab['match_ids'][D['match'][r]]
        path = POOL / f'{match_id}.json'
        if not path.exists():
            continue
        m = json.loads(path.read_text())['match']
        rn = int(D['round'][r])
        roster = {p['puuid']: p for p in m['all_players']}
        order = sorted(roster, key=lambda p: (side(roster[p]['team'], rn) != 'att', p))
        is_tp = kind == 'turning_point'
        subject = order[killer[i]] if is_tp else order[victim[i]]
        f.write(json.dumps({'kind': kind, 'matchId': match_id, 'round': rn,
                            't_ms': float(D['scalars'][r, 0]), 'subject_puuid': subject,
                            'team_before': round(float(killer_team_before[i] if is_tp else victim_team_before[i]), 3),
                            'team_after': round(float(killer_team_after[i] if is_tp else victim_team_after[i]), 3),
                            'team_peak': round(float(1 - loser_peak[round_idx[i]] if is_tp else loser_peak[round_idx[i]]), 3)}) + '\n')
        written += 1
print(f"wrote {written} flags from labeler matches to {OUT / 'flags.jsonl'}")
