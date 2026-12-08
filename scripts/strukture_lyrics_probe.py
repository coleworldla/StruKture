"""StruKture lyrics-engine probe (run by the app with the managed environment's python).

Prints one JSON line: {"version": "<faster-whisper version>", "cuda": <device count>,
"models": [{"name", "path", "sha256"}, ...]} so the host can show which models are installed
and whether an NVIDIA GPU is usable. Never downloads anything.
"""
from __future__ import annotations

import json
import os
import sys
from pathlib import Path


def add_cuda_dll_dirs() -> None:
    """pip's nvidia-* wheels put cuBLAS / cuDNN next to site-packages; ctranslate2 needs them on the DLL path (Windows)."""
    if os.name != "nt":
        return
    site = Path(sys.executable).resolve().parent.parent / "Lib" / "site-packages" / "nvidia"
    for sub in ("cublas", "cudnn", "cuda_runtime", "cuda_nvrtc"):
        b = site / sub / "bin"
        if b.is_dir():
            try:
                os.add_dll_directory(str(b))
            except (AttributeError, OSError):
                pass
            os.environ["PATH"] = str(b) + os.pathsep + os.environ.get("PATH", "")


def main(argv: list[str]) -> int:
    add_cuda_dll_dirs()
    out: dict[str, object] = {"version": "", "cuda": 0, "models": []}
    try:
        import faster_whisper  # type: ignore

        out["version"] = str(getattr(faster_whisper, "__version__", "installed"))
    except Exception as exc:  # noqa: BLE001
        out["error"] = f"faster-whisper missing: {exc}"
        print(json.dumps(out))
        return 0
    try:
        import ctranslate2  # type: ignore

        out["cuda"] = int(ctranslate2.get_cuda_device_count())
    except Exception:  # noqa: BLE001
        out["cuda"] = 0
    models_dir = Path(argv[1]) if len(argv) > 1 else Path(sys.executable).resolve().parent.parent / "models"
    models = []
    if models_dir.is_dir():
        for sidecar in sorted(models_dir.glob("*.sha256")):
            model_dir = models_dir / sidecar.stem
            if not ((model_dir / "model.bin").exists() or (model_dir / "model.pth").exists()):
                continue  # whisper (CTranslate2) models carry model.bin, the wav2vec2 aligner model.pth
            digest = sidecar.read_text(encoding="utf-8").strip().lower()
            if len(digest) == 64:
                models.append({"name": sidecar.stem, "path": str(model_dir), "sha256": digest})
    out["models"] = models
    print(json.dumps(out))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
