"""scripts/unreal_bridge_fake.py against MiniServer, a small StruKture side of the UNREAL BRIDGE [0.41.0].

MiniServer is a readable reference of bridge protocol 1 (docs/UNREAL_BRIDGE_PROTOCOL.md, the spec's section 2): the
token's challenge with HMAC-SHA256 (pairing lines up to 64 KiB, only a hello with a proof answering the challenge),
roles (primary, watchers, replace, busy at 8 - a takeover too -, TAKE OVER in a heartbeat), time replies, a 50 ms
transport ticker plus immediate pushes (held at a play's or a seek's target for its holdSec), lanes in parts, moods
(again on a new version, keys version or song; whole lines of at most 1 MiB), requests, audio, stop - enough to run the
fake offline, and to replay scripts/tests/unreal_bridge_session.jsonl from StruKture's side as the C++ server does.

    python -B -m unittest scripts/tests/test_unreal_bridge_fake.py      (pytest collects it too; standard library only)
"""
from __future__ import annotations

import base64
import contextlib
import hashlib
import hmac
import io
import json
import os
import random
import re
import secrets
import socket
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
SCRIPTS = HERE.parent
sys.path.insert(0, str(SCRIPTS))

import unreal_bridge_fake as fake  # noqa: E402

FAKE = SCRIPTS / "unreal_bridge_fake.py"
GOLDEN = HERE / "unreal_bridge_session.jsonl"
FIXTURE = SCRIPTS / "notch" / "eval3_conformance.json"
TOKEN = "TEST-2345-6789-ABCD-EFGH"
NORM = fake.normalize_token(TOKEN)
NONCE = "9f1c2a7e5b3d4c60"
EM, GT = "—", "›"
FEATURES = ["transport", "lanes", "moods", "time", "inspect", "bake", "audio", "openAsset", "watchers"]
PRE_PAIR_LINE = 64 * 1024          # a pairing line (hello #1, #2)
SEND_LINE = 1 << 20                # every line StruKture sends whole: what a client must accept
TOO_BIG = "a line over 4 MB (64 KB before pairing)"
PRIMARY_ONLY = {"bindings", "inspect", "inspectBegin", "inspectPart", "inspectEnd", "bakeProgress", "bakeReport", "ack",
                "audioRequest", "audioCancel"}


# ================================================================================================ MiniServer
class Conn:
    def __init__(self, server, sock, n):
        self.server, self.sock, self.n = server, sock, n
        self.lock = threading.RLock()
        self.paired = False
        self.role = None
        self.client_id = None
        self.hello = {}
        self.fake = False
        self.asked_primary = False
        self.said_take_over = False        # the last hello's takeOver: a heartbeat acts when it turns true
        self.seq = 0
        self.warned = set()
        self.alive = True
        self.audio_cancel = threading.Event()
        self.audio_busy = False

    def send(self, msg) -> None:
        data = (json.dumps(msg, ensure_ascii=False, separators=(",", ":")) + "\n").encode("utf-8")
        with self.lock:
            if not self.alive:
                return
            try:
                self.sock.sendall(data)
            except OSError:
                self.alive = False

    def error(self, code, message, id_=None, fatal=False, **extra) -> None:
        self.send({"v": 1, "type": "error", "code": code, "message": message, "id": id_, "fatal": fatal, **extra})

    def close(self) -> None:
        """Let go: what was sent still arrives, then the end of the stream (closing at once with lines unread would reset it)."""
        with self.lock:
            if not self.alive:
                return
            self.alive = False
            try:
                self.sock.shutdown(socket.SHUT_WR)
            except OSError:
                pass

    def drain_and_close(self, seconds: float = 1.0) -> None:
        self.close()
        deadline = time.perf_counter() + seconds
        try:
            self.sock.settimeout(0.05)
            while time.perf_counter() < deadline:
                try:
                    if not self.sock.recv(262144):
                        break
                except socket.timeout:
                    continue
        except OSError:
            pass
        self.hard_close()

    def hard_close(self) -> None:
        with self.lock:
            self.alive = False
        try:
            self.sock.close()
        except OSError:
            pass


