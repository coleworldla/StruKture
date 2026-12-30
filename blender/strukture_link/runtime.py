# SPDX-License-Identifier: MIT
"""Blender's side of the link, on Blender's own thread: which lane drives what, TEST LIVE, the answers to StruKture's requests.
One timer runs `tick`; nothing here waits."""
from __future__ import annotations

import os
import time
import traceback
from pathlib import Path

import bpy
from bpy.app.handlers import persistent

from . import bake, core, link as link_module, scene as sc

LOST_HOLD_SEC = 10.0                      # a cable pulled out: the last pose holds this long before the values go back


class Row:
    """A lane and the value it drives. status: ok, no-keys, no-actor (its name points at nothing here), problem, unbound."""
    __slots__ = ("lane", "target", "lo", "hi", "range_from", "status", "note", "where", "kind", "units", "uid", "link")

    def __init__(self, lane):
        self.lane, self.target, self.lo, self.hi, self.range_from = lane, None, 0.0, 1.0, "default"
        self.status, self.note, self.where, self.kind, self.units, self.uid = "unbound", "", "", "float", "", ""
        self.link = None                     # the place in the scene's links of the one made here in Blender


class Runtime:
    def __init__(self):
        self.link = link_module.Link(self.about())
        self.rows: list = []
        self.by_id: dict = {}
        self.values: dict = {}               # lane id -> 0..1, now
        self.position = None
        self.applying = False
        self.scene_uid = None
        self.names, self.found, self.labels = None, {}, {}       # what lanes' names found, for as long as nothing is renamed
        self.dirty, self.next_audit = True, 0.0
        self.bindings_sig, self.bindings_rev, self.bindings_at = None, 0, 0.0
        self.pending: dict = {}              # ask id -> (what to do with the answer, deadline)
        self.job = self.job_run = None
        self.job_said = 0.0
        self.question = None                 # the `exists` answer of a bake asked from Blender: REPLACE?
        self.message = ("", "")              # (icon, text) of the last thing asked from Blender
        self.message_until = 0.0             # good news leaves the panel by itself
        self.last_report, self.undone = None, False              # the last bake, and whether this scene still has it
        self.left_at = None
        self.applied = 0
        self.applied_mono = self.applied_pos = self.applied_at = None
        self.ticks: list = []
        self.drawn = None
        self.redraw_at = 0.0
        self.render_on = False
        self.was_connected = False
        self.error_said = ""

    # ------------------------------------------------------------------------------------------ Blender's state
    @staticmethod
    def about() -> dict:
        file = bpy.data.filepath if hasattr(bpy.data, "filepath") else ""
        return {"engine": bpy.app.version_string, "project": Path(file).name if file else "not saved yet", "level": "Scene", "levelVersion": "1"}

    @staticmethod
    def scene():
        """The main window's: with a second window on another scene, `bpy.context` is now the one and now the other."""
        wins = bpy.context.window_manager.windows
        return wins[0].scene if len(wins) else getattr(bpy.context, "scene", None) or bpy.data.scenes[0]

    @staticmethod
    def render_runs() -> bool:
        return bpy.app.is_job_running("RENDER")

    def rendering(self) -> bool:
        return self.render_on or self.render_runs()

    @staticmethod
    def audio_folder() -> Path:
        if bpy.data.filepath:
            return Path(bpy.data.filepath).parent / "StruKture audio"
        return Path(bpy.utils.extension_path_user(__package__, path="audio", create=True)) if __package__.startswith("bl_ext.") else Path(bpy.app.tempdir) / "StruKture audio"

    @staticmethod
    def undo_step(message: str) -> None:
        wins = bpy.context.window_manager.windows
        if not len(wins):
            return
        with bpy.context.temp_override(window=wins[0]):
            bpy.ops.ed.undo_push(message=message)

    # ------------------------------------------------------------------------------------------ lanes and links
    def match(self, scene, body) -> list:
        """What each lane of a lanes body drives here: a link made in Blender first (by the lane, then by its name, so it holds
        across songs), then the lane's name, read as Thing \u203a Property [lo..hi]. A value follows one lane: the one linked to it
        here, else the first that is named after it."""
        lanes, song = (body or {}).get("lanes") or [], core.song_id(body)
        links = scene.strukture.links
        by_lane = {key: n for n, k in enumerate(links) for key in k.lane_ids.split()}
        known = [by_lane.get(core.lane_key(song, lane["id"])) for lane in lanes]
        by_name = {core.link_name(k.lane_name): n for n, k in enumerate(links) if n not in known}
        names = sc.names(scene)
        if names != self.names:
            self.names, self.found, self.labels = names, {}, {}
        cast, taken, rows, placed = None, {}, [], []
        for lane, n in zip(lanes, known):
            r = Row(lane)
            rows.append(r)
            name = str(lane.get("name") or "")
            said = core.parse_lane_name(name)
            r.link = by_name.get(core.link_name(name)) if n is None else n
            k = None if r.link is None else links[r.link]
            if k is not None and k.off:
                r.link, r.note = None, "unlinked here"
                continue
            try:
                if k is not None:
                    r.uid = k.uid
                    r.target = sc.Target(k.coll, k.id_name, k.path, k.index)
                    r.lo, r.hi, r.range_from = float("%.7g" % k.lo), float("%.7g" % k.hi), "explicit"
                elif said is not None:
                    hit = self.found.get(name)
                    if hit is None and name in self.found:
                        r.status, r.note = "no-actor", "%s is not in this file" % said[0]
                        continue
                    if hit is not None:
                        try:
                            sc.find(hit[0])
                        except sc.Gone:
                            hit = None       # its modifier or its node went: look again
                    if hit is None:
                        cast = cast or sc.Cast(scene)
                        hit = sc.find_named(cast, said[0], said[1], said[2])
                    if hit is None:
                        if cast.get(said[0]) is not None:
                            r.status, r.note = "problem", "%s has no %s" % (said[0], said[2])
                        else:
                            r.status, r.note = "no-actor", "%s is not in this file" % said[0]
                            self.found[name] = None
                        continue
                    self.found[name] = hit
                    r.target = hit[0]
                    if hit[1]:
                        r.note = "%s has %d values called %s: this is the first" % (said[0], hit[1] + 1, said[2])
                else:
                    continue
                a = sc.find(r.target, r.uid)
                r.uid, r.kind, r.units = sc.uid_of(a.id), a.kind, a.units
                if a.id.name != r.target.name:
                    r.target = r.target._replace(name=a.id.name)           # renamed since: the link follows
                if r.uid not in self.labels:
                    cast = cast or sc.Cast(scene)
                    self.labels[r.uid] = cast.label(a.id)
                group, prop = sc.parts_of(a.id, r.target.path, r.target.index, a)
                r.where = (" %s " % core.GT).join(p for p in (self.labels[r.uid], group, prop) if p)
                if said is not None and said[3] is not None:
                    r.lo, r.hi, r.range_from = said[3][0], said[3][1], "name"
                elif k is None:
                    (r.lo, r.hi), r.range_from = a.suggested(), "suggested"
                if sc.driven(a.id, r.target.path, r.target.index):
                    r.status, r.note = "problem", "a driver sets it"
                else:
                    placed.append(r)
            except sc.Gone as e:
                r.status, r.note = "no-actor" if sc.find_id(r.target.coll, r.target.name, r.uid) is None else "problem", str(e)
        for r in sorted(placed, key=lambda r: r.link is None):
            if r.target in taken:
                r.status, r.note = "problem", "%s drives it already" % taken[r.target]
            else:
                taken[r.target] = core.base_name(str(r.lane.get("name") or ""))
                r.status = "ok" if r.lane.get("keys") or core.constant_of(r.lane) is not None else "no-keys"
        return rows

    def rebuild(self, scene) -> None:
        self.dirty, self.next_audit = False, time.perf_counter() + 2.0
        body = self.link.lanes if self.link.connected else None
        self.rows = self.match(scene, body)
        self.by_id = {r.lane["id"]: r for r in self.rows}
        for r in self.rows:                  # what a link remembers: this song's lane, the thing's name now
            if r.link is None or r.target is None:
                continue
            k, key = scene.strukture.links[r.link], core.lane_key(core.song_id(body), r.lane["id"])
            if key not in k.lane_ids.split():
                k.lane_ids = " ".join((k.lane_ids.split() + [key])[-200:])
            if k.id_name != r.target.name:
                k.id_name = r.target.name
            if r.uid and k.uid != r.uid:
                k.uid = r.uid
        lanes = bpy.context.window_manager.strukture_lanes
        want = [(r.lane["id"], core.base_name(str(r.lane.get("name") or ""))) for r in self.rows]
        if [(x.lane_id, x.name) for x in lanes] != want:          # the names too: every song has a kt1
            lanes.clear()
            for lane_id, name in want:
                item = lanes.add()
                item.lane_id, item.name = lane_id, name
        report = self.last_report
        self.undone = bool(report and report.get("ok")) and (scene.name, str(bake.last_bake(scene).get("rev"))) != (report["assetPath"], report["revision"])
        self._tag_all()

    def key_of(self, lane_id: str) -> str:
        """The lane of the song that is here now, as a link knows it."""
        return core.lane_key(core.song_id(self.link.lanes), lane_id)

    def link_lane(self, scene, lane_id: str, lane_name: str, t: sc.Target, lo: float, hi: float) -> None:
        a = sc.find(t)
        self.unlink(scene, lane_id, lane_name, remember=False)
        links = scene.strukture.links
        for i in reversed(range(len(links))):              # one lane a value
            if (links[i].coll, links[i].id_name, links[i].path, links[i].index) == tuple(t):
                links.remove(i)
        k = links.add()
        k.lane_ids, k.lane_name, k.coll, k.id_name, k.path, k.index = self.key_of(lane_id), lane_name, t.coll, t.name, t.path, t.index
        k.lo, k.hi, k.uid = lo, hi, sc.uid_of(a.id)
        self.dirty = True

    def unlink(self, scene, lane_id: str, lane_name: str, remember: bool = True) -> None:
        """The lane drives nothing here any more - its name neither, which `remember` keeps as a link that is off."""
        links, key, name = scene.strukture.links, self.key_of(lane_id), core.link_name(lane_name)
        for i in reversed(range(len(links))):
            if key in links[i].lane_ids.split() or core.link_name(links[i].lane_name) == name:
                links.remove(i)
        if remember and core.parse_lane_name(lane_name) is not None:
            k = links.add()
            k.lane_ids, k.lane_name, k.off = key, lane_name, True
        sc.put_back(scene)
        self.dirty = True

    def row_of(self, t: sc.Target):
        return next((r for r in self.rows if r.target == t), None)

    # ------------------------------------------------------------------------------------------ asking StruKture
    def ask(self, what: str, then, **fields) -> None:
        self.message = ("", "")
        if not self.link.drives:
            self.message = ("ERROR", "not connected to StruKture" if not self.link.connected else "another Blender drives the panel: TAKE OVER first")
            return
        self.pending[self.link.ask(what, **fields)] = (then, time.perf_counter() + 30.0)

    def answered(self, m: dict) -> None:
        then = self.pending.pop(m.get("id"), None)
        if then is None:
            return
        if not m.get("ok"):
            self.message = ("ERROR", str(m.get("error") or m.get("code") or "StruKture refused"))
        elif then[0] is not None:
            then[0](m)

    def say(self, icon: str, text: str) -> None:
        self.message, self.message_until = (icon, text), time.perf_counter() + 8.0

    # ------------------------------------------------------------------------------------------ the timer
    def tick(self) -> float:
        now = time.perf_counter()
        scene = self.scene()
        self.ticks = [t for t in self.ticks if now - t < 1.0] + [now]
        if self.render_on and not self.render_runs():
            self.render_on = False           # a render that could not start says that it begins and never that it ends
        if scene.session_uid != self.scene_uid:
            self.scene_uid, self.dirty = scene.session_uid, True
            if sc.Lent.out:
                sc.put_back(scene)           # the scene shown before has its own values again
        self._inbox(scene, now)
        up = self.link.connected             # one answer for the whole tick: the thread may lose it at any moment
        if up != self.was_connected:
            self.was_connected, self.dirty = up, True
            self.bindings_sig, self.bindings_rev = None, 0
        if up:
            self.left_at = None
        elif self.left_at is None:           # the thread knows before its message is here
            self.left_at = now
        if self.dirty or (up and now >= self.next_audit):
            self.rebuild(scene)
        if self.message[0] == "CHECKMARK" and now > self.message_until:
            self.message = ("", "")
        self._play(scene, now)
        self._bindings(now)
        self._heartbeat(scene, now)
        self._work(now)
        for rid, (_, deadline) in list(self.pending.items()):
            if now > deadline:
                self.answered({"id": rid, "ok": False, "error": "StruKture did not answer"})
        moving = bool((self.link.transport or {}).get("playing")) and up
        if now >= self.redraw_at:
            self.redraw_at = now + (0.1 if moving or self.job else 0.25)
            self._redraw()
        return 1 / 60 if moving or self.applying or self.job else 0.05 if up else 0.25

    def _inbox(self, scene, now: float) -> None:
        while not self.link.inbox.empty():
            kind, m = self.link.inbox.get_nowait()
            if kind == "lanes" or kind == "role":
                self.dirty = True
            elif kind == "answer":
                self.answered(m)
            elif kind == "left":
                self.dirty, self.left_at = True, now - (LOST_HOLD_SEC if m.get("said") else 0)
                self._end_job("disconnected")
                self.pending.clear()
            elif kind == "inspectRequest":
                try:
                    body = sc.inspect(scene, str(m.get("filter") or ""), m.get("maxProperties"))
                    self.link.send({"v": 1, "type": "inspect", "id": m.get("id"), "ok": True, "project": self.about()["project"], "level": scene.name, "levelVersion": "1", **body})
                except Exception as e:
                    traceback.print_exc()
                    self.link.send({"v": 1, "type": "inspect", "id": m.get("id"), "ok": False, "code": "error", "message": str(e), "actors": []})
            elif kind == "bakeRequest":
                self._start_bake(m)
            elif kind == "bakeCancel":
                mine = self.job is not None and m.get("bake") == self.job.req.get("id")
                self.link.send({"v": 1, "type": "ack", "id": m.get("id"), "ok": mine, "error": "" if mine else "that bake is over"})
                if mine:
                    self._end_job("cancelled", "stopped before anything changed")
            elif kind == "openAsset":
                self.link.send({"v": 1, "type": "ack", "id": m.get("id"), "ok": False, "error": "the bake is in Blender's own timeline"})

    def _play(self, scene, now: float) -> None:
        """TEST LIVE: every linked value follows; off, every one goes back."""
        k, up = self.link, self.was_connected
        tr, body, moods, in_step, self.position = k.now()
        live = bool(tr and tr.get("live"))
        if in_step and self.position is not None:
            self.values = {r.lane["id"]: core.lane_value(r.lane, body, moods, self.position) for r in self.rows}
        elif not up:
            self.values = {}
        if up and tr is None and not self.rendering():
            return                            # just connected, or lost since this tick began: the next one knows, the pose holds
        if not live or self.rendering():
            lost = not up and self.left_at is not None and now - self.left_at < LOST_HOLD_SEC and k.settings["on"]
            if sc.Lent.out and not (lost and not self.rendering()):
                sc.put_back(scene)
                self._tag_all()
            if not lost:
                self.applying = False
            return
        self.applying = True
        if tr.get("stale") or not in_step or self.position is None:
            return                            # hold the last pose
        n = 0
        with sc.Lent.lock:
            for r in self.rows if not self.render_on else ():
                if r.status != "ok":
                    continue
                v = self.values.get(r.lane["id"])
                if v is None:
                    continue
                try:
                    a = sc.find(r.target)
                    sc.hold(r.target, a)
                    a.set_value(r.lo + v * (r.hi - r.lo))
                    n += 1
                except (sc.Gone, AttributeError, TypeError, ValueError, ReferenceError) as e:
                    r.status, r.note, self.dirty = "problem", str(e), True
        self.applied, self.applied_mono, self.applied_pos, self.applied_at = n, k.mono(), self.position, now

    def _bindings(self, now: float) -> None:
        """What each lane drives, for StruKture's panel: when it changes, half a second apart at most."""
        k = self.link
        if not k.drives or now - self.bindings_at < 0.5:
            return
        sig = (k.lanes_version, tuple((r.lane["id"], r.where, r.lo, r.hi, r.range_from, r.status, r.note) for r in self.rows))
        if sig == self.bindings_sig:
            return
        self.bindings_sig, self.bindings_at = sig, now
        self.bindings_rev += 1
        rows = []
        for r in self.rows[:5000]:
            v = self.values.get(r.lane["id"])
            parts = r.where.split(" %s " % core.GT)
            rows.append({"laneId": r.lane["id"], "lane": r.lane.get("name"), "target": r.where, "actor": parts[0], "component": parts[1] if len(parts) > 2 else None,
                         "property": parts[-1] if r.where else "", "lo": r.lo, "hi": r.hi, "rangeFrom": r.range_from, "integer": r.kind == "int", "groupId": None,
                         "status": r.status, "value": r.lo + v * (r.hi - r.lo) if v is not None and r.target is not None else None, "note": r.note})
        k.send({"v": 1, "type": "bindings", "rev": self.bindings_rev, "song": core.song_id(k.lanes), "lanesVersion": k.lanes_version, "rows": rows})

    def _heartbeat(self, scene, now: float) -> None:
        k = self.link
        k.about = dict(self.about(), level=scene.name)
        live = bool(k.connected and (k.transport or {}).get("live"))
        # a pass that found nothing to change is a pass too: only a Blender whose timer stands still falls behind
        ago = None if self.applied_at is None else round((now - self.applied_at) * 1000, 1)
        k.heartbeat = {"live": self.applying and live, "applied": self.applied if self.applying else 0, "missing": [r.lane["id"] for r in self.rows if r.status == "no-actor"][:200],
                       "problems": sum(1 for r in self.rows if r.status == "problem"), "appliedMonoSec": self.applied_mono, "appliedPositionSec": self.applied_pos,
                       "appliedAgoMs": ago, "fps": len(self.ticks), "bindingsRev": self.bindings_rev}

    # ------------------------------------------------------------------------------------------ BAKE
    def _start_bake(self, m: dict) -> None:
        if self.job is not None:
            self.link.send({"v": 1, "type": "bakeReport", "id": m.get("id"), "ok": False, "code": "busy", "message": "another bake is running in Blender"})
            return
        if self.rendering():
            self.link.send({"v": 1, "type": "bakeReport", "id": m.get("id"), "ok": False, "code": "busy", "message": "Blender is rendering: bake again when it is done"})
            return
        self.question, self.last_report = None, None
        self.job = bake.Bake(self, m)
        self.job_run, self.job_said = self.job.run(), 0.0

    def _work(self, now: float) -> None:
        """A slice of the bake: 30 ms, then Blender's window has its turn."""
        if self.job is None:
            return
        if now - self.job_said >= 0.5:
            self.job_said = now
            self.link.send({"v": 1, "type": "bakeProgress", "id": self.job.req.get("id"), "progress": round(self.job.progress, 3), "stage": self.job.stage})
        end = time.perf_counter() + 0.03
        try:
            while time.perf_counter() < end:
                next(self.job_run)
                if self.job.progress < 0.5:                  # waiting for the network: no need to spin
                    break
        except StopIteration as done:
            self._report(done.value)
        except bake.Stop as e:
            self._report({"ok": False, "code": e.code, "message": e.message, "assetPath": self.scene().name, "existing": e.existing})
        except Exception as e:
            traceback.print_exc()
            self._report({"ok": False, "code": "error", "message": "%s: %s" % (type(e).__name__, e)})

    def _report(self, fields: dict) -> None:
        job, self.job, self.job_run = self.job, None, None
        job.close()
        self.link.send({"v": 1, "type": "bakeReport", "id": job.req.get("id"), **fields})
        self.last_report, self.dirty = dict(fields, song=(job.req.get("song") or {}).get("name") or ""), True
        if fields.get("code") == "exists":
            self.question = fields.get("message")
        self._tag_all()

    def _end_job(self, code: str, message: str = "") -> None:
        if self.job is not None:
            self.job_run.close()
            self._report({"ok": False, "code": code, "message": message or code})

    # ------------------------------------------------------------------------------------------ the window
    def shown(self):
        """What the panel would show now, to redraw it only when that changed."""
        k = self.link
        pos = self.position
        return (k.state, k.text, k.role, None if pos is None else round(pos, 1), k.lanes_version, k.moods_version, bool((k.transport or {}).get("live")), len(k.events),
                self.message, self.question, self.job and (self.job.stage, round(self.job.progress, 2)), id(self.last_report), len(self.pending),
                tuple(None if v is None else round(v, 3) for v in self.values.values()))

    def _redraw(self) -> None:
        s = self.shown()
        if s != self.drawn:
            self.drawn = s
            self._tag_all()

    @staticmethod
    def _tag_all() -> None:
        for win in bpy.context.window_manager.windows:
            for area in win.screen.areas:
                if area.type == "VIEW_3D":
                    for region in area.regions:
                        if region.type == "UI":
                            region.tag_redraw()


