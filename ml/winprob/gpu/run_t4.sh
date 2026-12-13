#!/usr/bin/env bash
# Win-chance transformer sweep on one NVIDIA T4: a smoke test, 3 seeds of the current size, 2 bigger sizes, then a
# comparison with model D on the same test matches. Logs and results land in ml/data/winprob/.
#
# 1. On the laptop, from the repo root, pack code + dataset (about 240 MB; no names or PUUIDs in it):
#      tar czf winprob_t4.tar.gz ml/winprob/baseline.py ml/winprob/train_transformer.py ml/winprob/compare_runs.py \
#        ml/winprob/gpu/run_t4.sh ml/data/winprob/states.npz ml/data/winprob/vocab.json
# 2. Copy it to the GPU machine and unpack:   tar xzf winprob_t4.tar.gz
# 3. Run, picking the free GPU:                GPU=0 bash ml/winprob/gpu/run_t4.sh [runs...]
#    (it only sees that one GPU; the other jobs on the machine are untouched)
# 4. Bring back ml/data/winprob/logs/ and ml/data/winprob/transformer_*  (checkpoints + test chances)
set -euo pipefail
cd "$(dirname "$0")/../.."  # ml/
export CUDA_VISIBLE_DEVICES=${GPU:-0}
nvidia-smi --query-gpu=index,name,memory.used,memory.total --format=csv -i "$CUDA_VISIBLE_DEVICES"

# PY=python3 uses an image's own Python as is (e.g. a CUDA torch container); otherwise a venv that reuses a
# preinstalled CUDA torch (Deep Learning VM images have one) and installs only what is missing
if [ -z "${PY:-}" ]; then
  [ -d .venv ] || python3 -m venv --system-site-packages .venv
  .venv/bin/python -c "import torch" 2>/dev/null || .venv/bin/pip install -q torch
  .venv/bin/pip install -q numpy xgboost scikit-learn
  PY=.venv/bin/python
fi
$PY -c "import torch; assert torch.cuda.is_available(), 'torch cannot see the GPU'; print(torch.__version__, torch.cuda.get_device_name(0))"

mkdir -p data/winprob/logs
args_for() {
  case $1 in
    smoke) echo --limit 20000 --epochs 1 ;;  # a minute: catches setup problems and shows the speed
    seed*) echo --seed "${1#seed}" ;;
    d128) echo --seed 0 --d 128 --layers 4 --heads 8 ;;
    d256) echo --seed 0 --d 256 --layers 6 --heads 8 ;;
  esac
}
# Runs to do, in order (default: all). Two GPUs: one machine-lane per GPU, e.g. "smoke seed0 seed1 seed2" and "d128 d256"
for r in ${*:-smoke seed0 seed1 seed2 d128 d256 compare}; do
  echo "=== $r  $(date)"
  if [ "$r" = compare ]; then
    $PY winprob/compare_runs.py 2>&1 | tee data/winprob/logs/compare.log
  else
    # shellcheck disable=SC2046
    $PY winprob/train_transformer.py --device cuda:0 --tag "$r" --no-baselines $(args_for "$r") 2>&1 | tee "data/winprob/logs/$r.log"
  fi
done
