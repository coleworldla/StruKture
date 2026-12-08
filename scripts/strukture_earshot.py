#!/usr/bin/env python3
"""EARSHOT for StruKture's MCP server: models hear songs, stems and audio files [0.46.0].

earshot (https://github.com/Leonxlnx/earshot, MIT, pinned by Settings › MCP › INSTALL EARSHOT) turns sound into
evidence a model can reason about: what a stretch sounds like in words, how well a description fits it, where the
moments are, a listening transcript, an annotated picture, exact loudness. It runs on the CPU from two open models
(CLAP and an AudioSet tagger, about 1.1 GB, fetched by the installer) and never uploads anything.

strukture_mcp.py hands it a listen order when the app answers an earshot_* call with one ({"earshot": {...}}): the app
resolved the song, stem, section and span, checked that EARSHOT is on and wrote the call's LOG line. The Listener here,
in the MCP server, keeps the jobs: it hands a listen that takes longer than the call may wait back as a job the model
asks for again (earshot_result), and when a listen ends `on_done` writes its LOG line. earshot itself runs in a worker
process of its own (Worker, `--serve`), in the stem engine's Python, below normal priority: it runs earshot's own MCP
tool functions (so a model reads exactly what earshot's server gives) and keeps the models warm for the life of the
MCP session. Nothing that loads numpy may run in the MCP server: see Worker.

Two things earshot does not do on its own: it decodes every file with ffmpeg, which a show computer seldom has, so
WAV / AIFF / FLAC / OGG / MP3 are decoded with soundfile here (ffmpeg is still used for the rest when it is on PATH);
and a song with timecode on one channel is heard from its music side only (a one-channel WAV written once).

    python strukture_earshot.py --probe      # one JSON line: version, models, home, decoder (Settings › MCP status)
    python strukture_earshot.py --serve      # the worker: one listen order per line in, one answer per line out
"""
from __future__ import annotations

import atexit
import base64
import contextlib
import hashlib
import importlib.metadata
import importlib.util
import json
import os
import queue
import shutil
import subprocess
import sys
import threading
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Callable

# what INSTALL EARSHOT installs (install_earshot.ps1 / .sh pin the same commit)
EARSHOT_VERSION = "0.4.0"
EARSHOT_COMMIT = "591fa3e028032e6dce56620a20e932e35667e8d8"

# the models and caches live beside the stem engine: <stem-engine>/earshot (the installer fetches into the same place)
HOME = Path(os.environ.get("EARSHOT_HOME") or (Path(sys.prefix) / "earshot"))

# earshot's tool functions per op, and the arguments each takes from a listen order
OPS: dict[str, tuple[str, ...]] = {
    "describe": ("path", "start", "end", "top", "full"),
    "match": ("path", "query", "alts", "start", "end", "full"),
    "find": ("path", "query", "top", "kind", "start", "end", "full"),
    "timeline": ("path", "start", "end", "detail", "full"),
    "sheet": ("path", "start", "end", "detail", "include_image", "full"),
    "measure": ("path", "start", "end", "music", "full"),
    "ab": ("a", "b", "query", "a_start", "a_end", "b_start", "b_end", "full"),
}
# ops that load the models (measure is meters only)
MODEL_OPS = frozenset({"describe", "match", "find", "timeline", "sheet", "ab"})
SOUNDFILE_EXTS = frozenset({".wav", ".wave", ".aif", ".aiff", ".aifc", ".flac", ".ogg", ".oga", ".opus", ".mp3"})
DEFAULT_WAIT_S = 45.0
# under the 60 s a client such as Codex gives a tool call by default: a longer listen is a job (earshot_result)
MAX_WAIT_S = 55.0
KEEP_JOBS = 20
MONO_GAIN = 0.5 ** 0.5   # ffmpeg's stereo downmix (-3 dB a channel): the convention earshot's models were calibrated on
NO_WINDOW = 0x08000000 if os.name == "nt" else 0   # CREATE_NO_WINDOW: no console window opens beside the show


class ListenError(Exception):
    """a readable refusal for the model (an MCP error result)"""


def configure_environment() -> None:
    """Point earshot at the stem engine's cache, offline: INSTALL EARSHOT fetched the models, and a show computer never
    downloads in the middle of a show. Set before earshot is imported (earshot.config reads them once)."""
    os.environ.setdefault("EARSHOT_HOME", str(HOME))
    os.environ.setdefault("EARSHOT_OFFLINE", "1")


