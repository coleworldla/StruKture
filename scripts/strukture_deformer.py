"""StruKture's DeFormer runner: a second stem engine beside Demucs (run by the app with the stem engine's Python).

DeFormer (https://github.com/facebookresearch/DeFormer, Meta, CC BY-NC 4.0) separates a song into twelve stems. None of it
is part of StruKture: `--install` downloads its code and its two released models from Meta's own pages into the stem
engine's folder, and a separation runs from there, offline.

  strukture_deformer.py --install --home <folder>
      Downloads the pinned source and models, checks each model's SHA-256 and writes <folder>/deformer.json last: an
      install cut short leaves no such file, so the app never takes half of one for the whole. A model that is already
      there and matches is kept, so one downloaded by hand works too.

  strukture_deformer.py --home <folder> --model deformer-m|deformer-s [--device cuda|cpu] -o <folder> <song>
      Writes DRUMS, BASS and VOCALS as DeFormer gives them, the other nine as stems of their own, and OTHER, the nine added
      up: DRUMS + BASS + VOCALS + OTHER is the song, as it is with Demucs. One of the nine that is never more than a faint
      trace is left out: it is still in OTHER. The app runs it on an NVIDIA GPU only: a CPU takes about a minute for every
      second of song.

While the GPU works, <folder>/gpu-run.json stands. If the computer goes down in the middle, the file is still there after the
restart and DeFormer refuses the GPU (exit 8) until it is installed again, rather than take the computer down a second time.
The app removes the file of a run it stopped itself.
"""
from __future__ import annotations

import argparse
import hashlib
import http.client
import io
import json
import os
import shutil
import ssl
import sys
import time
import urllib.error
import urllib.request
import wave
import zipfile
from pathlib import Path
from typing import Any, Callable, Iterable

# DeFormer 1.0.0
COMMIT = "479901744958475bca09d0c1e52ae088752fb056"
SOURCE_URL = f"https://github.com/facebookresearch/DeFormer/archive/{COMMIT}.zip"
MODELS_REVISION = "5e8783ca563f997dc697bc10c0241a1e42d63ee7"
MODELS_URL = f"https://huggingface.co/facebook/DeFormer/resolve/{MODELS_REVISION}/"
MODELS: dict[str, dict[str, Any]] = {
    "deformer-s": {"file": "deformer_s.pt", "bytes": 184163829,
                   "sha256": "b29e871046261030f0d8a589d7d5f6db57b5779897cd9c0c4ede0c9f18dd2718"},
    "deformer-m": {"file": "deformer_m.pt", "bytes": 610106807,
                   "sha256": "71e7349625f591af13ecfb2a6dee3411f80609be7066bb278826ef0952d6f7ae"},
}
MARKER = "deformer.json"
ROWS_AT_ONCE = 32  # how much of a window the largest layers work on at a time (see in_small_pieces)
NEEDS_GB = {"deformer-s": 7, "deformer-m": 10}  # graphics memory free at the start that a run was seen to manage with
GPU_RUN = "gpu-run.json"  # stands while the GPU works; NativeStemSeparator.cpp knows the name, and exit 8, too

BASE = ("drums", "bass", "vocals")
# what DeFormer hears inside Demucs' OTHER, in the order the STEMS panel shows them
PARTS = ("e_guitar", "ac_guitar", "piano", "keys", "strings", "wind", "pitched_perc", "sitar", "sfx")
# a part whose loudest second stays this far (dB, RMS) under the song's is a trace of the others: the song does not have it
FAINT_DB = 35.0

Fetch = Callable[[str, Any, Callable[[int], None]], None]


def say(text: str) -> None:
    print(text, flush=True)


# ---------- install ----------

def _context() -> ssl.SSLContext:
    context = ssl.create_default_context()
    try:  # python.org's Python on a Mac has no certificates of its own
        import certifi
        context.load_verify_locations(certifi.where())
    except (ImportError, OSError):
        pass
    return context


