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
