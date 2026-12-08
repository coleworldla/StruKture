"""scripts/backup_fake.py: the wire against fixed vectors, a reference of the native BACKUP rules, the golden session.

The pure functions of the fake are the second implementation of BACKUP protocol 1 (cpp/juce_app/src/backup/BackupWire.cpp
and BackupLiveness.cpp are the first): the vectors here are the ones tests/test_backup_wire.cpp checks, the tables the
ones tests/test_backup_liveness.cpp runs, and scripts/tests/backup_session.jsonl - which test_backup_peer plays against a
real MAIN - is recomputed byte for byte. Two fakes then pair over loopback, take over from each other and hand over.

    python -B -m pytest scripts/tests/test_backup_fake.py      (or python -B -m unittest; standard library only)
"""
from __future__ import annotations

import io
import json
import socket
import subprocess
import sys
import time
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
SCRIPTS = HERE.parent
sys.path.insert(0, str(SCRIPTS))

import backup_fake as fake  # noqa: E402

FAKE = SCRIPTS / "backup_fake.py"
GOLDEN = HERE / "backup_session.jsonl"
TOKEN = "TEST-2345-6789-ABCD-EFGH"
NORM = fake.normalize_token(TOKEN)
CID, SID, NONCE, CN, SESSION = "5f2c9a0e7d1b3c46", "a01b2c3d4e5f6071", "9f1c2a7e5b3d4c60", "0a1b2c3d4e5f6071", "1a2b3c4d"
L = fake.LIMITS


class Wire(unittest.TestCase):
    """the vectors of tests/test_backup_wire.cpp"""

    def test_token_id_is_its_own_domain(self):
        self.assertEqual(fake.token_id(NORM), "109fa534")
        self.assertEqual(fake.hmac_hex(NORM, "strukture-bridge-1|id")[:8], "260fd394")   # the UNREAL BRIDGE's id differs
        self.assertTrue(fake.is_token(NORM))
        self.assertEqual(fake.normalize_token("test 2345_6789-abcd-efgh"), NORM)
        self.assertEqual(fake.normalize_token("O0IL1"), "00111")

    def test_proofs_and_session_key(self):
        self.assertEqual(fake.client_proof(NORM, CID, SID, NONCE, CN), "c08828f3705045634a3e421850500a6cd7024aba8af785ff2e81f78c45121d04")
        self.assertEqual(fake.server_proof(NORM, SID, CID, CN, NONCE), "e77d46cac94e728f390f9206403d43d34d6fd91fd890a0da0dcc37e335df137c")
        self.assertEqual(fake.session_key(NORM, SESSION, CN, NONCE), "8b4dd7c116032806afefd7ce6d20474548172f6ceafc55c6015bfab21c73bb01")

    def test_mac_tail(self):
        key = fake.session_key(NORM, SESSION, CN, NONCE)
        text = '{"t":"role","e":7,"r":"live","cause":"boot","sid":"1a2b3c4d","s":1}'
        sealed = fake.seal(key, "tcp", text)
        self.assertTrue(sealed.endswith(',"m":"c6958d7bbfe0289d"}'))
        self.assertEqual(json.loads(sealed)["m"], "c6958d7bbfe0289d")
        self.assertEqual(fake.open_sealed(key, "tcp", sealed), text)
        self.assertIsNone(fake.open_sealed(key, "udp", sealed))                        # the channel is in the MAC
        self.assertIsNone(fake.open_sealed(key, "tcp", sealed.replace('"e":7', '"e":8')))
        self.assertIsNone(fake.open_sealed(key, "tcp", sealed.replace('"s":1', '"s":2')))
        self.assertIsNone(fake.open_sealed(key, "tcp", text))                          # no tail
        udp = fake.seal(key, "udp", '{"t":"hb","sid":"1a2b3c4d","s":5}')
        self.assertEqual(udp[-18:-2], "8fe3a54ade09d417")

    def test_replay_window(self):
        w = fake.ReplayWindow(128)
        self.assertEqual([w.accept(s) for s in (10, 11, 11, 9, 9)], ["fresh", "fresh", "replay", "fresh", "replay"])
        self.assertEqual(w.accept(200), "fresh")
        self.assertEqual(w.accept(200 - 127), "fresh")
        self.assertEqual(w.accept(200 - 128), "old")
        self.assertEqual(w.accept(11), "old")

    def test_versions(self):
        a = {"proto": 1, "ver": "0.43.0", "build": "160", **fake.PAGE_VERSIONS}
        self.assertEqual(fake.compare_versions(a, dict(a)), ("same", ""))
        self.assertEqual(fake.compare_versions(a, {**a, "build": "159"}), ("warn", "build"))
        self.assertEqual(fake.compare_versions(a, {**a, "ver": "0.43.1"}), ("warn", "ver"))
        for k, v in (("sch", 10), ("anv", 2), ("ev", "strukture.eval.4"), ("lf", "strukture.lanes.2"), ("proto", 2)):
            self.assertEqual(fake.compare_versions(a, {**a, k: v}), ("refused", k))
        self.assertEqual(fake.compare_versions(a, {**a, "sch": None})[0], "unknown")

    def test_cut_utf8(self):
        text = "aé—\U0001f3b5" * 3000
        parts = fake.cut_utf8(text, 1000)
        self.assertEqual("".join(parts), text)
        self.assertTrue(all(len(p.encode("utf-8")) <= 1000 for p in parts))


