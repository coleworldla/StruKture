# SPDX-License-Identifier: MIT
"""StruKture Link's rules, without Blender: python -m pytest blender/tests"""
import importlib.util
import math
import random
import sys
import time
from pathlib import Path

import pytest

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent.parent
sys.path[:0] = [str(HERE.parent / "strukture_link"), str(HERE)]
import core                                                                       # noqa: E402
import fake_strukture as fs                                                       # noqa: E402
import link as link_module                                                        # noqa: E402


def wait(pred, seconds=4.0):
    end = time.perf_counter() + seconds
    while time.perf_counter() < end and not pred():
        time.sleep(0.01)
    return bool(pred())


# ---------------------------------------------------------------------------------------------- StruKture's own answers
def test_the_evaluator_agrees_with_strukture_everywhere():
    spec = importlib.util.spec_from_file_location("unreal_bridge_fake", ROOT / "scripts" / "unreal_bridge_fake.py")
    ref = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = ref
    spec.loader.exec_module(ref)
    for name in ("bend_tau", "ease_slopes", "segment_kind", "segment_value", "sample_keys_scan", "sample_keys_sorted", "beat_at", "mood_key_of", "apply_moods", "track_value_at"):
        assert getattr(core, name) is not getattr(ref, name)
        setattr(ref, name, getattr(core, name))
    said = []

    class Out:
        def say(self, kind, text, **kw):
            said.append(text)
    assert ref.run_conformance(ROOT / "scripts" / "notch" / "eval3_conformance.json", Out()) == 0, said


def test_the_mode_grammar_is_the_same_text_as_the_other_copies():
    def block(p):
        text = p.read_text(encoding="utf-8")
        return text[text.index("mode grammar (begin)"):text.index("mode grammar (end)")]
    assert block(HERE.parent / "strukture_link" / "core.py") == block(ROOT / "scripts" / "unreal_bridge_fake.py")


def test_the_token_and_the_challenge():
    t = core.normalize_token("test 2345_6789-abcd-efgh")
    assert core.is_token(t) and core.token_id(t) == "260fd394"
    assert core.normalize_token("oil") == "011"
    assert not core.is_token(core.normalize_token("TEST-2345"))


# ---------------------------------------------------------------------------------------------- lanes as Bezier keys
def bezier(keys, f):
    """What Blender shows at a frame: the cubic between two keys, found at that frame."""
    if f <= keys[0][0]:
        return keys[0][1]
    for a, b in zip(keys, keys[1:]):
        if a[0] <= f < b[0]:
            if a[2] == "CONSTANT":
                return a[1]
            u = (f - a[0]) / (b[0] - a[0])
            if a[2] == "LINEAR":
                return a[1] + (b[1] - a[1]) * u
            # the handles sit at the thirds, so the curve's parameter is the share of the way
            assert a[4][0] == pytest.approx(a[0] + (b[0] - a[0]) / 3) and b[3][0] == pytest.approx(b[0] - (b[0] - a[0]) / 3)
            w = 1 - u
            return w ** 3 * a[1] + 3 * w * w * u * a[4][1] + 3 * w * u * u * b[3][1] + u ** 3 * b[1]
    return keys[-1][1]


MODES = [None, "smooth", "linear", "stepped", "easein", "easeout", "bend:0.7", "bend:-0.35", "ease:1.5,0.4", "ease:-2,3", "nonsense"]
TEMPO = [{"start": 0.0, "bpm": 120.0}, {"start": 3.3, "bpm": 87.5}, {"start": 7.1, "bpm": 174.0}]


@pytest.mark.parametrize("tempo", [None, TEMPO])
@pytest.mark.parametrize("smooth", [True, False])
def test_the_keys_play_exactly_what_the_lane_plays(tempo, smooth):
    rnd = random.Random(7)
    for _ in range(60):
        beat, keys = 0.0, []
        for _ in range(rnd.randint(1, 9)):
            keys.append([beat, rnd.random()] + ([m] if (m := rnd.choice(MODES)) else []))
            beat += rnd.choice([0.25, 1, 2.75, 6])
        out = core.bezier_keys(keys, smooth, 0.5, tempo, 29.97, 1, -40.0, 300.0)
        assert all(b[0] > a[0] for a, b in zip(out, out[1:]))
        for i in range(0, 400):
            f = 1 + i * 0.77
            want = -40 + 340 * core.sample_keys_scan(keys, core.beat_at((f - 1) / 29.97, 0.5, tempo), smooth)
            assert bezier(out, f) == pytest.approx(want, abs=1e-6), (keys, f)


