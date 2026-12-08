#!/usr/bin/env python3
"""NOTCH BRIDGE helper: StruKture's lanes into a user's Notch project, run by the app with the stem-engine Python.

The app (NotchBridgeService) starts one job at a time:

    python notch_bridge.py <command> <job folder>

with <job folder>/job.json describing the work. Progress goes to stdout as one JSON object a line
({"progress": 0..1, "stage": "..."}), the outcome to <job folder>/result.json. Commands:

  inspect   the project's compositions; for one composition its nodes and numeric properties (exposed ranges,
            keys, whole numbers, what drives them), the Root's opacity, the Notch build that saved it
  prepare   <project>_WORK.dfx: as long as the song, opaque, no keys on the linked properties (Notch plays keys
            over the live values), the StruKture Link node's embedded script refreshed to the current loader
  bake      <project>_BAKED.dfx: every bound lane as native Notch keyframes (exact: each StruKture segment is one
            Bezier key pair), the composition as long as the song, opaque, the StruKture Link node bypassed,
            modifiers on baked properties reported (or unlinked); read back and checked at every frame
  render    NotchRenderNodeCLI on the baked copy: opacity probe, the video, the song's audio from the range's start,
            stills checked for black / static frames

The song (timing, lanes and their keys) comes from the app in job.json, never from the MCP gateway. The source
project is never written; every output is a new file next to it, with a JSON report.
"""
from __future__ import annotations

import json
import math
import re
import shutil
import sys
import time
import traceback
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))

from notch_dfx import TICKS, Dfx, DfxError, norm  # noqa: E402
from stk_bake import (STEEP_TOL, as_dict, block_for, default_range, lane_to_notch, lane_to_notch_steps,  # noqa: E402
                      resolve, self_check)
from stk_eval import Timing  # noqa: E402
import stk_media  # noqa: E402

HELPER_VERSION = "strukture-notch-bridge 1"
LINK_PREFIX = "strukture link"
LOADER_NAME = "StruKture Link.js"


def shipped_loader() -> str | None:
    """The StruKture Link node's loader as this build ships it: beside the helper in an install (Helpers/notch), in the
    repository's notch/ folder when run from a checkout."""
    for folder in (HERE, HERE.parents[1] / "notch"):
        f = folder / LOADER_NAME
        if f.is_file():
            return f.read_text(encoding="utf-8")
    return None


class JobError(RuntimeError):
    """A refusal the panel shows as it is (no traceback)."""


def progress(p: float, stage: str, **extra) -> None:
    print(json.dumps({"progress": round(max(0.0, min(1.0, p)), 4), "stage": stage, **extra}, ensure_ascii=False), flush=True)


def _open(project: str) -> Dfx:
    try:
        return Dfx(project)
    except DfxError as exc:
        raise JobError(str(exc)) from exc


def _layer(d: Dfx, name: str | None):
    try:
        return d.layer(name)
    except DfxError as exc:
        raise JobError(str(exc)) from exc


def _length_ticks(d: Dfx, layer) -> int:
    seg = d.xml[layer.seg_start:layer.seg_end]
    m = re.search(r'\bend="(\d+)"', seg)
    return int(m.group(1)) if m else 0


def _root_state(layer) -> dict | None:
    root = layer.root()
    if root is None:
        return None
    bg, ca = root.prop("Background Colour"), root.prop("Composition Alpha")
    return {"node": root.label, "backgroundColour": bg.value if bg else None, "compositionAlpha": ca.value if ca else None,
            "opaque": bool(bg and bg.floats()[-1:] == [1.0] and (ca is None or ca.floats() == [1.0]))}


