"""strukture_earshot.py, the MCP server's ears [0.46.0]: listen orders, jobs a model collects later, the LOG line, the MCP
content parts, nothing on stdout — with a fake earshot (the runner) — and the soundfile decoder and music side that stand
in for ffmpeg (those need numpy, soundfile and soxr, and are skipped without them).

    python -m pytest -q scripts/tests/test_strukture_earshot.py
"""
from __future__ import annotations

import base64
import importlib.util
import json
import os
import sys
import threading
import types
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import strukture_earshot as se  # noqa: E402

HAVE_AUDIO = all(importlib.util.find_spec(m) for m in ("numpy", "soundfile", "soxr"))
needs_audio = pytest.mark.skipif(not HAVE_AUDIO, reason="needs numpy, soundfile and soxr")
SUMMARY = "0.56 s short transient (attack 3 ms, decays in 190 ms). Sounds most like: a single mechanical key press"


@pytest.fixture
def song(tmp_path):
    p = tmp_path / "Fathom.wav"
    p.write_bytes(b"RIFF")
    return str(p)


def order(path, op="describe", wait=5, **args):
    return {"op": op, "label": '"Fathom"', "sides": {"path": None}, "args": {"path": path, "start": None, **args}, "wait": wait}


def text_of(reply):
    return "\n".join(str(v) for k, v in reply.content if k == "text")


def test_a_quick_listen_answers_in_the_call_and_writes_its_log_line(song):
    seen, logged = [], []
    listener = se.Listener(first_job=1, on_done=logged.append, runner=lambda op, args, sides: seen.append((op, args, sides)) or f"{SUMMARY}\n\nJSON (compact): {{}}")
    reply = listener.handle(order(song, top=5))
    assert not reply.is_error
    assert seen == [("describe", {"path": song, "top": 5}, {})]   # None arguments are left for earshot's defaults
    assert text_of(reply).startswith(SUMMARY)
    assert '(earshot describe · "Fathom" · heard in' in text_of(reply)
    assert listener.warm
    for _ in range(100):
        if logged:
            break
        threading.Event().wait(0.01)
    assert se.log_line(logged[0]).startswith(f'EARSHOT heard "Fathom" (describe, job 1, ') and se.log_line(logged[0]).endswith(f": {SUMMARY}")


def test_a_long_listen_comes_back_as_a_job_the_model_collects(song):
    go = threading.Event()
    listener = se.Listener(first_job=1, runner=lambda op, args, sides: go.wait(5) and "the whole song")
    first = json.loads(text_of(listener.handle(order(song, op="timeline", wait=0.05, detail="normal"))))
    assert first["listening"] and first["job"] == 1 and first["op"] == "timeline"
    assert "earshot_result" in first["hint"] and "loads the models (20 to 60 s)" in first["hint"]
    still = json.loads(text_of(listener.handle({"op": "result", "job": 1, "wait": 0.05})))
    assert still["listening"]
    go.set()
    done = listener.handle({"op": "result", "job": 1, "wait": 5})
    assert text_of(done).startswith("the whole song")
    assert listener.status()["listener"]["jobs"][0] == {"job": 1, "op": "timeline", "heard": '"Fathom"', "running": False,
                                                         "seconds": pytest.approx(listener.jobs[1].seconds, abs=0.1), "collected": True, "error": None}


def test_status_carries_the_apps_view_and_the_listeners(song):
    listener = se.Listener(first_job=1, runner=lambda op, args, sides: "ok")
    status = json.loads(text_of(listener.handle({"op": "status", "app": {"on": True, "stemEngine": "ready"}})))
    assert status["on"] is True and status["stemEngine"] == "ready"
    assert status["listener"]["warm"] is False and status["listener"]["jobs"] == []
    assert status["listener"]["home"].endswith("earshot") and status["listener"]["pinned"] == se.EARSHOT_VERSION


