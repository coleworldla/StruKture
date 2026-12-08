#!/usr/bin/env python3
"""
Patch 20C -- Audacity helper bridge for StruKture

What it does
- Exposes a tiny local HTTP API on http://localhost:9984
- Talks to Audacity's mod-script-pipe over local named pipes/FIFOs
- Runs Beat Finder / Label Sounds
- Returns labels in Audacity label-text format for the browser UI

Endpoints
- GET  /status
- GET  /labels/latest
- POST /run   {"action": "beat_finder" | "label_sounds" | "refresh_labels", "options": {...}}

Notes
- This is a practical skeleton, meant to be edited for your machine and Audacity setup.
- On Windows it defaults to common pipe names used by Audacity sample scripts.
- On macOS/Linux it defaults to /tmp/audacity_script_pipe.to/from.
- You must enable mod-script-pipe inside Audacity before this helper can connect.
"""
from __future__ import annotations

import ctypes
import ctypes.wintypes as wintypes
import json
import os
import platform
import queue
import re
import signal
import sys
import threading
import time
from dataclasses import dataclass, field
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any, Dict, List, Optional

IS_WINDOWS = platform.system().lower().startswith("win")

if IS_WINDOWS:
    INVALID_HANDLE_VALUE = wintypes.HANDLE(-1).value
    PIPE_NOWAIT = 0x00000001
    PIPE_READMODE_MESSAGE = 0x00000002


def env_str(name: str, default: str) -> str:
    v = os.getenv(name)
    return v if v else default


def env_int(name: str, default: int) -> int:
    v = os.getenv(name)
    try:
        return int(v) if v is not None else default
    except Exception:
        return default


def env_float(name: str, default: float) -> float:
    v = os.getenv(name)
    try:
        return float(v) if v is not None else default
    except Exception:
        return default


@dataclass
class HelperConfig:
    host: str = env_str("AUDACITY_HELPER_HOST", "127.0.0.1")
    port: int = env_int("AUDACITY_HELPER_PORT", 9984)
    request_timeout_sec: float = env_float("AUDACITY_HELPER_TIMEOUT", 4.0)
    labels_cache_path: str = env_str(
        "AUDACITY_HELPER_LABELS_CACHE",
        str(Path.cwd() / "audacity_labels_latest.txt"),
    )

    # These defaults are intentionally editable. If your Audacity setup uses different
    # paths, override them with environment variables before starting the helper.
    to_pipe: str = env_str(
        "AUDACITY_TO_PIPE",
        r"\\.\pipe\ToSrvPipe" if IS_WINDOWS else "/tmp/audacity_script_pipe.to",
    )
    from_pipe: str = env_str(
        "AUDACITY_FROM_PIPE",
        r"\\.\pipe\FromSrvPipe" if IS_WINDOWS else "/tmp/audacity_script_pipe.from",
    )

    # Analyzer defaults
    beatfinder_threshold: int = env_int("AUDACITY_BEATFINDER_THRESHOLD", 65)
    labelsounds_threshold: float = env_float("AUDACITY_LABELSOUNDS_THRESHOLD", 0.08)
    labelsounds_measurement: str = env_str("AUDACITY_LABELSOUNDS_MEASUREMENT", "rms")
    labelsounds_sil_dur: float = env_float("AUDACITY_LABELSOUNDS_SIL_DUR", 0.12)
    labelsounds_snd_dur: float = env_float("AUDACITY_LABELSOUNDS_SND_DUR", 0.06)
    labelsounds_type: str = env_str("AUDACITY_LABELSOUNDS_TYPE", "between")
    labelsounds_pre_offset: float = env_float("AUDACITY_LABELSOUNDS_PRE_OFFSET", 0.0)
    labelsounds_post_offset: float = env_float("AUDACITY_LABELSOUNDS_POST_OFFSET", 0.0)
    labelsounds_text: str = env_str("AUDACITY_LABELSOUNDS_TEXT", "sound")


