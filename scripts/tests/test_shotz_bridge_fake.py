"""scripts/shotz_bridge_fake.py [0.51.0]: the SHOTZ BRIDGE's pretend SHOTZ and pretend StruKture (docs/SHOTZ_BRIDGE_PROTOCOL.md
section 18). The HMAC vectors of section 5; the golden session replayed against the fake's --serve --golden (the do and
delivered lines skipped, as any client-side replayer does); --check's pass and fail cases (the delay and the clock
bounds); --pair, SHOTZ's one-computer selector, against two --serve processes: a hand-over is exactly one locate, a
crash none, two LIVE that claim one epoch none, a LIVE that claims no term never followed beside one that claims, two
`off` none.

    python -B -m unittest scripts/tests/test_shotz_bridge_fake.py      (pytest collects it too; standard library only)
"""
from __future__ import annotations

import hashlib
import hmac
import json
import re
import socket
import subprocess
import sys
import time
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
SCRIPTS = HERE.parent
sys.path.insert(0, str(SCRIPTS))
import shotz_bridge_fake as fake  # noqa: E402

FAKE = SCRIPTS / "shotz_bridge_fake.py"
GOLDEN = HERE / "shotz_bridge_session.jsonl"
TOKEN = "TEST-2345-6789-ABCD-EFGH"
NORM = fake.normalize_token(TOKEN)
NONCE = "9f1c2a7e5b3d4c60"
CNONCE = "0a1b2c3d4e5f6071"


def run_fake(*args, timeout=60):
    p = subprocess.run([sys.executable, "-B", str(FAKE), *args], capture_output=True, text=True, encoding="utf-8", timeout=timeout)
    return p.returncode, [json.loads(l) for l in p.stdout.splitlines() if l.startswith("{")], p.stdout + p.stderr


class Serve:
    """a --serve process: started, its port read from its first line, stopped with the test"""

    def __init__(self, *args):
        self.p = subprocess.Popen([sys.executable, "-B", str(FAKE), "--serve", "--port", "0", "--json", "--token", TOKEN, *args],
                                  stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, encoding="utf-8")
        first = json.loads(self.p.stdout.readline())
        assert first["event"] == "serve", first
        self.port = first["port"]

    def close(self):
        if self.p.poll() is None:
            self.p.terminate()
        try:
            self.p.wait(5)
        except subprocess.TimeoutExpired:
            self.p.kill()
        if self.p.stdout:
            self.p.stdout.close()


# ================================================================================================ the vectors (protocol 5)
class VectorTests(unittest.TestCase):
    def test_the_section_5_vectors(self):
        self.assertEqual(NORM, "TEST23456789ABCDEFGH")
        self.assertEqual(fake.token_id(NORM), "ac9544bf")
        self.assertEqual(fake.client_proof(NORM, "fake-test", NONCE, CNONCE), "4891667be4392b39239002d53a9c8af049ce297f25a8d10f1730251a5442e5c6")
        self.assertEqual(fake.server_proof(NORM, CNONCE, NONCE), "32f62db48c305fcfffc16ba09227959853e3b87faea8de85760a741642f0c021")
        self.assertEqual(fake.client_proof(NORM, "fake-test", CNONCE, NONCE), "062345939388d96bdb5443c57f2aef7814b6c0f0f787665f935afb22a737e8b9")
        self.assertEqual(fake.token_id(fake.normalize_token("7K3Q-9XWM-2PDA-H4TN-ZB8R")), "ea4e72e1")
        unreal = hmac.new(NORM.encode(), b"strukture-bridge-1|id", hashlib.sha256).hexdigest()[:8]
        self.assertEqual(unreal, "260fd394")
        self.assertNotEqual(unreal, fake.token_id(NORM))

    def test_the_numbers_are_fixed_notation(self):
        self.assertEqual(fake.fixed(91234.5678911, 6), "91234.567891")
        self.assertEqual(fake.fixed(1e-12, 9), "0.000000000")
        self.assertEqual(fake.fixed(float("nan"), 6), "0")
        self.assertEqual(fake.fixed(1.0, 9, True), "1")
        self.assertEqual(fake.fixed(-0.0, 6), "0.000000")


# ================================================================================================ the golden session
def matches(expected, actual, path="$"):
    """None when `actual` has every key of `expected`, equal (with the golden file's placeholders), else where it differs"""
    if isinstance(expected, str):
        ok = {"<any>": True, "<num>": isinstance(actual, (int, float)) and not isinstance(actual, bool),
              "<hex8>": isinstance(actual, str) and re.fullmatch(r"[0-9a-f]{8}", actual) is not None,
              "<hex16>": isinstance(actual, str) and re.fullmatch(r"[0-9a-f]{16}", actual) is not None,
              "<hex64>": isinstance(actual, str) and re.fullmatch(r"[0-9a-f]{64}", actual) is not None}.get(expected, actual == expected)
        return None if ok else "%s: %r is not %r" % (path, str(actual)[:80], expected[:80])
    if expected is None:
        return None if actual is None else "%s: not null" % path
    if isinstance(expected, bool):
        return None if actual is expected else "%s: %r is not %r" % (path, actual, expected)
    if isinstance(expected, (int, float)):
        return None if isinstance(actual, (int, float)) and abs(actual - expected) <= 1e-9 * max(1.0, abs(expected)) else "%s: %r != %r" % (path, actual, expected)
    if isinstance(expected, list):
        if not isinstance(actual, list) or len(actual) != len(expected):
            return "%s: array length" % path
        for i, (e, a) in enumerate(zip(expected, actual)):
            d = matches(e, a, "%s[%d]" % (path, i))
            if d:
                return d
        return None
    if isinstance(expected, dict):
        if not isinstance(actual, dict):
            return "%s: not an object" % path
        for k, e in expected.items():
            if k not in actual:
                return "%s.%s: missing" % (path, k)
            d = matches(e, actual[k], "%s.%s" % (path, k))
            if d:
                return d
    return None


