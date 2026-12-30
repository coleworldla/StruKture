#!/usr/bin/env python3
"""StruKture MCP server.

Launched over stdio by an MCP client (Codex, Claude Desktop, Claude Code, any other) and
forwards tool calls to the running StruKture app through its local gateway
(Settings › MCP). Tools are whatever the app exposes (`tools/list`), so several
models can read the same show and build it together. With ``--dev`` the server
adds developer tools that work on the StruKture source tree (tests, type check,
build, git, file reads) next to the app's own ``dev_*`` tools.

Requires the ``mcp`` package (1.x) — the stem-engine installer adds it.
"""
from __future__ import annotations

import argparse
import asyncio
import json
import os
import re
import select
import socket
import subprocess
import sys
import threading
import uuid
from pathlib import Path
from typing import Any

try:
    import mcp.types as types
    from mcp.server import NotificationOptions, Server
    from mcp.server.stdio import stdio_server
except ImportError:  # pragma: no cover
    sys.stderr.write("strukture_mcp: the 'mcp' package is missing — run Settings › MODELS › REINSTALL STEM ENGINE, or pip install 'mcp<2'\n")
    raise SystemExit(2)

DISCOVERY_NAMES = ("mcp.json",)


def discovery_candidates(include_shares: bool = False) -> list[Path]:
    out: list[Path] = []
    for env in ("APPDATA", "LOCALAPPDATA"):
        base = os.environ.get(env)
        if base:
            out.append(Path(base) / "StruKture" / "mcp.json")
    home = Path.home()
    # the Mac app writes ~/Library/StruKture/mcp.json (JUCE's user application data folder); the
    # Application Support copy is a fallback for older builds
    out.append(home / "Library" / "StruKture" / "mcp.json")
    out.append(home / "Library" / "Application Support" / "StruKture" / "mcp.json")
    out.append(home / ".config" / "StruKture" / "mcp.json")
    if include_shares and os.name == "nt":
        # A client launched by a packaged (MSIX / AppContainer) app - Claude desktop, Claude Code
        # inside it - sees a private shadow of %APPDATA% as soon as anything in that container has
        # written there, and the shadow can be stale. The same file through the local admin share
        # is not virtualized; it is tried only once every other place failed (an unreachable share
        # can take seconds to give up).
        for env in ("APPDATA", "LOCALAPPDATA"):
            base = os.environ.get(env, "")
            if len(base) > 2 and base[1] == ":":
                out.append(Path("//localhost/" + base[0] + "$" + base[2:].replace("\\", "/")) / "StruKture" / "mcp.json")
    return out


EXPLICIT: tuple[int, str] | None = None  # --port / --token on the command line


def discovery_sources(include_shares: bool = False) -> list[tuple[int, str, str]]:
    """Every (port, token, where) worth trying, most explicit first: the command line, the
    environment, then each discovery file. A stale copy is skipped when the gateway answers 401."""
    out: list[tuple[int, str, str]] = []
    if EXPLICIT:
        out.append((EXPLICIT[0], EXPLICIT[1], "command line"))
    port = os.environ.get("STRUKTURE_MCP_PORT")
    token = os.environ.get("STRUKTURE_MCP_TOKEN")
    if port and token:
        try:
            out.append((int(port), token, "environment"))
        except ValueError:
            pass
    for p in discovery_candidates(include_shares):
        try:
            d = json.loads(p.read_text(encoding="utf-8"))
            if d.get("port") and d.get("token"):
                src = (int(d["port"]), str(d["token"]), str(p))
                if all(s[:2] != src[:2] for s in out):
                    out.append(src)
        except (OSError, ValueError):
            continue
    return out


def read_discovery() -> tuple[int, str] | None:
    src = discovery_sources()
    return (src[0][0], src[0][1]) if src else None


class GatewayError(RuntimeError):
    def __init__(self, code: Any, message: str, refused: bool = False) -> None:
        super().__init__(message)
        self.code = code
        self.message = message
        # an error with "id": null: the gateway refused the line (or the connection) before it reached StruKture's
        # interface - nothing ran, and the gateway may close the connection after it [0.41.0]
        self.refused = refused


class _SendFailed(ConnectionError):
    """The request did not leave: nothing can have run."""


