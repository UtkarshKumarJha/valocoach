"""Position model for round win chance: a small transformer over one global token and the 10 players.

Each alive player is a token (side, agent, position, callout area and zone, view direction, loadout); dead players are
masked out, so
"without this player" is the same moment with that player masked. It is scored on the same held-out matches as
baseline.py and has to beat C and D there to earn a place in the report.

Run (CPU or GPU):  ml/.venv/bin/python ml/winprob/train_transformer.py [--epochs 30] [--seed 0] [--device cuda:0]
                  [--d 64 --layers 3 --heads 4] [--tag name] [--no-baselines]
On a GPU the whole dataset sits in GPU memory (about 1.2 GB) and training runs in float16 (T4 tensor cores).
The run's test-split chances go to transformer_<tag>_test.npy so runs can be compared without retraining.
One T4: ml/winprob/gpu/run_t4.sh runs the whole sweep.
"""
import argparse
import json
import math
import time
from pathlib import Path

import numpy as np
import torch
from torch import nn

import baseline as B  # same data arrays, splits, models C and report()

OUT = Path(__file__).resolve().parents[1] / 'data' / 'winprob'
VOCAB = json.loads((OUT / 'vocab.json').read_text())
MAX_LOADOUT = 9000


def tensors():
    S, SC, M = B.S, B.SC, B.MAP
    tr = (B.SPLIT == 0)[:, None] & (S[:, :, 1] > 0)
    xy, plant, norm = np.zeros_like(S[:, :, 2:4]), np.zeros_like(SC[:, 3:5]), {}
    for m in range(M.max() + 1):  # per-map centring: world coordinates have different origins per map
        pts = S[:, :, 2:4][tr & (M == m)[:, None]]
        mu, sd = (pts.mean(0), pts.std(0) + 1) if len(pts) else (np.zeros(2), np.ones(2))
        norm[m] = (mu.tolist(), sd.tolist())
        rows = M == m
        xy[rows] = (S[rows][:, :, 2:4] - mu) / sd
        plant[rows] = (SC[rows][:, 3:5] - mu) / sd
    has_pos = S[:, :, 1:2]
    plant *= SC[:, 1:2]
    player = np.concatenate([has_pos, xy * has_pos, S[:, :, 4:6] * has_pos,
                             np.nan_to_num(S[:, :, 6:7]) / MAX_LOADOUT], axis=2)
    glob = np.column_stack([SC[:, 0] / 100000, SC[:, 1], SC[:, 2] / 45000, plant,
                            B.ATT_ALIVE / 5, B.DEF_ALIVE / 5, (SC[:, 5] > 24)])
    long = lambda a: torch.tensor(np.asarray(a), dtype=torch.long)
    return (torch.tensor(player, dtype=torch.float32), long(B.D['agent']), torch.tensor(glob, dtype=torch.float32), long(M),
            torch.tensor(B.ALIVE), long(B.D['area']), long(B.D['zone']), long(B.D['plant_zone']),
            torch.tensor(B.Y, dtype=torch.float32), norm)


class WinChance(nn.Module):
    def __init__(self, n_agents, n_maps, n_areas, n_zones, d=64, layers=3, heads=4):
        super().__init__()
        self.player = nn.Linear(6, d)
        self.agent = nn.Embedding(n_agents, d)
        self.area = nn.Embedding(n_areas, d)  # map-specific spot ("Bind|B Hookah")
        self.zone = nn.Embedding(n_zones, d)  # shared across maps: a defender in "Attacker Side" is flanking on any map
        self.side = nn.Embedding(2, d)
        self.glob = nn.Linear(8, d)
        self.map = nn.Embedding(n_maps, d)
        layer = nn.TransformerEncoderLayer(d, heads, 4 * d, dropout=0.1, batch_first=True, norm_first=True)
        self.encoder = nn.TransformerEncoder(layer, layers, enable_nested_tensor=False)
        self.head = nn.Sequential(nn.LayerNorm(d), nn.Linear(d, 1))
        self.register_buffer('sides', torch.tensor([0] * 5 + [1] * 5))

    def forward(self, player, agent, glob, map_id, alive, area, zone, plant_zone):
        p = self.player(player) + self.agent(agent) + self.side(self.sides) + self.area(area) + self.zone(zone)
        g = (self.glob(glob) + self.map(map_id) + self.zone(plant_zone))[:, None]
        mask = torch.cat([torch.zeros_like(alive[:, :1]), ~alive], 1)  # True = ignore; the global token is always kept
        return self.head(self.encoder(torch.cat([g, p], 1), src_key_padding_mask=mask)[:, 0]).squeeze(1)