@pytest.mark.parametrize("bad, why", [
    ({"op": "forge"}, "unknown earshot op 'forge'"),
    ({"op": "describe", "args": {"path": "x", "query": "a kick"}}, "describe does not take query"),
    ({"op": "result", "job": 7}, "no earshot job 7 in this MCP session (jobs: none)"),
    ({"op": "result", "job": "one"}, "job must be the number earshot gave"),
    ({"op": "measure", "args": {}, "wait": "soon"}, "wait must be a number of seconds"),
])
def test_an_order_it_cannot_run_is_refused_with_why(bad, why):
    reply = se.Listener(first_job=1, runner=lambda op, args, sides: "never").handle(bad)
    assert reply.is_error and why in text_of(reply)


def test_a_missing_file_or_an_earshot_failure_is_an_error_and_a_log_line(song, tmp_path):
    class ToolFailure(Exception):
        pass

    def runner(op, args, sides):
        if op == "match":
            raise ToolFailure("match failed: AudioError: cannot decode")
        raise ValueError("bad shape")

    logged = []
    listener = se.Listener(first_job=1, on_done=logged.append, runner=runner)
    gone = listener.handle(order(str(tmp_path / "gone.wav")))
    assert gone.is_error and "no audio file at" in text_of(gone)
    assert text_of(listener.handle(order(song, op="match", query="a kick"))) == "match failed: AudioError: cannot decode"
    assert text_of(listener.handle(order(song, op="measure"))) == "measure failed: ValueError: bad shape"
    for _ in range(100):
        if len(logged) == 3:
            break
        threading.Event().wait(0.01)
    assert se.log_line(logged[0]).startswith('EARSHOT could not hear "Fathom" (describe, job 1): no audio file at')
    assert not listener.warm


def test_a_picture_becomes_image_content(song):
    jpeg = b"\xff\xd8\xff\xe0 a picture"
    reply = se.Listener(first_job=1, runner=lambda op, args, sides: ("PNG: C:/sheets/fathom.png\n\nsections ...", jpeg)).handle(order(song, op="sheet", include_image=True))
    parts = se.mcp_content(reply)
    assert parts[0] == {"type": "text", "text": "PNG: C:/sheets/fathom.png\n\nsections ..."}
    assert parts[1] == {"type": "image", "data": base64.b64encode(jpeg).decode("ascii"), "mimeType": "image/jpeg"}
    assert parts[2]["type"] == "text" and parts[2]["text"].startswith("(earshot sheet")


def test_nothing_earshot_prints_reaches_stdout_the_mcp_stream(song, capsys):
    def noisy(op, args, sides):
        print("loading weights 100%")
        return "heard"
    se.Listener(first_job=1, runner=noisy).handle(order(song))
    out, err = capsys.readouterr()
    assert "loading weights" not in out and "loading weights" in err


def test_without_earshot_installed_a_listen_says_how_to_install_it(song, monkeypatch):
    monkeypatch.setattr(se, "installed_version", lambda: None)
    listener = se.Listener(first_job=1)
    reply = listener.handle(order(song))
    assert reply.is_error and "earshot is not installed in this Python" in text_of(reply) and "INSTALL EARSHOT" in text_of(reply)
    assert listener.runner.proc is None   # no worker process started that could not listen


