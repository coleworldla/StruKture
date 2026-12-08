#!/usr/bin/env python3
"""Stem separation runner bridge for StruKture.

This script is intentionally thin: it builds and optionally runs the external
separator command, then emits a JSON result that TouchDesigner/JUCE can feed
back into the UI through stem_files_json / stem_status channels.

The legacy AudioSlice backend name is kept as a compatibility token only.
StruKture must not launch the old Windows executable; use Demucs or
audio-separator for active splitting.
"""

from __future__ import annotations

import argparse
import json
import subprocess
import sys
from pathlib import Path


STEM_KEYS = ("bass", "drums", "other", "vocals", "mix")
AUDIO_EXTS = {".wav", ".mp3", ".flac", ".aiff", ".aif", ".ogg", ".m4a"}
LEGACY_AUDIOSLICE_MESSAGE = (
    "AudioSlice backend is reference-only in StruKture; use demucs or audio_separator"
)


def infer_stem_key(path: Path) -> str:
    name = path.stem.lower()
    if "vocal" in name or "voice" in name or "vox" in name:
        return "vocals"
    if "drum" in name or "beat" in name:
        return "drums"
    if "bass" in name or "sub" in name:
        return "bass"
    if "other" in name or "instrumental" in name or "accompaniment" in name:
        return "other"
    if "mix" in name or "master" in name:
        return "mix"
    return ""


def build_command(args: argparse.Namespace) -> list[str]:
    input_path = str(Path(args.input).expanduser())
    output_dir = str(Path(args.output).expanduser())

    if args.backend == "demucs":
        command = ["demucs"]
        if args.model:
            command += ["-n", args.model]
        command += ["--out", output_dir, input_path]
        return command

    if args.backend == "audio_separator":
        command = ["audio-separator", input_path, "--output_dir", output_dir]
        if args.model:
            command += ["--model_filename", args.model]
        if args.format:
            command += ["--output_format", args.format]
        return command

    return []


def discover_stems(output_dir: Path) -> dict[str, str]:
    stems: dict[str, str] = {}
    if not output_dir.exists():
        return stems

    for path in output_dir.rglob("*"):
        if not path.is_file() or path.suffix.lower() not in AUDIO_EXTS:
            continue
        key = infer_stem_key(path)
        if key and key not in stems:
            stems[key] = str(path)
    return stems


def main() -> int:
    parser = argparse.ArgumentParser(description="Run an external StruKture stem separator backend.")
    parser.add_argument("--backend", choices=("audioslice", "audio_separator", "demucs"), required=True)
    parser.add_argument("--input", required=True)
    parser.add_argument("--output", required=True)
    parser.add_argument("--model", default="")
    parser.add_argument("--executable", default="")
    parser.add_argument("--format", default="WAV")
    parser.add_argument("--dry-run", action="store_true")
    args = parser.parse_args()

    output_dir = Path(args.output).expanduser()
    result = {
        "ok": False,
        "backend": args.backend,
        "command": [],
        "outputDir": str(output_dir),
        "stems": {},
        "returncode": None,
        "stdout": "",
        "stderr": "",
    }

    if args.backend == "audioslice":
        result["stderr"] = LEGACY_AUDIOSLICE_MESSAGE
        if args.dry_run:
            result["ok"] = True
            result["stems"] = discover_stems(output_dir)
            result["stdout"] = LEGACY_AUDIOSLICE_MESSAGE
            print(json.dumps(result, indent=2))
            return 0
        print(json.dumps(result, indent=2))
        return 1

    command = build_command(args)
    result["command"] = command

    if args.dry_run:
        result["ok"] = True
        result["stems"] = discover_stems(output_dir)
        print(json.dumps(result, indent=2))
        return 0

    output_dir.mkdir(parents=True, exist_ok=True)
    proc = subprocess.run(command, text=True, capture_output=True, check=False)
    result["returncode"] = proc.returncode
    result["stdout"] = proc.stdout[-4000:]
    result["stderr"] = proc.stderr[-4000:]
    result["stems"] = discover_stems(output_dir)
    result["ok"] = proc.returncode == 0 and bool(result["stems"])
    print(json.dumps(result, indent=2))
    return 0 if result["ok"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