class _Dropped(ConnectionError):
    """The request left, and the connection closed before its answer: it may have run."""


# Calls that only read: one dropped after it left is asked again (a write never is - it may have run).
READ_METHODS = ("tools/list", "ping")
READ_TOOL = re.compile(r"^(get_|estimate_|detect_|earshot_)|_status$|^(lane_values|deck_history|ndi_sources|ndi_frame)$")


# Tools that answer when their work on a whole song, project or set is done. StruKture's gateway waits 300 s for any
# call and then says so itself (McpGateway.h, pendingTimeoutMs): this side gives up just after it, else a bake that
# finishes in 90 s reads as "did not answer". Every other call answers within a minute.
LONG_TOOLS = frozenset({"time_lyrics", "essentia_analyze_song", "get_ableton_set", "import_ableton", "import_live_set",
                        "lightact_export", "lightact_send", "notch_prepare", "notch_bake", "disguise_bake", "touchdesigner_bake"})
CALL_S = 60.0
LONG_CALL_S = 305.0


def is_read(method: str, params: dict[str, Any] | None) -> bool:
    if method in READ_METHODS:
        return True
    return method == "tools/call" and bool(READ_TOOL.search(str((params or {}).get("name", ""))))


class _Conn:
    """One kept-alive connection to the gateway: one request at a time, its answer found by id."""

    def __init__(self, port: int, connect_timeout: float = 5.0) -> None:
        self.port = port
        self.sock = socket.create_connection(("127.0.0.1", port), timeout=connect_timeout)
        try:
            self.sock.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
        except OSError:
            pass
        self.buf = b""

    def close(self) -> None:
        try:
            self.sock.close()
        except OSError:
            pass

    def stale(self) -> bool:
        """An idle connection the app closed (or that broke): readable with nothing to read."""
        try:
            readable, _, _ = select.select([self.sock], [], [], 0)
            if not readable:
                return False
            return self.sock.recv(1, socket.MSG_PEEK) == b""
        except (OSError, ValueError):
            return True

    def _line(self) -> bytes:
        while b"\n" not in self.buf:
            chunk = self.sock.recv(65536)
            if not chunk:
                raise _Dropped("StruKture closed the connection")
            self.buf += chunk
        line, self.buf = self.buf.split(b"\n", 1)
        return line

    def request(self, req: dict[str, Any], timeout: float) -> Any:
        self.sock.settimeout(timeout)
        data = (json.dumps(req) + "\n").encode("utf-8")
        try:
            self.sock.sendall(data)
        except socket.timeout:
            raise
        except OSError as exc:
            raise _SendFailed(str(exc)) from None
        want = req["id"]
        while True:
            try:
                line = self._line()
            except socket.timeout:
                raise
            except _Dropped:
                raise
            except OSError as exc:
                raise _Dropped(str(exc)) from None
            try:
                resp = json.loads(line.decode("utf-8", errors="replace"))
            except ValueError:
                continue
            if not isinstance(resp, dict):
                continue
            # one request at a time on this connection: an error with "id": null answers it - the gateway refused it
            # before it ran (33 connections, a line over 1 MB, not JSON) [0.41.0]
            refused = resp.get("id") is None and "error" in resp
            if not refused and resp.get("id") != want:
                continue  # a line for another request (a late answer): not ours
            if "error" in resp:
                err = resp["error"]
                code = err.get("code") if isinstance(err, dict) else None
                raise GatewayError(code, err.get("message") if isinstance(err, dict) else str(err), refused)
            return resp.get("result")