def test_earshot_runs_in_a_worker_process_that_answers_one_listen_at_a_time(song, tmp_path, monkeypatch):
    """Not on a thread of the MCP server, whose stdin read holds the C runtime's lock on Windows while it waits for the
    client: numpy's OpenBLAS loading on a thread waited for that lock, so the first listen hung. The worker is a process
    of its own, below normal priority, warm between listens, started again after it ended; what earshot prints goes to
    its log, never into its answers. A stand-in earshot here; the music side needs soundfile, so it is not asked for."""
    fake = tmp_path / "site"
    (fake / "earshot").mkdir(parents=True)
    (fake / "earshot" / "__init__.py").write_text("")
    (fake / "earshot" / "audio.py").write_text("class AudioError(Exception): pass\n"
                                               "def _decode(path, sr, ch): pass\ndef _src_channels(path): return 2\ndef probe(path): return {}\n")
    (fake / "earshot" / "mcp_server.py").write_text(
        "import os, sys\n"
        "class ToolFailure(Exception): pass\n"
        "def priority():\n"
        "    if os.name != 'nt': return os.nice(0)\n"
        "    import ctypes; k = ctypes.WinDLL('kernel32'); k.GetCurrentProcess.restype = ctypes.c_void_p\n"
        "    k.GetPriorityClass.argtypes = [ctypes.c_void_p]; return k.GetPriorityClass(k.GetCurrentProcess())\n"
        "def tool_describe(path, top=None, **k):\n"
        "    print('loading weights 100%')\n"
        "    return f'heard {os.path.basename(path)} top={top} pid={os.getpid()} priority={priority()}'\n"
        "def tool_sheet(path, **k): return ('PNG: x.png\\n\\nsections', b'\\xff\\xd8 jpeg')\n"
        "def tool_match(path, query, **k): raise ToolFailure('match failed: AudioError: cannot decode')\n"
        "def tool_find(path, query, **k): os._exit(3)\n")
    (fake / "earshot-0.4.0.dist-info").mkdir()
    (fake / "earshot-0.4.0.dist-info" / "METADATA").write_text("Metadata-Version: 2.1\nName: earshot\nVersion: 0.4.0\n")
    monkeypatch.syspath_prepend(str(fake))
    monkeypatch.setenv("PYTHONPATH", str(fake))
    monkeypatch.setattr(se, "HOME", tmp_path / "home")
    worker = se.Worker()
    listener = se.Listener(first_job=1, runner=worker)
    try:
        first = text_of(listener.handle(order(song, top=3)))
        pid = worker.proc.pid
        assert first.startswith("heard Fathom.wav top=3 pid=") and f"pid={os.getpid()} " not in first
        assert f"priority={0x4000}" in first if os.name == "nt" else "priority=5" in first   # BELOW_NORMAL / nice 5
        assert text_of(listener.handle(order(song, top=4))).startswith("heard Fathom.wav top=4")
        assert worker.proc.pid == pid   # the same process: the models stay warm
        sheet = listener.handle(order(song, op="sheet", include_image=True))
        assert [k for k, _ in sheet.content] == ["text", "image", "text"] and sheet.content[1][1] == b"\xff\xd8 jpeg"
        failed = listener.handle(order(song, op="match", query="a kick"))
        assert failed.is_error and text_of(failed) == "match failed: AudioError: cannot decode"
        ended = listener.handle(order(song, op="find", query="a kick"))   # the worker dies in the middle of a listen
        assert ended.is_error and "earshot's process ended (exit 3" in text_of(ended) and "the next listen starts it again" in text_of(ended)
        assert text_of(listener.handle(order(song, top=6))).startswith("heard Fathom.wav top=6")
        assert worker.proc.pid != pid
        worker.proc.kill()   # one found ended before a listen is simply started again
        worker.proc.wait()
        assert text_of(listener.handle(order(song, top=7))).startswith("heard Fathom.wav top=7")
    finally:
        worker.close()
    assert "loading weights 100%" in (tmp_path / "home" / "worker.log").read_text()


def test_job_numbers_start_somewhere_new_in_each_mcp_server():
    starts = {se.Listener(runner=lambda op, args, sides: "ok").next_id for _ in range(8)}
    assert len(starts) > 1 and all(101 <= n <= 9001 and n % 100 == 1 for n in starts)


def test_the_probe_says_what_is_installed_on_one_json_line(monkeypatch, capsys):
    monkeypatch.setattr(se, "installed_version", lambda: None)
    assert se.main(["--probe"]) == 0
    p = json.loads(capsys.readouterr().out.strip())
    assert p["earshot"] is True and p["version"] is None and p["models"] is False and p["pinned"] == "0.4.0"
    assert p["decoder"] in ("soundfile + ffmpeg", "soundfile", "ffmpeg", "none")


