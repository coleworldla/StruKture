"""Stdio compatibility checks; set STRUKTURE_TEST_CODEX=1 to also use the installed Codex client.

The Gateway tests (kept-alive connections, retries, discovery) are a unittest.TestCase: they run under
``python -B -m unittest scripts/tests/test_strukture_mcp.py`` and pytest alike; the stdio round trips need pytest
and the ``mcp`` package.
"""
from __future__ import annotations

import asyncio
import importlib.util
import json
import os
import queue
import re
import shutil
import socket
import socketserver
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from pathlib import Path
from unittest import mock

import pytest

try:
    from mcp import ClientSession, StdioServerParameters
    from mcp.client.stdio import stdio_client
    HAVE_MCP = True
except ImportError:  # pragma: no cover
    HAVE_MCP = False

needs_mcp = pytest.mark.skipif(not HAVE_MCP, reason="the mcp package is not installed")

REPO = Path(__file__).resolve().parents[2]
SCRIPT = REPO / "scripts" / "strukture_mcp.py"
SERVER_PYTHON = os.environ.get("STRUKTURE_MCP_PYTHON", sys.executable)
SHOW_TOOLS = [
    {"name": "get_project", "description": "Read the test project.", "inputSchema": {"type": "object", "properties": {}, "additionalProperties": False}},
    {"name": "get_song", "description": "Read a song.", "inputSchema": {"type": "object", "properties": {"song": {"type": "string"}}, "additionalProperties": False}},
]
DEV_NAMES = {"repo_status", "repo_tests", "repo_typecheck", "repo_build_frontend", "repo_read", "repo_search"}
# tools/call answers a test sets by tool name (the app's text), over the fixture's defaults
CANNED: dict[str, str] = {}


@pytest.fixture
def gateway():
    calls = []
    state = {"online": True, "connections": 0}

    class Handler(socketserver.StreamRequestHandler):
        def setup(self):
            super().setup()
            state["connections"] += 1

        def handle(self):
            # one connection carries every request of a client (StruKture 0.41.0 keeps it open)
            self.connection.settimeout(5)
            for line in self.rfile:
                req = json.loads(line)
                assert req["token"] == "test-token"
                calls.append(req)
                if not state["online"]:
                    return  # closes the connection without an answer
                method, params = req["method"], req["params"]
                if method == "ping":
                    result = {"ok": True, "app": "StruKture test gateway"}
                elif method == "tools/list":
                    result = {"tools": SHOW_TOOLS}
                elif method == "tools/call":
                    missing = params.get("arguments", {}).get("song") == "missing"
                    value = 'no song matches "missing"' if missing else CANNED.get(params.get("name"), json.dumps({"name": "MCP smoke test", "songs": []}))
                    result = {"content": [{"type": "text", "text": value}], "isError": missing}
                else:
                    raise AssertionError(method)
                self.wfile.write((json.dumps({"id": req["id"], "result": result}) + "\n").encode())

    with socketserver.ThreadingTCPServer(("127.0.0.1", 0), Handler) as tcp:
        tcp.daemon_threads = True
        worker = threading.Thread(target=tcp.serve_forever, daemon=True)
        worker.start()
        state.update(env={"STRUKTURE_MCP_PORT": str(tcp.server_address[1]), "STRUKTURE_MCP_TOKEN": "test-token"}, calls=calls)
        try:
            yield state
        finally:
            tcp.shutdown()
            worker.join(timeout=5)


