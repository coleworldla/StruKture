#!/usr/bin/env python3
"""backup_fake.py - a pretend StruKture for BACKUP STRUKTURE (backup protocol 1, StruKture 0.43.0).

It is the other computer of a BACKUP pair: run it beside one real StruKture to check the network, the pair token, the
heartbeats and the takeover rules with no second computer at all. As the MAIN it listens, pairs, goes LIVE and sends a
scripted transport; as the BACKUP it dials, pairs and follows. Fault cues make it die, freeze its page, go busy, lose its
show or its show network, say bye, stall its TCP, drop a path, forge or replay datagrams, or claim a newer term - each at
a chosen second - and it can hand the show over (TAKE OVER / RECLAIM) or refuse a hand-over.

    python backup_fake.py --discover
    python backup_fake.py --as main --token XXXX-XXXX-XXXX-XXXX-XXXX --play song_a:12 --show show-1 --seconds 30
    python backup_fake.py --as main --listen 127.0.0.1:47951 --udp-port 47960 --peer 127.0.0.1:47951/47959 --die-after 6
    python backup_fake.py --as backup --peer 192.168.1.20:47950/47959 --seconds 20 --json --check
    python backup_fake.py --as main --epoch 8 --reclaim-at 3 --seconds 8 --check

The token: --token, else the STRUKTURE_BACKUP_TOKEN environment variable. It is never printed. Python 3.8 or later,
standard library only. docs/BACKUP_PROTOCOL.md (beside this file in StruKture's Helpers/backup folder) is the protocol.

On one computer, StruKture and the fake need two UDP ports: give StruKture's Settings > BACKUP a Port, run the fake with
--udp-port on another, and point StruKture at it with Main's address 127.0.0.1:<the fake's TCP port> (the fake as the
MAIN), or the fake at StruKture with --peer (the fake as the BACKUP).

Exit codes: 0 ok; 1 a check failed (--check); 2 bad arguments, no token.
"""
from __future__ import annotations

import argparse
import base64
import hashlib
import hmac
import json
import os
import re
import secrets
import selectors
import socket
import sys
import time
from pathlib import Path

FAKE_VERSION = "backup_fake 1"
PROTOCOL = 1
DOMAIN = "strukture-backup-1"
DEFAULT_TCP = 47950
DEFAULT_UDP = 47959
APP_VERSION = "0.43.0"
APP_BUILD = "160"
TOKEN_ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"
PAGE_VERSIONS = {"sch": 9, "anv": 1, "ev": "strukture.eval.3", "lf": "strukture.lanes.1"}

# the native Limits (cpp/juce_app/src/backup/BackupTypes.h), in ms
LIMITS = {
    "heartbeat": 50, "beacon_unpaired": 1000, "beacon_paired": 1500, "ok": 250, "late": 1000, "quiet": 3000,
    "page_stall": 3000, "busy_grace": 10000, "show_lost": 3000, "link_down": 3000, "self_stall": 500,
    "start_grace": 5000, "arm": 10000, "main_heard": 2000, "witness_recent": 3000, "witness_window": 60000,
    "boot_window": 5000, "handover_lead": 300, "ack_timeout": 250, "promote_after": 20, "verify_after": 3000,
    "handover_tolerance": 20, "time_ping": 2000, "part_chars": 48 * 1024, "chunk": 48 * 1024,
}


# ================================================================================================ the wire (pure)
# The same bytes as cpp/juce_app/src/backup/BackupWire.cpp: every HMAC is HMAC-SHA256 over UTF-8, keyed with the key's
# ASCII bytes (the normalised token, or the 64 hex of the session key), every message starting "strukture-backup-1|".

def normalize_token(text: str) -> str:
    out = []
    for ch in (text or "").upper():
        if ch in "- _":
            continue
        out.append("0" if ch == "O" else "1" if ch in "IL" else ch)
    return "".join(out)


def is_token(norm: str) -> bool:
    return len(norm) == 20 and all(c in TOKEN_ALPHABET for c in norm)


def format_token(norm: str) -> str:
    return "-".join(norm[i:i + 4] for i in range(0, 20, 4))


def hmac_hex(key: str, message: str) -> str:
    return hmac.new(key.encode("utf-8"), message.encode("utf-8"), hashlib.sha256).hexdigest()


def token_id(norm: str) -> str:
    return hmac_hex(norm, DOMAIN + "|id")[:8]


def client_proof(norm: str, cid: str, sid: str, nonce: str, client_nonce: str) -> str:
    return hmac_hex(norm, "%s|client|%s|%s|%s|%s" % (DOMAIN, cid, sid, nonce, client_nonce))


def server_proof(norm: str, sid: str, cid: str, client_nonce: str, nonce: str) -> str:
    return hmac_hex(norm, "%s|server|%s|%s|%s|%s" % (DOMAIN, sid, cid, client_nonce, nonce))


def session_key(norm: str, session: str, client_nonce: str, nonce: str) -> str:
    return hmac_hex(norm, "%s|session|%s|%s|%s" % (DOMAIN, session, client_nonce, nonce))


def dumps(obj) -> str:
    return json.dumps(obj, separators=(",", ":"), ensure_ascii=False)


TAIL = re.compile(r',"m":"([0-9a-f]{16})"\}$')


def seal(key: str, channel: str, text: str) -> str:
    """text (a JSON object) with its last '}' replaced by ,"m":"<16 hex>"} - the MAC over the text without it"""
    mac = hmac_hex(key, "%s|%s|%s" % (DOMAIN, channel, text))[:16]
    return text[:-1] + ',"m":"' + mac + '"}'


def open_sealed(key: str, channel: str, sealed: str):
    """the text as it was MAC'd, or None (no tail, or a MAC that does not match)"""
    m = TAIL.search(sealed)
    if not m or len(sealed) < 26:
        return None
    text = sealed[:m.start()] + "}"
    want = hmac_hex(key, "%s|%s|%s" % (DOMAIN, channel, text))[:16]
    return text if hmac.compare_digest(want, m.group(1)) else None


def with_session(obj: dict, sid: str, seq: int) -> str:
    d = dict(obj)
    d["sid"] = sid
    d["s"] = seq
    return dumps(d)


class ReplayWindow:
    """one per session across every path: fresh once, a replay never again, below the window never"""

    def __init__(self, width: int = 128):
        self.width = width
        self.highest = -1
        self.seen = set()

    def accept(self, seq: int) -> str:
        if seq < 0:
            return "old"
        if self.highest < 0 or seq > self.highest:
            self.highest = seq
            self.seen = {s for s in self.seen if s > seq - self.width}
            self.seen.add(seq)
            return "fresh"
        if self.highest - seq >= self.width:
            return "old"
        if seq in self.seen:
            return "replay"
        self.seen.add(seq)
        return "fresh"