def lower_priority() -> None:
    """The show comes first: earshot's worker process runs below normal priority, so its CPU work (torch, on several
    threads) never competes with StruKture's own audio and output."""
    try:
        if os.name == "nt":
            import ctypes  # noqa: PLC0415
            BELOW_NORMAL_PRIORITY_CLASS = 0x4000
            # typed: an untyped call cuts the process pseudo-handle to 32 bits and the change silently does nothing
            k32 = ctypes.WinDLL("kernel32")
            k32.GetCurrentProcess.restype = ctypes.c_void_p
            k32.SetPriorityClass.argtypes = [ctypes.c_void_p, ctypes.c_uint32]
            k32.SetPriorityClass(k32.GetCurrentProcess(), BELOW_NORMAL_PRIORITY_CLASS)
        else:
            os.nice(5)
    except Exception:  # noqa: BLE001 - a priority it could not lower never stops a listen
        pass


def installed_version() -> str | None:
    try:
        return importlib.metadata.version("earshot")
    except importlib.metadata.PackageNotFoundError:
        return None


def decoder_name() -> str:
    sf = importlib.util.find_spec("soundfile") is not None and importlib.util.find_spec("soxr") is not None
    ff = shutil.which("ffmpeg") is not None
    return "soundfile + ffmpeg" if sf and ff else "soundfile" if sf else "ffmpeg" if ff else "none"


def probe() -> dict[str, Any]:
    """What Settings › MCP shows: the installed earshot, whether both models are in the cache, where, how files are
    decoded. Filesystem and package metadata only (no torch import): quick enough for the app's engine check."""
    configure_environment()
    out: dict[str, Any] = {"earshot": True, "version": installed_version(), "pinned": EARSHOT_VERSION, "home": str(HOME),
                           "python": sys.executable, "models": False, "missing": [], "decoder": decoder_name()}
    if not out["version"]:
        return out
    try:
        from earshot import doctor  # noqa: PLC0415 - after configure_environment
        models = doctor.models()
        out["missing"] = [m for m, v in models.items() if not v.get("snapshot")]
        out["models"] = bool(models) and not out["missing"]
    except Exception as exc:  # noqa: BLE001
        out["error"] = f"{type(exc).__name__}: {exc}"
    return out


def probe_apart() -> dict[str, Any]:
    """probe() for the MCP server, in a process of its own (earshot's doctor imports numpy: see Worker)."""
    try:
        done = subprocess.run([sys.executable, str(Path(__file__).resolve()), "--probe"], stdin=subprocess.DEVNULL,
                              capture_output=True, text=True, timeout=60, creationflags=NO_WINDOW)
        return json.loads(done.stdout.strip().splitlines()[-1])
    except Exception as exc:  # noqa: BLE001
        return {"earshot": True, "version": installed_version(), "pinned": EARSHOT_VERSION, "home": str(HOME),
                "python": sys.executable, "models": False, "missing": [], "decoder": decoder_name(),
                "error": f"the probe did not answer: {type(exc).__name__}: {exc}"}


# ---------------------------------------------------------------------------------------------------------- decoding
def _decode_soundfile(path: str, sr: int, ch: int):
    """earshot.audio._decode without ffmpeg: float32 at `sr`, (n, 2) or (n,) — a mono file duplicated at unity gain,
    a stereo file summed at -3 dB a channel for mono, as earshot's ffmpeg decode does."""
    import numpy as np  # noqa: PLC0415
    import soundfile as sf  # noqa: PLC0415
    import soxr  # noqa: PLC0415

    x, rate = sf.read(path, dtype="float32", always_2d=True)
    x = x[:, :2]
    if rate != sr:
        x = soxr.resample(x, rate, sr, quality="HQ").astype(np.float32)
    if ch == 1:
        return np.ascontiguousarray(x[:, 0] if x.shape[1] == 1 else (x[:, 0] + x[:, 1]) * MONO_GAIN, dtype=np.float32)
    if x.shape[1] == 1:
        x = np.repeat(x, 2, axis=1)
    return np.ascontiguousarray(x, dtype=np.float32)