# ------------------------------------------------------------------------------------------------ inspect
def inspect(project: str, layer_name: str | None = None) -> dict:
    """Compositions; with one named (or the only one), every node and its one-channel numeric properties."""
    d = _open(project)
    out = {"helper": HELPER_VERSION, "project": str(d.path), "build": d.root_attrs.get("build"), "compositions": []}
    chosen = None
    if layer_name or len(d.layers) == 1:
        chosen = _layer(d, layer_name)
    for l in d.layers:
        c = {"name": l.name, "lengthSeconds": _length_ticks(d, l) / TICKS, "nodes": len(l.effects), "root": _root_state(l),
             "linkNodes": [e.label for e in l.effects if e.label.lower().startswith(LINK_PREFIX)]}
        if chosen is not None and l is chosen:
            nodes = []
            for e in l.effects:
                driven = {}
                for g, input_name in e.inputs:
                    src = d.effect_by_guid(g)
                    driven.setdefault(norm(input_name), []).append(src.label if src else g)
                props = []
                names = [p.name for p in e.props]
                for p in e.props:
                    if not p.numeric:
                        continue
                    ex = p.exposed or {}
                    lo, hi, why = default_range(p)
                    props.append({"group": p.group, "name": p.name, "channels": p.channels, "value": p.value,
                                  "keys": p.keyed, "wholeNumber": p.looks_int, "ambiguous": names.count(p.name) > 1,
                                  "exposed": ({"label": ex.get("name"), "min": ex.get("minVal"), "max": ex.get("maxVal")}
                                              if p.exposed else None),
                                  "range": [lo, hi], "rangeFrom": why, "drivenBy": driven.get(norm(p.name), [])})
                nodes.append({"node": e.label, "name": e.name, "guid": e.guid, "visible": e.visible != "0", "properties": props})
            c["nodeList"] = nodes
        out["compositions"].append(c)
    out["composition"] = chosen.name if chosen is not None else None
    return out


# ------------------------------------------------------------------------------------------------ prepare
def link_resources(d: Dfx) -> list[tuple[str, str]]:
    """(Filename, zip member) of every embedded StruKture Link script in the project: the member is the Filename path
    without the drive, lower case, with forward slashes."""
    out = []
    for m in re.finditer(r'<PRP name="Filename" propertyType="0"[^>]*value="([^"]*)"', d.xml):
        path = m.group(1)
        name = path.replace("\\", "/").rsplit("/", 1)[-1].lower()
        if name in ("strukture link.js", "strukturelink.js"):
            member = re.sub(r"^[A-Za-z]:[\\/]", "", path).replace("\\", "/").lower()
            if member in d.blobs:
                out.append((path, member))
    return out


def _out_path(project: str, suffix: str, explicit: str | None) -> Path:
    src = Path(project)
    return Path(explicit) if explicit else src.with_name(src.stem + suffix + src.suffix)


def _check_out(src: Path, dst: Path, replace: bool) -> None:
    if dst.resolve() == src.resolve():
        raise JobError("the output would overwrite the source project")
    if dst.exists() and not replace:
        raise JobError(f"{dst.name} exists — confirm replacing it")


def _opaque(d: Dfx, lname: str, bound_alpha: bool = False) -> dict:
    root = d.layer(lname).root()
    if root is None:
        return {"error": "no Root node (Background Colour + Composition Alpha) in the composition"}
    o = {"node": root.label}
    bg = root.prop("Background Colour")
    if bg is not None:
        ch = bg.floats()
        if len(ch) == 4 and ch[3] != 1.0:
            o["backgroundColour"] = {"was": bg.value, "now": ",".join("%.6f" % v for v in ch[:3] + [1.0])}
            d.set_value(lname, root.guid, bg.group, bg.name, o["backgroundColour"]["now"])
        if bg.keyed:
            o["backgroundKeys"] = d.clear_keyframes(lname, root.guid, bg.group, bg.name)
    ca = d.layer(lname).root().prop("Composition Alpha")
    if ca is not None and not bound_alpha:
        if ca.floats() != [1.0]:
            o["compositionAlpha"] = {"was": ca.value, "now": "1.000000"}
            d.set_value(lname, root.guid, ca.group, ca.name, "1.000000")
        if ca.keyed:
            o["compositionAlphaKeys"] = d.clear_keyframes(lname, root.guid, ca.group, ca.name)
    return o


def prepare(project: str, layer_name: str | None, song: dict, lanes: list[dict], explicit: list | None = None,
            loader_js: str | None = None, out_path: str | None = None, replace: bool = False) -> dict:
    src = Path(project)
    dst = _out_path(project, "_WORK", out_path)
    _check_out(src, dst, replace)
    d = _open(project)
    layer = _layer(d, layer_name)
    bindings, unmatched, problems = resolve(d, layer, lanes, explicit)
    lname = layer.name
    rep = {"helper": HELPER_VERSION, "source": str(src), "out": str(dst), "composition": lname, "song": song.get("name"),
           "clearedKeys": [], "unmatchedLanes": unmatched, "problems": problems, "bound": len(bindings)}
    progress(0.2, "clearing keys on the linked properties")
    for b in bindings:
        n = d.clear_keyframes(lname, b.node_guid, b.group, b.prop)
        if n:
            rep["clearedKeys"].append({"property": f"{b.node} › {b.group} › {b.prop}", "keys": n})
    rep["extend"] = d.extend(lname, int(math.ceil(float(song["durationSec"]) * TICKS)))
    rep["opaque"] = _opaque(d, lname)
    links = [e for e in d.layer(lname).effects if e.label.lower().startswith(LINK_PREFIX)]
    for e in links:
        if e.visible == "0":
            d.set_effect_attr(e.guid, "visible", "1")
    rep["linkNodes"] = [e.label for e in links]
    rep["linkScripts"] = []
    if loader_js:
        for path, member in link_resources(d):
            d.blobs[member] = loader_js.encode("utf-8")
            rep["linkScripts"].append(path)
    if not links:
        rep["note"] = ("no StruKture Link node in the composition yet: SAVE NOTCH ASSET, drag 'StruKture Link.js' into "
                       "the composition's Nodegraph, name the node 'StruKture Link' and save the project")
    progress(0.8, "writing " + dst.name)
    d.save(dst)
    report = dst.with_suffix(dst.suffix + ".prepare.json")
    stk_media.write_json(report, rep)
    rep["report"] = str(report)
    return rep


