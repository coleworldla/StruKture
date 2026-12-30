# SPDX-License-Identifier: MIT
"""The StruKture tab in the 3D view's sidebar, the right-click menu on every value, and what their buttons do."""
import bpy
from bpy.props import BoolProperty, CollectionProperty, EnumProperty, FloatProperty, IntProperty, PointerProperty, StringProperty
from bpy.types import AddonPreferences, Operator, Panel, PropertyGroup, UIList

from . import core, link as link_module, runtime, scene as sc

TAB = "StruKture"
LIST_ROWS = 6
STATUS_ICON = {"ok": "RADIOBUT_ON", "no-keys": "RADIOBUT_OFF", "no-actor": "UNLINKED", "problem": "ERROR", "unbound": "RADIOBUT_OFF"}


def rt():
    return runtime.RT


def prefs(context=None):
    return (context or bpy.context).preferences.addons[__package__].preferences


# ---------------------------------------------------------------------------------------------- what is kept
def _range_changed(self, context) -> None:
    if rt() is not None:
        rt().dirty = True


class StruktureLaneLink(PropertyGroup):
    """One lane's link, in the .blend: which lanes (every song's that matched, core.lane_key), which value, over which range."""
    lane_ids: StringProperty()
    lane_name: StringProperty()
    coll: StringProperty()
    id_name: StringProperty()
    path: StringProperty()
    index: IntProperty(default=-1)
    uid: StringProperty()
    lo: FloatProperty(name="At 0", description="The value while the lane is at 0", update=_range_changed)
    hi: FloatProperty(name="At 1", description="The value while the lane is at 1", default=1.0, update=_range_changed)
    off: BoolProperty()


class StruktureScene(PropertyGroup):
    links: CollectionProperty(type=StruktureLaneLink)
    baked: StringProperty()


class StruktureLaneItem(PropertyGroup):
    lane_id: StringProperty()


def _settings_changed(self, context) -> None:
    if rt() is not None:
        rt().link.configure(**self.settings())


class StrukturePreferences(AddonPreferences):
    bl_idname = __package__

    on: BoolProperty(name="Connect to StruKture", description="Find StruKture's BLENDER BRIDGE and stay connected to it", default=True, update=_settings_changed)
    token: StringProperty(name="Bridge token", description="Only for a StruKture on another computer: StruKture \u203a Settings \u203a BLENDER BRIDGE shows it. On this computer Blender finds it by itself",
                          subtype="PASSWORD", update=_settings_changed)
    host: StringProperty(name="Address", description="That computer's address. Leave it empty: Blender finds the StruKture with this token on the network", update=_settings_changed)
    port: IntProperty(name="Port", default=link_module.DEFAULT_PORT, min=1, max=65535, update=_settings_changed)

    def settings(self) -> dict:
        return {"on": self.on, "token": self.token, "host": self.host, "port": self.port}

    def draw(self, context):
        draw_connection(self.layout, self)


def draw_connection(layout, p) -> None:
    layout.prop(p, "on")
    col = layout.column()
    col.active = p.on
    col.label(text="StruKture on another computer:")
    for name, text in (("token", "Bridge token"), ("host", "Address and port")):       # above its field: beside it the sidebar cuts it off
        part = col.column(align=True)
        part.active = p.on and (name == "token" or bool(p.token))
        part.label(text=text)
        row = part.row(align=True)
        row.prop(p, name, text="")
        if name == "host":
            row.prop(p, "port", text="")


# ---------------------------------------------------------------------------------------------- the panel
class StrukturePanel:
    bl_space_type = "VIEW_3D"
    bl_region_type = "UI"
    bl_category = TAB


def shown(r, v) -> str:
    """'0.62 → 186 W'"""
    if v is None:
        return "\u2014"
    if r.target is None:
        return "%.2f" % v
    real = r.lo + v * (r.hi - r.lo)
    text = ("on" if real >= 0.5 else "off") if r.kind == "bool" else str(int(real + 0.5 if real >= 0 else real - 0.5)) if r.kind == "int" else "%.4g" % real
    unit = r.units if r.units == "\u00b0" else " " + r.units if r.units else ""
    return "%.2f \u2192 %s%s" % (v, text, unit)


