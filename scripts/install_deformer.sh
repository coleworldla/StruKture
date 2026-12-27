#!/bin/bash
# StruKture — DeFormer installer (macOS / Linux)
# Usage: install_deformer.sh [<stem engine root>]
# Adds DeFormer (https://github.com/facebookresearch/DeFormer, Meta, CC BY-NC 4.0: non-commercial use) to the stem
# engine: its code and two models (about 800 MB) from Meta's own pages into <root>/deformer. No package is installed or
# changed. Needs the stem engine (Settings › MODELS › INSTALL STEM ENGINE).
set -u
ROOT="${1:-$HOME/Library/Application Support/StruKture/stem-engine}"
HERE="$(cd "$(dirname "$0")" && pwd)"
echo "== StruKture DeFormer =="
echo "target: $ROOT"
VPY="$ROOT/bin/python3"
if [ ! -x "$VPY" ]; then
  echo "ERROR: the stem engine is not installed - Settings > MODELS > INSTALL STEM ENGINE first, then INSTALL DEFORMER"
  exit 2
fi
"$VPY" -X utf8 "$HERE/strukture_deformer.py" --install --home "$ROOT/deformer" || exit $?
echo "DONE"
exit 0
