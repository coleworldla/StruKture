from __future__ import annotations

import json
from pathlib import Path
import sys
from types import ModuleType, SimpleNamespace

import pytest

from scripts import benchmark_lyrics as benchmark


def segment(text: str) -> dict:
    words = text.split()
    return {"start": 1.0, "end": 1.0 + len(words), "text": text,
            "words": [{"start": 1.0 + i, "end": 2.0 + i, "word": word, "probability": 0.9}
                      for i, word in enumerate(words)],
            "no_speech_prob": 0.01, "avg_logprob": -0.1}


def test_word_errors_and_normalization():
    assert benchmark.tokens("DON'T stop\u2014can\u2019t, well-known!") == ["don't", "stop", "can't", "well", "known"]
    counts = benchmark.edit_counts(["one", "two", "three"], ["one", "wrong", "three", "four"])
    assert (counts["errors"], counts["substitutions"], counts["insertions"], counts["deletions"]) == (2, 1, 1, 0)
    assert benchmark.edit_counts(["one", "two"], [])["deletions"] == 2


def test_reference_scores_require_explicit_verification_and_select_midpoints():
    variants = {"test": benchmark.normalized([segment("take me home")])}
    references = [{"start": 1.5, "end": 3.5, "text": "take me", "verified": True},
                  {"start": 1, "end": 4, "text": "made up", "verified": "true"}]
    scores = benchmark.reference_scores(references, variants)
    assert len(scores) == 1
    assert scores[0]["variants"]["test"]["wordErrorRate"] == 0
    assert scores[0]["variants"]["test"]["hypothesis"] == "take me"
    assert benchmark.reference_scores([references[1]], variants) == []


def test_disagreement_is_labeled_as_agreement_not_accuracy():
    comparison = benchmark.compare_passes([segment("take me home")], [segment("take me on")])
    assert comparison["normalizedTokenAgreement"] == pytest.approx(2 / 3)
    assert comparison["differingSpans"] == [{"kind": "replace", "startSec": 3.0,
                                            "endSec": 4.0, "leftText": "home", "rightText": "on"}]
    assert "wordErrorRate" not in comparison


def test_cache_key_changes_when_decoding_options_change(tmp_path):
    class Provider:
        def transcribe(self, source, **options):
            return iter([segment("take me home")]), SimpleNamespace(language="en", language_probability=0.99)

    provider = benchmark.CachedProvider(tmp_path, {"sourceSha256": "source"}, Provider, False)
    list(provider.transcribe("source.wav", beam_size=5)[0])
    cached = benchmark.CachedProvider(tmp_path, {"sourceSha256": "source"}, lambda: pytest.fail("loaded model"), True)
    assert list(cached.transcribe("source.wav", beam_size=5)[0])[0]["text"] == "take me home"
    with pytest.raises(RuntimeError, match="cache missing"):
        cached.transcribe("source.wav", beam_size=6)
    changed_source = benchmark.CachedProvider(tmp_path, {"sourceSha256": "changed"}, Provider, True)
    with pytest.raises(RuntimeError, match="cache missing"):
        changed_source.transcribe("source.wav", beam_size=5)


def test_pipeline_replays_raw_passes_with_current_merge_without_inference(tmp_path, monkeypatch):
    monkeypatch.setattr(benchmark, "REPO_ROOT", tmp_path)
    source = tmp_path / "vocals.wav"
    source.write_bytes(b"read-only audio")
    model = tmp_path / "model"
    model.mkdir()
    (model / "model.bin").write_bytes(b"read-only model")
    manifest = tmp_path / "manifest.json"
    manifest.write_text(json.dumps({"tracks": [{"id": "test song / version", "path": str(source)}]}))
    class DecodedAudio:
        shape = (16000 * 8,)
        dtype = "float32"

        def tobytes(self):
            return b"decoded vocal samples"

    audio_module = ModuleType("faster_whisper.audio")
    audio_module.decode_audio = lambda *_args, **_kwargs: DecodedAudio()
    package = ModuleType("faster_whisper")
    package.__path__ = []
    monkeypatch.setitem(sys.modules, "faster_whisper", package)
    monkeypatch.setitem(sys.modules, "faster_whisper.audio", audio_module)
    monkeypatch.setattr(benchmark.worker, "energy_regions", lambda *_args, **_kwargs: (
        [(0, 8)], {"activeSec": 8, "keptSec": 8}))
    monkeypatch.setattr(benchmark.worker, "concat_regions", lambda audio, *_args: (audio, [(0, 8, 0)]))
    calls = []

    class Provider:
        def transcribe(self, source, **options):
            calls.append(options)
            text = "take me home" if options["vad_filter"] else "take me on"
            return iter([segment(text)]), SimpleNamespace(language="en", language_probability=0.99)

    output = tmp_path / "tmp" / "bench"
    report = benchmark.run_benchmark(manifest, model, output, provider_factory=lambda *_: Provider())
    assert len(calls) == 2
    assert report["tracks"][0]["passes"] == ["energy", "vad"]
    assert report["tracks"][0]["inferencePasses"] == 2
    assert "verifiedReferenceSummary" not in report
    assert report["tracks"][0]["referenceScores"] == []
    # A changed merge is exercised again using cached model responses, rather
    # than simply loading the previous merged transcript.
    monkeypatch.setattr(benchmark.worker, "merge_passes", lambda _primary, secondary, *_args, **_kwargs: secondary)
    replay = benchmark.run_benchmark(manifest, model, output, cache_only=True,
                                     provider_factory=lambda *_: pytest.fail("loaded model"))
    assert replay["tracks"][0]["cacheHits"] == 2
    assert replay["tracks"][0]["inferencePasses"] == 0
    artifacts = Path(replay["tracks"][0]["jobDirectory"]) / "merge-variants.json"
    current = json.loads(artifacts.read_text())["variants"]["currentMerge"]
    assert [word["token"] for word in benchmark.timed_tokens(current)] == ["take", "me", "home"]
    assert source.read_bytes() == b"read-only audio"
    assert (model / "model.bin").read_bytes() == b"read-only model"


def test_output_must_stay_in_ignored_subdirectory(tmp_path, monkeypatch):
    monkeypatch.setattr(benchmark, "REPO_ROOT", tmp_path)
    with pytest.raises(ValueError, match="ignored"):
        benchmark.output_directory(tmp_path / "docs" / "report")
    assert not (tmp_path / "docs").exists()


def test_manifest_rejects_overlapping_verified_ranges(tmp_path):
    source = tmp_path / "stem.wav"
    source.write_bytes(b"audio")
    manifest = tmp_path / "manifest.json"
    manifest.write_text(json.dumps({"tracks": [{"id": "song", "path": "stem.wav", "references": [
        {"start": 0, "end": 5, "text": "first words", "verified": True},
        {"start": 4, "end": 7, "text": "second words", "verified": True}]}]}))
    with pytest.raises(ValueError, match="overlap"):
        benchmark.load_manifest(manifest)
