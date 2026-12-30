# SPDX-License-Identifier: MIT
"""What a lane can drive in a .blend: any number, whole number or switch that Blender can animate. A value is named three
ways: a `Target` (the data-block, the path in it, the index) to read, write and key it; three parts of a lane's name
("Fog", "Principled BSDF", "Roughness") for people and for StruKture; and the data-block's session id, to follow a rename.
Angles are degrees here, as Blender shows them, and radians in the file."""
from __future__ import annotations

import collections
import json
import math
import re
import secrets
import threading

import bpy

from . import core

Target = collections.namedtuple("Target", "coll name path index")
Actor = collections.namedtuple("Actor", "label id kind parts")            # parts: the data-blocks whose values it lists
SESSION = secrets.token_hex(4)                                            # a data-block's session_uid means nothing in another run
NUMERIC = {"FLOAT": "float", "INT": "int", "BOOLEAN": "bool"}
UNITS = {"ROTATION": "\u00b0", "LENGTH": "m", "POWER": "W", "CAMERA": "mm", "TIME": "frames", "TIME_ABSOLUTE": "s", "TEMPERATURE": "K"}
NAMES = {"rotation_euler": "Rotation", "rotation_quaternion": "Quaternion", "rotation_axis_angle": "Axis Angle", "hide_render": "Hidden in Renders",
         "hide_viewport": "Hidden in Viewports", "default_value": "Value"}
SKIP = re.compile(r"^(show_|use_pin|is_|select$|hide_select|hide_probe|active|pass_index|lock_|bl_|display_|empty_display|use_apply|tag$|persistent_uid)")
_LAST_KEY = re.compile(r'\["(?:[^"\\]|\\.)*"\]$')
_KEYS = re.compile(r'\["((?:[^"\\]|\\.)*)"\]')
_collections: dict = {}


class Gone(Exception):
    """The value is not in this file (now): its data-block, or the path in it."""


# ---------------------------------------------------------------------------------------------- data-blocks
def collection_of(idb):
    if not _collections:
        for p in bpy.data.bl_rna.properties:
            if p.type == "COLLECTION" and p.fixed_type is not None:
                _collections.setdefault(p.fixed_type.identifier, p.identifier)
    rna = idb.bl_rna
    while rna is not None:
        if rna.identifier in _collections:
            return _collections[rna.identifier]
        rna = rna.base
    return None


def uid_of(idb) -> str:
    return "%s:%d" % (SESSION, idb.session_uid)


def find_id(coll: str, name: str, uid: str = ""):
    """This file's own data-block (never a linked library's) - the one with that session id first: it may have been renamed."""
    group = getattr(bpy.data, coll, None)
    if group is None:
        return None
    first = group.get((name, None)) if name else None
    if not uid.startswith(SESSION + ":"):
        return first
    if first is not None and uid_of(first) == uid:
        return first
    return next((x for x in group if uid_of(x) == uid), first)


def embedded_owner(tree):
    """The material, world or light whose own node tree this is."""
    for group in (bpy.data.materials, bpy.data.worlds, bpy.data.lights):
        for x in group:
            if x.node_tree == tree:
                return x
    return None


def target_of(idb, path: str, index: int):
    """The Target of a value Blender names by data-block, path and index (what a right-click gives). Raises Gone with why not."""
    if idb.is_embedded_data:
        owner = embedded_owner(idb)
        if owner is None:
            raise Gone("StruKture Link cannot name this value")
        idb, path = owner, "node_tree." + path
    coll = collection_of(idb)
    if coll is None:
        raise Gone("StruKture Link cannot name this value")
    if idb.library is not None:
        raise Gone("it is linked from another file: make a library override first")
    a = Access(idb, path, index)
    return Target(coll, idb.name, path, index if a.array else -1)


def animated_id(idb, path: str):
    """Where Blender keeps this value's keyframes: a shader's belong to its node tree."""
    if path.startswith("node_tree.") and getattr(idb, "node_tree", None) is not None:
        return idb.node_tree, path[len("node_tree."):]
    return idb, path


# ---------------------------------------------------------------------------------------------- one value
def split_path(path: str):
    """('nodes["X"].inputs[0]', 'default_value'); a custom property is its key: ('', '["glow"]')."""
    m = _LAST_KEY.search(path)
    if m:
        return path[:m.start()], m.group(0)
    owner, _, name = path.rpartition(".")
    return owner, name


