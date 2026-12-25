#!/usr/bin/env python3
"""Offline lyric diagnostics using the production worker and reusable raw-pass caches.

Run with the managed stem-engine Python. Audio, models and projects are read-only;
all generated files must live under this checkout's ignored tmp/ or dist/ directory.
See docs/LYRICS_BENCHMARK.md for the manifest and interpretation of the report.
"""
from __future__ import annotations

import argparse
from difflib import SequenceMatcher
import hashlib
import importlib.metadata
import json
import math
from pathlib import Path
import re
import sys
import time
from typing import Any, Callable
import unicodedata
import uuid

if __package__:
    from . import strukture_helper_worker as worker
else:
    import strukture_helper_worker as worker


REPO_ROOT = Path(__file__).resolve().parents[1]
CACHE_SCHEMA = "strukture.lyrics_benchmark_pass.v1"
REPORT_SCHEMA = "strukture.lyrics_benchmark.v1"
ALLOWED_OPTIONS = {
    "language", "beamSize", "conditionOnPreviousText", "noSpeechThreshold",
    "minRegionSec", "hotwords", "initialPrompt", "vadMinSilenceMs",
}


def tokens(text: str) -> list[str]:
    value = unicodedata.normalize("NFKC", text).casefold().replace("\u2019", "'")
    return re.findall(r"[^\W_]+(?:'[^\W_]+)*", value, re.UNICODE)


def edit_counts(reference: list[str], hypothesis: list[str]) -> dict[str, int | float]:
    """Levenshtein word errors; only call this accuracy a WER with a verified reference."""
    # Each cell contains (total, substitutions, deletions, insertions). A rolling
    # row bounds memory even for full songs. Tuple ordering resolves ties stably.
    previous = [(i, 0, 0, i) for i in range(len(hypothesis) + 1)]
    for r, expected in enumerate(reference, 1):
        row = [(r, 0, r, 0)]
        for h, actual in enumerate(hypothesis, 1):
            if expected == actual:
                row.append(previous[h - 1])
                continue
            cost, sub, delete, insert = previous[h - 1]
            substitution = (cost + 1, sub + 1, delete, insert)
            cost, sub, delete, insert = previous[h]
            deletion = (cost + 1, sub, delete + 1, insert)
            cost, sub, delete, insert = row[h - 1]
            insertion = (cost + 1, sub, delete, insert + 1)
            row.append(min(substitution, deletion, insertion))
        previous = row
    errors, substitutions, deletions, insertions = previous[-1]
    return {"referenceWords": len(reference), "hypothesisWords": len(hypothesis),
            "errors": errors, "substitutions": substitutions, "deletions": deletions,
            "insertions": insertions}


def timed_tokens(segments: list[dict[str, Any]], start: float = 0.0,
                 end: float = math.inf) -> list[dict[str, Any]]:
    out = []
    for segment in segments:
        for word in segment.get("words", []):
            s = float(word.get("startSec", word.get("start", 0.0)))
            e = float(word.get("endSec", word.get("end", s)))
            # Half-open midpoint selection keeps boundary words out of adjacent
            # excerpts and is explicit so reference authors can match it.
            if start <= (s + e) / 2 < end:
                for token in tokens(str(word.get("text", word.get("word", "")))):
                    out.append({"token": token, "startSec": s, "endSec": e})
    return out


def compare_passes(left: list[dict[str, Any]], right: list[dict[str, Any]]) -> dict[str, Any]:
    a = timed_tokens(left)
    b = timed_tokens(right)
    at = [word["token"] for word in a]
    bt = [word["token"] for word in b]
    counts = edit_counts(at, bt)
    spans = []
    for tag, i, j, k, l in SequenceMatcher(None, at, bt, autojunk=False).get_opcodes():
        if tag == "equal":
            continue
        changed = a[i:j] + b[k:l]
        spans.append({"kind": tag, "startSec": min(w["startSec"] for w in changed),
                      "endSec": max(w["endSec"] for w in changed),
                      "leftText": " ".join(at[i:j]), "rightText": " ".join(bt[k:l])})
    return {"leftWords": len(at), "rightWords": len(bt),
            "normalizedTokenAgreement": 1.0 - int(counts["errors"]) / max(1, len(at), len(bt)),
            "differingSpans": spans,
            "interpretation": "Agreement between model outputs is not word accuracy."}


