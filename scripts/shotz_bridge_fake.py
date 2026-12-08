#!/usr/bin/env python3
"""shotz_bridge_fake.py - a pretend SHOTZ for StruKture's SHOTZ BRIDGE (SHOTZ BRIDGE protocol 1, StruKture 0.51.0).

Run it on the SHOTZ computer before SHOTZ itself: it checks the network, the token and the protocol with no SHOTZ at all.
It pairs with the token's challenge (and checks StruKture's serverProof), syncs the clock, follows the playhead, sends a
heartbeat every second and, with --feed, SHOTZ-shaped status (program, camera levels and a cut every 2 s). StruKture
shows it as a TEST CLIENT: a real SHOTZ always takes the feed from it.

    python shotz_bridge_fake.py --seconds 20 --feed --check
    python shotz_bridge_fake.py --host 192.168.1.5 --port 47970 --seconds 10 --json
    python shotz_bridge_fake.py --wrong-token

The address: --host / --port, else this computer's shotz-bridge.json (StruKture writes it while its bridge runs), else
127.0.0.1:47970. The token: --token, else the STRUKTURE_SHOTZ_TOKEN environment variable, else this computer's
shotz-bridge.json, else it asks. It says where the token came from and its tokenId, never the token.

--check passes when: it paired and StruKture's serverProof is right; while this computer serves transport, 15 or more
lines a second, no gap over 250 ms and seq rising; 4 or more clock samples with a best round trip of 50 ms or less; the
playhead runs on as this fake extrapolates it (median 2 ms, worst 20 ms); the one-way delay of a line (median) is 20 ms or
less and lagMs + delay stays under 100 ms (the median of every 5 lines); every transport names role, epoch and claimsTerm,
and its song by id and sha256 (a null sha256 is reported, not failed); no transport arrives while the last role line said
mirror. A check that could not run (StruKture never played) is reported, not failed. It also reports the delay of each
pause line, lagMs, pushAgeMs, StruKture's output latency and the gaps between lines (how many were over 150 ms: SHOTZ's
stallMs is 250 ms on a wired network).

Exit codes: 0 ok; 1 a check failed; 2 refused or a wrong serverProof; 3 could not connect; 4 no transport or mirror within
3 s of the welcome; 5 bad arguments or no token.

Python 3.8 or later, standard library only. docs/SHOTZ_BRIDGE_PROTOCOL.md (beside this file in StruKture's Helpers/shotz
folder) is the protocol it speaks.
"""
from __future__ import annotations

import argparse
import getpass
import hashlib
import hmac
import json
import math
import os
import queue
import secrets
import socket
import statistics
import sys
import threading
import time
from pathlib import Path
from typing import Dict, List, Optional, Tuple

PROTOCOL = 1
DEFAULT_PORT = 47970
DOMAIN = "strukture-shotz-1|"
ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"
EM = "—"
GT = "›"
FEATURES = ["transport", "time", "role", "mirror", "show", "info", "feed", "status-in"]

EXIT_OK, EXIT_CHECK, EXIT_REFUSED, EXIT_CONNECT, EXIT_NO_TRANSPORT, EXIT_ARGS = 0, 1, 2, 3, 4, 5

# --check's bounds (protocol 18)
MIN_LINES_PER_SEC = 15
MAX_GAP_MS = 250.0
GAP_REPORT_MS = 150.0
MIN_CLOCK_SAMPLES = 4
MAX_RTT_MS = 50.0
MAX_EXTRAP_MEDIAN_MS = 2.0
MAX_EXTRAP_WORST_MS = 20.0
MAX_DELAY_MEDIAN_MS = 20.0
MAX_DELAY_MS = 100.0           # SHOTZ's maxDelayMs


def clock() -> float:
    """this fake's clock in seconds: monotonic, any origin (perf_counter: GetTickCount's 16 ms is too coarse on Windows)"""
    return time.perf_counter()


# ------------------------------------------------------------------------------------------------ the token (protocol 5)
def normalize_token(text: str) -> str:
    out = []
    for ch in (text or "").upper():
        if ch in "- _":
            continue
        out.append({"O": "0", "I": "1", "L": "1"}.get(ch, ch))
    return "".join(out)


def is_token(normalized: str) -> bool:
    return len(normalized) == 20 and all(c in ALPHABET for c in normalized)


def hmac_hex(normalized: str, message: str) -> str:
    return hmac.new(normalized.encode("ascii"), message.encode("utf-8"), hashlib.sha256).hexdigest()


def token_id(normalized: str) -> str:
    return hmac_hex(normalized, DOMAIN + "id")[:8]


def client_proof(normalized: str, client_id: str, nonce: str, client_nonce: str) -> str:
    return hmac_hex(normalized, DOMAIN + "client|" + client_id + "|" + nonce + "|" + client_nonce)


def server_proof(normalized: str, client_nonce: str, nonce: str) -> str:
    return hmac_hex(normalized, DOMAIN + "server|" + client_nonce + "|" + nonce)


def random_token() -> str:
    n = "".join(secrets.choice(ALPHABET) for _ in range(20))
    return "-".join(n[i:i + 4] for i in range(0, 20, 4))


def token_files() -> List[Path]:
    """where StruKture keeps shotz-bridge.json: beside mcp.json (%APPDATA% and %LOCALAPPDATA% on Windows)"""
    out = []
    for env in ("APPDATA", "LOCALAPPDATA"):
        if os.environ.get(env):
            out.append(Path(os.environ[env]) / "StruKture" / "shotz-bridge.json")
    home = Path.home()
    out += [home / "Library" / "StruKture" / "shotz-bridge.json", home / ".config" / "StruKture" / "shotz-bridge.json"]
    return out


