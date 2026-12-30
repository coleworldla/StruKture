#!/usr/bin/env python3
# SPDX-License-Identifier: MIT
"""Builds the add-on and runs in_blender.py in every Blender given (default: those installed here), each with a throwaway
profile, so your own Blender's add-ons and preferences are never touched:
    python blender/tests/run_in_blender.py [path to blender ...]"""
import os
import subprocess
import sys
import tempfile
from pathlib import Path

HERE = Path(__file__).resolve().parent


def main(blenders) -> int:
    if not blenders:
        blenders = sorted(Path(os.environ.get("ProgramFiles", "C:/Program Files")).glob("Blender Foundation/Blender 5.*/blender.exe"))
    if not blenders:
        print("no Blender 5 found: give its path")
        return 2
    bad = 0
    for blender in blenders:
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as home:
            # APPDATA too: the add-on would find a StruKture that runs on this computer by its token file there
            env = dict(os.environ, BLENDER_USER_RESOURCES=home, PYTHONDONTWRITEBYTECODE="1", APPDATA=home, LOCALAPPDATA=home, STRUKTURE_LINK_IN_BACKGROUND="1")
            package = Path(home) / "strukture_link.zip"
            for step in (["--command", "extension", "validate", str(HERE.parent / "strukture_link")],
                         ["--command", "extension", "build", "--source-dir", str(HERE.parent / "strukture_link"), "--output-filepath", str(package)],
                         ["--command", "extension", "install-file", "-r", "user_default", str(package)],
                         ["-b", "--factory-startup", "--python-exit-code", "3", "--python", str(HERE / "in_blender.py")]):
                p = subprocess.run([str(blender), *step], env=env, capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=600)
                if p.returncode:
                    print("\n".join(l for l in p.stdout.splitlines() if "WARNING Object" not in l)[-24000:], p.stderr[-4000:])
                    bad += 1
                    break
            else:
                print("\n".join(l for l in p.stdout.splitlines() if l.startswith(("ok", "FAIL", "IN BLENDER")) and ("-v" in sys.argv or not l.startswith("ok"))))
    return 1 if bad else 0


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    sys.exit(main([a for a in sys.argv[1:] if a != "-v"]))