class MiniServer:
    """StruKture's side of the bridge, in short. Page calls: set_transport, set_lanes, set_moods, set_audio, ask_inspect,
    ask_bake, page() for the golden file's "do" lines; what clients sent: wait_for(); status(); close()."""

    def __init__(self, lanes_part_chars=48 * 1024, max_line=4 * 1024 * 1024, max_watchers=8, chunk_bytes=49152, token=TOKEN):
        self.token = fake.normalize_token(token)
        self.lanes_part_chars, self.max_line, self.max_watchers, self.chunk_bytes = lanes_part_chars, max_line, max_watchers, chunk_bytes
        self.lock = threading.RLock()
        self.cond = threading.Condition(self.lock)
        self.conns: list = []
        self.n = 0
        self.req_n = 0
        self.session = secrets.token_hex(4)
        self.closed = False
        self.received: list = []          # (connection n, message) of every paired line
        self.tr = {"positionSec": 0.0, "playing": False, "rate": 1.0, "durationSec": 240.0, "loop": None, "song": None}
        self.anchor = time.perf_counter()
        self.live, self.live_cause = False, "startup"
        self.streaming = False
        self.show_running = ""            # what the host sends of the show, named ("Art-Net timecode out is sending"; "" = nothing)
        self.keys = None                  # (text, version, song)
        self.baked: list = []
        self.moods = None                 # (moods list, version, keysVersion, song)
        self.offers: dict = {}
        self.audio_sent = {"chunks": 0, "refused": 0, "requests": 0}
        self.sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        self.sock.bind(("127.0.0.1", 0))
        self.sock.listen(32)
        self.sock.settimeout(0.2)
        self.port = self.sock.getsockname()[1]
        for target in (self._accept_loop, self._ticker):
            threading.Thread(target=target, daemon=True).start()

    # ---------------------------------------------------------------------------------- the transport
    def position_at(self, now: float) -> float:
        """The heard position at `now`: held at the anchor's position until the anchor's time (a play's or a seek's target is
        heard one output latency later, holdSec), then running at the rate."""
        tr = self.tr
        p = tr["positionSec"]
        if tr["playing"]:
            p0 = p
            p = p0 + tr["rate"] * max(0.0, now - self.anchor)
            loop = tr["loop"]
            if loop and p0 < loop["b"] <= p:
                p = loop["a"] + (p - loop["a"]) % (loop["b"] - loop["a"])
        return max(0.0, min(p, tr["durationSec"]))

    def transport_for(self, conn: Conn, reason: str) -> dict:
        with self.lock:
            conn.seq += 1
            now = time.perf_counter()
            tr = self.tr
            # while the target is not heard yet the line says when it will be: monoSec ahead, positionSec the target
            at = self.anchor if tr["playing"] and self.anchor > now else now
            return {"v": 1, "type": "transport", "seq": conn.seq, "monoSec": round(at, 6), "wallSec": round(time.time() + (at - now), 6),
                    "positionSec": round(self.position_at(at), 9), "playing": tr["playing"], "rate": tr["rate"], "live": self.live,
                    "liveCause": self.live_cause, "stale": False, "durationSec": tr["durationSec"], "loop": tr["loop"], "song": tr["song"],
                    "lanesVersion": self.keys[1] if self.keys else None, "moodsVersion": self.moods[1] if self.moods else None,
                    "reason": reason}

    def _push(self, reason: str) -> None:
        for c in self.paired():
            with c.lock:                   # numbered and sent together: a connection's seq always rises on the wire
                c.send(self.transport_for(c, reason))

    def _ticker(self) -> None:
        nxt = time.perf_counter() + 0.05
        while not self.closed:
            now = time.perf_counter()
            if now < nxt:
                time.sleep(min(0.005, nxt - now))
                continue
            self._push("tick")
            nxt += 0.05
            if nxt < now:
                nxt = now + 0.05

    def _set_tr(self, new: dict, live_changed=False, hold: float = 0.0) -> None:
        with self.lock:
            old = dict(self.tr)
            self.tr = new
            self.anchor = time.perf_counter() + (max(0.0, min(1.0, hold)) if new["playing"] else 0.0)
        if bool(old["playing"]) != bool(new["playing"]):
            reason = "play" if new["playing"] else "pause"
        elif (old["song"] or {}).get("id") != (new["song"] or {}).get("id"):
            reason = "song"
        elif old["rate"] != new["rate"]:
            reason = "rate"
        elif old["loop"] != new["loop"]:
            reason = "loop"
        elif live_changed and old["positionSec"] == new["positionSec"]:
            reason = "live"
        else:
            reason = "seek"
        self._push(reason)

    def set_transport(self, playing, position, rate=1.0, loop=None, song=None, live=True, duration=240.0, hold=0.0) -> None:
        with self.lock:
            live_changed = self.live != live
            self.live, self.live_cause = live, "operator"
        self._set_tr({"positionSec": float(position), "playing": bool(playing), "rate": float(rate), "durationSec": float(duration),
                      "loop": {"a": float(loop[0]), "b": float(loop[1])} if loop else None, "song": song}, live_changed, hold)

    # ---------------------------------------------------------------------------------- lanes, moods, audio
    def parts(self, text: str) -> list:
        b = text.encode("utf-8")
        out, at = [], 0
        while at < len(b):
            end = min(len(b), at + self.lanes_part_chars)
            while end < len(b) and end > at and (b[end] & 0xC0) == 0x80:
                end -= 1
            out.append(b[at:end].decode("utf-8"))
            at = end
        return out or [""]

    def send_body(self, conn: Conn, text: str, version: str, kind: str, song) -> None:
        body = json.loads(text)
        ps = self.parts(text)
        conn.send({"v": 1, "type": "lanesBegin", "version": version, "kind": kind, "keysVersion": body.get("keysVersion"),
                   "moodsVersion": body.get("moodsVersion"), "song": song, "bytes": len(text.encode("utf-8")), "parts": len(ps)})
        for i, p in enumerate(ps):
            conn.send({"v": 1, "type": "lanesPart", "version": version, "i": i, "data": p})
        conn.send({"v": 1, "type": "lanesEnd", "version": version})

    def set_lanes(self, body, kind="keys") -> str:
        text = body if isinstance(body, str) else json.dumps(body, ensure_ascii=False, separators=(",", ":"))
        b = json.loads(text)
        song = (b.get("song") or {}).get("id") if isinstance(b.get("song"), dict) else None
        return self._lanes(text, b["version"], song, kind)

    def _lanes(self, text, version, song, kind) -> str:
        with self.lock:
            if kind == "keys":
                self.keys = (text, version, song)
                targets = self.paired()
            else:
                self.baked.append((text, version, song))
                targets = [c for c in self.paired() if c.role == "primary"]
        for c in targets:
            self.send_body(c, text, version, kind, song)
        return version

    def moods_msg(self) -> dict:
        moods, version, keys_version, song = self.moods
        return {"v": 1, "type": "moods", "version": version, "keysVersion": keys_version, "song": song, "moods": moods}

    def set_moods(self, moods, version=None, keys_version=None, song=None) -> dict:
        """unrealBridgeSetMoods: a new moods line for everyone whenever its version, keys version or song changes (a lane
        edit or a song change with the same moods is one too); refused too-big when the whole line would pass 1 MiB."""
        new = (moods, version or "m" + hashlib.sha1(json.dumps(moods).encode()).hexdigest()[:8],
               keys_version or (self.keys[1] if self.keys else None), song)
        line = json.dumps({"v": 1, "type": "moods", "version": new[1], "keysVersion": new[2], "song": new[3], "moods": moods},
                          ensure_ascii=False, separators=(",", ":"))
        if len(line.encode("utf-8")) + 1 > SEND_LINE:
            return {"ok": False, "bytes": len(json.dumps(moods).encode("utf-8")), "error": "too-big"}
        with self.lock:
            same = self.moods is not None and self.moods[1:] == new[1:]
            if not same:
                self.moods = new
        if not same:
            for c in self.paired():
                c.send(self.moods_msg())
        return {"ok": True, "bytes": len(json.dumps(moods).encode("utf-8"))}

    def set_audio(self, path, song_id, name=None) -> None:
        data = Path(path).read_bytes()
        self.offers[song_id] = {"song": song_id, "path": str(path), "sha256": hashlib.sha256(data).hexdigest(), "size": len(data),
                                "name": name or Path(path).name}

    def show_cause(self) -> str:
        """What sends the show now, named as StruKture names it in the show-running refusal ("" = nothing): the transport
        playing, else ROUTING streaming, then what the host sends (a timecode output only while its clock runs)."""
        why = ["the transport plays"] if self.tr["playing"] else ["ROUTING streams"] if self.streaming else []
        for c in (self.show_running or "").split(","):
            if c.strip() and c.strip() not in why:
                why.append(c.strip())
        return ", ".join(why)

    def _serve_audio(self, conn: Conn, msg: dict) -> None:
        rid, song = msg.get("id"), msg.get("song")
        self.audio_sent["requests"] += 1
        offer = self.offers.get(song)
        if offer is None:
            return conn.error("no-audio", "StruKture has not offered this song's audio " + EM + " open the song in StruKture, or its file is missing there", rid)
        cause = self.show_cause()
        if cause:
            self.audio_sent["refused"] += 1
            return conn.error("show-running", "StruKture is sending the show (" + cause + ") " + EM
                              + " ask for the audio again once it is stopped", rid)
        if conn.audio_busy:
            return conn.error("audio-busy", "another audio transfer is running " + EM + " wait for it, or send audioCancel", rid)
        try:
            data = Path(offer["path"]).read_bytes()
        except OSError:
            return conn.error("audio-missing", "the song's file is missing on StruKture's computer", rid)
        sha = hashlib.sha256(data).hexdigest()
        if len(data) != offer["size"] or sha != offer["sha256"]:
            return conn.error("audio-changed", "the song's file on StruKture's computer is not the audio the song was made from " + EM
                              + " relink it in StruKture", rid)
        conn.audio_busy = True
        conn.audio_cancel.clear()
        t0 = time.perf_counter()
        ext = offer["name"].rsplit(".", 1)[-1].lower() if "." in offer["name"] else ""
        n = (len(data) + self.chunk_bytes - 1) // self.chunk_bytes
        conn.send({"v": 1, "type": "audioBegin", "id": rid, "song": song, "name": offer["name"], "ext": ext, "mime": fake.mime_of(ext),
                   "size": len(data), "sha256": sha, "channel": "stereo", "offset": 0, "chunkBytes": self.chunk_bytes, "chunks": n})
        for i in range(n):
            if conn.audio_cancel.is_set() or self.show_cause():
                conn.send({"v": 1, "type": "audioEnd", "id": rid, "aborted": True,
                           "reason": "cancelled" if conn.audio_cancel.is_set() else "show-running"})
                conn.audio_busy = False
                return None
            part = data[i * self.chunk_bytes:(i + 1) * self.chunk_bytes]
            conn.send({"v": 1, "type": "audioChunk", "id": rid, "seq": i, "offset": i * self.chunk_bytes, "bytes": len(part),
                       "data": base64.b64encode(part).decode("ascii")})
            self.audio_sent["chunks"] += 1
        conn.send({"v": 1, "type": "audioEnd", "id": rid, "size": len(data), "sha256": sha, "seconds": round(time.perf_counter() - t0, 3)})
        conn.audio_busy = False
        return None

    # ---------------------------------------------------------------------------------- requests and the page's calls
    def request(self, type_: str, body: dict):
        """The request's id, None with no primary, or the refusal of a request line over 1 MiB (it is never sent)."""
        with self.lock:
            p = self.primary()
            if p is None:
                return None
            line = {"v": 1, "type": type_, "id": "u%d" % (self.req_n + 1), **body}
            if len(json.dumps(line, ensure_ascii=False, separators=(",", ":")).encode("utf-8")) + 1 > SEND_LINE:
                return {"ok": False, "code": "bad-body", "error": "the request is over 1 MB as one line"}
            self.req_n += 1
            rid = line["id"]
        p.send(line)
        return rid

    def ask_inspect(self, flt="", max_properties=2000):
        return self.request("inspectRequest", {"filter": flt, "maxProperties": max_properties})

    def ask_bake(self, **fields):
        body = {"song": self.tr["song"], "lanesVersion": self.baked[-1][1] if self.baked else None, "keysVersion": self.keys[1] if self.keys else None,
                "moodsVersion": self.moods[1] if self.moods else None, "assetName": "StruKture_Test", "fps": 30, "fpsRational": [30, 1],
                "dropFrame": False, "startAt": "song", "tcOffset": "00:00:00:00", "tcOffsetSec": 0, "includeAudio": False, "audio": None,
                "replace": False, "expect": None, "tolerance": 1e-6, "moods": "baked"}
        body.update(fields)
        return self.request("bakeRequest", body)

    def page(self, action: str, args: list):
        """A "do" line of the golden file: the page's call on StruKture's side."""
        if action == "setTransport":
            p = args[0]
            loop = {"a": p["loopStartSec"], "b": p["loopEndSec"]} if p.get("loopEnabled") and p.get("loopEndSec", 0) > p.get("loopStartSec", 0) else None
            self.streaming = bool(p.get("streaming"))
            return self._set_tr({"positionSec": float(p["positionSec"]), "playing": bool(p["playing"]), "rate": float(p.get("rate") or 1),
                                 "durationSec": float(p.get("durationSec") or 0), "loop": loop, "song": p.get("song")},
                                hold=float(p.get("holdSec") or 0.0))
        if action == "setLive":
            with self.lock:
                self.live, self.live_cause = bool(args[0]), args[1]
            return self._push("live")
        if action == "setMoods":
            return self.set_moods(json.loads(args[0]), args[1], args[3], args[2])
        if action == "setLanes":
            return self._lanes(args[0], args[1], args[2], args[3])
        if action == "offerAudio":
            for o in args[0]:
                self.offers[o["song"]] = dict(o)
            return None
        if action == "request":
            return self.request(args[0], args[1])
        if action == "stop":
            return self.stop()
        if action == "status":
            return self.status()
        raise ValueError("unknown page action " + action)

    def stop(self, reason="stopped", message="StruKture's UNREAL BRIDGE was switched off") -> None:
        for c in self.paired():
            with c.lock:
                c.send(self.transport_for(c, "stopping"))
                c.send({"v": 1, "type": "bye", "reason": reason, "message": message})
            c.close()

    # ---------------------------------------------------------------------------------- connections
    def paired(self) -> list:
        with self.lock:
            return [c for c in self.conns if c.paired and c.alive]

    def primary(self):
        with self.lock:
            return next((c for c in self.conns if c.paired and c.alive and c.role == "primary"), None)

    def _accept_loop(self) -> None:
        while not self.closed:
            try:
                s, _ = self.sock.accept()
            except (socket.timeout, OSError):
                continue
            s.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
            with self.lock:
                self.n += 1
                c = Conn(self, s, self.n)
                self.conns.append(c)
            threading.Thread(target=self._serve, args=(c,), daemon=True).start()

    def _lines(self, c: Conn):
        """(text, rx monotonic) of each line; ('', None) for a line over the limit; returns at EOF."""
        buf = bytearray()
        c.sock.settimeout(None)
        while True:
            nl = buf.find(b"\n")
            if nl > (self.max_line if c.paired else PRE_PAIR_LINE):
                yield None, None               # a whole line over the limit is refused like one still arriving
                return
            if nl >= 0:
                raw = bytes(buf[:nl]).rstrip(b"\r")
                del buf[:nl + 1]
                try:
                    text = raw.decode("utf-8")      # strict, as StruKture: no overlong form, surrogate or stray byte
                except UnicodeDecodeError:
                    text = chr(0xFFFD)              # not valid UTF-8: refused as bad-json
                yield text, time.perf_counter()
                continue
            if len(buf) > (self.max_line if c.paired else PRE_PAIR_LINE):
                yield None, None
                return
            try:
                chunk = c.sock.recv(262144)
            except OSError:
                return
            if not chunk:
                return
            buf += chunk

    def _serve(self, c: Conn) -> None:
        try:
            self._serve_lines(c)
        finally:
            c.close()
            self._left(c)
            c.drain_and_close()

    def _serve_lines(self, c: Conn) -> None:
        wrong = "wrong token " + EM + " copy it from StruKture " + GT + " Settings " + GT + " UNREAL BRIDGE"
        lines = self._lines(c)
        stage, client_nonce, bad = 0, None, 0
        for text, rx in lines:
            if text is None:
                return c.error("too-big", TOO_BIG, fatal=True)
            if not text:
                continue
            msg = fake.parse_line(text) if fake.json_depth_ok(text, 32) else None     # strict JSON in valid UTF-8, 32 deep
            if not c.paired:
                if msg is None:
                    return c.error("bad-json", "a line was not a JSON object StruKture can read", fatal=True)
                if stage == 1 and (msg.get("type") != "hello" or msg.get("proof") is None):
                    continue           # between the challenge and the proof: a time ping, an early heartbeat - ignored
                if msg.get("type") != "hello":
                    return c.error("auth", "send hello with the bridge token first", fatal=True, retry=False)
                if msg.get("tokenId") != fake.token_id(self.token):
                    return c.error("auth", wrong, fatal=True, retry=False)
                if stage == 0:
                    stage, client_nonce = 1, msg.get("clientNonce")
                    c.send({"v": 1, "type": "error", "code": "auth-challenge", "nonce": NONCE, "fatal": False})
                    continue
                want = fake.client_proof(self.token, str(msg.get("clientId")), NONCE, str(client_nonce))
                if not hmac.compare_digest(str(msg.get("proof") or ""), want):
                    return c.error("auth", wrong, fatal=True, retry=False)
                if msg.get("v") != 1:
                    return c.error("version", "this StruKture speaks bridge protocol 1", fatal=True)
                if not self._pair(c, msg, rx, client_nonce):
                    return None
                continue
            if msg is None:
                bad += 1
                if bad >= 5:
                    return c.error("bad-json", "a line was not a JSON object StruKture can read", fatal=True)
                c.error("bad-json", "a line was not a JSON object StruKture can read")
                continue
            bad = 0
            if self._paired_line(c, msg, rx) is False:
                return None
        return None

    def _pair(self, c: Conn, msg: dict, rx: float, client_nonce) -> bool:
        # locks in one order everywhere: a connection's, then the server's; another connection is told after both are let go
        later, gone = [], []
        with c.lock:
            with self.lock:
                cid = msg.get("clientId") or "ip:127.0.0.1"
                for old in [o for o in self.conns if o is not c and o.paired and o.alive and o.client_id == cid]:
                    later.append((old, {"v": 1, "type": "bye", "reason": "replaced", "message": "the same Unreal connected again"}))
                    old.paired = False
                    gone.append(old)
                asked = "watcher" if msg.get("role") == "watcher" else "primary"
                is_fake, take = msg.get("fake") is True, msg.get("takeOver") is True
                cur = self.primary()
                role, demote = "watcher", None
                if asked == "primary":
                    if cur is None:
                        role = "primary"
                    elif take or (cur.fake and not is_fake):
                        role, demote = "primary", cur
                watchers = [o for o in self.paired() if o.role == "watcher" and o is not c]
                # a watcher over the limit is busy - and so is a takeover then: the primary it demotes has no room to watch
                if (role == "watcher" or demote is not None) and len(watchers) >= self.max_watchers:
                    c.error("busy", "StruKture already has %d Unreal computers watching" % self.max_watchers, fatal=True)
                    return False
                if demote is not None:
                    demote.role = "watcher"
                    later.append((demote, {"v": 1, "type": "role", "role": "watcher", "readOnly": True, "reason": "taken-over"}))
                c.client_id, c.hello, c.fake, c.asked_primary, c.role = cid, dict(msg), is_fake, asked == "primary", role
                c.said_take_over = take
                p = self.primary() if role != "primary" else None
                c.seq = 0
                c.paired = True
                tx = time.perf_counter()
                welcome = {"v": 1, "type": "welcome", "protocol": 1, "app": "StruKture", "version": "0.41.0", "build": "mini", "host": "MINISERVER",
                           "project": "Golden", "session": self.session, "connection": c.n, "role": role, "readOnly": role != "primary",
                           "primary": {"host": p.hello.get("host"), "project": p.hello.get("project")} if p else None, "live": self.live,
                           "liveCause": self.live_cause, "transportHz": 20, "maxLineBytes": self.max_line, "features": FEATURES,
                           "serverProof": fake.server_proof(self.token, str(client_nonce), NONCE), "t0": msg.get("t0"),
                           "rxMono": round(rx, 6), "rxWall": round(time.time(), 6), "txMono": round(tx, 6), "txWall": round(time.time(), 6)}
                c.send(welcome)
                c.send(self.transport_for(c, "connect"))
                if self.moods:
                    c.send(self.moods_msg())
                keys = self.keys
            if keys:
                self.send_body(c, keys[0], keys[1], "keys", keys[2])
        for conn, m in later:
            conn.send(m)
        for old in gone:
            old.close()
        return True

    def _paired_line(self, c: Conn, msg: dict, rx: float):
        kind = msg.get("type")
        with self.cond:
            self.received.append((c.n, msg))
            self.cond.notify_all()
        if kind == "time":
            c.send({"v": 1, "type": "time", "id": msg.get("id"), "t0": msg.get("t0"), "rxMono": round(rx, 6), "rxWall": round(time.time(), 6),
                    "txMono": round(time.perf_counter(), 6), "txWall": round(time.time(), 6)})
        elif kind == "hello":
            c.hello.update({k: v for k, v in msg.items() if k not in ("tokenId", "clientNonce", "proof", "role", "fake", "takeOver")})
            self._heartbeat_take_over(c, msg.get("takeOver") is True)
        elif kind == "bye":
            return False
        elif kind == "lanesRequest":
            want = msg.get("kind") or "keys"
            if want == "baked" and c.role != "primary":
                if "lanesRequest" not in c.warned:
                    c.warned.add("lanesRequest")
                    c.error("read-only", "this connection is watching " + EM + " only the Unreal that drives the panel can send lanesRequest", msg.get("id"))
                return None
            body = self.keys if want == "keys" else (self.baked[-1] if self.baked else None)
            if body is None:
                c.error("no-lanes", "StruKture has no lanes of that kind yet", msg.get("id"))
            elif msg.get("have") and msg.get("have") == body[1]:
                c.send({"v": 1, "type": "lanesUnchanged", "id": msg.get("id"), "version": body[1]})
            else:
                self.send_body(c, body[0], body[1], want, body[2])
        elif kind in PRIMARY_ONLY and c.role != "primary":
            if kind not in c.warned:
                c.warned.add(kind)
                c.error("read-only", "this connection is watching " + EM + " only the Unreal that drives the panel can send " + kind, msg.get("id"))
        elif kind == "audioRequest":
            threading.Thread(target=self._serve_audio, args=(c, msg), daemon=True).start()
        elif kind == "audioCancel":
            c.audio_cancel.set()
        return None

    def _heartbeat_take_over(self, c: Conn, take: bool) -> None:
        """takeOver acts in a heartbeat when it turns true (one hello per TAKE OVER press; a flag left on does nothing more):
        a watcher becomes the primary (role took-over), the old primary watches (role taken-over)."""
        tell = []
        with c.lock:
            with self.lock:
                edge = take and not c.said_take_over
                c.said_take_over = take
                if not edge or c.role == "primary" or not c.paired:
                    return
                old = self.primary()
                if old is not None:
                    old.role = "watcher"
                    tell.append((old, {"v": 1, "type": "role", "role": "watcher", "readOnly": True, "reason": "taken-over"}))
                c.role, c.asked_primary = "primary", True
                tell.append((c, {"v": 1, "type": "role", "role": "primary", "readOnly": False, "reason": "took-over"}))
        for conn, m in tell:
            conn.send(m)

    def _left(self, c: Conn) -> None:
        promoted = None
        with self.lock:
            was_primary = c.paired and c.role == "primary"
            c.paired = False
            if c in self.conns:
                self.conns.remove(c)
            if not was_primary or self.closed:
                return
            for w in sorted(self.paired(), key=lambda o: o.n):
                if w.asked_primary and not w.fake:      # a TEST CLIENT is never promoted
                    promoted = w
                    w.role = "primary"
                    break
        if promoted is not None:
            promoted.send({"v": 1, "type": "role", "role": "primary", "readOnly": False, "reason": "promoted"})

    # ---------------------------------------------------------------------------------- tests' view
    def mark(self) -> int:
        with self.lock:
            return len(self.received)

    def wait_for(self, type_, id_=None, timeout=3.0, since=0):
        """The first message of that type (and id) a paired client sent, from index `since`; None after `timeout`."""
        deadline = time.perf_counter() + timeout
        with self.cond:
            while True:
                for _, m in self.received[since:]:
                    if m.get("type") == type_ and (id_ is None or m.get("id") == id_):
                        return m
                left = deadline - time.perf_counter()
                if left <= 0:
                    return None
                self.cond.wait(left)

    def status(self) -> dict:
        with self.lock:
            p = self.primary()
            return {"running": not self.closed, "port": self.port, "session": self.session, "live": self.live,
                    "primary": {"connection": p.n, "clientId": p.client_id, "fake": p.fake, "host": p.hello.get("host")} if p else None,
                    "watchers": [{"connection": c.n, "clientId": c.client_id, "fake": c.fake} for c in self.paired() if c.role == "watcher"],
                    "lanes": {"keysVersion": self.keys[1] if self.keys else "", "bakedVersion": self.baked[-1][1] if self.baked else ""},
                    "received": len(self.received), "audio": dict(self.audio_sent)}

    def close(self) -> None:
        self.closed = True
        with self.lock:
            conns = list(self.conns)
        for c in conns:
            c.hard_close()
        try:
            self.sock.close()
        except OSError:
            pass