def read_discovery() -> Optional[dict]:
    """this computer's shotz-bridge.json (the first copy that reads), with its path"""
    for f in token_files():
        try:
            d = json.loads(f.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            continue
        if isinstance(d, dict) and is_token(normalize_token(str(d.get("token", "")))):
            d["_path"] = str(f)
            return d
    return None


def find_token(opts, discovery: Optional[dict]) -> Tuple[Optional[str], str]:
    """(normalized token or None, where it came from) - never the token itself in the output"""
    if opts.wrong_token:
        return normalize_token(random_token()), "--wrong-token (a random token)"
    if opts.token:
        return normalize_token(opts.token), "--token"
    if os.environ.get("STRUKTURE_SHOTZ_TOKEN"):
        return normalize_token(os.environ["STRUKTURE_SHOTZ_TOKEN"]), "STRUKTURE_SHOTZ_TOKEN"
    if discovery is not None:
        return normalize_token(discovery["token"]), discovery["_path"]
    if sys.stdin.isatty():
        try:
            t = getpass.getpass("SHOTZ BRIDGE token (StruKture %s Settings %s SHOTZ BRIDGE shows it): " % (GT, GT))
        except (EOFError, KeyboardInterrupt):
            return None, ""
        return normalize_token(t), "the prompt"
    return None, ""


# ------------------------------------------------------------------------------------------------ output
class Out:
    def __init__(self, json_mode: bool = False, stream=None):
        self.json_mode = json_mode
        self.stream = stream or sys.stdout
        self.lock = threading.Lock()

    def say(self, event: str, text: str, level: str = "info", **fields) -> None:
        with self.lock:
            if self.json_mode:
                d = {"event": event, "level": level, "text": text}
                d.update(fields)
                self.stream.write(json.dumps(d, ensure_ascii=False) + "\n")
            else:
                self.stream.write(("" if level == "info" else level.upper() + ": ") + text + "\n")
            self.stream.flush()


def _not_json(name: str):
    raise ValueError("not JSON: " + name)


def parse_line(text: str):
    """one strict JSON object, or None"""
    try:
        v = json.loads(text, parse_constant=_not_json)
    except ValueError:
        return None
    return v if isinstance(v, dict) else None


def dumps(msg: dict) -> bytes:
    return (json.dumps(msg, ensure_ascii=False, separators=(",", ":")) + "\n").encode("utf-8")


class LineSocket:
    """newline-delimited JSON over one TCP socket: a reader thread stamps every line on arrival (this fake's clock)"""

    def __init__(self, sock: socket.socket):
        self.sock = sock
        self.q: "queue.Queue[Tuple[float, Optional[dict], str]]" = queue.Queue()
        self.closed = False
        self.wlock = threading.Lock()
        self.thread = threading.Thread(target=self._read, daemon=True)
        self.thread.start()

    def _read(self) -> None:
        buf = b""
        while True:
            try:
                chunk = self.sock.recv(65536)
            except OSError:
                chunk = b""
            t = clock()
            if not chunk:
                self.closed = True
                self.q.put((t, None, "closed"))
                return
            buf += chunk
            while b"\n" in buf:
                line, buf = buf.split(b"\n", 1)
                if line.endswith(b"\r"):
                    line = line[:-1]
                if not line.strip():
                    continue
                try:
                    msg = parse_line(line.decode("utf-8"))
                except UnicodeDecodeError:
                    msg = None
                self.q.put((t, msg, "" if msg is not None else "bad"))

    def get(self, timeout: float):
        try:
            return self.q.get(timeout=max(0.0, timeout))
        except queue.Empty:
            return None

    def send(self, msg: dict) -> bool:
        data = dumps(msg)
        with self.wlock:
            try:
                self.sock.sendall(data)
                return True
            except OSError:
                return False

    def close(self) -> None:
        try:
            self.sock.close()
        except OSError:
            pass


# ------------------------------------------------------------------------------------------------ what a line means
def position_at(line: dict, mono: float) -> float:
    """protocol 9: in state playing the position runs on from positionSec at monoSec (held there until monoSec), with the
    loop wrap and the clamp; in every other state it stands"""
    p = float(line.get("positionSec") or 0.0)
    if line.get("state") == "playing":
        rate = float(line.get("rate") or 1.0)
        p += rate * max(0.0, mono - float(line.get("monoSec") or 0.0))
        loop = line.get("loop")
        if isinstance(loop, dict):
            a, b = float(loop.get("a", 0.0)), float(loop.get("b", 0.0))
            if b > a and p >= b and float(line.get("positionSec") or 0.0) < b:
                p = a + math.fmod(p - a, b - a)
    d = float(line.get("durationSec") or 0.0)
    return min(d, max(0.0, p)) if d > 0 else max(0.0, p)


def median(xs: List[float]) -> float:
    return statistics.median(xs) if xs else float("nan")


def ms(x: float) -> str:
    return "n/a" if x is None or (isinstance(x, float) and math.isnan(x)) else ("%.1f ms" % x)


# ------------------------------------------------------------------------------------------------ client mode
class Refused(Exception):
    def __init__(self, code: int, text: str):
        super().__init__(text)
        self.code = code
        self.text = text


class Client:
    """one connection to a StruKture: pairing, the clock, the playhead, the heartbeat, the status it sends"""

    def __init__(self, opts, out: Out, token: str, host: str, port: int, client_id: str, label: str = ""):
        self.opts, self.out, self.token, self.host, self.port, self.client_id = opts, out, token, host, port, client_id
        self.label = label or "%s:%d" % (host, port)
        self.ls: Optional[LineSocket] = None
        self.client_nonce = secrets.token_hex(8)
        self.welcome: dict = {}
        self.samples: List[Tuple[float, float, float]] = []   # (t3, rtt, offset)
        self.pings: Dict[int, float] = {}
        self.ping_id = 0
        self.role: dict = {}
        self.serves = "transport"
        self.last_line: Optional[dict] = None
        self.last_seq = -1
        self.seq_ok = True
        self.status_seq = 0
        self.cut_seq = 0
        self.cut_cam = 0
        self.feeder = False
        self.closed_reason = ""
        self.byes: List[dict] = []
        self.errors: List[dict] = []
        # what --check measures
        self.transport: List[Tuple[float, dict]] = []
        self.mirrors = 0
        self.transport_while_mirror = 0
        self.gaps: List[float] = []
        self.extrap_ms: List[float] = []
        self.delays: List[Tuple[float, Optional[float], str]] = []   # (d ms, lagMs or None, reason)
        self.push_ages: List[float] = []
        self.no_song_ids = 0
        self.null_sha = 0
        self.no_role_fields = 0
        self.info: dict = {}
        self.first_playhead_at: Optional[float] = None
        self.welcome_at = 0.0
        self.serving_since: Optional[float] = None
        self.serving_secs: Dict[int, int] = {}

    # ---- the clock (protocol 7)
    def best(self, now: Optional[float] = None) -> Optional[Tuple[float, float, float]]:
        now = clock() if now is None else now
        recent = [s for s in self.samples if now - s[0] <= 8.0] or self.samples[-1:]
        return min(recent, key=lambda s: s[1]) if recent else None

    def offset(self) -> Optional[float]:
        b = self.best()
        return b[2] if b else None

    def add_sample(self, t0: float, rx: float, tx: float, t3: float) -> None:
        rtt = (t3 - t0) - (tx - rx)
        offset = ((rx - t0) + (tx - t3)) / 2.0
        self.samples.append((t3, rtt, offset))
        self.samples = self.samples[-64:]

    # ---- pairing (protocol 5)
    def connect(self) -> None:
        try:
            sock = socket.create_connection((self.host, self.port), timeout=2.0)
        except OSError as e:
            raise Refused(EXIT_CONNECT, "could not connect to %s:%d (%s) %s is StruKture's SHOTZ BRIDGE on (Settings %s SHOTZ BRIDGE), "
                                        "and this the address and port it shows?" % (self.host, self.port, e, EM, GT))
        sock.settimeout(None)
        sock.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
        self.ls = LineSocket(sock)

    def hello_fields(self) -> dict:
        return {"app": "SHOTZ", "version": "0.0-fake", "host": self.opts.client_host or socket.gethostname()[:64], "fake": True, "feed": bool(self.opts.feed)}

    def _next(self, timeout: float):
        got = self.ls.get(timeout)
        if got is None:
            return None
        t, msg, why = got
        if msg is None and why == "closed":
            raise Refused(EXIT_REFUSED, "StruKture closed the connection during pairing")
        return t, msg

    def _refusal(self, msg: dict) -> Refused:
        code = msg.get("code", "")
        text = "StruKture refused: %s (%s)" % (msg.get("message", code), code)
        if code == "auth-wait":
            text += " %s try again in %s s" % (EM, msg.get("retryAfterSec"))
        return Refused(EXIT_REFUSED, text)

    def handshake(self) -> None:
        tid = token_id(self.token)
        h1 = {"v": 1, "type": "hello", "clientId": self.client_id, "tokenId": tid, "clientNonce": self.client_nonce}
        h1.update(self.hello_fields())
        if self.opts.take_feed:
            h1["takeFeed"] = False
        self.ls.send(h1)
        got = self._next(2.5)
        if got is None:
            raise Refused(EXIT_REFUSED, "StruKture did not answer the hello in 2.5 s")
        _, msg = got
        if not msg or msg.get("type") != "error" or msg.get("code") != "auth-challenge":
            raise self._refusal(msg or {})
        nonce = str(msg.get("nonce", ""))
        h2 = dict(h1)
        h2["proof"] = client_proof(self.token, self.client_id, nonce, self.client_nonce)
        t0 = clock()
        h2["t0"] = t0
        self.ls.send(h2)
        while True:
            got = self._next(2.5)
            if got is None:
                raise Refused(EXIT_REFUSED, "StruKture did not answer the proof in 2.5 s")
            t3, msg = got
            if msg and msg.get("type") == "welcome":
                break
            if msg and msg.get("type") == "error" and msg.get("fatal"):
                raise self._refusal(msg)
        if msg.get("serverProof") != server_proof(self.token, self.client_nonce, nonce):
            raise Refused(EXIT_REFUSED, "the serverProof is wrong %s this is not the StruKture that holds this token; nothing is applied" % EM)
        if msg.get("protocol") != PROTOCOL:
            self.ls.send({"v": 1, "type": "bye", "reason": "protocol"})
            raise Refused(EXIT_REFUSED, "StruKture speaks SHOTZ BRIDGE protocol %r, this fake speaks 1" % msg.get("protocol"))
        self.welcome = msg
        self.welcome_at = t3
        self.feeder = bool(msg.get("feeder"))
        self.add_sample(t0, float(msg["rxMono"]), float(msg["txMono"]), t3)
        self.out.say("paired", "paired with %s (%s) %s session %s, connection %s, computer %s%s" % (
            msg.get("host"), self.label, EM, msg.get("session"), msg.get("connection"), msg.get("computerId"),
            " %s feeds the SHOTZ plugin" % EM if self.feeder else ""), session=msg.get("session"), feeder=self.feeder)

    # ---- the lines (protocol 8 - 10)
    def handle(self, t: float, msg: dict) -> None:
        kind = msg.get("type")
        if kind == "time":
            t0 = self.pings.pop(msg.get("id"), None)
            if t0 is not None and isinstance(msg.get("rxMono"), (int, float)):
                self.add_sample(t0, float(msg["rxMono"]), float(msg["txMono"]), t)
        elif kind == "role":
            was = self.serves
            self.role = msg
            self.serves = msg.get("serves", "mirror")
            self.out.say("role", "role %s (from %s), epoch %s%s, %s, serves %s, cause %s" % (
                msg.get("role"), msg.get("from"), msg.get("epoch"), "" if msg.get("claimsTerm", True) else " (no term claimed)",
                "held" if msg.get("held") else "not held", self.serves, msg.get("cause")), role=msg.get("role"), serves=self.serves)
            if self.serves != "transport":
                self.serving_since = None
            elif was != "transport":
                self.serving_since = t
        elif kind == "transport":
            self.on_playhead(t, msg)
        elif kind == "mirror":
            self.mirrors += 1
            self.on_seq(msg)
            if self.first_playhead_at is None:
                self.first_playhead_at = t
        elif kind == "info":
            self.info = msg
        elif kind == "feed":
            self.feeder = bool(msg.get("feeder"))
            self.out.say("feed", ("feeds the SHOTZ plugin now (%s)" if self.feeder else "no longer feeds the SHOTZ plugin (%s)") % (
                msg.get("reason") + (", by " + msg["by"] if msg.get("by") else "")), feeder=self.feeder)
        elif kind == "show":
            self.out.say("show", "show rev %s: %s, %d songs%s" % (msg.get("rev"), msg.get("name") or "no show", len(msg.get("songs") or []),
                                                                 " (not saved)" if msg.get("dirty") else ""), rev=msg.get("rev"))
        elif kind == "error":
            self.errors.append(msg)
            self.out.say("error", "StruKture: %s (%s)" % (msg.get("message", ""), msg.get("code")), "warn")
        elif kind == "bye":
            self.byes.append(msg)
            self.out.say("bye", "StruKture said bye: %s (%s)" % (msg.get("message", ""), msg.get("reason")), "warn")

    def on_seq(self, msg: dict) -> None:
        seq = msg.get("seq")
        if isinstance(seq, int):
            if seq <= self.last_seq:
                self.seq_ok = False
            self.last_seq = seq

    def on_playhead(self, t: float, msg: dict) -> None:
        self.on_seq(msg)
        if self.first_playhead_at is None:
            self.first_playhead_at = t
        if self.serves != "transport":
            self.transport_while_mirror += 1
        if not all(k in msg for k in ("role", "epoch", "claimsTerm")):
            self.no_role_fields += 1
        song = msg.get("song")
        if isinstance(song, dict):
            if not song.get("id"):
                self.no_song_ids += 1
            if song.get("sha256") is None:
                self.null_sha += 1
        off = self.offset()
        lag = msg.get("lagMs")
        if off is not None and isinstance(msg.get("sentMono"), (int, float)):
            d = ((t + off) - float(msg["sentMono"])) * 1000.0
            self.delays.append((d, float(lag) if isinstance(lag, (int, float)) else None, msg.get("reason", "")))
        if isinstance(msg.get("pushAgeMs"), (int, float)):
            self.push_ages.append(float(msg["pushAgeMs"]))
        if self.transport:
            gap = (t - self.transport[-1][0]) * 1000.0
            if self.serves == "transport":
                self.gaps.append(gap)
        if self.serves == "transport":
            sec = int(t)
            self.serving_secs[sec] = self.serving_secs.get(sec, 0) + 1
        prev = self.last_line
        if prev is not None and prev.get("state") == "playing" and msg.get("state") == "playing" and msg.get("reason") == "tick" \
                and (prev.get("song") or {}).get("id") == (song or {}).get("id"):
            predicted = position_at(prev, float(msg["monoSec"]))
            rate = float(msg.get("rate") or 1.0)
            self.extrap_ms.append(abs(predicted - float(msg["positionSec"])) / max(rate, 1e-6) * 1000.0)
        if prev is None or prev.get("state") != msg.get("state") or (prev.get("song") or {}).get("id") != (song or {}).get("id"):
            s = song or {}
            self.out.say("playhead", "%s at %.3f s%s%s (%s)" % (msg.get("state"), float(msg.get("positionSec") or 0.0),
                                                               (" " + EM + " " + (s.get("name") or s.get("id"))) if s else " " + EM + " no song",
                                                               (" " + EM + " loading " + (msg["incoming"].get("name") or msg["incoming"].get("id"))
                                                                + (" (failed)" if msg["incoming"].get("failed") else "")) if msg.get("incoming") else "",
                                                               msg.get("reason")), state=msg.get("state"), reason=msg.get("reason"))
        self.last_line = msg
        self.transport.append((t, msg))

    # ---- what this fake sends (protocol 7, 11)
    def ping(self) -> None:
        self.ping_id += 1
        t0 = clock()
        self.pings[self.ping_id] = t0
        self.ls.send({"v": 1, "type": "time", "id": self.ping_id, "t0": t0})

    def follow_state(self) -> dict:
        b = self.best()
        if self.serves != "transport":
            return {"state": "held", "thisComputer": True, "why": "it serves mirror (role %s)" % self.role.get("role"), "songId": "", "sha256": None, "errMs": None}
        if b is None:
            return {"state": "held", "thisComputer": True, "why": "no clock sample yet", "songId": "", "sha256": None, "errMs": None}
        song = (self.last_line or {}).get("song") or {}
        return {"state": "following", "thisComputer": True, "why": "", "songId": song.get("id", ""), "sha256": song.get("sha256"), "errMs": round(b[1] * 500.0, 3)}

    def heartbeat(self, take_feed: bool = False) -> None:
        b = self.best()
        h = {"v": 1, "type": "hello", "show": "fake show", "takeFeed": take_feed,
             "clock": {"offsetMs": round(b[2] * 1000.0, 3) if b else None, "rttMs": round(b[1] * 1000.0, 3) if b else None, "samples": len(self.samples)},
             "follow": self.follow_state()}
        h.update({k: v for k, v in self.hello_fields().items() if k in ("app", "version", "host")})
        self.ls.send(h)

    def send_status(self, cut: bool, hello: bool) -> None:
        self.status_seq += 1
        msgs = []
        if hello:
            msgs.append(["/shotz/status/hello", "SHOTZ", "0.0-fake", 1, int(self.welcome_at)])
        msgs.append(["/shotz/status/state", 1, "chase", 1, 0, 0, 1])
        if cut:
            self.cut_cam = self.cut_cam % 4 + 1
            self.cut_seq += 1
            pos = float((self.last_line or {}).get("positionSec") or -1.0)
            msgs.append(["/shotz/status/cut", self.cut_cam, self.cut_seq, str(self.cut_seq), round(pos, 3), int(self.welcome_at)])
        cam = self.cut_cam or 1
        msgs.append(["/shotz/status/program", cam, 4])
        for n in range(1, 5):
            msgs.append(["/shotz/status/cam/%d" % n, 1 if n == cam else 0])
        self.ls.send({"v": 1, "type": "status", "seq": self.status_seq, "msgs": msgs})

    def bye(self, reason: str = "the fake is done") -> None:
        if self.ls is not None and not self.ls.closed:
            self.ls.send({"v": 1, "type": "bye", "reason": reason})
            time.sleep(0.05)
            self.ls.close()

    # ---- the run: start() pairs; poll() runs the timers and takes what arrived (--pair polls two at once)
    def start(self) -> None:
        self.connect()
        self.handshake()
        now = clock()
        self.pings_left = 8
        self.next_ping = now + 0.1
        self.next_hello = now + 1.0
        self.next_status = now + 0.5 if self.opts.feed else float("inf")
        self.next_cut = now + 2.0
        self.next_status_hello = now
        self.take_feed_now = bool(self.opts.take_feed)
        self.closed = False

    def next_due(self) -> float:
        return min(self.next_ping, self.next_hello, self.next_status)

    def poll(self, wait: float) -> Optional[int]:
        """timers, then every line that arrived (waiting at most `wait` s for the first): an exit code once it is over"""
        now = clock()
        if self.first_playhead_at is None and now - self.welcome_at > 3.0:
            self.out.say("no-transport", "no transport or mirror within 3 s of the welcome from %s" % self.label, "error")
            self.bye()
            return EXIT_NO_TRANSPORT
        if now >= self.next_ping:
            self.ping()
            if self.pings_left > 1:
                self.pings_left -= 1
                self.next_ping = now + 0.1
            else:
                self.next_ping = now + 1.0
        if now >= self.next_hello:
            self.heartbeat(self.take_feed_now)
            self.take_feed_now = False             # one hello per press (protocol 6 rule 3)
            self.next_hello = now + 1.0
        if now >= self.next_status:
            cut = now >= self.next_cut
            if cut:
                self.next_cut = now + 2.0
            hello = now >= self.next_status_hello
            if hello:
                self.next_status_hello = now + 5.0
            self.send_status(cut, hello)
            self.next_status = now + 0.5
        got = self.ls.get(max(0.0, wait))
        while got is not None:
            t, msg, why = got
            if msg is None:
                if why == "closed":
                    self.closed = True
                    self.closed_reason = "StruKture closed the connection"
                    self.out.say("closed", "%s closed the connection" % self.label, "warn")
                    return EXIT_OK
            else:
                self.handle(t, msg)
            got = self.ls.get(0.0)
        return None

    def run(self, seconds: float) -> int:
        self.start()
        end = clock() + seconds
        while clock() < end:
            code = self.poll(min(0.05, max(0.0, min(self.next_due(), end) - clock())))
            if code is not None:
                return code
        self.bye()
        return self.finish()

    def finish(self) -> int:
        return EXIT_OK

    # ---- --check (protocol 18)
    def checks(self) -> Tuple[List[Tuple[str, Optional[bool], str]], List[str]]:
        """(name, passed (None: could not run), detail) and the report lines"""
        res: List[Tuple[str, Optional[bool], str]] = []
        rep: List[str] = []
        res.append(("paired, serverProof right", True, ""))
        served = [x for x in self.transport]
        full = sorted(self.serving_secs.items())[1:-1]      # whole seconds only
        if served and full:
            lo = min(n for _, n in full)
            res.append(("%d or more transport lines a second" % MIN_LINES_PER_SEC, lo >= MIN_LINES_PER_SEC, "fewest in a second: %d" % lo))
        else:
            res.append(("%d or more transport lines a second" % MIN_LINES_PER_SEC, None, "this computer did not serve transport for 3 s"))
        worst_gap = max(self.gaps) if self.gaps else float("nan")
        res.append(("no gap over %d ms" % MAX_GAP_MS, None if not self.gaps else worst_gap <= MAX_GAP_MS, "longest %s" % ms(worst_gap)))
        res.append(("seq rising", self.seq_ok, ""))
        b = self.best()
        res.append(("%d or more clock samples" % MIN_CLOCK_SAMPLES, len(self.samples) >= MIN_CLOCK_SAMPLES, "%d" % len(self.samples)))
        res.append(("best round trip %d ms or less" % MAX_RTT_MS, b is not None and b[1] * 1000.0 <= MAX_RTT_MS,
                    "%s (clock error %s)" % (ms(b[1] * 1000.0 if b else float("nan")), ms(b[1] * 500.0 if b else float("nan")))))
        if self.extrap_ms:
            m, w = median(self.extrap_ms), max(self.extrap_ms)
            res.append(("the playhead runs on as extrapolated", m <= MAX_EXTRAP_MEDIAN_MS and w <= MAX_EXTRAP_WORST_MS, "median %s, worst %s over %d lines" % (ms(m), ms(w), len(self.extrap_ms))))
        else:
            res.append(("the playhead runs on as extrapolated", None, "could not run: StruKture never played"))
        ds = [d for d, _, _ in self.delays]
        if ds:
            res.append(("one-way delay median %d ms or less" % MAX_DELAY_MEDIAN_MS, median(ds) <= MAX_DELAY_MEDIAN_MS, "median %s, worst %s" % (ms(median(ds)), ms(max(ds)))))
            combined = [d + (lag or 0.0) for d, lag, _ in self.delays]
            meds = [median(combined[i:i + 5]) for i in range(0, max(1, len(combined) - 4))] if len(combined) >= 5 else [median(combined)]
            res.append(("lagMs + delay under %d ms (median of every 5 lines)" % MAX_DELAY_MS, max(meds) < MAX_DELAY_MS, "worst median %s" % ms(max(meds))))
        else:
            res.append(("one-way delay median %d ms or less" % MAX_DELAY_MEDIAN_MS, None, "no transport line"))
        res.append(("every transport names role, epoch and claimsTerm, and its song by id", self.no_role_fields == 0 and self.no_song_ids == 0,
                    "%d without role fields, %d songs without an id" % (self.no_role_fields, self.no_song_ids)))
        res.append(("no transport while the last role line said mirror", self.transport_while_mirror == 0, "%d" % self.transport_while_mirror))
        # the report
        lags = [lag for _, lag, _ in self.delays if lag is not None]
        nulls = sum(1 for _, lag, _ in self.delays if lag is None)
        for d, lag, reason in self.delays:
            if reason == "pause":
                rep.append("a pause line arrived %s after it was made (lagMs %s)" % (ms(d), ms(lag if lag is not None else float("nan"))))
        rep.append("lagMs: median %s, worst %s, %d null of %d" % (ms(median(lags)), ms(max(lags) if lags else float("nan")), nulls, len(self.delays)))
        rep.append("pushAgeMs: median %s, worst %s" % (ms(median(self.push_ages)), ms(max(self.push_ages) if self.push_ages else float("nan"))))
        rep.append("StruKture's output latency (info): %s" % (ms(self.info.get("outputLatencyMs")) if isinstance(self.info.get("outputLatencyMs"), (int, float)) else "not measured"))
        rep.append("gaps between lines: longest %s, %d over %d ms" % (ms(worst_gap), sum(1 for g in self.gaps if g > GAP_REPORT_MS), GAP_REPORT_MS))
        if self.null_sha:
            rep.append("%d transport lines named a song with a null sha256 (StruKture had not hashed it): SHOTZ checks the id alone" % self.null_sha)
        if self.mirrors:
            rep.append("%d mirror lines (this computer was held: shown, never followed)" % self.mirrors)
        return res, rep


# ------------------------------------------------------------------------------------------------ the lines StruKture sends
def fixed(v: float, places: int, trim: bool = False) -> str:
    """fixed notation, never e+; a non-finite value is 0 (protocol 4)"""
    if not isinstance(v, (int, float)) or not math.isfinite(v):
        return "0"
    s = "%.*f" % (places, v)
    if s.startswith("-") and not s.strip("-0."):
        s = s[1:]
    if trim and "." in s:
        s = s.rstrip("0").rstrip(".")
    return s


def jstr(s) -> str:
    return json.dumps(s, ensure_ascii=False)


def transport_line(f: dict) -> str:
    """section 9, the field order and notation StruKture writes"""
    song, inc = f.get("song"), f.get("incoming")
    out = '{"v":1,"type":"transport","seq":%d,"sentMono":%s,"monoSec":%s,"wallSec":%s,"positionSec":%s,"playing":%s,"state":%s,"rate":%s,"rateV":%s,"durationSec":%s,"loop":%s' % (
        f["seq"], fixed(f["sentMono"], 6), fixed(f["monoSec"], 6), fixed(f["wallSec"], 6), fixed(f["positionSec"], 9), "true" if f["state"] == "playing" else "false",
        jstr(f["state"]), fixed(f["rate"], 9, True), fixed(f["rate"] * 100, 3, True), fixed(f["durationSec"], 6),
        ('{"a":%s,"b":%s}' % (fixed(f["loop"][0], 9), fixed(f["loop"][1], 9))) if f.get("loop") else "null")
    out += ',"song":%s' % (('{"id":%s,"sha256":%s,"name":%s,"setIndex":%d}' % (jstr(song["id"]), jstr(song["sha256"]), jstr(song["name"]), song["setIndex"])) if song else "null")
    out += ',"incoming":%s' % (('{"id":%s,"sha256":%s,"name":%s,"failed":%s}' % (jstr(inc["id"]), jstr(inc["sha256"]), jstr(inc["name"]), "true" if inc["failed"] else "false")) if inc else "null")
    out += ',"role":%s,"epoch":%d,"claimsTerm":%s,"lagMs":%s,"pushAgeMs":%d,"reason":%s}' % (
        jstr(f["role"]), f["epoch"], "true" if f["claimsTerm"] else "false", fixed(f["lagMs"], 3, True) if f.get("lagMs") is not None else "null",
        int(round(f.get("pushAgeMs", 0))), jstr(f["reason"]))
    return out


def mirror_line(f: dict) -> str:
    song = f.get("song")
    return '{"v":1,"type":"mirror","seq":%d,"sentMono":%s,"monoSec":%s,"positionSec":%s,"playing":%s,"song":%s,"role":%s,"epoch":%d}' % (
        f["seq"], fixed(f["sentMono"], 6), fixed(f["monoSec"], 6), fixed(f["positionSec"], 9), "true" if f["state"] == "playing" else "false",
        ('{"id":%s,"sha256":%s}' % (jstr(song["id"]), jstr(song["sha256"]))) if song else "null", jstr(f["role"]), f["epoch"])


def role_line(r: dict) -> str:
    peer = r.get("peer")
    return '{"v":1,"type":"role","role":%s,"from":%s,"epoch":%d,"claimsTerm":%s,"held":%s,"serves":%s,"cause":%s,"atMono":%s,"designation":%s,"peer":%s,"fireFloor":%s}' % (
        jstr(r["role"]), jstr(r["from"]), r["epoch"], "true" if r["claimsTerm"] else "false", "true" if r["held"] else "false", jstr(serves_of(r)),
        jstr(r["cause"]), fixed(r["atMono"], 6), jstr(r.get("designation")), json.dumps(peer, separators=(",", ":")) if peer else "null",
        json.dumps(r["fireFloor"], separators=(",", ":")) if r.get("fireFloor") else "null")


def serves_of(r: dict) -> str:
    """protocol 8: transport only while not held and the role is live or off"""
    return "transport" if not r["held"] and r["role"] in ("live", "off") else "mirror"


def graceful_close(sock: socket.socket) -> None:
    """FIN after the last line, then close: closing a socket another thread still reads makes Windows send a reset,
    which can throw away the bye still on its way"""
    try:
        sock.shutdown(socket.SHUT_WR)
        time.sleep(0.05)
    except OSError:
        pass
    try:
        sock.close()
    except OSError:
        pass


# ------------------------------------------------------------------------------------------------ server mode (--serve)
FAKE_SONGS = [
    {"id": "song_fake_a", "sha256": hashlib.sha256(b"fake song a").hexdigest(), "name": "Fake Song A", "setIndex": 1, "durationSec": 240.0},
    {"id": "song_fake_b", "sha256": hashlib.sha256(b"fake song b").hexdigest(), "name": "Fake Song B", "setIndex": 2, "durationSec": 200.0},
]


class ServeConn:
    """one SHOTZ on the pretend StruKture: pairing, then lines out (each but time replies held back --delay-ms) and lines in"""

    def __init__(self, server: "FakeStruKture", sock: socket.socket, addr):
        self.server, self.sock, self.addr = server, sock, addr
        self.paired = False
        self.feeder = False
        self.host = ""
        self.nonce = ""
        self.client_id = ""
        self.client_nonce = ""
        self.hello1 = None
        self.out: "queue.Queue[Optional[Tuple[float, bytes]]]" = queue.Queue()
        self.wlock = threading.Lock()
        self.closed = False
        sock.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
        threading.Thread(target=self._writer, daemon=True).start()
        threading.Thread(target=self._reader, daemon=True).start()

    def _writer(self) -> None:
        while True:
            item = self.out.get()
            if item is None:
                return
            due, data = item
            wait = due - clock()
            if wait > 0:
                time.sleep(wait)
            self._raw(data)

    def _raw(self, data: bytes) -> None:
        with self.wlock:
            if self.closed:
                return
            try:
                self.sock.sendall(data)
            except OSError:
                self.closed = True

    def send(self, line: str, now: bool = False) -> None:
        data = (line + "\n").encode("utf-8")
        if now:
            self._raw(data)                       # time replies and pairing lines: never held back
        else:
            self.out.put((clock() + self.server.delay, data))

    def send_msg(self, msg: dict, now: bool = False) -> None:
        self.send(json.dumps(msg, ensure_ascii=False, separators=(",", ":")), now)

    def close(self, abrupt: bool = False) -> None:
        with self.wlock:
            self.closed = True
            if abrupt:
                try:
                    self.sock.close()
                except OSError:
                    pass
            else:
                graceful_close(self.sock)
        self.out.put(None)

    def _reader(self) -> None:
        buf = b""
        while not self.closed:
            try:
                chunk = self.sock.recv(65536)
            except OSError:
                chunk = b""
            t = clock()
            if not chunk:
                self.server.left(self)
                self.close()
                return
            buf += chunk
            while b"\n" in buf:
                line, buf = buf.split(b"\n", 1)
                line = line.rstrip(b"\r")
                if not line.strip():
                    continue
                try:
                    msg = parse_line(line.decode("utf-8"))
                except UnicodeDecodeError:
                    msg = None
                self.server.on_line(self, t, msg)


class FakeStruKture:
    """a pretend StruKture's SHOTZ BRIDGE (protocol 1): pairs, answers time pings, sends role / show / info and the
    playhead at 20 Hz (or a mirror once a second while held), runs the scripted show of the command line, takes status"""

    def __init__(self, opts, out: Out, token: str):
        self.opts, self.out, self.token = opts, out, token
        self.lock = threading.RLock()
        self.conns: List[ServeConn] = []
        self.delay = max(0, opts.delay_ms or 0) / 1000.0
        self.session = secrets.token_hex(4)
        self.computer_id = (opts.computer_id or secrets.token_hex(8))[:16]
        self.connection_n = 0
        self.seq = 0
        self.statuses = 0
        self.entries: List[list] = []
        d = (opts.designation or "").upper()
        self.role = {"role": "off", "from": "off", "epoch": 0, "claimsTerm": True, "held": False, "cause": "start", "atMono": clock(),
                     "designation": None, "peer": None, "fireFloor": None}
        if d in ("MAIN", "BACKUP") and not opts.switch_on:
            live = d == "MAIN"
            self.role.update({"role": "live" if live else "standby", "epoch": opts.epoch, "held": not live, "cause": "boot", "designation": d,
                              "peer": {"host": "FAKE-" + ("BACKUP" if live else "MAIN"), "designation": "BACKUP" if live else "MAIN"}})
        # the playhead: anchored at (pos, mono), running at rate while playing
        self.song = FAKE_SONGS[0]
        self.incoming = None
        self.state = "paused"
        self.anchor_pos, self.anchor_mono, self.rate = 0.0, clock(), 1.0
        self.loop = None
        self.stale = False
        self.last_push = clock()
        self.events: List[Tuple[float, str]] = []             # (mono, what): the scripted show
        to_mono = lambda wall: clock() + (wall - time.time())
        if opts.play_at is not None:
            self.events.append((to_mono(opts.play_at), "play-from-zero"))
        if opts.handover_at is not None:
            self.events.append((to_mono(opts.handover_at) + (0.020 if d == "BACKUP" else 0.0), "handover"))
        if opts.crash_at is not None:
            self.events.append((to_mono(opts.crash_at), "crash"))
        if opts.live_at is not None:
            self.events.append((to_mono(opts.live_at), "switch-on-live"))
        t0 = clock()
        for item in [x for x in (opts.script or "").split(",") if x.strip()]:
            what, _, at = item.strip().rpartition("@")
            try:
                self.events.append((t0 + float(at), what))
            except ValueError:
                raise SystemExit("bad --script item %r (use what@seconds)" % item)
        self.events.sort()
        self.crashed = False

    # ---- the playhead
    def position_at(self, m: float) -> float:
        p = self.anchor_pos
        if self.state == "playing":
            p += self.rate * max(0.0, m - self.anchor_mono)
            if self.loop and p >= self.loop[1] and self.anchor_pos < self.loop[1]:
                p = self.loop[0] + math.fmod(p - self.loop[0], self.loop[1] - self.loop[0])
        dur = self.song["durationSec"] if self.song else 0.0
        return min(dur, max(0.0, p)) if dur > 0 else max(0.0, p)

    def frame(self, reason: str, now: float) -> dict:
        self.seq += 1
        state = "stale" if self.stale else "loading" if self.incoming else self.state
        at = self.anchor_mono if state == "playing" and self.anchor_mono > now else now
        return {"seq": self.seq, "sentMono": now, "monoSec": at, "wallSec": time.time() + (at - now), "positionSec": self.position_at(at),
                "state": state, "rate": self.rate, "durationSec": self.song["durationSec"] if self.song else 0.0, "loop": self.loop,
                "song": self.song, "incoming": self.incoming, "role": self.role["role"], "epoch": self.role["epoch"],
                "claimsTerm": self.role["claimsTerm"], "lagMs": 1.0, "pushAgeMs": (now - self.last_push) * 1000.0, "reason": reason}

    def serves_transport(self) -> bool:
        return serves_of(self.role) == "transport"

    def playhead_line(self, reason: str) -> str:
        f = self.frame(reason, clock())
        return transport_line(f) if self.serves_transport() else mirror_line(f)

    def broadcast(self, line: str) -> None:
        for c in list(self.conns):
            if c.paired and not c.closed:
                c.send(line)

    def change(self, reason: str) -> None:
        self.last_push = clock()
        self.broadcast(self.playhead_line(reason))

    def set_role(self, cause: str, **upd) -> None:
        was = self.role["role"]
        self.role.update(upd)
        self.role.update({"from": was, "cause": cause, "atMono": clock()})
        self.broadcast(role_line(self.role))
        self.broadcast(self.playhead_line("role"))
        self.out.say("role", "role %s (from %s), epoch %d, serves %s, cause %s" % (self.role["role"], was, self.role["epoch"], serves_of(self.role), cause),
                     role=self.role["role"], epoch=self.role["epoch"])

    def run_event(self, what: str) -> None:
        now = clock()
        cmd, _, arg = what.partition(":")
        if cmd == "play-from-zero":
            self.anchor_pos, self.anchor_mono, self.state, self.stale = 0.0, now, "playing", False
            self.change("play")
        elif cmd == "play":
            self.anchor_pos, self.anchor_mono, self.state, self.stale = self.position_at(now), now + 0.042, "playing", False
            self.change("play")
        elif cmd in ("pause", "stop"):
            self.anchor_pos, self.anchor_mono, self.state = (0.0 if cmd == "stop" else self.position_at(now)), now, "paused"
            self.change("pause")
        elif cmd == "seek":
            hold = 0.042 if self.state == "playing" else 0.0
            self.anchor_pos, self.anchor_mono = float(arg), now + hold
            self.change("seek")
        elif cmd == "loop":
            a, _, b = arg.partition(":")
            self.loop = (float(a), float(b))
            self.change("loop")
        elif cmd == "loopoff":
            self.loop = None
            self.change("loop")
        elif cmd == "wrap" and self.loop:
            self.anchor_pos, self.anchor_mono = self.loop[0], now + 0.042
            self.change("loop")
        elif cmd == "rate":
            self.anchor_pos, self.anchor_mono, self.rate = self.position_at(now), now, float(arg)
            self.change("rate")
        elif cmd == "switch":
            self.anchor_pos, self.anchor_mono, self.state = self.position_at(now), now, "paused"
            b = FAKE_SONGS[1]
            self.incoming = {"id": b["id"], "sha256": b["sha256"], "name": b["name"], "failed": False}
            self.change("song")
        elif cmd == "fail" and self.incoming:
            self.incoming = dict(self.incoming, failed=True)
            self.change("song")
        elif cmd == "loaded":
            self.song, self.incoming = FAKE_SONGS[1], None
            self.anchor_pos, self.anchor_mono, self.state = 0.0, now, "paused"
            self.change("song")
        elif cmd == "stale":
            self.anchor_pos, self.anchor_mono, self.stale = self.position_at(now), now, True
            self.state = "paused"
            self.change("stale")
        elif cmd == "handover":
            if (self.role.get("designation") or "") == "MAIN" and self.role["role"] == "live":
                self.drop_queued()
                self.set_role("handover", role="standby", held=True)
            elif (self.role.get("designation") or "") == "BACKUP" and self.role["role"] == "standby":
                self.set_role("handover", role="live", held=False, epoch=self.role["epoch"] + 1, claimsTerm=True,
                              fireFloor={"songId": self.song["id"], "sec": round(self.position_at(now), 3)} if self.song else None)
        elif cmd == "switch-on-live":
            self.set_role("enable", role="live", held=False, epoch=self.opts.epoch, claimsTerm=False, designation=(self.opts.designation or "MAIN").upper())
        elif cmd == "crash":
            self.crash()
        else:
            self.out.say("script", "unknown script event %r" % what, "warn")

    def drop_queued(self) -> None:
        """a hold drops the playhead lines still waiting (only --delay-ms holds any back)"""
        for c in list(self.conns):
            kept = []
            while True:
                try:
                    item = c.out.get_nowait()
                except queue.Empty:
                    break
                if item is not None and b'"type":"transport"' not in item[1]:
                    kept.append(item)
            for item in kept:
                c.out.put(item)

    def crash(self) -> None:
        """every socket closed at once, no bye (a whole-computer loss)"""
        self.crashed = True
        self.out.say("crash", "the pretend StruKture crashes: every socket closed, no bye", "warn")
        try:
            self.listener.close()
        except OSError:
            pass
        for c in list(self.conns):
            c.close(abrupt=True)

    # ---- the connections
    def left(self, c: ServeConn) -> None:
        with self.lock:
            if c in self.conns:
                self.conns.remove(c)
            if c.feeder:
                c.feeder = False
                for o in self.conns:
                    if o.paired and o.hello1 and o.hello1.get("feed"):
                        o.feeder = True
                        o.send(json.dumps({"v": 1, "type": "feed", "feeder": True, "reason": "promoted", "by": None}))
                        break

    def on_line(self, c: ServeConn, t: float, msg: Optional[dict]) -> None:
        now = clock()
        with self.lock:
            if msg is None:
                if not c.paired:
                    c.send_msg({"v": 1, "type": "error", "code": "bad-json", "message": "a line was not a JSON object StruKture can read", "fatal": True}, True)
                    c.close()
                return
            kind = msg.get("type")
            if not c.paired:
                self._pairing(c, msg, t)
                return
            if kind == "time":
                reply = '{"v":1,"type":"time","id":%s,"t0":%s,"rxMono":%s,"rxWall":%s,"txMono":%s,"txWall":%s}' % (
                    json.dumps(msg.get("id")), json.dumps(msg.get("t0")), fixed(t, 6), fixed(time.time(), 6), fixed(clock(), 6), fixed(time.time(), 6))
                if self.opts.slow_time_ms:                 # tests: a reply that waits after its tx stamp (a bad clock sample)
                    threading.Timer(self.opts.slow_time_ms / 1000.0, lambda: c.send(reply, True)).start()
                else:
                    c.send(reply, True)
            elif kind == "status" and c.feeder:
                self.statuses += 1
                self.entries.extend(m for m in (msg.get("msgs") or []) if isinstance(m, list))
            elif kind == "bye":
                c.close()
                self.left(c)

    def _pairing(self, c: ServeConn, msg: dict, t: float) -> None:
        if c.hello1 is None:
            if msg.get("type") != "hello" or msg.get("tokenId") != token_id(self.token):
                c.send_msg({"v": 1, "type": "error", "code": "auth", "message": "wrong token " + EM + " copy it from StruKture " + GT + " Settings " + GT + " SHOTZ BRIDGE",
                            "fatal": True, "retry": False}, True)
                c.close()
                return
            c.hello1 = msg
            c.client_id = str(msg.get("clientId", ""))[:200]
            c.client_nonce = str(msg.get("clientNonce", ""))
            c.nonce = self.opts.nonce or secrets.token_hex(8)
            c.send('{"v":1,"type":"error","code":"auth-challenge","nonce":%s,"fatal":false}' % jstr(c.nonce), True)
            return
        if msg.get("type") != "hello" or "proof" not in msg:
            return
        if not hmac.compare_digest(str(msg.get("proof", "")), client_proof(self.token, c.client_id, c.nonce, c.client_nonce)):
            c.send_msg({"v": 1, "type": "error", "code": "auth", "message": "wrong token " + EM + " copy it from StruKture " + GT + " Settings " + GT + " SHOTZ BRIDGE",
                        "fatal": True, "retry": False}, True)
            c.close()
            return
        c.paired = True
        c.host = str(msg.get("host", ""))[:64]
        c.feeder = bool(msg.get("feed")) and not any(o.feeder for o in self.conns if o is not c)
        self.connection_n += 1
        tx = clock()
        welcome = ('{"v":1,"type":"welcome","protocol":1,"app":"StruKture","version":"0.0-fake","build":"0","host":%s,"project":"Fake Show","session":%s,'
                   '"connection":%d,"computerId":%s,"feeder":%s,"transportHz":20,"maxLineBytes":65536,"features":%s,"serverProof":%s,"t0":%s,'
                   '"rxMono":%s,"rxWall":%s,"txMono":%s,"txWall":%s}') % (
            jstr(self.opts.host_name or "FAKE-" + (self.opts.designation or "STRUKTURE").upper()), jstr(self.session), self.connection_n, jstr(self.computer_id),
            "true" if c.feeder else "false", json.dumps(FEATURES, separators=(",", ":")), jstr(server_proof(self.token, c.client_nonce, c.nonce)),
            json.dumps(msg.get("t0", 0)), fixed(t, 6), fixed(time.time(), 6), fixed(tx, 6), fixed(time.time(), 6))
        if self.opts.slow_time_ms:                         # tests: the welcome's sample is a bad one too
            time.sleep(self.opts.slow_time_ms / 1000.0)
        c.send(welcome, True)
        c.send(role_line(self.role))
        c.send(json.dumps({"v": 1, "type": "show", "rev": 1, "name": "Fake Show", "path": "", "dirty": False, "savedAtMs": 0, "fps": "30", "fpsRational": [30, 1],
                           "df": False, "tcLeadMs": 0, "tcStop": "hold", "active": self.song["id"] if self.song else None,
                           "songs": [{"id": s["id"], "sha256": s["sha256"], "name": s["name"], "durationSec": s["durationSec"], "tcOffset": "00:00:00:00",
                                      "tcOffsetSec": 0, "rev": 0} for s in FAKE_SONGS]}, separators=(",", ":")))
        c.send(self.info_line())
        c.send(self.playhead_line("connect"))
        self.out.say("paired", "%s paired (%s)%s" % (c.host or c.addr[0], c.client_id, " and feeds" if c.feeder else ""), host=c.host)

    def info_line(self) -> str:
        f = next((c for c in self.conns if c.feeder), None)
        return json.dumps({"v": 1, "type": "info", "feeder": {"host": f.host, "version": "", "fake": True} if f else None, "plugin": {"present": False, "on": False},
                           "outputLatencyMs": 42.0, "clients": sum(1 for c in self.conns if c.paired),
                           "statusIn": {"lines": self.statuses, "msgs": len(self.entries), "dropped": 0, "notFeeder": 0, "bad": 0, "overCap": 0}}, separators=(",", ":"))

    # ---- the run
    def run(self, seconds: float) -> int:
        self.listener = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        try:
            self.listener.bind((self.opts.bind or "127.0.0.1", (DEFAULT_PORT if self.opts.port is None else self.opts.port)))
        except OSError as e:
            self.out.say("listen", "could not listen on port %s (%s)" % ((DEFAULT_PORT if self.opts.port is None else self.opts.port), e), "error")
            return EXIT_CONNECT
        self.listener.listen(8)
        self.listener.settimeout(0.05)
        self.out.say("serve", "pretend StruKture listening on %s:%d %s tokenId %s, computer %s, role %s epoch %d" % (
            self.opts.bind or "127.0.0.1", self.listener.getsockname()[1], EM, token_id(self.token), self.computer_id, self.role["role"], self.role["epoch"]),
            port=self.listener.getsockname()[1])
        end = clock() + seconds
        next_tick = clock()
        next_slow = clock()
        while clock() < end and not self.crashed:
            due = min(next_tick, next_slow, end, self.events[0][0] if self.events else end)
            self.listener.settimeout(min(0.05, max(0.001, due - clock())))     # a scripted event runs on time (a hand-over is 20 ms)
            try:
                sock, addr = self.listener.accept()
                with self.lock:
                    self.conns.append(ServeConn(self, sock, addr))
            except socket.timeout:
                pass
            except OSError:
                break
            now = clock()
            with self.lock:
                while self.events and self.events[0][0] <= now:
                    _, what = self.events.pop(0)
                    self.run_event(what)
                if self.crashed:
                    break
                if now >= next_tick:
                    next_tick += 0.05
                    if self.serves_transport():
                        self.broadcast(self.playhead_line("tick"))
                if now >= next_slow:
                    next_slow = now + 1.0
                    if not self.serves_transport():
                        self.broadcast(self.playhead_line("tick"))
                    self.broadcast(self.info_line())
        if not self.crashed:
            with self.lock:
                for c in list(self.conns):
                    if c.paired and self.serves_transport():
                        c.send(self.playhead_line("stopping"))
                    c.send(json.dumps({"v": 1, "type": "bye", "reason": "closing", "message": "StruKture is closing"}))
                time.sleep(0.1 + self.delay)
                for c in list(self.conns):
                    c.close()
            self.listener.close()
        self.out.say("summary", "served %d status lines, %d entries" % (self.statuses, len(self.entries)), statusLines=self.statuses, entries=len(self.entries))
        return EXIT_OK


# ------------------------------------------------------------------------------------------------ the golden replay (--serve --golden)
def _fill(v):
    """a placeholder of the golden file as a value a client can read"""
    if v == "<num>":
        return 1
    if v == "<hex8>":
        return "5f2c9a1e"
    if v == "<hex16>":
        return "3f1c9a2e7b5d4c60"
    if v == "<hex64>":
        return "9b2c" + "0" * 60
    if v == "<any>":
        return "any"
    if isinstance(v, list):
        return [_fill(x) for x in v]
    if isinstance(v, dict):
        return {k: _fill(x) for k, x in v.items()}
    return v


def golden_scenario(path: str, name: str) -> List[dict]:
    steps, on = [], False
    for line in Path(path).read_text(encoding="utf-8").splitlines():
        if not line.strip():
            continue
        v = json.loads(line)
        if "scenario" in v:
            if on:
                break
            on = v["scenario"] == name
            continue
        if on:
            steps.append(v)
    return steps


def serve_golden(opts, out: Out) -> int:
    """a client-side replayer: plays one scenario's s2c lines as StruKture would, in order, to the clients that connect (client
    n is the n-th connection), waits for each c2s line, closes at each eof; skips the do and delivered lines"""
    steps = golden_scenario(opts.golden, opts.scenario or "")
    if not steps:
        out.say("golden", "no scenario %r in %s" % (opts.scenario, opts.golden), "error")
        return EXIT_ARGS
    listener = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    listener.bind(("127.0.0.1", DEFAULT_PORT if opts.port is None else opts.port))
    listener.listen(8)
    listener.settimeout(10.0)
    out.say("serve", "golden %s on 127.0.0.1:%d" % (opts.scenario, listener.getsockname()[1]), port=listener.getsockname()[1])
    conns: Dict[int, Tuple[socket.socket, LineSocket]] = {}

    def conn(n: int):
        while n not in conns:
            sock, _ = listener.accept()
            sock.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
            conns[len(conns) + 1] = (sock, LineSocket(sock))
        return conns[n]

    for step in steps:
        if "do" in step or "delivered" in step:
            continue
        n = int(step.get("client", 1))
        sock, ls = conn(n)
        if step.get("eof"):
            graceful_close(sock)                           # the lines before it arrive, then the close
            continue
        if step.get("dir") == "c2s":
            got = ls.get(10.0)
            if got is None or got[1] is None:
                out.say("golden", "client %d sent nothing for %s" % (n, step["msg"].get("type")), "error")
                return EXIT_CHECK
            continue
        try:
            sock.sendall(dumps(_fill(step["msg"])))
        except OSError:
            return EXIT_CHECK
    time.sleep(0.3)
    for sock, _ in conns.values():
        try:
            sock.close()
        except OSError:
            pass
    listener.close()
    return EXIT_OK


# ------------------------------------------------------------------------------------------------ --pair: the one-computer selector (protocol 14 rule 2)
STALL_MS = 250.0
MAX_CLOCK_ERR_MS = 50.0


class Selector:
    """which of the connections of one source SHOTZ follows: candidates are paired, their clock good, their last role line
    serving transport and a transport line within stallMs; a LIVE one that claims a term outranks one that does not, then
    the strictly highest epoch (a tie: none); none that claims: exactly one, else none; `off` only while it is the only
    paired connection. The epoch memory: a LIVE line that claims a term below the highest seen is not followable."""

    def __init__(self, clients: List["Client"], out: Out):
        self.clients, self.out = clients, out
        self.memory = 0
        self.followed: Optional[str] = None
        self.ever = False
        self.locates: List[dict] = []
        self.holds = 0
        self.said = False

    def stream(self, c: "Client") -> str:
        w = c.welcome
        return "strukture:%s:%d#%s.%s.%s.%s" % (c.host, c.port, w.get("computerId"), w.get("session"), c.role.get("epoch"), w.get("connection"))

    def candidate(self, c: "Client", now: float) -> bool:
        b = c.best(now)
        if c.closed or not c.welcome or b is None or b[1] * 500.0 > MAX_CLOCK_ERR_MS:
            return False
        if c.serves != "transport" or not c.transport:
            return False
        return (now - c.transport[-1][0]) * 1000.0 <= STALL_MS

    def pick(self, now: float) -> Tuple[Optional["Client"], str]:
        paired = [c for c in self.clients if c.welcome and not c.closed]
        for c in paired:
            r = c.role
            if r.get("role") == "live" and r.get("claimsTerm", True):
                self.memory = max(self.memory, int(r.get("epoch", 0)))
        if paired and all(c.role.get("role") == "off" for c in paired):
            self.memory = 0
        cands = [c for c in paired if self.candidate(c, now)]
        live = [c for c in cands if c.role.get("role") == "live" and int(c.role.get("epoch", 0)) >= self.memory]
        claim = [c for c in live if c.role.get("claimsTerm", True)]
        if claim:
            top = max(int(c.role.get("epoch", 0)) for c in claim)
            tops = [c for c in claim if int(c.role.get("epoch", 0)) == top]
            return (tops[0], "") if len(tops) == 1 else (None, "two LIVE computers claim epoch %d" % top)
        if live:
            return (live[0], "") if len(live) == 1 else (None, "two LIVE computers claim no term")
        off = [c for c in cands if c.role.get("role") == "off"]
        if off and len(paired) == 1:
            return off[0], ""
        if len([c for c in paired if c.role.get("role") == "off"]) > 1:
            return None, "two computers say BACKUP is off"
        return None, "no computer serves the playhead"

    def step(self, now: float) -> None:
        c, why = self.pick(now)
        s = self.stream(c) if c else None
        if s == self.followed and self.said:
            return
        self.said = True
        if s is None:
            self.holds += 1
            self.out.say("hold", "holds: %s" % why, "info", why=why)
        elif self.ever:
            self.locates.append({"onto": c.label, "stream": s, "wall": time.time(), "positionSec": (c.last_line or {}).get("positionSec")})
            self.out.say("locate", "locate onto %s (role %s, epoch %s) at %.3f s" % (c.label, c.role.get("role"), c.role.get("epoch"),
                                                                                     float((c.last_line or {}).get("positionSec") or 0)),
                         onto=c.label, epoch=c.role.get("epoch"), wall=time.time())
        else:
            self.out.say("follow", "follows %s (role %s, epoch %s)" % (c.label, c.role.get("role"), c.role.get("epoch")), onto=c.label)
        if s is not None:
            self.ever = True
        self.followed = s


def run_pair(opts, out: Out, token: str, hosts: List[str]) -> int:
    clients = []
    for i, hp in enumerate(hosts):
        host, _, port = hp.rpartition(":")
        if not host:
            host, port = hp, str(DEFAULT_PORT)
        try:
            p = int(port)
        except ValueError:
            out.say("args", "bad --pair address %r (host:port)" % hp, "error")
            return EXIT_ARGS
        cid = (opts.client_id or "shotz-fake-pair") + "-%d" % (i + 1)
        clients.append(Client(opts, out, token, host, p, cid, label="%s:%d" % (host, p)))
    for c in clients:
        try:
            c.start()
        except Refused as e:
            out.say("refused", "%s: %s" % (c.label, e.text), "error")
            return e.code
    sel = Selector(clients, out)
    begin = clock()
    end = begin + opts.seconds
    while clock() < end:
        for c in clients:
            if not c.closed:
                c.poll(0.0)
        # the first choice waits (1 s at most) for a playhead line of every computer: one heard first is no reason to follow it
        if clock() - begin >= 1.0 or all(c.first_playhead_at is not None for c in clients):
            sel.step(clock())
        time.sleep(0.005)
    for c in clients:
        c.bye()
    out.say("summary", "%d locate%s, %d hold%s" % (len(sel.locates), "" if len(sel.locates) == 1 else "s", sel.holds, "" if sel.holds == 1 else "s"),
            locates=sel.locates, holds=sel.holds)
    return EXIT_OK


# ------------------------------------------------------------------------------------------------ main
def parse_args(argv):
    p = argparse.ArgumentParser(description="A pretend SHOTZ (or, with --serve, a pretend StruKture) for StruKture's SHOTZ BRIDGE (protocol 1).")
    p.add_argument("--host", help="StruKture's address (default: this computer's shotz-bridge.json, else 127.0.0.1)")
    p.add_argument("--port", type=int, help="the SHOTZ BRIDGE port (default: shotz-bridge.json's, else %d; with --serve the port to listen on)" % DEFAULT_PORT)
    p.add_argument("--token", help="the SHOTZ BRIDGE token (else STRUKTURE_SHOTZ_TOKEN, shotz-bridge.json, or a prompt; --serve makes one when none)")
    p.add_argument("--client-id", help="this fake's clientId (default: shotz-fake-<computer>)")
    p.add_argument("--client-host", help=argparse.SUPPRESS)
    p.add_argument("--feed", action="store_true", help="ask to feed the SHOTZ plugin: status twice a second, a cut every 2 s through CAM 1-4")
    p.add_argument("--take-feed", action="store_true", help="take the feed from another SHOTZ (TAKE FEED; a real SHOTZ never gives it to a fake)")
    p.add_argument("--seconds", type=float, default=10.0, help="how long to run (default 10)")
    p.add_argument("--json", action="store_true", help="one JSON object per line")
    p.add_argument("--wrong-token", action="store_true", help="pair with a random token (StruKture must refuse it)")
    p.add_argument("--check", action="store_true", help="check the bridge against protocol 1's bounds (exit 1 if one fails)")
    p.add_argument("--pair", nargs=2, metavar="HOST:PORT", help="dial two StruKture computers (a BACKUP pair), run SHOTZ's one-computer selector and print each locate")
    s = p.add_argument_group("--serve: a pretend StruKture (two of them make a BACKUP pair; times are Unix seconds)")
    s.add_argument("--serve", action="store_true", help="listen as a pretend StruKture instead of connecting")
    s.add_argument("--designation", choices=["main", "backup"], help="BACKUP on: main starts LIVE, backup STANDBY (held, mirror); left out: BACKUP off")
    s.add_argument("--epoch", type=int, default=7, help="the BACKUP epoch (default 7)")
    s.add_argument("--computer-id", help="16 hex (default: random)")
    s.add_argument("--play-at", type=float, help="play the first song from 0 s at this Unix time (two processes given the same time agree)")
    s.add_argument("--handover-at", type=float, help="main holds at this time (standby, then mirror); backup goes LIVE 20 ms later at epoch + 1")
    s.add_argument("--crash-at", type=float, help="close every socket at this time, with no bye")
    s.add_argument("--live-at", type=float, help="with --switch-on: go LIVE at this time with cause enable, claiming no term")
    s.add_argument("--switch-on", action="store_true", help="start with BACKUP off and switch it on LIVE at --live-at")
    s.add_argument("--delay-ms", type=int, default=0, help="hold back every line but time replies this long (a congested path)")
    s.add_argument("--script", help="events relative to the start: play@0,pause@4,seek:30@5,stop@6,loop:10:20@7,wrap@8,rate:1.02@9,switch@10,fail@11,loaded@12,stale@13")
    s.add_argument("--golden", help="replay one scenario of this golden session (scripts/tests/shotz_bridge_session.jsonl) to the clients that connect")
    s.add_argument("--scenario", help="the --golden scenario's name")
    s.add_argument("--bind", help=argparse.SUPPRESS)
    s.add_argument("--nonce", help=argparse.SUPPRESS)
    s.add_argument("--host-name", help=argparse.SUPPRESS)
    s.add_argument("--slow-time-ms", type=int, default=0, help=argparse.SUPPRESS)
    opts = p.parse_args(argv)
    if opts.take_feed:
        opts.feed = True
    return opts


def main(argv=None) -> int:
    # UTF-8 out whatever the console or pipe says (a pipe on Windows is cp1252: an em dash would not go through)
    for stream in (sys.stdout, sys.stderr):
        try:
            stream.reconfigure(encoding="utf-8", errors="replace")
        except (AttributeError, ValueError):
            pass
    try:
        opts = parse_args(argv)
    except SystemExit as e:
        return EXIT_ARGS if e.code not in (0, None) else EXIT_OK
    if opts.seconds <= 0 or (opts.port is not None and not (0 <= opts.port <= 65535)):
        print("bad arguments: --seconds must be over 0 and --port a port", file=sys.stderr)
        return EXIT_ARGS
    out = Out(opts.json)
    if opts.serve:
        if opts.golden:
            return serve_golden(opts, out)
        token = normalize_token(opts.token or os.environ.get("STRUKTURE_SHOTZ_TOKEN", "") or random_token())
        if not is_token(token):
            out.say("token", "not a SHOTZ BRIDGE token", "error")
            return EXIT_ARGS
        return FakeStruKture(opts, out, token).run(opts.seconds)
    discovery = read_discovery()
    host = opts.host or "127.0.0.1"
    port = opts.port or (int(discovery["port"]) if discovery and not opts.host and discovery.get("running") and discovery.get("port") else DEFAULT_PORT)
    if not opts.pair:
        out.say("start", "SHOTZ BRIDGE fake %s connecting to %s:%d" % (EM, host, port), host=host, port=port)
    token, source = find_token(opts, discovery)
    if not token or not is_token(token):
        out.say("token", "no SHOTZ BRIDGE token: pass --token, set STRUKTURE_SHOTZ_TOKEN, or copy it from StruKture %s Settings %s SHOTZ BRIDGE" % (GT, GT), "error")
        return EXIT_ARGS
    out.say("token", "the token from %s (tokenId %s)" % (source, token_id(token)), source=source, tokenId=token_id(token))
    if opts.pair:
        return run_pair(opts, out, token, list(opts.pair))
    client_id = opts.client_id or ("shotz-fake-" + socket.gethostname().lower())[:200]
    c = Client(opts, out, token, host, port, client_id)
    try:
        code = c.run(opts.seconds)
    except Refused as e:
        out.say("refused", e.text, "error")
        return e.code
    except KeyboardInterrupt:
        c.bye("interrupted")
        code = EXIT_OK
    if code != EXIT_OK:
        return code
    out.say("summary", "%d transport lines, %d mirror lines, %d clock samples%s" % (len(c.transport), c.mirrors, len(c.samples),
                                                                                   ", fed the SHOTZ plugin" if c.feeder else ""))
    if not opts.check:
        return EXIT_OK
    results, report = c.checks()
    failed = False
    for name, passed, detail in results:
        mark = "ok  " if passed else ("--  " if passed is None else "FAIL")
        if passed is False:
            failed = True
        out.say("check", "%s %s%s" % (mark, name, (": " + detail) if detail else ""), "info" if passed is not False else "error",
                check=name, passed=passed, detail=detail)
    for line in report:
        out.say("report", line)
    return EXIT_CHECK if failed else EXIT_OK


if __name__ == "__main__":
    sys.exit(main())