def _probe_soundfile(path: str) -> dict[str, Any]:
    """earshot.audio.probe without ffprobe (timeline reads channels and whether there is a picture)"""
    import soundfile as sf  # noqa: PLC0415

    try:
        info = sf.info(path)
    except Exception as exc:  # noqa: BLE001
        return {"probe_error": str(exc)[:200]}
    sub = str(info.subtype or "").upper()
    return {"codec": str(info.format or "").lower(), "src_rate": int(info.samplerate), "channels": int(info.channels),
            "kbps": None, "lossy": sub in ("MPEG_LAYER_III", "VORBIS", "OPUS"), "duration": round(float(info.duration), 3),
            "has_video": False}


def install_decoder(audio: Any) -> None:
    """Route earshot's decoding through soundfile for the formats it reads; anything else (m4a, aac, video) still goes
    to ffmpeg when one is on PATH, else the error says which formats need none."""
    if getattr(audio, "_strukture_decoder", False):
        return
    ffmpeg_decode, ffmpeg_channels, ffprobe = audio._decode, audio._src_channels, audio.probe

    def decode(path, sr, ch):
        if Path(path).suffix.lower() in SOUNDFILE_EXTS:
            try:
                return _decode_soundfile(path, sr, ch)
            except Exception as exc:  # noqa: BLE001
                if not shutil.which("ffmpeg"):
                    raise audio.AudioError(f"cannot decode {path}: {type(exc).__name__}: {exc}") from None
        elif not shutil.which("ffmpeg"):
            raise audio.AudioError(f"cannot decode {Path(path).suffix or 'this file'} without ffmpeg: WAV, AIFF, FLAC, OGG "
                                   "and MP3 need none; install ffmpeg (winget install Gyan.FFmpeg) for the rest")
        return ffmpeg_decode(path, sr, ch)

    def src_channels(path):
        if Path(path).suffix.lower() in SOUNDFILE_EXTS or not shutil.which("ffprobe"):
            info = _probe_soundfile(path)
            return int(info.get("channels") or 0)
        return ffmpeg_channels(path)

    def probe_file(path):
        if shutil.which("ffprobe"):
            return ffprobe(path)
        return _probe_soundfile(path)

    audio._decode, audio._src_channels, audio.probe = decode, src_channels, probe_file
    audio._strukture_decoder = True


def music_side(path: str, side: str | None) -> str:
    """The file earshot should hear: the song itself, or — for a song with timecode on one channel — a one-channel WAV
    of its music side, written once into <home>/sides/<key> (keyed on the file's path, size and modification time) and
    named after the song, so earshot's answers name it: "Fathom (left).wav"."""
    if side not in ("left", "right"):
        return path
    st = os.stat(path)
    key = hashlib.sha1(f"{os.path.abspath(path)}|{st.st_size}|{st.st_mtime_ns}".encode()).hexdigest()[:16]
    out = HOME / "sides" / key / f"{Path(path).stem[:60]} ({side}).wav"
    if out.is_file():
        return str(out)
    import soundfile as sf  # noqa: PLC0415

    x, rate = sf.read(path, dtype="float32", always_2d=True)
    col = x[:, 0] if side == "left" or x.shape[1] == 1 else x[:, 1]
    out.parent.mkdir(parents=True, exist_ok=True)
    tmp = out.with_suffix(f".{os.getpid()}.tmp.wav")
    sf.write(str(tmp), col, rate, subtype="FLOAT")
    os.replace(tmp, out)
    return str(out)


# ------------------------------------------------------------------------------------------------------- listening
@dataclass
class Job:
    id: int
    op: str
    label: str
    order: dict[str, Any]
    started: float = field(default_factory=time.monotonic)
    done: threading.Event = field(default_factory=threading.Event)
    content: list[tuple[str, Any]] = field(default_factory=list)
    error: str | None = None
    seconds: float = 0.0
    collected: bool = False


@dataclass
class Reply:
    """What the MCP call answers: ("text", str) and ("image", jpeg bytes) parts, and whether it is an error."""
    content: list[tuple[str, Any]]
    is_error: bool = False


def _text(value: Any) -> tuple[str, str]:
    return ("text", value if isinstance(value, str) else json.dumps(value, ensure_ascii=False))


def _first_line(content: list[tuple[str, Any]]) -> str:
    for kind, value in content:
        if kind == "text":
            # sheet's answer opens with the PNG's path: the line worth logging is what was heard
            line = next((ln.strip() for ln in str(value).splitlines() if ln.strip() and not ln.startswith(("PNG:", "Wrote "))), "")
            return line if len(line) <= 200 else line[:200] + "…"
    return ""