# ================================================================================================ a raw client
class Raw:
    """A bare client for checking MiniServer itself (the C++ test's FakeUnreal)."""

    def __init__(self, port):
        self.sock = socket.create_connection(("127.0.0.1", port), timeout=3)
        self.sock.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
        self.reader = fake.LineReader(self.sock)
        self.eof_seen = False

    def send(self, msg) -> None:
        self.send_raw((json.dumps(msg, ensure_ascii=False, separators=(",", ":")) + "\n").encode("utf-8"))

    def send_raw(self, data: bytes) -> None:
        try:
            self.sock.sendall(data)
        except OSError:
            pass

    def next(self, timeout=2.0):
        deadline = time.perf_counter() + timeout
        while True:
            left = deadline - time.perf_counter()
            if left <= 0 or self.eof_seen:
                return None
            text, eof = self.reader.read_line(left)
            if eof:
                self.eof_seen = True
                return None
            if text:
                return json.loads(text)

    def until(self, type_, timeout=2.0, skip_transport=True):
        deadline = time.perf_counter() + timeout
        while True:
            m = self.next(max(0.0, deadline - time.perf_counter()))
            if m is None or m.get("type") == type_:
                return m

    def eof(self, timeout=3.0) -> bool:
        deadline = time.perf_counter() + timeout
        while time.perf_counter() < deadline and self.next(max(0.01, deadline - time.perf_counter())) is not None:
            pass
        return self.eof_seen

    def pair(self, client_id="raw", role="primary", is_fake=False, token=TOKEN, extra=None):
        norm = fake.normalize_token(token)
        cn = secrets.token_hex(8)
        h = {"v": 1, "type": "hello", "clientId": client_id, "tokenId": fake.token_id(norm), "clientNonce": cn, "role": role,
             "fake": is_fake, "host": "RAW-" + client_id.upper(), "project": "Golden", **(extra or {})}
        self.send(h)
        ch = self.next()
        if not ch or ch.get("code") != "auth-challenge":
            return ch
        self.send(dict(h, proof=fake.client_proof(norm, client_id, ch["nonce"], cn), t0=time.perf_counter()))
        w = self.next()
        if w and w.get("type") == "welcome":
            w["_proofRight"] = w.get("serverProof") == fake.server_proof(norm, cn, ch["nonce"])
        return w

    def close(self) -> None:
        try:
            self.sock.close()
        except OSError:
            pass


# ================================================================================================ fixtures
SONG = {"id": "song_test", "name": "Test Song"}


def lanes_body(version="kt3st0001", kind="keys", baked=False, extra_lanes=()):
    lanes = [
        {"id": "kt1", "index": 0, "storedName": "SM_Cube8 " + GT + " Location Z [0..300]", "name": "SM_Cube8 " + GT + " Location Z [0..300]",
         "addr": "", "color": "#7dd8ff", "smooth": True, "moodKey": "name:sm_cube8 " + GT + " location z [0..300]", "nameLink": None,
         "sorted": True, "skipped": 0, "keys": [[0, 0.2, "smooth"], [4, 0.8, "bend:0.12349999"], [8, 0.5, "ease:1.5,0"], [12, 0.5, "linear"]],
         "constant": 0, "group": None},
        {"id": "kt2", "index": 1, "storedName": "PointLight1 " + GT + " Intensity [0..20000]", "name": "PointLight1 " + GT + " Intensity [0..20000]",
         "addr": "", "color": "#ffcc00", "smooth": True, "moodKey": "name:pointlight1 " + GT + " intensity [0..20000]", "nameLink": None,
         "sorted": True, "skipped": 0, "keys": [[0, 0.0, "linear"], [2, 1.0, "easeout"]], "constant": 0, "group": None},
        {"id": "kt3", "index": 2, "storedName": "Ghost " + GT + " Opacity", "name": "Ghost " + GT + " Opacity", "addr": "", "color": "#ffffff",
         "smooth": True, "moodKey": "name:ghost " + GT + " opacity", "nameLink": None, "sorted": True, "skipped": 0, "keys": [[0, 1.0]],
         "constant": 0, "group": None},
    ] + list(extra_lanes)
    for l in lanes:
        l.update(keysMoodBaked=[list(k) for k in l["keys"]] if baked else None, constantMoodBaked=0 if baked else None,
                 moodsExact=True if baked else None, moodsUp=0 if baked else None)
    return {"schema": "strukture.lanes.1", "kind": kind, "version": version, "keysVersion": "kt3st0001", "moodsVersion": None,
            "evaluator": "strukture.eval.3", "project": {"name": "Golden", "fps": "30", "fpsRational": [30, 1], "df": False},
            "song": {"id": SONG["id"], "name": SONG["name"], "analysed": True, "durationSec": 20.0, "beatDur": 0.5, "bpmExact": 120,
                     "beatDurAt0": 0.5, "detectedBeatDur": 0.5, "tempoMap": None, "channel": "stereo", "tcOffset": "01:00:00:00",
                     "tcOffsetSec": 3600, "audioPath": None, "audio": None},
            "lanes": lanes, "groups": [], "moods": [] if baked else None}


MOODS = [{"id": "mood1", "name": "Chaos", "color": "#ff8a3d", "weight": 0.3, "up": True,
          "mods": {"name:sm_cube8 " + GT + " location z [0..300]": {"gain": 1.6, "offset": -0.2, "invert": False}}}]


class FakeRun:
    """The fake in this process, on a thread, against a MiniServer; its console lines in .text()."""

    def __init__(self, server, *args, seconds=2.0):
        argv = ["--host", "127.0.0.1", "--port", str(server.port), "--token", TOKEN, "--seconds", str(seconds), "--client-id",
                "fake-" + secrets.token_hex(3), *args]
        self.opts = fake.parse_args(argv)
        self.buf = io.StringIO()
        self.out = fake.Out(json_mode=False, quiet=False, verbose=False, stream=self.buf)
        self.f = fake.FakeUnreal(self.opts, self.out, NORM, "127.0.0.1", server.port)
        self.code = None
        self.thread = threading.Thread(target=self._run, daemon=True)
        self.thread.start()

    def _run(self):
        self.code = self.f.run()

    def wait_paired(self, timeout=3.0) -> bool:
        deadline = time.perf_counter() + timeout
        while time.perf_counter() < deadline and not self.f.paired and self.thread.is_alive():
            time.sleep(0.005)
        return self.f.paired

    def until(self, pred, timeout=3.0) -> bool:
        deadline = time.perf_counter() + timeout
        while time.perf_counter() < deadline:
            with self.f.lock:
                if pred(self.f):
                    return True
            time.sleep(0.005)
        with self.f.lock:
            return bool(pred(self.f))

    def join(self, timeout=30.0):
        self.thread.join(timeout)
        return self.code

    def stop(self):
        self.f.stop()
        return self.join()

    def text(self) -> str:
        return self.buf.getvalue()


class Base(unittest.TestCase):
    def setUp(self):
        self.server = MiniServer()
        self.runs = []

    def tearDown(self):
        for r in self.runs:
            r.stop()
        self.server.close()

    def run_fake(self, *args, seconds=2.0) -> FakeRun:
        r = FakeRun(self.server, *args, seconds=seconds)
        self.runs.append(r)
        self.assertTrue(r.wait_paired(), r.text())
        return r