def legacy_merge_passes(primary: list[dict[str, Any]], secondary: list[dict[str, Any]],
                        hint: str = "") -> list[dict[str, Any]]:
    """Old overlap rule, isolated here for a reproducible merge-policy comparison."""
    out = [seg for seg in primary if worker.judge_segment(seg, hint)[0]]
    for seg in secondary:
        if not worker.judge_segment(seg, hint)[0]:
            continue
        if any(min(float(seg["end"]), float(q["end"])) -
               max(float(seg["start"]), float(q["start"])) > 0.3 for q in out):
            continue
        out.append(seg)
    return sorted(out, key=lambda seg: float(seg["start"]))


def normalized(segments: list[dict[str, Any]]) -> list[dict[str, Any]]:
    return worker.normalize_segments(segments, lambda _: None, lambda: False)


def legacy_result(passes: dict[str, list[dict[str, Any]]], hint: str) -> list[dict[str, Any]]:
    first = passes.get("energy", passes.get("vad", passes.get("none", [])))
    if "energy" in passes and "vad" in passes:
        second = passes["vad"]
        if worker.kept_word_count(second, hint) > worker.kept_word_count(first, hint):
            first, second = second, first
        merged = legacy_merge_passes(first, second, hint)
    else:
        merged = [seg for seg in first if worker.judge_segment(seg, hint)[0]]
    if "hint" in passes:
        merged = legacy_merge_passes(merged, passes["hint"], hint)
    return normalized(merged)


def reference_scores(references: list[dict[str, Any]],
                     variants: dict[str, list[dict[str, Any]]]) -> list[dict[str, Any]]:
    scores = []
    for reference in references:
        if reference.get("verified") is not True:
            continue
        expected = tokens(reference["text"])
        results = {}
        for name, segments in variants.items():
            actual = [word["token"] for word in timed_tokens(segments, reference["start"], reference["end"])]
            counts = edit_counts(expected, actual)
            results[name] = {**counts, "wordErrorRate": int(counts["errors"]) / len(expected),
                             "hypothesis": " ".join(actual)}
        scores.append({"startSec": reference["start"], "endSec": reference["end"],
                       "reference": reference["text"], "verified": True, "variants": results})
    return scores


def load_manifest(path: Path) -> dict[str, Any]:
    manifest = json.loads(path.read_text(encoding="utf-8-sig"))
    if not isinstance(manifest, dict) or not isinstance(manifest.get("tracks"), list) or not manifest["tracks"]:
        raise ValueError("manifest must contain a nonempty tracks array")
    options = manifest.get("options", {})
    if not isinstance(options, dict) or set(options) - ALLOWED_OPTIONS:
        raise ValueError("unsupported manifest options; supported: " + ", ".join(sorted(ALLOWED_OPTIONS)))
    ids = set()
    for track in manifest["tracks"]:
        if not isinstance(track, dict) or not isinstance(track.get("id"), str) or not track["id"].strip() or len(track["id"]) > 160:
            raise ValueError("each track needs a unique nonempty id (up to 160 characters)")
        if track["id"].casefold() in ids:
            raise ValueError("duplicate track id: " + track["id"])
        ids.add(track["id"].casefold())
        if not isinstance(track.get("path"), str) or not track["path"].strip():
            raise ValueError("each track needs a local vocal-stem path")
        raw_source = Path(track["path"]).expanduser()
        raw_source = raw_source if raw_source.is_absolute() else path.parent / raw_source
        if raw_source.is_symlink():
            raise ValueError("source stems must not be symlinks")
        source = raw_source.resolve(strict=True)
        if not source.is_file():
            raise ValueError("source must be a local file: " + str(source))
        track["path"] = str(source)
        references = track.get("references", [])
        if not isinstance(references, list):
            raise ValueError("references must be an array")
        verified_ranges = []
        for reference in references:
            if not isinstance(reference, dict):
                raise ValueError("reference must be an object")
            start, end = float(reference.get("start", -1)), float(reference.get("end", -1))
            if not math.isfinite(start) or not math.isfinite(end) or start < 0 or end <= start:
                raise ValueError("reference requires finite 0 <= start < end seconds")
            if not isinstance(reference.get("text"), str) or not tokens(reference["text"]):
                raise ValueError("reference text must contain words")
            reference["start"], reference["end"] = start, end
            if reference.get("verified") is True:
                verified_ranges.append((start, end))
        ordered = sorted(verified_ranges)
        if any(b[0] < a[1] for a, b in zip(ordered, ordered[1:])):
            raise ValueError("verified reference ranges must not overlap")
    return manifest


