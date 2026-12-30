# SPDX-License-Identifier: MIT
"""StruKture Link's connection, with no Blender in it: one background thread that finds StruKture's BLENDER BRIDGE, pairs
(the bridge token never travels), follows its clock and its playhead, keeps the lanes and the moods, and carries lines both
ways. Blender's own thread only ever reads `Link`'s fields and puts messages on a queue, so the network never makes the
window wait. docs/BLENDER_BRIDGE_PROTOCOL.md is what it speaks."""
from __future__ import annotations

import base64
import hashlib
import json
import os
import platform
import queue
import secrets
import select
import socket
import statistics
import threading
import time
from pathlib import Path
from typing import NamedTuple

try:
    from . import core
except ImportError:                      # the tests load this file beside core.py, outside Blender
    import core

PLUGIN = "0.1.0"
DEFAULT_PORT = 47980
BEACON_PORT = 47989
MAX_LINE = 1 << 20                       # StruKture's longest line
SILENT_SEC = 6.0                         # StruKture sends its playhead 20 times a second: this long without a word, it is gone
RETRY_SEC = (0.5, 1.0, 2.0, 3.0)


def token_files() -> list:
    """Where StruKture on this computer keeps the BLENDER BRIDGE's token and says whether it runs."""
    out = [Path(os.environ[e]) / "StruKture" / "blender-bridge.json" for e in ("APPDATA", "LOCALAPPDATA") if os.environ.get(e)]
    return out + [Path.home() / "Library" / "StruKture" / "blender-bridge.json"]


def local_bridge(files=None):
    """(token, port) of the bridge that runs on this computer, or None."""
    for f in files if files is not None else token_files():
        try:
            d = json.loads(Path(f).read_text(encoding="utf-8"))
        except (OSError, ValueError):
            continue
        if not isinstance(d, dict) or d.get("running") is not True:
            continue
        token, port = core.normalize_token(str(d.get("token") or "")), d.get("port")
        if core.is_token(token) and isinstance(port, int) and not isinstance(port, bool) and 0 < port < 65536:
            return token, port
    return None


class Now(NamedTuple):
    transport: dict                          # None while there is no connection, or none of its playhead yet
    lanes: dict
    moods: list
    in_step: bool                            # the lanes are those of the song that plays
    position: float


class Refused(Exception):
    """StruKture said no (or is not the StruKture it says it is). `final`: asking again with the same token gets the same answer."""

    def __init__(self, text: str, final: bool = False, wait: float = 0.0):
        super().__init__(text)
        self.text, self.final, self.wait = text, final, wait


class Audio:
    """One song's file on its way: `state` is asked, receiving, done, or failed (why is in `error`)."""

    def __init__(self, request: str, song: str, folder: Path):
        self.request, self.song, self.folder = request, song, folder
        self.state, self.error, self.path = "asked", "", None
        self.size = self.got = self.seq = 0
        self.sha, self.hash, self.file, self.part = "", None, None, None

    def fail(self, error: str) -> None:
        self.state, self.error = "failed", error
        self.close()

    def close(self) -> None:
        if self.file is not None:
            self.file.close()
            self.file = None
        if self.state != "done" and self.part is not None:
            try:
                self.part.unlink()
            except OSError:
                pass


