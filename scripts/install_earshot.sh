#!/bin/bash
# StruKture — EARSHOT installer (macOS / Linux)
# Usage: install_earshot.sh [<stem engine root>]
# Adds earshot (https://github.com/Leonxlnx/earshot, MIT) to the stem engine's Python and fetches its two listening
# models (about 1.1 GB) into <root>/earshot. Needs the stem engine (Settings › MODELS › INSTALL STEM ENGINE).
set -u
ROOT="${1:-$HOME/Library/Application Support/StruKture/stem-engine}"
# earshot 0.4.0 — strukture_earshot.py pins the same commit
COMMIT="591fa3e028032e6dce56620a20e932e35667e8d8"
HERE="$(cd "$(dirname "$0")" && pwd)"
echo "== StruKture EARSHOT =="
echo "target: $ROOT"
VPY="$ROOT/bin/python3"
if [ ! -x "$VPY" ]; then
  echo "ERROR: the stem engine is not installed - Settings > MODELS > INSTALL STEM ENGINE first, then INSTALL EARSHOT"
  exit 2
fi
echo "::progress 3 installing earshot 0.4.0 and its packages (about 300 MB)"
echo "installing earshot 0.4.0 ($COMMIT)..."
"$VPY" -m pip install "earshot @ https://github.com/Leonxlnx/earshot/archive/$COMMIT.zip" --disable-pip-version-check || { echo "ERROR: earshot install failed"; exit 3; }
echo "::progress 40 verifying earshot"
echo "verifying..."
"$VPY" -c "import earshot, soundfile, soxr, librosa, transformers; print('earshot', earshot.__version__)" || { echo "ERROR: earshot does not import cleanly"; exit 4; }
export EARSHOT_HOME="$ROOT/earshot"
unset EARSHOT_OFFLINE HF_HUB_OFFLINE TRANSFORMERS_OFFLINE
echo "::progress 45 downloading the listening models (about 1.1 GB)"
echo "downloading the CLAP and AudioSet models (about 1.1 GB) into $EARSHOT_HOME..."
"$VPY" -m earshot doctor --fetch
echo "::progress 96 checking the models"
LINE="$("$VPY" "$HERE/strukture_earshot.py" --probe)"
echo "$LINE"
if ! printf '%s' "$LINE" | "$VPY" -c 'import json, sys; sys.exit(0 if json.loads(sys.stdin.read().strip().splitlines()[-1]).get("models") else 1)'; then
  echo "ERROR: the models are not complete in $EARSHOT_HOME - run INSTALL EARSHOT again with network access"
  exit 5
fi
# load both models once, offline, as a listen will: a torch / transformers mismatch shows here, not at the first listen
echo "::progress 97 loading the models once (20 to 60 s)"
EARSHOT_OFFLINE=1 "$VPY" -c "from earshot.models import clap, ast; clap.get(); ast.get(); print('models load')" || { echo "ERROR: the models do not load in this Python (see the lines above) - REINSTALL STEM ENGINE, then INSTALL EARSHOT"; exit 6; }
echo "::progress 100 done"
echo "DONE"
exit 0