def test_a_fade_is_two_keys_and_a_tempo_change_cuts_it():
    keys = [[0, 0.0, "smooth"], [8, 1.0]]
    assert len(core.bezier_keys(keys, True, 0.5, None, 30, 1, 0, 1)) == 2
    assert len(core.bezier_keys(keys, True, 0.5, [{"start": 0.0, "bpm": 120}, {"start": 1.0, "bpm": 60}], 30, 1, 0, 1)) == 3


def test_a_jump_is_two_keys_side_by_side():
    out = core.bezier_keys([[0, 0.2, "smooth"], [4, 0.2, "smooth"], [4, 0.9, "smooth"], [8, 0.9]], True, 0.5, None, 30, 1, 0, 1)
    assert [k[2] for k in out] == ["BEZIER", "CONSTANT", "BEZIER", "LINEAR"]
    assert 0.01 < out[2][0] - out[1][0] < 0.03 and out[1][1] == 0.2 and out[2][1] == 0.9


def test_a_jump_late_in_the_timeline_stays_two_keys_for_blender():
    import struct
    out = core.bezier_keys([[0, 0.0, "linear"], [4, 0.0, "linear"], [4, 1.0]], True, 0.5, None, 30, 900000, 0, 1)
    as_float = [struct.unpack("f", struct.pack("f", k[0]))[0] for k in out]
    assert as_float[0] < as_float[1] < as_float[2]


def test_a_switch_keys_only_where_it_changes():
    keys = core.step_keys([False, False, True, True, False], 10)
    assert [(k[0], k[1], k[2]) for k in keys] == [(10, 0, "CONSTANT"), (12, 1, "CONSTANT"), (14, 0, "CONSTANT")]


# ---------------------------------------------------------------------------------------------- names, the playhead
def test_a_lane_name_reads_back():
    name = core.lane_name("Key Light", None, "Power", 0, 1000)
    assert name == "Key Light \u203a Power [0..1000]" and core.parse_lane_name(name) == ("Key Light", None, "Power", (0.0, 1000.0))
    odd = core.lane_name("a/b > c", "x::y", "In [1]", -0.5, 1e-5)
    said = core.parse_lane_name(odd)
    assert said[0] == "a b c" and said[1] == "x y" and said[2] == "In 1" and said[3] == (-0.5, 1e-5)
    assert core.base_name(name) == "Key Light \u203a Power"
    assert [core.number(x) for x in (0, -0.0, 0.1, 1 / 3, 1234567, 1e-5)] == ["0", "0", "0.1", "0.333333", "1234570", "0.00001"]


def test_the_playhead():
    tr = {"positionSec": 7.0, "monoSec": 100.0, "playing": True, "rate": 1.0, "loop": {"a": 4.0, "b": 8.0}, "durationSec": 20.0}
    assert core.position_at(tr, 100.5) == 7.5 and core.position_at(tr, 102.0) == 5.0
    assert core.position_at(tr, 99.0) == 7.0                        # not heard yet
    assert core.position_at(dict(tr, loop=None), 200.0) == 20.0
    assert core.position_at(dict(tr, playing=False), 200.0) == 7.0


def test_a_jump_between_two_whole_frames_shows_its_new_value_on_the_second():
    for first in (1, 108000, 216000):
        for at in (99.9999999, 100.0, 100.0000001, 100.01, 100.5, 100.97, 100.995):
            out = core.bezier_keys([[0, 0.0, "linear"], [at, 1.0, "linear"], [at, 0.0, "linear"], [200, 0.5]], True, 1.0, None, 1.0, first, 0, 1)
            old, new = out[1][0], out[2][0]
            assert len(out) == 4 and new - old > 0.0199 and not old < math.floor(old) + 1 < new, (first, at, old, new)
            assert old != math.floor(old), "a jump on a frame shows its new value there"


def test_a_timecode_is_the_frame_timecode_out_sends():
    assert [core.offset_frame(3600.0, *r) for r in ((30, 1, False), (25, 1, False), (30000, 1001, False), (30000, 1001, True), (24000, 1001, False))] == [108000, 90000, 108000, 107892, 86400]
    body = {"project": {"fpsRational": [30000, 1001], "df": False}, "song": {"tcOffsetSec": 3600.0}}
    assert (core.song_timecode(body, 0.0), core.song_timecode(body, 1.001)) == ("01:00:00:00", "01:00:01:00")


def test_a_lane_without_keys_plays_only_a_constant_of_its_parameter():
    body = {"song": {"beatDur": 0.5}}
    assert core.lane_value(fs.lane("a", "Wash", []), body, [], 1.0) is None
    assert core.lane_value(fs.lane("a", "Wash", [], constant=0.25), body, [], 1.0) == 0.25


