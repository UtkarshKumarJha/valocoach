"""Model D for the backend: its trees, map and zone lookups in backend/src/config/winprob_model.json, plus a parity
fixture (test rows: player slots, scalars, the features Python built and the chance it gave) that the backend's
Node port must reproduce (backend/tests/winChance.test.js).

Run: ml/.venv/bin/python ml/winprob/export_model.py   (after build_dataset.py)
"""
import json
from pathlib import Path

import numpy as np

import baseline as B
from build_dataset import load_callouts

ROOT = Path(__file__).resolve().parents[2]
MODEL_OUT = ROOT / 'backend' / 'src' / 'config' / 'winprob_model.json'
FIXTURE_OUT = ROOT / 'backend' / 'tests' / 'fixtures' / 'winprob_parity.json'
f32 = lambda v: float(np.float32(v))  # thresholds are float32 in xgboost; keep them exact

model = B.fit(B.d_features())
booster = model.get_booster()
raw = json.loads(booster.save_raw('json'))
learner = raw['learner']
trees = learner['gradient_booster']['model']['trees'][:model.best_iteration + 1]
base_score = float(json.loads(learner['learner_model_param']['base_score'])[0]) \
    if learner['learner_model_param']['base_score'].startswith('[') else float(learner['learner_model_param']['base_score'])
vocab = json.loads((ROOT / 'ml' / 'data' / 'winprob' / 'vocab.json').read_text())
callouts, _, zones = load_callouts()
n_zones = int(max(B.D['zone'].max(), B.D['plant_zone'].max())) + 1
assert n_zones == len(zones), 'zone vocab changed since build_dataset.py'

out = {
    'about': 'Round win chance for the attacking side, model D (ml/winprob/baseline.py). Regenerate with ml/winprob/export_model.py.',
    'base_margin': float(np.log(base_score / (1 - base_score))),
    'maps': vocab['maps'],
    'n_map_slots': int(B.MAP.max()) + 1,
    'n_zones': n_zones,
    'callouts': {name: {'xy': [[f32(a), f32(b)] for a, b in c[0]], 'zone': c[2].tolist()} for name, c in callouts.items()},
    'trees': [{'left': t['left_children'], 'right': t['right_children'], 'feature': t['split_indices'],
               'cond': [f32(c) for c in t['split_conditions']], 'default_left': [int(d) for d in t['default_left']]}
              for t in trees],
}
MODEL_OUT.write_text(json.dumps(out, separators=(',', ':')))

# Parity rows: test split, spread over maps, plants and dead players
rng = np.random.default_rng(0)
rows = np.sort(rng.choice(np.flatnonzero(B.SPLIT == 2), 300, replace=False))
X = B.d_features(rows)
p = model.predict_proba(X)[:, 1]
inv_maps = {v: k for k, v in vocab['maps'].items()}
nan_to_none = lambda a: [None if np.isnan(v) else float(v) for v in a]
FIXTURE_OUT.write_text(json.dumps([{
    'map': inv_maps[int(B.MAP[r])],
    'slots': [nan_to_none(s) for s in B.S[r].astype(float)],
    'scalars': B.SC[r].astype(float).tolist(),
    'features': nan_to_none(X[i].astype(float)),
    'p': float(p[i]),
} for i, r in enumerate(rows)]))
print(f"{len(trees)} trees, {X.shape[1]} features -> {MODEL_OUT} ({MODEL_OUT.stat().st_size / 1e6:.1f} MB); "
      f"{len(rows)} parity rows -> {FIXTURE_OUT}")
