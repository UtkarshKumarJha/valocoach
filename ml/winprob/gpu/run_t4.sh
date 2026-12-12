#!/usr/bin/env bash
# Win-chance transformer sweep on one NVIDIA T4: a smoke test, 3 seeds of the current size, 2 bigger sizes, then a
# comparison with model D on the same test matches. Logs and results land in ml/data/winprob/.
#
# 1. On the laptop, from the repo root, pack code + dataset (about 240 MB; no names or PUUIDs in it):
#      tar czf winprob_t4.tar.gz ml/winprob/baseline.py ml/winprob/train_transformer.py ml/winprob/compare_runs.py \
#        ml/winprob/gpu/run_t4.sh ml/data/winprob/states.npz ml/data/winprob/vocab.json
# 2. Copy it to the GPU machine and unpack:   tar xzf winprob_t4.tar.gz
# 3. Run, picking the free GPU:                GPU=0 bash ml/winprob/gpu/run_t4.sh
#    (it only sees that one GPU; the other jobs on the machine are untouched)
# 4. Bring back ml/data/winprob/logs/ and ml/data/winprob/transformer_*  (checkpoints + test chances)
set -euo pipefail
cd "$(dirname "$0")/../.."  # ml/
export CUDA_VISIBLE_DEVICES=${GPU:-0}
nvidia-smi --query-gpu=index,name,memory.used,memory.total --format=csv -i "$CUDA_VISIBLE_DEVICES"

# Reuse a preinstalled CUDA torch (Deep Learning VM images have one); install only what is missing
[ -d .venv ] || python3 -m venv --system-site-packages .venv
.venv/bin/python -c "import torch" 2>/dev/null || .venv/bin/pip install -q torch
.venv/bin/pip install -q numpy xgboost scikit-learn
.venv/bin/python -c "import torch; assert torch.cuda.is_available(), 'torch cannot see the GPU'; print(torch.__version__, torch.cuda.get_device_name(0))"

mkdir -p data/winprob/logs
run() {
  local tag=$1; shift
  echo "=== $tag  $(date)"
  .venv/bin/python winprob/train_transformer.py --device cuda:0 --tag "$tag" --no-baselines "$@" 2>&1 | tee "data/winprob/logs/$tag.log"
}
run smoke --limit 20000 --epochs 1       # a minute: catches setup problems and shows the speed
run seed0 --seed 0
run seed1 --seed 1
run seed2 --seed 2
run d128 --seed 0 --d 128 --layers 4 --heads 8
run d256 --seed 0 --d 256 --layers 6 --heads 8
.venv/bin/python winprob/compare_runs.py 2>&1 | tee data/winprob/logs/compare.log
