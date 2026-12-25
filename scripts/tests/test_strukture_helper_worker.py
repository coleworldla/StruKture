from __future__ import annotations

import hashlib
import json
import os
import subprocess
import sys
import time
from pathlib import Path
from types import SimpleNamespace

import pytest

from scripts.strukture_helper_worker import (
    REQUEST_SCHEMA,
    file_sha256,
    normalized_word,
    run_job,
    tree_sha256,
)


class FakeProvider:
    def transcribe(self, source: str, **options):
        assert Path(source).is_file()
        assert options["word_timestamps"] is True
        segments = [
            SimpleNamespace(
                start=1.0,
                end=2.0,
                text=" first",
                words=[SimpleNamespace(start=1.0, end=1.4, word=" first", probability=0.9)],
            ),
            SimpleNamespace(
                start=0.5,
                end=0.4,
                text=" second",
                words=[SimpleNamespace(start=0.2, end=0.1, word=" second", probability=0.8)],
            ),
        ]
        return iter(segments), SimpleNamespace(language="en", language_probability=0.95)


def make_job(tmp_path: Path) -> tuple[Path, Path, Path]:
    source = tmp_path / "vocals.wav"
    source.write_bytes(b"local vocal stem")
    model = tmp_path / "model"
    model.mkdir()
    (model / "model.bin").write_bytes(b"local model")
    job_id = "timed_transcript_testjob"
    job = tmp_path / "spool" / job_id
    job.mkdir(parents=True)
    request = {
        "schema": REQUEST_SCHEMA,
        "jobId": job_id,
        "type": "timed_transcript",
        "source": {
            "path": str(source.resolve()),
            "bytes": source.stat().st_size,
            "sha256": file_sha256(source),
        },
        "options": {
            "modelPath": str(model.resolve()),
            "modelSha256": tree_sha256(model),
            "language": "en",
            "parentTrackId": "track-a",
            "sourceGroupId": "source-group-a",
            "sourceStem": "vocals",
            "allowModelDownload": False,
            "cloud": False,
        },
    }
    (job / "request.json").write_text(json.dumps(request), encoding="utf-8")
    return job, source, model


def test_fake_provider_writes_typed_candidate_artifact(tmp_path: Path) -> None:
    job, _, _ = make_job(tmp_path)
    result = run_job(job, lambda model, options: FakeProvider())
    assert result["state"] == "complete"
    transcript_path = job / "artifacts" / "timed-transcript.json"
    transcript = json.loads(transcript_path.read_text(encoding="utf-8"))
    assert transcript["schema"] == "strukture.timed_transcript.v1"
    assert transcript["sourceKind"] == "transcribed"
    assert transcript["reviewStatus"] == "candidate"
    assert transcript["trusted"] is False
    assert transcript["generatedLyrics"] is False
    assert transcript["segments"][1]["rawStartSec"] == 0.5
    assert transcript["segments"][1]["startSec"] == 1.0
    assert transcript["segments"][1]["endSec"] == 1.0
    assert transcript["segments"][1]["words"][0]["rawStartSec"] == 0.2
    assert transcript["segments"][1]["words"][0]["startSec"] == 1.0


def test_source_hash_mismatch_fails_closed(tmp_path: Path) -> None:
    job, source, _ = make_job(tmp_path)
    source.write_bytes(b"mutated")
    with pytest.raises(ValueError, match="source SHA-256"):
        run_job(job, lambda model, options: FakeProvider())


def test_model_hash_mismatch_fails_closed(tmp_path: Path) -> None:
    job, _, model = make_job(tmp_path)
    (model / "model.bin").write_bytes(b"mutated model")
    with pytest.raises(ValueError, match="model SHA-256"):
        run_job(job, lambda model, options: FakeProvider())


def test_zero_timestamps_remain_exact_raw_evidence() -> None:
    word, _ = normalized_word(SimpleNamespace(start=0.0, end=0.0, word=" zero"), 1.0)
    assert word["rawStartSec"] == 0.0
    assert word["rawEndSec"] == 0.0
    assert word["startSec"] == 1.0


def test_expired_deadline_fails_before_provider(tmp_path: Path) -> None:
    job, _, _ = make_job(tmp_path)
    request_path = job / "request.json"
    request = json.loads(request_path.read_text(encoding="utf-8"))
    request["deadlineAtMs"] = int(time.time() * 1000) - 1
    request_path.write_text(json.dumps(request), encoding="utf-8")
    with pytest.raises(TimeoutError, match="deadline"):
        run_job(job, lambda model, options: FakeProvider())


def test_existing_cancel_marker_skips_provider(tmp_path: Path) -> None:
    job, _, _ = make_job(tmp_path)
    (job / "cancel.json").write_text("{}", encoding="utf-8")
    called = False

    def factory(model, options):
        nonlocal called
        called = True
        return FakeProvider()

    result = run_job(job, factory)
    assert result["state"] == "cancelled"
    assert called is False


def test_cancel_after_last_segment_prevents_result_promotion(tmp_path: Path) -> None:
    job, _, _ = make_job(tmp_path)

    class CancelAfterLastProvider:
        def transcribe(self, source: str, **options):
            def rows():
                yield SimpleNamespace(start=0.0, end=0.5, text=" one", words=[])
                (job / "cancel.json").write_text("{}", encoding="utf-8")

            return rows(), SimpleNamespace(language="en", language_probability=1.0)

    result = run_job(job, lambda model, options: CancelAfterLastProvider())
    assert result["state"] == "cancelled"
    assert not (job / "result.json").exists()
    assert not (job / "artifacts" / "timed-transcript.json").exists()


def test_cloud_and_download_options_are_rejected(tmp_path: Path) -> None:
    job, _, _ = make_job(tmp_path)
    request_path = job / "request.json"
    request = json.loads(request_path.read_text(encoding="utf-8"))
    request["options"]["cloud"] = True
    request_path.write_text(json.dumps(request), encoding="utf-8")
    with pytest.raises(ValueError, match="disabled"):
        run_job(job, lambda model, options: FakeProvider())


def test_write_json_atomic_survives_a_reader_holding_the_target(tmp_path: Path) -> None:
    """Windows: MoveFileEx(REPLACE_EXISTING) onto a file another process has open fails with
    'Access is denied' — the host polls status.json every 500 ms. The write must wait it out."""
    import threading
    import time as _time
    from scripts.strukture_helper_worker import write_json_atomic

    target = tmp_path / "status.json"
    write_json_atomic(target, {"n": 0})
    holder = open(target, "r", encoding="utf-8")  # CRT share mode: read/write but not delete → replace is denied on Windows
    def release() -> None:
        _time.sleep(0.3)
        holder.close()
    threading.Thread(target=release, daemon=True).start()
    t0 = _time.time()
    write_json_atomic(target, {"n": 1})
    assert json.loads(target.read_text(encoding="utf-8")) == {"n": 1}
    assert _time.time() - t0 < 5
    assert not list(tmp_path.glob("status.json.*.tmp"))


