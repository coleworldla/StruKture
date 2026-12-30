# SPDX-License-Identifier: MIT
"""BAKE: the song's lanes as Blender keyframes, its audio in the sequencer, the timeline set to it. The curves are built and
measured against StruKture's own values on a scratch action first, and a lane whose few keys are not exact gets one on every
frame. Then the scene changes in one step, or not at all, and one undo takes it all back. The .blend is never saved.
`Bake.run` is a generator, so Blender's window stays alive."""
from __future__ import annotations

import datetime
import hashlib
import json
import math
import time
from pathlib import Path

import bpy

from . import core, scene as sc

INTERPOLATION = {"CONSTANT": 0, "LINEAR": 1, "BEZIER": 2}
LAST_FRAME = 1048574
STRIP = "StruKture audio"


class Stop(Exception):
    """The bake ends here with a code StruKture knows and a sentence for people."""

    def __init__(self, code: str, message: str, existing=None):
        super().__init__(message)
        self.code, self.message, self.existing = code, message, existing


def fill(curve, keys) -> None:
    points = curve.keyframe_points
    points.clear()
    points.add(len(keys))
    points.foreach_set("co", [x for k in keys for x in k[:2]])
    points.foreach_set("interpolation", [INTERPOLATION[k[2]] for k in keys])
    points.foreach_set("handle_left_type", [0] * len(keys))              # FREE: exactly where they are put
    points.foreach_set("handle_right_type", [0] * len(keys))
    points.foreach_set("handle_left", [x for k in keys for x in k[3]])
    points.foreach_set("handle_right", [x for k in keys for x in k[4]])
    curve.extrapolation = "CONSTANT"
    curve.update()


def bag_of(anim):
    """The channel bag the data-block's own action slot has, or None."""
    ad = anim.animation_data
    if ad is None or ad.action is None or ad.action_slot is None:
        return None
    for layer in ad.action.layers:
        for strip in layer.strips:
            bag = strip.channelbag(ad.action_slot)
            if bag is not None:
                return bag
    return None


def curve_of(t: sc.Target):
    """(bag, curve) of a value's keyframes, or (None, None)."""
    idb = sc.find_id(t.coll, t.name)
    if idb is None:
        return None, None
    anim, path = sc.animated_id(idb, t.path)
    bag = bag_of(anim)
    curve = bag.fcurves.find(path, index=max(0, t.index)) if bag is not None else None
    return (bag, curve) if curve is not None else (None, None)


def not_keyed(anim) -> str:
    """Why Blender would not take keyframes on this data-block, or ''."""
    ad = anim.animation_data
    if ad is None:
        return ""
    if ad.use_tweak_mode:
        return "one of its NLA strips is open: leave Tweak Mode first"
    if ad.action is not None and not ad.action.is_editable:
        return "its keyframes are linked from another file"
    return ""


def curve_place(t: sc.Target, anim, path: str) -> tuple:
    """Where a value's keyframes lie: two objects that share an action share them."""
    ad = anim.animation_data
    if ad is not None and ad.action is not None and ad.action_slot is not None:
        return ad.action.session_uid, ad.action_slot.handle, path, max(0, t.index)
    return t.coll, t.name, path, max(0, t.index)


def digest(curve) -> str:
    """What the curve is, to tell later whether somebody edited it."""
    n = len(curve.keyframe_points)
    h = hashlib.sha256()
    for prop, width in (("co", 2), ("handle_left", 2), ("handle_right", 2)):
        values = [0.0] * (n * width)
        curve.keyframe_points.foreach_get(prop, values)
        h.update(repr(values).encode())
    kinds = [0] * n
    curve.keyframe_points.foreach_get("interpolation", kinds)
    h.update(repr((kinds, len(curve.modifiers), curve.mute)).encode())
    return h.hexdigest()[:16]


def last_bake(scene) -> dict:
    try:
        d = json.loads(scene.strukture.baked or "{}")
    except ValueError:
        return {}
    return d if isinstance(d, dict) else {}


def set_fps(render, num: int, den: int) -> bool:
    fps = max(1, round(num / den))
    base = fps * den / num
    if render.fps == fps and abs(render.fps_base - base) < 1e-6:
        return False
    render.fps, render.fps_base = fps, base
    return True