class Rules(unittest.TestCase):
    """the tables of tests/test_backup_liveness.cpp, run against the fake's reference"""

    def watch(self, now, mem=None, **kw):
        base = {"last_live_at": 0.0, "session_at": -100.0, "armed_at": -100.0, "hb": {"rx": 0.0, "show": "show-1", "playing": True, "sn": 1}}
        base.update(kw)
        return fake.step_watch(now, {} if mem is None else mem, **base)

    def test_table(self):
        for t, w in ((0.249, "ok"), (0.251, "late"), (0.999, "late"), (1.001, "quiet"), (2.999, "quiet"), (3.000, "due")):
            self.assertEqual(self.watch(t)[0], w, t)
        self.assertEqual(self.watch(3.5, last_tcp_at=2.0)[0], "quiet")               # a TCP line keeps it from due
        self.assertEqual(self.watch(3.0, armed=False)[0], "unarmed")
        self.assertEqual(self.watch(3.0, stall_floor=2.5)[0], "late")                 # a self-stall restarts the clock
        self.assertEqual(self.watch(3.5, veto="main-heard")[0], "vetoed")
        self.assertEqual(self.watch(7.9, last_live_at=-10, hb={"rx": -10.0, "show": "s"}, session_at=0.0)[0], "quiet")   # start grace
        mem = {}
        self.assertTrue(self.watch(3.0, mem)[3])
        self.assertTrue(self.watch(3.1, mem, hb={"rx": 3.09, "show": "s", "playing": True})[3])   # the latch

    def fresh(self, now, age, bz="", bzs=0, playing=True, sn=1, show="show-1"):
        return {"now": now, "last_live_at": now - 0.01, "hb": {"rx": now - 0.01, "age": age, "bz": bz, "bzs": bzs, "playing": playing, "sn": sn, "show": show}}

    def run_fresh(self, mem, **kw):
        a = self.fresh(**kw)
        return fake.step_watch(a.pop("now"), mem, session_at=-100.0, armed_at=-100.0, **a)

    def test_page_stall_busy_and_stopped(self):
        self.assertEqual(self.run_fresh({}, now=20.0, age=2989)[0], "quiet")
        w = self.run_fresh({}, now=20.0, age=2990)
        self.assertEqual((w[0], w[1]), ("due", "page"))
        self.assertFalse(self.run_fresh({}, now=20.0, age=5000, bz="load")[3])
        self.assertFalse(self.run_fresh({}, now=20.0, age=3000, bz="load", bzs=6980)[3])
        self.assertTrue(self.run_fresh({}, now=20.0, age=3000, bz="load", bzs=6990)[3])
        self.assertFalse(self.run_fresh({}, now=20.0, age=60000, playing=False)[3])
        self.assertTrue(self.run_fresh({}, now=20.0, age=3000, sn=1)[3])

    def test_show_lost_and_link(self):
        mem = {}
        self.run_fresh(mem, now=10.0, age=20)
        self.run_fresh(mem, now=10.05, age=20, playing=False, show="")
        self.assertEqual(self.run_fresh(mem, now=13.05, age=20, playing=False, show="")[:2], ("due", "showLost"))
        mem = {}
        self.run_fresh(mem, now=10.0, age=20, sn=1)
        self.run_fresh(mem, now=10.1, age=20, sn=0)
        self.assertFalse(self.run_fresh(mem, now=13.0, age=20, sn=0)[3])
        self.assertEqual(self.run_fresh(mem, now=13.1, age=20, sn=0)[:2], ("due", "link"))
        mem = {}
        self.run_fresh(mem, now=10.0, age=20, sn=None)
        self.assertFalse(self.run_fresh(mem, now=20.0, age=20, sn=None)[3])

    def test_vetoes(self):
        peer = ["192.168.1.20"]
        path = [("192.168.1.21", "Ethernet 2")]
        up = [("192.168.1.21", "Ethernet 2")]
        v = lambda heard, **kw: fake.witness_veto(100.0, 97.0, heard, peer, path_adapters=kw.pop("path", path), adapters_up=kw.pop("up", up), **kw)
        self.assertEqual(v([]), "")
        self.assertEqual(v([("djlink", "192.168.1.20", 98.5)]), "main-heard")
        self.assertEqual(v([("djlink", "192.168.1.20", 97.5)]), "")
        self.assertEqual(v([], peer_unknown_session_at=99.0), "main-heard")
        self.assertEqual(v([("djlink", "192.168.1.30", 90.0)]), "deaf")
        self.assertEqual(v([("djlink", "192.168.1.30", 99.0)]), "")
        self.assertEqual(v([("osc", "192.168.1.20", 90.0)]), "")                        # X17: the MAIN's own address never counts
        self.assertEqual(v([("djlink-strukture", "192.168.1.31", 90.0)]), "")           # [29] nor a StruKture's own keep-alive
        self.assertEqual(v([("djlink-strukture", "192.168.1.20", 99.0)]), "main-heard")
        self.assertEqual(v([], up=[]), "adapter-down")
        self.assertEqual(v([], category_now={"192.168.1.21": "public"}, category_at_arm={"192.168.1.21": "private"}), "public")
        self.assertEqual(v([], category_now={"192.168.1.21": "public"}, category_at_arm={"192.168.1.21": "public"}), "")

    def test_boot_rows_and_epochs(self):
        db = fake.decide_boot
        self.assertEqual(db(self_des="MAIN", heard_live=True, heard_live_epoch=9, epoch=7), (True, "standby", 9))
        self.assertEqual(db(self_des="MAIN", heard_beacon_live=True, epoch=7), (True, "standby", 7))
        self.assertEqual(db(self_des="MAIN", heard_other=True, epoch=7), (True, "live", 9))
        self.assertEqual(db(self_des="BACKUP", heard_other=True, epoch=7), (True, "standby", 7))
        self.assertEqual(db(self_des="BACKUP", window_over=True), (True, "standby", 0))
        self.assertEqual(db(self_des="MAIN")[0], False)
        self.assertEqual(db(self_des="MAIN", window_over=True), (True, "live", 1))
        self.assertEqual(db(self_des="MAIN", window_over=True, last_exit="clean", last_role="live", epoch=7), (True, "live", 7))
        self.assertEqual(db(self_des="MAIN", window_over=True, last_exit="clean", last_role="standby", epoch=7)[1], "ambiguous")
        self.assertEqual(db(self_des="MAIN", window_over=True, last_exit="clean", last_role="live", bye_armed=True, epoch=7)[1], "ambiguous")
        self.assertEqual(db(self_des="MAIN", window_over=True, last_exit="unclean-live", peer_armed=True, epoch=7)[1], "ambiguous")
        self.assertEqual(db(self_des="MAIN", window_over=True, last_exit="unclean-live", epoch=7)[1], "live")
        self.assertEqual(db(self_des="MAIN", window_over=True, last_exit="unclean-live", epoch=8)[1], "ambiguous")
        # [N-B] a MAIN that ran the show in a term the BACKUP held (switched on at it) starts LIVE alone at it; [R3-N5] its
        # liveEpoch says so, BACKUP off (last_role off) too - last_role live alone does not
        self.assertEqual(db(self_des="MAIN", window_over=True, last_exit="clean", last_role="live", live_in_term=True, epoch=8), (True, "live", 8))
        self.assertEqual(db(self_des="MAIN", window_over=True, last_exit="clean", last_role="off", live_in_term=True, epoch=8), (True, "live", 8))
        self.assertEqual(db(self_des="MAIN", window_over=True, last_exit="clean", last_role="live", epoch=8)[1], "ambiguous")
        self.assertEqual(db(self_des="MAIN", window_over=True, last_exit="unclean", last_role="ambiguous", epoch=8)[1], "ambiguous")
        # [N-C] a Public path adapter alone holds nothing; with the BACKUP maybe LIVE it is AMBIGUOUS as without it
        self.assertEqual(db(self_des="MAIN", window_over=True, public=True, epoch=7), (True, "live", 7))
        self.assertEqual(db(self_des="MAIN", window_over=True, public=True, epoch=8)[1], "ambiguous")
        self.assertEqual(db(self_des="MAIN", window_over=True, public=True, last_exit="clean", last_role="standby", epoch=7)[1], "ambiguous")
        self.assertEqual((fake.next_epoch(7, "BACKUP"), fake.next_epoch(7, "MAIN"), fake.next_epoch(0, "MAIN")), (8, 9, 3))
        self.assertGreater(fake.next_epoch(5, "MAIN"), fake.next_epoch(5, "BACKUP"))     # TAKE OVER + RECLAIM: the MAIN wins

    def test_arming_and_fallback(self):
        a = fake.ArmClock()
        armed_at = []
        t = 0.0
        while t < 9.0:
            a.step(True, t)
            t += 0.1
        self.assertFalse(a.armed)
        a.step(False, 9.0)
        t = 9.1
        while t < 25.0:
            if a.step(True, t):
                armed_at.append(t)
            t += 0.1
        self.assertEqual(len(armed_at), 1)
        self.assertAlmostEqual(armed_at[0], 19.1, delta=0.051)
        self.assertFalse(fake.handover_fallback_due(10.0, 12.99, False))
        self.assertTrue(fake.handover_fallback_due(10.0, 13.0, False))
        self.assertFalse(fake.handover_fallback_due(10.0, 20.0, True))