def test_trim_loop_keeps_the_hook_and_drops_the_wall():
    from scripts import strukture_helper_worker as w
    words = []
    for k in range(60):
        tok = "a" if k % 2 == 0 else "problem"
        words.append({"word": tok, "start": 100.0 + k * 0.5, "end": 100.4 + k * 0.5, "probability": 0.9})
    seg = {"start": 100.0, "end": 130.0, "text": " ".join(x["word"] for x in words), "words": words, "no_speech_prob": 0.1}
    out = w.trim_loop(seg)
    assert out["loopTrimmed"] == 56
    assert len(out["words"]) == 4                       # two cycles of the two-word hook
    assert out["end"] == words[3]["end"]
    assert out["text"] == "a problem a problem"
    assert w.loop_period(["a", "problem"] * 30) == 2
    assert w.loop_period(["na"] * 20) == 1
    assert w.loop_period("the quick brown fox jumps over the lazy dog again and again tonight my love".split()) == 0
    # a real chorus with variety is untouched
    chorus = {"start": 0, "end": 8, "text": "x", "words": [{"word": f"w{k % 7}", "start": k, "end": k + 0.5} for k in range(20)]}
    assert w.trim_loop(chorus) is chorus
    rows = w.normalize_segments([seg], lambda _n: None, lambda: False)
    assert rows[0]["loopTrimmed"] == 56 and len(rows[0]["words"]) == 4


def lyric_segment(text: str, probabilities: float | list[float | None] | None = 0.95,
                  start: float = 0.0) -> dict:
    tokens = text.split()
    probs = probabilities if isinstance(probabilities, list) else [probabilities] * len(tokens)
    return {
        "start": start, "end": start + len(tokens), "text": text,
        "words": [{"word": token, "start": start + i, "end": start + i + 0.8, "probability": probs[i]}
                  for i, token in enumerate(tokens)],
    }


def test_merge_repairs_a_weak_word_using_aligned_unchanged_words():
    from scripts.strukture_helper_worker import merge_passes

    original = lyric_segment("we can bake it", [0.95, 0.95, 0.4, 0.95])
    clearer = lyric_segment("we can make it")
    assert merge_passes([original], [clearer]) == [clearer]
    assert original["text"] == "we can bake it"  # comparisons do not mutate the source evidence


def test_point_timed_function_word_does_not_disqualify_an_otherwise_timed_phrase():
    from scripts.strukture_helper_worker import merge_passes

    original = lyric_segment("we can bake it", [0.95, 0.95, 0.4, 0.95])
    clearer = lyric_segment("we can make it")
    original["words"][1]["end"] = original["words"][1]["start"]
    assert merge_passes([original], [clearer]) == [clearer]


def test_a_long_phrase_does_not_dilute_a_single_clear_word_correction():
    from scripts.strukture_helper_worker import merge_passes

    text = "we can follow the river past the valley and find the quiet place where the stars shine until the morning light turns the sky blue again"
    probabilities = [0.95] * len(text.split())
    probabilities[4] = 0.4
    original = lyric_segment(text.replace("river", "ribbon"), probabilities)
    clearer = lyric_segment(text)
    # The corrected word improves sharply even though the phrase mean moves less than 0.025.
    assert merge_passes([original], [clearer]) == [clearer]


def test_merge_chooses_each_phrase_independently_and_keeps_gaps():
    from scripts.strukture_helper_worker import merge_passes

    original = lyric_segment("we can make it")
    wrong = lyric_segment("we can bake it", 0.65)
    extra = lyric_segment("come home tonight", start=10)
    assert merge_passes([original], [wrong, extra]) == [original, extra]


@pytest.mark.parametrize("old_conf,new_conf", [(None, 0.95), (0.45, None), (0.9, 0.9), (0.8, 0.85)])
def test_merge_keeps_primary_without_a_clear_confidence_improvement(old_conf, new_conf):
    from scripts.strukture_helper_worker import merge_passes

    original = lyric_segment("we can bake it", old_conf)
    alternative = lyric_segment("we can make it", new_conf)
    assert merge_passes([original], [alternative]) == [original]


@pytest.mark.parametrize("old_text,new_text,new_start", [
    ("we can bake it through", "we can make it", 0),  # leave the uncovered final word intact
    ("we can", "we can make it", 0),                 # do not replace a fragment with an unchecked whole line
    ("we can bake it", "we can make it", 1),          # similar words at different times
    ("we can bake it", "another completely different phrase", 0),
    ("we can really make it", "we can make it", 0),   # deletion alone is not a correction
])
def test_merge_rejects_partial_or_uncorroborated_replacements(old_text, new_text, new_start):
    from scripts.strukture_helper_worker import merge_passes

    original = lyric_segment(old_text, 0.6)
    alternative = lyric_segment(new_text, 0.99, start=new_start)
    assert merge_passes([original], [alternative]) == [original]


def test_merge_can_compare_a_phrase_split_differently_by_the_two_passes():
    from scripts.strukture_helper_worker import merge_passes

    first_half = lyric_segment("we can")
    second_half = lyric_segment("bake it", [0.4, 0.95], start=2)
    clearer = lyric_segment("we can make it")
    assert merge_passes([first_half, second_half], [clearer]) == [clearer]


def test_one_weak_word_cannot_authorize_overwriting_a_confident_neighbor():
    from scripts.strukture_helper_worker import merge_passes

    original = lyric_segment("we can bake it now", [0.95, 0.95, 0.4, 0.95, 0.95])
    alternative = lyric_segment("we can make them now", 0.99)
    assert merge_passes([original], [alternative]) == [original]


def test_segment_padding_does_not_block_adjacent_uncovered_words():
    from scripts.strukture_helper_worker import merge_passes

    original = lyric_segment("come home")  # actual final word ends at 1.8 s
    original["end"] = 2.2
    adjacent = lyric_segment("stay tonight", start=2.1)
    assert merge_passes([original], [adjacent]) == [original, adjacent]


def test_small_boundary_drift_does_not_discard_an_otherwise_uncovered_phrase():
    from scripts.strukture_helper_worker import merge_passes

    original = lyric_segment("we are going home", start=3.7)
    preceding = lyric_segment("come back to me")  # last word ends at 3.8: only 100 ms of overlap
    assert merge_passes([original], [preceding]) == [preceding, original]


def test_a_short_duplicate_word_is_not_added_under_the_phrase_boundary_tolerance():
    from scripts.strukture_helper_worker import merge_passes

    original = lyric_segment("go")
    duplicate = lyric_segment("go")
    for segment in (original, duplicate):
        segment["end"] = 0.2
        segment["words"][0]["end"] = 0.2
    assert merge_passes([original], [duplicate]) == [original]


