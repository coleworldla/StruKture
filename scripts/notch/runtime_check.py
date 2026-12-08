#!/usr/bin/env python3
"""NOTCH BRIDGE headless check, inside Notch itself (a repository tool: not shipped, not run by the tests).

Bakes lanes with the helper's own BAKE (notch_bridge.bake, the lanes bound BY NAME as the panel binds them) onto
camera properties of a donor project's Root node, swaps the donor's one embedded Javascript for a probe that logs
those properties' values every frame (GetFloat returns the keyframed value at the frame - measured), renders with
NotchRenderNodeCLI through the helper's render (stk_media.render, its progress callback included) and compares
every logged frame with StruKture's value at that time (stk_eval, the evaluator the unit tests hold to the app's).

  python runtime_check.py --donor <small .dfx with one composition and one embedded .js> --out <scratch folder>
                          [--lanes-json lanes.json] [--fps 30] [--to SECONDS]

Without --lanes-json the lanes are a fixed set over a song with a tempo change: smooth, linear, ease-in / -out,
bends both ways, eases, steps and a cut, on ranges that run both ways. The donor is only read.
"""
from __future__ import annotations

import argparse
import json
import re
import sys
import zipfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))

import notch_bridge  # noqa: E402
import stk_media  # noqa: E402
from notch_dfx import Dfx  # noqa: E402
from stk_eval import Timing, sample_keys  # noqa: E402

PROPS = ["Perspective Camera Position X", "Perspective Camera Position Y", "Perspective Camera Position Z",
         "Perspective Camera Rotation X", "Perspective Camera Rotation Y", "Perspective Camera Zoom",
         "Orbit Camera Distance", "Orbit Camera Rotation Y"]
GROUP = "Perspective Camera"
START_FRAMES = 3   # measured in the kit: a render's first 3 frames read the first key's value

SONG = {"id": "check", "name": "Notch runtime check", "durationSec": 12.0, "beatDur": 0.5,
        "tempoMap": [{"start": 0.0, "bpm": 120.0}, {"start": 6.0, "bpm": 90.0}]}       # 21 beats in all
SHAPES = [
    ("[-5..5]", [[0, 0, "smooth"], [4, 1, "smooth"], [8, 0.2, "smooth"], [12, 0.8, "smooth"], [20, 0.1, "smooth"]]),
    ("[2..-2]", [[0, 0, "linear"], [21, 1, "linear"]]),
    ("[-20..-5]", [[0, 0.1, "easein"], [5, 0.9, "easeout"], [10, 0.2, "bend:0.600"], [15, 0.7, "bend:-0.400"], [20, 0.3, "linear"]]),
    ("[-1..1]", [[0, 0.5, "ease:0.3,2.5"], [7, 0.0, "ease:2,0.5"], [14, 1, "smooth"], [21, 0.4, "linear"]]),
    ("[0..1.5]", [[0, 0.2, "stepped"], [3, 0.8, "stepped"], [6.5, 0.4, "linear"], [9, 0.9, "linear"], [9, 0.1, "linear"], [16, 0.6, "linear"]]),
    ("[0.5..6]", [[0, 0.3, "smooth"], [6, 0.3, "ease:0,3"], [12, 1, "bend:1.000"], [18, 0, "smooth"]]),
    ("[30..5]", [[0, 1, "linear"], [10.5, 0, "smooth"], [21, 1, "linear"]]),
    ("[0..6.283]", [[0, 0, "stepped"], [2, 0.25, "stepped"], [4, 0.5, "stepped"], [6, 0.75, "stepped"], [8, 1, "linear"]]),
]


def probe_js(node: str, props: list[str]) -> str:
    return ("var P = " + json.dumps([GROUP + "." + p for p in props]) + ";\nvar NODE = " + json.dumps(node) + ";\n"
            "function Init() {}\n"
            "function Update() {\n"
            "  var n = UpdateContext.Layer.FindNode(NODE);\n"
            "  if (!n) { Log('PROBE nonode'); return; }\n"
            "  var v = [];\n"
            "  for (var i = 0; i < P.length; i++) { v.push(String(n.GetFloat(P[i]))); }\n"
            "  Log('PROBE ' + String(UpdateContext.LocalTime) + ' ' + v.join(','));\n"
            "}\n")