class Listener:
    """The MCP server's side: one listen at a time, handed from its own thread to `runner(op, args, sides)` (the Worker:
    earshot's models are not shared between listens), the newest jobs kept for earshot_result. `on_done(job)` runs on
    that thread when a listen ends: strukture_mcp.py writes its LOG line."""

    def __init__(self, on_done: Callable[[Job], None] | None = None,
                 runner: Callable[[str, dict[str, Any], dict[str, str]], Any] | None = None, first_job: int | None = None):
        self.on_done = on_done
        self.runner = runner or Worker()
        self.jobs: dict[int, Job] = {}
        # numbered from somewhere new in each MCP server, so a job number from before a reconnect is unknown here rather
        # than another listen's
        self.next_id = first_job if first_job is not None else 100 * (1 + int.from_bytes(os.urandom(2), "big") % 90) + 1
        self.warm = False
        self.lock = threading.Lock()
        self.queue: queue.Queue[Job] = queue.Queue()
        self.thread = threading.Thread(target=self._loop, name="earshot", daemon=True)
        self.thread.start()

    # -- the order the app sent --------------------------------------------------------------------------------
    def handle(self, order: dict[str, Any]) -> Reply:
        try:
            op = str(order.get("op") or "")
            if op == "status":
                return Reply([_text(self.status(order.get("app")))])
            if op == "result":
                return self.result(order.get("job"), order.get("wait"))
            if op not in OPS:
                raise ListenError(f"unknown earshot op {op!r}")
            args = order.get("args") if isinstance(order.get("args"), dict) else {}
            bad = [k for k in args if k not in OPS[op]]
            if bad:
                raise ListenError(f"{op} does not take {', '.join(bad)}")
            job = self.submit(op, str(order.get("label") or op), order)
            return self.wait(job, order.get("wait"))
        except ListenError as exc:
            return Reply([_text(str(exc))], True)

    def submit(self, op: str, label: str, order: dict[str, Any]) -> Job:
        with self.lock:
            job = Job(self.next_id, op, label, order)
            self.next_id += 1
            self.jobs[job.id] = job
            for old in sorted(self.jobs)[:-KEEP_JOBS]:
                if self.jobs[old].done.is_set():
                    del self.jobs[old]
        self.queue.put(job)
        return job

    def wait(self, job: Job, wait: Any) -> Reply:
        try:
            seconds = float(DEFAULT_WAIT_S if wait is None else wait)
        except (TypeError, ValueError):
            raise ListenError("wait must be a number of seconds") from None
        if job.done.wait(max(0.0, min(MAX_WAIT_S, seconds))):
            return self._collect(job)
        so_far = time.monotonic() - job.started
        first = "" if self.warm or job.op not in MODEL_OPS else " The first listen of a session loads the models (20 to 60 s)."
        return Reply([_text({
            "listening": True, "job": job.id, "op": job.op, "heard": job.label, "seconds": round(so_far, 1),
            "queued": self.queue.qsize(),
            "hint": f"still listening.{first} Call earshot_result with job {job.id} to collect it (it waits up to {int(DEFAULT_WAIT_S)} s).",
        })])

    def result(self, job_id: Any, wait: Any) -> Reply:
        try:
            job = self.jobs.get(int(job_id))
        except (TypeError, ValueError):
            raise ListenError("job must be the number earshot gave") from None
        if job is None:
            known = ", ".join(str(j) for j in sorted(self.jobs)) or "none"
            raise ListenError(f"no earshot job {job_id} in this MCP session (jobs: {known}) — a job lives as long as the MCP server that ran it")
        return self.wait(job, wait)

    def _collect(self, job: Job) -> Reply:
        job.collected = True
        if job.error is not None:
            return Reply([_text(job.error)], True)
        note = f"(earshot {job.op} · {job.label} · heard in {job.seconds:.1f} s)"
        return Reply([*job.content, _text(note)])

    def status(self, app: Any = None) -> dict[str, Any]:
        info = probe_apart()
        with self.lock:
            jobs = [{"job": j.id, "op": j.op, "heard": j.label, "running": not j.done.is_set(),
                     "seconds": round((time.monotonic() - j.started) if not j.done.is_set() else j.seconds, 1),
                     "collected": j.collected, "error": j.error} for j in self.jobs.values()]
        return {**(app if isinstance(app, dict) else {}),
                "listener": {"python": info["python"], "version": info["version"], "pinned": info["pinned"],
                             "models": info["models"], "missing": info["missing"], "home": info["home"],
                             "decoder": info["decoder"], "warm": self.warm, "jobs": jobs,
                             **({"error": info["error"]} if info.get("error") else {})}}

    # -- the listening thread ------------------------------------------------------------------------------------
    def _loop(self) -> None:
        while True:
            job = self.queue.get()
            t0 = time.monotonic()
            try:
                with contextlib.redirect_stdout(sys.stderr):   # stdout is the MCP stream: nothing else may write to it
                    out = self.runner(job.op, *self._arguments(job))
                job.content = self._content(out)
                if job.op in MODEL_OPS:
                    self.warm = True
            except ListenError as exc:
                job.error = str(exc)
            except Exception as exc:  # noqa: BLE001 - earshot's ToolFailure and anything under it
                job.error = str(exc) if type(exc).__name__ == "ToolFailure" else f"{job.op} failed: {type(exc).__name__}: {exc}"
            job.seconds = time.monotonic() - t0
            job.done.set()
            if self.on_done:
                try:
                    self.on_done(job)
                except Exception:  # noqa: BLE001 - a LOG line that did not go out never fails the listen
                    pass

    @staticmethod
    def _content(out: Any) -> list[tuple[str, Any]]:
        if isinstance(out, list):   # the Worker's answer: (kind, value) parts already
            return [(str(kind), value) for kind, value in out]
        if isinstance(out, tuple) and len(out) == 2 and isinstance(out[1], (bytes, bytearray)):
            return [_text(out[0]), ("image", bytes(out[1]))]
        return [_text(out)]

    @staticmethod
    def _arguments(job: Job) -> tuple[dict[str, Any], dict[str, str]]:
        """The order's arguments (the files checked here) and the side each song file is heard from."""
        args = dict(job.order.get("args") or {})
        given = job.order.get("sides") if isinstance(job.order.get("sides"), dict) else {}
        sides: dict[str, str] = {}
        for key in ("path", "a", "b"):
            if isinstance(args.get(key), str):
                if not os.path.isfile(args[key]):
                    raise ListenError(f"no audio file at {args[key]}")
                if given.get(key) in ("left", "right"):
                    sides[key] = given[key]
        return {k: v for k, v in args.items() if v is not None}, sides