class Gateway:
    """Kept-alive connections (StruKture 0.41.0 answers on the same socket at once); a dropped one is reopened.

    Calls run in worker threads (asyncio.to_thread), so each takes a connection of its own from the idle list and
    gives it back after its answer; the discovery files are read once and again only when every source they gave
    failed (a 401 says the token is stale)."""

    MAX_IDLE = 4

    def __init__(self) -> None:
        self.last_error = ""
        self.active: tuple[int, str, str] | None = None  # the (port, token, where) that last answered
        self._lock = threading.Lock()
        self._idle: dict[int, list[_Conn]] = {}
        self._sources: list[tuple[int, str, str]] | None = None
        self._sources_shares = False

    def sources(self, refresh: bool = False, include_shares: bool = False) -> list[tuple[int, str, str]]:
        with self._lock:
            if refresh or self._sources is None or (include_shares and not self._sources_shares):
                self._sources = discovery_sources(include_shares)
                self._sources_shares = include_shares
            return list(self._sources)

    def _take(self, port: int) -> _Conn | None:
        while True:
            with self._lock:
                conns = self._idle.get(port) or []
                conn = conns.pop() if conns else None
            if conn is None:
                return None
            if not conn.stale():
                return conn
            conn.close()

    def _give_back(self, conn: _Conn) -> None:
        with self._lock:
            conns = self._idle.setdefault(conn.port, [])
            if len(conns) < self.MAX_IDLE:
                conns.append(conn)
                return
        conn.close()

    def close(self) -> None:
        with self._lock:
            conns = [c for cs in self._idle.values() for c in cs]
            self._idle.clear()
        for c in conns:
            c.close()

    def _ask(self, port: int, req: dict[str, Any], timeout: float, read: bool) -> Any:
        conn = self._take(port)
        if conn is None:
            conn = _Conn(port)  # a refused connection: OSError, the caller moves on
        retried = False
        while True:
            try:
                result = conn.request(req, timeout)
            except _SendFailed:
                conn.close()
                if retried:
                    raise
                retried = True
                conn = _Conn(port)
                continue
            except _Dropped:
                conn.close()
                if not read:
                    raise _MayHaveRun() from None
                if retried:
                    raise
                retried = True
                conn = _Conn(port)
                continue
            except socket.timeout:
                conn.close()  # a late answer must never meet the next call
                raise
            except GatewayError as exc:
                if exc.code == 401 or exc.refused:
                    conn.close()
                else:
                    self._give_back(conn)
                raise
            self._give_back(conn)
            return result

    def alive(self) -> bool:
        """Whether the app that last answered still holds a connection of ours, or takes a new one. Asks nothing: a
        request would be a line in its LOG."""
        source = self.active
        if source is None:
            return False
        conn = self._take(source[0])
        if conn is None:
            try:
                conn = _Conn(source[0])
            except OSError:
                return False
        self._give_back(conn)
        return True

    def call(self, method: str, params: dict[str, Any] | None = None, timeout: float = CALL_S, client: str | None = None,
             shares: bool = True) -> Any:
        """Try the source that last worked, then every other one; a 401 (stale token) or a refused
        connection moves on to the next candidate instead of failing the call. When every cached source
        failed, the discovery files are read again, then with the admin-share copies too (unless `shares` is off)."""
        read = is_read(method, params)
        failures: list[str] = []
        tried: set[tuple[int, str]] = set()
        found = False
        for refresh, with_shares in ((False, False), (True, False), (True, True)):
            if with_shares and not shares:
                break
            sources = self.sources(refresh=refresh, include_shares=with_shares)
            found = found or bool(sources)
            ordered = ([self.active] if self.active in sources else []) + [s for s in sources if s != self.active]
            for port, token, where in ordered:
                if (port, token) in tried:
                    continue
                tried.add((port, token))
                req = {"id": uuid.uuid4().hex, "token": token, "method": method, "params": params or {}, "client": client or CLIENT_LABEL}
                try:
                    result = self._ask(port, req, timeout, read)
                    self.active = (port, token, where)
                    return result
                except GatewayError as exc:
                    if exc.code == 401:
                        failures.append(f"{where}: stale token (401)")
                        continue
                    if exc.refused:
                        raise RuntimeError(f"StruKture refused the request before it ran: {exc.message} (StruKture's LOG says so too)") from None
                    raise RuntimeError(exc.message) from None
                except _MayHaveRun:
                    raise RuntimeError("StruKture closed the connection after the request - it may have run; check the LOG") from None
                except socket.timeout:
                    raise RuntimeError(f"StruKture did not answer within {timeout:g} s - check the LOG") from None
                except OSError as exc:
                    failures.append(f"{where}: port {port} not answering ({exc})")
                    continue
        if not found:
            raise RuntimeError("StruKture is not running with the MCP server on (Settings › MCP › MCP server), and no discovery file, STRUKTURE_MCP_PORT/TOKEN or --port/--token was found")
        self.last_error = "; ".join(failures)
        raise RuntimeError("no StruKture gateway answered — " + self.last_error + " · check Settings › MCP (status, Discovery file, token) or set STRUKTURE_MCP_PORT / STRUKTURE_MCP_TOKEN")