def analyse(log: Path, lanes: list[dict], bindings: list[dict], timing: Timing) -> tuple[int, list[dict]]:
    rows = []
    for line in log.read_text(encoding="utf-8", errors="replace").splitlines():
        m = re.search(r"PROBE (\S+) (.*)$", line)
        if m and m.group(1) != "nonode":
            rows.append((float(m.group(1)), [float(x) for x in m.group(2).split(",")]))
    by_id = {l["id"]: l for l in lanes}
    res = []
    for j, b in enumerate(bindings):
        lane = by_id[b["lane_id"]]
        lo, hi = b["lo"], b["hi"]
        scale = abs(hi - lo) or 1.0

        def want(t: float) -> float:
            return lo + sample_keys(lane["keys"], timing.beat(t), lane.get("smooth", True)) * (hi - lo)

        worst, at, ties = 0.0, None, 0
        for k, (t, vals) in enumerate(rows):
            if k < START_FRAMES:
                continue
            err = abs(vals[j] - want(t)) / scale
            if err > 1e-3 and min(abs(vals[j] - want(t - 1e-9)), abs(vals[j] - want(t + 1e-9))) / scale <= 1e-3:
                ties += 1
                continue
            if err > worst:
                worst, at = err, t
        res.append({"lane": lane["name"], "laneKeys": len(lane["keys"]), "maxErrorInNotch": worst, "at": at, "ties": ties})
    return len(rows), res


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--donor", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--lanes-json", help='{"song": {...}, "lanes": [{id, name, keys}]} (names as the panel makes them)')
    ap.add_argument("--fps", type=float, default=30.0)
    ap.add_argument("--to", type=float, help="seconds to render (default the whole song)")
    a = ap.parse_args()
    out = Path(a.out)
    out.mkdir(parents=True, exist_ok=True)
    d = Dfx(a.donor)
    if len(d.layers) != 1:
        raise SystemExit("the donor must have one composition")
    layer = d.layers[0]
    root = layer.root()
    if a.lanes_json:
        data = json.loads(Path(a.lanes_json).read_text(encoding="utf-8"))
        song, lanes = data["song"], data["lanes"]
    else:
        song = SONG
        lanes = [{"id": f"k{i}", "name": f"{root.label} › {prop} {rng}", "smooth": True, "keys": keys}
                 for i, (prop, (rng, keys)) in enumerate(zip(PROPS, SHAPES))]
    timing = Timing.from_song(song)

    # BAKE as the panel runs it: lanes bound by their names, nothing explicit
    baked = out / "check_BAKED.dfx"
    rep = notch_bridge.bake(a.donor, layer.name, song, lanes, fps=a.fps, out_path=str(baked), replace=True)
    bindings = [b for b in rep["bindings"] if "notchKeys" in b]
    if rep["unmatchedLanes"] or rep["problems"] or not bindings:
        raise SystemExit(f"the lanes did not bind: {rep['unmatchedLanes']} {rep['problems']}")

    probe = out / "check_probe.dfx"
    with zipfile.ZipFile(baked) as zi, zipfile.ZipFile(probe, "w") as zo:
        js = [i for i in zi.infolist() if i.filename.lower().endswith(".js")]
        if len(js) != 1:
            raise SystemExit(f"the donor has {len(js)} embedded scripts; it needs exactly one")
        for info in zi.infolist():
            data = zi.read(info.filename)
            if info.filename == js[0].filename:
                data = probe_js(root.label, [b["prop"] for b in bindings]).encode("utf-8")
            zo.writestr(info, data, compress_type=info.compress_type)

    cli = stk_media.find_cli()
    if not cli:
        raise SystemExit("NotchRenderNodeCLI not found")
    end_s = a.to or float(song["durationSec"])
    seen: list[tuple[int, int]] = []
    r = stk_media.render(cli, probe, layer.name, out / "frames" / "f.png", a.fps, 0, int(end_s * a.fps) - 1, 64, 36,
                         codec="png", timeout=3600, on_progress=lambda done, total: seen.append((done, total)))
    n, res = analyse(Path(r["log"]), lanes, bindings, timing)
    summary = {"donor": a.donor, "cli": cli, "fps": a.fps, "renderExit": r["exit"], "renderSeconds": r.get("seconds"),
               "framesRendered": len(r.get("images", [])), "framesLogged": n, "startFramesExcluded": START_FRAMES,
               "progressCallbacks": len(seen), "progressFirstLast": [seen[0], seen[-1]] if seen else None,
               "bakeVerified": rep["verified"], "bakeSelfCheckWorst": rep["worstSelfCheck"], "lanes": res,
               "worstInNotch": max((x["maxErrorInNotch"] for x in res), default=None),
               "tiesTotal": sum(x["ties"] for x in res)}
    (out / "runtime_check.json").write_text(json.dumps(summary, indent=1, ensure_ascii=False), encoding="utf-8")
    sys.stdout.reconfigure(encoding="utf-8")
    print(json.dumps(summary, indent=1, ensure_ascii=False))
    return 0 if r["exit"] == 0 and summary["worstInNotch"] is not None and summary["worstInNotch"] < 1e-3 else 1


if __name__ == "__main__":
    raise SystemExit(main())