def term(e: int) -> int:
    return e >> 1


def holder(e: int) -> str:
    return "MAIN" if e & 1 else "BACKUP"


def next_epoch(known: int, who: str) -> int:
    return ((term(known) + 1) << 1) | (1 if who == "MAIN" else 0)


def compare_versions(mine: dict, peer: dict):
    """D12: (compat, why) - refused for protocol / schema / analysis / evaluator / lanes, warn for version / build"""
    if mine.get("proto") != peer.get("proto"):
        return "refused", "proto"
    keys = ("sch", "anv", "ev", "lf")
    if any(mine.get(k) is None for k in keys) or any(peer.get(k) is None for k in keys):
        return "unknown", ""
    for k in keys:
        if mine[k] != peer[k]:
            return "refused", k
    if mine.get("ver") != peer.get("ver"):
        return "warn", "ver"
    if mine.get("build") != peer.get("build"):
        return "warn", "build"
    return "same", ""


def cut_utf8(text: str, max_bytes: int):
    """the text's UTF-8 in pieces of at most max_bytes, each a whole run of code points"""
    data = text.encode("utf-8")
    out, at = [], 0
    while at < len(data):
        end = min(len(data), at + max(4, max_bytes))
        while end < len(data) and end > at + 1 and (data[end] & 0xC0) == 0x80:
            end -= 1
        out.append(data[at:end].decode("utf-8"))
        at = end
    return out


# ================================================================================================ the rules (pure)
# A reference of the native decisions (cpp/juce_app/src/backup/BackupLiveness.cpp): scripts/tests/test_backup_fake.py
# runs the native tables against these. Times are seconds, limits ms.

def step_watch(now, mem, *, last_live_at, last_tcp_at=-1e9, stall_floor=-1e9, session_at=-1e9, armed_at=-1e9,
               armed=True, peer_was_live=True, veto="", hb=None, limits=LIMITS):
    """one step of the STANDBY's watch: (watch, cause, quiet_ms, due). mem is a dict kept between steps."""
    hb = hb or {}
    fresh = bool(hb) and (now - hb["rx"]) * 1000 < limits["ok"]
    if hb:
        if hb.get("show"):
            mem["show_lost_at"] = -1
            if hb.get("playing"):
                mem["last_playing_at"] = max(mem.get("last_playing_at", -1e9), hb["rx"])
        elif mem.get("show_lost_at", -1) < 0:
            mem["show_lost_at"] = hb["rx"]
        if armed and hb.get("sn") == 1:
            mem["sn_seen"] = True
        if hb.get("sn") == 0 and mem.get("sn_seen"):
            if mem.get("link_down_at", -1) < 0:
                mem["link_down_at"] = hb["rx"]
        elif hb.get("sn") != 0:
            mem["link_down_at"] = -1
    if mem.get("latched"):
        return "due", "quiet", mem.get("last_ms", 0), True
    page_age = hb.get("age", 0) + ((now - hb["rx"]) * 1000 if hb else 0)
    busy_for = hb.get("bzs", 0) + page_age
    not_busy = not hb.get("bz") or busy_for >= limits["busy_grace"]
    cands = []
    if fresh and (hb.get("playing") or hb.get("streaming")) and not_busy:
        cands.append(("page", page_age, limits["page_stall"]))
    sla = mem.get("show_lost_at", -1)
    if fresh and not hb.get("show") and not_busy and sla >= 0 and mem.get("last_playing_at", -1e9) >= sla - 5:
        cands.append(("showLost", (now - sla) * 1000, limits["show_lost"]))
    if fresh and mem.get("sn_seen") and hb.get("sn") == 0 and mem.get("link_down_at", -1) >= 0:
        cands.append(("link", (now - mem["link_down_at"]) * 1000, limits["link_down"]))
    floor = max(last_live_at, last_tcp_at, stall_floor, armed_at + limits["start_grace"] / 1000,
                session_at + limits["start_grace"] / 1000)
    cands.append(("quiet", max(0.0, (now - floor) * 1000), limits["quiet"]))
    cause, ms, limit = cands[0]
    for c in cands:
        if c[1] > ms:
            cause, ms, limit = c
    due = False
    if ms < limits["ok"]:
        watch = "ok"
    elif ms < limits["late"]:
        watch = "late"
    elif ms < limit:
        watch = "quiet"
    else:
        grace = now < max(session_at, armed_at) + limits["start_grace"] / 1000
        if not peer_was_live or not armed:
            watch = "unarmed"
        elif cause == "quiet" and veto:
            watch = "vetoed"
        elif grace:
            watch = "quiet"
        else:
            watch, due = "due", True
            mem["latched"] = True
    mem["last_ms"] = ms
    return watch, cause, ms, due


def witness_veto(now, quiet_began_at, heard, peer_addresses, *, peer_unknown_session_at=-1e9, path_adapters=(),
                 adapters_up=(), category_now=None, category_at_arm=None, limits=LIMITS):
    """main-heard, adapter-down, public, deaf (X17: never the MAIN's own addresses, its beacon or a StruKture's own DJ Link
    keep-alive, kind "djlink-strukture"); "" when none.
    heard: [(kind, address, last_at)]; path_adapters / adapters_up: [(ip, name)]"""
    if (now - peer_unknown_session_at) * 1000 <= limits["main_heard"]:
        return "main-heard"
    for kind, address, at in heard:
        if address in peer_addresses and (now - at) * 1000 <= limits["main_heard"]:
            return "main-heard"
    if path_adapters:
        up = any(ip == uip or (name and name == uname) for ip, name in path_adapters for uip, uname in adapters_up)
        if not up:
            return "adapter-down"
    for ip, cat in (category_now or {}).items():
        if cat == "public" and (category_at_arm or {}).get(ip) != "public":
            return "public"
    before = recent = False
    for kind, address, at in heard:
        if kind in ("beacon", "djlink-strukture") or address in peer_addresses:
            continue
        if at >= quiet_began_at - limits["witness_window"] / 1000:
            before = True
        if (now - at) * 1000 <= limits["witness_recent"]:
            recent = True
    return "deaf" if before and not recent else ""


