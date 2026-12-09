"""Win-chance baselines: the scores a position model has to beat. Trains on train, early-stops on val, reports on test
(matches none of the models saw).

  A  table      P(attack wins | attackers alive, defenders alive, spike planted), the "simple math"
  B  no-pos     gradient boosting on counts, time, spike timer, alive loadouts, map
  C  +pos       B plus a few hand-made distance features (isolated players, closest enemies, distance to spike)
  D  +zones     C plus how many alive players of each side stand in each zone (A/B/C/Mid/Attacker Side/Defender Side)
                and the zone the spike is planted in

Run: ml/.venv/bin/python ml/winprob/baseline.py
"""
import warnings
from pathlib import Path

import numpy as np
import xgboost as xgb
from sklearn.metrics import log_loss, brier_score_loss, roc_auc_score

D = np.load(Path(__file__).resolve().parents[1] / 'data' / 'winprob' / 'states.npz')
S, SC, Y, SPLIT, MAP = D['slots'], D['scalars'], D['y'].astype(int), D['split'], D['map']
ALIVE = S[:, :, 0] > 0
ATT_ALIVE, DEF_ALIVE = ALIVE[:, :5].sum(1), ALIVE[:, 5:].sum(1)
PLANTED = SC[:, 1] > 0
ISOLATED_UNITS = 2000  # no alive teammate within this many world units (a few rooms apart)


# Feature functions take the rows to use and, optionally, an edited copy of those rows' player slots
# (swings.py flips a victim back to alive to ask "what was the chance just before this kill?").
def base_features(r=slice(None), s=None):
    s = S[r] if s is None else s
    alive, sc = s[:, :, 0] > 0, SC[r]
    loadout = np.where(alive, np.nan_to_num(s[:, :, 6]), 0)
    return np.column_stack([alive[:, :5].sum(1), alive[:, 5:].sum(1), sc[:, 0] / 1000, sc[:, 1] > 0, sc[:, 2] / 1000,
                            loadout[:, :5].sum(1), loadout[:, 5:].sum(1), np.eye(MAP.max() + 1)[MAP[r]]])


def position_features(r=slice(None), s=None):
    s = S[r] if s is None else s
    sc = SC[r]
    ok = (s[:, :, 0] > 0) & (s[:, :, 1] > 0)
    p = s[:, :, 2:4]
    d = np.linalg.norm(p[:, :, None] - p[:, None], axis=-1)
    d[~(ok[:, :, None] & ok[:, None])] = np.inf
    d[:, np.arange(10), np.arange(10)] = np.inf
    team = np.arange(10) < 5
    same = team[:, None] == team[None]
    mate = np.where(same, d, np.inf).min(2)
    enemy = np.where(~same, d, np.inf).min(2)
    isolated = ok & (mate > ISOLATED_UNITS)
    spike = np.linalg.norm(p - sc[:, None, 3:5], axis=-1)
    spike = np.where(ok & (sc[:, 1:2] > 0), spike, np.nan)
    with np.errstate(all='ignore'), warnings.catch_warnings():
        warnings.simplefilter('ignore', RuntimeWarning)  # players with no alive teammate give empty means
        return np.column_stack([
            isolated[:, :5].sum(1), isolated[:, 5:].sum(1),
            np.where(np.isinf(enemy), np.nan, enemy).min(1),
            np.nanmean(np.where(np.isinf(mate[:, :5]), np.nan, mate[:, :5]), 1),
            np.nanmean(np.where(np.isinf(mate[:, 5:]), np.nan, mate[:, 5:]), 1),
            np.nanmean(spike[:, :5], 1), np.nanmin(spike[:, 5:], 1)])


def zone_features(r=slice(None), s=None):
    s = S[r] if s is None else s
    n_zones = int(max(D['zone'].max(), D['plant_zone'].max())) + 1
    ok = (s[:, :, 0] > 0) & (s[:, :, 1] > 0)
    zone = D['zone'][r]
    counts = [((zone[:, side] == z) & ok[:, side]).sum(1) for side in (slice(0, 5), slice(5, 10)) for z in range(1, n_zones)]
    return np.column_stack([*counts, np.eye(n_zones)[D['plant_zone'][r]]])


def c_features(r=slice(None), s=None):
    return np.column_stack([base_features(r, s), position_features(r, s)])


def d_features(r=slice(None), s=None):
    return np.column_stack([c_features(r, s), zone_features(r, s)])


def boosted_models():
    """Models C and D; train_transformer.py reports against the same two."""
    return {'C +pos': boosted(c_features()), 'D +zones': boosted(d_features())}


def table_model():
    key = ATT_ALIVE * 100 + DEF_ALIVE * 10 + PLANTED
    tr = SPLIT == 0
    wins, n = np.bincount(key[tr], Y[tr], 1000), np.bincount(key[tr], minlength=1000)
    prior = Y[tr].mean()
    return (wins[key] + 10 * prior) / (n[key] + 10)


def fit(X):
    tr, va = SPLIT == 0, SPLIT == 1
    m = xgb.XGBClassifier(n_estimators=3000, learning_rate=0.05, max_depth=6, subsample=0.8, colsample_bytree=0.8,
                          tree_method='hist', early_stopping_rounds=100, eval_metric='logloss')
    return m.fit(X[tr], Y[tr], eval_set=[(X[va], Y[va])], verbose=False)


def boosted(X):
    return fit(X).predict_proba(X)[:, 1]


def report(preds):
    te = SPLIT == 2
    slices = {'all': te, 'post-plant': te & PLANTED, 'even numbers': te & (ATT_ALIVE == DEF_ALIVE),
              'one-man edge': te & (np.abs(ATT_ALIVE - DEF_ALIVE) == 1)}
    print(f"test rows {te.sum()}  (log loss and Brier: lower is better; AUC: higher is better)")
    for name, mask in slices.items():
        print(f"\n[{name}] rows {mask.sum()}")
        for model, p in preds.items():
            print(f"  {model:10s} log loss {log_loss(Y[mask], p[mask]):.4f}  Brier {brier_score_loss(Y[mask], p[mask]):.4f}"
                  f"  AUC {roc_auc_score(Y[mask], p[mask]):.4f}")
    name, best = list(preds.items())[-1]
    print(f'\ncalibration of {name} on test (predicted -> actual attack win rate):')
    bins = np.clip((best[te] * 10).astype(int), 0, 9)
    for b in range(10):
        sel = bins == b
        if sel.sum():
            print(f"  {b * 10:3d}-{b * 10 + 10:3d}%  rows {sel.sum():6d}  predicted {best[te][sel].mean():.3f}  actual {Y[te][sel].mean():.3f}")


if __name__ == '__main__':
    base = base_features()
    preds = {'constant': np.full(len(Y), Y[SPLIT == 0].mean()), 'A table': table_model(), 'B no-pos': boosted(base),
             **boosted_models()}
    report(preds)