class Golden(unittest.TestCase):
    """scripts/tests/backup_session.jsonl: every value recomputed with the fake's functions"""

    def test_replay(self):
        rows = [json.loads(line) for line in GOLDEN.read_text(encoding="utf-8").splitlines() if line.strip()]
        head = rows[0]
        norm = fake.normalize_token(head["token"])
        self.assertEqual(head["tokenId"], fake.token_id(norm))
        self.assertEqual(head["proof"], fake.client_proof(norm, head["clientPeer"], head["serverPeer"], head["nonce"], head["clientNonce"]))
        self.assertEqual(head["serverProof"], fake.server_proof(norm, head["serverPeer"], head["clientPeer"], head["clientNonce"], head["nonce"]))
        key = fake.session_key(norm, head["session"], head["clientNonce"], head["nonce"])
        self.assertEqual(head["sessionKey"], key)
        macd = 0
        seq = {"c2s": 0, "s2c": 0}
        for row in rows[1:]:
            if row["channel"] == "hello":
                hello = json.loads(row["text"])
                self.assertEqual((hello["tok"], hello["peer"], hello["cn"], hello["des"]), (head["tokenId"], head["clientPeer"], head["clientNonce"], "BACKUP"))
            if row["channel"] == "proof":
                self.assertEqual(json.loads(row["text"])["p"], head["proof"])
            if row["channel"] == "welcome":
                self.assertEqual(row["expect"]["sp"], head["serverProof"])
            if row["channel"] in ("tcp-mac", "udp"):
                body = fake.open_sealed(key, "udp" if row["channel"] == "udp" else "tcp", row["text"])
                self.assertIsNotNone(body, row)
                msg = json.loads(body)
                self.assertEqual(msg["sid"], head["session"])
                if row["channel"] == "tcp-mac":
                    seq[row["dir"]] += 1
                    self.assertEqual(msg["s"], seq[row["dir"]])           # TCP: strictly +1 a direction
                self.assertNotIn(TOKEN, row["text"])
                macd += 1
        self.assertGreaterEqual(macd, 7)