class Access:
    """One value, found: made anew for every use, since nothing found in Blender's data may be kept across an undo."""
    __slots__ = ("id", "owner", "name", "key", "index", "array", "kind", "scale", "prop", "ui")

    def __init__(self, idb, path: str, index: int):
        owner_path, name = split_path(path)
        try:
            self.owner = idb.path_resolve(owner_path) if owner_path else idb
        except ValueError:
            raise Gone("%s has no %s" % (idb.name, path)) from None
        self.id, self.name, self.key, self.prop, self.ui = idb, name, None, None, None
        if name.startswith("["):
            self.key = bpy.utils.unescape_identifier(name[2:-2])
            try:
                value = self.owner[self.key]
            except (KeyError, TypeError):
                raise Gone("%s has no property %s" % (idb.name, self.key)) from None
            self.array = hasattr(value, "__len__") and not isinstance(value, (str, bytes))
            if self.array and not 0 <= index < len(value):
                raise Gone("%s has no such component" % self.key)
            v = value[index] if self.array else value
            self.kind = "bool" if isinstance(v, bool) else "int" if isinstance(v, int) else "float" if isinstance(v, float) else None
            try:
                self.ui = self.owner.id_properties_ui(self.key).as_dict()
            except (TypeError, AttributeError):
                self.ui = {}
            self.scale = math.pi / 180 if self.ui.get("subtype") == "ANGLE" else 1.0
        else:
            self.prop = p = self.owner.bl_rna.properties.get(name) if self.owner is not None else None
            if p is None:
                raise Gone("%s has no %s" % (idb.name, path))
            self.array = p.type in NUMERIC and p.is_array
            if self.array and not 0 <= index < len(getattr(self.owner, name)):
                raise Gone("%s has no such component" % p.name)
            self.kind = NUMERIC.get(p.type)
            if self.kind and (p.is_readonly or not p.is_animatable):
                raise Gone("Blender does not animate %s" % p.name)
            self.scale = math.pi / 180 if p.type == "FLOAT" and p.unit == "ROTATION" else 1.0
        if self.kind is None:
            raise Gone("it is not a number or a switch")
        self.index = index if self.array else -1

    def raw(self):
        v = self.owner[self.key] if self.key is not None else getattr(self.owner, self.name)
        return v[self.index] if self.array else v

    def set_raw(self, v) -> None:
        if self.key is not None:
            if self.array:
                self.owner[self.key][self.index] = v
            else:
                self.owner[self.key] = v
            self.id.update_tag()             # Blender does not notice a custom property set from Python
        elif self.array:
            getattr(self.owner, self.name)[self.index] = v
        else:
            setattr(self.owner, self.name, v)

    def value(self) -> float:
        return float(self.raw()) / self.scale

    def set_value(self, v: float) -> bool:
        """Play a value; False when it was there already (writing it again would make Blender work for nothing)."""
        if self.kind == "float":
            raw, now = v * self.scale, self.raw()
            if abs(raw - now) <= max(1e-7, abs(raw) * 1.2e-7):
                return False
        else:
            raw = v >= 0.5 if self.kind == "bool" else max(-2147483648, min(2147483647, int(math.floor(v + 0.5))))
            if raw == self.raw():
                return False
        self.set_raw(raw)
        return True

    @property
    def units(self) -> str:
        if self.prop is not None:
            return UNITS.get(getattr(self.prop, "unit", "NONE"), "")
        return UNITS["ROTATION"] if self.scale != 1.0 else ""

    def limits(self):
        """(hard lo, hard hi, soft lo, soft hi) as shown; None where there is none."""
        if self.kind == "bool":
            return 0.0, 1.0, 0.0, 1.0
        if self.prop is not None:
            all4 = (self.prop.hard_min, self.prop.hard_max, self.prop.soft_min, self.prop.soft_max)
        else:
            all4 = tuple(self.ui.get(k) for k in ("min", "max", "soft_min", "soft_max"))
        return tuple(None if x is None or abs(x) >= 1e9 else float(x) / self.scale for x in all4)

    def suggested(self):
        """The range a new lane starts with: the value's own one where it has a sensible one, else one around what it is now."""
        v = self.value()
        subtype = getattr(self.prop, "subtype", "NONE") if self.prop is not None else self.ui.get("subtype", "NONE")
        _, _, lo, hi = self.limits()
        if subtype == "TRANSLATION" or self.name in ("location", "delta_location"):
            return tidy(v), tidy(v + 2)
        if self.units == UNITS["ROTATION"]:
            return tidy(v), tidy(v + 360)
        if lo is not None and hi is not None and 0 < hi - lo <= 1000 and lo <= v <= hi and self.name != "scale":
            return tidy(lo), tidy(hi)
        if v > 0:
            return 0.0, tidy(2 * v)
        return (tidy(2 * v), 0.0) if v < 0 else (0.0, 1.0)