def test_names_in_any_alphabet():
    assert core.norm("Key-Light 1") == core.norm("key light1") == "keylight1"
    assert core.norm("\u7bb1") != core.norm("\u5149") and core.norm("\u0420\u0430\u043c\u043f\u0430") != core.norm("\u0421\u0432\u0435\u0442")
    assert core.link_name("Pan + [0..1]") != core.link_name("Pan -") and core.link_name("cube > Location  Z [0..3]") == core.link_name("Cube \u203a Location Z")
    assert core.lane_key("song_a", "kt1") != core.lane_key("song_b", "kt1")


def test_the_timecode():
    assert core.timecode(3723.5, 30) == "01:02:03:15"
    assert core.timecode(60 * 1001 / 1000, 30000 / 1001, True) == "00:01:00;02"
    assert core.timecode(600 * 1.0, 30000 / 1001, True) == "00:10:00;00"
    assert core.timecode(1.0, 24) == "00:00:01:00"
    body = {"project": {"fps": "30", "fpsRational": [30, 1], "df": False}, "song": {"tcOffsetSec": 68400}}      # as StruKture sends it
    assert core.song_timecode(body, 2.5) == "19:00:02:15"
    assert core.song_timecode({"project": {"fps": "29.97", "fpsRational": [30000, 1001], "df": True}, "song": {}}, 600.0) == "00:10:00;00"
    assert core.song_timecode({}, 1.0) == "00:00:01:00"


def test_a_long_name_keeps_both_ends():
    assert core.shortened("Strobe", 14) == "Strobe"
    assert core.shortened("Cube \u203a Location Z", 16) == "C\u2026e \u203a Location Z"
    assert core.shortened("Cube \u203a Rotation Z", 16) == "C\u2026e \u203a Rotation Z"
    assert core.shortened("Spot.001 \u203a Power", 14) == "Sp\u2026001 \u203a Power"
    assert core.shortened("Fog \u203a Principled BSDF \u203a Transmission Weight", 14) == "Fog \u203a\u2026Weight"


# ---------------------------------------------------------------------------------------------- the connection
@pytest.fixture
def host():
    s = fs.FakeStruKture()
    s.set_lanes([fs.lane("kt1", "Cube \u203a Location Z [0..300]", [[0, 0.2, "smooth"], [4, 0.8]])], "k1")
    yield s
    s.close()


@pytest.fixture
def plugin():
    k = link_module.Link({"engine": "5.2.1"}, files=[])
    yield k
    k.stop()


def test_it_connects_follows_and_comes_back(host, plugin):
    plugin.configure(True, "TEST-2345-6789-ABCD-EFGH", "127.0.0.1", host.port)
    plugin.start()
    assert wait(lambda: plugin.connected and plugin.in_step() and plugin.offset is not None)
    host.play(5.0, True)
    time.sleep(0.3)
    assert plugin.position() == pytest.approx(5.3, abs=0.06)
    host.drop()
    assert wait(lambda: not plugin.connected) and wait(lambda: plugin.connected and plugin.in_step(), 6)
    assert [m["said"] for k, m in iter(lambda: plugin.inbox.get_nowait() if not plugin.inbox.empty() else None, None) if k == "left"] == [False]
    host.drop(bye=True)
    assert wait(lambda: ("left", {"said": True}) in list(plugin.inbox.queue))


def test_a_wrong_token_is_tried_once(host, plugin):
    plugin.configure(True, "AAAA-BBBB-CCCC-DDDD-EEEE", "127.0.0.1", host.port)
    plugin.start()
    assert wait(lambda: plugin.state == "refused") and "token" in plugin.text
    time.sleep(2.5)
    assert sum(1 for e in plugin.events if "token" in e[2]) == 1
    plugin.configure(True, "TEST-2345-6789-ABCD-EFGH", "127.0.0.1", host.port)
    assert wait(lambda: plugin.connected)


def test_no_address_and_no_answer_ends_the_thread(host, plugin):
    """A typo in the address, a web server on that port, a wait no clock can count: the right address afterwards connects."""
    import socket
    import threading
    said = [b"HTTP/1.1 400 Bad Request\r\nServer: x\r\n\r\n", b'{"v":1,"type":"error","code":"auth-wait","fatal":true,"retryAfterSec":1e300}\n', b"x" * 3_000_000]
    server = socket.create_server(("127.0.0.1", 0))

    def answer():
        while True:
            try:
                sock, _ = server.accept()
            except OSError:
                return
            try:
                sock.recv(4096)
                sock.sendall(said[0])
            except OSError:
                pass
            sock.close()
    threading.Thread(target=answer, daemon=True).start()
    plugin.configure(True, "TEST-2345-6789-ABCD-EFGH", "192.168.1..20", 47980)
    plugin.start()
    assert wait(lambda: "does not answer" in plugin.text)
    for want in ("not StruKture", "refused", "never ends"):
        plugin.configure(True, "TEST-2345-6789-ABCD-EFGH", "127.0.0.1", server.getsockname()[1])
        assert wait(lambda: want in plugin.text or want == plugin.state, 6), plugin.text
        assert plugin.thread.is_alive()
        said.pop(0)
        plugin.configure(True, "TEST-2345-6789-ABCD-EFGH", "192.168.1..20", 47980)
        assert wait(lambda: "192.168.1..20" in plugin.text, 6)
        said or said.append(b"")
    server.close()
    plugin.configure(True, "TEST-2345-6789-ABCD-EFGH", "127.0.0.1", host.port)
    assert wait(lambda: plugin.connected, 6)