# ------------------------------------------------------------------------------------------------ bake
def bake(project: str, layer_name: str | None, song: dict, lanes: list[dict], explicit: list | None = None,
         fps: float = 30.0, out_path: str | None = None, replace: bool = False, detach_drivers: bool = False,
         opaque: bool = True, extend: bool = True, tol: float = STEEP_TOL) -> dict:
    """`tol` [0.41.0]: NOTCH BRIDGE › BAKE › PRECISION - how far rounding a key to a tick may move a frame, as a share of
    the range (STANDARD 2e-3, every bake before 0.41.0; FINE 1e-6, which brackets more steep keys)."""
    src = Path(project)
    dst = _out_path(project, "_BAKED", out_path)
    _check_out(src, dst, replace)
    timing = Timing.from_song(song)
    duration = float(song["durationSec"])
    d = _open(project)
    layer = _layer(d, layer_name)
    bindings, unmatched, problems = resolve(d, layer, lanes, explicit)
    by_id = {l["id"]: l for l in lanes}
    lname = layer.name
    rep = {"helper": HELPER_VERSION, "source": str(src), "out": str(dst), "composition": lname,
           "song": {k: song.get(k) for k in ("id", "name", "durationSec", "audioPath")}, "fps": fps, "tol": tol, "bindings": [],
           "unmatchedLanes": unmatched, "problems": problems, "drivers": [], "disabledLinkNodes": []}
    # a tie at a key's time is forgiven only within the bake's own tolerance (never more than STANDARD's 1e-3)
    tie_tol = min(1e-3, max(10.0 * tol, 1e-5))
    for i, b in enumerate(bindings):
        progress(0.05 + 0.75 * i / max(1, len(bindings)), f"baking {b.lane}")
        lane = by_id[b.lane_id]
        keys = lane["keys"]
        smooth = lane.get("smooth", True)
        row = as_dict(b)
        if not keys:
            row["skipped"] = "the lane has no keys"
            rep["bindings"].append(row)
            continue
        if b.integer:
            nk = lane_to_notch_steps(keys, timing, b.lo, b.hi, fps, duration, smooth=smooth)
        else:
            nk = lane_to_notch(keys, timing, b.lo, b.hi, smooth=smooth, fps=fps, tol=tol)
        row["laneKeys"] = len(keys)
        row["notchKeys"] = len(nk)
        row["selfCheck"] = self_check(keys, nk, timing, b.lo, b.hi, b.integer, fps, duration, smooth=smooth, tie_tol=tie_tol)
        row["replacedKeys"] = d.set_keyframes(lname, b.node_guid, b.group, b.prop, block_for(nk))
        fx = d.effect_by_guid(b.node_guid)
        for g, input_name in list(fx.inputs):
            if norm(input_name) != norm(b.prop):
                continue
            drv = d.effect_by_guid(g)
            label = drv.label if drv else g
            ours = label.lower().startswith("strukture")
            if detach_drivers or ours:
                d.remove_input_link(b.node_guid, g, input_name)
                rep["drivers"].append({"property": f"{b.node} › {b.prop}", "driver": label, "detached": True})
            else:
                rep["drivers"].append({"property": f"{b.node} › {b.prop}", "driver": label, "detached": False,
                                       "note": "still linked: it may override the baked keys (bake again with UNLINK DRIVERS)"})
        rep["bindings"].append(row)
    # the live-link node would override the baked keys at runtime: bypass it
    for e in d.layer(lname).effects:
        if e.label.lower().startswith(LINK_PREFIX) and e.visible != "0":
            d.set_effect_attr(e.guid, "visible", "0")
            rep["disabledLinkNodes"].append(e.label)
    if extend:
        rep["extend"] = d.extend(lname, int(math.ceil(duration * TICKS)))
    if opaque:
        root = d.layer(lname).root()
        bound_alpha = bool(root) and any(b.node_guid == root.guid and b.prop == "Composition Alpha" for b in bindings)
        rep["opaque"] = _opaque(d, lname, bound_alpha)
    progress(0.85, "writing " + dst.name)
    d.save(dst)
    # read the written file back: every bound property must carry exactly the keys written
    back = Dfx(dst)
    for row in rep["bindings"]:
        if "notchKeys" in row:
            fx = back.effect_by_guid(row["node_guid"])
            p = fx.prop(row["prop"], row["group"]) if fx else None
            row["writtenKeys"] = p.keyed if p else None
    rep["verified"] = all(r.get("writtenKeys") == r.get("notchKeys") for r in rep["bindings"] if "notchKeys" in r)
    rep["worstSelfCheck"] = max((r["selfCheck"]["maxError"] for r in rep["bindings"] if "selfCheck" in r), default=0.0)
    report = dst.with_suffix(dst.suffix + ".bake.json")
    stk_media.write_json(report, rep)
    rep["report"] = str(report)
    return rep