def tidy(x: float) -> float:
    return float("%.4g" % x)


def find(t: Target, uid: str = "") -> Access:
    idb = find_id(t.coll, t.name, uid)
    if idb is None:
        raise Gone("%s is not in this file" % t.name)
    return Access(idb, t.path, t.index)


def driven(idb, path: str, index: int) -> bool:
    """A driver sets this value on every update: a lane cannot."""
    anim, rel = animated_id(idb, path)
    ad = anim.animation_data
    return ad is not None and any(d.data_path == rel and d.array_index == max(0, index) for d in ad.drivers)


# ---------------------------------------------------------------------------------------------- names for people
def user_of(data):
    """The object a data-block belongs to in people's eyes: a lamp's power is the lamp's."""
    if isinstance(data, bpy.types.Key):
        data = data.user
    return next((o for o in bpy.data.objects if o.data == data and o.library is None), None) if data is not None else None


def parts_of(idb, path: str, index: int, access=None):
    """(group or None, property) of a value: "Principled BSDF", "Roughness"; None, "Location Z"."""
    a = access or Access(idb, path, index)
    owner_path = split_path(path)[0]
    keys = [bpy.utils.unescape_identifier(k) for k in _KEYS.findall(owner_path)]
    group = keys[-1] if keys else None
    if a.key is not None:
        name = a.key
    elif isinstance(a.owner, bpy.types.NodeSocket):
        name = a.owner.name if a.name == "default_value" else a.prop.name
        node = a.owner.node
        group = node.label or node.name
    elif isinstance(a.owner, bpy.types.ShapeKey) and a.name == "value":
        group, name = "Shape Keys", a.owner.name
    elif ".properties.inputs." in path:
        modifier = idb.path_resolve(path[:path.index(".properties.inputs.")])
        socket = path.rsplit(".", 2)[-2]
        item = next((i for i in modifier.node_group.interface.items_tree if getattr(i, "identifier", None) == socket), None) if modifier.node_group else None
        name = item.name if item is not None else socket
    else:
        name = NAMES.get(a.name) or a.prop.name or a.name
    if a.array:
        subtype = a.prop.subtype if a.prop is not None else a.ui.get("subtype", "")
        axes = "RGBA" if subtype.startswith("COLOR") else "WXYZ" if subtype in ("QUATERNION", "AXISANGLE") else "XYZW"
        name += " " + (axes[a.index] if a.index < 4 else str(a.index + 1))
    return group, name


def struct_values(owner, base: str):
    """(path, index) of every number and switch directly on one of Blender's structs."""
    for p in owner.bl_rna.properties:
        if p.type not in NUMERIC or p.is_readonly or p.is_hidden or not p.is_animatable or SKIP.match(p.identifier):
            continue
        path = base + p.identifier
        if not p.is_array:
            yield path, -1
        elif 0 < p.array_length <= 4:
            for i in range(p.array_length):
                yield path, i


def custom_values(owner, base: str = ""):
    for key in owner.keys():
        v = owner[key]
        path = '%s["%s"]' % (base, bpy.utils.escape_identifier(key))
        if isinstance(v, (bool, int, float)):
            yield path, -1
        elif hasattr(v, "typecode") and len(v) <= 4:
            for i in range(len(v)):
                yield path, i


def transform_values(owner, base: str = ""):
    for i in range(3):
        yield base + "location", i
    mode = owner.rotation_mode
    turn = ("rotation_quaternion", 4) if mode == "QUATERNION" else ("rotation_axis_angle", 4) if mode == "AXIS_ANGLE" else ("rotation_euler", 3)
    for i in range(turn[1]):
        yield base + turn[0], i
    for i in range(3):
        yield base + "scale", i


def node_values(tree, base: str = "node_tree."):
    for n in tree.nodes:
        node = '%snodes["%s"].' % (base, bpy.utils.escape_identifier(n.name))
        sockets = [("inputs", i, s) for i, s in enumerate(n.inputs) if not s.is_linked and s.enabled and not s.hide_value]
        if n.type in ("VALUE", "RGB"):
            sockets = [("outputs", 0, n.outputs[0])]
        for side, i, s in sockets:
            p = s.bl_rna.properties.get("default_value")
            if p is None or p.type not in NUMERIC:
                continue
            path = "%s%s[%d].default_value" % (node, side, i)
            for j in range(p.array_length) if p.is_array else (-1,):
                yield path, j