def decide_boot(*, self_des, window_over=False, heard_live=False, heard_live_epoch=0, heard_beacon_live=False,
                heard_other=False, last_exit="first", last_role="off", bye_armed=False, peer_armed=False, epoch=0,
                live_in_term=False, public=False):
    """the boot rows of 1.4.16: (decided, role, epoch). live_in_term: backup.json liveEpoch == epoch; public: a path
    adapter is on Public now (never a hold of its own: only why an AMBIGUOUS one may not hear the BACKUP)"""
    if heard_live or heard_beacon_live:
        return True, "standby", max(epoch, heard_live_epoch) if heard_live else epoch
    if heard_other:
        if self_des == "MAIN":
            return True, "live", next_epoch(epoch, "MAIN")
        return True, "standby", epoch
    if not window_over:
        return False, "boot", epoch
    if self_des == "BACKUP":
        return True, "standby", epoch
    unclean = last_exit.startswith("unclean")
    exit_ok = last_exit == "first" or (last_exit == "clean" and last_role != "standby" and not bye_armed) \
        or (unclean and not peer_armed)
    # [N-B] the stored term is the MAIN's, or this MAIN ran the show in it (liveEpoch: a settled term, kept through BACKUP
    # off); [N-C] a Public network alone holds nothing - only the rows where the BACKUP may be LIVE do
    term_ok = epoch == 0 or holder(epoch) == "MAIN" or live_in_term
    if exit_ok and term_ok:
        return True, "live", epoch if epoch else 1
    return True, "ambiguous", epoch


class ArmClock:
    """armed after arm ms of IN SYNC without a break; a break after arming does not disarm"""

    def __init__(self, limits=LIMITS):
        self.limits = limits
        self.armed = False
        self.since = -1.0

    def step(self, in_sync: bool, now: float) -> bool:
        if not in_sync:
            self.since = -1.0
            return False
        if self.since < 0:
            self.since = now
        if self.armed or (now - self.since) * 1000 + 1e-6 < self.limits["arm"]:
            return False
        self.armed = True
        return True


def handover_fallback_due(demoted_at: float, now: float, heard_new_live: bool, limits=LIMITS) -> bool:
    return not heard_new_live and demoted_at > 0 and (now - demoted_at) * 1000 >= limits["verify_after"]


# ================================================================================================ the peer (network)

def mono() -> float:
    return time.monotonic()


def host_port(text: str, default: int):
    if ":" in text:
        h, p = text.rsplit(":", 1)
        return h, int(p)
    return text, default