def test_a_network_refusal_is_tried_again_and_a_wrong_token_is_not():
    no = link_module.Link._refusal
    assert (no({"code": "auth"}).final, no({"code": "auth-network"}).final, no({"code": "version"}).final) == (True, False, False)
    assert no({"code": "auth-network"}).wait >= 10 and no({"code": "auth-wait", "retryAfterSec": 30}).wait == 30


def test_it_finds_the_strukture_on_this_computer_by_itself(host, tmp_path):
    f = tmp_path / "blender-bridge.json"
    k = link_module.Link({}, files=[f])
    k.configure(True)
    k.start()
    try:
        assert wait(lambda: k.state == "searching" and "waiting" in k.text)
        f.write_text('{"token":"TEST-2345-6789-ABCD-EFGH","running":true,"port":%d}' % host.port)
        assert wait(lambda: k.connected)
    finally:
        k.stop()


def test_it_finds_a_strukture_on_the_network_by_the_token_alone(host):
    import json
    import socket
    free = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    free.bind(("127.0.0.1", 0))
    port = free.getsockname()[1]
    free.close()
    k = link_module.Link({}, files=[], beacon_port=port, bind="127.0.0.1")
    k.configure(True, "TEST-2345-6789-ABCD-EFGH")
    k.start()
    out = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        def shout(**more):
            b = {"v": 1, "type": "beacon", "app": "StruKture", "bridge": "blender", "tokenId": "260fd394", "address": "127.0.0.1", "bridgePort": host.port, **more}
            out.sendto(json.dumps(b).encode(), ("127.0.0.1", port))
        for _ in range(5):                   # another StruKture's beacon, the UNREAL BRIDGE's, and noise are not it
            shout(tokenId="00000000")
            shout(bridge="unreal")
            out.sendto(b"\xff\x00[", ("127.0.0.1", port))
            time.sleep(0.05)
        assert not k.connected
        assert wait(lambda: shout() or time.sleep(0.05) or k.connected)
    finally:
        out.close()
        k.stop()


def test_the_audio_arrives_whole_or_not_at_all(host, plugin, tmp_path):
    host.audio = tmp_path / "Night Signal: mix?.wav" if sys.platform != "win32" else tmp_path / "Night Signal.wav"
    host.audio.write_bytes(bytes(range(256)) * 1200)
    plugin.configure(True, "TEST-2345-6789-ABCD-EFGH", "127.0.0.1", host.port)
    plugin.start()
    assert wait(lambda: plugin.connected)
    a = plugin.fetch_audio("song_a", tmp_path / "in")
    assert wait(lambda: a.state == "done") and a.path.read_bytes() == host.audio.read_bytes()
    host.audio = None
    b = plugin.fetch_audio("song_a", tmp_path / "in")
    assert wait(lambda: b.state == "failed") and b.error == "no file for this song"
    assert [p.name for p in (tmp_path / "in").iterdir()] == [a.path.name]
    c = plugin.fetch_audio("song_a", tmp_path / "in")                  # what names itself out of the folder is refused
    plugin._on_audio_begin({"id": c.request, "name": "x.wav", "ext": "wav", "size": 5, "sha256": "/../../e" + "0" * 56})
    assert c.state == "failed" and c.part is None and [p.name for p in tmp_path.iterdir() if p.suffix == ".part"] == []


def test_nothing_the_other_side_sends_ends_the_thread(host, plugin):
    plugin.configure(True, "TEST-2345-6789-ABCD-EFGH", "127.0.0.1", host.port)
    plugin.start()
    assert wait(lambda: plugin.connected)
    for m in ({"type": "lanesPart"}, {"type": "lanesEnd", "version": "x"}, {"type": "audioChunk", "id": 1}, {"type": "time"}, {"type": "transport"}, {"type": "transport", "seq": "9"},
              {"type": "moods"}, {"type": "error"}, {"type": "whatever"}, {}):
        host._send(m)
    host.play(1.0, True)
    time.sleep(0.2)
    host._send({"type": "transport", "seq": 1e8, "playing": True, "reason": "tick", "rate": 1.0})
    time.sleep(0.5)
    assert plugin.thread.is_alive() and plugin.connected
    assert any("made no sense" in e[2] for e in plugin.events)
