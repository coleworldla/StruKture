"""StruKture stem-engine probe (run by the app and its installer with the managed environment's python).

`strukture_stems_probe.py` (the engine check) imports what a separation needs, then prints two lines:
{"stems": true, "device": "cuda" | "mps" | "cpu", "gpu": "<name>", "cuda": "<build>", "note": "<why not the GPU>"}
(the note is the installer's, from stems_note.txt in the environment, when it chose the CPU PyTorch for a computer
with an NVIDIA card),
and last `demucs <version> torch <version>`, the line the app keeps as the engine version.

`strukture_stems_probe.py --gpu-test` (the installer, after a CUDA PyTorch went in) separates eight seconds of noise
with htdemucs on the GPU: exit 0 when the card ran it, 1 with the reason when it did not. Never downloads anything
except the htdemucs model the installer has just fetched (a random-weight htdemucs stands in when it is missing).
"""
from __future__ import annotations

import json
import sys
from pathlib import Path
from typing import Any


def pick_device(torch: Any) -> tuple[str, str, str]:
    """(device, gpu name, note): CUDA only when a kernel of this PyTorch runs on the card. Not the build's arch list:
    a build carries one code per generation (sm_86 runs on an RTX 40's sm_89, sm_60 on a GTX 10's sm_61)."""
    note = ""
    cuda = getattr(torch, "cuda", None)
    try:
        if cuda is not None and cuda.is_available():
            name = str(cuda.get_device_name(0))
            torch.ones(8, device="cuda").sum().item()
            return "cuda", name, ""
    except Exception as exc:  # noqa: BLE001 - a broken driver or card reads as "no GPU", with the reason
        note = f"the GPU did not run: {str(exc).splitlines()[0][:160] if str(exc) else type(exc).__name__}"
    mps = getattr(getattr(torch, "backends", None), "mps", None)
    try:
        if mps is not None and mps.is_available():
            return "mps", "Apple GPU", ""
    except Exception:  # noqa: BLE001
        pass
    return "cpu", "", note


def installed_note(root: Path | None = None) -> str:
    """The installer's sentence on why this environment got the CPU PyTorch (Save-StemsNote), "" when it left none:
    a CPU build cannot tell an old driver from a computer without an NVIDIA card."""
    try:
        text = (root or Path(sys.prefix)).joinpath("stems_note.txt").read_text(encoding="utf-8-sig", errors="replace")
    except OSError:
        return ""
    return " ".join(text.split())[:200]


def check() -> int:
    import numpy  # noqa: F401
    import demucs
    import torch
    import torchaudio  # noqa: F401
    from torchcodec.decoders import AudioDecoder  # noqa: F401

    device, gpu, note = pick_device(torch)
    if device == "cpu" and not note:
        note = installed_note()
    cuda_build = getattr(getattr(torch, "version", None), "cuda", None) or ""
    print(json.dumps({"stems": True, "device": device, "gpu": gpu, "cuda": cuda_build, "note": note}))
    print("demucs", demucs.__version__, "torch", torch.__version__)
    return 0


def gpu_test() -> int:
    import torch
    from demucs.apply import apply_model

    device, gpu, note = pick_device(torch)
    if device != "cuda":
        print(f"GPU test failed: {note or 'CUDA is not available to this PyTorch'}")
        return 1
    try:
        from demucs.pretrained import get_model

        model = get_model("htdemucs")
    except Exception:  # noqa: BLE001 - no model yet (offline install): the same network with random weights
        from demucs.htdemucs import HTDemucs

        model = HTDemucs(sources=["drums", "bass", "other", "vocals"])
    model.eval()
    try:
        noise = torch.randn(1, 2, 44100 * 8) * 0.1
        with torch.no_grad():
            out = apply_model(model, noise, device="cuda", split=True, overlap=0.25, progress=False)
        torch.cuda.synchronize()
        if tuple(out.shape[:2]) != (1, len(model.sources)) or not bool(torch.isfinite(out).all()):
            print("GPU test failed: the GPU returned unusable stems")
            return 1
    except Exception as exc:  # noqa: BLE001
        print(f"GPU test failed: {str(exc).splitlines()[0][:200] if str(exc) else type(exc).__name__}")
        return 1
    print(f"GPU test passed on {gpu} (PyTorch {torch.__version__})")
    return 0


def main(argv: list[str]) -> int:
    return gpu_test() if "--gpu-test" in argv[1:] else check()


if __name__ == "__main__":
    sys.exit(main(sys.argv))
