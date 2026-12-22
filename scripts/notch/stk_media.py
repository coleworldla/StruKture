"""Render a baked composition with NotchRenderNodeCLI, prove it is fully opaque, and put the song's audio on it -
with the stem-engine Python only (numpy and PyAV; no Pillow, no ffmpeg.exe, which other users do not have).

- find_cli(): the user's NotchRenderNodeCLI (the setting, NOTCH_CLI, or the newest C:/Program Files/Notch*/).
- render(): one CLI run for a frame range (the CLI pre-rolls from 0, so simulations arrive in the right state), its
  stdout read line by line for progress.
- opacity_probe(): a few short PNG stretches rendered WITH the alpha channel (-alpha 1); 255 on every pixel means the
  composition itself is fully opaque, whatever codec it goes to later.
- frame_stats() / check_frames(): alpha / luma / black / static statistics of RGBA frames (numpy).
- mux_audio(): the video stream copied, the song's audio from the range's start encoded beside it (AAC in .mp4,
  24-bit PCM in .mov), trimmed to the video (PyAV).
- video_stills() / probe_video(): stills from the finished file for the black / static check, and its streams.
"""
from __future__ import annotations

import glob
import json
import os
import re
import subprocess
import threading
import time
from fractions import Fraction
from pathlib import Path
from typing import Callable

CLI_NAME = "NotchRenderNodeCLI.exe"
CODEC_EXT = {"h264": ".mp4", "h265": ".mp4", "notchlc": ".mov", "hap": ".mov", "hapa": ".mov", "hapq": ".mov",
             "png": ".png", "jpeg": ".jpg", "tga": ".tga", "exr": ".exr", "exr32": ".exr", "tif": ".tif",
             "tif16": ".tif", "tif8": ".tif"}
SEQUENCES = {"png", "jpeg", "tga", "exr", "exr32", "tif", "tif16", "tif8"}
_NO_WINDOW = getattr(subprocess, "CREATE_NO_WINDOW", 0)


def find_cli(explicit: str | None = None) -> str | None:
    """The NotchRenderNodeCLI to use: the given path, NOTCH_CLI, or the newest Notch install in Program Files."""
    for p in (explicit, os.environ.get("NOTCH_CLI")):
        if p and Path(p).is_file():
            return str(Path(p))
    found = []
    for base in {os.environ.get("ProgramFiles", r"C:\Program Files"), r"C:\Program Files"}:
        found += glob.glob(os.path.join(base, "Notch*", CLI_NAME))
    if not found:
        return None
    nums = lambda p: [int(x) for x in re.findall(r"\d+", Path(p).parent.name)] or [0]  # noqa: E731
    return max(found, key=nums)


def other_renders() -> int:
    """How many NotchRenderNodeCLI processes run now. Two at once collide ("Couldn't map view of shared memory
    file" and an immediate exit), so a render waits for the others first."""
    if os.name != "nt":
        return 0
    # a console tool: it answers in the console's code page and the user's language, not in the ANSI one
    out = subprocess.run(["tasklist", "/FI", "IMAGENAME eq " + CLI_NAME, "/NH"], capture_output=True, text=True,
                         encoding="oem", errors="replace", creationflags=_NO_WINDOW, stdin=subprocess.DEVNULL).stdout
    return sum(1 for line in out.splitlines() if line.lower().startswith(CLI_NAME.lower()[:-4]))


# NotchRenderNodeCLI 1.0.2.024's progress lines (measured): "Rendered refine 1 / 1 of frame 12 / 359. Total time ...",
# every 100th also "Rendered frame 100 / 359 in ...", and at the end "Exported 360 frames in 8.033 seconds". Anything
# looser also matched "...\\frames\\f.png: 64 x 36" in the export line (the output folder's name).
_FRAME_LINE = re.compile(r"^\s*Rendered (?:refine \d+\s*/\s*\d+ of )?frame (\d+)\s*/\s*(\d+)", re.I)
_EXPORTED_LINE = re.compile(r"^\s*Exported (\d+) frames", re.I)


def frame_progress(line: str, start_frame: int, end_frame: int) -> int | None:
    """How many frames of start..end are done after this stdout line, or None when it says nothing about it. The
    CLI counts 'frame N / LAST': N absolute when LAST is the range's last frame, else counted from the range's start."""
    m = _FRAME_LINE.search(line)
    if m:
        n, last = int(m.group(1)), int(m.group(2))
        return n - start_frame + 1 if last == end_frame else n + 1
    m = _EXPORTED_LINE.search(line)
    return int(m.group(1)) if m else None


def _end_tree(proc: subprocess.Popen) -> None:
    """End the CLI and what it started: one left behind would keep the next render waiting (other_renders)."""
    if os.name == "nt":
        subprocess.run(["taskkill", "/F", "/T", "/PID", str(proc.pid)], stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                       stderr=subprocess.DEVNULL, creationflags=_NO_WINDOW)
    if proc.poll() is None:
        proc.kill()