def fetch(url: str, out: Any, progress: Callable[[int], None]) -> None:
    """Stream `url` into the open file `out`, telling `progress` how many bytes are in."""
    with urllib.request.urlopen(url, timeout=60, context=_context()) as reply:
        done = 0
        while chunk := reply.read(1 << 20):
            out.write(chunk)
            done += len(chunk)
            progress(done)


def sha256_of(path: Path) -> str:
    digest = hashlib.sha256()
    with open(path, "rb") as file:
        while chunk := file.read(1 << 20):
            digest.update(chunk)
    return digest.hexdigest()


def unpack_source(archive: bytes, target: Path) -> None:
    """DeFormer's package and its licence out of GitHub's zip into `target`; nothing else, and nothing outside it."""
    fresh = target.with_name(target.name + ".new")
    shutil.rmtree(fresh, ignore_errors=True)
    with zipfile.ZipFile(io.BytesIO(archive)) as bundle:
        for entry in bundle.infolist():
            parts = entry.filename.split("/")[1:]  # without "DeFormer-<commit>/"
            if entry.is_dir() or not parts or not (parts[0] == "deformer" or parts == ["LICENSE"]):
                continue
            if any(part in ("", ".", "..") or "\\" in part or ":" in part for part in parts):
                raise ValueError(f"unexpected name in the archive: {entry.filename}")
            file = fresh.joinpath(*parts)
            file.parent.mkdir(parents=True, exist_ok=True)
            file.write_bytes(bundle.read(entry))
    if not (fresh / "deformer" / "__init__.py").is_file():
        shutil.rmtree(fresh, ignore_errors=True)
        raise ValueError("the archive holds no deformer package")
    shutil.rmtree(target, ignore_errors=True)
    fresh.replace(target)


def install(home: Path, get: Fetch = fetch) -> int:
    home.mkdir(parents=True, exist_ok=True)
    marker = home / MARKER
    say("== DeFormer (Meta, CC BY-NC 4.0: non-commercial use) ==")
    try:
        say("::progress 2 downloading DeFormer's code")
        archive = io.BytesIO()
        get(SOURCE_URL, archive, lambda _done: None)
        marker.unlink(missing_ok=True)  # not before: with no network, a DeFormer that works stays
        unpack_source(archive.getvalue(), home / "src")
        say(f"DeFormer {COMMIT[:12]} unpacked")

        total, before = sum(m["bytes"] for m in MODELS.values()), 0
        for name, model in MODELS.items():
            path = home / model["file"]
            size = f"{model['bytes'] // 1_000_000} MB"
            if path.is_file() and path.stat().st_size == model["bytes"] and sha256_of(path) == model["sha256"]:
                say(f"{name} is already here")
            else:
                say(f"downloading {name} ({size})...")
                part, last = path.with_suffix(".part"), -1

                def progress(done: int, start: int = before, label: str = f"downloading {name} ({size})") -> None:
                    nonlocal last
                    percent = 5 + int(90 * min(1.0, (start + done) / total))
                    if percent != last:
                        last = percent
                        say(f"::progress {percent} {label}")

                try:
                    with open(part, "wb") as out:
                        get(MODELS_URL + model["file"], out, progress)
                    if sha256_of(part) != model["sha256"]:
                        raise ValueError(f"{model['file']} arrived damaged (its SHA-256 is not the released one)")
                    part.replace(path)
                finally:
                    part.unlink(missing_ok=True)
            before += model["bytes"]
    except urllib.error.HTTPError as error:
        hint = f" - Meta's page now wants a sign-in: download the .pt files there yourself, put them in {home} and run this again" \
            if error.code in (401, 403) else ""
        say(f"ERROR: {error.url} answered {error.code}{hint}")
        return 3
    except (OSError, ValueError, http.client.HTTPException, zipfile.BadZipFile) as error:
        say(f"ERROR: DeFormer did not install: {error}")
        return 3

    say("::progress 97 checking that it starts")
    sys.path.insert(0, str(home / "src"))
    try:
        import deformer
    except Exception as error:  # noqa: BLE001 - whatever its import trips over is the reason to show
        say(f"ERROR: DeFormer does not start in this Python ({error}) - REINSTALL STEM ENGINE, then INSTALL DEFORMER")
        return 4
    written = marker.with_suffix(".tmp")
    # the app reads the models' files and hashes from here, and checks the model again before and after every separation
    models = {name: {"file": model["file"], "sha256": model["sha256"]} for name, model in MODELS.items()}
    written.write_text(json.dumps({"version": deformer.__version__, "commit": COMMIT, "models": models}) + "\n", encoding="utf-8")
    written.replace(marker)
    (home / GPU_RUN).unlink(missing_ok=True)  # installed again: the GPU may try again
    say("::progress 100 done")
    say(f"deformer {deformer.__version__}")
    return 0