def scenarios():
    out = []
    for line in GOLDEN.read_text(encoding="utf-8").splitlines():
        if not line.strip():
            continue
        v = json.loads(line)
        if "scenario" in v:
            out.append((v["scenario"], []))
        elif out:
            out[-1][1].append(v)
    return out


class Reader:
    def __init__(self, sock):
        self.sock, self.buf, self.closed = sock, b"", False
        sock.settimeout(5.0)

    def line(self):
        while b"\n" not in self.buf:
            try:
                chunk = self.sock.recv(65536)
            except socket.timeout:
                return None
            except OSError:                               # a reset is a close too
                chunk = b""
            if not chunk:
                self.closed = True
                return None
            self.buf += chunk
        line, self.buf = self.buf.split(b"\n", 1)
        return json.loads(line.decode("utf-8"))

    def eof(self):
        while not self.closed:
            if self.line() is None and not self.closed:
                return False
        return True


class GoldenTests(unittest.TestCase):
    NAMES = ["pair-and-follow", "wrong-token", "wrong-proof", "pause-play-seek", "loop-wrap", "song-switch", "song-not-loaded", "stale",
             "standby-mirror-and-release", "boot-held", "seed-after-role-change", "switch-on-live", "first-switch-on", "backup-off",
             "status-to-plugin", "not-feeder", "take-feed", "replace-inherits-feed", "reclaim", "over-cap", "stop", "closing"]

    def test_the_22_scenarios_of_section_18(self):
        self.assertEqual([n for n, _ in scenarios()], self.NAMES)

    def test_every_scenario_replays_against_the_fakes_serve_golden(self):
        for name, steps in scenarios():
            with self.subTest(scenario=name):
                self._replay(name, steps)

    def _replay(self, name, steps):
        srv = subprocess.Popen([sys.executable, "-B", str(FAKE), "--serve", "--golden", str(GOLDEN), "--scenario", name, "--port", "0", "--json"],
                               stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, encoding="utf-8")
        try:
            port = json.loads(srv.stdout.readline())["port"]
            socks = {}

            def client(n):
                if n not in socks:
                    s = socket.create_connection(("127.0.0.1", port), timeout=5)
                    socks[n] = (s, Reader(s))
                return socks[n]

            for i, step in enumerate(steps):
                if "do" in step or "delivered" in step:
                    continue                                      # a client-side replay skips them
                n = int(step.get("client", 1))
                s, r = client(n)
                where = "%s step %d" % (name, i + 1)
                if step.get("eof"):
                    self.assertTrue(r.eof(), where + ": the server closes")
                elif step["dir"] == "c2s":
                    s.sendall((json.dumps(step["msg"]) + "\n").encode("utf-8"))
                else:
                    got = r.line()
                    self.assertIsNotNone(got, where + ": s2c %s never came" % step["msg"].get("type"))
                    self.assertIsNone(matches(step["msg"], got), where)
            for s, _ in socks.values():
                s.close()
            self.assertEqual(srv.wait(15), 0)
        finally:
            if srv.poll() is None:
                srv.kill()
            srv.stdout.close()