RT: Runtime | None = None


def tick():
    if RT is None:
        return None
    try:
        return RT.tick()
    except Exception as e:
        text = traceback.format_exc()
        if text != RT.error_said:            # once, not sixty times a second
            RT.error_said = text
            print(text)
            RT.link.say("error", "%s: %s" % (type(e).__name__, e))
        return 0.5


# ---------------------------------------------------------------------------------------------- Blender's own events
@persistent
def on_save(*_):
    """The file gets the scene's own values, never the ones TEST LIVE is playing. The next tick plays on."""
    sc.put_back(Runtime.scene())


@persistent
def on_undo_pre(*_):
    if RT is not None:
        RT._end_job("cancelled", "an undo in Blender stopped it")


@persistent
def on_undo(*_):
    """Values and their records are both those of the step gone back to: what is on record has to be read again."""
    sc.Lent.known.clear()
    sc.Lent.out = True
    if RT is not None:
        RT.dirty = True


@persistent
def on_load_pre(*_):
    if RT is not None:
        RT._end_job("cancelled", "another file was opened in Blender")
        RT.rows, RT.by_id, RT.values, RT.names = [], {}, {}, None


@persistent
def on_load(*_):
    """A file saved while TEST LIVE played (Blender's autosave, after a crash) opens with its own values."""
    sc.put_back(Runtime.scene())
    on_undo()


