#!/usr/bin/env python3
"""Optional local worker for StruKture's durable helper-job spool.

Only the ``timed_transcript`` job type is implemented.  The worker never
downloads a model, uploads audio, accepts arbitrary commands, or mutates the
source stem.  Faster Whisper is imported lazily by the production provider;
tests use an in-memory fake provider.
"""

from __future__ import annotations

import argparse
from difflib import SequenceMatcher
import hashlib
import json
import math
import os
import sys
import tempfile
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable, Iterable


MAX_RECORD_BYTES = 1024 * 1024
TRANSCRIPT_SCHEMA = "strukture.timed_transcript.v1"
REQUEST_SCHEMA = "strukture.helper_job_request.v1"
STATUS_SCHEMA = "strukture.helper_job_status.v1"
RESULT_SCHEMA = "strukture.helper_job_result.v1"


def utc_now() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat()


def file_sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for block in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


def tree_sha256(path: Path) -> str:
    expanded = path.expanduser()
    if expanded.is_symlink():
        raise ValueError("model path must not be a symlink")
    resolved = expanded.resolve(strict=True)
    if resolved.is_file():
        return file_sha256(resolved)
    if not resolved.is_dir():
        raise ValueError("model path must be a regular file or directory")
    digest = hashlib.sha256()
    file_count = 0
    for child in sorted(resolved.rglob("*")):
        if child.is_symlink():
            raise ValueError(f"model tree contains symlink: {child}")
        if not child.is_file():
            continue
        file_count += 1
        if file_count > 100_000:
            raise ValueError("model tree exceeds the bounded file count")
        relative = child.relative_to(resolved).as_posix().encode("utf-8")
        digest.update(len(relative).to_bytes(4, "big"))
        digest.update(relative)
        digest.update(bytes.fromhex(file_sha256(child)))
    if file_count == 0:
        raise ValueError("model directory is empty")
    return digest.hexdigest()


def read_json_bounded(path: Path) -> dict[str, Any]:
    if path.is_symlink() or not path.is_file():
        raise ValueError(f"helper record is not a regular file: {path}")
    if path.stat().st_size > MAX_RECORD_BYTES:
        raise ValueError(f"helper record exceeds {MAX_RECORD_BYTES} bytes: {path.name}")
    value = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(value, dict):
        raise ValueError(f"helper record must be an object: {path.name}")
    return value


def write_json_atomic(path: Path, value: dict[str, Any]) -> None:
    """Write via a temp file + rename. On Windows, MoveFileEx(REPLACE_EXISTING) fails with "Access is denied"
    while any other process (the host polling status.json, an antivirus scanner) has the target open, so the
    rename is retried with backoff and, as a last resort, the file is written in place."""
    path.parent.mkdir(parents=True, exist_ok=True)
    text = json.dumps(value, indent=2, sort_keys=True) + "\n"
    with tempfile.NamedTemporaryFile(
        mode="w", encoding="utf-8", prefix=path.name + ".", suffix=".tmp",
        dir=path.parent, delete=False,
    ) as handle:
        handle.write(text)
        temporary = Path(handle.name)
    last_error: Exception | None = None
    for attempt in range(40):
        try:
            os.replace(temporary, path)
            return
        except PermissionError as exc:
            last_error = exc
            time.sleep(min(0.25, 0.01 * (attempt + 1)))
    try:
        path.write_text(text, encoding="utf-8")
    finally:
        try:
            temporary.unlink()
        except OSError:
            pass
    if not path.is_file():
        raise last_error or OSError(f"could not write {path}")


def write_status(job_directory: Path, payload: dict[str, Any]) -> None:
    """Heartbeats are best effort: a status write that still cannot land must not fail the job."""
    try:
        write_json_atomic(job_directory / "status.json", payload)
    except OSError as exc:
        sys.stderr.write(f"status heartbeat skipped: {exc}\n")


def status_payload(job_id: str, state: str, progress: float, message: str, stage: str) -> dict[str, Any]:
    return {
        "schema": STATUS_SCHEMA,
        "jobId": job_id,
        "state": state,
        "stage": stage,
        "progress01": min(1.0, max(0.0, float(progress))),
        "message": str(message)[:1000],
        "heartbeatAt": utc_now(),
        "heartbeatAtMs": int(time.time() * 1000),
        "restartRecoverable": state not in {"complete", "failed", "cancelled"},
    }


def object_value(value: Any, name: str, fallback: Any = None) -> Any:
    if isinstance(value, dict):
        return value.get(name, fallback)
    return getattr(value, name, fallback)


def numeric_time(value: Any, fallback: float) -> float:
    return float(fallback if value is None else value)


def normalized_word(word: Any, prior_start: float) -> tuple[dict[str, Any], float]:
    raw_start = numeric_time(object_value(word, "start", None), prior_start)
    raw_end = numeric_time(object_value(word, "end", None), raw_start)
    start = max(prior_start, raw_start, 0.0)
    end = max(start, raw_end)
    probability = object_value(word, "probability", object_value(word, "confidence", None))
    result = {
        "text": str(object_value(word, "word", object_value(word, "text", ""))),
        "rawStartSec": raw_start,
        "rawEndSec": raw_end,
        "startSec": start,
        "endSec": end,
        "confidence": None if probability is None else min(1.0, max(0.0, float(probability))),
    }
    return result, start


def loop_period(tokens: list[str]) -> int:
    """Smallest period 1-6 with which a long, low-variety token list repeats (0 = not a loop).
    Whisper turns a 30 s vocal chop into "a problem a problem ..." at four words a second; the
    single-token rule in judge_segment misses two-token loops like that."""
    n = len(tokens)
    if n < 16 or len(set(tokens)) * 4 > n:
        return 0
    for p in range(1, 7):
        if n - p < 8:
            break
        same = sum(1 for i in range(n - p) if tokens[i] == tokens[i + p])
        if same >= 0.9 * (n - p):
            return p
    return 0


def trim_loop(segment: Any) -> Any:
    """A decoded loop keeps its first two cycles (at most 8 words) at their real time; the rest is dropped.
    The hook still shows up where it starts instead of a 35 s wall of the same two words."""
    words = list(object_value(segment, "words", []) or [])
    tokens = ["".join(ch for ch in str(object_value(w, "word", object_value(w, "text", ""))).lower() if ch.isalnum()) for w in words]
    period = loop_period([t for t in tokens if t])
    if not period:
        return segment
    keep = min(len(words), max(2, 2 * period), 8)
    kept = words[:keep]
    last_end = object_value(kept[-1], "end", object_value(kept[-1], "endSec", None))
    text = " ".join(str(object_value(w, "word", object_value(w, "text", ""))).strip() for w in kept)
    trimmed = {
        "start": object_value(segment, "start", object_value(segment, "startSec", 0.0)),
        "end": float(last_end) if last_end is not None else object_value(segment, "end", 0.0),
        "text": text,
        "words": kept,
        "loopTrimmed": len(words) - keep,
    }
    for key in ("avg_logprob", "no_speech_prob", "compression_ratio", "temperature"):
        value = object_value(segment, key, None)
        if value is not None:
            trimmed[key] = value
    return trimmed