# ================================================================================================ --check
class CheckTests(unittest.TestCase):
    def _check(self, *serve_args):
        srv = Serve("--script", "play@0.2", "--seconds", "8", *serve_args)
        try:
            return run_fake("--host", "127.0.0.1", "--port", str(srv.port), "--token", TOKEN, "--seconds", "4", "--feed", "--check", "--json")
        finally:
            srv.close()

    def test_passes_against_a_pretend_struKture_that_plays(self):
        code, lines, text = self._check()
        checks = {m["check"]: m["passed"] for m in lines if m["event"] == "check"}
        self.assertEqual(code, 0, text)
        self.assertGreaterEqual(len(checks), 10)
        self.assertNotIn(False, checks.values(), checks)
        self.assertTrue(checks["the playhead runs on as extrapolated"], text)

    def test_the_delay_bound_fails_a_congested_path(self):
        code, lines, text = self._check("--delay-ms", "200")
        failed = [m["check"] for m in lines if m["event"] == "check" and m["passed"] is False]
        self.assertEqual(code, 1, text)
        self.assertTrue(any(c.startswith("one-way delay") for c in failed), failed)

    def test_the_clock_bound_fails_slow_time_replies(self):
        code, lines, text = self._check("--slow-time-ms", "120")
        failed = [m["check"] for m in lines if m["event"] == "check" and m["passed"] is False]
        self.assertEqual(code, 1, text)
        self.assertIn("best round trip 50 ms or less", failed)

    def test_a_struKture_that_never_played_is_reported_not_failed(self):
        srv = Serve("--seconds", "6")
        try:
            code, lines, text = run_fake("--host", "127.0.0.1", "--port", str(srv.port), "--token", TOKEN, "--seconds", "3", "--check", "--json")
        finally:
            srv.close()
        checks = {m["check"]: m["passed"] for m in lines if m["event"] == "check"}
        self.assertEqual(code, 0, text)
        self.assertIsNone(checks["the playhead runs on as extrapolated"])

    def test_a_wrong_token_is_refused(self):
        srv = Serve("--seconds", "5")
        try:
            code, _, text = run_fake("--host", "127.0.0.1", "--port", str(srv.port), "--wrong-token", "--seconds", "2", "--json")
        finally:
            srv.close()
        self.assertEqual(code, 2, text)

    def test_no_struKture_cannot_connect(self):
        free = socket.socket()
        free.bind(("127.0.0.1", 0))
        port = free.getsockname()[1]
        free.close()
        code, _, _ = run_fake("--host", "127.0.0.1", "--port", str(port), "--token", TOKEN, "--seconds", "1")
        self.assertEqual(code, 3)


# ================================================================================================ --pair (protocol 14 rule 2)
class PairTests(unittest.TestCase):
    def _pair(self, a_args, b_args, seconds=7.0):
        a, b = Serve("--seconds", str(seconds + 3), *a_args), Serve("--seconds", str(seconds + 3), *b_args)
        try:
            code, lines, text = run_fake("--pair", "127.0.0.1:%d" % a.port, "127.0.0.1:%d" % b.port, "--token", TOKEN, "--seconds", str(seconds), "--json",
                                         timeout=seconds + 30)
        finally:
            a.close()
            b.close()
        self.assertEqual(code, 0, text)
        return lines, a.port, b.port, text

    def test_a_hand_over_is_exactly_one_locate_onto_the_backup_with_a_hold_between(self):
        t0 = time.time() + 1.5
        t = t0 + 3.0
        lines, _, b, text = self._pair(["--designation", "main", "--epoch", "7", "--play-at", str(t0), "--handover-at", str(t)],
                                       ["--designation", "backup", "--epoch", "7", "--play-at", str(t0), "--handover-at", str(t)])
        ev = [m for m in lines if m["event"] in ("follow", "locate", "hold")]
        locates = [m for m in ev if m["event"] == "locate"]
        self.assertEqual(len(locates), 1, text)
        self.assertEqual(locates[0]["onto"], "127.0.0.1:%d" % b, text)
        self.assertGreaterEqual(locates[0]["wall"], t + 0.020, text)
        self.assertEqual(locates[0]["epoch"], 8)
        kinds = [m["event"] for m in ev]
        self.assertEqual(kinds[kinds.index("locate") - 1], "hold", text)   # it holds between the two role lines
        self.assertEqual(kinds[0], "follow", text)

    def test_a_crash_of_the_live_computer_holds_and_makes_no_locate(self):
        crash = time.time() + 3.0
        lines, _, _, text = self._pair(["--designation", "main", "--epoch", "7", "--script", "play@0.2", "--crash-at", str(crash)],
                                       ["--designation", "backup", "--epoch", "7"], seconds=6.0)
        self.assertEqual([m for m in lines if m["event"] == "locate"], [], text)
        ev = [m["event"] for m in lines if m["event"] in ("follow", "hold")]
        self.assertEqual(ev[:2], ["follow", "hold"], text)

    def test_two_live_computers_that_claim_one_epoch_are_followed_by_none(self):
        lines, _, _, text = self._pair(["--designation", "main", "--epoch", "7"], ["--designation", "main", "--epoch", "7"], seconds=4.0)
        self.assertEqual([m for m in lines if m["event"] in ("follow", "locate")], [], text)

    def test_a_live_computer_that_claims_no_term_is_never_followed_beside_one_that_claims(self):
        lines, a, _, text = self._pair(["--designation", "main", "--epoch", "7"],
                                       ["--switch-on", "--designation", "main", "--epoch", "9", "--live-at", str(time.time() + 2.5)], seconds=6.0)
        followed = [m for m in lines if m["event"] in ("follow", "locate")]
        self.assertEqual([m["onto"] for m in followed], ["127.0.0.1:%d" % a], text)

    def test_two_computers_that_say_backup_is_off_are_followed_by_none(self):
        lines, _, _, text = self._pair([], [], seconds=4.0)
        self.assertEqual([m for m in lines if m["event"] in ("follow", "locate")], [], text)
        self.assertTrue(any("BACKUP is off" in m.get("why", "") for m in lines if m["event"] == "hold"), text)


if __name__ == "__main__":
    unittest.main()