def _run_earshot(op: str, args: dict[str, Any], sides: dict[str, str]) -> Any:
    """One listen, in the worker: each song path swapped for the file earshot hears (its music side), then earshot."""
    if not installed_version():
        raise ListenError(f"earshot is not installed in this Python ({sys.executable}) — Settings › MCP › EARSHOT › "
                          "INSTALL EARSHOT, and start strukture_mcp.py with the stem engine's Python (the Settings › MCP snippets do)")
    configure_environment()
    args = {k: music_side(v, sides.get(k)) if k in sides else v for k, v in args.items()}
    from earshot import audio, mcp_server  # noqa: PLC0415 - after configure_environment
    install_decoder(audio)
    return getattr(mcp_server, f"tool_{op}")(**args)


class Worker:
    """earshot in a process of its own, started on the first listen and kept for the MCP session (the models stay warm).

    Not a thread of the MCP server: the server's stdin is the MCP stream, and on Windows the C runtime holds the stream's
    lock for as long as a read waits for the client's next message. A native library that touches it while it loads waits
    for that lock too — numpy's OpenBLAS does, so a first listen on a thread hung until the client happened to send
    something else. The worker reads one listen order at a time from its own pipe and answers it before it reads again,
    so nothing is waiting on its stdin while earshot loads. It runs below normal priority, writes what earshot and torch
    print to <home>/worker.log, and a worker that ended is started again by the next listen."""

    def __init__(self) -> None:
        self.proc: subprocess.Popen[str] | None = None
        self.log = HOME / "worker.log"
        atexit.register(self.close)

    def __call__(self, op: str, args: dict[str, Any], sides: dict[str, str]) -> list[tuple[str, Any]]:
        if not installed_version():
            _run_earshot(op, args, sides)   # says how to install it, without starting a process that cannot listen
        if self.proc is None or self.proc.poll() is not None:
            self.proc = self._start()
        try:
            self.proc.stdin.write(json.dumps({"op": op, "args": args, "sides": sides}, ensure_ascii=True) + "\n")
            self.proc.stdin.flush()
            answer = self.proc.stdout.readline()
        except (OSError, ValueError):
            answer = ""
        if not answer:
            try:
                code: Any = self.proc.wait(5)
            except subprocess.TimeoutExpired:
                self.proc.kill()
                code = "killed"
            self.proc = None
            raise ListenError(f"{op} failed: earshot's process ended (exit {code}, see {self.log}) — the next listen starts it again")
        reply = json.loads(answer)
        if "error" in reply:
            raise ListenError(reply["error"])
        return [(kind, base64.b64decode(value) if kind == "image" else value) for kind, value in reply["content"]]

    def _start(self) -> subprocess.Popen[str]:
        try:
            self.log.parent.mkdir(parents=True, exist_ok=True)
            err: Any = open(self.log, "w", encoding="utf-8")  # noqa: SIM115 - the worker holds it
        except OSError:
            err = subprocess.DEVNULL
        try:
            return subprocess.Popen([sys.executable, str(Path(__file__).resolve()), "--serve"], stdin=subprocess.PIPE,
                                    stdout=subprocess.PIPE, stderr=err, text=True, encoding="ascii", creationflags=NO_WINDOW)
        finally:
            if err is not subprocess.DEVNULL:
                err.close()

    def close(self) -> None:
        proc, self.proc = self.proc, None
        if proc is not None and proc.poll() is None:
            try:
                proc.stdin.close()   # the worker ends once it has answered what it was hearing
                proc.wait(2)
            except Exception:  # noqa: BLE001
                proc.kill()


