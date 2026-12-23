#!/bin/bash
# StruKture — managed stem engine installer (macOS / Linux)
# Usage: install_stem_engine.sh [<root>]
# Creates a private Python venv with Demucs (CPU PyTorch) for real stem separation.
set -u
ROOT="${1:-$HOME/Library/Application Support/StruKture/stem-engine}"
echo "== StruKture stem engine =="
echo "target: $ROOT"
PY=""
# an app opened from the Finder gets a PATH without Homebrew's folders and python.org's
PATH="$PATH:/opt/homebrew/bin:/usr/local/bin"
FW=/Library/Frameworks/Python.framework/Versions
for c in python3.12 python3.11 python3.10 "$FW/3.12/bin/python3" "$FW/3.11/bin/python3" "$FW/3.10/bin/python3" python3; do
  if command -v "$c" >/dev/null 2>&1; then
    v=$("$c" -c 'import sys; print("%d.%d" % sys.version_info[:2])' 2>/dev/null) || continue
    case "$v" in 3.10|3.11|3.12) PY="$c"; break;; esac
  fi
done
if [ -z "$PY" ]; then
  echo "ERROR: Python 3.10-3.12 was not found. Install it from https://www.python.org/downloads/ or 'brew install python@3.12', then run INSTALL STEM ENGINE again."
  exit 2
fi
echo "python: $PY"
echo "::progress 2 Python found"
VPY="$ROOT/bin/python3"
# an install cut short leaves a python without pip: that environment is repaired in place, never cleared - the
# downloaded models live in this folder too
environment_works() { [ -x "$VPY" ] && "$VPY" -m pip --version >/dev/null 2>&1; }
if ! environment_works; then
  if [ -x "$VPY" ]; then
    echo "::progress 4 repairing the Python environment"
    echo "the Python environment is incomplete - repairing it, the downloaded models stay..."
    "$VPY" -m ensurepip --upgrade --default-pip >/dev/null 2>&1
  else
    echo "::progress 4 creating the Python environment"
    echo "creating virtual environment..."
    mkdir -p "$(dirname "$ROOT")"
  fi
  environment_works || "$PY" -m venv "$ROOT"
  environment_works || { echo "ERROR: could not create the virtual environment"; exit 3; }
fi
echo "::progress 7 upgrading pip"
echo "upgrading pip..."
"$VPY" -m pip install --upgrade pip --disable-pip-version-check
echo "::progress 10 installing PyTorch (about 200 MB)"
echo "installing PyTorch..."
"$VPY" -m pip install torch torchaudio --disable-pip-version-check || { echo "ERROR: PyTorch install failed"; exit 4; }
echo "::progress 34 installing Demucs"
echo "installing Demucs..."
"$VPY" -m pip install numpy demucs torchcodec --disable-pip-version-check || { echo "ERROR: Demucs install failed"; exit 5; }
echo "::progress 44 verifying the stem engine"
echo "verifying..."
"$VPY" -c "import demucs, torch, torchaudio; from torchcodec.decoders import AudioDecoder; print('demucs', demucs.__version__, 'torch', torch.__version__)" || { echo "ERROR: the engine does not import cleanly"; exit 6; }
echo "::progress 47 downloading the htdemucs model (80 MB)"
echo "downloading the htdemucs model (about 80 MB)..."
"$VPY" -c "from demucs.pretrained import get_model; get_model('htdemucs'); print('model ready')" || echo "WARNING: model download failed now; it will be fetched on the first separation"

# ---- lyrics engine (LYRICS panel): faster-whisper + a local model the transcript worker can verify ----
echo "::progress 52 installing the lyrics engine (faster-whisper)"
echo "installing the lyrics engine (faster-whisper)..."
# PyAV 19 dropped av.open(metadata_errors=...), which faster-whisper 1.2.1 passes when it decodes a stem (0.52.2)
if "$VPY" -m pip install faster-whisper 'av<19' huggingface_hub 'mcp<2' --disable-pip-version-check; then
  MODELS="$ROOT/models"
  mkdir -p "$MODELS"
  HELPERS="$(cd "$(dirname "$0")" && pwd)"
  # the programs below take their paths as arguments: written into the program, an apostrophe in a folder's name
  # would end the Python string. The worker verifies a model by its tree hash, against the sidecar HASH writes.
  HASH="import sys; sys.path.insert(0, sys.argv[1]); from pathlib import Path; from strukture_helper_worker import tree_sha256; h = tree_sha256(Path(sys.argv[2])); Path(sys.argv[2] + '.sha256').write_text(h + '\n'); print('model hash', h[:12])"
  # small for every machine (CPU); base kept as the light fallback; large-v3 needs a CUDA GPU, which macOS builds lack
  for spec in "Systran/faster-whisper-base faster-whisper-base 150MB" "Systran/faster-whisper-small faster-whisper-small 480MB" "Systran/faster-distil-whisper-large-v3 faster-whisper-distil-large-v3 1.5GB"; do
    set -- $spec
    REPO="$1"; NAME="$2"; SIZE="$3"; MODEL="$MODELS/$NAME"
    if [ -f "$MODEL/model.bin" ] && [ -f "$MODEL.sha256" ]; then echo "lyrics model $NAME already installed"; continue; fi
    case "$NAME" in faster-whisper-base) PCT=64;; faster-whisper-small) PCT=68;; faster-whisper-distil-large-v3) PCT=74;; faster-whisper-large-v3) PCT=80;; *) PCT=88;; esac
    echo "::progress $PCT downloading the $NAME model ($SIZE)"
    echo "downloading the $NAME model (about $SIZE)..."
    if "$VPY" -c "import sys; from huggingface_hub import snapshot_download; snapshot_download(repo_id=sys.argv[1], local_dir=sys.argv[2]); print('lyrics model ready')" "$REPO" "$MODEL"; then
      "$VPY" -c "$HASH" "$HELPERS" "$MODEL" || echo "WARNING: could not hash the $NAME model"
    else
      echo "WARNING: $NAME download failed; re-run INSTALL STEM ENGINE with network access"
    fi
  done
  # the acoustic aligner (wav2vec2 CTC, 360 MB): times pasted lyrics against the vocal stem word by word
  ALIGNER="$MODELS/wav2vec2-asr-base-960h"
  if [ -f "$ALIGNER/model.pth" ] && [ -f "$ALIGNER.sha256" ]; then echo "aligner model already installed"; else
    echo "::progress 94 downloading the aligner model (360 MB)"
    echo "downloading the aligner model (about 360 MB)..."
    if "$VPY" -c "import sys, torch, shutil; from pathlib import Path; from torchaudio.pipelines import WAV2VEC2_ASR_BASE_960H as B; B.get_model(); hub = Path(torch.hub.get_dir()) / 'checkpoints'; src = next(hub.glob('wav2vec2_fairseq_base_ls960_asr_ls960*.pth')); d = Path(sys.argv[1]); d.mkdir(parents=True, exist_ok=True); shutil.copy2(src, d / 'model.pth'); (d / 'labels.txt').write_text('\n'.join(B.get_labels()), encoding='utf-8'); print('aligner ready')" "$ALIGNER"; then
      "$VPY" -c "$HASH" "$HELPERS" "$ALIGNER" || echo "WARNING: could not hash the aligner model"
    else
      echo "WARNING: aligner download failed; pasted lyrics keep the transcript-matched timing"
    fi
  fi
else
  echo "WARNING: faster-whisper install failed; the LYRICS panel stays unavailable"
fi

echo "::progress 100 done"
echo "DONE"
exit 0