class Paths(unittest.TestCase):
    """--paths: each copy of a datagram is a datagram of its own, as the native peer sends them (BackupPeer.cpp)"""

    def test_each_path_has_its_own_sequence_and_address(self):
        args = fake.parse_args(["--as", "main", "--token", TOKEN, "--listen", "127.0.0.1:0", "--udp-port", "0",
                                "--peer", "127.0.0.1:47950/47959", "--paths", "127.0.0.1,127.0.0.2"])
        peer = fake.Peer(args, io.StringIO())
        sent = []

        class Capture:
            def __init__(self, real):
                self.real = real

            def sendto(self, data, addr):
                sent.append((data.decode("utf-8"), addr[0]))

            def getsockname(self):
                return self.real.getsockname()

        try:
            peer.key, peer.session = fake.session_key(NORM, SESSION, CN, NONCE), SESSION
            peer.udp = Capture(peer.udp)
            peer.heartbeat()
            self.assertEqual(len(sent), 2)
            bodies = [(json.loads(fake.open_sealed(peer.key, "udp", text)), to) for text, to in sent]
            self.assertEqual(len({b["s"] for b, _ in bodies}), 2)                      # a replay on the receiver otherwise
            self.assertEqual([b["pa"] for b, _ in bodies], [to for _, to in bodies])    # pa: where this copy went
            self.assertEqual(sorted(to for _, to in bodies), ["127.0.0.1", "127.0.0.2"])
        finally:
            peer.udp.real.close()
            if peer.listener is not None:
                peer.listener.close()