class STRUKTURE_PT_main(StrukturePanel, Panel):
    bl_label = "StruKture"

    def draw_header_preset(self, context):
        k = rt().link if rt() else None
        if k is not None:
            self.layout.label(text="CONNECTED" if k.connected else "OFF" if k.state == "off" else "NOT CONNECTED",
                              icon="LINKED" if k.connected else "UNLINKED")

    def draw(self, context):
        layout, r = self.layout, rt()
        if r is None:
            layout.label(text="Switch the add-on off and on again", icon="ERROR")
            return
        k = r.link
        if not k.connected:
            wrapped(layout, k.text if k.state != "off" else "switched off", "ERROR" if k.state == "refused" else "INFO")
            if k.state == "off":
                layout.operator("strukture.connect", text="CONNECT", icon="LINKED").on = True
            return
        if k.role != "primary":
            box = layout.box()
            box.label(text="Another Blender drives the panel", icon="INFO")
            box.operator("strukture.take_over")
        body, tr = k.lanes or {}, k.transport or {}
        song = tr.get("song") or {}
        pos = r.position
        col = layout.column(align=True)
        if not song:
            col.label(text="No song open in StruKture", icon="SOUND")
        else:
            self.draw_song(col, body, tr, song, pos)
        live = bool(tr.get("live"))
        row = layout.row(align=True)
        row.scale_y = 1.3
        row.operator("strukture.live", text="TEST LIVE on" if live else "TEST LIVE", icon="PAUSE" if live else "PLAY", depress=live)
        busy = row.row(align=True)
        busy.enabled = r.job is None and bool(song)
        busy.operator("strukture.bake", text="BAKE", icon="KEYTYPE_KEYFRAME_VEC").replace = False
        if live and r.applying:
            n = sum(1 for x in r.rows if x.status == "ok")
            wrapped(layout, "%d value%s follow%s StruKture; off puts %s back" % ((1, "", "s", "it") if n == 1 else (n, "s", "", "them")), "REC")
        self.draw_bake(layout, r)

    @staticmethod
    def draw_song(col, body, tr, song, pos):
        info = body.get("song") or {}
        same = info.get("id") == song.get("id")
        row = col.row()
        row.label(text=song.get("name") or "", icon="PLAY" if tr.get("playing") else "PAUSE")
        if pos is None:
            return
        right = row.row()
        right.alignment = "RIGHT"
        if same:
            right.label(text=core.song_timecode(body, pos))
        dur = tr.get("durationSec")
        text = "%d:%04.1f" % (int(pos // 60), pos % 60)
        if isinstance(dur, (int, float)) and dur > 0:
            col.progress(factor=min(1.0, pos / dur), type="BAR", text="%s of %d:%02d" % (text, dur // 60, dur % 60))
        else:
            col.label(text=text)
        beat_dur = info.get("beatDur") if same else None
        if isinstance(beat_dur, (int, float)) and beat_dur > 0:
            tempo = info.get("tempoMap") or []
            bpm = next((t["bpm"] for t in reversed(tempo) if t["start"] <= pos), tempo[0]["bpm"] if tempo else 60 / beat_dur)
            beat = max(0.0, core.beat_at(pos, beat_dur, info.get("tempoMap")))
            row = col.row()
            row.label(text="%s BPM" % ("%.2f" % bpm).rstrip("0").rstrip("."))
            row.label(text="bar %d, beat %d" % (beat // 4 + 1, beat % 4 + 1))
        if tr.get("stale"):
            col.label(text="StruKture's window does not answer: holding", icon="ERROR")

    @staticmethod
    def draw_bake(layout, r):
        if r.job is not None:
            layout.progress(factor=r.job.progress, type="BAR", text="BAKE: %s" % r.job.stage)
        elif r.pending:
            layout.label(text="waiting for StruKture", icon="SORTTIME")
        elif r.question:
            box = layout.box()
            wrapped(box, r.question, "QUESTION")
            row = box.row(align=True)
            row.operator("strukture.bake", text="REPLACE").replace = True
            row.operator("strukture.dismiss", text="KEEP")
        elif r.message[1]:
            wrapped(layout, r.message[1], r.message[0])
        elif r.last_report is not None and not r.undone:
            b = r.last_report
            if b.get("ok"):
                wrapped(layout, "Baked %s: %d lane%s, %d frames%s. Save the file to keep it" % (
                    b["song"], len(b["lanes"]), "" if len(b["lanes"]) == 1 else "s", b["frames"], ", with its audio" if b["audio"]["included"] else ""), "CHECKMARK" if b["selfCheck"]["passed"] else "INFO")
                off = [l for l in b["lanes"] if l["selfCheck"] != "ok"]
                if off:
                    wrapped(layout, "Not exact: %s is up to %.2g%% of its range beside StruKture%s" % (
                        off[0]["target"], 100 * off[0]["maxError"], "" if len(off) == 1 else ", and %d more" % (len(off) - 1)), "ERROR")
                if b["audio"]["why"]:
                    wrapped(layout, "No audio: %s" % b["audio"]["why"], "ERROR")
                for note in b["notes"]:
                    wrapped(layout, note, "INFO")
            else:
                wrapped(layout, "Not baked: %s" % b.get("message"), "ERROR")


def sidebar_width() -> float:
    """in Blender's own units, whatever its Resolution Scale"""
    return (bpy.context.region.width if bpy.context.region else 260) / bpy.context.preferences.system.ui_scale


def wrapped(layout, text: str, icon: str = "NONE") -> None:
    """A sentence over as many lines as the sidebar is wide."""
    width = max(20, int(sidebar_width() / 7.0) - 6)
    col, line = layout.column(align=True), ""
    lines = []
    for word in str(text).split():
        if line and len(line) + 1 + len(word) > width:
            lines.append(line)
            line = word
        else:
            line = (line + " " + word).strip()
    lines.append(line)
    for i, one in enumerate(lines):
        col.label(text=one, icon=icon if i == 0 else "BLANK1")


class STRUKTURE_UL_lanes(UIList):
    def draw_item(self, context, layout, data, item, icon, active_data, active_property, index=0, flt_flag=0):
        r = rt().by_id.get(item.lane_id) if rt() else None
        if r is None:
            layout.label(text=item.name)
            return
        v = rt().values.get(item.lane_id)
        split = layout.split(factor=0.57)
        name = split.row()
        name.active = r.status == "ok"
        room = (sidebar_width() - (75 if len(rt().rows) > LIST_ROWS else 55)) * 0.57 - 32      # less the scroll bar, the icon
        name.label(text=core.shortened(item.name, int(room / 6.6)), icon=STATUS_ICON.get(r.status, "DOT"))
        if r.lane.get("keys") or v is not None:
            split.progress(factor=min(1.0, max(0.0, v or 0.0)), type="BAR", text=shown(r, v))
        else:
            split.label(text="no keys")


class STRUKTURE_PT_lanes(StrukturePanel, Panel):
    bl_label = "Lanes"
    bl_parent_id = "STRUKTURE_PT_main"

    @classmethod
    def poll(cls, context):
        return rt() is not None and rt().link.connected

    def draw_header_preset(self, context):
        rows = rt().rows
        self.layout.label(text="%d of %d linked" % (sum(1 for r in rows if r.target is not None and r.status in ("ok", "no-keys")), len(rows)))

    def draw(self, context):
        layout, wm, r = self.layout, context.window_manager, rt()
        if not r.rows:
            wrapped(layout, "This song has no lanes yet. Right-click a value in Blender and choose New StruKture lane, or draw one in KEYFRAMES", "INFO")
            return
        layout.template_list("STRUKTURE_UL_lanes", "", wm, "strukture_lanes", wm, "strukture_lane", rows=LIST_ROWS)
        item = wm.strukture_lanes[wm.strukture_lane] if 0 <= wm.strukture_lane < len(wm.strukture_lanes) else None
        row = r.by_id.get(item.lane_id) if item else None
        if row is None:
            return
        box = layout.box()
        if row.target is None:
            wrapped(box, row.note or "not linked to anything in Blender", "UNLINKED")
        else:
            wrapped(box, row.where, "LINKED")
            if row.note:
                wrapped(box, row.note, "ERROR" if row.status == "problem" else "INFO")
            links = r.scene().strukture.links
            mine = links[row.link] if row.link is not None and row.link < len(links) else None
            if row.range_from == "explicit" and mine is not None:
                ends = box.row(align=True)
                ends.prop(mine, "lo")
                ends.prop(mine, "hi")
            else:
                box.label(text="0 is %s, 1 is %s%s" % (core.number(row.lo), core.number(row.hi), ", from the lane's name" if row.range_from == "name" else ""))
        buttons = box.row(align=True)
        buttons.operator("strukture.link_selected", text="LINK TO SELECTED", icon="VIEWZOOM")
        if row.target is not None:
            buttons.operator("strukture.select", text="", icon="RESTRICT_SELECT_OFF")
            buttons.operator("strukture.unlink", text="", icon="UNLINKED")


class STRUKTURE_PT_moods(StrukturePanel, Panel):
    bl_label = "Moods"
    bl_parent_id = "STRUKTURE_PT_main"
    bl_options = {"DEFAULT_CLOSED"}

    @classmethod
    def poll(cls, context):
        return rt() is not None and rt().link.connected and bool(rt().link.moods)

    def draw(self, context):
        for m in rt().link.moods:
            w = float(m.get("weight") or 0)
            self.layout.progress(factor=min(1.0, max(0.0, w)), type="BAR", text="%s %d%%" % (m.get("name") or "", round(w * 100)))


class STRUKTURE_PT_connection(StrukturePanel, Panel):
    bl_label = "Connection"
    bl_parent_id = "STRUKTURE_PT_main"
    bl_options = {"DEFAULT_CLOSED"}

    def draw(self, context):
        layout, r = self.layout, rt()
        if r is None:
            return
        k = r.link
        if k.connected:
            col = layout.column(align=True)
            col.label(text="%s, %s:%d" % ((k.welcome or {}).get("host") or "StruKture", *k.where))
            if k.rtt is not None:
                col.label(text="clock: %.1f ms there and back" % (k.rtt * 1000))
            col.label(text="lanes %s, moods %s" % (k.lanes_version or "\u2014", k.moods_version or "\u2014"))
        draw_connection(layout, prefs(context))
        for _, level, text in k.events[-6:]:
            wrapped(layout, text, "ERROR" if level in ("warn", "error") else "DOT")


# ---------------------------------------------------------------------------------------------- buttons
# While the mouse rests on a button Blender keeps the properties it was first drawn with. So a button whose meaning changes
# under the mouse (TEST LIVE on, then off) carries none: it reads what is true when it is pressed.
def picked(context) -> str:
    """The id of the lane picked under Lanes."""
    wm = context.window_manager
    return wm.strukture_lanes[wm.strukture_lane].lane_id if 0 <= wm.strukture_lane < len(wm.strukture_lanes) else ""


class STRUKTURE_OT_connect(Operator):
    bl_idname = "strukture.connect"
    bl_label = "Connect to StruKture"
    bl_description = "Find StruKture's BLENDER BRIDGE and stay connected to it"
    on: BoolProperty(default=True, options={"SKIP_SAVE"})

    def execute(self, context):
        prefs(context).on = self.on
        return {"FINISHED"}


class STRUKTURE_OT_take_over(Operator):
    bl_idname = "strukture.take_over"
    bl_label = "TAKE OVER"
    bl_description = "This Blender drives StruKture's BLENDER BRIDGE panel: its links, TEST LIVE and BAKE"

    def execute(self, context):
        rt().link.take_panel()
        return {"FINISHED"}


class STRUKTURE_OT_live(Operator):
    bl_idname = "strukture.live"
    bl_label = "TEST LIVE"
    bl_description = "Every linked value follows StruKture: play, seek, loops and edits. Off puts every value back as it was"
    on: BoolProperty(options={"SKIP_SAVE"})

    def execute(self, context):
        live = bool((rt().link.transport or {}).get("live"))
        rt().ask("live", None, on=self.on if self.properties.is_property_set("on") else not live)
        return {"FINISHED"}


class STRUKTURE_OT_bake(Operator):
    bl_idname = "strukture.bake"
    bl_label = "BAKE"
    bl_description = "Write the song's lanes as keyframes, put its audio in the sequencer and set the timeline to it. One undo takes it back; the file is not saved"
    replace: BoolProperty(options={"SKIP_SAVE"})

    def execute(self, context):
        r = rt()
        r.question, r.last_report = None, None
        r.ask("bake", None, replace=self.replace)
        return {"FINISHED"}


class STRUKTURE_OT_dismiss(Operator):
    bl_idname = "strukture.dismiss"
    bl_label = "KEEP"
    bl_description = "Leave the keyframes as they are"

    def execute(self, context):
        rt().question, rt().last_report = None, None
        return {"FINISHED"}


class TargetProps:
    """The value a menu entry is about, carried by name: a menu may be used long after it was drawn."""
    coll: StringProperty(options={"HIDDEN", "SKIP_SAVE"})
    id_name: StringProperty(options={"HIDDEN", "SKIP_SAVE"})
    path: StringProperty(options={"HIDDEN", "SKIP_SAVE"})
    index: IntProperty(default=-1, options={"HIDDEN", "SKIP_SAVE"})

    def target(self) -> sc.Target:
        return sc.Target(self.coll, self.id_name, self.path, self.index)

    @staticmethod
    def give(op, t: sc.Target):
        op.coll, op.id_name, op.path, op.index = t
        return op


class STRUKTURE_OT_new_lane(TargetProps, Operator):
    """Make a lane for this value in StruKture's song, and link the two"""
    bl_idname = "strukture.new_lane"
    bl_label = "New StruKture lane"
    name: StringProperty(name="Lane")
    lo: FloatProperty(name="At 0", description="The value while the lane is at 0", precision=3)
    hi: FloatProperty(name="At 1", description="The value while the lane is at 1", precision=3)

    def invoke(self, context, event):
        try:
            t = self.target()
            a = sc.find(t)
            group, prop = sc.parts_of(a.id, t.path, t.index, a)
            self.name = core.base_name(core.lane_name(sc.Cast(context.scene).label(a.id), group, prop, 0, 1))
            self.lo, self.hi = a.suggested()
        except sc.Gone as e:
            self.report({"ERROR"}, str(e))
            return {"CANCELLED"}
        return context.window_manager.invoke_props_dialog(self, width=360)

    def draw(self, context):
        col = self.layout.column()
        col.prop(self, "name")
        row = col.row(align=True)
        row.prop(self, "lo")
        row.prop(self, "hi")

    def execute(self, context):
        r, t = rt(), self.target()
        lo, hi = float("%.6g" % self.lo), float("%.6g" % self.hi)
        try:
            now = sc.find(t).value()
        except sc.Gone as e:
            self.report({"ERROR"}, str(e))
            return {"CANCELLED"}
        name = "%s [%s..%s]" % (" ".join(self.name.replace("[", " ").replace("]", " ").split()) or t.name, core.number(lo), core.number(hi))
        value = min(1.0, max(0.0, (now - lo) / (hi - lo))) if hi != lo else 0.0

        def made(m):
            for lane in m.get("lanes") or []:
                try:
                    r.link_lane(r.scene(), str(lane.get("id")), str(lane.get("name")), t, lo, hi)
                    r.undo_step("StruKture: new lane")
                    r.say("CHECKMARK", "New lane: %s" % core.base_name(str(lane.get("name"))))
                except sc.Gone as e:
                    r.message = ("ERROR", str(e))
        r.ask("createLanes", made, lanes=[{"name": name, "value": value}])
        if r.message[1]:
            self.report({"ERROR"}, r.message[1])
            return {"CANCELLED"}
        return {"FINISHED"}


_lane_items: list = []                     # Blender keeps no copy of an enum's texts: somebody has to


def lane_items(self, context):
    _lane_items.clear()
    for r in rt().rows if rt() else []:
        name = core.base_name(str(r.lane.get("name") or ""))
        _lane_items.append((r.lane["id"], name if r.target is None else "%s  (linked)" % name if r.where == name else "%s  \u2192 %s" % (name, r.where), ""))
    return _lane_items or [("", "no lanes", "")]


def link_now(op, context, lane_id: str, target: sc.Target) -> set:
    row = rt().by_id.get(lane_id) if rt() else None
    if row is None:
        op.report({"ERROR"}, "that lane is not in StruKture's song any more")
        return {"CANCELLED"}
    try:
        lo, hi = sc.find(target).suggested()
        rt().link_lane(rt().scene(), lane_id, str(row.lane.get("name") or ""), target, lo, hi)
    except sc.Gone as e:
        op.report({"ERROR"}, str(e))
        return {"CANCELLED"}
    return {"FINISHED"}


class STRUKTURE_OT_link_lane(TargetProps, Operator):
    """Link this value to a lane StruKture already has"""
    bl_idname = "strukture.link_lane"
    bl_label = "Link to a StruKture lane"
    bl_options = {"REGISTER", "UNDO", "INTERNAL"}
    bl_property = "lane"
    lane: EnumProperty(name="Lane", items=lane_items)
    lane_id: StringProperty(options={"HIDDEN", "SKIP_SAVE"})

    def invoke(self, context, event):
        if self.lane_id:
            return self.execute(context)
        context.window_manager.invoke_search_popup(self)
        return {"RUNNING_MODAL"}

    def execute(self, context):
        return link_now(self, context, self.lane_id or self.lane, self.target())


_selected: list = []                       # (target, what the search shows): read once when it opens, since a material alone has some fifty


class STRUKTURE_OT_link_selected(Operator):
    """Link this lane to a value of the selected object: search its transform, its data, modifiers and materials"""
    bl_idname = "strukture.link_selected"
    bl_label = "Link to a value of the selected object"
    bl_options = {"REGISTER", "UNDO", "INTERNAL"}
    bl_property = "value"
    value: EnumProperty(name="Value", items=lambda self, context: [(str(i), text, "") for i, (_, text) in enumerate(_selected)] or [("", "nothing", "")])
    lane_id: StringProperty(options={"HIDDEN", "SKIP_SAVE"})

    @classmethod
    def poll(cls, context):
        cls.poll_message_set("Select an object first")
        return context.active_object is not None

    def invoke(self, context, event):
        _selected.clear()
        ob = context.active_object
        materials = [s.material for s in ob.material_slots if s.material is not None and s.material.library is None]
        for idb in (*sc.data_parts(ob), *dict.fromkeys(materials)):
            for path, index in sc.values_of(idb):
                try:
                    group, prop = sc.parts_of(idb, path, index)
                except (sc.Gone, AttributeError, TypeError):
                    continue
                t = sc.Target(sc.collection_of(idb), idb.name, path, index)
                text = " \u203a ".join(p for p in (idb.name if isinstance(idb, bpy.types.Material) else "", group, prop) if p)
                _selected.append((t, text + ("  (linked)" if rt().row_of(t) is not None else "")))
        context.window_manager.invoke_search_popup(self)
        return {"RUNNING_MODAL"}

    def execute(self, context):
        if not self.value.isdigit() or int(self.value) >= len(_selected):
            return {"CANCELLED"}
        return link_now(self, context, self.lane_id or picked(context), _selected[int(self.value)][0])


class STRUKTURE_OT_unlink(Operator):
    """The lane drives this value no more. Its keys stay in StruKture"""
    bl_idname = "strukture.unlink"
    bl_label = "Unlink from StruKture"
    bl_options = {"REGISTER", "UNDO", "INTERNAL"}
    lane_id: StringProperty(options={"HIDDEN", "SKIP_SAVE"})

    def execute(self, context):
        row = rt().by_id.get(self.lane_id or picked(context))
        if row is None:
            return {"CANCELLED"}
        rt().unlink(rt().scene(), row.lane["id"], str(row.lane.get("name") or ""))
        return {"FINISHED"}


class STRUKTURE_OT_select(Operator):
    """Select what this lane drives"""
    bl_idname = "strukture.select"
    bl_label = "Select in Blender"
    bl_options = {"REGISTER", "UNDO", "INTERNAL"}
    lane_id: StringProperty(options={"HIDDEN", "SKIP_SAVE"})

    def execute(self, context):
        row = rt().by_id.get(self.lane_id or picked(context))
        idb = sc.find_id(row.target.coll, row.target.name, row.uid) if row and row.target else None
        if isinstance(idb, bpy.types.Material):
            ob = next((o for o in context.view_layer.objects if any(s.material == idb for s in o.material_slots)), None)
        else:
            ob = idb if isinstance(idb, bpy.types.Object) else sc.user_of(idb)
        if ob is None or ob.name not in context.view_layer.objects:
            self.report({"INFO"}, "it is not an object in this view")
            return {"CANCELLED"}
        for o in context.selected_objects:
            o.select_set(False)
        ob.select_set(True)
        context.view_layer.objects.active = ob
        return {"FINISHED"}


# ---------------------------------------------------------------------------------------------- menus
def draw_button_menu(self, context):
    """Added to the menu a right-click on any value opens."""
    prop = getattr(context, "property", None)
    r = rt()
    if not prop or r is None:
        return
    idb, path, index = prop
    layout = self.layout
    try:
        t = sc.target_of(idb, path, index)
    except (sc.Gone, AttributeError, TypeError, ValueError):
        return                               # not something a lane can drive
    layout.separator()
    row = r.row_of(t)
    if not r.link.connected:
        layout.label(text="StruKture is not connected", icon="UNLINKED")
        return
    if row is not None:
        layout.label(text="StruKture: %s" % core.base_name(str(row.lane.get("name") or "")), icon="LINKED")
        layout.operator("strukture.unlink", icon="UNLINKED").lane_id = row.lane["id"]
    else:
        TargetProps.give(layout.operator("strukture.new_lane", text="New StruKture lane\u2026", icon="ADD"), t)
    TargetProps.give(layout.operator("strukture.link_lane", text="Link to a StruKture lane\u2026", icon="LINKED"), t)


CLASSES = (StruktureLaneLink, StruktureScene, StruktureLaneItem, StrukturePreferences, STRUKTURE_UL_lanes, STRUKTURE_OT_connect, STRUKTURE_OT_take_over,
           STRUKTURE_OT_live, STRUKTURE_OT_bake, STRUKTURE_OT_dismiss, STRUKTURE_OT_new_lane, STRUKTURE_OT_link_lane, STRUKTURE_OT_link_selected, STRUKTURE_OT_unlink, STRUKTURE_OT_select,
           STRUKTURE_PT_main, STRUKTURE_PT_lanes, STRUKTURE_PT_moods, STRUKTURE_PT_connection)


def register() -> None:
    for c in CLASSES:
        bpy.utils.register_class(c)
    bpy.types.Scene.strukture = PointerProperty(type=StruktureScene)
    bpy.types.ID.strukture_held = StringProperty(options={"HIDDEN"})           # what TEST LIVE moved on it, as it was: scene.own_values
    bpy.types.WindowManager.strukture_lanes = CollectionProperty(type=StruktureLaneItem, options={"SKIP_SAVE"})
    bpy.types.WindowManager.strukture_lane = IntProperty(name="Lane", options={"SKIP_SAVE"})
    bpy.types.UI_MT_button_context_menu.append(draw_button_menu)


def unregister() -> None:
    bpy.types.UI_MT_button_context_menu.remove(draw_button_menu)
    del bpy.types.WindowManager.strukture_lane, bpy.types.WindowManager.strukture_lanes, bpy.types.Scene.strukture, bpy.types.ID.strukture_held
    for c in reversed(CLASSES):
        bpy.utils.unregister_class(c)