@needs_mcp
@pytest.mark.parametrize("dev", [False, True])
def test_stdio_round_trip(gateway, dev):
    async def check():
        args = [str(SCRIPT)] + (["--dev", "--repo", str(REPO)] if dev else [])
        async with stdio_client(StdioServerParameters(command=SERVER_PYTHON, args=args, env=gateway["env"])) as (read, write):
            async with ClientSession(read, write) as client:
                init = await client.initialize()
                assert init.serverInfo.name == "strukture"
                # every model is told to read the shipped guide before walking someone through a panel
                assert "get_guide" in (init.instructions or "")
                assert init.capabilities.tools is not None
                names = {t.name for t in (await client.list_tools()).tools}
                assert names == {"get_project", "get_song"} | (DEV_NAMES if dev else set())
                result = await client.call_tool("get_project", {})
                assert not result.isError
                assert json.loads(result.content[0].text)["name"] == "MCP smoke test"
                error = await client.call_tool("get_song", {"song": "missing"})
                assert error.isError
                assert 'no song matches "missing"' in error.content[-1].text
                if dev:
                    repo = await client.call_tool("repo_read", {"path": "frontend/package.json", "from": 1, "to": 3})
                    assert not repo.isError
                    assert "strukture-frontend" in repo.content[0].text
                    escaped = await client.call_tool("repo_read", {"path": "../outside.txt"})
                    assert escaped.isError
                gateway["online"] = False
                unavailable = await client.call_tool("get_project", {})
                assert unavailable.isError
    asyncio.run(check())
    assert any(c["method"] == "tools/call" and c["params"] == {"name": "get_project", "arguments": {}} for c in gateway["calls"])
    # every request names the client, and the proxy kept its connection (one, plus the reconnects after going offline)
    assert all(c["client"].endswith("strukture_mcp.py") for c in gateway["calls"])
    assert gateway["connections"] <= 4


@needs_mcp
def test_stdio_offline_status(gateway):
    gateway["online"] = False

    async def check():
        async with stdio_client(StdioServerParameters(command=SERVER_PYTHON, args=[str(SCRIPT)], env=gateway["env"])) as (read, write):
            async with ClientSession(read, write) as client:
                await client.initialize()
                assert [t.name for t in (await client.list_tools()).tools] == ["app_status"]
                result = await client.call_tool("app_status", {})
                assert not json.loads(result.content[0].text)["reachable"]
                gateway["online"] = True
                result = await client.call_tool("app_status", {})
                assert json.loads(result.content[0].text)["reachable"]
                assert {t.name for t in (await client.list_tools()).tools} == {"get_project", "get_song"}
    asyncio.run(check())


@needs_mcp
def test_reuse_tools_are_discovered_and_forwarded_without_a_proxy_allowlist(gateway, monkeypatch):
    names = ["get_generators", "run_generator", "get_moves", "place_move", "get_snapshots", "take_snapshot", "restore_snapshot", "get_templates", "apply_template", "set_route"]
    monkeypatch.setitem(globals(), "SHOW_TOOLS", [
        {"name": name, "description": "Reuse fixture", "inputSchema": {"type": "object", "additionalProperties": True}}
        for name in names
    ])
    requests = [
        ("run_generator", {"generator": "sine", "params": {"cycleBeats": 0.5}, "blend": "multiply", "from": 2.4, "to": 18.4}),
        ("run_generator", {"planId": "opaque-preview", "allowOverLimit": True}),
        ("place_move", {"moveId": "rise", "placement": {"kind": "family", "family": "CHORUS", "fit": "repeat"}}),
        ("take_snapshot", {"name": "Before", "scope": "lane", "trackId": "dim"}),
        ("restore_snapshot", {"planId": "snapshot-preview"}),
        ("apply_template", {"templateId": "layout", "allSongs": True, "overwrite": False}),
        ("set_route", {"id": "r1", "response": {"version": 1, "enabled": True, "shape": {"kind": "ease", "mode": "ease:1.234567891234,2.345678912345"}, "min": 0.2, "max": 0.8, "invert": False, "deadband": 0.01}}),
    ]

    async def check():
        async with stdio_client(StdioServerParameters(command=SERVER_PYTHON, args=[str(SCRIPT)], env=gateway["env"])) as (read, write):
            async with ClientSession(read, write) as client:
                await client.initialize()
                assert {t.name for t in (await client.list_tools()).tools} == set(names)
                for name, args in requests:
                    assert not (await client.call_tool(name, args)).isError

    asyncio.run(check())
    actual = [c["params"] for c in gateway["calls"] if c["method"] == "tools/call"]
    assert actual == [{"name": name, "arguments": args} for name, args in requests]