# ================================================================================================ the tests
class TokenTests(unittest.TestCase):
    def test_the_worked_example_and_rfc_4231(self):
        self.assertEqual(NORM, "TEST23456789ABCDEFGH")
        self.assertEqual(fake.normalize_token("test-2345-6789-abcd-efgh"), NORM)
        self.assertEqual(fake.normalize_token("o0 Il_L"), "00111")
        self.assertTrue(fake.is_token(NORM))
        self.assertFalse(fake.is_token("TEST2345"))
        self.assertFalse(fake.is_token("TEST23456789ABCDEFGU"))       # U is not in the alphabet
        self.assertEqual(fake.token_id(NORM), "260fd394")
        self.assertEqual(fake.client_proof(NORM, "fake-test", NONCE, "0a1b2c3d4e5f6071"),
                         "4675d55776b2ecf1b25443c511e71ef51a347834b42fac9325332d2e9266036a")
        self.assertEqual(fake.server_proof(NORM, "0a1b2c3d4e5f6071", NONCE), "f35450ae40c063e2f818de2423d6176c200843ebe3f9550d3ec969aecc11abb5")
        self.assertEqual(hmac.new(b"\x0b" * 20, b"Hi There", hashlib.sha256).hexdigest(),
                         "b0344c61d8db38535ca8afceaf0bf12b881dc200c9833da726e9376c2e32cff7")
        for _ in range(20):
            self.assertTrue(fake.is_token(fake.random_token()))


class DiscoveryTests(unittest.TestCase):
    """The beacon (2.13), on loopback only: a socket bound to every adapter would bring up the firewall prompt."""

    def test_the_beacon_is_heard_and_the_token_picks_the_strukture(self):
        probe = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        probe.bind(("127.0.0.1", 0))
        port = probe.getsockname()[1]
        probe.close()
        me = fake.token_id(NORM)
        beacon = {"v": 1, "type": "beacon", "app": "StruKture", "host": "FOH-LAPTOP", "project": "Demo Show", "version": "0.41.0",
                  "build": "155", "bridgePort": 47930, "address": "127.0.0.1", "interface": "Loopback", "session": "5f2c9a1e",
                  "tokenId": me, "clients": 0, "seq": 1}
        other = dict(beacon, host="STAGE-PC", session="0badc0de", tokenId="12345678", address="127.0.0.2")
        datagrams = [json.dumps(beacon).encode(), json.dumps(other).encode(), json.dumps(dict(beacon, seq=2)).encode(),
                     b'{"app":"StruKture","pad":"' + b"x" * 1600 + b'"}',          # over 1500 bytes: dropped unread
                     b'{"type":"beacon","app":"Something else"}', b"not json"]

        def send():
            time.sleep(0.2)
            s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
            for d in datagrams:
                s.sendto(d, ("127.0.0.1", port))
            s.close()

        threading.Thread(target=send, daemon=True).start()
        buf = io.StringIO()
        heard = fake.discover(fake.Out(stream=buf), port, 0.8, me, bind="127.0.0.1")
        self.assertEqual(sorted(b["host"] for b in heard), ["FOH-LAPTOP", "STAGE-PC"])     # one per session
        text = buf.getvalue()
        self.assertIn("FOH-LAPTOP " + EM + " 127.0.0.1:47930 " + EM + " project Demo Show " + EM + " StruKture 0.41.0 " + EM + " token matches", text)
        self.assertIn("STAGE-PC " + EM + " 127.0.0.2:47930 " + EM + " project Demo Show " + EM + " StruKture 0.41.0 " + EM + " another token", text)
        chosen, why = fake.pick_beacon(heard, me)
        self.assertEqual((chosen["host"], why), ("FOH-LAPTOP", ""))
        self.assertIsNone(fake.pick_beacon(heard, "00000000")[0])
        self.assertIn("no StruKture with this token answered", fake.pick_beacon(heard, "00000000")[1])
        two = heard + [dict(beacon, session="feedf00d", host="SPARE")]
        self.assertIn("several StruKture computers answered", fake.pick_beacon(two, me)[1])
        self.assertIsNone(fake.pick_beacon(heard, None, wrong_token=True)[0])             # two heard: no guess
        self.assertEqual(fake.pick_beacon(heard[:1], None, wrong_token=True)[0]["host"], heard[0]["host"])


class WrongTokenTests(Base):
    def test_1_a_wrong_token_gets_one_auth_error_then_eof(self):
        c = Raw(self.server.port)
        c.send({"v": 1, "type": "hello", "clientId": "x", "tokenId": "00000000", "clientNonce": "0a1b2c3d4e5f6071"})
        m = c.next()
        self.assertEqual((m["type"], m["code"], m["fatal"], m["retry"]), ("error", "auth", True, False))
        self.assertTrue(c.eof())
        c.close()

    def test_1_the_fake_with_wrong_token_is_refused_as_expected(self):
        buf = io.StringIO()
        with contextlib.redirect_stdout(buf):
            code = fake.main(["--host", "127.0.0.1", "--port", str(self.server.port), "--wrong-token", "--check", "--token", TOKEN])
        self.assertEqual(code, 0, buf.getvalue())
        self.assertIn("refused as expected", buf.getvalue())
        self.assertIn("CHECKS " + EM + " all passed", buf.getvalue())


class PairingTests(Base):
    def test_2_pairing_gives_welcome_transport_moods_and_the_keys_in_parts(self):
        self.server.set_transport(False, 12.0, song=SONG)
        self.server.set_moods(MOODS)
        self.server.lanes_part_chars = 700
        self.server.set_lanes(lanes_body())
        c = Raw(self.server.port)
        t = time.perf_counter()
        w = c.pair("p2")
        self.assertEqual(w["type"], "welcome")
        self.assertTrue(w["_proofRight"])
        seen = [c.next() for _ in range(3)]
        self.assertEqual([m["type"] for m in seen], ["transport", "moods", "lanesBegin"])
        self.assertEqual(seen[0]["reason"], "connect")
        begin = seen[2]
        parts = [c.until("lanesPart") for _ in range(begin["parts"])]
        self.assertEqual(c.until("lanesEnd")["version"], "kt3st0001")
        self.assertLess(time.perf_counter() - t, 0.3)
        self.assertGreater(begin["parts"], 1)
        body = "".join(p["data"] for p in parts)
        self.assertEqual(len(body.encode("utf-8")), begin["bytes"])
        self.assertEqual(json.loads(body)["version"], "kt3st0001")
        c.close()

    def test_2_the_fake_pairs_and_holds_the_lanes(self):
        self.server.set_transport(False, 12.0, song=SONG)
        self.server.set_lanes(lanes_body())
        r = self.run_fake("--primary")
        self.assertTrue(r.f.proof_ok)
        self.assertEqual(r.f.role, "primary")
        self.assertTrue(r.until(lambda f: f.keys_version == "kt3st0001"))
        self.assertIn("paired " + EM + " StruKture 0.41.0 (build mini) on MINISERVER", r.text())
        # the fake level binds two of the three lanes; Ghost is not in it
        self.assertTrue(r.until(lambda f: len(f.rows) == 3))
        self.assertEqual([x["status"] for x in r.f.rows], ["ok", "ok", "no-actor"])
        b = self.server.wait_for("bindings")
        self.assertEqual((b["rev"], b["lanesVersion"], len(b["rows"])), (1, "kt3st0001", 3))
        self.assertEqual(b["rows"][0]["target"], "SM_Cube8 " + GT + " StaticMeshComponent0 " + GT + " RelativeLocation.Z")
        self.assertEqual((b["rows"][0]["lo"], b["rows"][0]["hi"], b["rows"][0]["rangeFrom"]), (0, 300, "name"))


class ClockAndTransportTests(Base):
    def test_3_clock_eight_pings_and_a_tight_offset(self):
        self.server.set_transport(False, 1.0, song=SONG)
        r = self.run_fake(seconds=1.6)
        self.assertTrue(r.until(lambda f: f.ping_replies >= 8, 2.0))
        rtts = sorted(r.f.samples, key=lambda s: s[1])
        self.assertLess(rtts[0][1] * 1000.0, 20.0)
        best4 = [s[2] for s in rtts[:4]]
        self.assertLess((max(best4) - min(best4)) * 1000.0, 2.0)
        self.assertIn("clock " + EM + " offset", r.text())

    def test_4_thirty_transports_in_two_seconds_seq_rising(self):
        self.server.set_transport(True, 0.0, song=SONG)
        r = self.run_fake(seconds=2.2)
        self.assertEqual(r.join(), 0, r.text())
        self.assertGreaterEqual(r.f.transports, 30)
        self.assertLessEqual(max(r.f.gaps), 150.0)
        self.assertTrue(r.f.seq_ok)

    def test_5_play_pause_and_a_paused_seek_arrive_at_once(self):
        self.server.set_transport(False, 5.0, song=SONG)
        c = Raw(self.server.port)
        self.assertEqual(c.pair("p5")["type"], "welcome")

        def arrives(reason, pred):
            t = time.perf_counter()
            while time.perf_counter() - t < 1.0:
                m = c.until("transport", 1.0)
                if m and m["reason"] == reason and pred(m):
                    return (time.perf_counter() - t) * 1000.0
            return 1e9

        time.sleep(0.1)
        self.server.set_transport(True, 5.0, song=SONG)
        self.assertLess(arrives("play", lambda m: m["playing"]), 40.0)
        self.server.set_transport(False, 6.0, song=SONG)
        self.assertLess(arrives("pause", lambda m: not m["playing"]), 40.0)
        self.server.set_transport(False, 30.0, song=SONG)
        self.assertLess(arrives("seek", lambda m: abs(m["positionSec"] - 30.0) < 1e-9), 40.0)
        # a seek while playing never shows playing: false
        self.server.set_transport(True, 30.0, song=SONG)
        time.sleep(0.12)
        self.server.set_transport(True, 50.0, song=SONG)
        t = time.perf_counter()
        while time.perf_counter() - t < 0.3:
            m = c.until("transport", 0.5)
            self.assertTrue(m["playing"], m)
        c.close()

    def test_6_rate_125_consecutive_ticks_agree(self):
        self.server.set_transport(True, 10.0, rate=1.25, song=SONG)
        r = self.run_fake(seconds=1.5)
        self.assertEqual(r.join(), 0, r.text())
        errs = [abs(e) for _, e in r.f.extrap]
        self.assertGreaterEqual(len(errs), 15)
        self.assertLessEqual(max(errs), 1.0)
        # and the fake follows the playhead: its applied position is the song's at the moment
        self.assertTrue(r.f.ever_played)


class LanesAndHelloTests(Base):
    def test_7_lanes_request_with_the_current_version_is_unchanged(self):
        self.server.set_transport(False, 0.0, song=SONG)
        self.server.set_lanes(lanes_body())
        c = Raw(self.server.port)
        c.pair("p7")
        c.until("lanesEnd")
        c.send({"v": 1, "type": "lanesRequest", "id": "l1", "kind": "keys", "have": "kt3st0001"})
        self.assertEqual(c.until("lanesUnchanged"), {"v": 1, "type": "lanesUnchanged", "id": "l1", "version": "kt3st0001"})
        c.send({"v": 1, "type": "lanesRequest", "id": "l2", "kind": "baked"})
        self.assertEqual(c.until("error")["code"], "no-lanes")
        c.close()

    def test_8_the_heartbeat_reaches_the_server_with_its_fields(self):
        self.server.set_transport(True, 0.0, song=SONG)
        self.server.set_lanes(lanes_body())
        mark = self.server.mark()
        r = self.run_fake("--primary", seconds=3.0)
        t = time.perf_counter()
        h = self.server.wait_for("hello", timeout=1.5, since=mark)
        self.assertIsNotNone(h)
        self.assertLessEqual(time.perf_counter() - t, 1.5)
        for k in ("app", "plugin", "engine", "host", "os", "project", "level", "levelVersion", "mode", "role", "fake", "live", "following",
                  "playing", "song", "lanesVersion", "moodsVersion", "applied", "missing", "problems", "feedErrMs", "appliedMonoSec",
                  "appliedPositionSec", "appliedAgoMs", "fps", "clock", "bindingsRev"):
            self.assertIn(k, h)
        self.assertEqual((h["app"], h["plugin"], h["engine"], h["fake"], h["mode"], h["fps"]), ("StruKture fake Unreal", fake.FAKE_VERSION, "none", True, "editor", 60.0))
        self.assertEqual(set(h["clock"]), {"offsetMs", "rttMs", "samples"})
        self.assertNotIn("tokenId", h)
        self.assertNotIn("proof", h)
        r.stop()

    def test_8_a_keys_body_plays_only_under_a_transport_of_its_own_song(self):
        nxt = {"id": "song_next", "name": "Next Song"}
        body_next = lanes_body(version="kn3xt0001")
        body_next["song"] = dict(body_next["song"], **nxt)
        tr_song = lambda f: ((f.tr or {}).get("song") or {}).get("id")  # noqa: E731

        def holds(r, seconds=0.3):
            """The fake applies nothing for `seconds` (it applies 60 times a second: the first 50 ms are its last frame's)."""
            time.sleep(0.05)
            deadline = time.perf_counter() + seconds
            while time.perf_counter() < deadline:
                with r.f.lock:
                    if r.f.applying:
                        return False
                time.sleep(0.005)
            return True

        self.server.set_transport(False, 5.0, song=SONG)
        self.server.set_lanes(lanes_body())
        r = self.run_fake("--primary", seconds=6.0)
        self.assertTrue(r.until(lambda f: f.applying, 3.0), r.text())
        # a song change: the next song's lanes are in and named by the transport, which still names the song before
        self.server.set_lanes(body_next)
        self.assertTrue(r.until(lambda f: f.keys_version == "kn3xt0001" and (f.tr or {}).get("lanesVersion") == "kn3xt0001", 2.0), r.text())
        self.assertTrue(holds(r), "the next song's lanes were applied at the previous song's playhead")
        self.server.set_transport(False, 0.0, song=nxt)
        self.assertTrue(r.until(lambda f: f.applying and tr_song(f) == "song_next", 2.0), r.text())
        # back to the first song, whose lanes StruKture cannot send (over 4 MB): the transport names it, the lanes version
        # is still the other song's body — held, never that song's lanes at this song's playhead
        self.server.set_transport(False, 30.0, song=SONG)
        self.assertTrue(r.until(lambda f: tr_song(f) == SONG["id"], 2.0), r.text())
        self.assertTrue(holds(r), "another song's lanes were applied under this song's transport")
        with r.f.lock:
            self.assertEqual(r.f.tr.get("lanesVersion"), r.f.keys_version)
        r.stop()