# ---------- separate ----------

def loudest_second_db(wav: Any, rate: int) -> float:
    """RMS of the loudest whole second of [channels, samples], in dBFS (-inf when it is all zeros)."""
    import torch
    power = wav.float().pow(2).mean(0)
    pad = -power.shape[-1] % rate
    seconds = torch.nn.functional.pad(power, (0, pad)).reshape(-1, rate).mean(1)
    top = float(seconds.max()) if seconds.numel() else 0.0
    return 10 * float(torch.log10(torch.tensor(top))) if top > 0 else float("-inf")


def stems_to_write(stems: dict[str, Any], rate: int) -> Iterable[tuple[str, Any]]:
    """(name, audio) of each file: the three, OTHER (the sum of every part, faint ones too), then the parts that play."""
    song = loudest_second_db(sum(stems[name] for name in BASE + PARTS), rate)
    for name in BASE:
        yield name, stems[name]
    yield "other", sum(stems[name] for name in PARTS)
    for name in PARTS:
        part = loudest_second_db(stems[name], rate)
        if part > float("-inf") and part >= song - FAINT_DB:
            yield name, stems[name]


def read_song(path: Path) -> tuple[Any, int]:
    """[channels, samples] and the rate, read the way Demucs reads it: sphn, then FFmpeg for what sphn cannot."""
    import sphn
    import torch
    try:
        data, rate = sphn.read(str(path))
        return torch.from_numpy(data), int(rate)
    except Exception:  # noqa: BLE001 - sphn's own errors have no common class
        from demucs.audio import AudioFile
        song = AudioFile(path)
        return song.read(streams=0), song.samplerate()


def write_wav(path: Path, wav: Any, rate: int) -> None:
    """16-bit PCM, as Demucs writes its stems."""
    pcm = (wav.clamp(-1, 1) * 32767).round().short().t().contiguous().cpu().numpy()
    with wave.open(str(path), "wb") as out:
        out.setnchannels(wav.shape[0])
        out.setsampwidth(2)
        out.setframerate(rate)
        out.writeframes(pcm.astype("<i2").tobytes())


def booted_at() -> float:
    """When this computer started, as time.time() counts."""
    clock = getattr(time, "CLOCK_BOOTTIME", None)  # Linux: its monotonic clock stands still while the computer sleeps
    return time.time() - (time.monotonic() if clock is None else time.clock_gettime(clock))


def in_small_pieces(model: Any) -> None:
    """Have DeFormer's largest layers work through a window piece by piece, where Meta's code takes all twelve stems at once:
    a fraction of the memory. The fusion layers take one stem at a time, and the layers between them ROWS_AT_ONCE rows. No
    stem looks at another in the first, and no row at another in the second, so the audio is the same but for rounding."""
    import torch

    def by_stem(whole: Callable[[Any, Any], Any]) -> Callable[[Any, Any], Any]:
        return lambda x, skip: torch.cat([whole(*one) for one in zip(x.split(1), skip.split(1))])

    def by_rows(whole: Callable[[Any], Any]) -> Callable[[Any], Any]:
        # [..., tokens, channels]: attention looks along the tokens, and the MLP at one token
        return lambda x: torch.cat([whole(rows) for rows in x.flatten(0, -3).split(ROWS_AT_ONCE)]).view(x.shape)

    for fusion in model.fusions:
        fusion._fuse = by_stem(fusion._fuse)
    for block in model.bottleneck.blocks:
        for layer in (block.time_attn, block.freq_attn, block.mlp):
            layer.forward = by_rows(layer.forward)