@needs_mcp
def test_an_earshot_listen_order_is_heard_by_the_proxy_and_logged(gateway, monkeypatch, tmp_path):
    """EARSHOT [0.46.0]: the app answers an earshot_* call with a listen order; the proxy hears it itself (strukture_earshot.py
    beside it) instead of handing the order to the model, and writes the listen's LOG line through the app's log tool.
    The file is missing on purpose: the answer then does not depend on whether earshot is installed in this Python."""
    gone = str(tmp_path / "gone.wav")
    monkeypatch.setitem(globals(), "SHOW_TOOLS", [{"name": "earshot_describe", "description": "Hear.", "inputSchema": {"type": "object", "properties": {}}},
                                                  {"name": "get_project", "description": "Read.", "inputSchema": {"type": "object", "properties": {}}}])
    monkeypatch.setitem(CANNED, "earshot_describe", json.dumps({"earshot": {"op": "describe", "label": '"Fathom"', "sides": {"path": None}, "args": {"path": gone}, "wait": 10}}))
    monkeypatch.setitem(CANNED, "get_project", json.dumps({"earshot": {"op": "describe"}}))   # only earshot_* answers are orders
    monkeypatch.setitem(CANNED, "log", json.dumps({"ok": True}))

    async def check():
        async with stdio_client(StdioServerParameters(command=SERVER_PYTHON, args=[str(SCRIPT)], env=gateway["env"])) as (read, write):
            async with ClientSession(read, write) as client:
                init = await client.initialize()
                assert "earshot_status" in (init.instructions or "")
                heard = await client.call_tool("earshot_describe", {})
                assert heard.isError
                assert heard.content[0].text.startswith(f"no audio file at {gone}")
                passed = await client.call_tool("get_project", {})
                assert not passed.isError and json.loads(passed.content[0].text) == {"earshot": {"op": "describe"}}
                for _ in range(100):
                    if any(c["params"].get("name") == "log" for c in gateway["calls"] if c["method"] == "tools/call"):
                        break
                    await asyncio.sleep(0.05)

    asyncio.run(check())
    logs = [c["params"]["arguments"] for c in gateway["calls"] if c["method"] == "tools/call" and c["params"].get("name") == "log"]
    assert len(logs) == 1 and logs[0]["message"].startswith('EARSHOT could not hear "Fathom" (describe, job ') and "no audio file at" in logs[0]["message"]
    assert logs[0]["quiet"] is True   # a listen ending later never raises the LOG on the show screen


class App:
    """StruKture as a client sees it come and go: a gateway on one port, opened and closed with every connection."""

    def __init__(self) -> None:
        with socket.socket() as probe:
            probe.bind(("127.0.0.1", 0))
            self.port = probe.getsockname()[1]
        self.env = {"STRUKTURE_MCP_PORT": str(self.port), "STRUKTURE_MCP_TOKEN": "test-token"}
        self.requests: list[dict] = []
        self.tcp = None

    def open(self) -> None:
        app, self.sockets = self, []

        class Handler(socketserver.StreamRequestHandler):
            def setup(self):
                super().setup()
                app.sockets.append(self.connection)

            def handle(self):
                try:
                    for line in self.rfile:
                        req = json.loads(line)
                        app.requests.append(req)
                        result = {"tools": SHOW_TOOLS} if req["method"] == "tools/list" else {"ok": True} if req["method"] == "ping" else {"content": [{"type": "text", "text": "{}"}]}
                        self.wfile.write((json.dumps({"id": req["id"], "result": result}) + "\n").encode())
                except OSError:
                    pass

        self.tcp = socketserver.ThreadingTCPServer(("127.0.0.1", self.port), Handler)
        self.tcp.daemon_threads = True
        threading.Thread(target=self.tcp.serve_forever, kwargs={"poll_interval": 0.05}, daemon=True).start()

    def close(self) -> None:
        if self.tcp is None:
            return
        self.tcp.shutdown()
        self.tcp.server_close()
        for s in self.sockets:
            try:
                s.shutdown(socket.SHUT_RDWR)
            except OSError:
                pass
            s.close()
        self.tcp = None