class RequestTests(Base):
    def test_9_inspect_is_answered_with_the_fake_level(self):
        self.server.set_transport(False, 0.0, song=SONG)
        self.run_fake("--primary", seconds=3.0)
        rid = self.server.ask_inspect()
        a = self.server.wait_for("inspect", rid)
        self.assertTrue(a["ok"])
        self.assertEqual([x["name"] for x in a["actors"]], ["SM_Cube8", "PointLight1", "CineCameraActor1", "BP_Strobe"])
        self.assertEqual((a["propertiesListed"], a["propertiesMatching"], a["truncated"]), (11, 11, False))
        self.assertEqual(a["actors"][1]["mobility"], "Static")
        rid = self.server.ask_inspect("light", 2)
        a = self.server.wait_for("inspect", rid)
        self.assertEqual((a["propertiesListed"], a["propertiesMatching"], a["truncated"]), (2, 4, True))

    def test_10_bake_exists_then_replaces_with_expect_and_notes_the_static_light(self):
        self.server.set_transport(False, 0.0, song=SONG)
        self.server.set_lanes(lanes_body())
        r = self.run_fake("--primary", "--bake-exists", seconds=8.0)
        self.server.set_lanes(lanes_body("v0ba4ed01", "baked", baked=True), kind="baked")
        self.assertTrue(r.until(lambda f: "v0ba4ed01" in f.baked))
        rid = self.server.ask_bake()
        rep = self.server.wait_for("bakeReport", rid, timeout=5)
        self.assertEqual((rep["ok"], rep["code"]), (False, "exists"))
        ex = rep["existing"]
        self.assertEqual((ex["songId"], ex["songName"], ex["project"], ex["editedInSequencer"], ex["revision"]), (SONG["id"], SONG["name"], "StruKture fake", False, "1"))
        for k in ("bakedAt", "lanesVersion"):
            self.assertIn(k, ex)
        # REPLACE without expect is refused too; with the revision it holds, it is replaced
        rid = self.server.ask_bake(replace=True)
        self.assertEqual(self.server.wait_for("bakeReport", rid, timeout=5)["code"], "exists")
        rid = self.server.ask_bake(replace=True, expect={"assetPath": rep["assetPath"], "revision": "1"}, startAt="timecode", tcOffset="01:00:00:00")
        ok = self.server.wait_for("bakeReport", rid, timeout=10)
        self.assertTrue(ok["ok"], ok)
        self.assertEqual((ok["revision"], ok["assetPath"], ok["fps"], ok["frames"], ok["startTimecode"]), ("2", "/Game/StruKtureFake/StruKture_Test", [30, 1], 601, "01:00:00:00"))
        self.assertEqual(ok["selfCheck"]["reference"], "keysMoodBaked")
        self.assertEqual([x["laneId"] for x in ok["lanes"]], ["kt1", "kt2"])
        self.assertEqual([x["laneId"] for x in ok["skipped"]], ["kt3"])
        self.assertIn("PointLight1 is Static: set the light to Movable, or it will not animate", ok["notes"])
        stages = [m.get("stage") for _, m in self.server.received if m.get("type") == "bakeProgress" and m.get("id") == rid]
        self.assertEqual(stages, ["binding", "writing keys", "checking every frame"])
        # a cancel for a bake that is not running is answered, not ignored
        cid = self.server.request("bakeCancel", {"bake": "u99"})
        self.assertFalse(self.server.wait_for("ack", cid)["ok"])
        oid = self.server.request("openAsset", {"assetPath": ok["assetPath"]})
        self.assertTrue(self.server.wait_for("ack", oid)["ok"])

    def test_10_a_bake_asks_for_the_baked_lanes_it_does_not_hold(self):
        self.server.set_transport(False, 0.0, song=SONG)
        r = self.run_fake("--primary", seconds=6.0)
        with self.server.lock:
            self.server.baked.append((json.dumps(lanes_body("v0ba4ed02", "baked", baked=True)), "v0ba4ed02", SONG["id"]))
        rid = self.server.ask_bake(lanesVersion="v0ba4ed02", assetName="Asked_For")
        self.assertIsNotNone(self.server.wait_for("lanesRequest", timeout=3))
        rep = self.server.wait_for("bakeReport", rid, timeout=8)
        self.assertTrue(rep["ok"], rep)
        self.assertEqual(rep["lanesVersion"], "v0ba4ed02")
        self.assertIsNotNone(r)


class AudioTests(Base):
    def _song_file(self, n=600000):
        d = tempfile.TemporaryDirectory()
        self.addCleanup(d.cleanup)
        p = Path(d.name) / "Test Song.wav"
        p.write_bytes(random.Random(11).randbytes(n) if hasattr(random.Random, "randbytes") else os.urandom(n))
        return p, Path(d.name)

    def test_11_audio_arrives_in_13_chunks_and_its_sha256_matches(self):
        path, folder = self._song_file()
        self.server.set_audio(path, SONG["id"])
        self.server.set_transport(False, 0.0, song=SONG)
        cache = folder / "cache"
        r = self.run_fake("--primary", "--fetch-audio", str(cache), seconds=5.0)
        self.assertTrue(r.until(lambda f: f.audio["state"] == "done", 5.0), r.text())
        res = r.f.audio["result"]
        sha = hashlib.sha256(path.read_bytes()).hexdigest()
        self.assertEqual((res["ok"], res["bytes"], res["sha256"]), (True, 600000, sha))
        self.assertEqual(self.server.audio_sent["chunks"], 13)
        self.assertEqual((cache / (sha + ".wav")).read_bytes(), path.read_bytes())
        self.assertIn("sha256 matches", r.text())

    def test_11_while_the_show_runs_audio_is_refused_and_asked_again(self):
        path, _ = self._song_file(70000)
        self.server.set_audio(path, SONG["id"])
        self.server.set_transport(False, 0.0, song=SONG)
        self.server.show_running = "Art-Net timecode out is sending"
        r = self.run_fake("--primary", "--audio", seconds=8.0)
        self.assertTrue(r.until(lambda f: f.audio["refused"] >= 1, 3.0), r.text())
        # the refusal names what sends the show (verdict V1), and the fake says what StruKture said
        self.assertIn("audio refused " + EM + " StruKture is sending the show (Art-Net timecode out is sending); asking again in 2 s, "
                      "or at once when it pauses", r.text())
        self.server.show_running = ""
        self.assertTrue(r.until(lambda f: f.audio["state"] == "done", 5.0), r.text())
        self.assertTrue(r.f.audio["result"]["ok"])

    def test_11_a_watcher_does_not_fetch_audio(self):
        path, _ = self._song_file(1000)
        self.server.set_audio(path, SONG["id"])
        self.server.set_transport(False, 0.0, song=SONG)
        c = Raw(self.server.port)
        c.pair("real-primary")
        r = self.run_fake("--primary", "--audio", "--check", seconds=1.0)
        self.assertEqual(r.f.role, "watcher")
        self.assertEqual(r.join(), 1)                       # the audio check fails, saying it needs to drive the panel
        self.assertEqual(r.f.checks["audio sha256"]["value"], "watching")
        self.assertEqual(self.server.audio_sent["requests"], 0)
        c.close()


class RoleTests(Base):
    def test_12_watchers_busy_and_replace(self):
        self.server.set_transport(False, 0.0, song=SONG)
        p = Raw(self.server.port)
        self.assertEqual(p.pair("primary-1")["role"], "primary")
        r = self.run_fake(seconds=6.0)                     # without --primary the fake watches
        self.assertEqual((r.f.role, r.f.welcome["readOnly"]), ("watcher", True))
        self.assertEqual(r.f.welcome["primary"], {"host": "RAW-PRIMARY-1", "project": "Golden"})
        watchers = [Raw(self.server.port) for _ in range(7)]
        for i, w in enumerate(watchers):
            self.assertEqual(w.pair("watcher-%d" % i, role="watcher")["role"], "watcher")
        ninth = Raw(self.server.port)
        m = ninth.pair("watcher-9", role="watcher")
        self.assertEqual((m["code"], m["fatal"]), ("busy", True))
        self.assertTrue(ninth.eof())
        # the same clientId again replaces its old connection at once
        again = Raw(self.server.port)
        self.assertEqual(again.pair("watcher-0", role="watcher")["role"], "watcher")
        bye = watchers[0].until("bye")
        self.assertEqual(bye["reason"], "replaced")
        self.assertTrue(watchers[0].eof())
        # a watcher's bindings are read-only (said once)
        again.send({"v": 1, "type": "bindings", "rev": 1, "rows": []})
        err = again.until("error")
        self.assertEqual(err["code"], "read-only")
        # the primary leaves: a fake is never promoted, and no watcher here asked to drive
        p.close()
        time.sleep(0.3)
        self.assertEqual(r.f.role, "watcher")
        for w in watchers + [again, ninth]:
            w.close()

    def test_12_a_fake_primary_is_demoted_when_a_real_unreal_asks(self):
        self.server.set_transport(False, 0.0, song=SONG)
        r = self.run_fake("--primary", seconds=4.0)
        self.assertEqual(r.f.role, "primary")
        real = Raw(self.server.port)
        self.assertEqual(real.pair("real")["role"], "primary")
        self.assertTrue(r.until(lambda f: f.role == "watcher"))
        self.assertIn("now watching (another Unreal took it over)", r.text())
        real.close()

    def test_13_a_line_over_4_mb_is_too_big_and_closes(self):
        self.server.set_transport(False, 0.0, song=SONG)
        c = Raw(self.server.port)
        c.pair("big")
        c.send_raw(b'{"v":1,"type":"hello","pad":"' + b"x" * (5 * 1024 * 1024) + b'"}\n')
        m = c.until("error", 5.0)
        self.assertEqual((m["code"], m["fatal"]), ("too-big", True))
        self.assertTrue(c.eof())
        c.close()

    def test_13_only_strict_json_in_valid_utf8_is_read(self):
        """W1 (section 4): a line is read only as one strict JSON object in valid UTF-8 - parse_line, and the reference
        server with it, refuse what StruKture refuses as bad-json."""
        bs = chr(92)                                                      # a backslash
        for bad in ("{'a':1}", '{"a":01}', '{"a":1.}', '{"a":.5}', '{"a":+1}', '{"a":NaN}', '{"a":Infinity}', '{"a":1,}',
                    '{"a":1} x', '{"a":"' + bs + 'q"}', '{"a":"' + chr(1) + '"}', '{"a":[1]'):
            self.assertIsNone(fake.parse_line(bad), bad)
        self.assertEqual(fake.parse_line('{"a":[1,-0.5e+3,"' + bs + 'u0041' + bs + '/"],"b":null} '), {"a": [1, -500.0, "A/"], "b": None})
        self.server.set_transport(False, 0.0, song=SONG)
        c = Raw(self.server.port)
        c.pair("strict")
        c.send_raw(b'{"v":1,"type":"bindings","pad":"' + bytes([0xC1, 0x9B]) + b'"}\n')   # an overlong '[': not UTF-8
        m = c.until("error", 3.0)
        self.assertEqual((m["code"], m["fatal"]), ("bad-json", False))
        c.close()


