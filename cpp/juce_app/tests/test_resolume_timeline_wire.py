"""Run native wire regression against a loopback fake, never an Arena instance.

Usage: python test_resolume_timeline_wire.py <test_resolume_timeline_service.exe>
Uses only the Python standard library.
"""
import base64
import hashlib
import json
import struct
import subprocess
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer


def parameter(pid, value, kind="ParamRange", **metadata):
    return dict(id=pid, value=value, valuetype=kind, **metadata)


clip = dict(id=20, name=parameter(110, "Mock", "ParamString"),
            target=parameter(102, "Next Layer", "ParamChoice"),
            triggerstyle=parameter(103, "Piano", "ParamChoice"),
            beatsnap=parameter(104, "1 Beat", "ParamChoice"),
            transporttype=parameter(105, "Timeline", "ParamChoice"),
            transport=dict(position=parameter(100, 42, min=0, max=1000),
                           controls=dict(playdirection=parameter(101, ">", "ParamChoice"))))
composition = dict(decks=[dict(id=1, selected=parameter(150, True, "ParamBoolean"))],
                   columns=[dict(id=40)], layers=[dict(id=10, clips=[clip],
                   video=dict(opacity=parameter(140, 1, min=0, max=1)))],
                   video=dict(effects=[dict(id=30, bypassed=parameter(130, False, "ParamBoolean"))]))
params = {}


def collect(value):
    if isinstance(value, dict):
        if "valuetype" in value:
            params[str(value["id"])] = value.copy()
        else:
            for item in value.values():
                collect(item)
    elif isinstance(value, list):
        for item in value:
            collect(item)


collect(composition)
baseline = {pid: item["value"] for pid, item in params.items()}
actions = []
active_clip = 0
foreign_on_clear = False
push_on_connect = None  # a composition Arena pushes over the WebSocket when the clip is connected
lag = 0.0  # seconds a layer read still shows the clip from before the last connect or clear
lag_until = 0.0
lag_clip = 0
ws_writer = None
ws_lock = threading.Lock()
receiver_done = threading.Event()
lock = threading.Lock()


def read_exact(stream, count):
    out = bytearray()
    while len(out) < count:
        chunk = stream.read(count - len(out))
        if not chunk:
            raise EOFError
        out.extend(chunk)
    return bytes(out)


def ws_message(stream, value):
    data = json.dumps(value, separators=(",", ":")).encode()
    if len(data) < 126:
        header = bytes([0x81, len(data)])
    else:
        header = bytes([0x81, 126]) + struct.pack("!H", len(data))
    stream.write(header + data)
    stream.flush()


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def handle(self):
        try:
            super().handle()
        except (ConnectionError, OSError):
            pass  # WinHTTP closes its pooled connections during shutdown.

    def log_message(self, *_):
        pass

    def reply(self, value=None, status=200):
        body = json.dumps(value).encode() if value is not None else b""
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        if self.path == "/api/v1" and self.headers.get("Upgrade", "").lower() == "websocket":
            accept = base64.b64encode(hashlib.sha1((self.headers["Sec-WebSocket-Key"] +
                     "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").encode()).digest()).decode()
            self.send_response(101)
            self.send_header("Upgrade", "websocket")
            self.send_header("Connection", "Upgrade")
            self.send_header("Sec-WebSocket-Accept", accept)
            self.end_headers()
            global ws_writer
            with ws_lock:
                ws_writer = self.wfile
                ws_message(self.wfile, composition)
            try:
                while True:
                    header = read_exact(self.rfile, 2)
                    if header[0] & 15 == 8:
                        break
                    count = header[1] & 127
                    if count == 126:
                        count = struct.unpack("!H", read_exact(self.rfile, 2))[0]
                    elif count == 127:
                        count = struct.unpack("!Q", read_exact(self.rfile, 8))[0]
                    mask = read_exact(self.rfile, 4) if header[1] & 128 else None
                    payload = read_exact(self.rfile, count)
                    if mask:
                        payload = bytes(c ^ mask[i % 4] for i, c in enumerate(payload))
                    message = json.loads(payload)
                    pid = message["parameter"].rsplit("/", 1)[1]
                    assert message["action"] == "set" and not isinstance(message["value"], dict)
                    with lock:
                        params[pid]["value"] = message["value"]
                        actions.append(("WS", pid, message["value"]))
            except (EOFError, ConnectionError, OSError):
                pass
            receiver_done.set()
            self.close_connection = True
        elif self.path == "/api/v1/composition":
            self.reply(composition)
        elif self.path == "/api/v1/composition/layers/by-id/10":
            with lock:
                shown = lag_clip if time.monotonic() < lag_until else active_clip
            self.reply(dict(id=10, active_clip=dict(id=shown)))
        elif self.path.endswith("/phase-source"):
            self.reply(dict(phase_source="static", dial=None))
        elif self.path.startswith("/api/v1/parameter/by-id/"):
            self.reply(params[self.path.rsplit("/", 1)[1]])
        else:
            self.reply(status=404)

    def do_PUT(self):
        pid = self.path.rsplit("/", 1)[1]
        value = json.loads(read_exact(self.rfile, int(self.headers["Content-Length"])))
        assert set(value) == {"value"}
        with lock:
            params[pid]["value"] = value["value"]
            actions.append(("PUT", pid, value["value"]))
        self.reply(status=204)

    def do_POST(self):
        global active_clip, lag_until, lag_clip
        assert int(self.headers.get("Content-Length", 0)) == 0, "clip connect uses no press/release body"
        with lock:
            if lag:
                lag_until, lag_clip = time.monotonic() + lag, active_clip
            if self.path == "/api/v1/composition/clips/by-id/20/connect":
                active_clip = 20
                if push_on_connect is not None:
                    with ws_lock:
                        ws_message(ws_writer, push_on_connect)
            elif self.path == "/api/v1/composition/layers/by-id/10/clear":
                active_clip = 99 if foreign_on_clear else 0
            else:
                raise AssertionError("Unexpected mutation: " + self.path)
            actions.append(("POST", self.path, None))
        self.reply(status=204)