@pytest.fixture
def app():
    a = App()
    try:
        yield a
    finally:
        a.close()


class Told:
    """The tools/list_changed notifications a client receives."""

    def __init__(self) -> None:
        self.count = 0

    async def __call__(self, message) -> None:
        if getattr(getattr(message, "root", None), "method", "") == "notifications/tools/list_changed":
            self.count += 1

    async def reaches(self, count: int, seconds: float = 20.0) -> bool:
        deadline = time.monotonic() + seconds
        while self.count < count and time.monotonic() < deadline:
            await asyncio.sleep(0.05)
        return self.count >= count


async def tool_names(client) -> set[str]:
    return {t.name for t in (await client.list_tools()).tools}


@needs_mcp
def test_a_client_is_told_when_the_app_starts_and_when_it_stops(app):
    """A client that connected before StruKture was open had app_status alone until it reconnected."""
    told = Told()

    async def check():
        async with stdio_client(StdioServerParameters(command=SERVER_PYTHON, args=[str(SCRIPT)], env=app.env)) as (read, write):
            async with ClientSession(read, write, message_handler=told) as client:
                init = await client.initialize()
                assert init.capabilities.tools.listChanged is True
                assert await tool_names(client) == {"app_status"}
                app.open()
                assert await told.reaches(1), "the app answers and the client was not told"
                assert await tool_names(client) == {"get_project", "get_song"}
                # with the app's tools in the client's hands it only watches: no request, so no line in the app's LOG
                asked = len(app.requests)
                await asyncio.sleep(7)
                assert (told.count, len(app.requests)) == (1, asked)
                app.close()
                assert await told.reaches(2), "the app closed and the client was not told"
                assert await tool_names(client) == {"app_status"}
                app.open()
                assert await told.reaches(3)

    asyncio.run(check())