def render(cli: str, dfx: Path, layer: str, out: Path, fps: float, start_frame: int, end_frame: int, width: int,
           height: int, codec: str = "h264", alpha: bool = False, quality: int | None = None,
           bitrate: int | None = None, colourspace: str | None = "srgbgamma", timeout: float = 6 * 3600,
           on_progress: Callable[[int, int], None] | None = None, should_stop: Callable[[], bool] | None = None,
           wait_others: float = 3600) -> dict:
    """One NotchRenderNodeCLI run. `on_progress(done, total)` follows the frame numbers the CLI prints."""
    out = Path(out)
    out.parent.mkdir(parents=True, exist_ok=True)
    log = out.with_name(out.stem + ".notch.log")
    stdout_log = out.with_name(out.stem + ".stdout.log")
    argv = [cli, "-document", str(dfx), "-layername", layer, "-width", str(width), "-height", str(height),
            "-fps", "%g" % fps, "-refines", "1", "-startframe", str(start_frame), "-endframe", str(end_frame),
            "-prerollstart", "0", "-autopreroll", "1", "-codec", codec, "-audio", "0", "-alpha", "1" if alpha else "0",
            "-out", str(out), "-logfile", str(log), "-stdout", "1"]
    if colourspace:
        argv += ["-colourspace", colourspace]
    if quality is not None:
        argv += ["-quality", str(quality)]
    if bitrate is not None:
        argv += ["-bitrate", str(bitrate)]
    total = end_frame - start_frame + 1
    waited = time.time()
    while other_renders() and time.time() - waited < wait_others:
        if should_stop and should_stop():
            return {"exit": -1, "cancelled": True, "argv": argv}
        time.sleep(3)
    if should_stop and should_stop():
        return {"exit": -1, "cancelled": True, "argv": argv}
    t0 = time.time()
    proc = subprocess.Popen(argv, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, stdin=subprocess.DEVNULL,
                            creationflags=_NO_WINDOW, text=True, encoding="utf-8", errors="replace", bufsize=1)
    lines, done, ended = [], 0, threading.Event()
    stopped: list[str] = []                                        # "cancelled" or "timeout", set by the watcher

    # the CLI can be silent for a long time (loading, the pre-roll from 0), so a cancel cannot wait for its next line
    def watch() -> None:
        while not ended.wait(0.25):
            why = "cancelled" if should_stop and should_stop() else "timeout" if time.time() - t0 > timeout else ""
            if why:
                stopped.append(why)
                _end_tree(proc)
                return

    watcher = threading.Thread(target=watch, daemon=True)
    watcher.start()
    with open(stdout_log, "w", encoding="utf-8", errors="replace") as fh:
        for line in proc.stdout:                                   # type: ignore[union-attr]
            fh.write(line)
            lines.append(line.rstrip())
            k = frame_progress(line, start_frame, end_frame)
            if k is not None:
                if 0 < k <= total and k > done:
                    done = k
                    if on_progress:
                        on_progress(done, total)
    proc.wait()
    ended.set()
    watcher.join()
    text = log.read_text(encoding="utf-8", errors="replace") if log.exists() else ""
    both = text + "\n" + "\n".join(lines)
    res = {"exit": proc.returncode, "seconds": round(time.time() - t0, 1), "waitedForOthers": round(t0 - waited, 1),
           "argv": argv, "out": str(out), "log": str(log), "frames": total, "cancelled": "cancelled" in stopped}
    if "Couldn't map view of shared memory" in both:
        res["collision"] = "another NotchRenderNodeCLI was running; render again when it has finished"
    res["exported"] = next((line.split(" : ", 1)[-1].strip() for line in both.splitlines() if "Exported " in line), None)
    res["errors"] = [line.strip() for line in text.splitlines()
                     if ("error" in line.lower() or "failed" in line.lower()) and "unable to load video file" not in line
                     and "savedDocument.script" not in line][:20]
    if "timeout" in stopped:
        res["errors"].insert(0, f"the render took too long and was stopped after {timeout / 3600:g} h")
    if codec in SEQUENCES:
        res["images"] = [str(p) for p in sorted(out.parent.glob(out.stem + "*" + out.suffix))]
    return res


# ------------------------------------------------------------------------------------------- frames (numpy, PyAV)
def read_image(path: str | Path):
    """An image file as an RGBA uint8 array (PyAV's image decoders: PNG, JPEG, TGA, TIFF ...)."""
    import av
    with av.open(str(path)) as c:
        for frame in c.decode(video=0):
            return frame.to_ndarray(format="rgba")
    raise ValueError(f"{path}: no image")