@persistent
def on_render(*_):
    if RT is not None:
        RT.render_on = True
    on_save()


@persistent
def on_render_end(*_):
    if RT is not None:
        RT.render_on = False


@persistent
def on_exit(*_):
    stop()


HANDLERS = {"save_pre": on_save, "undo_pre": on_undo_pre, "redo_pre": on_undo_pre, "undo_post": on_undo, "redo_post": on_undo, "load_pre": on_load_pre, "load_post": on_load,
            "render_init": on_render, "render_complete": on_render_end, "render_cancel": on_render_end, "exit_pre": on_exit}


def start(settings: dict) -> None:
    global RT
    RT = Runtime()
    sc.Lent.out = True                       # the file that is open may have been rescued from a crash: the first tick looks
    for name, fn in HANDLERS.items():
        getattr(bpy.app.handlers, name).append(fn)
    RT.link.configure(**settings)
    if not bpy.app.background or os.environ.get("STRUKTURE_LINK_IN_BACKGROUND"):       # a render farm's Blender is nobody's panel
        RT.link.start()
    bpy.app.timers.register(tick, first_interval=0.1, persistent=True)


def stop() -> None:
    global RT
    if RT is None:
        return
    rt, RT = RT, None
    if bpy.app.timers.is_registered(tick):
        bpy.app.timers.unregister(tick)
    for name, fn in HANDLERS.items():
        handlers = getattr(bpy.app.handlers, name)
        if fn in handlers:
            handlers.remove(fn)
    rt._end_job("cancelled", "the add-on was switched off")
    rt.link.stop()
    sc.put_back(Runtime.scene())