class _MayHaveRun(Exception):
    """A write whose connection closed after it left."""


CLIENT_LABEL = "strukture_mcp.py"


def client_label() -> str:
    """What StruKture's LOG names this client by: the MCP client's own name when it gave one."""
    try:
        info = server.request_context.session.client_params.clientInfo
        name = str(info.name or "").strip()
        if name:
            return f"{name} via strukture_mcp.py"
    except (LookupError, AttributeError):
        pass
    return CLIENT_LABEL


gateway = Gateway()
# What every model is told on connecting (InitializeResult.instructions) - ASCII only: the stem engine's installer copies this file.
INSTRUCTIONS = (
    "StruKture is a live-show app: songs, analysis, SIGNAL NOTES, KEYFRAMES, routing to lighting and video software. "
    "The tools act on the running app; everything they do shows in its LOG. "
    "Before you walk someone through setting up or using a panel or a workflow (Resolume Arena, DECK SYNC, MIDI to notes, "
    "OSC routes, beat gates, timecode, LightAct export ...), call get_guide with the topic and follow the user guide it returns: it is "
    "the guide of the installed version, newer than what you may remember. With FOLLOW THE MODEL on (Settings > MCP) the "
    "USER GUIDE panel opens at that section, so the user reads along; open the panels it names with show. "
    "With BACKUP on, only the LIVE computer takes writes; get_backup_status tells which one is LIVE. "
    "With EARSHOT on (Settings > MCP), the earshot_* tools let you hear songs, stems, sections and audio files: "
    "call earshot_status first."
)
try:
    server = Server("strukture", instructions=INSTRUCTIONS)
except TypeError:  # an mcp 1.x older than server instructions
    server = Server("strukture")
DEV = False
REPO = Path(os.environ.get("STRUKTURE_REPO", "")) if os.environ.get("STRUKTURE_REPO") else None

DEV_TOOLS: list[types.Tool] = [
    types.Tool(name="repo_status", description="Developer: git status + last commits of the StruKture repository.", inputSchema={"type": "object", "properties": {}}),
    types.Tool(name="repo_tests", description="Developer: run the frontend test suite (vitest) and the worker tests; returns the summary.", inputSchema={"type": "object", "properties": {"filter": {"type": "string", "description": "vitest file filter"}}}),
    types.Tool(name="repo_typecheck", description="Developer: tsc --noEmit on the frontend.", inputSchema={"type": "object", "properties": {}}),
    types.Tool(name="repo_build_frontend", description="Developer: vite build (the desktop app bundles frontend/dist).", inputSchema={"type": "object", "properties": {}}),
    types.Tool(name="repo_read", description="Developer: read a repository file (relative path), optionally a line range.", inputSchema={"type": "object", "properties": {"path": {"type": "string"}, "from": {"type": "integer"}, "to": {"type": "integer"}}, "required": ["path"]}),
    types.Tool(name="repo_search", description="Developer: search the repository with a regular expression (ripgrep when present, else Python).", inputSchema={"type": "object", "properties": {"pattern": {"type": "string"}, "glob": {"type": "string", "description": "e.g. *.ts"}, "max": {"type": "integer"}}, "required": ["pattern"]}),
]


def run_cmd(args: list[str], cwd: Path, timeout: int = 600) -> str:
    """Run a tool without touching the MCP stdio pipes: no shell, stdin from the null device, no console window."""
    import shutil  # noqa: PLC0415

    exe = shutil.which(args[0]) or (shutil.which(args[0] + ".cmd") if os.name == "nt" else None) or args[0]
    flags = getattr(subprocess, "CREATE_NO_WINDOW", 0) if os.name == "nt" else 0
    try:
        p = subprocess.run([exe, *args[1:]], cwd=str(cwd), stdin=subprocess.DEVNULL, capture_output=True, text=True,
                           timeout=timeout, creationflags=flags, encoding="utf-8", errors="replace")
        out = (p.stdout or "") + (("\n" + p.stderr) if p.stderr else "")
        return f"exit {p.returncode}\n{out[-12000:]}"
    except subprocess.TimeoutExpired:
        return f"timed out after {timeout}s"
    except OSError as exc:
        return f"could not run {args[0]}: {exc}"