def output_directory(path: Path) -> Path:
    output = path.expanduser().resolve()
    try:
        relative = output.relative_to(REPO_ROOT.resolve())
    except ValueError as exc:
        raise ValueError("--output must be inside this checkout's ignored tmp/ or dist/ directory") from exc
    if len(relative.parts) < 2 or relative.parts[0].casefold() not in {"tmp", "dist"}:
        raise ValueError("--output must be a subdirectory of this checkout's ignored tmp/ or dist/")
    output.mkdir(parents=True, exist_ok=True)
    return output


class CachedProvider:
    def __init__(self, cache_dir: Path, identity: dict[str, Any], factory: Callable[[], Any], cache_only: bool, listening: bool = False):
        self.cache_dir, self.identity, self.factory, self.cache_only = cache_dir, identity, factory, cache_only
        self.hits = 0
        self.misses = 0
        if listening:                                                   # what the worker looks for before it lets many listen
            self.transcribe_pieces = self._transcribe_pieces

    def _transcribe_pieces(self, audio: Any, pieces: list[tuple[float, float]], *, batch_size: int = 8, **options: Any) -> tuple[Any, Any]:
        return self._cached(audio, {**options, "pieces": [[round(s, 3), round(e, 3)] for s, e in pieces]},
                            lambda provider: provider.transcribe_pieces(audio, pieces, batch_size=batch_size, **options))

    def song_language(self, audio: Any) -> tuple[str, float]:
        def ask(provider: Any) -> tuple[Any, Any]:
            code, chance = provider.song_language(audio)
            return iter(()), {"language": code, "language_probability": chance}

        info = self._cached(audio, {"song_language": True}, ask)[1]
        return info["language"], info["language_probability"]

    def transcribe(self, source: Any, **options: Any) -> tuple[Any, Any]:
        return self._cached(source, options, lambda provider: provider.transcribe(source, **options))

    def _cached(self, source: Any, options: dict[str, Any], run: Callable[[Any], tuple[Any, Any]]) -> tuple[Any, Any]:
        if isinstance(source, str):
            input_identity = {"kind": "source-file"}
        else:
            input_identity = {"kind": "decoded-audio", "shape": list(source.shape),
                              "dtype": str(source.dtype), "sha256": hashlib.sha256(source.tobytes()).hexdigest()}
        key_data = {"identity": self.identity, "input": input_identity, "options": options}
        key = hashlib.sha256(json.dumps(key_data, sort_keys=True).encode("utf-8")).hexdigest()
        cache_file = self.cache_dir / (key + ".json")
        if cache_file.is_file():
            cached = json.loads(cache_file.read_text(encoding="utf-8"))
            if cached.get("schema") != CACHE_SCHEMA or cached.get("key") != key_data:
                raise ValueError("incompatible raw-pass cache: " + str(cache_file))
            self.hits += 1
        else:
            if self.cache_only:
                raise RuntimeError("raw-pass cache missing; omit --cache-only to run local inference: " + str(cache_file))
            print("  Transcribing " + input_identity["kind"] + " (VAD " + str(bool(options.get("vad_filter"))) + ")", flush=True)
            raw, info = run(self.factory())                             # never kept here: the caller holds one model at a time
            # These are exactly the fields consumed by the production worker;
            # empty offsets preserve the model's original pass timeline.
            cached = {"schema": CACHE_SCHEMA, "key": key_data,
                      "segments": list(worker.restored_segments(raw, [])),
                      "info": {"language": worker.object_value(info, "language", ""),
                               "language_probability": worker.object_value(info, "language_probability", None)}}
            worker.write_json_atomic(cache_file, cached)
            self.misses += 1
        return iter(cached["segments"]), cached["info"]