class Link:
    """The connection. Blender's thread: configure(), start(), stop(), send(), ask(), position(), and the plain fields below."""

    def __init__(self, about: dict, files=None, beacon_port: int = BEACON_PORT, bind: str = ""):
        self.about = dict(about)             # engine, project, level ...: what the hello says of this Blender
        self.heartbeat: dict = {}            # what it is doing now (Blender's thread replaces the whole dict)
        self.files, self.beacon_port, self.bind = files, beacon_port, bind
        self.client_id = "blender-" + secrets.token_hex(8)
        self.inbox: "queue.Queue" = queue.Queue()        # (type, message) for Blender's thread
        self.events: list = []               # (when, level, text): the newest 40, for the panel's LOG
        self.outbox: "queue.Queue" = queue.Queue()
        self.lock = threading.RLock()
        self.wake = threading.Event()
        self.quit = threading.Event()
        self.thread = None
        self.settings = {"on": False, "token": "", "host": "", "port": 0}
        self.settings_rev = 0
        self.take_over = False
        self.state, self.text = "off", "off"
        self._forget()

    def _forget(self) -> None:
        with self.lock:
            self.welcome = None
            self.role = ""
            self.transport = None
            self.transport_at = 0.0
            self.samples: list = []
            self.offset = None
            self.rtt = None
            self.feed: list = []
            self.lanes = None                # the lanes body that plays (kind "keys")
            self.lanes_version = None
            self.moods: list = []
            self.moods_version = None
            self.baked: dict = {}
            self.parts: dict = {}
            self.pings: dict = {}
            self.mismatch = None
            self.asked_lanes = -1e9
            if getattr(self, "audio", None) is not None and self.audio.state in ("asked", "receiving"):
                self.audio.fail("StruKture left")
            self.audio = None

    # ------------------------------------------------------------------------------------------ Blender's side
    def configure(self, on: bool, token: str = "", host: str = "", port: int = 0) -> None:
        """What to connect to. No token: the StruKture on this computer. A token and no host: the StruKture on the network that
        has that token. Nothing happens when nothing changed."""
        s = {"on": bool(on), "token": core.normalize_token(token), "host": host.strip(), "port": int(port or 0)}
        with self.lock:
            if s == self.settings:
                return
            self.settings = s
            self.settings_rev += 1
        self.wake.set()

    def start(self) -> None:
        if self.thread is None or not self.thread.is_alive():
            self.quit.clear()
            self.thread = threading.Thread(target=self._run, name="StruKture Link", daemon=True)
            self.thread.start()

    def stop(self, wait: float = 2.0) -> None:
        self.quit.set()
        self.wake.set()
        if self.thread is not None:
            self.thread.join(wait)
        self.thread = None

    @property
    def connected(self) -> bool:
        return self.state == "connected"

    @property
    def drives(self) -> bool:
        return self.connected and self.role == "primary"

    def send(self, msg: dict) -> None:
        if self.connected:
            self.outbox.put(msg)

    def ask(self, what: str, **fields) -> str:
        """Ask StruKture to do something of its own (createLanes, live, bake). The answer comes to the inbox under this id."""
        rid = "a" + secrets.token_hex(4)
        self.send({"v": 1, "type": "ask", "id": rid, "what": what, **fields})
        return rid

    def take_panel(self) -> None:
        """Drive the panel instead of the Blender that does now."""
        self.take_over = True

    def mono(self):
        """StruKture's clock now, or None before the first round trip."""
        off = self.offset
        return None if off is None else time.perf_counter() + off

    def position(self):
        """Where the song is now, in seconds, as StruKture's speakers play it."""
        m = self.mono()
        return None if m is None else core.position_at(self.transport, m)

    def now(self) -> Now:
        """Everything a frame needs, of one moment: the network thread may lose the connection between any two reads."""
        with self.lock:
            tr = self.transport if self.connected else None
            return Now(tr, self.lanes, self.moods, tr is not None and self.in_step(), self.position() if tr is not None else None)

    def in_step(self) -> bool:
        """The lanes held are those of the song that plays (across a song change the two differ for a moment)."""
        tr = self.transport
        return tr is not None and tr.get("lanesVersion") == self.lanes_version and core.song_id(tr) == core.song_id(self.lanes)

    def fetch_audio(self, song: str, folder: Path) -> Audio:
        a = Audio("s" + secrets.token_hex(4), song, Path(folder))
        with self.lock:
            self.audio = a
        self.send({"v": 1, "type": "audioRequest", "id": a.request, "song": song, "offset": 0})
        return a

    def request_baked(self) -> None:
        self.send({"v": 1, "type": "lanesRequest", "id": "b" + secrets.token_hex(4), "kind": "baked", "have": None})

    def say(self, level: str, text: str) -> None:
        with self.lock:
            if self.events and self.events[-1][2] == text:
                return
            self.events = (self.events + [(time.time(), level, text)])[-40:]

    # ------------------------------------------------------------------------------------------ the thread
    def _set(self, state: str, text: str, level: str = "") -> None:
        changed = text != self.text
        self.state, self.text = state, text
        if level and changed:
            self.say(level, text)

    def _run(self) -> None:
        tries, refused = 0, None
        while not self.quit.is_set():
            with self.lock:
                s, rev = dict(self.settings), self.settings_rev
            self.wake.clear()
            if not s["on"]:
                self._set("off", "off")
                self.wake.wait(1.0)
                continue
            where = self._find(s, rev)
            if where is None:
                continue
            if refused == (rev, where):
                # the same token was refused already: wait for another token, never hammer (StruKture locks an address out)
                self.wake.wait(2.0)
                continue
            refused = None
            sock, said = None, False
            try:
                sock = self._connect(*where)
                tries = 0
                self._serve(sock, rev)
                said = True
            except Refused as e:
                said = self.connected        # a bye (StruKture closed, or its bridge was switched off), not a lost cable
                if e.final:
                    refused = (rev, where)
                self._set("refused", e.text, "warn")
                self.wake.wait(e.wait)
            except Exception as e:           # a cable pulled out, an address with a typo, a host that is no StruKture: the thread lives on
                was = self.connected
                self._set("searching", "StruKture left" if was else "StruKture does not answer at %s:%d (%s)" % (where[1], where[2], getattr(e, "strerror", None) or e), "warn")
                self.wake.wait(RETRY_SEC[min(tries, len(RETRY_SEC) - 1)])
                tries += 1
            finally:
                if sock is not None:
                    try:
                        sock.close()
                    except OSError:
                        pass
                self._forget()
                while not self.outbox.empty():
                    self.outbox.get_nowait()
                self.inbox.put(("left", {"said": said}))
        self._set("off", "off")

    def _find(self, s: dict, rev: int):
        """(token, address, port) to try, or None after a short wait."""
        here = local_bridge(self.files)
        token = s["token"]
        if not token:
            if s["host"]:
                self._set("refused", "type the bridge token too: StruKture \u203a Settings \u203a BLENDER BRIDGE shows it")
                self.wake.wait(2.0)
                return None
            if here:
                return here[0], "127.0.0.1", here[1]
            self._set("searching", "waiting for StruKture's BLENDER BRIDGE on this computer")
            self.wake.wait(1.0)
            return None
        if not core.is_token(token):
            self._set("refused", "that is not a bridge token (20 letters and digits)")
            self.wake.wait(2.0)
            return None
        if s["host"]:
            return token, s["host"], s["port"] or DEFAULT_PORT
        if here and here[0] == token:
            return token, "127.0.0.1", here[1]
        self._set("searching", "looking for StruKture on the network")
        heard = self._listen(core.token_id(token), 3.0)
        return None if heard is None else (token, *heard)

    def _listen(self, token_id: str, seconds: float):
        """The address and port of the StruKture whose beacon carries this token's id. A beacon proves nothing: the pairing does."""
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        try:
            s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            s.bind((self.bind, self.beacon_port))
            s.settimeout(0.2)
            end = time.perf_counter() + seconds
            while time.perf_counter() < end and not self.quit.is_set() and not self.wake.is_set():
                try:
                    data, _ = s.recvfrom(4096)
                except socket.timeout:
                    continue
                b = core.parse_line(data.decode("utf-8", errors="replace").strip()) if len(data) <= 1500 else None
                if b and b.get("type") == "beacon" and b.get("app") == "StruKture" and b.get("bridge") == "blender" and b.get("tokenId") == token_id:
                    port = b.get("bridgePort")
                    if isinstance(port, int) and 0 < port < 65536 and isinstance(b.get("address"), str):
                        return b["address"], port
        except OSError as e:
            self._set("searching", "could not listen for StruKture on UDP %d (%s): type its address" % (self.beacon_port, e.strerror or e), "warn")
            self.wake.wait(3.0)
        finally:
            s.close()
        return None

    # ------------------------------------------------------------------------------------------ pairing
    def _hello(self) -> dict:
        tr = self.transport or {}
        with self.lock:
            recent = [e for t, e in self.feed if time.perf_counter() - t <= 1.0]
            clock = {"offsetMs": None if self.offset is None else round(self.offset * 1000, 3), "rttMs": None if self.rtt is None else round(self.rtt * 1000, 3),
                     "samples": len(self.samples)}
        over, self.take_over = self.take_over, False
        return {"v": 1, "type": "hello", "clientId": self.client_id, "app": "StruKture Link", "plugin": PLUGIN, "host": platform.node() or "Blender",
                "os": platform.platform(), "mode": "editor", "role": "primary", "takeOver": over, "fake": False, "following": True,
                "playing": bool(tr.get("playing")), "song": core.song_id(tr), "lanesVersion": self.lanes_version, "moodsVersion": self.moods_version,
                "feedErrMs": round(statistics.median(recent), 3) if recent else None, "clock": clock, **self.about, **self.heartbeat}

    def _connect(self, token: str, host: str, port: int) -> socket.socket:
        self._set("searching", "connecting to %s:%d" % (host, port))
        self.where = (host, port)
        sock = socket.create_connection((host, port), timeout=3.0)
        try:
            sock.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
            self.buffer = bytearray()
            nonce = secrets.token_hex(8)
            hello = self._hello()
            hello.update(tokenId=core.token_id(token), clientNonce=nonce)
            self._put(sock, hello)
            m = self._expect(sock)
            if m.get("code") != "auth-challenge":
                raise self._refusal(m)
            challenge = str(m.get("nonce") or "")
            hello.update(proof=core.client_proof(token, self.client_id, challenge, nonce), t0=time.perf_counter())
            self._put(sock, hello)
            w = self._expect(sock)
            if w.get("type") != "welcome":
                raise self._refusal(w)
            if w.get("serverProof") != core.server_proof(token, nonce, challenge):
                raise Refused("what answered at %s:%d does not know the bridge token: it is not your StruKture" % (host, port), final=True)
            self._sample(w, time.perf_counter())
            with self.lock:
                self.welcome, self.role = w, str(w.get("role") or "")
            self._set("connected", "connected to %s" % (w.get("host") or host), "info")
            if self.role != "primary":
                self.say("info", "watching: another Blender drives the panel (TAKE OVER takes it)")
            return sock
        except BaseException:
            sock.close()
            raise

    @staticmethod
    def _refusal(m: dict) -> Refused:
        wait = m.get("retryAfterSec")
        wait = float(wait) if isinstance(wait, (int, float)) and 0 <= wait <= 300 else 2.0
        if m.get("code") in ("auth-network", "version"):
            wait = 15.0                      # a tick in StruKture's settings or an update ends it: look again now and then
        return Refused(str(m.get("message") or m.get("code") or "StruKture refused the connection"), final=m.get("code") == "auth", wait=wait)

    def _put(self, sock, msg: dict) -> None:
        sock.sendall((json.dumps(core.clean(msg), ensure_ascii=False, separators=(",", ":")) + "\n").encode("utf-8"))

    def _expect(self, sock) -> dict:
        sock.settimeout(4.0)
        while b"\n" not in self.buffer:
            chunk = sock.recv(65536)
            if not chunk:
                raise ConnectionError("it closed the connection")
            self._take(chunk)
        m = next(self._lines(), None)
        if m is None:
            raise ConnectionError("what answers there is not StruKture")
        return m

    def _take(self, chunk: bytes) -> None:
        self.buffer += chunk
        if len(self.buffer) > MAX_LINE + len(chunk) and b"\n" not in self.buffer:
            raise ConnectionError("a line that never ends")

    def _lines(self):
        """Every whole line received so far, parsed; anything else is skipped."""
        while True:
            nl = self.buffer.find(b"\n")
            if nl < 0:
                return
            raw = bytes(self.buffer[:nl])
            del self.buffer[:nl + 1]
            m = core.parse_line(raw.decode("utf-8", errors="replace").rstrip("\r"))
            if m is not None:
                yield m

    # ------------------------------------------------------------------------------------------ paired
    def _serve(self, sock, rev: int) -> None:
        now = time.perf_counter()
        heard, next_hello, next_ping, pings = now, now, now, 0
        while not self.quit.is_set() and self.settings_rev == rev:
            now = time.perf_counter()
            if now >= next_ping:
                # eight quick round trips, then one a second: the best of the last 8 s says how the two clocks lie
                pings += 1
                next_ping = now + (0.05 if pings < 8 else 1.0)
                self.pings[pings] = t0 = time.perf_counter()
                self._put(sock, {"v": 1, "type": "time", "id": pings, "t0": t0})
            if now >= next_hello or self.take_over:
                next_hello = now + 1.0
                self._put(sock, self._hello())
            while True:
                try:
                    msg = self.outbox.get_nowait()
                except queue.Empty:
                    break
                sock.settimeout(10.0)
                self._put(sock, msg)
            if select.select([sock], [], [], 0.01)[0]:
                chunk = sock.recv(262144)
                at = time.perf_counter()
                if not chunk:
                    raise ConnectionError("it closed the connection")
                self._take(chunk)
                heard = at
                for m in self._lines():
                    try:
                        self._handle(m, at)
                    except (KeyError, TypeError, ValueError, AttributeError) as e:
                        self.say("warn", "a line from StruKture made no sense (%s: %s)" % (m.get("type"), e))
            elif now - heard > SILENT_SEC:
                raise ConnectionError("nothing heard for %d s" % SILENT_SEC)
            self._lanes_missing(now)
        try:
            self._put(sock, {"v": 1, "type": "bye", "reason": "closing" if self.quit.is_set() else "settings"})
        except OSError:
            pass

    def _sample(self, m: dict, t3: float) -> None:
        try:
            t0, rx, tx = float(m["t0"]), float(m["rxMono"]), float(m["txMono"])
        except (KeyError, TypeError, ValueError):
            return
        with self.lock:
            self.samples = [s for s in self.samples if t3 - s[0] <= 8.0][-64:] + [(t3, (t3 - t0) - (tx - rx), ((rx - t0) + (tx - t3)) / 2)]
            best = min(self.samples, key=lambda s: s[1])
            self.rtt, self.offset = best[1], best[2]

    def _handle(self, m: dict, at: float) -> None:
        kind = m.get("type")
        if kind == "transport":
            self._on_transport(m, at)
        elif kind == "time":
            if self.pings.pop(m.get("id"), None) is not None:
                self._sample(m, at)
        elif kind == "lanesBegin":
            self.parts[m.get("version")] = {"kind": m.get("kind"), "data": []}
        elif kind == "lanesPart":
            p = self.parts.get(m.get("version"))
            if p is not None:
                if m.get("i") == len(p["data"]):
                    p["data"].append(str(m.get("data") or ""))
                else:
                    self.parts.pop(m.get("version"))
        elif kind == "lanesEnd":
            self._on_lanes(m)
        elif kind == "moods":
            with self.lock:
                self.moods, self.moods_version = m.get("moods") or [], m.get("version")
        elif kind == "role":
            self.role = str(m.get("role") or "")
            self.say("info", "this Blender drives the panel now" if self.role == "primary" else "another Blender drives the panel now: watching")
            self.inbox.put(("role", m))
        elif kind == "bye":
            raise Refused(str(m.get("message") or m.get("reason") or "StruKture closed the connection"), wait=1.0)
        elif kind == "error":
            self._on_error(m)
        elif kind == "audioBegin":
            self._on_audio_begin(m)
        elif kind == "audioChunk":
            self._on_audio_chunk(m)
        elif kind == "audioEnd":
            self._on_audio_end(m)
        elif kind in ("inspectRequest", "bakeRequest", "bakeCancel", "answer", "openAsset"):
            self.inbox.put((kind, m))

    def _on_transport(self, m: dict, at: float) -> None:
        prev = self.transport
        if not isinstance(m.get("seq"), (int, float)) or (prev is not None and m["seq"] <= prev["seq"]):
            return
        if prev is not None and prev.get("playing") and m.get("playing") and m.get("reason") == "tick" and prev.get("rate") == m.get("rate"):
            err = float(m["positionSec"]) - core.position_at(dict(prev, loop=None), float(m["monoSec"]))
            if abs(err) < 0.25:
                with self.lock:
                    self.feed = [f for f in self.feed if at - f[0] <= 2.0] + [(at, err * 1000)]
        with self.lock:
            self.transport, self.transport_at = m, at
        if prev is not None and bool(prev.get("live")) != bool(m.get("live")):
            self.say("info", "TEST LIVE on" if m.get("live") else "TEST LIVE off: every value goes back")

    def _lanes_missing(self, now: float) -> None:
        want = (self.transport or {}).get("lanesVersion")
        if not want or want == self.lanes_version or want in self.parts:
            self.mismatch = None
        elif self.mismatch is None:
            self.mismatch = now
        elif now - self.mismatch >= 1.0 and now - self.asked_lanes >= 3.0:
            self.asked_lanes = now
            self.outbox.put({"v": 1, "type": "lanesRequest", "id": "l" + secrets.token_hex(4), "kind": "keys", "have": self.lanes_version})

    def _on_lanes(self, m: dict) -> None:
        version = m.get("version")
        p = self.parts.pop(version, None)
        if p is None or m.get("aborted"):
            return
        body = core.parse_line("".join(p["data"]))
        if body is None:
            self.say("warn", "the lanes %s could not be read" % version)
            return
        with self.lock:
            if p["kind"] == "baked":
                self.baked[version] = body
                while len(self.baked) > 3:
                    self.baked.pop(next(iter(self.baked)))
                return
            self.lanes, self.lanes_version = body, version
        self.inbox.put(("lanes", {"version": version}))

    def _on_error(self, m: dict) -> None:
        a = self.audio
        if a is not None and m.get("id") == a.request and a.state in ("asked", "receiving"):
            a.fail(str(m.get("message") or m.get("code")))
            return
        if m.get("fatal"):
            raise self._refusal(m)
        if m.get("id") is not None:
            self.inbox.put(("answer", {"id": m["id"], "ok": False, "code": m.get("code"), "error": m.get("message")}))
        else:
            self.say("warn", "StruKture: %s" % (m.get("message") or m.get("code")))

    # ------------------------------------------------------------------------------------------ the song's audio
    def _on_audio_begin(self, m: dict) -> None:
        a = self.audio
        if a is None or m.get("id") != a.request:
            return
        try:
            a.folder.mkdir(parents=True, exist_ok=True)
            a.sha, a.size = str(m.get("sha256") or "").lower(), int(m.get("size") or 0)
            if len(a.sha) != 64 or a.sha.strip("0123456789abcdef"):
                raise ValueError("StruKture did not say what file it is")
            stem = "".join(c if c.isalnum() or c in " -_." else "_" for c in Path(str(m.get("name") or "song")).stem).strip(" .")[:60] or "song"
            ext = "".join(c for c in str(m.get("ext") or "") if c.isalnum())[:5] or "audio"
            a.path = a.folder / ("%s-%s.%s" % (stem, a.sha[:8], ext))
            a.part = a.path.with_name(a.path.name + "." + a.request + ".part")
            a.file, a.hash, a.state = open(a.part, "wb"), hashlib.sha256(), "receiving"
        except (OSError, ValueError) as e:
            self._audio_stop(a, "it could not be saved in %s: %s" % (a.folder, e))

    def _audio_stop(self, a: Audio, error: str) -> None:
        a.fail(error)
        self.outbox.put({"v": 1, "type": "audioCancel", "id": a.request})

    def _on_audio_chunk(self, m: dict) -> None:
        a = self.audio
        if a is None or m.get("id") != a.request or a.state != "receiving":
            return
        try:
            data = base64.b64decode(str(m.get("data") or ""), validate=True)
            if m.get("seq") != a.seq or m.get("offset") != a.got or a.got + len(data) > a.size:
                raise ValueError("a piece of it is missing")
            a.file.write(data)
        except (OSError, ValueError) as e:
            self._audio_stop(a, str(e))
            return
        a.hash.update(data)
        a.got += len(data)
        a.seq += 1

    def _on_audio_end(self, m: dict) -> None:
        a = self.audio
        if a is None or m.get("id") != a.request or a.state != "receiving":
            return
        if m.get("aborted"):
            a.fail("StruKture is sending the show" if m.get("reason") == "show-running" else "StruKture stopped sending it (%s)" % m.get("reason"))
            return
        if a.got != a.size or a.hash.hexdigest() != a.sha:
            a.fail("what arrived is not the file StruKture has")
            return
        a.file.close()
        a.file = None
        try:
            os.replace(a.part, a.path)
        except OSError:
            if not a.path.exists():          # Blender holds a file it plays: the copy already there is the same one
                a.fail("it could not be saved as %s" % a.path)
                return
            a.part.unlink(missing_ok=True)
        a.state = "done"