def test_many_to_one_word_replacement_cannot_delete_an_uncovered_interior_word():
    from scripts.strukture_helper_worker import merge_passes

    original = lyric_segment("we can see the light", [0.95, 0.95, 0.3, 0.65, 0.95])
    alternative = lyric_segment("we can feel light")
    alternative["words"][-1].update(start=4, end=4.8)
    alternative["end"] = 5
    assert merge_passes([original], [alternative]) == [original]


def test_hint_can_correct_a_weak_word_but_cannot_overwrite_with_an_echo():
    from scripts.strukture_helper_worker import merge_passes

    original = lyric_segment("we can bake it", [0.95, 0.95, 0.4, 0.95])
    corrected = lyric_segment("we can make it")
    echo = lyric_segment("all my supplied hints", 0.99)
    assert merge_passes([original], [corrected], "make", hinted=True) == [corrected]
    assert merge_passes([original], [echo], "all my supplied hints", hinted=True) == [original]
    fairly_clear = lyric_segment("we can bake it", [0.95, 0.95, 0.7, 0.95])
    assert merge_passes([fairly_clear], [corrected], "make", hinted=True) == [fairly_clear]


def test_merge_still_filters_hallucinations_before_gap_filling():
    from scripts.strukture_helper_worker import merge_passes

    original = lyric_segment("we can make it")
    filler = lyric_segment("Thank you for watching", start=10)
    assert merge_passes([original], [filler]) == [original]


def prepare_energy_job(tmp_path: Path, monkeypatch, **options) -> Path:
    """Exercise the real pass orchestration without importing a model or audio dependencies."""
    import sys
    from scripts import strukture_helper_worker as worker

    job, _, _ = make_job(tmp_path)
    request_path = job / "request.json"
    request = json.loads(request_path.read_text(encoding="utf-8"))
    request["options"].update({"segmentation": "energy", "twoPass": "always", **options})
    request_path.write_text(json.dumps(request), encoding="utf-8")
    audio = object()
    monkeypatch.setitem(sys.modules, "faster_whisper.audio", SimpleNamespace(decode_audio=lambda *_args, **_kwargs: audio))
    monkeypatch.setattr(worker, "energy_regions", lambda *_args, **_kwargs: ([(0, 30)], {"activeSec": 20, "keptSec": 30}))
    monkeypatch.setattr(worker, "concat_regions", lambda *_args: (audio, [(0, 30, 0)]))
    return job


def test_job_does_not_let_a_more_verbose_pass_replace_clear_words(tmp_path: Path, monkeypatch):
    job = prepare_energy_job(tmp_path, monkeypatch)
    original = lyric_segment("we can make it")
    wrong = lyric_segment("we can bake it", 0.65)
    extra = lyric_segment("come home tonight", start=10)

    class PassProvider:
        def __init__(self):
            self.calls = 0

        def transcribe(self, _source, **_options):
            self.calls += 1
            return iter([original] if self.calls == 1 else [wrong, extra]), SimpleNamespace(language="en")

    observed = []
    run_job(job, lambda *_: PassProvider(), pass_observer=lambda name, rows: observed.append((name, rows)))
    transcript = json.loads((job / "artifacts" / "timed-transcript.json").read_text(encoding="utf-8"))
    assert [s["text"] for s in transcript["segments"]] == ["we can make it", "come home tonight"]
    assert [name for name, _ in observed] == ["energy", "vad"]
    assert observed[1][1][0]["text"] == "we can bake it"


def test_energy_job_uses_an_initial_prompt_without_hotwords(tmp_path: Path, monkeypatch):
    job = prepare_energy_job(tmp_path, monkeypatch, initialPrompt="make", twoPass="never")
    original = lyric_segment("we can bake it", [0.95, 0.95, 0.4, 0.95])
    corrected = lyric_segment("we can make it")
    calls = []

    class PassProvider:
        def transcribe(self, _source, **options):
            calls.append(options)
            return iter([corrected if "initial_prompt" in options else original]), SimpleNamespace(language="en")

    run_job(job, lambda *_: PassProvider())
    transcript = json.loads((job / "artifacts" / "timed-transcript.json").read_text(encoding="utf-8"))
    assert transcript["passes"] == ["energy", "hint"]
    assert transcript["segments"][0]["text"] == "we can make it"
    assert "initial_prompt" not in calls[0]
    assert calls[1]["initial_prompt"] == "make"


def test_cancellation_stops_pass_consumption_and_skips_remaining_passes(tmp_path: Path, monkeypatch):
    job = prepare_energy_job(tmp_path, monkeypatch, hotwords="make")
    calls = []
    consumed = []

    class PassProvider:
        def transcribe(self, _source, **_options):
            calls.append(True)

            def rows():
                yield lyric_segment("we can make it")
                (job / "cancel.json").write_text("{}", encoding="utf-8")
                yield lyric_segment("come home tonight", start=10)
                consumed.append("should never decode this")

            return rows(), SimpleNamespace(language="en")

    result = run_job(job, lambda *_: PassProvider())
    assert result["state"] == "cancelled"
    assert len(calls) == 1
    assert consumed == []
    assert not (job / "result.json").exists()


def test_deadline_stops_pass_consumption(tmp_path: Path, monkeypatch):
    from scripts import strukture_helper_worker as worker

    job = prepare_energy_job(tmp_path, monkeypatch)
    request_path = job / "request.json"
    request = json.loads(request_path.read_text(encoding="utf-8"))
    request["deadlineAtMs"] = 2000
    request_path.write_text(json.dumps(request), encoding="utf-8")
    clock = [1.0]
    monkeypatch.setattr(worker.time, "time", lambda: clock[0])

    class PassProvider:
        def transcribe(self, _source, **_options):
            def rows():
                clock[0] = 3.0
                yield lyric_segment("we can make it")
                pytest.fail("deadline should stop consuming this pass")
            return rows(), SimpleNamespace(language="en")

    with pytest.raises(TimeoutError, match="deadline"):
        run_job(job, lambda *_: PassProvider())
    assert not (job / "result.json").exists()