def separate(home: Path, model_name: str, device: str, out: Path, song: Path) -> int:
    if device != "cuda":
        return run(home, model_name, device, out, song)
    standing = home / GPU_RUN
    if standing.is_file() and standing.stat().st_mtime < booted_at():
        say("ERROR: this computer restarted in the middle of the last DeFormer run, so DeFormer leaves the GPU alone. "
            "Choose Stems made by > Demucs, or update the graphics driver and REINSTALL DEFORMER to try again")
        return 8
    with open(standing, "w", encoding="utf-8") as file:
        file.write(json.dumps({"model": model_name}) + "\n")
        file.flush()
        os.fsync(file.fileno())  # on the disk before the GPU starts: a computer that goes down writes nothing more
    try:
        return run(home, model_name, device, out, song)
    finally:
        standing.unlink(missing_ok=True)


def run(home: Path, model_name: str, device: str, out: Path, song: Path) -> int:
    sys.path.insert(0, str(home / "src"))
    import torch
    from deformer import Separator, load_model

    if device == "cuda" and not torch.cuda.is_available():
        say("ERROR: DeFormer needs the NVIDIA GPU, and PyTorch does not see one")
        return 5
    free = 0
    if device == "cuda":
        # Past the card's own memory Windows does not refuse: it goes on in the PC's, over the bus, and the GPU hangs. Under
        # this limit PyTorch gives back what it only keeps for later, and fails with an error when that is not enough.
        free, total = torch.cuda.mem_get_info()
        torch.cuda.set_per_process_memory_fraction(0.9 * free / total)
    say(f"loading {model_name}")
    model = load_model(home / MODELS[model_name]["file"], device)
    in_small_pieces(model)
    missing = [name for name in BASE + PARTS if name not in model.cfg.sources]
    if missing:
        say(f"ERROR: this DeFormer model has no {', '.join(missing)}")
        return 6
    try:
        wav, rate = read_song(song)
    except Exception as error:  # noqa: BLE001 - said in one line, not a traceback
        say(f"ERROR: could not read {song.name}: {error}")
        return 7
    wav = wav[:2]
    separator = Separator(model)
    frames = -(-wav.shape[-1] * model.cfg.sample_rate // rate)
    windows, done = len(separator._window_starts(max(frames, model.cfg.segment_samples))), 0

    on = "GPU" if device == "cuda" else "CPU"

    def tell(*_: Any) -> None:
        nonlocal done
        done += 1
        say(f"separating with DeFormer on the {on}: {min(99, 100 * done // windows)}%")

    model.register_forward_hook(tell)
    say(f"separating with DeFormer on the {on}: 0%")
    try:
        stems = separator.separate(wav, rate)
    except torch.cuda.OutOfMemoryError:
        say(f"ERROR: the GPU ran out of memory: {free / 2**30:.0f} GB was free, and this model needs about "
            f"{NEEDS_GB[model_name]}. Close the programs that use the graphics card"
            + (", or choose DeFormer small" if model_name != "deformer-s" else ""))
        return 9
    say("writing the stems")
    out.mkdir(parents=True, exist_ok=True)
    written = []
    for name, audio in stems_to_write(stems, rate):
        write_wav(out / f"{name}.wav", audio, rate)
        written.append(name)
    say(f"wrote {', '.join(written)}")
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="DeFormer for StruKture's stem engine")
    parser.add_argument("--home", type=Path, required=True)
    parser.add_argument("--install", action="store_true")
    parser.add_argument("--model", choices=sorted(MODELS), default="deformer-m")
    parser.add_argument("--device", choices=("cuda", "cpu"), default="cuda")
    parser.add_argument("-o", "--out", type=Path)
    parser.add_argument("song", type=Path, nargs="?")
    args = parser.parse_args(argv)
    if args.install:
        return install(args.home)
    if args.out is None or args.song is None:
        parser.error("a separation needs -o <folder> and a song")
    return separate(args.home, args.model, args.device, args.out, args.song)


if __name__ == "__main__":
    sys.exit(main())