def lane_keys(lane):
    """(keys or None, constant, moods still to apply): StruKture works the moods into the keys itself, bar the odd huge lane."""
    if lane.get("keys"):
        baked = lane.get("keysMoodBaked")
        return (baked, None, False) if baked else (lane["keys"], None, True)
    if core.constant_of(lane) is None:
        return None, None, False
    c = lane.get("constantMoodBaked")
    return None, (c if c is not None else lane.get("constant")), c is None


class Bake:
    """One bakeRequest. `rt` is the runtime: its link, its rows and the scene."""

    def __init__(self, rt, request: dict):
        self.rt, self.req, self.t0 = rt, request, time.perf_counter()
        self.stage, self.progress = "waiting for the lanes", 0.0
        self.notes: list = []
        self.scratch = self.scene_uid = None

    def scene(self):
        """The scene that was open when the bake began, whatever the window shows by now."""
        scene = next((s for s in bpy.data.scenes if s.session_uid == self.scene_uid), None)
        if scene is None:
            raise Stop("cancelled", "the scene was deleted while it was measured")
        return scene

    def close(self) -> None:
        if self.scratch is not None:
            try:
                bpy.data.actions.remove(self.scratch)
            except (ReferenceError, RuntimeError):
                pass
            self.scratch = None

    def _at(self, stage: str, progress: float) -> None:
        self.stage, self.progress = stage, progress

    # ------------------------------------------------------------------------------------------ the steps
    def run(self):
        """Yields between pieces of work; returns the bakeReport's fields. Raises Stop."""
        rt, req = self.rt, self.req
        version = req.get("lanesVersion")
        asked = time.perf_counter()
        if version not in rt.link.baked:
            rt.link.request_baked()
        while version not in rt.link.baked:
            if time.perf_counter() - asked > 15.0:
                raise Stop("stale-lanes", "the lanes of this bake never came")
            yield
        body = rt.link.baked[version]
        scene = rt.scene()
        self.scene_uid = scene.session_uid
        song = body.get("song") or {}
        beat_dur, tempo = song.get("beatDur"), song.get("tempoMap")
        if not isinstance(beat_dur, (int, float)) or not beat_dur > 0:
            raise Stop("no-lanes", "the song has no tempo yet")
        moods = body.get("moods") or []
        num, den = (req.get("fpsRational") or [30, 1])[:2]
        fps = num / den
        seconds = song.get("durationSec")
        if not isinstance(seconds, (int, float)) or not seconds > 0:
            seconds = max([core.seconds_at(l["keys"][-1][0], beat_dur, tempo) for l in body["lanes"] if l.get("keys")] or [1.0])
        frames = int(math.floor(seconds * fps + 1e-6)) + 1
        offset, drop = float(req.get("tcOffsetSec") or 0), bool(req.get("dropFrame"))
        first = core.offset_frame(offset, num, den, drop) if req.get("startAt") == "timecode" else 1
        if first + frames - 1 > LAST_FRAME:
            raise Stop("error", "Blender's timeline ends at frame %d, and at %s this song ends at frame %d: bake it from the song's start instead"
                       % (LAST_FRAME, core.timecode(first / fps, fps, drop), first + frames - 1))

        self._at("finding the values", 0.05)
        rows, skipped, places = [], [], {}
        for r in rt.match(scene, body):
            keys, constant, _ = lane_keys(r.lane)
            why = r.note or "no keys"
            if r.status == "ok" and (keys or constant is not None):
                anim, path = sc.animated_id(sc.find(r.target, r.uid).id, r.target.path)
                place = curve_place(r.target, anim, path)
                why = not_keyed(anim) or ("%s has the same keyframes (the two share an action): make it a single user" % places[place] if place in places else "")
                if not why:
                    places[place] = r.where
                    rows.append(r)
                    continue
            if r.target is not None or r.status == "problem":
                skipped.append({"laneId": r.lane["id"], "lane": r.lane.get("name"), "why": why})
        if not rows:
            raise Stop("no-lanes", skipped[0]["why"] if len(skipped) == 1 and skipped[0]["why"] != "no keys" else "no lane with keys is linked to anything in this file")
        self._ask_first(scene, rows, song)

        audio = yield from self._audio(req, song)
        made, report = [], []
        tolerance = req.get("tolerance") or 1e-3
        yield from self._curves(rows, body, moods, beat_dur, tempo, fps, first, frames, tolerance, made, report)
        if rt.rendering():
            raise Stop("busy", "Blender is rendering: bake again when it is done")
        scene = self.scene()
        self._still_there(rows)
        self._ask_first(scene, rows, song)                 # nobody keyed one of them by hand meanwhile
        self._at("writing the keyframes", 0.95)
        self._write(scene, rows, made, song, req, num, den, first, frames, audio)
        worst = max(report, key=lambda l: l["maxError"])
        up = [m for m in moods if (m.get("weight") or 0) > 0]
        return {
            "ok": True, "assetPath": scene.name, "revision": str(last_bake(scene).get("rev", 1)), "lanesVersion": version, "fps": [num, den], "frames": frames,
            "startTimecode": core.timecode((first if req.get("startAt") == "timecode" else 0) / fps, fps, drop),
            "seconds": round(time.perf_counter() - self.t0, 2), "moods": "baked" if up else "none-up", "audio": audio,
            "worst": {k: worst[k] for k in ("laneId", "maxError", "atSec")}, "lanes": report, "skipped": skipped,
            "selfCheck": {"frames": frames, "maxError": worst["maxError"], "atSec": worst["atSec"], "passed": worst["maxError"] <= tolerance, "reference": "keysMoodBaked"},
            "notes": self.notes}

    @staticmethod
    def _still_there(rows) -> None:
        """Whatever was renamed while the lanes were measured is followed; whatever went stops the bake, before anything changes."""
        for r in rows:
            try:
                a = sc.find(r.target, r.uid)
            except sc.Gone as e:
                raise Stop("error", "%s changed while it was measured (%s): bake again" % (r.where, e)) from None
            r.target = r.target._replace(name=a.id.name)
            why = not_keyed(sc.animated_id(a.id, r.target.path)[0])
            if why:
                raise Stop("error", "%s: %s" % (r.where, why))

    def _ask_first(self, scene, rows, song) -> None:
        """Keys that are not simply our last bake of this song are never replaced without a yes from the operator."""
        last = last_bake(scene)
        ours = {(c["coll"], c["name"], c["path"], c["index"]): c["digest"] for c in last.get("curves", [])}
        edited, still = [], False
        for r in rows:
            curve = curve_of(r.target)[1]
            if curve is None or not (len(curve.keyframe_points) or len(curve.sampled_points) or len(curve.modifiers)):
                continue
            if ours.get(tuple(r.target)) == digest(curve):
                still = True
            else:
                edited.append(r.where)
        other = still and (last.get("song") or {}).get("id") != song.get("id")
        if not edited and not other:
            return
        revision = str(last.get("rev", "")) if last else ""
        expect = self.req.get("expect") or {}
        if self.req.get("replace") and expect.get("assetPath") == scene.name and str(expect.get("revision") or "") == revision:
            return
        was = (last.get("song") or {}).get("name") or ""
        if edited:
            text = "%d linked value%s already %s keyframes made or changed in Blender: %s%s" % (
                len(edited), "" if len(edited) == 1 else "s", "has" if len(edited) == 1 else "have", ", ".join(edited[:4]), " \u2026" if len(edited) > 4 else "")
        else:
            text = "this scene holds the bake of %s" % (was or "another song")
        raise Stop("exists", text, {"songId": (last.get("song") or {}).get("id") or "", "songName": was, "project": last.get("project") or "", "bakedAt": last.get("at") or "",
                                    "lanesVersion": last.get("lanesVersion") or "", "editedInSequencer": bool(edited), "revision": revision})

    def _audio(self, req, song):
        """The song's file, on this computer: {included, assetPath, sha256, why} and, when it is there, `path`."""
        want = req.get("audio") or {}
        out = {"included": False, "assetPath": "", "sha256": want.get("sha256") or "", "why": ""}
        if not req.get("includeAudio"):
            return out
        if not want:
            out["why"] = "StruKture has no file for this song"
            return out
        self._at("fetching the song's audio", 0.1)
        folder = self.rt.audio_folder()
        have = next((p for p in folder.glob("*-%s.*" % out["sha256"][:8]) if p.suffix != ".part"), None) if folder.is_dir() else None
        if have is not None and have.stat().st_size == want.get("size"):
            h = hashlib.sha256()
            with open(have, "rb") as f:
                while chunk := f.read(1 << 22):
                    h.update(chunk)
                    yield
            if h.hexdigest() == out["sha256"]:
                out["path"] = have
                return out
        a = self.rt.link.fetch_audio(song.get("id"), folder)
        moved, got = time.perf_counter(), -1
        while a.state in ("asked", "receiving"):
            if a.got != got:
                moved, got = time.perf_counter(), a.got
            if time.perf_counter() - moved > 20.0:
                a.fail("it stopped coming")
                break
            self.progress = 0.1 + 0.4 * (a.got / a.size if a.size else 0)
            yield
        if a.state == "done":
            out["path"] = a.path
        else:
            out["why"] = a.error
        return out

    def _curves(self, rows, body, moods, beat_dur, tempo, fps, first, frames, tolerance, made, report):
        """Every lane's keys, tried on a scratch action and compared with StruKture's value on every frame."""
        self.scratch = act = bpy.data.actions.new("StruKture bake (scratch)")
        strip = act.layers.new("bake").strips.new(type="KEYFRAME")
        bag = strip.channelbag(act.slots.new("OBJECT", "bake"), ensure=True)
        for n, r in enumerate(rows):
            self._at("measuring lane %d of %d" % (n + 1, len(rows)), 0.5 + 0.45 * n / len(rows))
            keys, constant, raw_moods = lane_keys(r.lane)
            lane_moods = moods if raw_moods else []
            track = dict(r.lane, keys=keys or [], constant=constant)
            lo, hi, span = r.lo, r.hi, r.hi - r.lo

            def at(frame, track=track, lane_moods=lane_moods, constant=constant):
                return core.track_value_at(track, beat_dur, tempo, lane_moods, (frame - first) / fps, constant)

            def measure(curve_keys, on=None):
                """The scratch curve of these keys beside StruKture, frame by frame: (its worst share of the range, when)."""
                curve = bag.fcurves.new("lane%d" % n)
                fill(curve, curve_keys)
                worst, when = 0.0, 0.0
                for i in range(frames):
                    f = first + i
                    got, want = curve.evaluate(f), at(f)
                    if on is not None:
                        err = 0.0 if (got >= 0.5) == on[i] else 1.0
                    elif span == 0:
                        err = abs(got - lo)
                    else:
                        share = (got - lo) / span
                        err = abs(share - want)
                        if err > 1e-4:       # keys lie as close to their beat as Blender can put them: beside a jump, a frame may show either side
                            gap = 1.25 * core.frame_gap(f)
                            around = (at(f - gap), want, at(f + gap))
                            err = max(0.0, min(around) - share, share - max(around))
                    if err > worst:
                        worst, when = err, i / fps
                    if i % 200 == 199:
                        yield
                bag.fcurves.remove(curve)
                return worst, when

            if r.kind == "bool":
                on = []
                for i in range(frames):
                    on.append(lo + at(first + i) * span >= 0.5)
                    if i % 500 == 499:
                        yield
                curve_keys = core.step_keys(on, first)
                worst, when = yield from measure(curve_keys, on)
            elif not keys:
                v = lo + at(first) * span
                curve_keys = [[float(first), v, "CONSTANT", (first - 1.0, v), (first + 1.0, v)]]
                worst, when = yield from measure(curve_keys)
            else:
                every = track.get("sorted") is not True or bool(raw_moods and moods)
                if not every:
                    curve_keys = core.bezier_keys(keys, track.get("smooth", True), beat_dur, tempo, fps, first, lo, hi)
                    worst, when = yield from measure(curve_keys)
                if every or worst > tolerance:
                    exact = core.frame_keys(track, beat_dur, tempo, lane_moods, fps, first, lo, hi, frames)
                    beside, then = yield from measure(exact)
                    if every or beside < worst / 2:
                        curve_keys, worst, when = exact, beside, then
                        self.notes.append("%s has a key on every frame: no curve is exact for this lane" % r.where)
            made.append(curve_keys)
            report.append({"laneId": r.lane["id"], "lane": r.lane.get("name"), "target": r.where, "laneKeys": len(r.lane.get("keys") or []),
                           "unrealKeys": len(curve_keys), "maxError": worst, "atSec": round(when, 3), "selfCheck": "ok" if worst <= tolerance else "failed"})
            yield
        self.close()

    @staticmethod
    def _open_curves(rows, first) -> None:
        """A curve for every value that has none, by Blender's own insert: it knows a whole number from a slider. The one step
        Blender can refuse, so it comes before anything else changes, and takes back what it did when it is refused."""
        new = []
        for r in rows:
            if curve_of(r.target)[1] is not None:
                continue
            anim, path = sc.animated_id(sc.find(r.target).id, r.target.path)
            ad = anim.animation_data
            new.append((r.target, anim, ad is not None, ad.action if ad is not None else None))
            try:
                anim.keyframe_insert(path, index=r.target.index, frame=first, group="StruKture")
                why = "" if curve_of(r.target)[1] is not None else "Blender did not take keyframes on it"
            except (RuntimeError, TypeError, ValueError) as e:
                why = str(e).strip()
            if not why:
                continue
            for t, anim, had, action in reversed(new):
                bag, curve = curve_of(t)
                if curve is not None:
                    bag.fcurves.remove(curve)
                ad = anim.animation_data
                if ad is not None and action is None and ad.action is not None:
                    bpy.data.actions.remove(ad.action)
                if ad is not None and not had:
                    anim.animation_data_clear()
            raise Stop("error", "%s: %s" % (r.where, why))

    def _write(self, scene, rows, made, song, req, num, den, first, frames, audio) -> None:
        sc.put_back(scene)
        self._open_curves(rows, first)
        last = last_bake(scene)
        now = {tuple(r.target) for r in rows}
        for c in last.get("curves", []):                   # a lane baked before and gone since: its keys go, unless somebody changed them
            t = sc.Target(c["coll"], c["name"], c["path"], c["index"])
            if tuple(t) not in now:
                bag, curve = curve_of(t)
                if curve is not None and digest(curve) == c["digest"]:
                    bag.fcurves.remove(curve)
        fps_was = scene.render.fps / scene.render.fps_base
        others = any(a.users for a in bpy.data.actions)
        if set_fps(scene.render, num, den) and others and not last:
            self.notes.append("the scene went from %s to %s frames a second: animation that was here before plays at the new rate" % (core.number(fps_was), core.number(num / den)))
        scene.frame_start, scene.frame_end = first, first + frames - 1
        scene.use_preview_range = False
        curves = []
        for r, keys in zip(rows, made):
            access = sc.find(r.target)
            anim, path = sc.animated_id(access.id, r.target.path)
            bag, curve = curve_of(r.target)
            if len(curve.sampled_points):                  # it takes no keys: a new one in its place
                bag.fcurves.remove(curve)
                anim.keyframe_insert(path, index=r.target.index, frame=first, group="StruKture")
                curve = curve_of(r.target)[1]
            for m in list(curve.modifiers):
                curve.modifiers.remove(m)
            if anim.animation_data.nla_tracks:
                self.notes.append("%s has NLA strips: the bake plays on top of them" % r.where)
            fill(curve, keys if access.scale == 1.0 else [[k[0], k[1] * access.scale, k[2], (k[3][0], k[3][1] * access.scale), (k[4][0], k[4][1] * access.scale)] for k in keys])
            curve.mute = curve.lock = False
            curves.append({**r.target._asdict(), "digest": digest(curve)})
        self._strip(scene, audio, first)
        scene.sync_mode = "AUDIO_SYNC"
        if not scene.frame_start <= scene.frame_current <= scene.frame_end:
            scene.frame_set(scene.frame_start)
        else:
            scene.frame_set(scene.frame_current)
        scene.strukture.baked = json.dumps({
            "rev": int(last.get("rev", 0)) + 1, "song": {"id": song.get("id"), "name": song.get("name")}, "project": (self.rt.link.lanes or {}).get("project", {}).get("name") or "",
            "at": datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"), "lanesVersion": req.get("lanesVersion"), "first": first, "curves": curves})
        self.rt.undo_step("StruKture: BAKE %s" % (song.get("name") or ""))

    def _strip(self, scene, audio, first) -> None:
        """The song in the scene's sequencer, where the 3D view's timeline plays it. Only our own strip is replaced."""
        path = audio.pop("path", None)
        editor = scene.sequence_editor
        if editor is not None:
            for s in [s for s in editor.strips if s.name.startswith(STRIP) and s.type == "SOUND"]:
                sound = s.sound
                editor.strips.remove(s)
                if sound is not None and not sound.users:
                    bpy.data.sounds.remove(sound)
        if path is None:
            return
        try:
            editor = scene.sequence_editor or scene.sequence_editor_create()
            channel = 1 + max([s.channel for s in editor.strips] or [0])
            shown = bpy.path.relpath(str(path)) if bpy.data.filepath and Path(path).is_relative_to(Path(bpy.data.filepath).parent) else str(path)
            strip = editor.strips.new_sound(STRIP, shown, channel, first)
            strip.show_waveform = True
            audio["included"], audio["assetPath"] = True, str(path)
        except (RuntimeError, ValueError, OSError) as e:
            audio["why"] = "Blender did not take the song's audio: %s" % e
