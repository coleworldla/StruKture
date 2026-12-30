# SPDX-License-Identifier: MIT
"""A StruKture small enough for a test: the server side of the BLENDER BRIDGE (protocol 1), one client, a song of your own.
test_unreal_bridge holds the plugin's connection to the real server; this one is for tests inside Blender, where that is not."""
import base64
import hashlib
import json
import secrets
import socket
import sys
import threading
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "strukture_link"))
import core                                                                       # noqa: E402

TOKEN = core.normalize_token("TEST-2345-6789-ABCD-EFGH")


def lane(lid, name, keys, smooth=True, constant=None):
    """As StruKture sends one: a lane without keys says constant 0, and only a parameter's (`group`) plays it."""
    said = core.parse_lane_name(name)
    link = None if said is None else {"node": said[0], "group": said[1], "property": said[2], "range": list(said[3]) if said[3] else None}
    return {"id": lid, "index": 0, "storedName": name, "name": name, "addr": "", "color": "#7dd8ff", "smooth": smooth, "moodKey": "name:" + name.lower(), "nameLink": link,
            "sorted": all(a[0] <= b[0] for a, b in zip(keys, keys[1:])), "skipped": 0, "keys": keys, "constant": constant or 0,
            "group": None if constant is None else {"id": "pg_1", "componentId": "pc_1", "componentIndex": 0},
            "keysMoodBaked": None, "constantMoodBaked": None, "moodsExact": None, "moodsUp": None}