@unittest.skipUnless(FIXTURE.is_file(), "scripts/notch/eval3_conformance.json not found")
class ConformanceTests(unittest.TestCase):
    def test_14_the_fixture_through_the_fakes_evaluator(self):
        buf = io.StringIO()
        out = fake.Out(stream=buf)
        self.assertEqual(fake.run_conformance(FIXTURE, out), 0, buf.getvalue())
        self.assertIn("conformance " + EM + " every case agrees", buf.getvalue())

    def test_14_the_command_line(self):
        buf = io.StringIO()
        with contextlib.redirect_stdout(buf):
            self.assertEqual(fake.main(["--conformance", str(FIXTURE)]), 0)
        self.assertIn("every case agrees", buf.getvalue())


class SubprocessTests(Base):
    def test_15_check_json_audio_primary_against_a_show_that_plays_then_stops(self):
        d = tempfile.TemporaryDirectory()
        self.addCleanup(d.cleanup)
        song_file = Path(d.name) / "Test Song.mp3"
        song_file.write_bytes(os.urandom(200000))
        self.server.set_audio(song_file, SONG["id"])
        self.server.set_lanes(lanes_body())
        self.server.set_transport(True, 0.0, song=SONG)
        threading.Timer(1.5, lambda: self.server.set_transport(False, self.server.position_at(time.perf_counter()), song=SONG)).start()
        env = dict(os.environ, PYTHONIOENCODING="utf-8")
        env.pop("STRUKTURE_BRIDGE_TOKEN", None)
        p = subprocess.run([sys.executable, "-B", str(FAKE), "--host", "127.0.0.1", "--port", str(self.server.port), "--token", TOKEN,
                            "--check", "--json", "--audio", "--primary", "--seconds", "3"], capture_output=True, text=True, timeout=60, env=env)
        lines = [l for l in p.stdout.splitlines() if l.strip()]
        self.assertTrue(lines, p.stderr)
        for l in lines:
            json.loads(l)                                  # every line is JSON
        summary = json.loads(lines[-1])
        self.assertEqual(p.returncode, 0, p.stdout + p.stderr)
        self.assertEqual((summary["event"], summary["paired"], summary["role"], summary["version"]), ("summary", True, "primary", "0.41.0"))
        self.assertTrue(summary["audio"]["ok"])
        self.assertEqual(summary["audio"]["bytes"], 200000)
        for name, c in summary["checks"].items():
            self.assertIsNot(c["ok"], False, "%s: %s" % (name, c))
        self.assertTrue(summary["checks"]["extrapolation"]["ok"])
        self.assertGreaterEqual(summary["transports"], 45)
        self.assertEqual(summary["lanesVersion"], "kt3st0001")


def bare_fake(*args) -> "fake.FakeUnreal":
    """A FakeUnreal that is never run: for its rules (following, hellos, audio backoff) on their own."""
    opts = fake.parse_args(["--host", "127.0.0.1", "--token", TOKEN, "--client-id", "fake-unit", *args])
    return fake.FakeUnreal(opts, fake.Out(stream=io.StringIO()), NORM, "127.0.0.1", 1)


class FollowingTests(unittest.TestCase):
    """Section 9: right after a play, a seek or a loop wrap monoSec is ahead, positionSec the target (held until then)."""

    def test_17_position_holds_before_mono_sec_and_never_runs_backwards(self):
        f = bare_fake()
        now = time.perf_counter()
        f.samples = [(now, 0.0001, 0.0)]                   # StruKture's clock = this one
        f.tr = {"playing": True, "positionSec": 10.0, "monoSec": now + 0.5, "rate": 1.0, "durationSec": 200.0, "loop": None}
        self.assertEqual(f.position_at(now), 10.0)          # held at the target, not 9.5
        self.assertEqual(f.position_at(now + 0.25), 10.0)
        self.assertAlmostEqual(f.position_at(now + 1.0), 10.5, places=9)
        f.tr = dict(f.tr, playing=False, monoSec=now - 3.0)
        self.assertEqual(f.position_at(now), 10.0)          # paused: the position as it is

    def test_17_a_seek_held_for_its_hold_sec_arrives_playing_with_mono_sec_ahead(self):
        server = MiniServer()
        self.addCleanup(server.close)
        server.set_transport(True, 5.0, song=SONG)
        c = Raw(server.port)
        self.addCleanup(c.close)
        self.assertEqual(c.pair("hold")["type"], "welcome")
        time.sleep(0.1)
        server.set_transport(True, 30.0, song=SONG, hold=0.3)
        t = time.perf_counter()
        seen = []
        while time.perf_counter() - t < 0.45:
            m = c.until("transport", 0.5)
            if m and abs(m["positionSec"] - 30.0) < 1e-6:
                seen.append(m)
        self.assertTrue(seen, "the held seek never came")
        first = seen[0]
        self.assertTrue(first["playing"])
        self.assertEqual(first["reason"], "seek")
        self.assertGreater(first["monoSec"], t + 0.2)        # ahead: the target is heard at monoSec
        for m in seen:                                       # every line in the hold says the same
            self.assertAlmostEqual(m["monoSec"], first["monoSec"], places=5)


class PairingRuleTests(Base):
    """Section 5: pairing lines up to 64 KiB; between the challenge and the proof only a hello carrying proof counts."""

    def test_18_a_pairing_hello_with_200_missing_ids_pairs_and_one_over_64_kib_is_too_big(self):
        self.server.set_transport(False, 0.0, song=SONG)
        c = Raw(self.server.port)
        missing = ["kt%05d" % i for i in range(200)]
        w = c.pair("big-hello", extra={"missing": missing, "note": "x" * 40000})
        self.assertEqual(w["type"], "welcome", w)
        c.close()
        d = Raw(self.server.port)
        d.send({"v": 1, "type": "hello", "clientId": "huge", "tokenId": fake.token_id(NORM), "clientNonce": "0a1b2c3d4e5f6071",
                "note": "x" * (PRE_PAIR_LINE + 10)})
        m = d.next(3.0)
        self.assertEqual((m["code"], m["message"], m["fatal"]), ("too-big", TOO_BIG, True))
        self.assertTrue(d.eof())
        d.close()

    def test_18_a_time_ping_or_an_early_heartbeat_before_the_proof_is_ignored(self):
        c = Raw(self.server.port)
        cn = "0a1b2c3d4e5f6071"
        h = {"v": 1, "type": "hello", "clientId": "early", "tokenId": fake.token_id(NORM), "clientNonce": cn, "role": "primary"}
        c.send(h)
        ch = c.next()
        self.assertEqual(ch["code"], "auth-challenge")
        c.send({"v": 1, "type": "time", "id": 1, "t0": time.perf_counter()})       # early: not a wrong token
        c.send(dict(h, live=False, following=True))                                # a heartbeat with no proof
        c.send({"v": 1, "type": "somethingNew"})
        c.send(dict(h, proof=fake.client_proof(NORM, "early", ch["nonce"], cn), t0=time.perf_counter()))
        w = c.next()
        self.assertEqual(w["type"], "welcome", w)
        c.close()


class TakeOverTests(Base):
    """Section 6: takeOver in a heartbeat acts when it turns true; a takeover with 8 watching is busy."""

    def test_19_take_over_in_a_heartbeat_once_per_press(self):
        self.server.set_transport(False, 0.0, song=SONG)
        p = Raw(self.server.port)
        self.assertEqual(p.pair("p19")["role"], "primary")
        w = Raw(self.server.port)
        self.assertEqual(w.pair("w19", role="watcher")["role"], "watcher")
        w.send({"v": 1, "type": "hello", "clientId": "w19", "takeOver": True})
        self.assertEqual(w.until("role"), {"v": 1, "type": "role", "role": "primary", "readOnly": False, "reason": "took-over"})
        self.assertEqual(p.until("role")["reason"], "taken-over")
        w.send({"v": 1, "type": "hello", "clientId": "w19", "takeOver": True})        # the flag left on: nothing more
        p.send({"v": 1, "type": "hello", "clientId": "p19", "takeOver": False})
        time.sleep(0.2)
        self.assertEqual(self.server.status()["primary"]["clientId"], "w19")
        p.send({"v": 1, "type": "hello", "clientId": "p19", "takeOver": True})        # p presses TAKE OVER
        self.assertEqual(p.until("role")["reason"], "took-over")
        self.assertEqual(w.until("role")["reason"], "taken-over")
        p.close()
        w.close()

    def test_19_a_take_over_while_8_watch_is_busy(self):
        self.server.set_transport(False, 0.0, song=SONG)
        p = Raw(self.server.port)
        p.pair("p-busy")
        watchers = [Raw(self.server.port) for _ in range(8)]
        for i, w in enumerate(watchers):
            self.assertEqual(w.pair("wb-%d" % i, role="watcher")["role"], "watcher")
        t = Raw(self.server.port)
        m = t.pair("taker", extra={"takeOver": True})
        self.assertEqual((m["code"], m["fatal"]), ("busy", True))
        self.assertEqual(self.server.status()["primary"]["clientId"], "p-busy")
        for c in watchers + [p, t]:
            c.close()

    def test_19_the_fake_says_take_over_only_when_it_pairs_and_at_most_200_missing(self):
        f = bare_fake("--take-over")
        f.rows = [{"laneId": "kt%d" % i, "status": "no-actor"} for i in range(250)]
        self.assertTrue(f.hello_fields(pairing=True)["takeOver"])
        beat = f.hello_fields()
        self.assertFalse(beat["takeOver"])
        self.assertEqual(len(beat["missing"]), 200)


class MoodsRuleTests(Base):
    """Section 10: the moods message goes again whenever its version, keysVersion or song changes; at most 1 MiB whole."""

    def test_20_moods_again_for_a_new_keys_version_or_song_and_never_over_1_mib(self):
        self.server.set_transport(False, 0.0, song=SONG)
        self.server.set_moods(MOODS, "m1", "kA", "song_a")
        c = Raw(self.server.port)
        self.assertEqual(c.pair("moods")["type"], "welcome")
        self.assertEqual(c.until("moods")["keysVersion"], "kA")
        self.server.set_moods(MOODS, "m1", "kA", "song_a")                     # nothing changed: nothing sent
        self.server.set_moods(MOODS, "m1", "kB", "song_a")                     # a lane edit, the same moods
        m = c.until("moods")
        self.assertEqual((m["version"], m["keysVersion"], m["song"]), ("m1", "kB", "song_a"))
        self.server.set_moods(MOODS, "m1", "kC", "song_b")                     # a song change, the same moods
        m = c.until("moods")
        self.assertEqual((m["version"], m["keysVersion"], m["song"]), ("m1", "kC", "song_b"))
        big = [dict(MOODS[0], mods={"name:lane %d" % i: {"gain": 1.6, "offset": -0.3, "invert": False} for i in range(30000)})]
        r = self.server.set_moods(big, "m2", "kC", "song_b")
        self.assertEqual((r["ok"], r["error"]), (False, "too-big"))
        self.assertEqual(self.server.moods[1], "m1")                          # the last moods that fit stay
        c.close()


class BakeCancelTests(Base):
    """Section 12: an ok ack of a bakeCancel ends the bake, so the fake sends it only once the bake has stopped."""

    def test_21_a_cancel_is_acked_once_the_bake_has_stopped(self):
        self.server.set_transport(False, 0.0, song=SONG)
        self.run_fake("--primary", seconds=8.0)
        rid = self.server.ask_bake(lanesVersion="v0n0tsent", assetName="Cancel_Me")     # it waits for lanes that never come
        self.assertIsNotNone(self.server.wait_for("lanesRequest", timeout=3))
        cid = self.server.request("bakeCancel", {"bake": rid})
        ack = self.server.wait_for("ack", cid, timeout=5)
        self.assertTrue(ack["ok"], ack)
        rep = self.server.wait_for("bakeReport", rid, timeout=1)
        self.assertEqual((rep["ok"], rep["code"]), (False, "cancelled"))
        order = [m.get("type") for _, m in self.server.received if m.get("id") in (rid, cid) and m.get("type") in ("ack", "bakeReport")]
        self.assertEqual(order, ["bakeReport", "ack"])                              # the bake had stopped before the ack