class SwitchedOn(unittest.TestCase):
    """[N-A] a computer switched on LIVE mid-show (`so`) claims no term: a LIVE fake is never fenced by its epoch"""

    def test_a_switch_on_fences_nothing(self):
        args = fake.parse_args(["--as", "main", "--token", TOKEN, "--listen", "127.0.0.1:0", "--udp-port", "0", "--epoch", "3"])
        peer = fake.Peer(args, io.StringIO())
        try:
            peer.role = "live"
            peer.on_role_word(8, "live", "hb", True)               # the BACKUP switched on LIVE at its stored 8
            self.assertEqual((peer.role, peer.known), ("live", 8))
            peer.on_role_word(10, "live", "hb")                     # a takeover's newer term fences as ever
            self.assertEqual(peer.role, "standby")
        finally:
            peer.udp.close()
            if peer.listener is not None:
                peer.listener.close()


def free_port(kind=socket.SOCK_STREAM) -> int:
    s = socket.socket(socket.AF_INET, kind)
    s.bind(("127.0.0.1", 0))
    port = s.getsockname()[1]
    s.close()
    return port


def summary_of(out: str) -> dict:
    for line in reversed(out.splitlines()):
        try:
            obj = json.loads(line)
        except ValueError:
            continue
        if obj.get("event") == "summary":
            return obj
    return {}


class TwoFakes(unittest.TestCase):
    """two fakes over loopback, offline: pairing, MAC'd heartbeats, a takeover on quiet, a hand-over"""

    def start(self, *args):
        return subprocess.Popen([sys.executable, "-B", str(FAKE), "--token", TOKEN, "--json", *args],
                                stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)

    def test_takeover_and_handover(self):
        tcp, udp_main, udp_backup = free_port(), free_port(socket.SOCK_DGRAM), free_port(socket.SOCK_DGRAM)
        main = self.start("--as", "main", "--listen", "127.0.0.1:%d" % tcp, "--udp-port", str(udp_main), "--play", "song_a:10",
                          "--show", "show-1", "--die-after", "4")
        time.sleep(0.3)
        backup = self.start("--as", "backup", "--peer", "127.0.0.1:%d/%d" % (tcp, udp_main), "--udp-port", str(udp_backup),
                            "--show", "show-1", "--takeover", "--seconds", "9")
        out_main, _ = main.communicate(timeout=30)
        out_backup, _ = backup.communicate(timeout=30)
        sm, sb = summary_of(out_main), summary_of(out_backup)
        self.assertTrue(sb.get("paired"), out_backup)
        self.assertEqual(sm.get("role"), "live", out_main)
        self.assertEqual(sb.get("takeovers"), 1, out_backup)
        self.assertEqual(sb.get("epoch"), fake.next_epoch(3, "BACKUP"), out_backup)       # the MAIN held 3; the takeover 4
        self.assertIn("standby", sb.get("roles", []))

        # a hand-over: the BACKUP asks at 2 s, the MAIN acks, they change places at the agreed instant
        tcp, udp_main, udp_backup = free_port(), free_port(socket.SOCK_DGRAM), free_port(socket.SOCK_DGRAM)
        main = self.start("--as", "main", "--listen", "127.0.0.1:%d" % tcp, "--udp-port", str(udp_main), "--play", "song_a:10",
                          "--show", "show-1", "--seconds", "6")
        time.sleep(0.3)
        backup = self.start("--as", "backup", "--peer", "127.0.0.1:%d/%d" % (tcp, udp_main), "--udp-port", str(udp_backup),
                            "--show", "show-1", "--take-over-at", "2", "--seconds", "5", "--check")
        out_backup, _ = backup.communicate(timeout=30)
        out_main, _ = main.communicate(timeout=30)
        sm, sb = summary_of(out_main), summary_of(out_backup)
        self.assertEqual(backup.returncode, 0, out_backup)
        self.assertEqual(sb.get("handover"), "done", out_backup)
        self.assertIn("standby", sm.get("roles", []), out_main)
        self.assertEqual(sb.get("epochs", [])[-1], fake.next_epoch(3, "BACKUP"), out_backup)


if __name__ == "__main__":
    unittest.main()