class RawClient:
    """The server's stdio as a client that lists only when it wants to (the Python SDK's session lists after a call)."""

    def __init__(self, env: dict[str, str]) -> None:
        self.proc = subprocess.Popen([SERVER_PYTHON, str(SCRIPT)], env={**os.environ, **env}, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                     stderr=subprocess.PIPE, text=True, encoding="utf-8", creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        self.lines: queue.Queue = queue.Queue()
        threading.Thread(target=self._read, daemon=True).start()
        self.request(1, "initialize", {"protocolVersion": "2025-06-18", "capabilities": {}, "clientInfo": {"name": "t", "version": "1"}})
        self.send({"jsonrpc": "2.0", "method": "notifications/initialized"})

    def _read(self) -> None:
        for line in self.proc.stdout:
            self.lines.put(json.loads(line))   # anything but a JSON message on stdout fails here
        self.lines.put(None)

    def send(self, message: dict) -> None:
        self.proc.stdin.write(json.dumps(message) + "\n")
        self.proc.stdin.flush()

    def request(self, ident: int, method: str, params: dict | None = None) -> dict:
        self.send({"jsonrpc": "2.0", "id": ident, "method": method, **({"params": params} if params else {})})
        message = self.lines.get(timeout=30)
        assert message["id"] == ident, message
        return message["result"]


@pytest.fixture
def raw(app):
    client = RawClient(app.env)
    try:
        yield client
    finally:
        client.proc.kill()
        client.proc.communicate()


@needs_mcp
def test_a_call_before_the_client_lists_again_does_not_hide_the_change(app, raw):
    """The SDK lists the tools for itself to check a call's arguments: the client never sees that list."""
    assert [t["name"] for t in raw.request(2, "tools/list")["tools"]] == ["app_status"]
    app.open()
    raw.request(3, "tools/call", {"name": "get_project", "arguments": {}})
    assert [r["method"] for r in app.requests][:2] == ["tools/list", "tools/call"]
    assert raw.lines.get(timeout=20)["method"] == "notifications/tools/list_changed"


@needs_mcp
def test_app_status_tells_the_client_at_once(app):
    told = Told()

    async def check():
        async with stdio_client(StdioServerParameters(command=SERVER_PYTHON, args=[str(SCRIPT)], env=app.env)) as (read, write):
            async with ClientSession(read, write, message_handler=told) as client:
                await client.initialize()
                assert await tool_names(client) == {"app_status"}
                app.open()
                assert json.loads((await client.call_tool("app_status", {})).content[0].text)["reachable"]
                assert await told.reaches(1, 1.0)
                await asyncio.sleep(4)
                assert told.count == 1   # said once, until the client lists again

    asyncio.run(check())


@needs_mcp
def test_the_server_ends_with_its_client_while_it_watches_for_the_app(app, raw):
    """No thread that keeps the process when the client leaves."""
    assert [t["name"] for t in raw.request(2, "tools/list")["tools"]] == ["app_status"]
    time.sleep(3.5)   # in the middle of a look at the closed port
    raw.proc.stdin.close()
    raw.proc.wait(timeout=5)
    assert raw.lines.get(timeout=5) is None
    assert "Traceback" not in raw.proc.stderr.read()


@needs_mcp
def test_the_tools_that_work_on_a_whole_song_or_set_are_waited_for(monkeypatch):
    """The app's own gateway waits 300 s for a call: a bake or TIME TO VOICE answered after 60 s read as "did not answer"."""
    mod = load_proxy()
    waits = {}

    def call(method, params=None, timeout=60.0, client=None, **_):
        waits[params["name"]] = timeout
        return {"content": [{"type": "text", "text": "{}"}]}

    monkeypatch.setattr(mod.gateway, "call", call)
    for name in ("get_project", "time_lyrics", "lightact_export", "import_live_set", "touchdesigner_bake"):
        asyncio.run(mod.call_tool(name, {}))
    native_s = int(re.search(r"pendingTimeoutMs = (\d+)", (REPO / "cpp/juce_app/src/McpGateway.h").read_text(encoding="utf-8"))[1]) / 1000
    assert waits.pop("get_project") == 60
    assert all(native_s < wait <= native_s + 10 for wait in waits.values()), waits   # the app's own answer comes first
    # every name is a tool the app has
    source = "".join(p.read_text(encoding="utf-8") for p in (REPO / "frontend/src/engine").glob("mcp*.ts") if ".test." not in p.name)
    assert [n for n in sorted(mod.LONG_TOOLS) if f"name: '{n}'" not in source] == []


class CodexClient:
    """Drive the real Codex app-server MCP client without a model turn or account credentials."""

    def __init__(self, process):
        self.process = process
        self.messages = queue.Queue()
        self.seq = 0
        self.reader = threading.Thread(target=self._read, daemon=True)
        self.reader.start()

    def _read(self):
        for line in self.process.stdout:
            self.messages.put(json.loads(line))
        self.messages.put({"error": "Codex exited before replying"})

    def notify(self, method, params=None):
        self.process.stdin.write(json.dumps({"method": method, "params": params}) + "\n")
        self.process.stdin.flush()

    def request(self, method, params):
        self.seq += 1
        self.process.stdin.write(json.dumps({"id": self.seq, "method": method, "params": params}) + "\n")
        self.process.stdin.flush()
        deadline = time.monotonic() + 30
        while True:
            message = self.messages.get(timeout=max(0, deadline - time.monotonic()))
            if message.get("id") == self.seq or ("error" in message and "id" not in message):
                assert "error" not in message, message
                return message["result"]


@needs_mcp
@pytest.mark.skipif(os.environ.get("STRUKTURE_TEST_CODEX") != "1", reason="opt in with STRUKTURE_TEST_CODEX=1 and Codex on PATH")
@pytest.mark.parametrize("dev", [False, True])
def test_codex_round_trip(gateway, tmp_path, dev):
    codex = shutil.which("codex")
    assert codex, "Codex CLI must be on PATH"
    # All configuration and Codex task state stay in this temporary home.
    codex_home = tmp_path / "codex home"
    codex_home.mkdir()
    name = "strukture-dev" if dev else "strukture"
    args = [str(SCRIPT)] + (["--dev", "--repo", str(REPO)] if dev else [])
    config = f"[mcp_servers.{name}]\ncommand = {json.dumps(SERVER_PYTHON)}\nargs = {json.dumps(args)}\n"
    config += f"[mcp_servers.{name}.env]\n" + "".join(f"{key} = {json.dumps(value)}\n" for key, value in gateway["env"].items())
    (codex_home / "config.toml").write_text(config, encoding="utf-8")
    env = {**os.environ, "CODEX_HOME": str(codex_home)}
    flags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
    # Check the equivalent CLI registration in a second isolated home, including --dev --repo.
    cli_home = tmp_path / "cli home"
    cli_home.mkdir()
    cli = [codex, "mcp", "add", name]
    for key, value in gateway["env"].items():
        cli.extend(["--env", f"{key}={value}"])
    cli.extend(["--", SERVER_PYTHON, *args])
    subprocess.run(cli, cwd=tmp_path, env={**env, "CODEX_HOME": str(cli_home)}, stdin=subprocess.DEVNULL,
                   capture_output=True, text=True, check=True, timeout=30, creationflags=flags)
    saved = subprocess.run([codex, "mcp", "get", name, "--json"], cwd=tmp_path, env={**env, "CODEX_HOME": str(cli_home)},
                           stdin=subprocess.DEVNULL, capture_output=True, text=True, check=True, timeout=30, creationflags=flags)
    registered = json.loads(saved.stdout)["transport"]
    assert registered["command"] == SERVER_PYTHON
    assert registered["args"] == args
    assert registered["env"] == gateway["env"]
    with (tmp_path / "codex-stderr.log").open("w", encoding="utf-8") as stderr:
        process = subprocess.Popen([codex, "app-server"], cwd=tmp_path, env=env, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                   stderr=stderr, text=True, encoding="utf-8", creationflags=flags)
        try:
            client = CodexClient(process)
            init = client.request("initialize", {"clientInfo": {"name": "strukture_mcp_test", "version": "1.0"}, "capabilities": {"experimentalApi": True}})
            client.notify("initialized")
            thread = client.request("thread/start", {"cwd": str(tmp_path), "ephemeral": True})
            thread_id = thread["thread"]["id"]
            listed = client.request("mcpServerStatus/list", {"threadId": thread_id})
            server = next(s for s in listed["data"] if s["name"] == name)
            names = {t["name"] for t in server["tools"].values()}
            assert names == {"get_project", "get_song"} | (DEV_NAMES if dev else set()), server
            result = client.request("mcpServer/tool/call", {"threadId": thread_id, "server": name, "tool": "get_project", "arguments": {}})
            assert not result.get("isError")
            assert json.loads(result["content"][0]["text"])["name"] == "MCP smoke test"
            error = client.request("mcpServer/tool/call", {"threadId": thread_id, "server": name, "tool": "get_song", "arguments": {"song": "missing"}})
            assert error["isError"]
            if dev:
                repo = client.request("mcpServer/tool/call", {"threadId": thread_id, "server": name, "tool": "repo_read", "arguments": {"path": "frontend/package.json", "from": 1, "to": 3}})
                assert not repo.get("isError")
                assert "strukture-frontend" in repo["content"][0]["text"]
            print(json.dumps({"client": init, "server": name, "config": config, "tools": sorted(names), "result": result, "error": error}))
        finally:
            process.stdin.close()
            try:
                process.wait(timeout=10)
            except subprocess.TimeoutExpired:
                process.kill()
                process.wait(timeout=5)
            client.reader.join(timeout=5)
    assert any(c["method"] == "tools/call" for c in gateway["calls"])


# ---------- the Gateway itself [0.41.0]: kept-alive connections, what is retried, discovery ----------

def load_proxy():
    """scripts/strukture_mcp.py as a module of its own (None without the mcp package: the script exits then)."""
    spec = importlib.util.spec_from_file_location("strukture_mcp_under_test", SCRIPT)
    mod = importlib.util.module_from_spec(spec)
    try:
        spec.loader.exec_module(mod)
    except SystemExit:
        return None
    return mod


class FakeGateway:
    """StruKture's gateway as 0.41.0 runs it: one connection carries many requests, each answered by id."""

    TOKEN = "test-token"

    def __init__(self) -> None:
        self.requests: list[dict] = []
        self.connections = 0
        self.close_after_answer = False
        self.drop = lambda req: False  # read the request, then close without answering
        # as the gateway refuses a connection (33 open) or a line (over 1 MB): an id-null error, a half-close, then what
        # the client still sends is read until it closes [0.41.0]
        self.refuse: dict | None = None
        self.refuse_line = lambda req: None  # an id-null error for this request instead of its answer, then close
        outer = self

        class Handler(socketserver.StreamRequestHandler):
            def setup(self):
                super().setup()
                outer.connections += 1

            def _refuse_and_close(self, error):
                self.wfile.write((json.dumps({"id": None, "error": error}) + "\n").encode())
                self.wfile.flush()
                try:
                    self.connection.shutdown(socket.SHUT_WR)
                    while self.connection.recv(65536):
                        pass
                except OSError:
                    pass

            def handle(self):
                self.connection.settimeout(5)
                if outer.refuse is not None:
                    self._refuse_and_close(outer.refuse)
                    return
                for line in self.rfile:
                    req = json.loads(line)
                    outer.requests.append(req)
                    if outer.drop(req):
                        return
                    refusal = outer.refuse_line(req)
                    if refusal is not None:
                        self._refuse_and_close(refusal)
                        return
                    if req.get("token") != outer.TOKEN:
                        reply = {"id": req["id"], "error": {"code": 401, "message": "bad token"}}
                    else:
                        reply = {"id": req["id"], "result": {"method": req["method"], "n": len(outer.requests)}}
                    self.wfile.write((json.dumps(reply) + "\n").encode())
                    if outer.close_after_answer:
                        return

        self.tcp = socketserver.ThreadingTCPServer(("127.0.0.1", 0), Handler)
        self.tcp.daemon_threads = True
        self.port = self.tcp.server_address[1]
        self.thread = threading.Thread(target=self.tcp.serve_forever, daemon=True)
        self.thread.start()

    def stop(self) -> None:
        self.tcp.shutdown()
        self.tcp.server_close()
        self.thread.join(timeout=5)


class GatewayTests(unittest.TestCase):
    def setUp(self) -> None:
        self.mod = load_proxy()
        if self.mod is None:
            self.skipTest("the mcp package is not installed")
        self.server = FakeGateway()
        self.reads = 0
        port = self.server.port

        def sources(include_shares: bool = False):
            self.reads += 1
            return [(port, FakeGateway.TOKEN, "test")]

        self.mod.discovery_sources = sources
        self.gw = self.mod.Gateway()

    def tearDown(self) -> None:
        if self.mod is not None:
            self.gw.close()
            self.server.stop()

    def tools_call(self, name: str) -> dict:
        return self.gw.call("tools/call", {"name": name, "arguments": {}}, 5.0)

    def test_keeps_one_connection(self) -> None:
        for _ in range(5):
            self.tools_call("get_project")
        self.assertEqual(self.server.connections, 1)
        self.assertEqual(len(self.server.requests), 5)
        self.assertEqual(self.reads, 1)  # the sources are read once

    def test_reconnects_after_the_app_closes_it(self) -> None:
        self.server.close_after_answer = True
        for _ in range(3):
            self.assertEqual(self.tools_call("get_project")["method"], "tools/call")
            time.sleep(0.05)
        self.assertEqual(len([r for r in self.server.requests if r["method"] == "tools/call"]), 3)
        self.assertEqual(self.server.connections, 3)

    def test_discovery_is_read_once_and_again_on_401(self) -> None:
        port = self.server.port
        files = [[(port, "stale-token", "old file")], [(port, FakeGateway.TOKEN, "new file")]]

        def sources(include_shares: bool = False):
            self.reads += 1
            return files[min(self.reads - 1, 1)]

        self.mod.discovery_sources = sources
        self.reads = 0
        self.tools_call("get_project")
        self.assertEqual(self.reads, 2)  # the stale token answered 401: read again, the new token answered
        self.tools_call("get_project")
        self.tools_call("get_project")
        self.assertEqual(self.reads, 2)  # then never again while it answers
        self.assertEqual(self.gw.active[2], "new file")

    def test_mac_path_first(self) -> None:
        with tempfile.TemporaryDirectory() as home:
            for sub, port, token in (("Library/StruKture", 1, "a"), ("Library/Application Support/StruKture", 2, "b")):
                p = Path(home) / sub
                p.mkdir(parents=True)
                (p / "mcp.json").write_text(json.dumps({"port": port, "token": token}), encoding="utf-8")
            keep = {k: v for k, v in os.environ.items() if k not in ("APPDATA", "LOCALAPPDATA", "STRUKTURE_MCP_PORT", "STRUKTURE_MCP_TOKEN")}
            mod = load_proxy()
            with mock.patch.dict(os.environ, keep, clear=True), mock.patch.object(Path, "home", return_value=Path(home)):
                names = [str(p) for p in mod.discovery_candidates()]
                self.assertLess(names.index(str(Path(home) / "Library" / "StruKture" / "mcp.json")), names.index(str(Path(home) / "Library" / "Application Support" / "StruKture" / "mcp.json")))
                self.assertFalse(any("localhost" in n for n in names))  # the admin shares only when asked for
                self.assertEqual([s[:2] for s in mod.discovery_sources()], [(1, "a"), (2, "b")])

    def test_client_label_sent(self) -> None:
        self.gw.call("tools/list", None, 5.0, "Claude via strukture_mcp.py")
        self.gw.call("ping", None, 5.0)
        self.assertEqual([r["client"] for r in self.server.requests], ["Claude via strukture_mcp.py", "strukture_mcp.py"])
        self.assertEqual(self.mod.client_label(), "strukture_mcp.py")  # outside an MCP request

    def test_write_is_not_retried_after_send(self) -> None:
        self.server.drop = lambda req: req["method"] == "tools/call" and req["params"]["name"] == "set_keyframes"
        with self.assertRaises(RuntimeError) as caught:
            self.tools_call("set_keyframes")
        self.assertIn("it may have run", str(caught.exception))
        self.assertEqual(len([r for r in self.server.requests if r["method"] == "tools/call"]), 1)

    def test_a_refused_connection_says_why_and_that_nothing_ran(self) -> None:
        # the gateway's 33rd connection: {"id": null, "error": -32003} - for a write that is no "it may have run"
        self.server.refuse = {"code": -32003, "message": "StruKture's MCP server already has 32 connections — close the ones you no longer use"}
        for name in ("set_keyframes", "get_project"):
            with self.assertRaises(RuntimeError) as caught:
                self.tools_call(name)
            text = str(caught.exception)
            self.assertIn("refused the request before it ran", text, name)
            self.assertIn("32 connections", text, name)
            self.assertNotIn("may have run", text, name)
            self.assertNotIn("no StruKture gateway answered", text, name)

    def test_a_refused_line_says_why_and_the_next_call_reconnects(self) -> None:
        self.server.refuse_line = lambda req: {"code": -32600, "message": "a request line is longer than 1 MB"} if req["params"].get("name") == "set_keyframes" else None
        with self.assertRaises(RuntimeError) as caught:
            self.tools_call("set_keyframes")
        self.assertIn("refused the request before it ran: a request line is longer than 1 MB", str(caught.exception))
        self.assertEqual(self.tools_call("get_project")["method"], "tools/call")  # a new connection: the refused one was closed
        self.assertEqual(self.server.connections, 2)

    def test_read_is_retried_after_send(self) -> None:
        dropped = []

        def drop(req):
            if req["method"] == "tools/call" and not dropped:
                dropped.append(req["id"])
                return True
            return False

        self.server.drop = drop
        self.assertEqual(self.tools_call("get_project")["method"], "tools/call")
        self.assertEqual(len([r for r in self.server.requests if r["method"] == "tools/call"]), 2)
        self.assertEqual(self.server.connections, 2)


if __name__ == "__main__":
    unittest.main()
