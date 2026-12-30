#!/usr/bin/env python3
# SPDX-License-Identifier: MIT
"""The Blender plugin's own connection against a StruKture, with no Blender: pair, follow, take the lanes, ask, answer a
RE-READ, fetch the audio, and print one JSON line of what worked. test_unreal_bridge runs it against the real server."""
import argparse
import json
import sys
import tempfile
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "strukture_link"))
import link as link_module                                                        # noqa: E402


def wait(pred, seconds: float) -> bool:
    end = time.perf_counter() + seconds
    while time.perf_counter() < end:
        if pred():
            return True
        time.sleep(0.01)
    return bool(pred())


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--host", default="127.0.0.1")
    ap.add_argument("--port", type=int, default=link_module.DEFAULT_PORT)
    ap.add_argument("--token", required=True)
    ap.add_argument("--audio-song", default="")
    o = ap.parse_args()
    out = {"state": "", "lanes": None, "followed": False, "answer": None, "inspected": False, "audio": not o.audio_song}
    with tempfile.TemporaryDirectory() as folder:
        k = link_module.Link({"engine": "5.2.1", "project": "probe", "level": "Scene"}, files=[])
        k.configure(True, o.token, o.host, o.port)
        k.start()
        wait(lambda: k.connected and k.lanes_version is not None and len(k.samples) >= 8, 5)
        out.update(state=k.state, text=k.text, lanes=k.lanes_version)
        a = k.position()
        time.sleep(0.4)
        b = k.position()
        out["followed"] = a is not None and b is not None and abs((b - a) - 0.4) < 0.15
        rid = k.ask("live", on=True)
        got = {}

        def drain():
            while not k.inbox.empty():
                kind, m = k.inbox.get_nowait()
                if kind == "answer" and m.get("id") == rid:
                    got["answer"] = m.get("echo")
                elif kind == "inspectRequest":
                    k.send({"v": 1, "type": "inspect", "id": m["id"], "ok": True, "project": "probe", "level": "Scene", "actors": []})
                    got["inspected"] = True
            return "answer" in got and "inspected" in got
        wait(drain, 6)
        out.update(answer=got.get("answer"), inspected=bool(got.get("inspected")))
        if o.audio_song:
            time.sleep(1.5)                  # StruKture sends no audio while the song plays
            for _ in range(20):
                f = k.fetch_audio(o.audio_song, Path(folder))
                wait(lambda: f.state in ("done", "failed"), 5)
                if f.state == "done":
                    break
                time.sleep(0.25)
            out["audio"], out["audioError"] = f.state == "done" and f.path.stat().st_size == f.size, f.error
        k.stop()
    print(json.dumps(out))
    return 0 if out["state"] == "connected" and out["followed"] and out["audio"] and out["answer"] and out["inspected"] else 1


if __name__ == "__main__":
    sys.exit(main())