def need_repo() -> Path:
    if not REPO or not REPO.is_dir():
        raise RuntimeError("set --repo <path> (or STRUKTURE_REPO) to the StruKture source tree for the repo_* tools")
    return REPO


def dev_call(name: str, args: dict[str, Any]) -> str:
    repo = need_repo()
    if name == "repo_status":
        return run_cmd(["git", "status", "--short"], repo) + "\n" + run_cmd(["git", "log", "--oneline", "-8"], repo)
    if name == "repo_tests":
        cmd = ["npx", "vitest", "run"] + ([str(args["filter"])] if args.get("filter") else [])
        front = run_cmd(cmd, repo / "frontend", 900)
        worker = run_cmd([sys.executable, "-m", "pytest", "-q", "scripts/tests/test_strukture_helper_worker.py"], repo, 300)
        return "frontend:\n" + front[-4000:] + "\n\nworker:\n" + worker[-2000:]
    if name == "repo_typecheck":
        return run_cmd(["npx", "tsc", "--noEmit"], repo / "frontend", 600)
    if name == "repo_build_frontend":
        return run_cmd(["npx", "vite", "build"], repo / "frontend", 900)
    if name == "repo_read":
        p = (repo / str(args["path"])).resolve()
        if repo.resolve() not in p.parents and p != repo.resolve():
            raise RuntimeError("path escapes the repository")
        lines = p.read_text(encoding="utf-8", errors="replace").splitlines()
        a = max(1, int(args.get("from") or 1)); b = min(len(lines), int(args.get("to") or len(lines)))
        return "\n".join(f"{i}\t{lines[i - 1]}" for i in range(a, b + 1))[:60000]
    if name == "repo_search":
        pattern = str(args["pattern"]); glob = str(args.get("glob") or ""); mx = int(args.get("max") or 200)
        rg = ["rg", "-n", "--no-heading", "-m", "50"] + (["-g", glob] if glob else []) + [pattern, "."]
        out = run_cmd(rg, repo, 120)
        if out.startswith("exit 0") or out.startswith("exit 1"):
            return "\n".join(out.splitlines()[1:mx + 1])
        import re  # fallback without ripgrep
        rx = re.compile(pattern); hits = []
        for f in repo.rglob(glob or "*"):
            if f.is_file() and "node_modules" not in f.parts and ".git" not in f.parts and f.stat().st_size < 2_000_000:
                try:
                    for i, line in enumerate(f.read_text(encoding="utf-8", errors="replace").splitlines(), 1):
                        if rx.search(line):
                            hits.append(f"{f.relative_to(repo)}:{i}:{line.strip()[:200]}")
                            if len(hits) >= mx: return "\n".join(hits)
                except OSError:
                    continue
        return "\n".join(hits) or "no matches"
    raise RuntimeError(f"unknown developer tool {name}")


# EARSHOT [0.46.0]: an earshot_* call the app answered with a listen order ({"earshot": {...}}) is heard by
# strukture_earshot.py beside this script: the jobs are kept here, earshot runs in a worker process of its own that keeps
# the models warm for the whole MCP session (never in this one: see strukture_earshot.Worker)
LISTENER: Any = None
LISTENER_LOCK = threading.Lock()


def listen_order(name: str, res: Any) -> dict[str, Any] | None:
    """The listen order in the app's answer to an earshot_* call, or None (any other answer passes through as it is)."""
    if not name.startswith("earshot_") or not isinstance(res, dict) or res.get("isError"):
        return None
    content = res.get("content") or []
    if len(content) != 1 or not isinstance(content[0], dict) or content[0].get("type") != "text":
        return None
    try:
        body = json.loads(content[0].get("text") or "")
    except ValueError:
        return None
    order = body.get("earshot") if isinstance(body, dict) else None
    return order if isinstance(order, dict) else None


def listener(label: str) -> Any:
    global LISTENER
    with LISTENER_LOCK:
        if LISTENER is None:
            import strukture_earshot  # noqa: PLC0415 - imported on the first listen order only

            def logged(job: Any) -> None:
                # the listen's own LOG line (the call's line is the app's): what was heard, how long it took — quiet, so
                # a listen ending minutes later never raises the LOG on the show screen (FOLLOW THE MODEL)
                gateway.call("tools/call", {"name": "log", "arguments": {"message": strukture_earshot.log_line(job), "quiet": True}}, 30.0, label)

            LISTENER = strukture_earshot.Listener(on_done=logged)
        return LISTENER