@dataclass
class HelperState:
    last_action: str = ""
    last_error: str = ""
    latest_labels_text: str = ""
    latest_labels_filename: str = "audacity_labels.txt"
    latest_labels_json: Any = None
    last_status_check_ts: float = 0.0
    pipe_enabled: bool = False
    audacity_running: bool = False
    busy: bool = False
    command_log: List[str] = field(default_factory=list)

    def log(self, msg: str) -> None:
        stamp = time.strftime("%H:%M:%S")
        self.command_log.insert(0, f"[{stamp}] {msg}")
        del self.command_log[12:]


class AudacityPipeClient:
    def __init__(self, config: HelperConfig, state: HelperState):
        self.config = config
        self.state = state
        self._lock = threading.Lock()
        self._to_fp = None
        self._from_fp = None

    # ---------- platform-specific availability checks ----------
    def _windows_wait_named_pipe(self, pipe_name: str, timeout_ms: int = 50) -> bool:
        kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
        WaitNamedPipeW = kernel32.WaitNamedPipeW
        WaitNamedPipeW.argtypes = [wintypes.LPCWSTR, wintypes.DWORD]
        WaitNamedPipeW.restype = wintypes.BOOL
        return bool(WaitNamedPipeW(pipe_name, timeout_ms))

    def _pipe_paths_available(self) -> bool:
        if IS_WINDOWS:
            try:
                return self._windows_wait_named_pipe(self.config.to_pipe, 50) and self._windows_wait_named_pipe(self.config.from_pipe, 50)
            except Exception:
                return False
        return os.path.exists(self.config.to_pipe) and os.path.exists(self.config.from_pipe)

    # ---------- connection ----------
    def connect(self) -> bool:
        with self._lock:
            if self._to_fp and self._from_fp:
                return True

            if not self._pipe_paths_available():
                self.state.pipe_enabled = False
                self.state.audacity_running = False
                return False

            try:
                self._to_fp = open(self.config.to_pipe, "w", encoding="utf-8", buffering=1, newline="\n")
                self._from_fp = open(self.config.from_pipe, "r", encoding="utf-8", buffering=1, newline="\n")
                self.state.pipe_enabled = True
                self.state.audacity_running = True
                return True
            except Exception as exc:
                self._to_fp = None
                self._from_fp = None
                self.state.pipe_enabled = False
                self.state.audacity_running = False
                self.state.last_error = f"connect failed: {exc}"
                self.state.log(self.state.last_error)
                return False

    def close(self) -> None:
        with self._lock:
            try:
                if self._to_fp:
                    self._to_fp.close()
            except Exception:
                pass
            try:
                if self._from_fp:
                    self._from_fp.close()
            except Exception:
                pass
            self._to_fp = None
            self._from_fp = None

    # ---------- IO ----------
    def _read_until_quiet(self, timeout_sec: float) -> str:
        assert self._from_fp is not None
        chunks: List[str] = []
        deadline = time.time() + timeout_sec
        idle_grace = 0.12
        last_byte_ts = time.time()

        while time.time() < deadline:
            try:
                line = self._from_fp.readline()
            except Exception:
                break

            if line:
                chunks.append(line)
                last_byte_ts = time.time()
                # Common script-pipe output often ends with a blank line.
                if line.strip() == "":
                    break
                continue

            if time.time() - last_byte_ts >= idle_grace:
                break
            time.sleep(0.01)

        return "".join(chunks).strip()

    def send_command(self, command: str, timeout_sec: Optional[float] = None) -> str:
        timeout_sec = timeout_sec or self.config.request_timeout_sec
        with self._lock:
            if not self.connect():
                raise RuntimeError("Audacity pipe is not available")
            assert self._to_fp is not None
            self.state.log(f"> {command}")
            try:
                self._to_fp.write(command.rstrip() + "\n")
                self._to_fp.flush()
            except Exception as exc:
                self.close()
                raise RuntimeError(f"failed writing command: {exc}") from exc

            try:
                response = self._read_until_quiet(timeout_sec)
            except Exception as exc:
                self.close()
                raise RuntimeError(f"failed reading response: {exc}") from exc

            self.state.log(f"< {response[:200] if response else '(no response)'}")
            return response

    def ping(self) -> bool:
        if not self.connect():
            return False
        try:
            response = self.send_command('Message: Text="ping"')
            self.state.audacity_running = True
            self.state.pipe_enabled = True
            return "ping" in response.lower() or response != ""
        except Exception as exc:
            self.state.last_error = str(exc)
            self.state.audacity_running = False
            self.state.pipe_enabled = False
            self.close()
            return False