# ------------------------------------------------------------------------------------------------ render
def render(project: str, layer: str, out_path: str, song: dict, fps: float = 30.0, size: tuple[int, int] = (1920, 1080),
           codec: str = "h264", start_s: float = 0.0, end_s: float | None = None, audio: bool = True,
           alpha: bool = False, cli: str | None = None, replace: bool = False, probe: bool = True,
           still_every: float = 10.0, cancel_file: Path | None = None, audio_channel: str | None = None) -> dict:
    exe = stk_media.find_cli(cli)
    if not exe:
        raise JobError("NotchRenderNodeCLI was not found — install Notch (a Render Node / RFX / Pro licence renders "
                       "headless), or point NOTCH BRIDGE › RENDER › RENDER NODE at NotchRenderNodeCLI.exe")
    final = Path(out_path)
    if final.exists() and not replace:
        raise JobError(f"{final.name} exists — confirm replacing it")
    dfx = Path(project)
    duration = float(song.get("durationSec") or 0)
    t0 = max(0.0, float(start_s or 0.0))
    t1 = float(end_s) if end_s is not None else duration
    if not t1 or t1 <= t0:
        raise JobError("the render range is empty")
    f0, f1 = int(round(t0 * fps)), int(math.floor(t1 * fps + 1e-9)) - 1
    w, h = size
    work = final.with_name(final.stem + "_work")
    work.mkdir(parents=True, exist_ok=True)
    stop = (lambda: cancel_file.exists()) if cancel_file else None
    rep = {"helper": HELPER_VERSION, "project": str(dfx), "composition": layer, "fps": fps, "size": [w, h],
           "range": {"from": t0, "to": t1, "frames": [f0, f1]}, "codec": codec, "cli": exe}
    if probe:
        progress(0.01, "opacity probe")
        starts = sorted({round(t0, 3), round(t0 + min(8.0, (t1 - t0) / 2), 3)})
        rep["opacityProbe"] = stk_media.opacity_probe(exe, dfx, layer, work / "opacity_probe", fps, starts, w, h,
                                                      should_stop=stop)
        # measured and reported: its stills would only clutter the folder beside the user's project
        shutil.rmtree(work / "opacity_probe", ignore_errors=True)
    seq = codec in stk_media.SEQUENCES
    silent = (work / "frames" / ("frame" + stk_media.CODEC_EXT[codec])) if seq else \
        work / ("video" + stk_media.CODEC_EXT.get(codec, final.suffix))

    def on_frames(done: int, total: int) -> None:
        progress(0.08 + 0.82 * done / max(1, total), f"rendering frame {done} of {total}", frame=done, frames=total)

    progress(0.08, "rendering")
    r = stk_media.render(exe, dfx, layer, silent, fps, f0, f1, w, h, codec=codec, alpha=alpha, on_progress=on_frames,
                         should_stop=stop)
    rep["render"] = {k: r.get(k) for k in ("exit", "seconds", "waitedForOthers", "collision", "exported", "errors",
                                            "out", "log", "frames", "cancelled")}
    if r.get("cancelled"):
        raise JobError("render cancelled")
    if r["exit"] != 0:
        raise JobError(r.get("collision") or "NotchRenderNodeCLI failed: " + "; ".join(r.get("errors") or [f"exit {r['exit']}"]))
    if seq:
        imgs = r.get("images", [])
        step = max(1, len(imgs) // 200)
        frames = [(Path(p).name, stk_media.read_image(p)) for p in imgs[::step]]
        rep["frames"] = stk_media.check_frames(frames)
        rep["frames"].pop("rows", None)
        rep["output"] = str(silent.parent)
    elif silent.exists():
        progress(0.92, "adding the song's audio")
        audio_path = song.get("audioPath") if audio else None
        if audio_path and Path(audio_path).exists():
            rep["audio"] = stk_media.mux_audio(silent, Path(audio_path), final, start_s=t0, channel=audio_channel)
            if rep["audio"].get("ok") and final.exists():
                silent.unlink()
        else:
            rep["audio"] = {"ok": False, "why": "audio off" if not audio else
                            ("the song has no audio file" if not audio_path else f"{audio_path} not found")}
        if not final.exists() and silent.exists():
            silent.replace(final)
        rep["output"] = str(final)
        rep["probe"] = stk_media.probe_video(final)
        progress(0.96, "checking stills")
        chk = stk_media.check_frames(stk_media.video_stills(final, every_s=still_every))
        chk.pop("rows", None)
        rep["stills"] = chk
    rep["ok"] = bool(not probe or rep.get("opacityProbe", {}).get("fullyOpaque"))
    stk_media.write_json(Path(str(final) + ".render.json"), rep)
    return rep


# ------------------------------------------------------------------------------------------------ job runner
def _tol(value) -> float:
    """job.json "tol": the bake's placement tolerance, a share of the range (absent: STEEP_TOL, what every older app sent)."""
    if value is None:
        return STEEP_TOL
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value) or not 1e-9 <= value <= 0.05:
        raise JobError(f"tol must be a number from 1e-9 to 0.05 (a share of the range), not {value!r}")
    return float(value)