def hear(order: dict[str, Any], label: str) -> types.CallToolResult:
    try:
        here = str(Path(__file__).resolve().parent)
        if here not in sys.path:
            sys.path.insert(0, here)
        import strukture_earshot  # noqa: PLC0415

        reply = listener(label).handle(order)
        return types.CallToolResult.model_validate({"content": strukture_earshot.mcp_content(reply), "isError": reply.is_error})
    except Exception as exc:  # noqa: BLE001
        return types.CallToolResult(content=[types.TextContent(type="text", text=f"earshot: {type(exc).__name__}: {exc}")], isError=True)


class ToolListWatch:
    """Tells the client when the tool list it was given no longer fits the app (notifications/tools/list_changed): one
    that connected while StruKture was closed got app_status alone, and asks again only when it is told to.

    It looks every few seconds, says so once and rests until the client has listed again. After app_status alone it asks
    the app for its tools (a page still loading does not answer yet); after the app's tools it only checks that the
    connection stands. A daemon thread of its own, not asyncio.to_thread: the server ends with its client even in the
    middle of a look at an app that does not answer. It starts no process (a child would inherit the MCP stdin) and
    never prints (stdout is the MCP stream)."""

    EVERY_S = 3.0
    # the discovery files' admin-share copies can take seconds to give up (discovery_candidates): only now and then
    SHARES_EVERY = 10

    def __init__(self) -> None:
        self._changed = threading.Condition()
        self._thread: threading.Thread | None = None
        self._list = 0           # counts the client's lists: a look that began before the last one is void
        self._watching = False
        self._from_app = False   # whether the last list was the app's own
        self._session: Any = None
        self._loop: asyncio.AbstractEventLoop | None = None
        self._label = ""

    def listed(self, session: Any, from_app: bool, label: str) -> None:
        """The client was just given a list (on the event loop)."""
        with self._changed:
            self._list += 1
            self._watching = True
            self._session, self._from_app, self._label = session, from_app, label
            self._loop = asyncio.get_running_loop()
            if self._thread is None:
                self._thread = threading.Thread(target=self._run, name="tool list watch", daemon=True)
                self._thread.start()
            self._changed.notify_all()

    async def app_answered(self) -> None:
        """app_status reached the app (on the event loop): a client that holds app_status alone is told now."""
        with self._changed:
            if not self._watching or self._from_app:
                return
            self._watching = False
            session = self._session
        await self._tell(session)

    async def _tell(self, session: Any) -> None:
        try:
            await session.send_tool_list_changed()
        except Exception:  # noqa: BLE001 - the client is leaving, or an mcp 1.x without the notification
            pass

    def _run(self) -> None:
        looks = 0
        while True:
            with self._changed:
                while not self._watching:
                    self._changed.wait()
                current, from_app, label = self._list, self._from_app, self._label
                if self._changed.wait(self.EVERY_S):
                    continue  # the client listed again: the wait starts over
            looks += 1
            if from_app:
                changed = not gateway.alive()
            else:
                try:
                    gateway.call("tools/list", None, CALL_S, label, shares=looks % self.SHARES_EVERY == 0)
                    changed = True
                except Exception:  # noqa: BLE001 - still closed
                    changed = False
            with self._changed:
                if not changed or not self._watching or current != self._list:
                    continue
                self._watching = False
                session, loop = self._session, self._loop
            told = self._tell(session)
            try:
                asyncio.run_coroutine_threadsafe(told, loop)
            except RuntimeError:  # the server has ended
                told.close()


tool_list_watch = ToolListWatch()


@server.list_tools()
async def list_tools() -> list[types.Tool]:
    tools: list[types.Tool] = []
    try:
        res = await asyncio.to_thread(gateway.call, "tools/list", None, CALL_S, client_label())
        for t in (res or {}).get("tools", []):
            tools.append(types.Tool(name=t["name"], description=t.get("description", ""), inputSchema=t.get("inputSchema") or {"type": "object", "properties": {}}))
    except Exception as exc:  # noqa: BLE001
        gateway.last_error = str(exc)
        tools.append(types.Tool(name="app_status", description=f"StruKture is not reachable ({exc}). Start the app and switch on Settings › MCP › MCP server, then call this to reconnect.", inputSchema={"type": "object", "properties": {}}))
    if DEV:
        tools.extend(DEV_TOOLS)
    return tools