class FakeStruKture:
    def __init__(self, port: int = 0):
        self.server = socket.create_server(("127.0.0.1", port))
        self.port = self.server.getsockname()[1]
        self.lock, self.sock = threading.RLock(), None
        self.got: list = []                  # every line the plugin sent
        self.seq = self.nid = 0
        self.lanes, self.version, self.moods, self.audio = [], "", [], None
        self.song = {"id": "song_a", "name": "Night Signal", "durationSec": 20.0, "beatDur": 0.5, "bpmExact": 120.0, "tempoMap": None, "tcOffset": "01:00:00:00", "tcOffsetSec": 3600.0}
        self.pos, self.playing, self.live, self.at = 0.0, False, False, time.perf_counter()
        self.on_ask = lambda m: {"ok": True}
        self.stopped = False
        threading.Thread(target=self._accept, daemon=True).start()
        threading.Thread(target=self._beat, daemon=True).start()

    # ---- what a test sets
    def set_lanes(self, lanes, version):
        self.lanes, self.version = lanes, version
        self._lanes("keys", version)

    def play(self, pos=None, playing=None, live=None):
        with self.lock:
            now = time.perf_counter()
            self.pos = self.pos + (now - self.at) if self.playing and pos is None else self.pos if pos is None else pos
            self.at = now
            self.playing = self.playing if playing is None else playing
            self.live = self.live if live is None else live
        self._transport("live" if live is not None else "seek")

    def request(self, kind, **body):
        self.nid += 1
        rid = "u%d" % self.nid
        self._send({"v": 1, "type": kind, "id": rid, **body})
        return rid

    def bake(self, **more):
        version = "v" + self.version
        self._lanes("baked", version)
        a = self.audio
        return self.request("bakeRequest", **{**dict(
            song={"id": self.song["id"], "name": self.song["name"]}, lanesVersion=version, keysVersion=self.version, moodsVersion="m0", assetName="x", fps=30.0, fpsRational=[30, 1],
            dropFrame=False, startAt="song", tcOffset=self.song["tcOffset"], tcOffsetSec=self.song["tcOffsetSec"], includeAudio=a is not None,
            audio={"sha256": hashlib.sha256(a.read_bytes()).hexdigest(), "size": a.stat().st_size, "name": a.name, "ext": a.suffix[1:]} if a else None,
            replace=False, expect=None, tolerance=1e-3, moods="baked"), **more})

    def of(self, kind, **match):
        return [m for m in list(self.got) if m.get("type") == kind and all(m.get(k) == v for k, v in match.items())]

    def drop(self, bye=False):
        with self.lock:
            if self.sock is not None:
                if bye:
                    self._send({"v": 1, "type": "bye", "reason": "closing", "message": "StruKture closed"})
                    try:                     # as StruKture ends one: nothing more to send, a moment to read it, then closed
                        self.sock.shutdown(socket.SHUT_WR)
                        time.sleep(0.1)
                    except (OSError, AttributeError):
                        pass
                if self.sock is not None:
                    self.sock.close()
                self.sock = None

    def close(self):
        self.stopped = True
        self.drop()
        self.server.close()

    # ---- the wire
    def _send(self, m):
        with self.lock:
            if self.sock is not None:
                try:
                    self.sock.sendall((json.dumps(m, ensure_ascii=False) + "\n").encode())
                except OSError:
                    self.sock = None

    def _body(self, kind, version):
        lanes = [dict(l) for l in self.lanes]
        if kind == "baked":
            for l in lanes:
                l["keysMoodBaked"] = [[k[0], core.apply_moods(l["moodKey"], k[1], self.moods), *k[2:]] for k in l["keys"]] if l["keys"] else None
                l["constantMoodBaked"] = core.apply_moods(l["moodKey"], l["constant"], self.moods)
        return {"schema": "strukture.lanes.1", "kind": kind, "version": version, "keysVersion": self.version, "project": {"name": "Northline Tour", "fps": "30", "fpsRational": [30, 1], "df": False},
                "song": self.song, "lanes": lanes, "groups": [], "moods": self.moods if kind == "baked" else None}

    def _lanes(self, kind, version):
        text = json.dumps(self._body(kind, version), ensure_ascii=False)
        parts = [text[i:i + 700] for i in range(0, len(text), 700)]
        self._send({"v": 1, "type": "lanesBegin", "version": version, "kind": kind, "parts": len(parts), "bytes": len(text.encode()), "song": self.song["id"]})
        for i, p in enumerate(parts):
            self._send({"v": 1, "type": "lanesPart", "version": version, "i": i, "data": p})
        self._send({"v": 1, "type": "lanesEnd", "version": version})

    def _transport(self, reason="tick"):
        with self.lock:
            now = time.perf_counter()
            pos = self.pos + (now - self.at) if self.playing else self.pos
            self.seq += 1
            self._send({"v": 1, "type": "transport", "seq": self.seq, "monoSec": now, "wallSec": time.time(), "positionSec": pos, "playing": self.playing, "rate": 1.0, "live": self.live,
                        "liveCause": "operator", "stale": False, "durationSec": self.song["durationSec"], "loop": None, "song": {"id": self.song["id"], "name": self.song["name"]},
                        "lanesVersion": self.version, "moodsVersion": "m0", "reason": reason})

    def _beat(self):
        while not self.stopped:
            if self.sock is not None:
                self._transport()
            time.sleep(0.05)

    def _accept(self):
        while not self.stopped:
            try:
                sock, _ = self.server.accept()
            except OSError:
                return
            threading.Thread(target=self._client, args=(sock,), daemon=True).start()

    def _client(self, sock):
        nonce, buffer, paired = secrets.token_hex(8), b"", False

        def out(m):
            sock.sendall((json.dumps(m) + "\n").encode())
        try:
            while True:
                chunk = sock.recv(65536)
                if not chunk:
                    break
                rx = time.perf_counter()
                buffer += chunk
                while b"\n" in buffer:
                    raw, buffer = buffer.split(b"\n", 1)
                    m = json.loads(raw)
                    if m["type"] == "hello" and not paired:
                        if "proof" not in m:
                            out({"v": 1, "type": "error", "code": "auth-challenge", "nonce": nonce})
                        elif m["proof"] != core.client_proof(TOKEN, m["clientId"], nonce, m["clientNonce"]):
                            out({"v": 1, "type": "error", "code": "auth", "message": "wrong bridge token", "fatal": True, "retry": False})
                        else:
                            paired = True
                            with self.lock:
                                self.sock = sock
                                out({"v": 1, "type": "welcome", "serverProof": core.server_proof(TOKEN, m["clientNonce"], nonce), "role": "primary", "host": "TEST-PC", "session": "s1",
                                     "t0": m["t0"], "rxMono": rx, "txMono": time.perf_counter()})
                            self._lanes("keys", self.version)
                            self._send({"v": 1, "type": "moods", "version": "m0", "moods": self.moods})
                    elif m["type"] == "time":
                        self._send({"v": 1, "type": "time", "id": m["id"], "t0": m["t0"], "rxMono": rx, "txMono": time.perf_counter()})
                    else:
                        self.got.append(m)
                        if m["type"] == "ask":
                            self._send({**self.on_ask(m), "v": 1, "type": "answer", "id": m["id"]})
                        elif m["type"] == "lanesRequest":
                            self._lanes(m["kind"], ("v" if m["kind"] == "baked" else "") + self.version)
                        elif m["type"] == "audioRequest":
                            self._audio(m)
        except (OSError, ValueError):
            pass
        with self.lock:
            if self.sock is sock:
                self.sock = None
        sock.close()

    def _audio(self, m):
        if self.audio is None:
            self._send({"v": 1, "type": "error", "id": m["id"], "code": "no-audio", "message": "no file for this song"})
            return
        data = self.audio.read_bytes()
        sha = hashlib.sha256(data).hexdigest()
        self._send({"v": 1, "type": "audioBegin", "id": m["id"], "name": self.audio.name, "ext": self.audio.suffix[1:], "size": len(data), "sha256": sha})
        for seq, i in enumerate(range(0, len(data), 65536)):
            part = data[i:i + 65536]
            self._send({"v": 1, "type": "audioChunk", "id": m["id"], "seq": seq, "offset": i, "bytes": len(part), "data": base64.b64encode(part).decode()})
        self._send({"v": 1, "type": "audioEnd", "id": m["id"], "size": len(data), "sha256": sha})