def frame_stats(rgba, prev_rgb=None, black_luma: int = 8) -> dict:
    """alpha min / non-opaque pixels / mean luma / share of near-black pixels / change from the previous frame."""
    import numpy as np
    a = rgba[..., 3]
    rgb = rgba[..., :3].astype(np.float32)
    luma = 0.299 * rgb[..., 0] + 0.587 * rgb[..., 1] + 0.114 * rgb[..., 2]
    out = {"alphaMin": int(a.min()), "nonOpaquePixels": int((a < 255).sum()), "meanLuma": round(float(luma.mean()), 2),
           "darkShare": round(float((luma < black_luma).mean()), 4),
           "diffFromPrev": None if prev_rgb is None else round(float(np.abs(rgb - prev_rgb).mean()), 3)}
    return out, rgb


def check_frames(frames, black_luma: int = 8, static_eps: float = 0.5) -> dict:
    """`frames`: (name, RGBA array) pairs. fullyOpaque when every pixel of every frame has alpha 255."""
    rows, prev = [], None
    for name, rgba in frames:
        row, prev = frame_stats(rgba, prev, black_luma)
        row["file"] = name
        rows.append(row)
    if not rows:
        return {"frames": 0, "ok": False, "why": "no frames"}
    diffs = [r["diffFromPrev"] for r in rows if r["diffFromPrev"] is not None]
    alpha_min = min(r["alphaMin"] for r in rows)
    return {"frames": len(rows), "alphaMin": alpha_min, "fullyOpaque": alpha_min == 255,
            "nonOpaquePixelsWorstFrame": max(r["nonOpaquePixels"] for r in rows),
            "blackFrames": [r["file"] for r in rows if r["meanLuma"] < black_luma],
            "static": bool(diffs) and max(diffs) < static_eps,
            "meanLuma": round(sum(r["meanLuma"] for r in rows) / len(rows), 2),
            "worstDarkShare": max(r["darkShare"] for r in rows),
            "worstDarkFrame": max(rows, key=lambda r: r["darkShare"])["file"], "rows": rows}


def opacity_probe(cli: str, dfx: Path, layer: str, folder: Path, fps: float, starts: list[float], width: int,
                  height: int, frames_each: int = 3, should_stop=None) -> dict:
    """PNG stretches rendered WITH alpha at a few song times; fullyOpaque when every pixel's alpha is 255."""
    folder.mkdir(parents=True, exist_ok=True)
    stretches, frames = [], []
    for s in starts:
        f0 = int(round(s * fps))
        sub = folder / ("t%07.2f" % s)
        r = render(cli, dfx, layer, sub / "frame.png", fps, f0, f0 + frames_each - 1, width, height, codec="png",
                   alpha=True, timeout=3600, should_stop=should_stop)
        stretches.append({"start": s, "exit": r["exit"], "seconds": r.get("seconds"), "images": len(r.get("images", []))})
        frames += [(Path(p).name, read_image(p)) for p in r.get("images", [])]
        if r.get("cancelled"):
            break
    rep = check_frames(frames)
    rep.pop("rows", None)
    rep["stretches"] = stretches
    return rep


def video_stills(video: Path, every_s: float = 10.0, max_stills: int = 400):
    """(name, RGBA array) every `every_s` seconds of a video, decoded with PyAV."""
    import av
    out = []
    with av.open(str(video)) as c:
        vs = c.streams.video[0]
        next_t = 0.0
        for frame in c.decode(vs):
            t = float(frame.time or 0.0)
            if t + 1e-6 >= next_t:
                out.append(("t%08.2f" % t, frame.to_ndarray(format="rgba")))
                next_t += every_s
                if len(out) >= max_stills:
                    break
    return out


def probe_video(path: Path) -> dict:
    import av
    try:
        with av.open(str(path)) as c:
            streams = []
            for s in c.streams:
                d = {"type": s.type, "codec": s.codec_context.name}
                if s.type == "video":
                    d.update(width=s.codec_context.width, height=s.codec_context.height,
                             fps=float(s.average_rate) if s.average_rate else None)
                elif s.type == "audio":
                    d.update(rate=s.codec_context.sample_rate, channels=s.codec_context.channels)
                streams.append(d)
            return {"streams": streams, "durationSec": round(c.duration / 1e6, 3) if c.duration else None}
    except Exception as exc:  # noqa: BLE001
        return {"error": str(exc)}