class AudioBackoffTests(unittest.TestCase):
    """Section 13: no message says when the show stops - the fake waits 2 s, then doubles, up to 30 s; a pause asks at once."""

    def test_22_show_running_refusals_back_off_and_a_pause_asks_at_once(self):
        f = bare_fake("--primary", "--audio")
        waits = [f._audio_backoff() for _ in range(7)]
        self.assertEqual(waits, [2, 4, 8, 16, 30, 30, 30])
        self.assertEqual((f.audio["state"], f.audio["refused"]), ("refused", 7))
        playing = {"v": 1, "type": "transport", "seq": 1, "monoSec": 1.0, "positionSec": 3.0, "playing": True, "rate": 1.0, "live": True, "song": SONG}
        f.tr, f.last_seq = playing, 1
        t = time.perf_counter()
        f._on_transport(t, dict(playing, seq=2, playing=False, reason="pause"))
        self.assertEqual(f.audio["next_ask"], t)


class TokenSourceTests(unittest.TestCase):
    """Section 19: StruKture's own unreal-bridge.json lends its token only to a run aimed at this computer."""

    def _file(self, running):
        d = tempfile.TemporaryDirectory()
        self.addCleanup(d.cleanup)
        p = Path(d.name) / "unreal-bridge.json"
        p.write_text(json.dumps({"v": 1, "token": TOKEN, "running": running}), encoding="utf-8")
        return p

    def _find(self, files, host_is_local, host_given):
        opts = fake.parse_args(["--seconds", "1"])
        saved = fake.token_files
        env = os.environ.pop("STRUKTURE_BRIDGE_TOKEN", None)
        fake.token_files = lambda: files
        try:
            return fake.find_token(opts, host_is_local, interactive=False, host_given=host_given)
        finally:
            fake.token_files = saved
            if env is not None:
                os.environ["STRUKTURE_BRIDGE_TOKEN"] = env

    def test_23_the_local_file_only_for_this_computer(self):
        idle, running = self._file(False), self._file(True)
        self.assertEqual(self._find([idle], False, False), (None, None))        # no --host, its bridge is off: not lent
        tok, src = self._find([running], False, False)                          # no --host, its bridge runs here
        self.assertEqual(tok, NORM)
        self.assertIn("the StruKture on this computer", src)
        self.assertEqual(self._find([running], False, True), (None, None))      # --host names another computer
        self.assertEqual(self._find([idle], True, True)[0], NORM)               # --host names this computer


class DiscoveryRuleTests(unittest.TestCase):
    def test_24_a_connect_listens_its_whole_window_so_a_copy_heard_first_is_no_guess(self):
        """W7: with an Unreal driving its panel StruKture beacons every 10 s, so a copy of its beacon (same session and
        tokenId, another address) can come first. The fake listens the whole window and refuses one session at two
        addresses; it used to stop 1.5 s after the first match and connect to the copy."""
        probe = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        probe.bind(("127.0.0.1", 0))
        port = probe.getsockname()[1]
        probe.close()
        me = fake.token_id(NORM)
        beacon = {"v": 1, "type": "beacon", "app": "StruKture", "host": "FOH-LAPTOP", "project": "Demo Show", "version": "0.41.0",
                  "build": "155", "bridgePort": 47930, "address": "192.168.1.5", "interface": "Ethernet 2", "session": "5f2c9a1e",
                  "tokenId": me, "clients": 1, "seq": 1}
        copy = dict(beacon, address="192.168.1.66")

        def send():
            s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
            time.sleep(0.2)
            s.sendto(json.dumps(copy).encode(), ("127.0.0.1", port))           # the copy first
            time.sleep(0.9)
            s.sendto(json.dumps(beacon).encode(), ("127.0.0.1", port))         # the real one later in the window
            s.close()

        threading.Thread(target=send, daemon=True).start()
        t = time.perf_counter()
        heard = fake.discover(fake.Out(stream=io.StringIO()), port, 1.6, me, bind="127.0.0.1")
        self.assertGreaterEqual(time.perf_counter() - t, 1.6)                   # the whole window, not 1.5 s after the copy
        self.assertEqual([b["_addresses"] for b in heard], [["192.168.1.5", "192.168.1.66"]])
        chosen, why = fake.pick_beacon(heard, me)
        self.assertIsNone(chosen)
        self.assertIn("192.168.1.5 and 192.168.1.66", why)
        one = [dict(beacon, address="192.168.1.66", _addresses=["192.168.1.5"])]
        self.assertEqual(fake.pick_beacon(one, me)[0]["address"], "192.168.1.5")     # the address it was heard at

    def test_24_a_strukture_heard_at_127_0_0_1_is_reached_there_whatever_else_carried_its_token(self):
        """X3: StruKture's own beacon heard on loopback plus a copy from the show network (same session, another address)
        used to pick the copy: loopback did not count as an address. A session heard at 127.0.0.1 is the StruKture on this
        computer, and 127.0.0.1 is where to connect - its bridge always listens there, and no relay can sit in between."""
        probe = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        probe.bind(("127.0.0.1", 0))
        port = probe.getsockname()[1]
        probe.close()
        me = fake.token_id(NORM)
        real = {"v": 1, "type": "beacon", "app": "StruKture", "host": "FOH-LAPTOP", "project": "Demo Show", "version": "0.41.0",
                "build": "155", "bridgePort": 47930, "address": "127.0.0.1", "interface": "this computer", "session": "5f2c9a1e",
                "tokenId": me, "clients": 1, "seq": 1}
        copy = dict(real, address="192.168.1.66", interface="Ethernet 2")
        for first, second in ((real, copy), (copy, real)):
            def send(first=first, second=second):
                s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
                time.sleep(0.1)
                s.sendto(json.dumps(first).encode(), ("127.0.0.1", port))
                time.sleep(0.1)
                s.sendto(json.dumps(second).encode(), ("127.0.0.1", port))
                s.close()

            threading.Thread(target=send, daemon=True).start()
            buf = io.StringIO()
            heard = fake.discover(fake.Out(stream=buf), port, 0.5, me, bind="127.0.0.1")
            self.assertEqual([b["_addresses"] for b in heard], [["127.0.0.1", "192.168.1.66"]])
            self.assertIn("FOH-LAPTOP " + EM + " 127.0.0.1:47930", buf.getvalue())          # each address heard is listed
            self.assertIn("FOH-LAPTOP " + EM + " 192.168.1.66:47930", buf.getvalue())
            chosen, why = fake.pick_beacon(heard, me)
            self.assertEqual((chosen["address"], chosen["bridgePort"], why), ("127.0.0.1", 47930, ""))
        # its network address and a copy beside the loopback one; another session with the token on the network
        for b in ([dict(real, _addresses=["127.0.0.1", "192.168.1.5", "192.168.1.66"])],
                  [dict(real, _addresses=["127.0.0.1"]), dict(copy, session="0badc0de", _addresses=["192.168.1.66"])]):
            self.assertEqual(fake.pick_beacon(b, me)[0]["address"], "127.0.0.1")
        # two sessions at 127.0.0.1 are no guess; with no loopback the rule is unchanged
        self.assertIn("several StruKture computers answered",
                      fake.pick_beacon([dict(real, _addresses=["127.0.0.1"]), dict(real, session="0badc0de", _addresses=["127.0.0.1"])], me)[1])
        self.assertIsNone(fake.pick_beacon([dict(copy, _addresses=["192.168.1.5", "192.168.1.66"])], me)[0])


class SameComputerTests(Base):
    """P10: on StruKture's own computer its unreal-bridge.json finds it, not the beacon. StruKture's beacon to 127.0.0.1 is
    one unicast datagram and Windows hands it to one listener only: with StruKture Link listening, the fake heard none."""

    def _file(self, running=True, token=TOKEN):
        d = tempfile.TemporaryDirectory()
        self.addCleanup(d.cleanup)
        p = Path(d.name) / "unreal-bridge.json"
        p.write_text(json.dumps({"v": 1, "app": "StruKture", "token": token, "running": running, "port": self.server.port if running else 0,
                                 "interface": "127.0.0.1"}), encoding="utf-8")
        return p

    def _main(self, files, *args):
        listened = []
        saved_files, saved_discover = fake.token_files, fake.discover
        fake.token_files = lambda: files
        fake.discover = lambda out, port, seconds, my_id, bind="": listened.append(seconds) or []      # no beacon reaches it
        buf = io.StringIO()
        try:
            with contextlib.redirect_stdout(buf):
                code = fake.main(["--token", TOKEN, "--client-id", "fake-" + secrets.token_hex(3), *args])
        finally:
            fake.token_files, fake.discover = saved_files, saved_discover
        return code, buf.getvalue(), listened

    def test_25_the_file_of_this_computer_finds_strukture_when_no_beacon_reaches_the_fake(self):
        self.server.set_transport(False, 12.0, song=SONG)
        code, text, listened = self._main([self._file()], "--seconds", "0.5")
        self.assertEqual(code, 0, text)
        self.assertIn("connecting to 127.0.0.1:%d" % self.server.port, text)
        self.assertIn("paired " + EM, text)
        self.assertEqual(listened, [])                                          # no beacon needed
        # its bridge off, or another token in it: the beacon as before (none heard here, so no StruKture)
        for f in (self._file(running=False), self._file(token=fake.random_token())):
            code, text, listened = self._main([f], "--seconds", "0.5")
            self.assertEqual((code, listened), (3, [fake.DISCOVER_SECONDS]), text)
            self.assertIn("no StruKture beacon on UDP", text)
        # --discover lists it beside the beacons it heard (none)
        code, text, _ = self._main([self._file()], "--discover")
        self.assertEqual(code, 0, text)
        self.assertIn("this computer " + EM + " StruKture's bridge runs on 127.0.0.1:%d" % self.server.port, text)
        self.assertIn("token matches", text)


# ================================================================================================ the golden sessions
def _num(x) -> bool:
    return isinstance(x, (int, float)) and not isinstance(x, bool)


def matches(expected, actual, path="$"):
    """None when `actual` has every key of `expected`, equal (with the golden file's placeholders), else where it differs."""
    if isinstance(expected, str):
        ok = {"<any>": True, "<num>": _num(actual),
              "<hex8>": isinstance(actual, str) and re.fullmatch(r"[0-9a-f]{8}", actual) is not None,
              "<hex16>": isinstance(actual, str) and re.fullmatch(r"[0-9a-f]{16}", actual) is not None,
              "<hex64>": isinstance(actual, str) and re.fullmatch(r"[0-9a-f]{64}", actual) is not None,
              "<b64>": isinstance(actual, str) and re.fullmatch(r"[A-Za-z0-9+/]*={0,2}", actual) is not None}.get(expected, actual == expected)
        return None if ok else "%s: %r is not %r" % (path, str(actual)[:80], expected[:80])
    if expected is None:
        return None if actual is None else "%s: %r is not null" % (path, actual)
    if isinstance(expected, bool):
        return None if isinstance(actual, bool) and actual == expected else "%s: %r is not %r" % (path, actual, expected)
    if _num(expected):
        return None if _num(actual) and abs(actual - expected) <= 1e-9 * max(1.0, abs(expected)) else "%s: %r != %r" % (path, actual, expected)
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
            out.append((v["scenario"], v, []))
        elif out:
            out[-1][2].append(v)
    return out


def _replace(v, old, new):
    if isinstance(v, str):
        return new if v == old else v
    if isinstance(v, list):
        return [_replace(x, old, new) for x in v]
    if isinstance(v, dict):
        return {k: _replace(x, old, new) for k, x in v.items()}
    return v