def _answer(req: dict[str, Any]) -> dict[str, Any]:
    """The worker's answer to one listen order: its content parts (an image as base64), or the error a model reads."""
    op = str(req.get("op") or "")
    try:
        out = _run_earshot(op, dict(req.get("args") or {}), dict(req.get("sides") or {}))
        return {"content": [[k, base64.b64encode(v).decode("ascii") if k == "image" else v] for k, v in Listener._content(out)]}
    except ListenError as exc:
        return {"error": str(exc)}
    except Exception as exc:  # noqa: BLE001 - earshot's ToolFailure and anything under it
        return {"error": str(exc) if type(exc).__name__ == "ToolFailure" else f"{op} failed: {type(exc).__name__}: {exc}"}


def serve() -> int:
    """--serve, the Worker's process: a listen order per line on stdin, its answer on one line of stdout."""
    lower_priority()
    answers = os.fdopen(os.dup(sys.stdout.fileno()), "w", encoding="ascii", newline="\n")
    os.dup2(sys.stderr.fileno(), sys.stdout.fileno())   # what earshot, torch or a library prints goes to the log
    sys.stdout = sys.stderr
    for line in sys.stdin:
        try:
            req = json.loads(line)
        except ValueError:
            continue
        try:
            answers.write(json.dumps(_answer(req), ensure_ascii=True) + "\n")
            answers.flush()
        except OSError:   # the MCP server has gone
            return 0
    return 0


def mcp_content(reply: Reply) -> list[dict[str, Any]]:
    """MCP content parts of a reply (a JPEG as base64 image content)."""
    parts: list[dict[str, Any]] = []
    for kind, value in reply.content:
        if kind == "image":
            parts.append({"type": "image", "data": base64.b64encode(value).decode("ascii"), "mimeType": "image/jpeg"})
        else:
            parts.append({"type": "text", "text": str(value)})
    return parts


def log_line(job: Job) -> str:
    """The LOG line of a listen that ended (strukture_mcp.py writes it through the app's log tool)."""
    if job.error is not None:
        return f"EARSHOT could not hear {job.label} ({job.op}, job {job.id}): {job.error[:200]}"
    head = _first_line(job.content)
    return f"EARSHOT heard {job.label} ({job.op}, job {job.id}, {job.seconds:.1f} s){': ' + head if head else ''}"


def main(argv: list[str] | None = None) -> int:
    args = list(sys.argv[1:] if argv is None else argv)
    if args[:1] == ["--probe"]:
        print(json.dumps(probe(), ensure_ascii=True))
        return 0
    if args[:1] == ["--serve"]:
        return serve()
    print(__doc__.strip().splitlines()[-1].strip(), file=sys.stderr)
    return 2


if __name__ == "__main__":
    raise SystemExit(main())