def test_sung_word_ends_hold_while_the_voice_does():
    np = pytest.importorskip("numpy")
    from scripts.strukture_helper_worker import ALIGN_SR, hold_sung_ends

    sr = ALIGN_SR
    t = np.arange(int(3.0 * sr)) / sr
    tone = 0.3 * np.sin(2 * np.pi * 220 * t)
    voice = np.zeros_like(t)
    voice[(t >= 0.5) & (t < 1.5)] = 1.0  # "first", held a second
    voice[(t >= 1.8) & (t < 2.2)] = 1.0  # "second", after a breath
    voice[(t >= 2.4) & (t < 2.9)] = 1.0  # "third" runs straight into "fourth"
    audio = (tone * voice).astype(np.float32)
    # CTC marks each word for a frame or two; a word with nothing to align (an ampersand) has confidence 0
    words = [
        {"text": "first", "startSec": 10.5, "endSec": 10.54, "confidence": 0.9},
        {"text": "&", "startSec": 10.54, "endSec": 10.54, "confidence": 0.0},
        {"text": "second", "startSec": 11.8, "endSec": 11.82, "confidence": 0.8},
        {"text": "third", "startSec": 12.4, "endSec": 12.44, "confidence": 0.7},
        {"text": "fourth", "startSec": 12.6, "endSec": 12.62, "confidence": 0.7},
    ]
    hold_sung_ends(audio, 10.0, words)
    assert words[0]["endSec"] == pytest.approx(11.5, abs=0.02)  # held until the voice stops, not across the breath
    assert words[1]["endSec"] == 10.54  # untouched
    assert words[2]["endSec"] == pytest.approx(12.2, abs=0.02)
    assert words[3]["endSec"] == pytest.approx(12.6)  # never past the next word's start
    assert words[4]["endSec"] == pytest.approx(12.9, abs=0.02)


def test_a_word_does_not_stay_lit_through_singing_the_text_does_not_have():
    np = pytest.importorskip("numpy")
    from scripts.strukture_helper_worker import ALIGN_SR, LONGEST_HOLD, hold_sung_ends

    # two short lines in five minutes that are almost silent: "loud" is the singing's, not the silence's
    audio = _voiced(np, ALIGN_SR, [(20.0, 20.6), (100.0, 112.0)], dur=300.0)
    words = [{"text": "low", "startSec": 20.0, "endSec": 20.04, "confidence": 0.9}, {"text": "tide", "startSec": 100.0, "endSec": 100.04, "confidence": 0.9}]
    hold_sung_ends(audio, 0.0, words)
    assert words[0]["endSec"] == pytest.approx(20.6, abs=0.03)
    assert words[1]["endSec"] == pytest.approx(100.04 + LONGEST_HOLD, abs=0.03)