@torch.no_grad()
def predict(model, data, idx, device, bs=8192):
    model.eval()
    idx = torch.as_tensor(idx, device=data[0].device)
    out = [torch.sigmoid(model(*(t[idx[i:i + bs]].to(device) for t in data[:8])).float()).cpu() for i in range(0, len(idx), bs)]
    return torch.cat(out).numpy()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--epochs', type=int, default=30)
    ap.add_argument('--seed', type=int, default=0)
    ap.add_argument('--device', default='cuda' if torch.cuda.is_available() else 'cpu')
    ap.add_argument('--limit', type=int, default=0, help='train on only this many rows (smoke test)')
    ap.add_argument('--d', type=int, default=64)
    ap.add_argument('--layers', type=int, default=3)
    ap.add_argument('--heads', type=int, default=4)
    ap.add_argument('--tag', default=None, help='output name; default seed<N>')
    ap.add_argument('--no-baselines', action='store_true', help='skip refitting C and D for the report (minutes of CPU)')
    args = ap.parse_args()
    tag = args.tag or f'seed{args.seed}'
    gpu = args.device.startswith('cuda')
    torch.manual_seed(args.seed)
    np.random.seed(args.seed)
    *data, norm = tensors()
    if gpu:
        data = [t.to(args.device) for t in data]
    tr, va = np.flatnonzero(B.SPLIT == 0), np.flatnonzero(B.SPLIT == 1)
    if args.limit:
        tr = np.random.permutation(tr)[:args.limit]
    model = WinChance(len(VOCAB['agents']), len(VOCAB['maps']), len(VOCAB['areas']), len(VOCAB['zones']),
                      d=args.d, layers=args.layers, heads=args.heads).to(args.device)
    print(f'{tag}: d={args.d} layers={args.layers} heads={args.heads}, {sum(p.numel() for p in model.parameters()):,} weights, '
          f'{len(tr):,} training rows on {args.device}', flush=True)
    scaler = torch.amp.GradScaler('cuda', enabled=gpu)
    opt = torch.optim.AdamW(model.parameters(), lr=1e-3, weight_decay=0.01)
    bs = 1024
    sched = torch.optim.lr_scheduler.OneCycleLR(opt, 1e-3, total_steps=args.epochs * math.ceil(len(tr) / bs))
    loss_fn = nn.BCEWithLogitsLoss()
    best, best_state, patience = math.inf, None, 0
    for ep in range(args.epochs):
        model.train()
        t0, perm = time.time(), torch.from_numpy(np.random.permutation(tr)).to(data[0].device)
        for i in range(0, len(perm), bs):
            b = perm[i:i + bs]
            *x, y = (t[b].to(args.device) for t in data)
            with torch.autocast('cuda', dtype=torch.float16, enabled=gpu):
                loss = loss_fn(model(*x).float(), y)
            opt.zero_grad()
            scaler.scale(loss).backward()
            scaler.step(opt)
            scaler.update()
            sched.step()
        p = np.clip(predict(model, data, va, args.device), 1e-6, 1 - 1e-6)
        yv = B.Y[va]
        val = -np.mean(yv * np.log(p) + (1 - yv) * np.log(1 - p))
        print(f'epoch {ep + 1:2d}  val log loss {val:.4f}  ({time.time() - t0:.0f}s)', flush=True)
        if val < best - 1e-4:
            best, patience = val, 0
            best_state = {k: v.detach().cpu().clone() for k, v in model.state_dict().items()}
        elif (patience := patience + 1) >= 4:
            break
    model.load_state_dict(best_state)
    torch.save({'state': best_state, 'norm': norm, 'vocab': {k: VOCAB[k] for k in ('maps', 'agents', 'areas', 'zones')},
                'seed': args.seed, 'size': {'d': args.d, 'layers': args.layers, 'heads': args.heads}},
               OUT / f'transformer_{tag}.pt')
    p = np.zeros(len(B.Y))
    p[B.SPLIT == 2] = predict(model, data, np.flatnonzero(B.SPLIT == 2), args.device)
    np.save(OUT / f'transformer_{tag}_test.npy', p[B.SPLIT == 2])
    B.report({**({} if args.no_baselines else B.boosted_models()), 'transformer': p})


if __name__ == '__main__':
    main()