if __name__ == "__main__":
    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    server.daemon_threads = True
    threading.Thread(target=server.serve_forever, daemon=True).start()
    try:
        for mode in ["--mock-live", "--mock-all-muted", "--mock-foreign", "--mock-retarget", "--mock-mixer", "--mock-deck", "--mock-lag"]:
            with lock:
                lag = 0.1 if mode == "--mock-lag" else 0.0
                lag_until = 0.0
                pushed = json.loads(json.dumps(composition))
                if mode == "--mock-mixer":
                    # a blend mode with parameters of its own: the composition grows two parameters
                    pushed["video"]["mixer"] = {"Blend Mode": parameter(160, "Cube", "ParamChoice"), "Speed": parameter(161, 0.5, min=0, max=1)}
                elif mode == "--mock-deck":
                    pushed["decks"] = [dict(id=1, selected=parameter(150, False, "ParamBoolean")), dict(id=2, selected=parameter(151, True, "ParamBoolean"))]
                push_on_connect = pushed if mode in ("--mock-mixer", "--mock-deck") else None
                actions.clear()
                active_clip = 21  # Pre-existing clip on an explicitly owned layer.
                foreign_on_clear = mode == "--mock-foreign"
                for pid, original in baseline.items():
                    params[pid]["value"] = original
            receiver_done.clear()
            result = subprocess.run([sys.argv[1], mode, str(server.server_port)],
                                    capture_output=True, text=True, timeout=15)
            assert result.returncode == 0, result.stdout + result.stderr
            assert receiver_done.wait(2), "fake WebSocket consumes every restoration message"
            print(mode + ": " + result.stdout.strip())
            with lock:
                recorded = list(actions)
                final = {pid: value["value"] for pid, value in params.items()}
                final_clip = active_clip
            assert recorded[0][0] == "POST" and recorded[0][1].endswith("/clear"), "initial gap clears the captured pre-existing clip before other output"
            trigger_count = sum(action[0] == "POST" and action[1].endswith("/connect") for action in recorded)
            clear_count = sum(action[0] == "POST" and action[1].endswith("/clear") for action in recorded)
            if mode in ("--mock-live", "--mock-mixer", "--mock-lag"):
                trigger = next(i for i, action in enumerate(recorded) if action[0] == "POST" and action[1].endswith("/connect"))
                assert recorded[trigger - 2][1:] == ("101", "||"), "direction is paused before triggering"
                assert recorded[trigger - 1][0:2] == ("PUT", "100"), "position is acknowledged before triggering"
                assert recorded[trigger + 1][1:] == ("101", "||"), "direction is paused after triggering"
                assert recorded[trigger + 2][0:2] == ("PUT", "100"), "position restored after trigger reset"
                assert trigger_count == 1 and clear_count == 2, recorded
                bypass = [action[2] for action in recorded if action[0] == "WS" and action[1] == "130"]
                assert bypass[-3:] == [False, True, False] and bypass.count(False) == 2, bypass
                assert sum(action[0] == "WS" and action[1] == "100" for action in recorded) > 3, "clip positions stream through WS"
            elif mode == "--mock-deck":
                assert trigger_count == 1 and clear_count == 2, "the deck switch turns LIVE off: the clip it connected is cleared"
            elif mode == "--mock-retarget":
                # first program: clip 0.05-0.2; edited at ~0.25: clip 0.6-0.75 - launched and cleared again at its new time
                assert trigger_count == 2 and clear_count == 3, recorded
                lane = [i for i, action in enumerate(recorded) if action[0] == "WS" and action[1] == "140"]
                assert recorded[lane[0]][2] == 0.25, "the song-wide lane played before the edit"
                given_back = next(i for i in lane if recorded[i][2] == 1)
                bypass = [action[2] for action in recorded[given_back:] if action[0] == "WS" and action[1] == "130"]
                # the dropped lane is handed back while LIVE, then the effect follows its moved window: off, on 0.45-0.55, off
                assert bypass[:3] == [True, False, True], bypass
            else:
                assert trigger_count == 0 and clear_count == 1, "muted actors clear initial ownership without triggering clips"
                assert not any(action[0] == "PUT" for action in recorded), "muted actors never configure or start clips"
            assert final_clip == (99 if mode == "--mock-foreign" else 0), "later manual replacement is preserved"
            assert all(final[pid] == original for pid, original in baseline.items()), (final, baseline)
        print("Fake wire: initial gap/all-muted ownership, manual replacement preservation, trigger ordering, WS samples, FX union, edits while LIVE, Arena-side parameter changes, deck switches, Arena's one-frame lag and restoration passed")
    finally:
        server.shutdown()
        server.server_close()