def run_benchmark(manifest_path: Path, model_path: Path, output: Path, *, device: str = "cpu",
                  compute_type: str = "default", cache_only: bool = False, second_model_path: Path | None = None,
                  provider_factory: Callable[[Path, dict[str, Any]], Any] = worker.faster_whisper_provider) -> dict[str, Any]:
    manifest_path = manifest_path.expanduser().resolve(strict=True)
    manifest = load_manifest(manifest_path)
    model_path = model_path.expanduser().resolve(strict=True)
    model_hash = worker.tree_sha256(model_path)
    second_hash = ""
    if second_model_path is not None:
        second_model_path = second_model_path.expanduser().resolve(strict=True)
        second_hash = worker.tree_sha256(second_model_path)
    output = output_directory(output)
    if device not in {"auto", "cpu", "cuda"}:
        raise ValueError("device must be auto, cpu, or cuda")
    try:
        engine_version = importlib.metadata.version("faster-whisper")
    except importlib.metadata.PackageNotFoundError:
        engine_version = "unknown"
    run_id = time.strftime("%Y%m%d-%H%M%S", time.gmtime()) + "-" + uuid.uuid4().hex[:8]
    run_dir = output / "runs" / run_id
    options = {**manifest.get("options", {}), "device": device, "computeType": compute_type,
               "modelPath": str(model_path), "modelSha256": model_hash, "engineVersion": engine_version,
               "segmentation": "energy", "twoPass": "always", "sourceStem": "vocals",
               "allowModelDownload": False, "cloud": False}
    if second_model_path is not None:
        options |= {"secondModelPath": str(second_model_path), "secondModelSha256": second_hash}
    report: dict[str, Any] = {"schema": REPORT_SCHEMA, "createdAt": worker.utc_now(),
        "workerSha256": worker.file_sha256(Path(worker.__file__)), "manifestPath": str(manifest_path),
        "modelPath": str(model_path), "modelSha256": model_hash, "options": options, "tracks": [],
        "accuracyNote": "Word error rate is reported only for hand-verified references. Model agreement is not accuracy.",
        "legacyNote": "Legacy comparison restores the old global word-count merge choice and overlap rule; both variants use current segment filtering and normalization."}
    # One model loaded at a time, reused across tracks while each track has its own raw-pass cache.
    shared_provider: list[Any] = []

    def load_provider(path: Path) -> Any:
        if not shared_provider or shared_provider[0] != path:
            shared_provider.clear()
            shared_provider.extend([path, provider_factory(path, options)])
        return shared_provider[1]

    for track in manifest["tracks"]:
        print("Analyzing " + track["id"], flush=True)
        source = Path(track["path"])
        source_hash = worker.file_sha256(source)
        providers = {path: CachedProvider(output / "cache", {"sourceSha256": source_hash, "modelSha256": sha,
                        "engineVersion": engine_version, "device": device, "computeType": compute_type},
                        lambda path=path: load_provider(path), cache_only, listening=device == "cuda")
                     for path, sha in ((model_path, model_hash), (second_model_path, second_hash)) if path is not None}
        slug = re.sub(r"[^A-Za-z0-9_.-]+", "-", track["id"]).strip("-.")[:60]
        suffix = hashlib.sha256(track["id"].encode("utf-8")).hexdigest()[:8]
        job = run_dir / ("benchmark-" + slug + "-" + suffix)
        worker.write_json_atomic(job / "request.json", {"schema": worker.REQUEST_SCHEMA,
            "type": "timed_transcript", "jobId": job.name,
            "source": {"path": str(source), "sha256": source_hash}, "options": options})
        passes: dict[str, list[dict[str, Any]]] = {}

        def observe(name: str, segments: list[dict[str, Any]]) -> None:
            # Detach observations from later merge/normalization changes.
            passes[name] = json.loads(json.dumps(segments))
            worker.write_json_atomic(job / "restored-passes.json", {"passes": passes})

        result = worker.run_job(job, provider_factory=lambda path, _options: providers[path], pass_observer=observe)
        if result.get("state") != "complete":
            raise RuntimeError("benchmark worker did not complete: " + str(result.get("state")))
        transcript = json.loads(Path(result["result"]["transcriptPath"]).read_text(encoding="utf-8"))
        hint = str(transcript.get("hint") or "")
        current = transcript["segments"]
        legacy = legacy_result(passes, hint)
        variants = {"currentMerge": current, "legacyMerge": legacy}
        for name, segments in passes.items():
            variants[name] = normalized([seg for seg in segments if worker.judge_segment(seg, hint)[0]])
        track_report = {"id": track["id"], "sourcePath": str(source), "sourceSha256": source_hash,
            "jobDirectory": str(job), "passes": list(passes), "vocal": transcript.get("vocal"),
            "cacheHits": sum(p.hits for p in providers.values()), "inferencePasses": sum(p.misses for p in providers.values()),
            "wordCounts": {name: len(timed_tokens(segments)) for name, segments in variants.items()},
            "legacyVsCurrent": compare_passes(legacy, current),
            "referenceScores": reference_scores(track.get("references", []), variants),
            "unverifiedReferencesSkipped": sum(ref.get("verified") is not True for ref in track.get("references", []))}
        if "energy" in variants and "vad" in variants:
            track_report["energyVsVad"] = compare_passes(variants["energy"], variants["vad"])
        worker.write_json_atomic(job / "merge-variants.json", {"variants": variants})
        worker.write_json_atomic(job / "report.json", track_report)
        report["tracks"].append(track_report)
        worker.write_json_atomic(run_dir / "report.json", report)
        worker.write_json_atomic(output / "report.json", report)
        print("  " + str(track_report["wordCounts"]) + "; cache hits " + str(track_report["cacheHits"]), flush=True)
    aggregates: dict[str, dict[str, Any]] = {}
    for track in report["tracks"]:
        for score in track["referenceScores"]:
            for name, counts in score["variants"].items():
                aggregate = aggregates.setdefault(name, {"referenceWords": 0, "errors": 0, "verifiedExcerpts": 0})
                aggregate["referenceWords"] += counts["referenceWords"]
                aggregate["errors"] += counts["errors"]
                aggregate["verifiedExcerpts"] += 1
    for aggregate in aggregates.values():
        aggregate["wordErrorRate"] = aggregate["errors"] / aggregate["referenceWords"]
    if aggregates:
        report["verifiedReferenceSummary"] = aggregates
    worker.write_json_atomic(run_dir / "report.json", report)
    worker.write_json_atomic(output / "report.json", report)
    return report


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--manifest", required=True, type=Path)
    parser.add_argument("--model-path", required=True, type=Path)
    parser.add_argument("--output", required=True, type=Path, help="explicit ignored tmp/ or dist/ subdirectory")
    parser.add_argument("--device", choices=("cpu", "cuda", "auto"), default="cpu")
    parser.add_argument("--compute-type", default="default")
    parser.add_argument("--second-model-path", type=Path, help="another installed model that listens too (GPU)")
    parser.add_argument("--cache-only", action="store_true", help="fail on any cache miss; never load the model")
    args = parser.parse_args(argv)
    try:
        run_benchmark(args.manifest, args.model_path, args.output, device=args.device,
                      compute_type=args.compute_type, cache_only=args.cache_only, second_model_path=args.second_model_path)
    except (ValueError, OSError, RuntimeError) as exc:
        print("Benchmark failed: " + str(exc), file=sys.stderr)
        return 1
    print("Report: " + str(args.output.resolve() / "report.json"))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