def normalize_segments(segments: Iterable[Any], heartbeat: Callable[[int], None], cancelled: Callable[[], bool]) -> list[dict[str, Any]]:
    rows: list[dict[str, Any]] = []
    prior_segment_start = 0.0
    for index, segment in enumerate(segments):
        if cancelled():
            raise InterruptedError("transcript job cancelled")
        segment = trim_loop(segment)
        raw_start = numeric_time(object_value(segment, "start", None), prior_segment_start)
        raw_end = numeric_time(object_value(segment, "end", None), raw_start)
        start = max(prior_segment_start, raw_start, 0.0)
        end = max(start, raw_end)
        words: list[dict[str, Any]] = []
        prior_word_start = start
        for word in list(object_value(segment, "words", []) or []):
            normalized, prior_word_start = normalized_word(word, prior_word_start)
            words.append(normalized)
        row: dict[str, Any] = {
            "index": index,
            "rawStartSec": raw_start,
            "rawEndSec": raw_end,
            "startSec": start,
            "endSec": end,
            "text": str(object_value(segment, "text", "")),
            "words": words,
        }
        if object_value(segment, "loopTrimmed", 0):
            row["loopTrimmed"] = int(object_value(segment, "loopTrimmed", 0))
        for src, dst in (("avg_logprob", "avgLogprob"), ("no_speech_prob", "noSpeechProb"), ("compression_ratio", "compressionRatio"), ("temperature", "temperature")):
            value = object_value(segment, src, None)
            if value is not None:
                try:
                    row[dst] = float(value)
                except (TypeError, ValueError):
                    pass
        rows.append(row)
        prior_segment_start = start
        heartbeat(index + 1)
    return rows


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


def lower_process_priority() -> None:
    """Transcription must never fight the show for CPU: below-normal priority on Windows, nice(5) elsewhere."""
    try:
        if os.name == "nt":
            import ctypes  # noqa: PLC0415

            # typed: an untyped call cuts the process pseudo-handle to 32 bits and the change silently does nothing
            kernel32 = ctypes.WinDLL("kernel32")  # type: ignore[attr-defined]
            kernel32.GetCurrentProcess.restype = ctypes.c_void_p
            kernel32.SetPriorityClass.argtypes = [ctypes.c_void_p, ctypes.c_uint32]
            kernel32.SetPriorityClass(kernel32.GetCurrentProcess(), 0x00004000)  # BELOW_NORMAL_PRIORITY_CLASS
        else:
            os.nice(5)
    except Exception:  # noqa: BLE001 - best effort
        pass