# ------------------------------------------------------------------------------- decoding without ffmpeg (soundfile)
def write_wav(path, left, right=None, rate=44100):
    import numpy as np
    import soundfile as sf
    x = np.asarray(left, np.float32) if right is None else np.stack([left, right], axis=1).astype(np.float32)
    sf.write(str(path), x, rate, subtype="FLOAT")
    return str(path)


@needs_audio
def test_the_decoder_keeps_earshots_conventions(tmp_path):
    import numpy as np
    n = 44100
    stereo = write_wav(tmp_path / "s.wav", np.full(n, 0.5), np.full(n, 0.25))
    x = se._decode_soundfile(stereo, 48000, 2)
    assert x.shape[1] == 2 and abs(len(x) - 48000) <= 2 and x.dtype == np.float32
    assert x[1000, 0] == pytest.approx(0.5, abs=1e-3) and x[1000, 1] == pytest.approx(0.25, abs=1e-3)
    mono = se._decode_soundfile(stereo, 48000, 1)
    assert mono.ndim == 1 and mono[1000] == pytest.approx(0.75 * se.MONO_GAIN, abs=1e-3)   # ffmpeg's -3 dB a channel
    one = write_wav(tmp_path / "m.wav", np.full(n, 0.5))
    dup = se._decode_soundfile(one, 48000, 2)
    assert dup[1000, 0] == pytest.approx(0.5, abs=1e-3) and dup[1000, 1] == pytest.approx(0.5, abs=1e-3)   # unity, both sides


@needs_audio
def test_the_decoder_hears_soundfiles_formats_and_says_which_need_ffmpeg(tmp_path, monkeypatch):
    import numpy as np

    class AudioError(RuntimeError):
        pass
    calls = []
    audio = types.SimpleNamespace(AudioError=AudioError, _decode=lambda p, sr, ch: calls.append(p) or "ffmpeg",
                                  _src_channels=lambda p: 9, probe=lambda p: {"via": "ffprobe"})
    se.install_decoder(audio)
    se.install_decoder(audio)   # once only
    wav = write_wav(tmp_path / "a.wav", np.zeros(4410), np.zeros(4410))
    assert audio._decode(wav, 48000, 2).shape == (4800, 2) and calls == []
    assert audio._src_channels(wav) == 2
    monkeypatch.setattr(se.shutil, "which", lambda name: None)
    with pytest.raises(AudioError, match="without ffmpeg: WAV, AIFF, FLAC, OGG and MP3 need none"):
        audio._decode(str(tmp_path / "a.m4a"), 48000, 2)
    assert audio.probe(wav)["channels"] == 2 and audio.probe(wav)["has_video"] is False
    monkeypatch.setattr(se.shutil, "which", lambda name: f"C:/ffmpeg/{name}.exe")
    assert audio._decode(str(tmp_path / "a.m4a"), 48000, 2) == "ffmpeg" and calls == [str(tmp_path / "a.m4a")]
    assert audio.probe(wav) == {"via": "ffprobe"}


@needs_audio
def test_a_song_with_timecode_on_one_channel_is_heard_from_its_music_side(tmp_path, monkeypatch):
    import numpy as np
    import soundfile as sf
    monkeypatch.setattr(se, "HOME", tmp_path / "home")
    song = write_wav(tmp_path / "tc song.wav", np.full(1000, 0.5), np.full(1000, -0.25))
    assert se.music_side(song, None) == song
    right = se.music_side(song, "right")
    x, rate = sf.read(right, dtype="float32", always_2d=True)
    assert rate == 44100 and x.shape == (1000, 1) and x[0, 0] == pytest.approx(-0.25)
    stamp = Path(right).stat().st_mtime_ns
    assert se.music_side(song, "right") == right and Path(right).stat().st_mtime_ns == stamp   # written once
    assert sf.read(se.music_side(song, "left"), dtype="float32")[0][0] == pytest.approx(0.5)
