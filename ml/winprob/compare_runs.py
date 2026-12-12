"""Every saved transformer run (transformer_<tag>_test.npy) against models C and D on the same test matches, plus the
average of the seed runs. Run after train_transformer.py: ml/.venv/bin/python ml/winprob/compare_runs.py
"""
from pathlib import Path

import numpy as np

import baseline as B

OUT = Path(__file__).resolve().parents[1] / 'data' / 'winprob'
te = B.SPLIT == 2


def full(p):
    out = np.zeros(len(B.Y))
    out[te] = p
    return out


runs = {f.name[len('transformer_'):-len('_test.npy')]: np.load(f) for f in sorted(OUT.glob('transformer_*_test.npy'))}
runs.pop('smoke', None)
seeds = [p for tag, p in runs.items() if tag.startswith('seed')]
if len(seeds) > 1:
    runs['seed average'] = np.mean(seeds, 0)
B.report({**B.boosted_models(), **{tag: full(p) for tag, p in runs.items()}})