LAST_RESULT: Dict[str, Any] = {
    "success": False,
    "last_action": "",
    "result_text": "",
    "run_ms": 0,
    "imported_count": 0,
    "detected_count": 0,
}


def set_last_result(**kwargs: Any) -> None:
    LAST_RESULT.update(kwargs)


class AudacityHelper:
    def __init__(self, config: HelperConfig):
        self.config = config
        self.state = HelperState()
        self.client = AudacityPipeClient(config, self.state)
        self._state_lock = threading.Lock()

    # ---------- utility ----------
    def _update_status(self) -> None:
        self.state.last_status_check_ts = time.time()
        ok = self.client.ping()
        self.state.audacity_running = ok
        self.state.pipe_enabled = ok

    @staticmethod
    def _json_response(handler: BaseHTTPRequestHandler, status: int, payload: Dict[str, Any]) -> None:
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        handler.send_response(status)
        handler.send_header("Content-Type", "application/json; charset=utf-8")
        handler.send_header("Cache-Control", "no-store")
        handler.send_header("Content-Length", str(len(body)))
        handler.send_header("Access-Control-Allow-Origin", "*")
        handler.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        handler.send_header("Access-Control-Allow-Headers", "Content-Type")
        handler.end_headers()
        handler.wfile.write(body)

    @staticmethod
    def _read_json(handler: BaseHTTPRequestHandler) -> Dict[str, Any]:
        try:
            length = int(handler.headers.get("Content-Length", "0"))
        except ValueError:
            length = 0
        raw = handler.rfile.read(length) if length > 0 else b"{}"
        if not raw:
            return {}
        return json.loads(raw.decode("utf-8"))

    # ---------- Audacity commands ----------
    def _cmd_get_labels(self) -> Any:
        response = self.client.send_command('GetInfo: Type=Labels Format=JSON')
        if not response:
            return []
        try:
            return json.loads(response)
        except json.JSONDecodeError:
            # Audacity may return extra text around JSON in some configurations.
            match = re.search(r'(\[.*\]|\{.*\})', response, re.S)
            if match:
                return json.loads(match.group(1))
            raise

    def _label_items_from_json(self, data: Any) -> List[Dict[str, Any]]:
        items: List[Dict[str, Any]] = []
        if isinstance(data, dict):
            # Some formats may wrap labels in an object.
            for key in ("labels", "Labels", "value", "items"):
                if isinstance(data.get(key), list):
                    data = data[key]
                    break

        if not isinstance(data, list):
            return items

        for obj in data:
            if not isinstance(obj, dict):
                continue
            start = obj.get("start", obj.get("Start", obj.get("t", 0)))
            end = obj.get("end", obj.get("End", start))
            text = obj.get("text", obj.get("Text", obj.get("label", obj.get("Label", ""))))
            try:
                start_f = float(start)
            except Exception:
                start_f = 0.0
            try:
                end_f = float(end)
            except Exception:
                end_f = start_f
            items.append({"start": start_f, "end": end_f, "text": str(text)})
        return items

    def _labels_text_from_json(self, data: Any) -> str:
        lines: List[str] = []
        for item in self._label_items_from_json(data):
            lines.append(f"{item['start']:.6f}\t{item['end']:.6f}\t{item['text']}")
        return "\n".join(lines)

    def _cache_labels(self, labels_json: Any, filename: str = "audacity_labels.txt") -> None:
        text = self._labels_text_from_json(labels_json)
        self.state.latest_labels_json = labels_json
        self.state.latest_labels_text = text
        self.state.latest_labels_filename = filename
        try:
            Path(self.config.labels_cache_path).write_text(text, encoding="utf-8")
        except Exception as exc:
            self.state.log(f"cache write failed: {exc}")

    def refresh_labels(self) -> Dict[str, Any]:
        labels_json = self._cmd_get_labels()
        self._cache_labels(labels_json)
        return {
            "ok": True,
            "filename": self.state.latest_labels_filename,
            "text": self.state.latest_labels_text,
            "labels_json": labels_json,
        }

    def run_beat_finder(self, options: Dict[str, Any]) -> Dict[str, Any]:
        thresval = int(options.get("threshold", options.get("thresval", self.config.beatfinder_threshold)))
        min_interval_ms = int(options.get("min_interval_ms", 180))
        t0 = time.perf_counter()
        self.client.send_command(f"BeatFinder: thresval={thresval}")
        self.state.last_action = "beat_finder"
        labels_result = self.refresh_labels()
        run_ms = int((time.perf_counter() - t0) * 1000)
        detected_count = len(self._label_items_from_json(self.state.latest_labels_json or []))
        set_last_result(
            success=True,
            last_action="beat_finder",
            result_text=f"Beat Finder complete -- {detected_count} beats detected",
            run_ms=run_ms,
            imported_count=0,
            detected_count=detected_count,
        )
        return {
            **labels_result,
            "last_action": self.state.last_action,
            "success": True,
            "result_text": LAST_RESULT["result_text"],
            "run_ms": run_ms,
            "detected_count": detected_count,
            "imported_count": 0,
        }

    def run_label_sounds(self, options: Dict[str, Any]) -> Dict[str, Any]:
        threshold = float(options.get("threshold_db", options.get("threshold", self.config.labelsounds_threshold)))
        measurement = str(options.get("measurement", self.config.labelsounds_measurement))
        sil_dur_ms = int(options.get("min_silence_ms", int(self.config.labelsounds_sil_dur * 1000)))
        snd_dur_ms = int(options.get("min_sound_ms", int(self.config.labelsounds_snd_dur * 1000)))
        sil_dur = sil_dur_ms / 1000.0
        snd_dur = snd_dur_ms / 1000.0
        typ = str(options.get("type", self.config.labelsounds_type))
        pre_offset = float(options.get("pre-offset", self.config.labelsounds_pre_offset))
        post_offset = float(options.get("post-offset", self.config.labelsounds_post_offset))
        text = str(options.get("text", self.config.labelsounds_text)).replace('"', "'")
        cmd = (
            f'LabelSounds: threshold={threshold} measurement="{measurement}" '
            f'sil-dur={sil_dur} snd-dur={snd_dur} type="{typ}" '
            f'pre-offset={pre_offset} post-offset={post_offset} text="{text}"'
        )
        t0 = time.perf_counter()
        self.client.send_command(cmd)
        self.state.last_action = "label_sounds"
        labels_result = self.refresh_labels()
        run_ms = int((time.perf_counter() - t0) * 1000)
        detected_count = len(self._label_items_from_json(self.state.latest_labels_json or []))
        set_last_result(
            success=True,
            last_action="label_sounds",
            result_text=f"Label Sounds complete -- {detected_count} regions detected",
            run_ms=run_ms,
            imported_count=0,
            detected_count=detected_count,
        )
        return {
            **labels_result,
            "last_action": self.state.last_action,
            "success": True,
            "result_text": LAST_RESULT["result_text"],
            "run_ms": run_ms,
            "detected_count": detected_count,
            "imported_count": 0,
        }

    # ---------- HTTP ----------
    def build_handler(self):
        helper = self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, format: str, *args) -> None:
                # Quieter console.
                sys.stdout.write("[http] " + (format % args) + "\n")

            def do_OPTIONS(self):
                helper._json_response(self, HTTPStatus.NO_CONTENT, {})

            def do_GET(self):
                if self.path == "/status":
                    helper._update_status()
                    helper._json_response(self, HTTPStatus.OK, {
                        "ok": True,
                        "audacity_running": helper.state.audacity_running,
                        "pipe_enabled": helper.state.pipe_enabled,
                        "last_action": helper.state.last_action,
                        "last_error": helper.state.last_error,
                        "labels_cache_path": helper.config.labels_cache_path,
                    })
                    return

                if self.path == "/labels/latest":
                    try:
                        if not helper.state.latest_labels_text and Path(helper.config.labels_cache_path).exists():
                            helper.state.latest_labels_text = Path(helper.config.labels_cache_path).read_text(encoding="utf-8")
                        label_text = helper.state.latest_labels_text
                        label_count = sum(1 for line in label_text.splitlines() if line.strip()) if label_text.strip() else 0
                        helper._json_response(self, HTTPStatus.OK, {
                            "ok": True,
                            "filename": helper.state.latest_labels_filename,
                            "text": label_text,
                            "labels_json": helper.state.latest_labels_json,
                            "imported_count": label_count,
                        })
                    except Exception as exc:
                        helper._json_response(self, HTTPStatus.INTERNAL_SERVER_ERROR, {
                            "ok": False,
                            "error": str(exc),
                        })
                    return

                helper._json_response(self, HTTPStatus.NOT_FOUND, {"ok": False, "error": "not found"})

            def do_POST(self):
                if self.path != "/run":
                    helper._json_response(self, HTTPStatus.NOT_FOUND, {"ok": False, "error": "not found"})
                    return

                try:
                    payload = helper._read_json(self)
                    action = str(payload.get("action", "")).strip().lower()
                    options = payload.get("options", {}) or {}

                    helper.state.busy = True
                    helper._update_status()
                    if not helper.state.pipe_enabled:
                        raise RuntimeError("Audacity pipe is offline. Enable mod-script-pipe in Audacity first.")

                    if action == "beat_finder":
                        result = helper.run_beat_finder(options)
                    elif action == "label_sounds":
                        result = helper.run_label_sounds(options)
                    elif action == "refresh_labels":
                        helper.state.last_action = "refresh_labels"
                        t0 = time.perf_counter()
                        labels_result = helper.refresh_labels()
                        run_ms = int((time.perf_counter() - t0) * 1000)
                        label_count = len(helper._label_items_from_json(helper.state.latest_labels_json or []))
                        set_last_result(
                            success=True,
                            last_action="refresh_labels",
                            result_text=f"Refreshed -- {label_count} labels",
                            run_ms=run_ms,
                            imported_count=label_count,
                            detected_count=0,
                        )
                        result = {
                            **labels_result,
                            "last_action": "refresh_labels",
                            "success": True,
                            "result_text": LAST_RESULT["result_text"],
                            "run_ms": run_ms,
                            "imported_count": label_count,
                            "detected_count": 0,
                        }
                    else:
                        raise ValueError(f"Unsupported action: {action}")

                    helper._json_response(self, HTTPStatus.OK, {"ok": True, **result})
                except Exception as exc:
                    helper.state.last_error = str(exc)
                    helper.state.log(f"error: {exc}")
                    set_last_result(
                        success=False,
                        last_action=helper.state.last_action,
                        result_text=str(exc),
                        run_ms=0,
                        imported_count=0,
                        detected_count=0,
                    )
                    helper._json_response(self, HTTPStatus.INTERNAL_SERVER_ERROR, {
                        "ok": False,
                        "error": str(exc),
                        "success": False,
                        "last_action": helper.state.last_action,
                        "result_text": str(exc),
                        "run_ms": 0,
                        "imported_count": 0,
                        "detected_count": 0,
                    })
                finally:
                    helper.state.busy = False

        return Handler

    def serve_forever(self) -> None:
        server = ThreadingHTTPServer((self.config.host, self.config.port), self.build_handler())
        server.daemon_threads = True
        print(f"Audacity helper listening on http://{self.config.host}:{self.config.port}")
        print(f"To pipe:   {self.config.to_pipe}")
        print(f"From pipe: {self.config.from_pipe}")
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            print("\nShutting down...")
        finally:
            server.server_close()
            self.client.close()


def main() -> int:
    cfg = HelperConfig()
    helper = AudacityHelper(cfg)

    def _handle_sig(_signum, _frame):
        raise KeyboardInterrupt

    signal.signal(signal.SIGINT, _handle_sig)
    if hasattr(signal, "SIGTERM"):
        signal.signal(signal.SIGTERM, _handle_sig)

    helper.serve_forever()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