def values_of(idb):
    """(path, index) of what is worth listing on a data-block. A right-click reaches everything else."""
    if isinstance(idb, bpy.types.Object):
        yield from transform_values(idb)
        yield from custom_values(idb)
        for i in range(4):
            yield "color", i
        yield "hide_render", -1
        yield "hide_viewport", -1
        for m in idb.modifiers:
            base = 'modifiers["%s"].' % bpy.utils.escape_identifier(m.name)
            if m.type == "NODES" and m.node_group is not None:
                for item in m.node_group.interface.items_tree:
                    if item.item_type != "SOCKET" or item.in_out != "INPUT":
                        continue
                    path = "%sproperties.inputs.%s.value" % (base, item.identifier)
                    try:
                        Access(idb, path, 0)
                    except (Gone, AttributeError):
                        continue
                    v = idb.path_resolve(path)
                    for j in range(len(v)) if hasattr(v, "__len__") else (-1,):
                        yield path, j
            else:
                yield from struct_values(m, base)
        for c in idb.constraints:
            yield from struct_values(c, 'constraints["%s"].' % bpy.utils.escape_identifier(c.name))
        if idb.pose is not None:
            for b in idb.pose.bones:
                yield from transform_values(b, 'pose.bones["%s"].' % bpy.utils.escape_identifier(b.name))
    elif isinstance(idb, bpy.types.Key):
        for k in idb.key_blocks[1:]:
            yield 'key_blocks["%s"].value' % bpy.utils.escape_identifier(k.name), -1
    elif isinstance(idb, (bpy.types.Material, bpy.types.World)):
        if idb.node_tree is not None:
            yield from node_values(idb.node_tree)
        yield from custom_values(idb)
    elif isinstance(idb, bpy.types.Scene):
        yield "view_settings.exposure", -1
        yield "view_settings.gamma", -1
        yield from custom_values(idb)
    else:
        yield from struct_values(idb, "")
        if isinstance(idb, bpy.types.Camera):
            yield "dof.focus_distance", -1
            yield "dof.aperture_fstop", -1
        yield from custom_values(idb)


def data_parts(ob) -> tuple:
    """An object, and the data-block of its own that has values too."""
    data, out = ob.data, [ob]
    if data is not None and data.library is None:
        keys = getattr(data, "shape_keys", None)
        if keys is not None:
            out.append(keys)
        if not isinstance(data, (bpy.types.Mesh, bpy.types.Armature)):
            out.append(data)
    return tuple(out)


def names(scene) -> tuple:
    """Every name `actors` goes by, quickly: while they stay the same, so does what a lane's name finds."""
    return (scene.session_uid, scene.name, scene.world.name if scene.world is not None else "",
            [(o.name, d.name if (d := o.data) is not None else "") for o in scene.objects], [m.name for m in bpy.data.materials])


def actors(scene) -> list:
    """Everything StruKture can name in a scene, under names no two share: a material called like an object says so."""
    out, taken = [], set()

    def add(label, idb, kind, parts):
        if core.name_part(label).casefold() in taken:
            label = "%s %s" % (label, kind.lower())
        taken.add(core.name_part(label).casefold())
        out.append(Actor(label, idb, kind, parts))

    for ob in scene.objects:
        if ob.library is None:
            add(ob.name, ob, ob.type.replace("_", " ").title(), data_parts(ob))
    for m in bpy.data.materials:
        if m.library is None and not m.is_grease_pencil:
            add(m.name, m, "Material", (m,))
    if scene.world is not None and scene.world.library is None:
        add(scene.world.name, scene.world, "World", (scene.world,))
    add(scene.name, scene, "Scene", (scene,))
    return out


class Cast:
    """A scene's actors, found by name and by data-block. Made for one use: it holds Blender's own data."""

    def __init__(self, scene):
        self.exact, self.loose, self.labels = {}, {}, {}
        for a in reversed(actors(scene)):            # the first of two has the name
            self.exact[core.name_part(a.label)] = a
            self.loose[core.norm(a.label)] = a
            self.labels[a.id.session_uid] = a.label

    def get(self, name: str):
        return self.exact.get(name) or (self.loose.get(core.norm(name)) if core.norm(name) else None)

    def label(self, idb) -> str:
        """The name the thing goes by whose values a data-block's are."""
        top = idb
        if not isinstance(idb, (bpy.types.Object, bpy.types.Material, bpy.types.World, bpy.types.Scene)):
            top = user_of(idb) or idb
        return self.labels.get(top.session_uid, top.name)