@unittest.skipUnless(GOLDEN.is_file(), "scripts/tests/unreal_bridge_session.jsonl not found")
class GoldenTests(unittest.TestCase):
    def test_16_the_golden_sessions_replay_against_miniserver(self):
        names = []
        for name, head, steps in scenarios():
            names.append(name)
            with self.subTest(scenario=name):
                self._replay(name, head, steps)
        self.assertEqual(names, ["pair-and-bake", "wrong-token", "wrong-proof", "watcher", "audio", "lanes-request", "stop"])

    def test_16_the_audio_scenario_file_is_a_wav_unreal_imports(self):
        """r7: Unreal's importer refused r6's audio file (no RIFF/WAVE header), so a real client baked without it. The file
        is now a 16-bit PCM stereo 44100 Hz WAV - StruKture Link's own GoldenJsonl.audio-wav layout, sha256 3a004e25...dd71 -
        and every line that names the song's audio names that file."""
        import wave
        (_, head, steps), = [s for s in scenarios() if s[0] == "audio"]
        audio = head["audioFile"]
        data = bytearray(i % 251 for i in range(audio["size"]))
        header = bytes.fromhex(audio["header"])
        data[:len(header)] = header
        sha = hashlib.sha256(bytes(data)).hexdigest()
        self.assertEqual((len(header), sha), (44, audio["sha256"]))
        self.assertTrue(sha.startswith("3a004e25") and sha.endswith("dd71"), sha)
        with wave.open(io.BytesIO(bytes(data))) as w:
            self.assertEqual((w.getnchannels(), w.getsampwidth(), w.getframerate(), w.getnframes()), (2, 2, 44100, (audio["size"] - 44) // 4))
        text = GOLDEN.read_text(encoding="utf-8")
        self.assertNotIn("4b640d85", text)      # r6's file, which no importer reads
        named = [json.dumps(s) for s in steps if sha in json.dumps(s)]
        self.assertEqual(len(named), 10)        # offerAudio, the keys and baked bodies (pushed and sent), the bakeRequest
                                                # (asked and sent), audioBegin, audioEnd, the bakeReport
        report = next(s["msg"] for s in steps if s.get("msg", {}).get("type") == "bakeReport")
        self.assertEqual(report["audio"], {"included": True, "assetPath": "/Game/StruKture/Audio/Golden", "sha256": sha})
        order = [s["msg"]["type"] + ":" + str(s["msg"].get("id")) for s in steps if s.get("dir") == "c2s"]
        self.assertLess(order.index("audioRequest:a1"), order.index("bakeProgress:u1"))   # as StruKture Link sends them

    def test_16_appendix_a_follows_the_pair_and_bake_scenario_line_for_line(self):
        """docs/UNREAL_BRIDGE_PROTOCOL.md Appendix A is what a plugin replays by hand: each C>S / S>C line is the golden
        file's message as it is written there, a # line stands where each page call is, and nothing is left out or added."""
        doc = (SCRIPTS.parent / "docs" / "UNREAL_BRIDGE_PROTOCOL.md").read_text(encoding="utf-8")
        start = doc.index("```text\n", doc.index("## Appendix A")) + len("```text\n")
        block = doc[start:doc.index("```\n", start)].splitlines()
        name, _, steps = scenarios()[0]
        self.assertEqual(name, "pair-and-bake")
        dumps = lambda m: json.dumps(m, ensure_ascii=False, separators=(",", ":"))
        want = ["#"]
        for s in steps:
            if "do" in s:
                want.append("#")
            elif s["dir"] == "c2s":
                want += ["C>S " + dumps(s["msg"])] + (["C>S (closes the socket)"] if s.get("close") else [])
            else:
                want.append("S>C (closes the connection)" if s.get("eof") else "S>C " + dumps(s["msg"]))
        self.assertEqual(["#" if l.startswith("#") else l for l in block], want)

    def test_17_every_c2s_line_is_one_a_client_holding_a_token_sends(self):
        """The plugin replays the c2s lines with its own client, so each must be one it would send: its token's tokenId
        and proof (wrong-token: a second real token; wrong-proof: the right token over the two nonces swapped), nothing
        primary-only from a watcher, frames counted at both ends, a lanesRequest only for a body it does not hold, a
        bindings value that is the value applied and a heartbeat naming only a bindings rev already sent on its
        connection (section 11), a bakeProgress at each stage of a bake (section 12), and an audioRequest only for a bake
        with INCLUDE AUDIO, never for a sha256 it holds (section 13)."""
        k2 = fake.normalize_token("7K3Q-9XWM-2PDA-H4TN-ZB8R")      # the second real token of section 5.2
        self.assertEqual(fake.token_id(k2), "fb9bee4c")
        for name, head, steps in scenarios():
            with self.subTest(scenario=name):
                bodies = {s["args"][1]: json.loads(s["args"][0]) for s in steps if s.get("do") == "setLanes"}
                offered = {o["song"]: o for s in steps if s.get("do") == "offerAudio" for o in s["args"][0]}
                held, named = set(), None
                moods, tr = [], None        # client 1's view: the last moods and transport StruKture sent it
                rev_sent = 0                # the rev of the last bindings line client 1 sent on this connection
                bakes = {}                  # bake id -> its request, the stages it has reached, the stage at each bakeProgress
                holds, asked = set(), {}    # the sha256 of the audio client 1 holds; audio id -> the sha256 it asked for

                def reached(stage, pred):
                    for b in bakes.values():
                        if not b["done"] and stage not in b["stages"] and pred(b["req"]):
                            b["stages"].append(stage)

                for step in steps:
                    m = step.get("msg") or {}
                    mine = step.get("client", 1) == 1
                    if step.get("dir") == "s2c":
                        t = m.get("type")
                        if t == "lanesBegin":
                            held.add(m["version"])
                        if not mine:
                            continue
                        if t == "moods":
                            moods = m["moods"]
                        elif t == "transport":
                            tr = m
                        elif t == "lanesEnd":
                            reached("lanes", lambda r: r["lanesVersion"] == m["version"])
                        elif t == "bakeRequest":
                            named = m["lanesVersion"]
                            bakes[m["id"]] = {"req": m, "stages": [], "progress": [], "done": False}
                            if m.get("includeAudio"):     # its audio names the song's offered file, by sha256
                                self.assertEqual(m["audio"]["sha256"], offered[m["song"]["id"]]["sha256"], name)
                            if named in held:
                                reached("lanes", lambda r: r["id"] == m["id"])
                        elif t == "audioEnd" and m["id"] in asked and not m.get("aborted"):
                            self.assertEqual(m["sha256"], asked.pop(m["id"]), name)
                            holds.add(m["sha256"])
                            reached("audio", lambda r: bool(r.get("includeAudio")) and r["audio"]["sha256"] == m["sha256"])
                        elif t == "error" and m.get("id") in asked:
                            asked.pop(m["id"])
                        continue
                    if step.get("dir") != "c2s":
                        continue
                    if not mine:                            # client 1 drives the panel in every scenario; others watch
                        self.assertNotIn(m["type"], PRIMARY_ONLY, name)
                    if m["type"] == "hello" and "tokenId" in m:
                        self.assertEqual(m["tokenId"], fake.token_id(k2 if name == "wrong-token" else NORM))
                    if m["type"] == "hello" and "proof" in m:
                        a, b = (m["clientNonce"], NONCE) if name == "wrong-proof" else (NONCE, m["clientNonce"])
                        self.assertEqual(m["proof"], fake.client_proof(NORM, m["clientId"], a, b))
                    if not mine:
                        continue
                    if m["type"] == "hello" and "tokenId" in m:
                        rev_sent = 0                        # a pairing hello: a new connection, where bindingsRev starts over
                    if m["type"] == "hello" and "bindingsRev" in m:   # never a rev still queued behind the heartbeat
                        self.assertEqual(m["bindingsRev"], rev_sent, "%s: a heartbeat names bindings rev %s, %s sent" % (name, m["bindingsRev"], rev_sent))
                    if m["type"] == "bindings":
                        rev_sent = m["rev"]
                        body = bodies[m["lanesVersion"]]
                        for r in m["rows"]:
                            if r["status"] != "ok" or r["value"] is None or tr is None or tr["playing"] or not tr["live"]:
                                continue
                            lane = next(l for l in body["lanes"] if l["id"] == r["laneId"])
                            x = r["lo"] + fake.lane_value(lane, body, moods, tr["positionSec"]) * (r["hi"] - r["lo"])
                            self.assertAlmostEqual(r["value"], float(round(x)) if r["integer"] else x, places=6,
                                                   msg="%s: %s is not the value applied" % (name, r["laneId"]))
                    if m["type"] == "audioRequest":         # only for a bake with INCLUDE AUDIO, never for a file it holds
                        sha = offered[m["song"]]["sha256"]
                        self.assertNotIn(sha, holds, "%s: %s asks again for a sha256 it holds" % (name, m["id"]))
                        self.assertTrue(any(not b["done"] and b["req"].get("includeAudio") and b["req"]["audio"]["sha256"] == sha
                                            for b in bakes.values()), "%s: %s asks for audio no bake needs" % (name, m["id"]))
                        asked[m["id"]] = sha
                    if m["type"] == "bakeProgress":
                        bakes[m["id"]]["progress"].append(len(bakes[m["id"]]["stages"]))
                    if m["type"] == "bakeReport":
                        num, den = m["fps"]
                        frames = int(bodies[m["lanesVersion"]]["song"]["durationSec"] * num / den + 1e-9) + 1
                        self.assertEqual((m["frames"], m["selfCheck"]["frames"]), (frames, frames))
                        b = bakes[m["id"]]
                        b["done"] = True
                        # a bakeProgress at each stage: its baked lanes in, its audio in (INCLUDE AUDIO), its lanes bound
                        want = ["lanes"] + (["audio"] if b["req"].get("includeAudio") else [])
                        self.assertEqual(b["stages"], want, name)
                        each = all(k in b["progress"] for k in range(1, len(want) + 1)) and b["progress"].count(len(want)) >= 2
                        self.assertTrue(each, "%s: not a bakeProgress at each stage of %s (%s reached at each: %s)" % (name, m["id"], want, b["progress"]))
                        if m["audio"]["included"]:
                            self.assertIn(m["audio"]["sha256"], holds, name)
                            self.assertEqual(m["audio"]["sha256"], b["req"]["audio"]["sha256"], name)
                    if m["type"] == "lanesRequest":         # StruKture sends every keys body at once: only a bake's can be missing
                        self.assertEqual(m["kind"], "baked")
                        self.assertNotIn(named, held)

    def _replay(self, name, head, steps):
        server = MiniServer(lanes_part_chars=(head.get("limits") or {}).get("lanesPartChars") or 48 * 1024)
        clients = {}
        tmp = None
        try:
            audio = head.get("audioFile")
            if audio:
                # size bytes, byte i = i % 251, then its "header" (hex) over the first bytes: the audio scenario's is a
                # 44-byte RIFF/WAVE header (16-bit PCM, stereo, 44100 Hz), so the file is a WAV Unreal imports [r7]
                tmp = tempfile.TemporaryDirectory()
                path = Path(tmp.name) / "golden.wav"
                data = bytearray(i % 251 for i in range(audio["size"]))
                header = bytes.fromhex(audio.get("header") or "")
                self.assertLessEqual(len(header), len(data), name)
                data[:len(header)] = header
                path.write_bytes(bytes(data))
                self.assertEqual(hashlib.sha256(path.read_bytes()).hexdigest(), audio["sha256"])
            for i, step in enumerate(steps, 1):
                where = "%s step %d" % (name, i)
                if "do" in step:
                    args = _replace(step.get("args") or [], audio["placeholder"], str(path)) if audio else step.get("args") or []
                    r = server.page(step["do"], args)
                    if step["do"] == "status":
                        self.assertIsInstance(r, dict, where)  # the real server's status() is checked against unreal_bridge_status.json
                    continue
                n = step.get("client", 1)
                if n not in clients:
                    clients[n] = Raw(server.port)
                c = clients[n]
                if step["dir"] == "c2s":
                    c.send(step["msg"])
                    if step.get("close"):
                        c.close()
                    continue
                if step.get("eof"):
                    others = []
                    deadline = time.perf_counter() + 3.0
                    while time.perf_counter() < deadline:
                        m = c.next(max(0.01, deadline - time.perf_counter()))
                        if m is None:
                            break
                        if m.get("type") != "transport":
                            others.append(m.get("type"))
                    self.assertTrue(c.eof_seen and not others, "%s: the server closes (only transports before; got %s)" % (where, others))
                    continue
                want = step["msg"]
                got = None
                deadline = time.perf_counter() + 3.0
                while time.perf_counter() < deadline:
                    m = c.next(max(0.01, deadline - time.perf_counter()))
                    if m is None:
                        break
                    if m.get("type") == "transport" and (want["type"] != "transport" or (want.get("reason") and m.get("reason") != want["reason"])):
                        continue
                    got = m
                    break
                self.assertIsNotNone(got, "%s: s2c %s never came" % (where, want["type"]))
                self.assertEqual(got.get("type"), want["type"], "%s: %s" % (where, got))
                d = matches(want, got, want["type"])
                self.assertIsNone(d, where + ": " + str(d))
        finally:
            for c in clients.values():
                c.close()
            server.close()
            if tmp:
                tmp.cleanup()


if __name__ == "__main__":
    unittest.main()