# ------------------------------------------------------------------------------------------- audio (PyAV)
def _audio_packets(ain, astream, oas, start_s: float, end_s: float, channel: str | None = None):
    """Encoded packets of the song from start_s to end_s, resampled for the output stream, timed from 0: the decoded
    audio is one run of samples, so the first frame's own time says how many to drop to reach start_s. `channel`
    "left" / "right": that side on both (a song file that carries timecode on its other side)."""
    import av
    import numpy as np
    cc = oas.codec_context
    rate = cc.sample_rate
    resampler = av.AudioResampler(format=cc.format.name, layout=cc.layout.name, rate=rate)
    if start_s > 0:
        try:
            ain.seek(int(max(0.0, start_s - 0.5) / astream.time_base), stream=astream)
        except av.error.FFmpegError:
            pass
    want = int(round((end_s - start_s) * rate))
    skip, written, pts = None, 0, 0

    def emit(frames):
        nonlocal skip, written, pts
        for f in frames:
            arr = f.to_ndarray()
            planar, ch = f.format.is_planar, len(f.layout.channels)
            n = arr.shape[1] if planar else arr.shape[1] // max(1, ch)
            drop = min(n, skip)
            skip -= drop
            keep = min(n - drop, want - written)
            if keep <= 0:
                continue
            part = arr[:, drop:drop + keep] if planar else arr[:, drop * ch:(drop + keep) * ch]
            if channel in ("left", "right") and ch == 2:
                side = 0 if channel == "left" else 1
                part = (np.repeat(part[side:side + 1], 2, axis=0) if planar
                        else np.repeat(part.reshape(-1, 2)[:, side:side + 1], 2, axis=1).reshape(1, -1))
            nf = av.AudioFrame.from_ndarray(np.ascontiguousarray(part), format=f.format.name, layout=f.layout.name)
            nf.sample_rate = rate
            nf.pts = pts
            pts += keep
            written += keep
            yield from oas.encode(nf)

    for frame in ain.decode(astream):
        if skip is None:
            t = float(frame.time) if frame.time is not None else 0.0
            skip = max(0, int(round((start_s - t) * rate)))
        yield from emit(resampler.resample(frame))
        if written >= want:
            break
    if skip is not None and written < want:
        yield from emit(resampler.resample(None))
    yield from oas.encode(None)


def mux_audio(video: Path, audio: Path, out: Path, start_s: float = 0.0, channel: str | None = None) -> dict:
    """`out` = the video stream of `video` copied + the song's audio from `start_s`, trimmed to the video (`channel`:
    only the song's music side, on both channels)."""
    import av
    video, audio, out = Path(video), Path(audio), Path(out)
    tmp = out.with_name(out.stem + ".muxing" + out.suffix)
    mov = out.suffix.lower() == ".mov"
    try:
        with av.open(str(video)) as vin, av.open(str(audio)) as ain:
            vs = vin.streams.video[0]
            if not ain.streams.audio:
                return {"ok": False, "why": f"{audio.name} has no audio stream"}
            ast = ain.streams.audio[0]
            vdur = float(vs.duration * vs.time_base) if vs.duration else (vin.duration / 1e6 if vin.duration else 0.0)
            rate = ast.codec_context.sample_rate or 48000
            with av.open(str(tmp), "w") as oc:
                ovs = oc.add_stream_from_template(vs)
                codec = "pcm_s24le" if mov else "aac"
                oas = oc.add_stream(codec, rate=rate if mov or rate in (44100, 48000) else 48000)
                oas.codec_context.layout = "stereo" if (ast.codec_context.channels or 2) >= 2 else "mono"
                if not mov:
                    oas.codec_context.bit_rate = 320000
                apk = _audio_packets(ain, ast, oas, start_s, start_s + vdur, channel)
                pending = None
                atb = Fraction(1, oas.codec_context.sample_rate)
                for pkt in vin.demux(vs):
                    if pkt.dts is None:
                        continue
                    vt = float(pkt.dts * pkt.time_base)
                    # interleave: the audio up to this video packet's time first
                    while True:
                        if pending is None:
                            pending = next(apk, False)
                        if pending is False or pending is None:
                            break
                        at = float((pending.pts or 0) * (pending.time_base or atb))
                        if at > vt:
                            break
                        pending.stream = oas
                        oc.mux(pending)
                        pending = None
                    pkt.stream = ovs
                    oc.mux(pkt)
                if pending:
                    pending.stream = oas
                    oc.mux(pending)
                for p in apk:
                    if p:
                        p.stream = oas
                        oc.mux(p)
        tmp.replace(out)
        return {"ok": True, "audioCodec": "pcm_s24le" if mov else "aac", "out": str(out), "fromSec": start_s,
                "videoSec": round(vdur, 3), "channel": channel or "stereo"}
    except Exception as exc:  # noqa: BLE001
        try:
            tmp.unlink()
        except OSError:
            pass
        return {"ok": False, "why": f"{exc.__class__.__name__}: {exc}"}


def write_json(path: Path, data) -> None:
    Path(path).write_text(json.dumps(data, indent=1, ensure_ascii=False), encoding="utf-8")