class Peer:
    """one pretend StruKture: the beacon, the pairing (as the MAIN's server or the BACKUP's client), the session, the
    heartbeats, the epochs, a scripted transport, the fault cues and the hand-over"""

    def __init__(self, args, out):
        self.a = args
        self.out = out
        self.norm = normalize_token(args.token)
        self.tok = token_id(self.norm)
        self.des = "MAIN" if args.as_ == "main" else "BACKUP"
        self.peer_id = args.peer_id or secrets.token_hex(8)
        self.known = args.epoch
        self.role = "boot"
        self.t0 = mono()
        self.sel = selectors.DefaultSelector()
        self.udp = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        self.udp.setsockopt(socket.SOL_SOCKET, socket.SO_BROADCAST, 1)
        self.udp.bind(("0.0.0.0", args.udp_port))
        self.udp.setblocking(False)
        if hasattr(socket, "SIO_UDP_CONNRESET"):
            try:
                self.udp.ioctl(socket.SIO_UDP_CONNRESET, False)
            except OSError:
                pass
        self.sel.register(self.udp, selectors.EVENT_READ, "udp")
        self.listener = None
        self.tcp_port = 0
        if self.des == "MAIN":
            lh, lp = host_port(args.listen, DEFAULT_TCP)
            self.listener = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
            self.listener.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            self.listener.bind((lh, lp))
            self.listener.listen(4)
            self.listener.setblocking(False)
            self.tcp_port = self.listener.getsockname()[1]
            self.sel.register(self.listener, selectors.EVENT_READ, "listen")
        # the peer, as --peer says or the session learns
        self.peer_host, self.peer_tcp, self.peer_udp = None, None, None
        if args.peer:
            hp, _, up = args.peer.partition("/")
            self.peer_host, self.peer_tcp = host_port(hp, DEFAULT_TCP)
            self.peer_udp = int(up) if up else DEFAULT_UDP
        self.conn = None              # the TCP connection (one)
        self.rx = b""
        self.tx = b""
        self.stage = None             # server: hello, proof, up; client: challenge, welcome, up
        self.cn = self.nonce = self.server_peer = ""
        self.session, self.key = "", ""
        self.s_out = self.s_in = 0
        self.dg_seq = 0
        self.window = ReplayWindow()
        self.offset = 0.0             # peer mono - this mono
        self.clock_samples = []
        self.peer_live_at = -1e9
        self.peer_heard_at = -1e9
        self.peer_role, self.peer_epoch = "", 0
        self.peer_host_name = ""
        self.peer_tp = None
        self.next_hb = 0.0
        self.next_beacon = 0.0
        self.next_time = 0.0
        self.next_dial = 0.0
        self.handover = None
        self.sent_old = []            # datagrams kept for --replay
        self.summary = {"roles": [], "epochs": [], "takeovers": 0, "paired": False, "rejected": 0, "drift_ms": None,
                        "handover": None}
        self.dead = False
        self.byed = False
        self.edit_n = 0
        self.offer = {}               # (song, rel) -> path, sha
        self.manifest = None
        self.parts = {}               # key -> text (--push-project)
        self.next_edit = None
        self.load_project()
        self.load_offer()
        self.set_role("boot", "start")

    # ---- output --------------------------------------------------------------------------------------------------
    def say(self, what: str, **fields):
        t = round(mono() - self.t0, 3)
        if self.a.json:
            fields.update({"t": t, "event": what})
            self.out.write(dumps(fields) + "\n")
        else:
            extra = " ".join("%s=%s" % (k, v) for k, v in fields.items())
            self.out.write("%7.3f %s %s\n" % (t, what, extra))
        self.out.flush()

    def set_role(self, role: str, cause: str):
        if role == self.role and cause != "start":
            return
        self.role = role
        self.summary["roles"].append(role)
        self.summary["epochs"].append(self.known)
        self.say("role", role=role, epoch=self.known, cause=cause)
        self.next_hb = 0.0
        if self.key:
            self.send_line({"t": "role", "e": self.known, "r": role, "cause": cause})
            if role == "live":
                self.publish(None, False)
                if self.manifest:
                    self.send_line(self.manifest)

    def elapsed(self) -> float:
        return mono() - self.t0

    def after(self, cue) -> bool:
        return cue is not None and self.elapsed() >= cue

    # ---- TCP ---------------------------------------------------------------------------------------------------------
    def send_plain(self, obj):
        self.tx += (dumps(obj) + "\n").encode("utf-8")

    def send_line(self, obj):
        if not self.key or self.conn is None:
            return
        self.s_out += 1
        text = with_session(obj, self.session, self.s_out)
        key = self.key if not self.a.forge else "0" * 64
        self.tx += (seal(key, "tcp", text) + "\n").encode("utf-8")

    def close_conn(self, why: str):
        if self.conn is not None:
            try:
                self.sel.unregister(self.conn)
            except (KeyError, ValueError):
                pass
            try:
                self.conn.close()
            except OSError:
                pass
            self.say("closed", why=why)
        self.conn = None
        self.rx = self.tx = b""
        self.stage = None
        self.next_dial = mono() + 1.0

    def adopt(self, sock):
        sock.setblocking(False)
        self.conn = sock
        self.rx = self.tx = b""
        self.sel.register(sock, selectors.EVENT_READ, "tcp")

    def dial(self):
        if self.peer_host is None or self.conn is not None or mono() < self.next_dial:
            return
        self.next_dial = mono() + 2.0
        try:
            s = socket.create_connection((self.peer_host, self.peer_tcp), timeout=1.0)
        except OSError:
            return
        self.adopt(s)
        self.cn = secrets.token_hex(8)
        self.stage = "challenge"
        hello = self.hello_fields("hello")
        hello.update({"tok": self.tok if not self.a.forge else "00000000", "cn": self.cn})
        self.send_plain(hello)

    def hello_fields(self, t):
        vers = {"proto": PROTOCOL, "ver": self.a.version, "build": APP_BUILD, **PAGE_VERSIONS}
        if self.a.schema is not None:
            vers["sch"] = self.a.schema
        return {"v": 1, "t": t, "peer": self.peer_id, "host": "BACKUP-FAKE" if self.des == "BACKUP" else "MAIN-FAKE",
                "des": self.des, "tcp": self.tcp_port or DEFAULT_TCP, "udp": self.udp.getsockname()[1],
                "addr": [["127.0.0.1", 8]], "vers": vers, "e": self.known, "r": self.role}

    def on_tcp_readable(self):
        try:
            data = self.conn.recv(65536)
        except BlockingIOError:
            return
        except OSError:
            self.close_conn("error")
            return
        if not data:
            self.close_conn("peer closed")
            return
        if self.after(self.a.stall_tcp_after):
            return                                          # stalled: nothing read
        self.rx += data
        while b"\n" in self.rx and self.conn is not None:
            line, self.rx = self.rx.split(b"\n", 1)
            text = line.decode("utf-8", "replace").strip()
            if text:
                self.on_line(text)

    def on_line(self, text: str):
        if self.stage == "up":
            if TAIL.search(text):
                body = open_sealed(self.key, "tcp", text)
                if body is None:
                    self.summary["rejected"] += 1
                    self.close_conn("bad MAC")
                    return
                msg = json.loads(body)
                if msg.get("sid") != self.session or msg.get("s") != self.s_in + 1:
                    self.close_conn("sequence")
                    return
                self.s_in += 1
                self.on_session(msg)
            else:
                msg = json.loads(text)
                if msg.get("t") == "fd":
                    return
                self.close_conn("no MAC")
            return
        msg = json.loads(text)
        t = msg.get("t")
        if t == "error":
            self.say("refused", code=msg.get("code"), message=msg.get("message"))
            self.close_conn("refused " + str(msg.get("code")))
            return
        if self.stage == "hello" and t == "hello":
            if msg.get("tok") != self.tok:
                self.send_plain({"v": 1, "t": "error", "code": "auth", "message": "the pair tokens differ", "fatal": True})
                return
            if msg.get("des") == self.des:
                self.send_plain({"v": 1, "t": "error", "code": "designation", "message": "two " + self.des, "fatal": True})
                return
            self.hello = msg
            self.cn = msg.get("cn", "")
            self.nonce = secrets.token_hex(8)
            self.stage = "proof"
            self.send_plain({"v": 1, "t": "challenge", "n": self.nonce, "peer": self.peer_id})
        elif self.stage == "proof" and t == "proof":
            want = client_proof(self.norm, self.hello["peer"], self.peer_id, self.nonce, self.cn)
            if not hmac.compare_digest(want, msg.get("p", "")):
                self.send_plain({"v": 1, "t": "error", "code": "auth", "message": "wrong proof", "fatal": True})
                return
            session = secrets.token_hex(4)
            now = mono()
            welcome = self.hello_fields("welcome")
            welcome.update({"sp": server_proof(self.norm, self.peer_id, self.hello["peer"], self.cn, self.nonce),
                            "session": session, "show": self.show_now(), "rev": self.a.rev, "t0": msg.get("t0"),
                            "rxMono": now, "txMono": now})
            self.send_plain(welcome)
            self.session_up(session, session_key(self.norm, session, self.cn, self.nonce), self.hello)
        elif self.stage == "challenge" and t == "challenge":
            self.nonce, self.server_peer = msg.get("n", ""), msg.get("peer", "")
            self.t_proof = mono()
            self.stage = "welcome"
            self.send_plain({"v": 1, "t": "proof", "p": client_proof(self.norm, self.peer_id, self.server_peer, self.nonce, self.cn),
                             "t0": self.t_proof})
        elif self.stage == "welcome" and t == "welcome":
            if msg.get("sp") != server_proof(self.norm, self.server_peer, self.peer_id, self.cn, self.nonce):
                self.say("refused", code="server-proof")
                self.close_conn("server proof")
                return
            now = mono()
            rtt = (now - self.t_proof) - (msg["txMono"] - msg["rxMono"])
            self.clock_samples = [(rtt, ((msg["rxMono"] - self.t_proof) + (msg["txMono"] - now)) / 2)]
            self.offset = self.clock_samples[0][1]
            self.session_up(msg["session"], session_key(self.norm, msg["session"], self.cn, self.nonce), msg)

    def session_up(self, session, key, peer_msg):
        self.session, self.key = session, key
        self.stage = "up"
        self.s_out = self.s_in = 0
        self.dg_seq = 0
        self.window = ReplayWindow()
        self.peer_host_name = peer_msg.get("host", "")
        self.peer_udp = peer_msg.get("udp") or self.peer_udp
        if self.peer_host is None:
            self.peer_host = self.conn.getpeername()[0]
        self.summary["paired"] = True
        self.say("paired", host=self.peer_host_name, designation=peer_msg.get("des"), role=peer_msg.get("r"), epoch=peer_msg.get("e"))
        self.on_role_word(int(peer_msg.get("e", 0)), peer_msg.get("r", ""), "hello", bool(peer_msg.get("so")))
        vers = {"t": "versions", "proto": PROTOCOL, "ver": self.a.version, "build": APP_BUILD, **PAGE_VERSIONS}
        if self.a.schema is not None:
            vers["sch"] = self.a.schema
        self.send_line(vers)
        self.send_line({"t": "role", "e": self.known, "r": self.role, "cause": "pair"})
        self.next_time = 0.0
        self.next_hb = 0.0

    def on_role_word(self, e: int, r: str, via: str, so: bool = False):
        """an authenticated word on the peer's role: epochs fence (1.4.8); [N-A] the LIVE of a computer switched on mid-show
        (`so`) claims no term - it fences nothing, and it stands down itself when it hears this one LIVE"""
        if e > self.known:
            self.known = e
            if r == "live" and not so and holder(e) != self.des and self.role == "live":
                self.set_role("standby", "fenced")
        if r == "live" and (e >= self.known or so):
            self.peer_live_at = mono()
        if self.role == "boot":
            if r == "live" and (e >= self.known or so):
                self.set_role("standby", "boot")
            elif r in ("standby", "boot", "ambiguous") and self.des == "MAIN":
                self.known = next_epoch(self.known, "MAIN")
                self.set_role("live", "boot")

    def on_session(self, msg):
        t = msg.get("t")
        now = mono()
        if t == "time":
            self.send_line({"t": "timeReply", "t0": msg.get("t0"), "rxMono": now, "txMono": mono()})
        elif t == "timeReply":
            rtt = (now - msg["t0"]) - (msg["txMono"] - msg["rxMono"])
            self.clock_samples = (self.clock_samples + [(rtt, ((msg["rxMono"] - msg["t0"]) + (msg["txMono"] - now)) / 2)])[-8:]
            self.offset = min(self.clock_samples)[1]
            self.send_line({"t": "clock", "offsetMs": self.offset * 1000, "rttMs": min(self.clock_samples)[0] * 1000})
        elif t == "clock":
            self.offset = -msg.get("offsetMs", 0) / 1000.0
        elif t in ("role", "takeover"):
            self.on_role_word(int(msg.get("e", 0)), msg.get("r", "live" if t == "takeover" else ""), t, bool(msg.get("so")))
        elif t == "handover":
            self.on_handover(msg)
        elif t == "handoverAck":
            h = self.handover
            if not h or h.get("side") != "promote" or msg.get("e") != h["e"]:
                return
            if not msg.get("ok"):
                self.say("handover-refused", reason=msg.get("reason"))
                self.summary["handover"] = "refused:" + str(msg.get("reason"))
                self.handover = None
                return
            h["acked"] = True
            self.say("handover-acked", e=h["e"], engPos=msg.get("engPos"), songId=msg.get("songId"))
        elif t == "handoverAbort":
            if self.handover and self.handover.get("side") == "demote":
                self.say("handover-aborted")
                self.handover = None
        elif t == "bye":
            self.say("bye", reason=msg.get("reason"))
        elif t == "request":
            kind = msg.get("kind")
            if kind == "parts":
                self.publish(list(msg.get("keys") or []))
            elif kind == "full":
                self.publish(None, True)
            elif kind == "manifest" and self.manifest:
                self.send_line(self.manifest)
        elif t == "have":
            have = msg.get("parts") or {}
            same_show = msg.get("show") == self.show_now()
            keys = [k for k, text in self.parts.items() if not same_show or have.get(k) != self.part_hash(text)]
            self.publish(keys, not same_show)
            if self.manifest and self.role == "live":
                self.send_line(self.manifest)
        elif t == "fileGet":
            self.serve(msg)
        elif t == "applied":
            self.say("applied", parts=len(msg.get("parts") or []))

    def on_handover(self, msg):
        reason = ""
        lead = msg.get("atPeerMono", 0) - mono()
        if self.a.refuse_handover:
            reason = self.a.refuse_handover
        elif self.role != "live":
            reason = "not-live"
        elif msg.get("e", 0) <= self.known:
            reason = "stale"
        elif not 0.1 <= lead <= 1.0:
            reason = "clock"
        if reason:
            self.send_line({"t": "handoverAck", "e": msg.get("e"), "ok": False, "reason": reason})
            return
        self.send_line({"t": "handoverAck", "e": msg.get("e"), "ok": True, "engPos": self.position(msg["atPeerMono"]), "songId": self.song()})
        self.handover = {"side": "demote", "e": msg["e"], "at": msg["atPeerMono"]}
        self.say("handover-scheduled", side="demote", e=msg["e"])

    # ---- the copy (--push-project) and the files (--offer-dir), as the LIVE computer ------------------------------------
    def load_project(self):
        if not self.a.push_project:
            return
        data = json.loads(Path(self.a.push_project).read_text(encoding="utf-8"))
        # one part a song's work and one a project-wide key (StruKture's page cuts finer; the wire is the same)
        for k, v in data.items():
            if k in ("layouts", "activeSongId", "savedAt"):
                continue
            if k == "songs" and isinstance(v, list):
                for s in v:
                    self.parts["song:%s" % (s.get("id", "?") if isinstance(s, dict) else "?")] = dumps(s)
            else:
                self.parts[k] = dumps(v)
        if self.a.edit_every:
            self.next_edit = self.a.edit_every

    @staticmethod
    def part_hash(text: str) -> str:
        return hashlib.sha256(text.encode("utf-8")).hexdigest()[:16]

    def publish(self, keys=None, full=False):
        if not self.parts or not self.key or self.role != "live":
            return
        table = {k: self.part_hash(t) for k, t in self.parts.items()}
        for k in (list(self.parts) if keys is None else keys):
            text = self.parts.get(k)
            if text is None:
                continue
            pieces = cut_utf8(text, LIMITS["part_chars"])
            self.send_line({"t": "partBegin", "show": self.show_now(), "rev": self.a.rev, "key": k, "hash": table[k],
                            "bytes": len(text.encode("utf-8")), "n": len(pieces)})
            for i, piece in enumerate(pieces):
                self.send_line({"t": "partData", "key": k, "rev": self.a.rev, "i": i, "data": piece})
            self.send_line({"t": "partEnd", "key": k, "rev": self.a.rev, "hash": table[k], "full": full})
        self.send_line({"t": "table", "show": self.show_now(), "rev": self.a.rev, "hashes": table})
        self.say("published", parts=len(self.parts) if keys is None else len(keys), rev=self.a.rev)

    def edit(self):
        """--edit-every: one part changes, the revision moves on, only that part goes again"""
        if not self.parts:
            return
        k = sorted(self.parts)[0]
        try:
            v = json.loads(self.parts[k])
        except ValueError:
            return
        self.edit_n += 1
        if isinstance(v, dict):
            v["_edit"] = self.edit_n
        else:
            v = {"value": v, "_edit": self.edit_n}
        self.parts[k] = dumps(v)
        self.a.rev += 1
        self.publish([k])

    def load_offer(self):
        if not self.a.offer_dir:
            return
        root = Path(self.a.offer_dir)
        files = []
        for p in sorted(root.rglob("*")):
            if not p.is_file():
                continue
            rel = p.relative_to(root).as_posix()
            sha = hashlib.sha256(p.read_bytes()).hexdigest()
            self.offer[("fake-song", rel)] = (p, sha)
            kind = "analysis" if rel.endswith("analysis.json") else "stem" if rel.startswith("Stems/") else "audio"
            files.append({"kind": kind, "rel": rel, "size": p.stat().st_size, "sha256": sha})
        self.manifest = {"t": "manifest", "show": self.a.show, "songs": [{"id": "fake-song", "sha": "", "title": "Fake song", "files": files}]}

    def serve(self, msg):
        """fileGet: only an offered file, by its hash; the chunks carry no MAC (the hash at the end is what counts)"""
        hit = self.offer.get((msg.get("songId"), msg.get("rel")))
        if not hit or hit[1] != msg.get("sha256"):
            self.send_line({"t": "fileErr", "id": msg.get("id"), "reason": "not-offered"})
            return
        data = hit[0].read_bytes()
        self.send_line({"t": "fileBegin", "id": msg.get("id"), "size": len(data), "sha256": hit[1]})
        for i, at in enumerate(range(0, len(data), LIMITS["chunk"])):
            chunk = base64.b64encode(data[at:at + LIMITS["chunk"]]).decode("ascii")
            self.tx += (dumps({"t": "fd", "id": msg.get("id"), "i": i, "data": chunk}) + "\n").encode("utf-8")
        self.send_line({"t": "fileEnd", "id": msg.get("id"), "sha256": hit[1]})
        self.say("served", rel=msg.get("rel"), bytes=len(data))

    # ---- UDP -----------------------------------------------------------------------------------------------------------
    def send_datagram(self, obj, keep=True):
        """one datagram a path, as the native peer sends them: each its own sequence (the receiver keeps one window for
        every path, so a copy would be a replay) and, for a heartbeat, `pa` = the address this copy goes to"""
        if not self.key or not self.peer_udp or self.peer_host is None:
            return
        key = self.key if not self.a.forge else "0" * 64
        for path in self.paths():
            self.dg_seq += 1
            body = dict(obj)
            if body.get("t") == "hb":
                body["pa"] = path
            data = seal(key, "udp", with_session(body, self.session, self.dg_seq)).encode("utf-8")
            if keep:
                self.sent_old = (self.sent_old + [data])[-64:]
            if self.a.drop_path and path == self.a.drop_path and self.after(self.a.after):
                continue
            try:
                self.udp.sendto(data, (path, self.peer_udp))
            except OSError:
                pass

    def paths(self):
        return self.a.paths.split(",") if self.a.paths else [self.peer_host]

    def on_udp(self):
        for _ in range(256):
            try:
                data, addr = self.udp.recvfrom(4096)
            except (BlockingIOError, ConnectionResetError):
                return
            except OSError:
                return
            try:
                text = data.decode("utf-8")
                msg = json.loads(text)
            except (UnicodeDecodeError, ValueError):
                self.summary["rejected"] += 1
                continue
            t = msg.get("t")
            if t == "beacon":
                if msg.get("peer") != self.peer_id:
                    self.on_beacon(msg, addr[0])
                continue
            if t not in ("hb", "bye") or not self.key or msg.get("sid") != self.session:
                self.summary["rejected"] += 1
                continue
            body = open_sealed(self.key, "udp", text)
            if body is None or self.window.accept(int(msg.get("s", -1))) != "fresh":
                self.summary["rejected"] += 1
                continue
            if t == "hb":
                self.on_hb(msg)
            else:
                self.say("bye", reason=msg.get("reason"), wasLive=msg.get("wasLive"))
                if msg.get("reason") == "quit" and msg.get("wasLive") and self.role == "standby":
                    self.take_over("bye")

    def on_beacon(self, msg, addr):
        if self.a.discover:
            self.say("beacon", host=msg.get("host"), designation=msg.get("des"), role=msg.get("role"), tok=msg.get("tok"),
                     same_token=msg.get("tok") == self.tok, tcp=msg.get("tcp"), udp=msg.get("udp"), address=addr,
                     version=msg.get("ver"), build=msg.get("build"))
            return
        if self.des == "BACKUP" and self.peer_host is None and msg.get("tok") == self.tok and msg.get("des") == "MAIN":
            self.peer_host, self.peer_tcp, self.peer_udp = addr, msg.get("tcp"), msg.get("udp")
            self.say("found", host=msg.get("host"), address=addr)
        # 1.4.16: at boot, the other computer's beacon (this token) saying LIVE keeps this one STANDBY - a MAIN that comes
        # back while the BACKUP holds the show stands by however long the BACKUP's dial takes (the veto direction)
        if self.role == "boot" and msg.get("tok") == self.tok and msg.get("des") != self.des and msg.get("role") == "live":
            self.set_role("standby", "boot")

    def on_hb(self, msg):
        self.peer_heard_at = mono()
        self.peer_role, self.peer_epoch = msg.get("r", ""), int(msg.get("e", 0))
        self.on_role_word(self.peer_epoch, self.peer_role, "hb", bool(msg.get("so")))
        if self.handover and self.handover.get("side") == "demote" and self.handover.get("demoted") \
                and self.peer_role == "live" and self.peer_epoch == self.handover["e"]:
            self.say("handover-done", side="demote", e=self.peer_epoch)
            self.summary["handover"] = "done"
            self.handover = None
        tp = msg.get("tp")
        if tp and self.role != "live":
            self.peer_tp = (tp, mono())
            mine = self.position(mono())
            heard = tp["p"] + (mono() - (tp["at"] - self.offset)) * tp["r"] * (1 if tp["pl"] else 0)
            self.summary["drift_ms"] = round((mine - heard) * 1000, 1) if self.a.play else None

    # ---- the transport and the page -------------------------------------------------------------------------------------
    def song(self):
        return self.a.play.split(":")[0] if self.a.play else ""

    def position(self, at):
        if not self.a.play:
            return 0.0
        start = float(self.a.play.split(":")[1]) if ":" in self.a.play else 0.0
        return start + (at - self.t0) * self.a.rate

    def show_now(self):
        return "" if self.after(self.a.show_lost_after) else self.a.show

    def heartbeat(self):
        now = mono()
        frozen = self.after(self.a.freeze_page_after)
        if frozen and not hasattr(self, "frozen_at"):
            self.frozen_at = now
        age = (now - self.frozen_at) * 1000 if frozen else 20
        busy = self.a.busy_from is not None and self.a.busy_from <= self.elapsed() < self.a.busy_from + self.a.busy_for
        playing = bool(self.a.play) and self.role == "live"
        hb = {"t": "hb", "mono": round(now, 6), "e": self.known if not self.a.claim_live_epoch else self.a.claim_live_epoch,
              "r": "live" if self.a.claim_live_epoch else self.role, "w": "ok", "ar": 0, "is": 0, "show": self.show_now(),
              "rev": self.a.rev, "ap": self.a.rev,
              "pg": {"age": age, "bz": self.a.busy_kind if busy else "", "bzs": int((self.elapsed() - self.a.busy_from) * 1000) if busy else 0,
                     "hz": 60.0, "hid": 0, "str": 0, "pl": 1 if playing or frozen else 0},
              "lv": 0, "sn": (0 if self.after(self.a.show_net_down_after) else 1) if self.role == "live" else None, "hy": 20,
              "hd": 0 if self.role == "live" else 1, "pa": self.peer_host}
        if self.role == "live" and self.a.play:
            hb["tp"] = {"s": self.song(), "sw": "", "nx": "", "pl": 1, "p": round(self.position(now), 6), "g": round(self.position(now), 6),
                        "h": 0, "r": self.a.rate, "rv": 100, "lo": 0, "la": None, "lb": None, "d": 300.0, "rd": 1, "at": round(now, 6)}
        self.send_datagram(hb)

    def beacon(self):
        b = {"t": "beacon", "app": "StruKture", "proto": PROTOCOL, "ver": self.a.version, "build": APP_BUILD, **PAGE_VERSIONS,
             "peer": self.peer_id, "host": "MAIN-FAKE" if self.des == "MAIN" else "BACKUP-FAKE", "des": self.des, "tok": self.tok,
             "tcp": self.tcp_port or DEFAULT_TCP, "udp": self.udp.getsockname()[1], "addr": [["127.0.0.1", 8]], "role": self.role,
             "e": self.known, "seq": int(self.elapsed() * 10)}
        targets = []
        if self.peer_host and self.peer_udp:
            targets.append((self.peer_host, self.peer_udp))
        targets.append(("255.255.255.255", DEFAULT_UDP))
        for t in targets:
            try:
                self.udp.sendto(dumps(b).encode("utf-8"), t)
            except OSError:
                pass

    # ---- roles ---------------------------------------------------------------------------------------------------------
    def take_over(self, cause):
        self.known = next_epoch(self.known, self.des)
        self.summary["takeovers"] += 1
        self.set_role("live", cause)
        self.send_line({"t": "takeover", "e": self.known, "cause": cause})

    def propose(self):
        """TAKE OVER / RECLAIM on this STANDBY: the agreed instant 0.3 s ahead"""
        if self.role != "standby" or not self.key or self.stage != "up":
            return False
        at = mono() + LIMITS["handover_lead"] / 1000
        e = next_epoch(self.known, self.des)
        self.handover = {"side": "promote", "e": e, "at": at, "sent": mono(), "acked": False}
        self.send_line({"t": "handover", "e": e, "atPeerMono": at + self.offset, "atSelfMono": at, "show": self.show_now()})
        self.say("handover-proposed", e=e)
        return True

    def timers(self):
        now = mono()
        h = self.handover
        if h and h["side"] == "promote" and self.a.late_abort is not None:
            # --late-abort: a proposer whose ack came too late - it calls the hand-over off after T, and never goes LIVE
            if now - h["sent"] >= self.a.late_abort:
                self.send_line({"t": "handoverAbort", "e": h["e"]})
                self.say("handover-failed", why="late-abort")
                self.summary["handover"] = "late-abort"
                self.handover = None
        elif h and h["side"] == "promote":
            if not h["acked"] and now - h["sent"] >= LIMITS["ack_timeout"] / 1000:
                self.send_line({"t": "handoverAbort", "e": h["e"]})
                self.say("handover-failed", why="no-ack")
                self.summary["handover"] = "no-ack"
                self.handover = None
            elif h["acked"] and now >= h["at"] + LIMITS["promote_after"] / 1000:
                self.known = h["e"]
                self.set_role("live", "handover")
                self.summary["handover"] = "done"
                self.handover = None
        elif h and h["side"] == "demote":
            if not h.get("demoted") and now >= h["at"]:
                self.known = max(self.known, h["e"])
                h["demoted"] = True
                h["demoted_at"] = now
                self.set_role("standby", "handover")
            elif h.get("demoted") and handover_fallback_due(h["demoted_at"], now, False):
                self.known = next_epoch(max(self.known, h["e"]), self.des)
                self.set_role("live", "handoverFailed")
                self.summary["handover"] = "fallback"
                self.handover = None
        if self.next_edit is not None and self.after(self.next_edit) and self.role == "live" and self.key:
            self.next_edit += self.a.edit_every
            self.edit()
        if self.role == "boot" and self.elapsed() * 1000 >= LIMITS["boot_window"]:
            if self.des == "MAIN":
                self.known = self.known or 1
                self.set_role("live", "boot")
            else:
                self.set_role("standby", "boot")
        if self.role == "standby" and self.a.as_ == "backup" and self.peer_live_at > 0 \
                and (now - max(self.peer_live_at, self.peer_heard_at)) * 1000 >= LIMITS["quiet"] and self.a.takeover:
            self.take_over("quiet")

    # ---- the loop ------------------------------------------------------------------------------------------------------
    def bye(self, reason):
        if self.byed:
            return
        self.byed = True
        for _ in range(3):
            self.send_datagram({"t": "bye", "reason": reason, "e": self.known, "wasLive": self.role == "live"}, keep=False)
            time.sleep(0.02)
        self.send_line({"t": "bye", "reason": reason, "e": self.known, "wasLive": self.role == "live"})
        self.flush(1.0)

    def flush(self, wait=0.0):
        end = mono() + wait
        while self.tx and self.conn is not None:
            try:
                n = self.conn.send(self.tx)
                self.tx = self.tx[n:]
            except BlockingIOError:
                if mono() > end:
                    return
                time.sleep(0.002)
            except OSError:
                self.close_conn("send error")
                return

    def die(self):
        """every socket closed at once: no bye, no FIN of its own making beyond the close"""
        self.dead = True
        self.say("died")
        for s in (self.conn, self.listener, self.udp):
            if s is not None:
                try:
                    s.close()
                except OSError:
                    pass

    def run(self):
        end = self.t0 + self.a.seconds if self.a.seconds else None
        while True:
            now = mono()
            if end is not None and now >= end:
                break
            if self.after(self.a.die_after):
                self.die()
                return
            if self.after(self.a.bye_after) and not self.byed:
                self.bye(self.a.bye_reason)
                return
            for key, _ in self.sel.select(timeout=0.005):
                if key.data == "udp":
                    self.on_udp()
                elif key.data == "listen":
                    try:
                        s, _ = self.listener.accept()
                    except OSError:
                        continue
                    if self.conn is not None and self.stage == "up":
                        s.close()                                # one pair
                        continue
                    if self.conn is not None:
                        # a handshake that never finished (a dial the other side gave up on as this fake started) gives
                        # way to the new one, as the native MAIN's oldest pending connection does
                        self.close_conn("replaced")
                    self.adopt(s)
                    self.stage = "hello"
                elif key.data == "tcp" and self.conn is not None:
                    self.on_tcp_readable()
            if self.des == "BACKUP" and self.conn is None:
                self.dial()
            now = mono()
            if self.key and now >= self.next_hb:
                self.next_hb = now + LIMITS["heartbeat"] / 1000
                self.heartbeat()
                if self.a.replay and len(self.sent_old) > 8:
                    for path in self.paths():
                        try:
                            self.udp.sendto(self.sent_old[0], (path, self.peer_udp))
                        except OSError:
                            pass
            if now >= self.next_beacon:
                self.next_beacon = now + (LIMITS["beacon_paired"] if self.key else LIMITS["beacon_unpaired"]) / 1000
                if not self.a.discover:
                    self.beacon()
            if self.key and self.conn is not None and self.stage == "up" and self.des == "BACKUP" and now >= self.next_time:
                self.next_time = now + LIMITS["time_ping"] / 1000
                self.send_line({"t": "time", "t0": now})
            for cue, fn in ((self.a.reclaim_at, self.propose), (self.a.take_over_at, self.propose)):
                if cue is not None and self.after(cue) and not getattr(self, "proposed", False) and fn():
                    self.proposed = True
            self.timers()
            if not self.after(self.a.stall_tcp_after):
                self.flush()
        if self.role == "live" and self.key:
            self.bye("quit")

    def finish(self) -> int:
        self.summary["role"] = self.role
        self.summary["epoch"] = self.known
        self.say("summary", **self.summary)
        if not self.a.check:
            return 0
        problems = []
        if not self.a.discover and not self.summary["paired"]:
            problems.append("never paired")
        if (self.a.reclaim_at is not None or self.a.take_over_at is not None) and self.summary["handover"] != "done":
            problems.append("the hand-over did not happen (%s)" % self.summary["handover"])
        for p in problems:
            self.say("check-failed", why=p)
        return 1 if problems else 0