def run_job(command: str, job_dir: Path) -> dict:
    job = json.loads((job_dir / "job.json").read_text(encoding="utf-8"))
    song, lanes, explicit = job.get("song") or {}, job.get("lanes") or [], job.get("bindings")
    if command == "inspect":
        return inspect(job["project"], job.get("composition"))
    if command == "prepare":
        return prepare(job["project"], job.get("composition"), song, lanes, explicit, job.get("loaderJs") or shipped_loader(),
                       job.get("out"), bool(job.get("replace")))
    if command == "bake":
        return bake(job["project"], job.get("composition"), song, lanes, explicit, float(job.get("fps") or 30.0),
                    job.get("out"), bool(job.get("replace")), bool(job.get("detachDrivers")), tol=_tol(job.get("tol")))
    if command == "render":
        size = job.get("size") or [1920, 1080]
        return render(job["project"], job["composition"], job["out"], song, float(job.get("fps") or 30.0),
                      (int(size[0]), int(size[1])), job.get("codec") or "h264", float(job.get("fromSec") or 0.0),
                      job.get("toSec"), bool(job.get("audio", True)), bool(job.get("alpha")), job.get("cli"),
                      bool(job.get("replace")), bool(job.get("probe", True)), float(job.get("stillEvery") or 10.0),
                      job_dir / "cancel.flag", job.get("audioChannel"))
    raise JobError(f"unknown command {command!r}")


def main(argv: list[str]) -> int:
    sys.stdout.reconfigure(encoding="utf-8")
    if len(argv) != 3:
        print("usage: notch_bridge.py <inspect|prepare|bake|render> <job folder>", file=sys.stderr)
        return 2
    command, job_dir = argv[1], Path(argv[2])
    t0 = time.time()
    try:
        result = {"ok": True, "command": command, **run_job(command, job_dir)}
        code = 0
    except JobError as exc:
        result, code = {"ok": False, "command": command, "error": str(exc)}, 1
    except Exception as exc:  # noqa: BLE001 - the panel shows it; the trace is in the result for a bug report
        result, code = {"ok": False, "command": command, "error": f"{exc.__class__.__name__}: {exc}",
                        "trace": traceback.format_exc()[-4000:]}, 1
    result["seconds"] = round(time.time() - t0, 2)
    (job_dir / "result.json").write_text(json.dumps(result, indent=1, ensure_ascii=False), encoding="utf-8")
    progress(1.0, "done" if code == 0 else "failed")
    return code


if __name__ == "__main__":
    raise SystemExit(main(sys.argv))