def find_named(cast: Cast, node: str, group, prop: str):
    """(Target, how many more it could be) of the value a lane's name says, or None."""
    actor = cast.get(node)
    if actor is None:
        return None
    hits = []
    for idb in actor.parts:
        for path, index in values_of(idb):
            try:
                g, p = parts_of(idb, path, index)
            except (Gone, AttributeError, TypeError):
                continue
            if core.same_name(core.name_part(p), prop) and (group is None or core.same_name(core.name_part(g or ""), group)):
                # the name to the letter first (Pan + is not Pan -); then, with no group in it, the thing's own value before a modifier's
                exact = core.name_part(p) == prop and (group is None or core.name_part(g or "") == group)
                hits.append(((not exact, g is not None), Target(collection_of(idb), idb.name, path, index)))
    if not hits:
        return None
    hits.sort(key=lambda h: h[0])
    return hits[0][1], sum(1 for h in hits if h[0] == hits[0][0]) - 1


def inspect(scene, words: str, limit: int) -> dict:
    """RE-READ: what StruKture's panel lists, in the shape of protocol 1's `inspect`."""
    want = [w for w in words.lower().split() if w]
    limit, listed, matching, rows = max(1, min(5000, int(limit or 2000))), 0, 0, []
    for actor in actors(scene):
        groups: dict = {}
        for idb in actor.parts:
            for path, index in values_of(idb):
                try:
                    a = Access(idb, path, index)
                    group, name = parts_of(idb, path, index, a)
                    value = a.value()
                except (Gone, AttributeError, TypeError):
                    continue
                if want and not all(w in ("%s %s %s" % (actor.label, group or "", name)).lower() for w in want):
                    continue
                matching += 1
                if listed >= limit:
                    continue
                listed += 1
                lo, hi, _, _ = a.limits()
                groups.setdefault(group, []).append({
                    "name": core.name_part(name), "path": path if index < 0 else "%s[%d]" % (path, index), "type": a.kind, "value": value, "lo": lo, "hi": hi,
                    "suggested": list(a.suggested()), "integer": a.kind == "int", "keyable": not driven(idb, path, index), "units": a.units,
                    "ambiguous": group is not None, "note": "a driver sets it" if driven(idb, path, index) else ""})
        if groups:
            rows.append({"name": actor.id.name, "label": core.name_part(actor.label), "class": actor.kind, "path": "%s/%s" % (collection_of(actor.id), actor.id.name),
                         "mobility": "", "hidden": bool(getattr(actor.id, "hide_viewport", False)),
                         "components": [{"name": core.name_part(g or ""), "class": "", "root": g is None, "properties": ps} for g, ps in groups.items()]})
    return {"truncated": matching > listed, "propertiesListed": listed, "propertiesMatching": matching, "actors": rows}


# ---------------------------------------------------------------------------------------------- values lent to TEST LIVE
class Lent:
    """What TEST LIVE has out. `known`: the values whose own one is on record; `out`: there may be some to put back."""
    known: set = set()
    out = False
    lock = threading.RLock()                 # F12 puts the values back from the render's own thread


def own_values(idb) -> list:
    """[path, index, value] of every value of this data-block TEST LIVE moved, as it was. The record lies on the data-block
    that holds the value, so undo, an autosave and a copy of an object take both along or neither."""
    try:
        rows = json.loads(idb.strukture_held or "[]")
    except ValueError:
        return []
    return [r for r in rows if isinstance(r, list) and len(r) == 3] if isinstance(rows, list) else []


def hold(t: Target, access: Access) -> None:
    """Before a lane first moves a value: what it was goes on record."""
    key = (access.id.session_uid, t.path, t.index)
    if key in Lent.known:
        return
    Lent.out = True
    rows = own_values(access.id)
    if not any(r[0] == t.path and r[1] == t.index for r in rows):
        access.id.strukture_held = json.dumps([*rows, [t.path, t.index, access.raw()]])
    Lent.known.add(key)


def lenders():
    """Every data-block of this file with a value out."""
    return (idb for idb in bpy.data.all_ids if idb.library is None and getattr(idb, "strukture_held", ""))


def put_back(scene=None) -> int:
    """Every value TEST LIVE moved is what it was again, in every scene."""
    n, again = 0, False
    with Lent.lock:
        Lent.known.clear()
        Lent.out = False
        for idb in list(lenders()):
            for path, index, value in own_values(idb):
                try:
                    Access(idb, path, index).set_raw(value)
                    ad = animated_id(idb, path)[0].animation_data
                    again = again or (ad is not None and ad.action is not None)
                    n += 1
                except (Gone, ValueError, TypeError, AttributeError):
                    continue
            idb.strukture_held = ""
        if again and scene is not None:
            scene.frame_set(scene.frame_current, subframe=scene.frame_subframe)       # a baked value is what its curve says now
    return n