def bounded_cpu_threads() -> int:
    """Half the cores, at most 8: keeps the machine responsive while a song transcribes on the CPU."""
    return max(1, min(8, (os.cpu_count() or 2) // 2))


def faster_whisper_provider(model_path: Path, options: dict[str, Any]) -> Any:
    add_cuda_dll_dirs()
    lower_process_priority()
    try:
        from faster_whisper import WhisperModel  # type: ignore
    except ImportError as exc:  # pragma: no cover - optional developer dependency
        raise RuntimeError("faster-whisper is not installed in the optional helper environment") from exc
    device = str(options.get("device") or "auto")
    if device not in {"auto", "cpu", "cuda"}:
        raise ValueError("transcript device must be auto, cpu, or cuda")
    compute_type = str(options.get("computeType") or "default")
    kwargs: dict[str, Any] = {}
    if device == "cpu":
        kwargs["cpu_threads"] = bounded_cpu_threads()
    return WhisperModel(
        str(model_path),
        device=device,
        compute_type=compute_type,
        local_files_only=True,
        **kwargs,
    )


# ---------------------------------------------------------------------------
# Vocal-stem segmentation. Speech VAD (Silero) treats most singing as
# non-speech and dropped two thirds of a sung verse in testing, while lone
# short clips make whisper hallucinate ("Thank you for watching"). A vocal
# stem is silent wherever nobody sings, so an RMS gate finds the sung
# regions; they are concatenated (like faster-whisper's VAD path) so the model
# sees continuous singing, and timestamps are mapped back afterwards.
# ---------------------------------------------------------------------------

def energy_regions(audio: Any, sr: int, *, win_s: float = 0.05, pad: float = 0.35, merge_gap: float = 1.2,
                   min_len: float = 1.2, max_len: float = 28.0, floor_db: float = 32.0) -> tuple[list[tuple[float, float]], dict[str, Any]]:
    import numpy as np  # noqa: PLC0415

    a = np.asarray(audio, dtype=np.float32)
    total = len(a) / sr
    win = max(1, int(sr * win_s)); n = len(a) // win
    if n == 0:
        return [], {"durationSec": round(total, 2), "activeSec": 0.0, "keptSec": 0.0, "regions": 0, "peakDb": -120.0}
    rms = np.sqrt((a[: n * win].reshape(n, win) ** 2).mean(axis=1)) + 1e-9
    db = 20 * np.log10(rms)
    peak = float(db.max())
    active = db > max(-45.0, peak - floor_db)
    regions: list[tuple[float, float]] = []
    start = None
    for i, on in enumerate(bool(x) for x in active):
        if on and start is None:
            start = i
        if not on and start is not None:
            regions.append((start * win_s, i * win_s)); start = None
    if start is not None:
        regions.append((start * win_s, n * win_s))
    merged: list[tuple[float, float]] = []
    for s0, e0 in regions:
        s0 = max(0.0, s0 - pad); e0 = min(total, e0 + pad)
        if merged and s0 - merged[-1][1] < merge_gap:
            merged[-1] = (merged[-1][0], e0)
        else:
            merged.append((s0, e0))
    merged = [(s0, e0) for s0, e0 in merged if e0 - s0 >= min_len]
    out: list[tuple[float, float]] = []
    for s0, e0 in merged:
        while e0 - s0 > max_len:
            lo = int((s0 + 8) / win_s); hi = int((s0 + max_len) / win_s)
            cut = (lo + int(np.argmin(db[lo:hi]))) * win_s if hi > lo else s0 + max_len
            out.append((s0, cut)); s0 = cut
        out.append((s0, e0))
    meta = {
        "durationSec": round(total, 2),
        "activeSec": round(float(active.sum()) * win_s, 2),
        "keptSec": round(sum(e0 - s0 for s0, e0 in out), 2),
        "regions": len(out),
        "peakDb": round(peak, 1),
    }
    return out, meta


def concat_regions(audio: Any, regions: list[tuple[float, float]], sr: int) -> tuple[Any, list[tuple[float, float, float]]]:
    """Concatenate regions; returns the audio and (concatStart, concatEnd, originalStart) per region."""
    import numpy as np  # noqa: PLC0415

    parts = []; offsets: list[tuple[float, float, float]] = []; t = 0.0
    for s0, e0 in regions:
        seg = audio[int(s0 * sr): int(e0 * sr)]
        if len(seg) == 0:
            continue
        d = len(seg) / sr
        offsets.append((t, t + d, s0)); parts.append(seg); t += d
    return (np.concatenate(parts) if parts else audio[:0]), offsets


def restore_time(t: float, offsets: list[tuple[float, float, float]]) -> float:
    if not offsets:
        return t
    for cs, ce, s0 in offsets:
        if t < ce:
            return s0 + max(0.0, t - cs)
    cs, ce, s0 = offsets[-1]
    return s0 + max(0.0, t - cs)


def restored_segments(segments: Iterable[Any], offsets: list[tuple[float, float, float]]) -> Iterable[dict[str, Any]]:
    """Map concatenated-time segments/words back onto the original timeline, keeping the confidence fields."""
    for segment in segments:
        words = []
        for w in list(object_value(segment, "words", []) or []):
            words.append({
                "start": restore_time(numeric_time(object_value(w, "start", None), 0.0), offsets),
                "end": restore_time(numeric_time(object_value(w, "end", None), 0.0), offsets),
                "word": object_value(w, "word", object_value(w, "text", "")),
                "probability": object_value(w, "probability", object_value(w, "confidence", None)),
            })
        yield {
            "start": restore_time(numeric_time(object_value(segment, "start", None), 0.0), offsets),
            "end": restore_time(numeric_time(object_value(segment, "end", None), 0.0), offsets),
            "text": object_value(segment, "text", ""),
            "words": words,
            "avg_logprob": object_value(segment, "avg_logprob", None),
            "no_speech_prob": object_value(segment, "no_speech_prob", None),
            "compression_ratio": object_value(segment, "compression_ratio", None),
            "temperature": object_value(segment, "temperature", None),
        }


HALLUCINATION_TEXT = __import__("re").compile(
    r"^(thank(s| you)( (so much )?for watching)?[.!]?|subtitles? by .*|closed captioning .*|see you (in the )?next (time|video)[.!]?|"
    r"we'll see you next time[.!]?|bye[.!]?|the end[.!]?|i'm sorry[.!]?|.*amara\.org.*|.*transcript.*|\W*)$", __import__("re").I)
DIGITY = __import__("re").compile(r"\d")
GARBAGE = __import__("re").compile(r"[\ufffd\u266a\u266b]")


def segment_words(segment: Any) -> list[Any]:
    return list(object_value(segment, "words", []) or [])


def word_prob(word: Any) -> float | None:
    value = object_value(word, "probability", object_value(word, "confidence", None))
    return None if value is None else float(value)


def judge_segment(segment: Any, hint: str = "") -> tuple[bool, float]:
    """(keep, mean word confidence). Whisper's classic fillers, prompt echoes, digit runs and near-zero
    confidence are dropped; a whole 30 s window's no_speech_prob only counts against short, unsure lines."""
    words = segment_words(segment)
    probs = [pr for pr in (word_prob(w) for w in words) if pr is not None]
    meanp = sum(probs) / len(probs) if probs else 0.0
    text = str(object_value(segment, "text", "") or "").strip()
    no_speech = float(object_value(segment, "no_speech_prob", 0.0) or 0.0)
    tokens = [t for t in text.replace("-", " ").split() if t]
    if not tokens or not words:
        return False, meanp
    if HALLUCINATION_TEXT.match(text) or GARBAGE.search(text):
        return False, meanp
    if sum(1 for t in tokens if DIGITY.search(t)) * 2 >= len(tokens):
        return False, meanp
    if text.startswith(("[", "(")) and text.endswith(("]", ")")):
        return False, meanp
    lowered = ["".join(ch for ch in t.lower() if ch.isalnum()) for t in tokens]
    lowered = [t for t in lowered if t]
    if len(lowered) >= 8 and max(lowered.count(t) for t in set(lowered)) / len(lowered) >= 0.7:
        return False, meanp  # "no, no, no" x17 — a decoding loop, not a chorus
    if not probs:
        return True, meanp  # an engine without confidences: text rules only
    if meanp < 0.3:
        return False, meanp
    if len(words) <= 3 and meanp < 0.75 and no_speech > 0.5:
        return False, meanp
    if len(words) <= 2 and meanp < 0.5:
        return False, meanp
    letters = [ch for ch in text if ch.isalpha()]
    if len(letters) >= 4 and all(ch.isupper() for ch in letters) and meanp < 0.8:
        return False, meanp  # "SIREN BLARES", "MUSIC" - caption-style sound descriptions, not lyrics
    if no_speech > 0.6 and meanp < 0.6:
        return False, meanp
    if hint:
        norm = lambda v: "".join(ch for ch in v.lower() if ch.isalnum() or ch == " ").split()  # noqa: E731
        h = norm(hint); t = norm(text)
        if h and t and meanp < 0.5 and sum(1 for x in t if x in set(h)) * 3 >= len(t) * 2:
            return False, meanp
    return True, meanp


def comparable_words(segments: list[dict[str, Any]]) -> list[tuple[str, float, float, float]]:
    """Lexical words with real timing/confidence; incomplete evidence cannot authorize a replacement."""
    out: list[tuple[str, float, float, float]] = []
    for segment in segments:
        for word in segment_words(segment):
            token = "".join(ch for ch in str(object_value(word, "word", object_value(word, "text", ""))).casefold() if ch.isalnum())
            if not token:
                continue
            try:
                start = float(object_value(word, "start", None))
                end = float(object_value(word, "end", None))
                probability = word_prob(word)
            except (TypeError, ValueError):
                return []
            if probability is None or not all(math.isfinite(x) for x in (start, end, probability)) or end < start:
                return []
            out.append((token, start, end, max(0.0, min(1.0, probability))))
    return out


def stronger_phrase(existing: list[dict[str, Any]], candidate: dict[str, Any], *, hinted: bool = False) -> bool:
    """Replace a whole phrase only when nearby shared words corroborate a clearer reading of its weak words.

    Confidence alone cannot establish accuracy, especially after a prompt. Temporal and lexical agreement
    keep a confident but unrelated phrase, a partial VAD fragment, or a prompt echo from winning a region.
    """
    old = comparable_words(existing)
    new = comparable_words([candidate])
    if not old or not new or not 0.75 <= len(new) / len(old) <= 1.35:
        return False
    old_start, old_end = min(w[1] for w in old), max(w[2] for w in old)
    new_start, new_end = min(w[1] for w in new), max(w[2] for w in new)
    if min(old_end - old_start, new_end - new_start) < 0.1:
        return False
    if abs(old_start - new_start) > 0.6 or abs(old_end - new_end) > 0.6:
        return False
    if min(old_end, new_end) - max(old_start, new_start) < 0.75 * max(old_end - old_start, new_end - new_start):
        return False
    # Do not lose a word at either end just because the segment-level timestamps overlap.
    if any(not new_start - 0.15 <= (w[1] + w[2]) / 2 <= new_end + 0.15 for w in old):
        return False

    matcher = SequenceMatcher(None, [w[0] for w in old], [w[0] for w in new], autojunk=False)
    anchors = 0
    old_changed: list[float] = []
    new_changed: list[float] = []
    for tag, i0, i1, j0, j1 in matcher.get_opcodes():
        if tag == "equal":
            anchors += sum(abs((old[i][1] + old[i][2]) / 2 - (new[j][1] + new[j][2]) / 2) <= 0.65
                           for i, j in zip(range(i0, i1), range(j0, j1)))
        else:
            # A confident decoder dropping words is not evidence that those words were wrong.
            if tag != "replace" or i1 - i0 != j1 - j0:
                return False
            old_changed.extend(w[3] for w in old[i0:i1])
            new_changed.extend(w[3] for w in new[j0:j1])
    min_anchors = 2 if hinted else min(2, min(len(old), len(new)) - 1)
    if anchors < max(1, min_anchors) or anchors < (0.6 if hinted else 0.5) * max(len(old), len(new)):
        return False
    if not old_changed or not new_changed:
        return False
    old_mean = sum(w[3] for w in old) / len(old)
    new_mean = sum(w[3] for w in new) / len(new)
    old_weak = sum(old_changed) / len(old_changed)
    new_clear = sum(new_changed) / len(new_changed)
    return (new_mean >= (0.82 if hinted else 0.75)
            and new_mean + 1e-9 >= old_mean
            and max(old_changed) <= (0.65 if hinted else 0.75)
            and min(new_changed) >= (0.88 if hinted else 0.78)
            and new_clear - old_weak >= (0.25 if hinted else 0.2))


def segment_word_span(segment: dict[str, Any]) -> tuple[float, float]:
    """Use actual word coverage for conflicts: decoder segment boundaries can include silence/padding."""
    bounds: list[tuple[float, float]] = []
    for word in segment_words(segment):
        try:
            start, end = float(object_value(word, "start", None)), float(object_value(word, "end", None))
        except (TypeError, ValueError):
            return float(segment["start"]), float(segment["end"])
        if not math.isfinite(start) or not math.isfinite(end) or end < start:
            return float(segment["start"]), float(segment["end"])
        bounds.append((start, end))
    if not bounds:
        return float(segment["start"]), float(segment["end"])
    return min(s for s, _ in bounds), max(e for _, e in bounds)


def merge_passes(primary: list[dict[str, Any]], secondary: list[dict[str, Any]], hint: str = "", *, hinted: bool = False) -> list[dict[str, Any]]:
    """Keep primary ties, add gaps, and choose better corroborated whole phrases locally."""
    out = [seg for seg in primary if judge_segment(seg, hint)[0]]
    for seg in secondary:
        if not judge_segment(seg, hint)[0]:
            continue
        s0, e0 = segment_word_span(seg)
        overlaps = []
        for q in out:
            qs, qe = segment_word_span(q)
            # Preserve the previous 300 ms phrase-boundary tolerance. Scale it down for short words so
            # a fully overlapping single word cannot be added twice just because it lasts under 300 ms.
            tolerance = min(0.3, 0.25 * min(max(0.0, e0 - s0), max(0.0, qe - qs)))
            if min(e0, qe) - max(s0, qs) > tolerance:
                overlaps.append(q)
        if overlaps:
            overlaps.sort(key=lambda q: float(q["start"]))
            if not stronger_phrase(overlaps, seg, hinted=hinted):
                continue
            replaced = {id(q) for q in overlaps}
            out = [q for q in out if id(q) not in replaced]
        out.append(seg)
    out.sort(key=lambda seg: float(seg["start"]))
    return out


def kept_word_count(segments: list[dict[str, Any]], hint: str = "") -> int:
    return sum(len(segment_words(seg)) for seg in segments if judge_segment(seg, hint)[0])


ALIGNED_SCHEMA = "strukture.aligned_words.v1"
ALIGN_SR = 16000
# torchaudio's WAV2VEC2_ASR_BASE_960H architecture (the checkpoint ships as model.pth next to labels.txt)
WAV2VEC2_BASE_PARAMS = {
    "extractor_mode": "group_norm",
    "extractor_conv_layer_config": [(512, 10, 5), (512, 3, 2), (512, 3, 2), (512, 3, 2), (512, 3, 2), (512, 2, 2), (512, 2, 2)],
    "extractor_conv_bias": False, "encoder_embed_dim": 768, "encoder_projection_dropout": 0.1,
    "encoder_pos_conv_kernel": 128, "encoder_pos_conv_groups": 16, "encoder_num_layers": 12, "encoder_num_heads": 12,
    "encoder_attention_dropout": 0.1, "encoder_ff_interm_features": 3072, "encoder_ff_interm_dropout": 0.0,
    "encoder_dropout": 0.1, "encoder_layer_norm_first": False, "encoder_layer_drop": 0.05,
}
DEFAULT_LABELS = ("-", "|", "E", "T", "A", "O", "N", "I", "H", "S", "R", "D", "L", "U", "M", "W", "C", "F", "G", "Y", "P", "B", "V", "K", "'", "X", "J", "Q", "Z")


def load_aligner(model_dir: Path) -> tuple[Any, tuple[str, ...]]:
    """wav2vec2 CTC model from <dir>/model.pth (+ labels.txt); offline, CPU, bounded threads."""
    import torch  # noqa: PLC0415
    from torchaudio.models import wav2vec2_model  # noqa: PLC0415

    torch.set_num_threads(bounded_cpu_threads())
    labels_file = model_dir / "labels.txt"
    labels = tuple(labels_file.read_text(encoding="utf-8").splitlines()) if labels_file.is_file() else DEFAULT_LABELS
    labels = tuple(l for l in labels if l != "")
    params = dict(WAV2VEC2_BASE_PARAMS); params["aux_num_out"] = len(labels)
    model = wav2vec2_model(**params)
    state = torch.load(str(model_dir / "model.pth"), map_location="cpu", weights_only=True)
    # fairseq letter dictionaries carry <s> <pad> </s> <unk> first; torchaudio drops <pad> </s> <unk> (rows 1-3)
    # and uses <s> as the CTC blank, which is what the 29-label table expects
    aw = state.get("aux.weight")
    if aw is not None and aw.shape[0] == len(labels) + 3:
        keep = [0] + list(range(4, aw.shape[0]))
        state["aux.weight"] = aw[keep]
        state["aux.bias"] = state["aux.bias"][keep]
    model.load_state_dict(state)
    model.eval()
    return model, labels


def ctc_emissions(model: Any, audio: Any, chunk_s: float = 40.0) -> Any:
    """log-prob emissions [T, C] at 20 ms frames, computed in frame-aligned chunks."""
    import numpy as np, torch  # noqa: PLC0415

    wav = torch.from_numpy(np.asarray(audio, dtype=np.float32)).unsqueeze(0)
    step = int(chunk_s * ALIGN_SR) // 320 * 320
    outs = []
    with torch.inference_mode():
        for start in range(0, wav.shape[1], step):
            seg = wav[:, start:start + step]
            if seg.shape[1] < 640:
                break
            em, _ = model(seg)
            outs.append(torch.log_softmax(em[0], dim=-1))
    return torch.cat(outs, dim=0) if outs else None


def tokenize_for_ctc(text: str, labels: tuple[str, ...]) -> tuple[list[int], list[tuple[int, int]], list[str]]:
    """words -> label ids joined by the word separator; returns (ids, per-word slices, words). Words with no
    alignable character (digits, symbols) get an empty slice and inherit a neighbour's time later."""
    import unicodedata  # noqa: PLC0415

    lab = {c: i for i, c in enumerate(labels)}
    sep = lab.get("|")
    ids: list[int] = []; slices: list[tuple[int, int]] = []; words: list[str] = []
    for w in text.split():
        folded = unicodedata.normalize("NFKD", w.upper())
        chars = [c for c in folded if c in lab and c not in ("-", "|")]
        words.append(w)
        if not chars:
            slices.append((len(ids), len(ids)))
            continue
        if ids and sep is not None and ids[-1] != sep:
            ids.append(sep)
        a = len(ids); ids.extend(lab[c] for c in chars); slices.append((a, len(ids)))
    return ids, slices, words


def align_span(model: Any, labels: tuple[str, ...], audio: Any, text: str, t_offset: float) -> list[dict[str, Any]]:
    """Force-align `text` onto `audio` (16 kHz slice starting at t_offset seconds). Falls back to even spacing
    (confidence 0) when the window is too short for the CTC path."""
    import numpy as np, torch, torchaudio  # noqa: PLC0415

    ids, slices, words = tokenize_for_ctc(text, labels)
    dur = len(audio) / ALIGN_SR
    def even() -> list[dict[str, Any]]:
        n = max(1, len(words)); step = dur / n
        return [{"text": w, "startSec": t_offset + k * step, "endSec": t_offset + (k + 1) * step, "confidence": 0.0} for k, w in enumerate(words)]
    if not words:
        return []
    # the aligner is a speech model and level-sensitive: bring the span to a speech-like -20 dBFS RMS
    a = np.asarray(audio, dtype=np.float32)
    rms = float(np.sqrt(np.mean(a * a))) if len(a) else 0.0
    if rms > 1e-5:
        a = np.clip(a * min(50.0, 10 ** ((-20.0 - 20 * np.log10(rms)) / 20)), -0.99, 0.99).astype(np.float32)
    em = ctc_emissions(model, a) if dur >= 0.3 else None
    if em is None or not ids:
        return even()
    needed = len(ids) + sum(1 for k in range(1, len(ids)) if ids[k] == ids[k - 1])
    if em.shape[0] <= needed:
        return even()
    ali, sc = torchaudio.functional.forced_align(em.unsqueeze(0), torch.tensor([ids], dtype=torch.int32), blank=0)
    spans = torchaudio.functional.merge_tokens(ali[0], sc[0].exp())
    if len(spans) != len(ids):
        return even()
    out: list[dict[str, Any]] = []
    prev_end = t_offset
    for (a, b), w in zip(slices, words):
        if b <= a:
            out.append({"text": w, "startSec": prev_end, "endSec": prev_end, "confidence": 0.0}); continue
        s0 = t_offset + spans[a].start * 320 / ALIGN_SR
        e0 = t_offset + spans[b - 1].end * 320 / ALIGN_SR
        conf = float(np.mean([x.score for x in spans[a:b]]))
        out.append({"text": w, "startSec": s0, "endSec": max(e0, s0 + 0.02), "confidence": conf})
        prev_end = e0
    hold_sung_ends(audio, t_offset, out)
    snap_voice_entries(audio, t_offset, out)
    return out


def snap_voice_entries(audio: Any, t_offset: float, words: list[dict[str, Any]], before: float = 0.5, after: float = 0.3) -> int:
    """[0.48.2] A word sung after a pause starts where the voice comes in: CTC's 20 ms frames, and its habit of marking a
    word by its vowel, put such a start up to half a second off (late, mostly) - and a lyric line shows on its first word.
    From `before` seconds ahead of the aligner's start to `after` past it, find where the stem's level (20 ms windows, so
    drum bleed's clicks don't count) leaves a pause - 100 ms at least 30 dB under the passage's singing - and reaches
    singing (within 18 dB of it) inside 150 ms, holding it for 60 ms; the word starts where it left the pause, to the
    millisecond. Never before the word ahead of it has died away. A word the voice runs into without a pause keeps the
    aligner's start; so does one whose entry is not clear. Returns how many words moved (each marked "snapped")."""
    import numpy as np  # noqa: PLC0415

    a = np.asarray(audio, dtype=np.float64)
    hop = ALIGN_SR // 1000                                              # 1 ms
    n = len(a) // hop
    if n < 300 or not words:
        return 0
    sq = np.concatenate([[0.0], np.cumsum(a * a)])
    centre = np.arange(n) * hop + hop // 2
    lo_i = np.clip(centre - 10 * hop, 0, len(a)); hi_i = np.clip(centre + 10 * hop, 0, len(a))
    level = 10 * np.log10((sq[hi_i] - sq[lo_i]) / np.maximum(1, hi_i - lo_i) + 1e-12)
    loud = float(np.percentile(level, 95))
    quiet, sung = loud - 30.0, loud - 18.0
    # every entry out of a pause in this passage: (ms it leaves the pause)
    entries = []
    for t in range(100, n - 150):
        if level[t] >= quiet > level[t - 1] and level[t - 100:t].max() < quiet:
            reach = next((u for u in range(t, t + 150) if level[u] >= sung), None)
            if reach is not None and reach + 60 <= n and level[reach:reach + 60].min() >= sung - 6.0:
                entries.append(t)
    moved = 0
    used: set[int] = set()                                              # one word per entry
    for k, w in enumerate(words):
        if w.get("confidence", 0) <= 0 or not entries:
            continue
        s = (w["startSec"] - t_offset) * 1000
        near = [t for t in entries if t not in used and s - before * 1000 <= t <= s + after * 1000]
        if not near:
            continue
        entry = min(near, key=lambda t: abs(t - s))
        # a centred 20 ms window starts rising 10 ms before the sound does: the onset is half a window on
        start = t_offset + (entry + 10) / 1000.0
        if k and start < words[k - 1]["endSec"] - 0.05:                 # the word ahead still sounding: its sound, not this one's
            continue
        if k and start <= words[k - 1]["startSec"] + 0.02:              # never on or before the word ahead ("I love": one entry)
            continue
        if start >= w["endSec"] - 0.02 or abs(start - w["startSec"]) < 0.005:
            continue
        if k and words[k - 1]["endSec"] > start:
            words[k - 1]["endSec"] = max(words[k - 1]["startSec"] + 0.02, start)
        w["startSec"] = start
        w["snapped"] = True
        used.add(entry)
        moved += 1
    return moved


def hold_sung_ends(audio: Any, t_offset: float, words: list[dict[str, Any]], hop: int = 160) -> None:
    """CTC marks a sung word for a frame or two (its vowel is mostly 'blank'): hold each word's end while the voice
    carries on - until the level falls 24 dB under the passage's loud singing, or the next word starts."""
    import numpy as np  # noqa: PLC0415

    a = np.asarray(audio, dtype=np.float32)
    n = len(a) // hop
    if n < 2 or not words:
        return
    level = 20 * np.log10(np.sqrt(np.mean(a[: n * hop].reshape(n, hop) ** 2, axis=1)) + 1e-9)
    floor = float(np.percentile(level, 95)) - 24.0
    frames_per_sec = ALIGN_SR / hop
    for k, w in enumerate(words):
        if w["confidence"] <= 0:
            continue
        nxt = next((x["startSec"] for x in words[k + 1:] if x["confidence"] > 0), t_offset + n / frames_per_sec)
        i = max(0, int((w["endSec"] - t_offset) * frames_per_sec))
        stop = min(n, int(round((nxt - t_offset) * frames_per_sec)))
        while i < stop and level[i] > floor:
            i += 1
        w["endSec"] = max(w["endSec"], min(nxt, t_offset + i / frames_per_sec))


def align_job(job_directory: Path, job_id: str, request: dict[str, Any], source_path: Path, source_hash: str, deadline_exceeded: Callable[[], bool]) -> dict[str, Any]:
    """mode=align: time the pasted words of each span against the vocal stem with the wav2vec2 CTC aligner."""
    options = request["options"]
    model_path = Path(str(options.get("modelPath") or "")).expanduser()
    model_hash = tree_sha256(model_path)
    if model_hash != str(options.get("modelSha256") or "").lower():
        raise ValueError("local aligner model SHA-256 does not match the request")
    spans = options.get("spans") or []
    if not isinstance(spans, list) or not spans:
        raise ValueError("align mode needs at least one span")
    write_status(job_directory, status_payload(job_id, "running", 0.05, "Loading the aligner", "loading_model"))
    lower_process_priority()
    from faster_whisper.audio import decode_audio  # type: ignore  # noqa: PLC0415

    audio = decode_audio(str(source_path), sampling_rate=ALIGN_SR)
    total = len(audio) / ALIGN_SR
    model, labels = load_aligner(model_path)
    words: list[dict[str, Any]] = []
    for k, span in enumerate(spans[:500]):
        if deadline_exceeded():
            raise TimeoutError("alignment deadline expired")
        if (job_directory / "cancel.json").exists():
            cancelled = status_payload(job_id, "cancelled", 1.0, "Alignment cancelled", "cancelled")
            write_json_atomic(job_directory / "status.json", cancelled)
            return cancelled
        text = str(span.get("text") or "")[:4000]
        s0 = max(0.0, min(total, float(span.get("start") or 0.0)))
        e0 = max(s0, min(total, float(span.get("end") or total)))
        piece = audio[int(s0 * ALIGN_SR): int(e0 * ALIGN_SR)]
        for w in align_span(model, labels, piece, text, s0):
            w["span"] = k
            words.append(w)
        write_status(job_directory, status_payload(job_id, "running", 0.1 + 0.85 * (k + 1) / len(spans), f"Aligned {k + 1}/{len(spans)} passages", "aligning"))
    artifact = {
        "schema": ALIGNED_SCHEMA, "jobId": job_id, "createdAt": utc_now(),
        "source": {"path": str(source_path), "sha256": source_hash},
        "aligner": {"path": str(model_path), "sha256": model_hash, "kind": "wav2vec2-ctc"},
        "spans": len(spans), "words": words,
    }
    output_path = job_directory / "artifacts" / "aligned-words.json"
    write_json_atomic(output_path, artifact)
    result = {"schema": RESULT_SCHEMA, "jobId": job_id, "state": "complete", "finishedAt": utc_now(),
              "result": {"artifactType": ALIGNED_SCHEMA, "alignedPath": str(output_path), "wordCount": len(words)},
              "outputs": [{"path": str(output_path), "bytes": output_path.stat().st_size, "sha256": file_sha256(output_path)}]}
    write_json_atomic(job_directory / "result.json", result)
    write_json_atomic(job_directory / "status.json", status_payload(job_id, "complete", 1.0, f"{len(words)} words aligned", "complete"))
    return result


def run_job(
    job_directory: Path,
    provider_factory: Callable[[Path, dict[str, Any]], Any] = faster_whisper_provider,
    *,
    pass_observer: Callable[[str, list[dict[str, Any]]], None] | None = None,
) -> dict[str, Any]:
    raw_job_directory = job_directory.expanduser()
    if raw_job_directory.is_symlink():
        raise ValueError("job directory must be a real directory")
    job_directory = raw_job_directory.resolve(strict=True)
    if not job_directory.is_dir():
        raise ValueError("job directory must be a real directory")
    request = read_json_bounded(job_directory / "request.json")
    job_id = str(request.get("jobId") or "")
    if request.get("schema") != REQUEST_SCHEMA or request.get("type") != "timed_transcript":
        raise ValueError("unsupported helper request schema or job type")
    if not job_id or job_directory.name != job_id:
        raise ValueError("job ID does not match the confined job directory")
    deadline_at_ms = int(float(request.get("deadlineAtMs") or 0))

    def deadline_exceeded() -> bool:
        return deadline_at_ms > 0 and int(time.time() * 1000) > deadline_at_ms

    if deadline_exceeded():
        raise TimeoutError("timed transcript request deadline has expired")
    source = request.get("source")
    options = request.get("options")
    if not isinstance(source, dict) or not isinstance(options, dict):
        raise ValueError("timed transcript request is missing source/options")
    if options.get("cloud") is True or options.get("allowModelDownload") is True:
        raise ValueError("cloud transcription and model downloads are disabled")

    raw_source_path = Path(str(source.get("path") or "")).expanduser()
    if raw_source_path.is_symlink():
        raise ValueError("transcript source must be a regular local file")
    source_path = raw_source_path.resolve(strict=True)
    if not source_path.is_file():
        raise ValueError("transcript source must be a regular local file")
    source_hash = file_sha256(source_path)
    if source_hash != str(source.get("sha256") or "").lower():
        raise ValueError("transcript source SHA-256 does not match the request")

    if str(options.get("mode") or "transcribe").lower() == "align":
        return align_job(job_directory, job_id, request, source_path, source_hash, deadline_exceeded)

    model_path = Path(str(options.get("modelPath") or "")).expanduser()
    model_hash = tree_sha256(model_path)
    expected_model_hash = str(options.get("modelSha256") or "").lower()
    if len(expected_model_hash) != 64 or model_hash != expected_model_hash:
        raise ValueError("local transcript model SHA-256 does not match the request")

    cancel_path = job_directory / "cancel.json"
    if cancel_path.exists():
        cancelled = status_payload(job_id, "cancelled", 1.0, "Cancelled before transcription", "cancelled")
        write_json_atomic(job_directory / "status.json", cancelled)
        return cancelled
    if deadline_exceeded():
        raise TimeoutError("timed transcript request deadline expired before model loading")

    # --- segmentation of the vocal stem (energy gate, see above) -------------------------------
    segmentation = str(options.get("segmentation") or "energy").lower()
    if segmentation not in {"energy", "vad", "none"}:
        raise ValueError("segmentation must be energy, vad, or none")
    vocal_meta: dict[str, Any] | None = None
    concat_audio = None
    offsets: list[tuple[float, float, float]] = []
    if segmentation == "energy":
        try:
            from faster_whisper.audio import decode_audio  # type: ignore  # noqa: PLC0415

            write_status(job_directory, status_payload(job_id, "running", 0.05, "Finding the sung regions of the vocal stem", "segmenting"))
            sr = 16000
            audio = decode_audio(str(source_path), sampling_rate=sr)
            min_region = float(options.get("minRegionSec") or 1.2)
            regions, vocal_meta = energy_regions(audio, sr, min_len=max(0.2, min(5.0, min_region)))
            concat_audio, offsets = concat_regions(audio, regions, sr)
        except Exception as exc:  # noqa: BLE001 - fall back to the plain path-based run
            vocal_meta = {"error": f"{type(exc).__name__}: {exc}"[:300]}
            segmentation = "vad"
            concat_audio = None

    hint = str(options.get("hotwords") or "").strip()[:240] or str(options.get("initialPrompt") or "").strip()[:240]
    if vocal_meta is not None and concat_audio is not None and float(vocal_meta.get("keptSec") or 0.0) < 1.0:
        # instrumental (or a silent stem): no words, no model load
        transcript = {
            "schema": TRANSCRIPT_SCHEMA, "jobId": job_id, "createdAt": utc_now(),
            "source": {"path": str(source_path), "bytes": source_path.stat().st_size, "sha256": source_hash,
                       "stem": str(options.get("sourceStem") or "vocals"), "parentTrackId": str(options.get("parentTrackId") or ""),
                       "sourceGroupId": str(options.get("sourceGroupId") or "")},
            "engine": "faster-whisper", "engineVersion": str(options.get("engineVersion") or "unknown"),
            "model": {"path": str(model_path), "sha256": model_hash}, "language": "", "languageProbability": None,
            "segments": [], "segmentation": segmentation, "vocal": vocal_meta, "hint": hint, "note": "no vocals detected",
            "sourceKind": "transcribed", "reviewStatus": "candidate", "trusted": False, "userEdited": False, "generatedLyrics": False,
        }
        output_path = job_directory / "artifacts" / "timed-transcript.json"
        write_json_atomic(output_path, transcript)
        result = {"schema": RESULT_SCHEMA, "jobId": job_id, "state": "complete", "finishedAt": utc_now(),
                  "result": {"artifactType": TRANSCRIPT_SCHEMA, "transcriptPath": str(output_path), "segmentCount": 0, "reviewStatus": "candidate"},
                  "outputs": [{"path": str(output_path), "bytes": output_path.stat().st_size, "sha256": file_sha256(output_path)}]}
        write_json_atomic(job_directory / "result.json", result)
        write_json_atomic(job_directory / "status.json", status_payload(job_id, "complete", 1.0, "No vocals detected in the stem", "complete"))
        return result

    write_status(job_directory, status_payload(job_id, "running", 0.1, "Loading local transcription model", "loading_model"))
    provider = provider_factory(model_path, options)
    if deadline_exceeded():
        raise TimeoutError("timed transcript request deadline expired while loading the model")
    transcribe_options = {
        "word_timestamps": True,
        "vad_filter": bool(options.get("vadFilter", True)) if segmentation == "vad" else False,
        "beam_size": max(1, min(10, int(options.get("beamSize", 5)))),
        # song lyrics repeat; carrying the previous window as context makes whisper loop, so default off
        "condition_on_previous_text": bool(options.get("conditionOnPreviousText", False)),
        # hallucination guards: skip silences whisper likes to fill, tame repeat loops ("got it" x20), and only
        # drop a window as "no speech" when the model is nearly certain — the stem already told us voice is there
        "hallucination_silence_threshold": 2.0,
        "repetition_penalty": 1.1,
        "no_speech_threshold": max(0.1, min(1.0, float(options.get("noSpeechThreshold") or 0.95))),
    }
    language = str(options.get("language") or "").strip()
    if language:
        transcribe_options["language"] = language
    initial_prompt = str(options.get("initialPrompt") or "").strip()[:600]
    if initial_prompt:
        transcribe_options["initial_prompt"] = initial_prompt
    hotwords = str(options.get("hotwords") or "").strip()[:240]
    if hotwords:
        transcribe_options["hotwords"] = hotwords
    vad_min_silence = options.get("vadMinSilenceMs")
    if vad_min_silence is not None and transcribe_options["vad_filter"]:
        transcribe_options["vad_parameters"] = {"min_silence_duration_ms": max(100, min(5000, int(vad_min_silence)))}
    # Two views of the same stem: the energy gate keeps every sung second (speech VAD drops most singing), the
    # VAD run keeps whisper on tight phrases (heavily processed vocals confuse it inside long regions). Their
    # corroborated phrases, hallucinations judged out, are what we keep. On the GPU both always run;
    # on the CPU the second pass only runs when the first came back thin.
    passes: list[str] = []
    device = str(options.get("device") or "auto")
    two_pass = str(options.get("twoPass") or ("always" if device == "cuda" else "auto"))
    hint_free_options = {k: v for k, v in transcribe_options.items() if k not in {"hotwords", "initial_prompt"}}

    def checkpoint() -> None:
        if cancel_path.exists():
            raise InterruptedError("transcript job cancelled")
        if deadline_exceeded():
            raise TimeoutError("timed transcript request deadline expired during transcription")

    def transcribe_pass(name: str, source_audio: Any, decode_options: dict[str, Any],
                        time_offsets: list[tuple[float, float, float]]) -> tuple[list[dict[str, Any]], Any]:
        checkpoint()
        raw, pass_info = provider.transcribe(source_audio, **decode_options)
        checkpoint()
        restored = iter(restored_segments(raw, time_offsets))
        rows: list[dict[str, Any]] = []
        while True:
            checkpoint()
            try:
                row = next(restored)
            except StopIteration:
                checkpoint()  # empty/exhausted generators can also have raised the cancellation marker
                break
            checkpoint()
            rows.append(row)
        passes.append(name)
        if pass_observer is not None:
            pass_observer(name, rows)
        return rows, pass_info

    def heartbeat(segment_count: int) -> None:
        if deadline_exceeded():
            raise TimeoutError("timed transcript request deadline expired during transcription")
        progress = min(0.9, 0.2 + segment_count * 0.01)
        write_status(job_directory, status_payload(job_id, "running", progress, f"Transcribed {segment_count} segments", "transcribing"))

    try:
        if concat_audio is not None:
            write_status(job_directory, status_payload(job_id, "running", 0.15, "Transcribing the sung regions", "transcribing"))
            first, info = transcribe_pass("energy", concat_audio, hint_free_options, offsets)
            active = float((vocal_meta or {}).get("activeSec") or 0.0)
            thin = kept_word_count(first, hint) < 0.6 * max(1.0, active)
            if two_pass == "always" or (two_pass == "auto" and thin):
                write_status(job_directory, status_payload(job_id, "running", 0.55, "Second pass with speech detection", "transcribing"))
                vad_options = dict(hint_free_options, vad_filter=True)
                second, _ = transcribe_pass("vad", str(source_path), vad_options, [])
                # Extra words elsewhere in a song must not make every conflicting phrase win this pass.
                merged = merge_passes(first, second, hint)
            else:
                merged = [seg for seg in first if judge_segment(seg, hint)[0]]
            if hint and ("hotwords" in transcribe_options or "initial_prompt" in transcribe_options):
                # Hints can repair weak words only when the unhinted audio reading supplies nearby anchors.
                write_status(job_directory, status_payload(job_id, "running", 0.8, "Extra pass with your hint", "transcribing"))
                hinted_rows, _ = transcribe_pass("hint", concat_audio, transcribe_options, offsets)
                merged = merge_passes(merged, hinted_rows, hint, hinted=True)
            segments: Iterable[Any] = merged
        else:
            pass_name = "vad" if transcribe_options["vad_filter"] else "none"
            plain, info = transcribe_pass(pass_name, str(source_path), transcribe_options, [])
            segments = [seg for seg in plain if judge_segment(seg, hint)[0]]
        normalized_segments = normalize_segments(segments, heartbeat, cancel_path.exists)
    except InterruptedError:
        cancelled = status_payload(job_id, "cancelled", 1.0, "Transcript job cancelled", "cancelled")
        write_json_atomic(job_directory / "status.json", cancelled)
        return cancelled
    if file_sha256(source_path) != source_hash:
        raise ValueError("transcript source changed during transcription")
    if tree_sha256(model_path) != model_hash:
        raise ValueError("transcript model changed during transcription")
    if deadline_exceeded():
        raise TimeoutError("timed transcript request deadline expired before artifact promotion")
    if cancel_path.exists():
        cancelled = status_payload(job_id, "cancelled", 1.0, "Transcript job cancelled before artifact promotion", "cancelled")
        write_json_atomic(job_directory / "status.json", cancelled)
        return cancelled

    transcript = {
        "schema": TRANSCRIPT_SCHEMA,
        "jobId": job_id,
        "createdAt": utc_now(),
        "source": {
            "path": str(source_path),
            "bytes": source_path.stat().st_size,
            "sha256": source_hash,
            "stem": str(options.get("sourceStem") or "vocals"),
            "parentTrackId": str(options.get("parentTrackId") or ""),
            "sourceGroupId": str(options.get("sourceGroupId") or ""),
        },
        "engine": "faster-whisper",
        "engineVersion": str(options.get("engineVersion") or "unknown"),
        "model": {"path": str(model_path), "sha256": model_hash},
        "language": str(object_value(info, "language", language)),
        "languageProbability": (
            None
            if object_value(info, "language_probability", None) is None
            else float(object_value(info, "language_probability", None))
        ),
        "segments": normalized_segments,
        "segmentation": segmentation,
        "passes": passes,
        "vocal": vocal_meta,
        "hint": hint,
        "sourceKind": "transcribed",
        "reviewStatus": "candidate",
        "trusted": False,
        "userEdited": False,
        "generatedLyrics": False,
    }
    output_path = job_directory / "artifacts" / "timed-transcript.json"
    write_json_atomic(output_path, transcript)
    output_identity = {
        "path": str(output_path),
        "bytes": output_path.stat().st_size,
        "sha256": file_sha256(output_path),
    }
    result = {
        "schema": RESULT_SCHEMA,
        "jobId": job_id,
        "state": "complete",
        "finishedAt": utc_now(),
        "result": {
            "artifactType": TRANSCRIPT_SCHEMA,
            "transcriptPath": str(output_path),
            "segmentCount": len(normalized_segments),
            "reviewStatus": "candidate",
        },
        "outputs": [output_identity],
    }
    write_json_atomic(job_directory / "result.json", result)
    write_json_atomic(job_directory / "status.json", status_payload(job_id, "complete", 1.0, "Timed transcript complete", "complete"))
    return result


def fail_job(job_directory: Path, message: str) -> None:
    job_id = job_directory.name
    result = {
        "schema": RESULT_SCHEMA,
        "jobId": job_id,
        "state": "failed",
        "finishedAt": utc_now(),
        "error": {"code": "timed_transcript_failed", "message": str(message)[:2000]},
    }
    write_json_atomic(job_directory / "result.json", result)
    write_json_atomic(job_directory / "status.json", status_payload(job_id, "failed", 1.0, str(message), "failed"))


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Run one confined StruKture helper-spool job.")
    parser.add_argument("--job-dir", type=Path, required=True)
    return parser.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)
    try:
        result = run_job(args.job_dir)
    except Exception as exc:
        fail_job(args.job_dir.expanduser().resolve(), f"{type(exc).__name__}: {exc}")
        print(json.dumps({"ok": False, "error": str(exc)}))
        return 1
    print(json.dumps({"ok": result.get("state") in {"complete", "cancelled"}, "state": result.get("state")}))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