def _voiced(np, sr, spans, dur=3.0, bleed=0.0):
    """A 220 Hz voice sounding in each (start, end) of `spans` seconds, over faint noise (`bleed` = a tick every 125 ms)."""
    t = np.arange(int(dur * sr)) / sr
    voice = np.zeros_like(t)
    for a, b in spans:
        voice[(t >= a) & (t < b)] = 1.0
    audio = 0.3 * np.sin(2 * np.pi * 220 * t) * voice + 0.0005 * np.random.default_rng(1).standard_normal(len(t))
    if bleed:
        for k in range(0, len(t), sr // 8):
            audio[k:k + sr // 2000] += bleed                       # 0.5 ms clicks, the vocal stem's drum bleed
    return audio.astype(np.float32)


def test_a_word_after_a_pause_starts_where_the_voice_comes_in():
    np = pytest.importorskip("numpy")
    from scripts.strukture_helper_worker import ALIGN_SR, snap_voice_entries

    # the line comes in at 1.000 s after a pause; CTC put its first word 0.43 s late (on the vowel), the next word right
    audio = _voiced(np, ALIGN_SR, [(0.2, 0.6), (1.0, 2.5)], bleed=0.2)
    words = [
        {"text": "end", "startSec": 10.2, "endSec": 10.6, "confidence": 0.9},
        {"text": "And", "startSec": 11.43, "endSec": 11.6, "confidence": 0.8},
        {"text": "with", "startSec": 11.6, "endSec": 11.9, "confidence": 0.8},
    ]
    assert snap_voice_entries(audio, 10.0, words) == 1
    assert words[1]["startSec"] == pytest.approx(11.0, abs=0.012)    # to the millisecond, within the 20 ms window's half
    assert words[1]["snapped"] is True
    assert words[2]["startSec"] == 11.6 and "snapped" not in words[2]  # sung straight on: the aligner's start stays
    assert words[0]["startSec"] == 10.2                                # no pause before it inside the passage's start


def test_no_pause_no_snap_and_never_into_the_word_ahead():
    np = pytest.importorskip("numpy")
    from scripts.strukture_helper_worker import ALIGN_SR, snap_voice_entries

    # one held phrase from 0.2 s: nothing comes in out of a pause near the second word
    held = _voiced(np, ALIGN_SR, [(0.2, 2.8)])
    words = [{"text": "a", "startSec": 10.2, "endSec": 11.0, "confidence": 0.9}, {"text": "b", "startSec": 11.2, "endSec": 11.6, "confidence": 0.9}]
    assert snap_voice_entries(held, 10.0, words) == 0 and words[1]["startSec"] == 11.2
    # an entry 0.3 s ahead of a word belongs to the word still sounding there: left alone
    audio = _voiced(np, ALIGN_SR, [(1.0, 2.5)])
    words = [{"text": "x", "startSec": 10.9, "endSec": 11.5, "confidence": 0.9}, {"text": "y", "startSec": 11.3, "endSec": 11.8, "confidence": 0.9}]
    snap_voice_entries(audio, 10.0, words)
    assert words[1]["startSec"] == 11.3
    # a word too far from any entry (more than 0.5 s after the aligner's start) and a confidence-0 word stay
    words = [{"text": "z", "startSec": 10.3, "endSec": 10.5, "confidence": 0.9}, {"text": "&", "startSec": 11.0, "endSec": 11.0, "confidence": 0.0}]
    assert snap_voice_entries(audio, 10.0, words) == 0


def test_two_words_at_one_entry_the_first_takes_it_never_the_second():
    np = pytest.importorskip("numpy")
    from scripts.strukture_helper_worker import ALIGN_SR, snap_voice_entries

    # "I love" sung from 1.000 s: CTC put "I" 10 ms late and "love" right after it (the review's case, 0.48.2)
    audio = _voiced(np, ALIGN_SR, [(1.0, 2.5)])
    words = [{"text": "I", "startSec": 11.01, "endSec": 11.03, "confidence": 0.9}, {"text": "love", "startSec": 11.04, "endSec": 11.4, "confidence": 0.9}]
    assert snap_voice_entries(audio, 10.0, words) == 1
    assert words[0]["startSec"] == pytest.approx(11.0, abs=0.012) and words[1]["startSec"] == 11.04 and "snapped" not in words[1]
    # "I" already on the entry (too close to move): "love" never jumps onto it, or before "I"
    words = [{"text": "I", "startSec": 11.003, "endSec": 11.03, "confidence": 0.9}, {"text": "love", "startSec": 11.04, "endSec": 11.4, "confidence": 0.9}]
    assert snap_voice_entries(audio, 10.0, words) == 0
    assert [w["startSec"] for w in words] == [11.003, 11.04]


# --- [0.66.0] many listeners, one vote -------------------------------------------------------------------------------

def heard(text: str, start: float = 1.0, step: float = 0.4, p: float = 0.9, opens: bool = True) -> list[dict]:
    from scripts.strukture_helper_worker import vote_token

    return [{"token": vote_token(w), "text": w, "start": start + i * step, "end": start + (i + 0.9) * step, "p": p, "opens": opens and i == 0}
            for i, w in enumerate(text.split())]


def said(words: list[dict]) -> str:
    return " ".join(w["text"] for w in words)


def test_the_language_is_the_one_heard_over_the_whole_song():
    from scripts.strukture_helper_worker import summed_language

    # an intro of held vowels sounds like Latin; the verses after it do not
    code, chance = summed_language([{"la": 0.6, "en": 0.3}, {"en": 0.95, "la": 0.01}, {"en": 0.9, "cy": 0.05}])
    assert code == "en" and chance == pytest.approx((0.3 + 0.95 + 0.9) / 3)
    assert summed_language([]) == ("", 0.0)


def test_runaway_repeats_go_and_sung_repeats_stay():
    from scripts.strukture_helper_worker import drop_runaway

    sung = heard("no no no no no no no no", step=0.43)
    assert drop_runaway(sung) == sung
    wall = heard("no " * 40, start=10, step=0.02)
    kept = drop_runaway(heard("we can make it", start=1) + wall + heard("come home", start=20))
    assert said(kept).startswith("we can make it") and said(kept).endswith("come home")
    assert len(kept) < 12


def test_the_vote_repairs_each_listeners_own_mistakes():
    from scripts.strukture_helper_worker import vote_words

    listeners = [heard("the lanterns on the water"), heard("the lantern on the water"), heard("the lanterns on a water"),
                 heard("the lanterns on the water") + heard("thank you", start=9), heard("the lanterns on the water", step=0.41)]
    voted = vote_words(listeners)
    assert said(voted) == "the lanterns on the water"
    assert [w["votes"] for w in voted] == [5, 4, 5, 4, 5]
    assert voted[1]["p"] == pytest.approx(0.9 * 4 / 5)                # one of five heard something else: less sure
    assert vote_words([]) == []


def test_the_vote_keeps_a_phrase_most_listeners_skipped_only_when_enough_heard_it():
    from scripts.strukture_helper_worker import vote_words

    verse = heard("hold the line"); echo = heard("hold the line", start=3)
    assert said(vote_words([verse + echo, verse + echo, verse, verse, verse])) == "hold the line hold the line"  # two of five
    assert said(vote_words([verse + echo, verse, verse, verse, verse])) == "hold the line"


def test_repeated_words_are_counted_not_merged_and_never_swap_places():
    from scripts.strukture_helper_worker import vote_words

    five = heard("so low low low low low down", step=0.3)
    assert said(vote_words([five, five, heard("so low low low down", step=0.3)])) == "so low low low low low down"
    # the two middles come out a hair the wrong way round: the words stay in the order they were heard in
    a = heard("paper moons"); b = heard("paper moons"); c = heard("paper moons")
    a[0]["start"] = b[0]["start"] = 1.42
    voted = vote_words([a, b, c])
    assert said(voted) == "paper moons"
    assert voted[0]["start"] <= voted[1]["start"]


def test_words_only_some_listeners_heard_go_in_by_time():
    from scripts.strukture_helper_worker import vote_words

    # three heard the vowels of the intro, three others one late word: nothing they share says which comes first
    intro = heard("da da da da", start=1.0); late = heard("tide", start=41.5); verse = heard("low tide again", start=60.0)
    for listeners in ([late + verse] * 3 + [intro + verse] * 3, [intro + verse] * 3 + [late + verse] * 3):
        voted = vote_words(listeners)
        assert said(voted) == "da da da da tide low tide again"
        assert [w["start"] for w in voted] == pytest.approx([1.0, 1.4, 1.8, 2.2, 41.5, 60.0, 60.4, 60.8])


def test_a_word_whisper_split_in_two_is_one_word_again():
    from scripts.strukture_helper_worker import whole_words

    def joined(*texts: str) -> list[str]:
        words = whole_words([{"word": t, "start": float(i), "end": i + 0.9, "probability": 0.5 + 0.1 * i} for i, t in enumerate(texts)])
        return [w["word"].strip() for w in words]

    assert joined(" Y", "'all", " come", " good", "-night") == ["Y'all", "come", "good-night"]
    assert joined(" lorsqu", "'on", " es", "-tu", " R", "&B", " 10", ",000") == ["lorsqu'on", "es-tu", "R&B", "10,000"]
    assert joined(" La", "-la", "-la", "-la") == ["La", "la", "la", "la"]                  # each sung by itself
    assert joined(" run", " 'cause", " -", " tide") == ["run", "'cause", "-", "tide"]     # written apart: words of their own
    assert joined("'cause", " I", "'m") == ["'cause", "I'm"]
    one = whole_words([{"word": " we", "start": 1.0, "end": 1.2, "probability": 0.9}, {"word": "'re", "start": 1.2, "end": 1.5, "probability": 0.7}])[0]
    assert (one["start"], one["end"]) == (1.0, 1.5) and one["probability"] == pytest.approx(0.8)


@pytest.mark.parametrize("credit", ["Sous-titrage ST' 501", "Sous-titres r\u00e9alis\u00e9s par la communaut\u00e9", "Merci d'avoir regard\u00e9 cette vid\u00e9o !",
                                    "Untertitelung des ZDF, 2020", "Gracias por ver el video.", "\u041f\u0440\u043e\u0434\u043e\u043b\u0436\u0435\u043d\u0438\u0435 \u0441\u043b\u0435\u0434\u0443\u0435\u0442..."])
def test_subtitle_credits_in_other_languages_are_no_lyrics(credit):
    from scripts.strukture_helper_worker import judge_segment

    def line(text): return {"text": text, "words": [{"word": f" {w}", "start": 0, "end": 1, "probability": 0.95} for w in text.split()]}
    assert judge_segment(line(credit))[0] is False
    assert judge_segment(line("Sous le pont la mer est calme"))[0] is True


def test_an_endless_syllable_is_no_word():
    from scripts.strukture_helper_worker import heard_words

    rows = [{"words": [{"word": w, "start": i, "end": i + 0.5, "probability": 0.9} for i, w in enumerate(["B" + "o" * 80, "Mississippi", "he" * 30])]}]
    assert said(heard_words(rows)) == "Mississippi"


def test_the_better_timekeepers_give_a_word_its_time():
    from scripts.strukture_helper_worker import vote_words

    early = heard("night signal", start=0.8); right = heard("night signal", start=1.0)
    assert [w["start"] for w in vote_words([early, early, early, right], timekeepers={3})] == pytest.approx([1.0, 1.4])
    assert [w["start"] for w in vote_words([early, early, early], timekeepers={3})] == pytest.approx([0.8, 1.2])


def test_voted_words_become_lines():
    from scripts.strukture_helper_worker import vote_words, voted_segments

    first = heard("we can make it"); second = heard("come home tonight", start=2.6); third = heard("after the rest", start=9)
    listeners = [first + second + third, first + second + third, first + heard("come home tonight", start=2.6, opens=False) + third]
    lines = voted_segments(vote_words(listeners))
    assert [l["text"] for l in lines] == ["we can make it", "come home tonight", "after the rest"]  # two of three opened a line there
    assert all(l["agreed"] is True for l in lines)
    long = voted_segments(vote_words([heard("one two three four five six seven eight nine ten eleven twelve thirteen fourteen", opens=False)]))
    assert [len(l["words"]) for l in long] == [7, 7]


def test_a_line_starts_once_where_the_listeners_disagree_by_a_word():
    from scripts.strukture_helper_worker import vote_words, voted_segments

    def reading(text: str, starts: set[int]) -> list[dict]:
        words = heard(text)
        for k, word in enumerate(words):
            word["opens"] = k in starts
        return words

    text = "now the tide is low Come home tonight"
    # most start the line on "Come", two of five a word later: one line there, not a lone "Come"
    votes = [reading(text, {0, 5}), reading(text, {0, 5}), reading(text, {0, 5}), reading(text, {0, 6}), reading(text, {0, 6})]
    assert [l["text"] for l in voted_segments(vote_words(votes))] == ["now the tide is low", "Come home tonight"]
    # "I" is always a capital: on its own it is no sign of a line
    assert len(voted_segments(vote_words([reading("so tonight I come home", {0, 2}), reading("so tonight I come home", {0}), reading("so tonight I come home", {0})]))) == 1


def test_scraps_a_few_listeners_made_of_noise_are_left_out():
    from scripts.strukture_helper_worker import vote_words, voted_segments

    line = heard("we can make it", p=0.9); scrap = heard("legend", start=8, p=0.3); unsure = heard("come home", start=14, p=0.5)
    voted = vote_words([line + scrap + unsure, line + scrap + unsure, line, line])
    assert [w["text"] for w in voted] == ["we", "can", "make", "it", "legend", "come", "home"]
    assert [l["text"] for l in voted_segments(voted)] == ["we can make it", "come home"]          # 0.15 goes, 0.25 stays and shows as unsure


class ManyEars:
    """A model that also listens piece by piece: what it hears depends on how it is asked."""

    def __init__(self, answers: dict, calls: list, name: str = "first"):
        self.answers, self.calls, self.name = answers, calls, name

    def _hear(self, how: str, options: dict):
        self.calls.append((self.name, how, options.get("language")))
        answer = self.answers.get(how, "we can make it")
        if isinstance(answer, Exception):
            raise answer
        return iter([lyric_segment(answer)]), SimpleNamespace(language="la", language_probability=0.4)

    def transcribe(self, _source, **options):
        return self._hear("vad" if options.get("vad_filter") else "energy", options)

    def transcribe_pieces(self, _audio, pieces, *, batch_size=8, **options):
        assert pieces == [(0, 30)] and batch_size in (2, 8)
        return self._hear("pieces", options)

    def song_language(self, _audio):
        return "en", 0.9


def with_second_model(job: Path, tmp_path: Path) -> Path:
    second = tmp_path / "faster-whisper-large-v2"
    second.mkdir()
    (second / "model.bin").write_bytes(b"another local model")
    request = json.loads((job / "request.json").read_text(encoding="utf-8"))
    request["options"] |= {"secondModelPath": str(second.resolve()), "secondModelSha256": tree_sha256(second), "language": ""}
    (job / "request.json").write_text(json.dumps(request), encoding="utf-8")
    return second


def transcript_of(job: Path) -> dict:
    return json.loads((job / "artifacts" / "timed-transcript.json").read_text(encoding="utf-8"))


def test_on_the_gpu_two_models_listen_and_vote(tmp_path: Path, monkeypatch):
    job = prepare_energy_job(tmp_path, monkeypatch, device="cuda")
    second = with_second_model(job, tmp_path)
    calls: list = []
    heard_by_first = {"energy": "we can bake it", "vad": "we can bake it"}
    run_job(job, lambda path, _options: ManyEars(heard_by_first if path != second else {}, calls, path.name))
    transcript = transcript_of(job)
    assert [s["text"] for s in transcript["segments"]] == ["we can make it"]
    assert transcript["segments"][0]["agreed"] is True
    assert transcript["listeners"] == 9 and transcript["secondModel"] == "faster-whisper-large-v2"
    assert transcript["language"] == "en" and transcript["languageProbability"] == pytest.approx(0.9)
    assert {language for _, _, language in calls} == {"en"}           # every listener is told the song's language
    assert [name for name, _, _ in calls] == ["model"] * 5 + ["faster-whisper-large-v2"] * 4


def test_a_listener_the_card_has_no_room_for_is_left_out(tmp_path: Path, monkeypatch):
    job = prepare_energy_job(tmp_path, monkeypatch, device="cuda")
    calls: list = []
    run_job(job, lambda *_: ManyEars({"pieces": RuntimeError("CUDA failed with error out of memory")}, calls))
    transcript = transcript_of(job)
    assert [s["text"] for s in transcript["segments"]] == ["we can make it"]
    assert len(transcript["skippedPasses"]) == 3
    # two are too few for a vote: they are merged and judged as before 0.66.0
    assert "listeners" not in transcript and "agreed" not in transcript["segments"][0]
    assert len(calls) == 2 + 3 * 2                                    # each piece run was tried again with a smaller batch


def test_the_first_listener_has_to_succeed(tmp_path: Path, monkeypatch):
    job = prepare_energy_job(tmp_path, monkeypatch, device="cuda")
    with pytest.raises(RuntimeError, match="no kernel"):
        run_job(job, lambda *_: ManyEars({"energy": RuntimeError("no kernel")}, []))


def test_the_cpu_keeps_its_two_passes(tmp_path: Path, monkeypatch):
    job = prepare_energy_job(tmp_path, monkeypatch, device="cpu")
    calls: list = []
    run_job(job, lambda *_: ManyEars({}, calls))
    assert [how for _, how, _ in calls] == ["energy", "vad"]
    assert "listeners" not in transcript_of(job)


@pytest.mark.parametrize("damage", ["changed", "gone"])
def test_a_second_model_that_is_not_the_reviewed_one_is_never_loaded(tmp_path: Path, monkeypatch, damage: str):
    job = prepare_energy_job(tmp_path, monkeypatch, device="cuda")
    second = with_second_model(job, tmp_path)
    if damage == "changed":
        (second / "model.bin").write_bytes(b"mutated")
    else:
        (second / "model.bin").unlink(); second.rmdir()
    loaded: list = []
    run_job(job, lambda path, _options: loaded.append(path.name) or ManyEars({}, []))
    transcript = transcript_of(job)
    assert loaded == ["model"]                                          # the song still gets its lyrics, from the first model
    assert transcript["listeners"] == 5 and transcript["secondModel"] == ""
    assert transcript["skippedPasses"] == ["second model: the files of faster-whisper-large-v2 are missing or changed"]


def test_an_english_only_model_has_no_vote_in_another_language(tmp_path: Path, monkeypatch):
    job = prepare_energy_job(tmp_path, monkeypatch, device="cuda")
    second = with_second_model(job, tmp_path)
    distil = second.rename(tmp_path / "faster-whisper-distil-large-v3")
    request = json.loads((job / "request.json").read_text(encoding="utf-8"))
    request["options"]["secondModelPath"] = str(distil.resolve())
    (job / "request.json").write_text(json.dumps(request), encoding="utf-8")
    loaded: list = []

    class Spanish(ManyEars):
        def song_language(self, _audio):
            return "es", 0.9

    run_job(job, lambda path, _options: loaded.append(path.name) or Spanish({"energy": "luna de papel"}, []))
    assert loaded == ["model"]
    assert "knows English only" in transcript_of(job)["skippedPasses"][0]


def test_a_hinted_reading_mends_the_vote_only_where_it_heard_the_hint(tmp_path: Path, monkeypatch):
    def transcribed(folder: str, hinted: list[dict]) -> str:
        home = tmp_path / folder
        home.mkdir()
        job = prepare_energy_job(home, monkeypatch, device="cuda", hotwords="Vell")

        class Hinted(ManyEars):
            def transcribe(self, source, **options):
                if "hotwords" in options:
                    return iter(hinted), SimpleNamespace(language="en")
                return super().transcribe(source, **options)

            def _hear(self, how, options):
                sure = [0.95, 0.4, 0.95, 0.95]                          # everybody heard the second word, nobody clearly
                return iter([lyric_segment("Mara Bell sings tonight", sure)]), SimpleNamespace(language="en")

        run_job(job, lambda *_: Hinted({}, []))
        return " / ".join(segment["text"] for segment in transcript_of(job)["segments"])

    assert transcribed("mended", [lyric_segment("Mara Vell sings tonight")]) == "Mara Vell sings tonight"
    # without a word of the hint in it, it is one more reading: no say over the vote, no lines the vote left out
    assert transcribed("other", [lyric_segment("Mara fell sings tonight"), lyric_segment("thanks everyone", start=20)]) == "Mara Bell sings tonight"


def test_words_most_heard_clearly_are_not_weak_for_a_hinted_reading():
    from scripts.strukture_helper_worker import merge_passes, vote_words, voted_segments

    most = heard("the lantern burns low", p=0.95); few = heard("the burns low", p=0.95)
    few[1]["start"], few[1]["end"], few[2]["start"], few[2]["end"] = 1.8, 2.16, 2.2, 2.56
    voted = voted_segments(vote_words([most] * 6 + [few] * 3))
    assert voted[0]["words"][1]["probability"] < 0.65                   # shows as unsure: three of nine did not hear it
    hinted = [{"start": 1.0, "end": 2.56, "text": "the mantra burns low", "words": [{"word": w["text"], "start": w["start"], "end": w["end"], "probability": 0.96} for w in heard("the mantra burns low")]}]
    assert merge_passes(voted, hinted, "mantra", hinted=True)[0]["text"] == "the lantern burns low"


def test_a_last_window_of_one_frame_does_not_crash_the_song(monkeypatch, tmp_path: Path):
    from scripts.strukture_helper_worker import faster_whisper_provider

    class LibraryModel:
        """faster-whisper 1.2.1: find_alignment raises when a window has no time to give its words."""

        def __init__(self, *_args, **_kwargs):
            pass

        def find_alignment(self, _tokenizer, text_tokens, _encoded, num_frames):
            if num_frames <= 1:
                raise IndexError("boolean index did not match indexed array along axis 0")
            return [["word"] for _ in text_tokens]

        def transcribe(self, _audio, **_options):
            windows = [(3000, "we can make it"), (1, "Thank you.")]
            rows = (SimpleNamespace(text=text, words=self.find_alignment(None, [[1]], None, frames)[0]) for frames, text in windows)
            return rows, SimpleNamespace(language="en")

    monkeypatch.setitem(sys.modules, "faster_whisper", SimpleNamespace(WhisperModel=LibraryModel, __version__="1.2.1"))
    model = faster_whisper_provider(tmp_path, {"device": "cpu"})
    rows, info = model.transcribe(None, word_timestamps=True)
    assert [row.text for row in rows] == ["we can make it"] and info.language == "en"
    model.model = SimpleNamespace(is_multilingual=False)               # an English-only model cannot tell languages apart
    assert model.song_language(None) == ("en", 1.0)
    with pytest.raises(IndexError):                                    # a batch of pieces: never lose all of them quietly
        model.find_alignment(None, [[1], [2]], None, 1)


# --- [0.66.0] the aligner, held by what was heard --------------------------------------------------------------------

LETTERS = ("-", "|", "A", "B", "N", "O")


def _letters(np, frames: int, spoken: list[tuple[int, str]]):
    """Log-probabilities in which each word's letters light up from its frame on, two frames a letter."""
    chance = np.full((frames, len(LETTERS)), 0.01)
    chance[:, 0] = 0.95
    for at, word in spoken:
        for k, letter in enumerate(word):
            chance[at + 2 * k:at + 2 * k + 2] = 0.01
            chance[at + 2 * k:at + 2 * k + 2, LETTERS.index(letter)] = 0.95
    return np.log(chance / chance.sum(axis=1, keepdims=True))


def test_held_words_stay_in_place_when_the_text_misses_repeats():
    np = pytest.importorskip("numpy")
    from scripts.strukture_helper_worker import held_path, tokenize_for_ctc

    # "NO" is sung ten times, half a second apart; the text has two of them: the ones heard at 3 s and 3.5 s
    em = _letters(np, 400, [(25 * k, "NO") for k in range(2, 12)] + [(350, "BAN")])
    ids, slices, words = tokenize_for_ctc("NO NO BAN", LETTERS)
    attacks = np.zeros(400)
    held = held_path(em, ids, slices, 1, [3.0, 3.5, None], attacks)
    assert [round(w[0] * 0.02, 2) for w in held] == [3.0, 3.5, 7.0]
    assert all(w[2] > 0.8 for w in held)
    # a word nobody can find goes near its time and says so
    lost = held_path(_letters(np, 400, [(150, "NO")]), *tokenize_for_ctc("NO BAN", LETTERS)[:2], 1, [3.0, 5.0], attacks)
    assert abs(lost[1][0] * 0.02 - 5.0) <= 0.35 and lost[1][2] < 0.2


def test_a_word_is_not_stretched_to_a_letter_of_a_later_line():
    np = pytest.importorskip("numpy")
    from scripts.strukture_helper_worker import held_path, tokenize_for_ctc

    # the end of "BANANA" is swallowed; an "A" that would do sounds a minute later
    em = _letters(np, 3200, [(100, "BANAN"), (3000, "A")])
    ids, slices, _ = tokenize_for_ctc("BANANA", LETTERS)
    first, last, _ = held_path(em, ids, slices, 1, [2.0], np.zeros(3200))[0]
    assert first == 100 and last < 200


def test_only_what_the_page_counts_as_a_word_is_one():
    from scripts.strukture_helper_worker import tokenize_for_ctc

    # the held times come one per word of the page's count: a next-line sign is no space there, a byte-order mark is
    assert tokenize_for_ctc("low\ufefftide\u00a0come\u0085in\n home", LETTERS)[2] == ["low", "tide", "come\u0085in", "home"]


def test_the_aligner_hears_the_sung_stretches_and_not_the_silence():
    np = pytest.importorskip("numpy")
    torch = pytest.importorskip("torch")
    from scripts.strukture_helper_worker import ALIGN_SR, sung_emissions

    heard_seconds = []

    def model(wav):
        heard_seconds.append((round(wav.shape[1] / ALIGN_SR, 1), float(wav.pow(2).mean().sqrt())))
        return torch.zeros(1, wav.shape[1] // 320 - 1, 4), None

    audio = 0.05 * _voiced(np, ALIGN_SR, [(30.0, 32.0), (90.0, 92.0), (94.0, 95.0)], dur=120.0)
    em = sung_emissions(model, audio)
    assert em.shape == (6000, 4)
    assert [seconds for seconds, _ in heard_seconds] == [5.0, 8.0]      # each stretch with 1.5 s around it; a short rest joins two
    assert all(rms == pytest.approx(0.1, rel=0.05) for _, rms in heard_seconds)   # quiet stems reach it as loud as speech
    chance = em.exp()
    assert float(chance[3000, 0]) == 1.0 and float(chance[3000, 1:].max()) < 1e-4  # silence for certain between them
    assert float(chance[1550, 1]) == pytest.approx(0.25)
    assert sung_emissions(model, np.zeros(ALIGN_SR * 5, dtype=np.float32)) is None


def test_a_word_starts_on_the_attack_of_the_voice():
    np = pytest.importorskip("numpy")
    from scripts.strukture_helper_worker import held_path, tokenize_for_ctc

    # the letters are vague from 1.00 s to 1.20 s: the voice's attack at 1.06 s decides
    em = np.log(np.full((100, len(LETTERS)), 1 / len(LETTERS)))
    attacks = np.zeros(100); attacks[53] = 1.0
    ids, slices, _ = tokenize_for_ctc("NO", LETTERS)
    assert held_path(em, ids, slices, 1, [1.1], attacks)[0][0] == 53


def test_words_that_do_not_fit_the_audio_and_words_without_letters():
    np = pytest.importorskip("numpy")
    from scripts.strukture_helper_worker import held_path, tokenize_for_ctc

    ids, slices, _ = tokenize_for_ctc("BANANA BANANA", LETTERS)
    assert held_path(_letters(np, 8, []), ids, slices, 1, [None, None], np.zeros(8)) is None
    ids, slices, _ = tokenize_for_ctc("NO & BAN", LETTERS)
    path = held_path(_letters(np, 100, [(10, "NO"), (50, "BAN")]), ids, slices, 1, [None, None, None], np.zeros(100))
    assert path[1] is None and path[0][0] == 10 and path[2][0] == 50


def test_attacks_mark_where_the_voice_comes_in():
    np = pytest.importorskip("numpy")
    from scripts.strukture_helper_worker import ALIGN_SR, voice_attacks

    t = np.arange(3 * ALIGN_SR) / ALIGN_SR
    voice = sum(np.sin(2 * np.pi * 220 * k * t) / k for k in range(1, 20)) * ((t >= 1.0) & (t < 2.0)) * 0.2
    audio = (voice + 0.0005 * np.random.default_rng(1).standard_normal(len(t))).astype(np.float32)
    attacks = voice_attacks(audio, len(audio) // 320)
    assert abs(int(np.argmax(attacks)) * 0.02 - 1.0) <= 0.06
    assert attacks[:45].max() < 0.35                                   # the noise before it is no attack
    assert attacks.min() >= 0 and attacks.max() <= 1


def test_a_long_passage_is_read_without_drifting():
    pytest.importorskip("numpy")
    torch = pytest.importorskip("torch")
    from scripts.strukture_helper_worker import ALIGN_SR, ctc_emissions

    def model(wav):
        # like the real one: a frame every 320 samples, one fewer than fit; each frame knows which sample it stands on
        frames = wav.shape[1] // 320 - 1
        out = torch.zeros(1, frames, 2)
        out[0, :, 1] = wav[0, ::320][:frames]
        return out, None

    audio = torch.arange(ALIGN_SR * 95).numpy().astype("float32") / (ALIGN_SR * 95)
    em = ctc_emissions(model, audio)
    place = (em[:, 1] - em[:, 0]) * (ALIGN_SR * 95) / 320              # the frame each row was read at
    assert abs(em.shape[0] - len(audio) // 320) <= 1
    assert float((place - torch.arange(em.shape[0])).abs().max()) < 0.6


@pytest.mark.skipif(os.name != "nt", reason="Windows priority classes")
def test_the_worker_runs_below_normal_priority() -> None:
    """An untyped SetPriorityClass call gets half a handle and changes nothing: ask Windows what the class is after it."""
    program = (
        "import ctypes, sys; sys.path.insert(0, sys.argv[1]); import strukture_helper_worker as worker; "
        "k32 = ctypes.WinDLL('kernel32'); k32.GetCurrentProcess.restype = ctypes.c_void_p; "
        "k32.GetPriorityClass.argtypes = [ctypes.c_void_p]; "
        "worker.lower_process_priority(); print(hex(k32.GetPriorityClass(k32.GetCurrentProcess())))"
    )
    scripts = Path(__file__).resolve().parents[1]
    done = subprocess.run([sys.executable, "-c", program, str(scripts)], stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=60)
    assert done.stdout.strip() == "0x4000", done.stdout + done.stderr   # BELOW_NORMAL_PRIORITY_CLASS