def parse_args(argv):
    p = argparse.ArgumentParser(description="A pretend StruKture for BACKUP STRUKTURE (protocol 1).")
    p.add_argument("--as", dest="as_", choices=["main", "backup"], default="main", help="this fake's designation")
    p.add_argument("--token", default=os.environ.get("STRUKTURE_BACKUP_TOKEN", ""), help="the pair token (or STRUKTURE_BACKUP_TOKEN)")
    p.add_argument("--peer", help="the other computer: host:tcp/udp (the BACKUP dials tcp; heartbeats go to udp)")
    p.add_argument("--listen", default="0.0.0.0:%d" % DEFAULT_TCP, help="as the MAIN: host:tcp to listen on")
    p.add_argument("--udp-port", type=int, default=DEFAULT_UDP)
    p.add_argument("--paths", default="", help="peer addresses to send every heartbeat to (comma separated)")
    p.add_argument("--peer-id", default="", help="this fake's peer id (16 hex)")
    p.add_argument("--epoch", type=int, default=0, help="the epoch this fake knows at start")
    p.add_argument("--discover", action="store_true", help="list the beacons heard and pair with nothing")
    p.add_argument("--play", default="", help="as LIVE: song:position, the transport it plays")
    p.add_argument("--rate", type=float, default=1.0)
    p.add_argument("--show", default="show-fake")
    p.add_argument("--rev", type=int, default=1)
    p.add_argument("--push-project", default="", help="as LIVE: a .struk to cut into parts and publish (a part a song, a part a key)")
    p.add_argument("--edit-every", type=float, default=None, help="with --push-project: change one part every S seconds")
    p.add_argument("--offer-dir", default="", help="as LIVE: serve the files of this folder by sha256 (one song)")
    p.add_argument("--seconds", type=float, default=0.0, help="run this long, then quit (0: until a cue ends it)")
    p.add_argument("--takeover", action="store_true", help="as the BACKUP: take over after 3 s of quiet (no arming, no vetoes)")
    p.add_argument("--die-after", type=float, default=None)
    p.add_argument("--freeze-page-after", type=float, default=None)
    p.add_argument("--busy-from", type=float, default=None)
    p.add_argument("--busy-for", type=float, default=0.0)
    p.add_argument("--busy-kind", default="load", choices=["load", "project"])
    p.add_argument("--show-lost-after", type=float, default=None)
    p.add_argument("--show-net-down-after", type=float, default=None)
    p.add_argument("--bye-after", type=float, default=None)
    p.add_argument("--bye-reason", default="quit", choices=["quit", "backup-off"])
    p.add_argument("--stall-tcp-after", type=float, default=None)
    p.add_argument("--drop-path", default="")
    p.add_argument("--after", type=float, default=0.0, help="with --drop-path: from this second")
    p.add_argument("--claim-live-epoch", type=int, default=0)
    p.add_argument("--forge", action="store_true", help="MAC everything with a wrong key")
    p.add_argument("--replay", action="store_true", help="resend old datagrams")
    p.add_argument("--version", default=APP_VERSION)
    p.add_argument("--schema", type=int, default=None)
    p.add_argument("--reclaim-at", type=float, default=None)
    p.add_argument("--take-over-at", type=float, default=None)
    p.add_argument("--refuse-handover", default="")
    p.add_argument("--late-abort", type=float, default=None,
                   help="with --take-over-at / --reclaim-at: call the hand-over off S seconds after asking, whatever the "
                        "answer, and stay STANDBY (an ack that came too late; past 0.3 s the LIVE one has stood down)")
    p.add_argument("--json", action="store_true")
    p.add_argument("--check", action="store_true")
    a = p.parse_args(argv)
    if not a.discover and not is_token(normalize_token(a.token)):
        p.error("a pair token is needed: --token or STRUKTURE_BACKUP_TOKEN (20 characters of 0-9 A-Z without I L O U)")
    if a.as_ == "backup" and not a.peer and not a.discover:
        pass                                                     # found by the MAIN's beacon
    return a


def main(argv=None) -> int:
    try:
        args = parse_args(sys.argv[1:] if argv is None else argv)
    except SystemExit as e:
        return 2 if e.code else 0
    if args.discover and not args.token:
        args.token = "0" * 20
    peer = Peer(args, sys.stdout)
    peer.say("start", fake=FAKE_VERSION, designation=peer.des, tcp=peer.tcp_port, udp=args.udp_port, tokenId=peer.tok)
    try:
        if args.discover:
            end = mono() + (args.seconds or 3.0)
            while mono() < end:
                for key, _ in peer.sel.select(timeout=0.05):
                    if key.data == "udp":
                        peer.on_udp()
            return 0
        peer.run()
    except KeyboardInterrupt:
        pass
    return peer.finish()


if __name__ == "__main__":
    sys.exit(main())