_list_request = server.request_handlers[types.ListToolsRequest]


async def list_for_client(req: types.ListToolsRequest | None) -> types.ServerResult:
    """tools/list as the client asked for it. The SDK also runs the handler itself, without a request, to check a call's
    arguments against the tool's schema: the client never sees that list, so the watch does not count it."""
    result = await _list_request(req)
    if req is not None:
        from_app = all(t.name != "app_status" for t in result.root.tools)
        tool_list_watch.listed(server.request_context.session, from_app, client_label())
    return result


server.request_handlers[types.ListToolsRequest] = list_for_client


@server.call_tool()
async def call_tool(name: str, arguments: dict[str, Any] | None) -> types.CallToolResult:
    args = arguments or {}
    label = client_label()
    if name == "app_status":
        try:
            res = await asyncio.to_thread(gateway.call, "ping", None, CALL_S, label)
            await tool_list_watch.app_answered()
            return types.CallToolResult(content=[types.TextContent(type="text", text=json.dumps({"reachable": True, "ping": res, "hint": "re-list the tools to see the app's tools"}))])
        except Exception as exc:  # noqa: BLE001
            return types.CallToolResult(content=[types.TextContent(type="text", text=json.dumps({"reachable": False, "error": str(exc), "hint": "open Settings › MCP: the Status and Discovery file rows say whether the server runs and where its token was written; STRUKTURE_MCP_PORT / STRUKTURE_MCP_TOKEN (or --port / --token) bypass the file"}))])
    if DEV and any(t.name == name for t in DEV_TOOLS):
        try:
            return types.CallToolResult(content=[types.TextContent(type="text", text=await asyncio.to_thread(dev_call, name, args))])
        except Exception as exc:  # noqa: BLE001
            return types.CallToolResult(content=[types.TextContent(type="text", text=f"error: {exc}")], isError=True)
    try:
        res = await asyncio.to_thread(gateway.call, "tools/call", {"name": name, "arguments": args}, LONG_CALL_S if name in LONG_TOOLS else CALL_S, label)
        order = listen_order(name, res)
        if order is not None:
            return await asyncio.to_thread(hear, order, label)
        # A bare content list makes the SDK report success even when the app returned isError.
        return types.CallToolResult.model_validate(res)
    except Exception as exc:  # noqa: BLE001
        return types.CallToolResult(content=[types.TextContent(type="text", text=f"error: {exc}")], isError=True)


async def main_async() -> None:
    async with stdio_server() as (read, write):
        await server.run(read, write, server.create_initialization_options(NotificationOptions(tools_changed=True)))


def main(argv: list[str] | None = None) -> int:
    global DEV, REPO
    ap = argparse.ArgumentParser(description="StruKture MCP server (stdio)")
    ap.add_argument("--dev", action="store_true", help="add developer tools (repo tests/build/search, app dev_* tools)")
    ap.add_argument("--repo", type=Path, default=None, help="StruKture source tree for the repo_* tools")
    ap.add_argument("--check", action="store_true", help="print the gateway status and exit")
    ap.add_argument("--port", type=int, default=None, help="gateway port (else STRUKTURE_MCP_PORT, else the discovery file)")
    ap.add_argument("--token", default=None, help="gateway token (else STRUKTURE_MCP_TOKEN, else the discovery file)")
    a = ap.parse_args(argv)
    DEV = bool(a.dev)
    global EXPLICIT
    if a.port and a.token:
        EXPLICIT = (int(a.port), str(a.token))
    if a.repo:
        REPO = a.repo
    if a.check:
        try:
            print(json.dumps({"ok": True, "ping": gateway.call("ping"), "tools": [t["name"] for t in gateway.call("tools/list")["tools"]]}))
        except Exception as exc:  # noqa: BLE001
            print(json.dumps({"ok": False, "error": str(exc)}))
        return 0
    asyncio.run(main_async())
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
