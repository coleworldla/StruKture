# SPDX-License-Identifier: MIT
"""StruKture Link inside a real Blender, against a small stand-in for StruKture. run_in_blender.py starts it, with the add-on
installed in a throwaway profile. A Blender without a window runs no timers, so the test turns the crank itself."""
import json
import math
import os
import shutil
import struct
import sys
import tempfile
import time
import traceback
import wave
from pathlib import Path

import bpy

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import fake_strukture as fs                                                       # noqa: E402

PACKAGE = "bl_ext.user_default.strukture_link"
bpy.ops.preferences.addon_enable(module=PACKAGE)
runtime = sys.modules[PACKAGE + ".runtime"]
sc = sys.modules[PACKAGE + ".scene"]
core = sys.modules[PACKAGE + ".core"]
bake = sys.modules[PACKAGE + ".bake"]
TMP = Path(tempfile.mkdtemp(prefix="strukture-blender-"))
checks = failures = 0


def check(ok, what):
    global checks, failures
    checks += 1
    if not ok:
        failures += 1
    print("%s %s" % ("ok  " if ok else "FAIL", what), flush=True)


def turn(seconds=0.0, until=None):
    end = time.perf_counter() + (seconds or 6.0)
    while time.perf_counter() < end:
        runtime.RT.tick()
        if until is not None and until():
            return True
        time.sleep(0.004)
    return until is None


def near(a, b, tol=1e-4):
    return abs(a - b) <= tol


def held(*ids):
    """What TEST LIVE has on record, by path and index: on these data-blocks, or on every one."""
    return {(path, index): value for idb in ids or list(sc.lenders()) for path, index, value in sc.own_values(idb)}


def curve(ob, path, index=0):
    return bake.curve_of(sc.Target(sc.collection_of(ob), ob.name, path, index))[1]


RAMP = [[0, 0.0, "linear"], [40, 1.0]]


def edges():
    """What a person does to the scene in the middle of it all: undo, rename, delete, another scene, another song. Every case
    starts from Blender's own first scene."""
    host, rt = fs.FakeStruKture(), runtime.RT
    prefs = bpy.context.preferences.addons[PACKAGE].preferences
    prefs.token, prefs.host, prefs.port = "TEST-2345-6789-ABCD-EFGH", "127.0.0.1", host.port
    check(turn(until=lambda: rt.link.connected), "connected")
    clean = str(TMP / "clean.blend")
    bpy.ops.wm.save_as_mainfile(filepath=clean, copy=True)
    first_song, count = dict(host.song), [0]
    cube = scene = light = None

    def start(lanes, **song):
        nonlocal cube, scene, light
        host.play(0.0, False, False)
        bpy.ops.wm.open_mainfile(filepath=clean)
        scene, cube, light = bpy.context.scene, bpy.data.objects["Cube"], bpy.data.objects["Light"]
        light.data.energy, cube.location.z = 210, 2.0
        sing(lanes, **song)

    def sing(lanes, **song):
        count[0] += 1
        host.song = dict(first_song, **song)
        host.set_lanes(lanes, "e%d" % count[0])
        turn(until=lambda: rt.link.lanes_version == "e%d" % count[0] and len(rt.rows) == len(lanes) and rt.link.in_step())

    def step(message):
        bpy.context.view_layer.update()
        bpy.ops.ed.undo_push(message=message)

    def off():
        host.play(live=False)
        turn(until=lambda: not held() and not rt.applying)

    def baked(meanwhile=None, **more):
        n = len(host.of("bakeReport"))
        host.bake(**{"includeAudio": False, **more})
        if meanwhile is not None:
            check(turn(until=lambda: rt.job is not None and rt.job.stage.startswith("measuring")), "(it is measuring)")
            meanwhile()
        turn(90, until=lambda: len(host.of("bakeReport")) > n)
        return host.of("bakeReport")[-1]

    def yes(rep):
        return {"replace": True, "expect": {"assetPath": rep["assetPath"], "revision": rep["existing"]["revision"]}}

    # ---- undo during TEST LIVE
    z, power = fs.lane("z", "Cube \u203a Location Z [0..300]", RAMP), fs.lane("p", "Light \u203a Power [0..1000]", RAMP)
    start([z, power])
    step("a")
    light.select_set(True)
    step("select")
    host.play(10.0, live=True)
    turn(until=lambda: near(cube.location.z, 150, 1e-3) and near(light.data.energy, 500, 1e-2))
    bpy.ops.ed.undo()
    turn(0.3)
    cube, light = bpy.data.objects["Cube"], bpy.data.objects["Light"]
    check(near(cube.location.z, 150, 1e-3), "an undo during TEST LIVE: it plays on")
    off()
    check((cube.location.z, light.data.energy) == (2.0, 210.0), "and off gives every value its own again (%s, %s)" % (cube.location.z, light.data.energy))
    start([z, power])
    step("a")
    cube.location.z = 5.0
    step("move")
    host.play(10.0, live=True)
    turn(until=lambda: near(cube.location.z, 150, 1e-3))
    bpy.ops.ed.undo()
    turn(0.3)
    cube = bpy.data.objects["Cube"]
    off()
    check(cube.location.z == 2.0, "an undone move stays undone after TEST LIVE (%s)" % cube.location.z)
    start([z, power])
    step("a")
    host.play(10.0, live=True)
    turn(until=lambda: near(cube.location.z, 150, 1e-3))
    step("something done meanwhile")
    off()
    bpy.ops.ed.undo()
    bpy.ops.ed.redo()
    turn(0.3)
    cube, light = bpy.data.objects["Cube"], bpy.data.objects["Light"]
    check((cube.location.z, light.data.energy) == (2.0, 210.0) and not held(), "a step made during TEST LIVE and gone back to later has the values of the scene")

    # ---- another scene, another name
    start([z, power])
    other = bpy.data.scenes.new("Second")
    host.play(10.0, live=True)
    turn(until=lambda: near(cube.location.z, 150, 1e-3))
    bpy.context.window.scene = other
    turn(0.3)
    check(cube.location.z == 2.0 and light.data.energy == 210, "another scene in the window: the first one has its own values again")
    bpy.context.window.scene = scene
    turn(until=lambda: near(cube.location.z, 150, 1e-3))
    off()
    check(cube.location.z == 2.0 and light.data.energy == 210, "and keeps them after a second turn")
    start([fs.lane("w", "Wash", RAMP)])
    rt.link_lane(scene, "w", "Wash", sc.target_of(cube, "location", 2), 0.0, 300.0)
    host.play(10.0, live=True)
    turn(until=lambda: near(cube.location.z, 150, 1e-3))
    cube.name = "Hero"
    bpy.data.objects.new("Cube", None).location.z = 7.0
    rt.dirty = True
    host.play(12.0)
    check(turn(until=lambda: near(cube.location.z, 180, 1e-3)), "an object renamed during TEST LIVE goes on")
    off()
    check(cube.location.z == 2.0 and bpy.data.objects["Cube"].location.z == 7.0, "and has its own value afterwards (%s)" % cube.location.z)

    # ---- lanes: ids that repeat in every song, no keys, names in any alphabet, many of them
    start([fs.lane("kt1", "Wash", RAMP)], id="song_a")
    rt.link_lane(scene, "kt1", "Wash", sc.target_of(cube, "location", 2), 0.0, 300.0)
    turn(0.1)
    sing([fs.lane("kt1", "Light \u203a Power [0..1000]", RAMP), fs.lane("kt2", "Wash", RAMP)], id="song_b")
    check([(r.status, r.where) for r in rt.rows] == [("ok", "Light \u203a Power"), ("ok", "Cube \u203a Location Z")], "a link belongs to its song's lane, not to the next song's first one")
    start([fs.lane("p", "Light \u203a Power [0..1000]", []), fs.lane("z", "Cube \u203a Location Z [0..300]", [], constant=0.5)])
    host.play(3.0, live=True)
    turn(until=lambda: near(cube.location.z, 150, 1e-3))
    check(light.data.energy == 210 and [r.status for r in rt.rows] == ["no-keys", "ok"], "a lane without keys leaves its value alone, a parameter's constant plays")
    off()
    rep = baked()
    check(rep["ok"] and [l["laneId"] for l in rep["lanes"]] == ["z"] and [s["why"] for s in rep["skipped"]] == ["no keys"], "and BAKE writes no key for it")
    start([])
    for name in ("\u7bb1", "\u5149", "Pan +", "Pan -"):
        scene.collection.objects.link(bpy.data.objects.new(name, None))
    sing([fs.lane("a", "\u7bb1 \u203a Location X", RAMP), fs.lane("b", "\u5149 \u203a Location X", RAMP), fs.lane("c", "Pan + \u203a Location X", RAMP), fs.lane("d", "Pan - \u203a Location X", RAMP)])
    check([r.where.split(" \u203a ")[0] for r in rt.rows] == ["\u7bb1", "\u5149", "Pan +", "Pan -"], "names in any alphabet find their own object: %s" % [r.where for r in rt.rows])
    t = [sc.target_of(bpy.data.objects[n], "location", 1) for n in ("\u7bb1", "\u5149")]
    sing([fs.lane("e", "\u7bb1", RAMP), fs.lane("f", "\u5149", RAMP)])
    rt.link_lane(scene, "e", "\u7bb1", t[0], 0.0, 1.0)
    rt.link_lane(scene, "f", "\u5149", t[1], 0.0, 1.0)
    turn(0.1)
    check([r.target for r in rt.rows] == t, "and a second link leaves the first alone")
    looks, was = [], sc.find_named
    sc.find_named = lambda *a: looks.append(a) or was(*a)
    sing([z, power, fs.lane("no", "Nobody \u203a Power", RAMP)])
    n = len(looks)
    rt.rebuild(scene)
    check(n == 3 and len(looks) == 3, "a name once found is not looked for again (%d, %d)" % (n, len(looks)))
    cube.name = "Hero"
    rt.rebuild(scene)
    check(rt.rows[0].status == "no-actor" and len(looks) == 6, "until something is renamed")
    sc.find_named = was

    # ---- a new lane stays linked through the next Ctrl+Z of something else
    start([])
    step("a")
    host.on_ask = lambda m: {"ok": True, "lanes": [{"id": "new1", "name": l["name"]} for l in m.get("lanes", [])]}
    bpy.ops.strukture.new_lane(coll="objects", id_name="Cube", path="location", index=2, name="My lane", lo=0.0, hi=4.0)
    turn(until=lambda: len(scene.strukture.links) == 1)
    cube.location.x = 3
    step("move")
    bpy.ops.ed.undo()
    check(len(bpy.context.scene.strukture.links) == 1, "a new lane stays linked through the next undo of something else")

    # ---- a render that never starts
    runtime.on_render()
    turn(0.1)
    check(not rt.rendering(), "a render that could not start does not hold TEST LIVE and BAKE up")

    # ---- BAKE: jumps, late timecodes, the rate that is not whole
    saw = [k for b in range(0, 128, 8) for k in ([b, 0.0, "linear"], [b + 8, 1.0, "linear"])]
    start([fs.lane("z", "Cube \u203a Location Z [0..10]", saw)], durationSec=60.0, beatDur=60 / 128, bpmExact=128.0)
    rep = baked()
    check(rep["selfCheck"]["passed"] and len(curve(cube, "location", 2).keyframe_points) == len(saw), "ramps that snap back keep every key (%d of %d, worst %.2g)" % (
        len(curve(cube, "location", 2).keyframe_points), len(saw), rep["worst"]["maxError"]))
    lane, off_by = rt.rows[0].lane, 0.0
    for f in range(1, 1801):
        scene.frame_set(f)
        near_f = [10 * core.track_value_at(lane, 60 / 128, None, [], (f - 1 + d) / 30) for d in (-0.03, 0, 0.03)]
        off_by = max(off_by, min(near_f) - cube.location.z, cube.location.z - max(near_f))
    check(off_by < 0.01, "and Blender plays them so (%.3g)" % off_by)
    for fps, drop, want in (([30, 1], False, 108000), ([30000, 1001], False, 108000), ([30000, 1001], True, 107892), ([24000, 1001], False, 86400), ([60, 1], False, 216000)):
        rep = baked(startAt="timecode", fpsRational=fps, dropFrame=drop, **(yes(rep) if not rep["ok"] else {}))
        check(rep["ok"] and scene.frame_start == want and rep["startTimecode"] == ("01:00:00;00" if drop else "01:00:00:00") and rep["selfCheck"]["passed"],
              "01:00:00:00 at %s%s is frame %d (%s, worst %.2g)" % (fps, " drop" if drop else "", scene.frame_start, rep.get("startTimecode"), rep.get("worst", {}).get("maxError", 9)))
        late = 0
        for i in range(0, int(60 * fps[0] / fps[1])):
            s = i * fps[1] / fps[0]
            if any(0.002 < s - b * 60 / 128 < 0.5 * fps[1] / fps[0] for b in range(8, 128, 8)):         # the first frame after a jump
                late += curve(cube, "location", 2).evaluate(want + i) > 5
        check(late == 0, "and the first frame after every jump is on the new value (%d late)" % late)
    check(len(curve(cube, "location", 2).keyframe_points) == len(saw), "with as many keys as the lane")
    for fps, at in ((30, 1), (60, 1), (30, 108000)):
        start([fs.lane("z", "Cube \u203a Location Z [0..10]", saw)], durationSec=60.0, beatDur=0.5, bpmExact=120.0)
        rep = baked(startAt="song" if at == 1 else "timecode", fpsRational=[fps, 1])
        c = curve(cube, "location", 2)
        got = [c.evaluate(at + b * fps // 2) for b in range(8, 128, 8)]
        check(rep["selfCheck"]["passed"] and max(got) < 1e-3 and min(c.evaluate(at + b * fps // 2 - 1) for b in range(8, 128, 8)) > 9.8,
              "at 120 BPM and %d fps from frame %d every jump is on its beat (%.3g)" % (fps, at, max(got)))

    # ---- BAKE: what is there already, and what goes missing meanwhile
    long = {"durationSec": 3000.0}            # long enough to measure for something to happen meanwhile
    start([fs.lane("z", "Cube \u203a Location Z [0..300]", RAMP), fs.lane("p", "Light \u203a Power [0..1000]", RAMP)], **long)
    for f, v in ((1, 1.0), (50, 4.0), (90, 2.0)):
        cube.location.z = v
        cube.keyframe_insert("location", index=2, frame=f)
    rep = baked()
    check(rep.get("code") == "exists", "keys made by hand are asked about")

    def mine():
        return [tuple(k.co) for k in curve(bpy.data.objects["Cube"], "location", 2).keyframe_points], scene.frame_end, scene.render.fps

    was = mine()
    rep = baked(meanwhile=lambda: bpy.data.lights.remove(light.data), **yes(rep))
    check(rep.get("code") == "error" and mine() == was and "bake again" in rep["message"], "a light deleted while the lanes are measured: nothing is changed (%s)" % (rep.get("message") or rep))
    start([fs.lane("z", "Cube \u203a Location Z [0..300]", RAMP)], **long)
    rep = baked(meanwhile=lambda: setattr(cube, "name", "Hero"))
    check(rep["ok"] and curve(cube, "location", 2) is not None, "an object renamed while they are measured gets its keys")
    start([fs.lane("z", "Cube \u203a Location Z [0..300]", RAMP)], **long)
    second = bpy.data.scenes.new("Second")
    rep = baked(meanwhile=lambda: setattr(bpy.context.window, "scene", second))
    check(rep["ok"] and rep["assetPath"] == scene.name and scene.frame_end == 90001 and scene.strukture.baked and not second.strukture.baked, "another scene opened meanwhile: the bake stays in its own")
    for what in ("samples", "a modifier"):
        start([fs.lane("z", "Cube \u203a Location Z [0..300]", RAMP)])
        cube.keyframe_insert("location", index=2, frame=1)
        c = curve(cube, "location", 2)
        if what == "samples":
            c.convert_to_samples(1, 100)
        else:
            c.keyframe_points.clear()
            c.modifiers.new("NOISE")
        rep = baked()
        check(rep.get("code") == "exists", "a curve of %s is asked about" % what)
        rep = baked(**yes(rep))
        c = curve(cube, "location", 2)
        check(rep["ok"] and len(c.keyframe_points) == 2 and not len(c.modifiers) and near(c.evaluate(301), 150, 1e-2), "and replaced on a yes")
    start([fs.lane("a", "Cube \u203a Location Z [0..3]", RAMP), fs.lane("b", "Twin \u203a Location Z [0..300]", RAMP)])
    twin = bpy.data.objects.new("Twin", None)
    scene.collection.objects.link(twin)
    cube.keyframe_insert("rotation_euler", index=0, frame=1)
    twin.animation_data_create().action = cube.animation_data.action
    twin.animation_data.action_slot = cube.animation_data.action_slot
    rt.dirty = True
    turn(until=lambda: rt.rows[1].status == "ok")
    rep = baked()
    check(rep["ok"] and [l["laneId"] for l in rep["lanes"]] == ["a"] and "share an action" in rep["skipped"][0]["why"], "of two objects with one action the first is baked, and the second said")
    start([fs.lane("z", "Cube \u203a Location Z [0..300]", RAMP), fs.lane("p", "Light \u203a Power [0..1000]", RAMP)])
    library = str(TMP / "library.blend")
    action = bpy.data.actions.new("From elsewhere")
    action.use_fake_user = True
    bpy.data.libraries.write(library, {action})
    bpy.data.actions.remove(action)
    with bpy.data.libraries.load(library, link=True) as (src, dst):
        dst.actions = ["From elsewhere"]
    cube.animation_data_create().action = dst.actions[0]
    rep = baked()
    check(rep["ok"] and [l["laneId"] for l in rep["lanes"]] == ["p"] and "another file" in rep["skipped"][0]["why"], "an action linked from another file is said, the rest is baked")
    start([fs.lane("z", "Cube \u203a Location Z [0..300]", RAMP), fs.lane("p", "Light \u203a Power [0..1000]", RAMP)])
    real = bake.not_keyed
    bake.not_keyed = lambda anim: ""
    light.data.animation_data_create().action = None
    with bpy.data.libraries.load(library, link=True) as (src, dst):
        dst.actions = ["From elsewhere"]
    light.data.animation_data.action = dst.actions[0]
    rep = baked()
    bake.not_keyed = real
    check(not rep["ok"] and cube.animation_data is None and scene.frame_end != 601 and not scene.strukture.baked, "keys Blender refuses in the middle: what was written is taken back (%s)" % rep.get("message"))
    start([fs.lane("z", "Cube \u203a Location Z [0..300]", RAMP)])
    host.play(10.0, live=True)
    turn(until=lambda: near(cube.location.z, 150, 1e-3))
    rep = baked()
    off()
    check(rep["ok"] and near(cube.location.z, 0.0), "BAKE during TEST LIVE, then off: the value is what the new curve says (%s)" % cube.location.z)

    start([fs.lane("z", "Cube \u203a Location Z [0..300]", RAMP)])
    step("a")
    rep = baked()
    turn(0.1)
    check(rep["ok"] and curve(cube, "location", 2) is not None and scene.frame_end == 601 and rt.last_report and not rt.undone, "BAKE once more")
    bpy.ops.ed.undo()
    turn(0.2)
    check(rt.undone, "a bake that was undone is not called baked any more")
    cube, scene = bpy.data.objects["Cube"], bpy.context.scene
    check(cube.animation_data is None and scene.frame_end != 601 and not scene.strukture.baked and cube.location.z == 2.0, "and one undo takes all of it back")

    names = lambda: [(x.lane_id, x.name) for x in bpy.context.window_manager.strukture_lanes]             # noqa: E731
    sing([fs.lane("kt1", "Wash", RAMP), fs.lane("kt2", "Strobe", RAMP)])
    was = names()
    sing([fs.lane("kt1", "Pan", RAMP), fs.lane("kt2", "Strobe", RAMP)])
    check((was, names()) == ([("kt1", "Wash"), ("kt2", "Strobe")], [("kt1", "Pan"), ("kt2", "Strobe")]), "a lane renamed in StruKture, or another song's, has its name in the list")

    # ---- a render farm's Blender is nobody's panel
    host.play(0.0, False, False)
    bpy.ops.wm.open_mainfile(filepath=clean)
    host.close()
    bpy.ops.preferences.addon_disable(module=PACKAGE)
    kept = os.environ.pop("STRUKTURE_LINK_IN_BACKGROUND")
    bpy.ops.preferences.addon_enable(module=PACKAGE)
    check(runtime.RT.link.thread is None, "a Blender without a window connects to nothing")
    os.environ["STRUKTURE_LINK_IN_BACKGROUND"] = kept
    bpy.ops.preferences.addon_disable(module=PACKAGE)
    bpy.ops.preferences.addon_enable(module=PACKAGE)


def build():
    """A scene with one of everything a lane can drive."""
    cube = bpy.data.objects["Cube"]
    cube.location = (1.5, 0, 2)
    cube["glow"] = 0.25
    cube["steps"] = 3
    arr = cube.modifiers.new("Copies", "ARRAY")
    arr.count = 2
    ng = bpy.data.node_groups.new("Rain", "GeometryNodeTree")
    ng.interface.new_socket("Amount", in_out="INPUT", socket_type="NodeSocketFloat")
    ng.interface.new_socket("Seed", in_out="INPUT", socket_type="NodeSocketInt")
    gn = cube.modifiers.new("Rain", "NODES")
    gn.node_group = ng
    cube.shape_key_add(name="Basis")
    cube.shape_key_add(name="Tall")
    light = bpy.data.objects["Light"]
    light.name = "Key Light"
    light.data.energy = 210
    mat = bpy.data.materials.new("Fog")
    if mat.node_tree is None:
        mat.use_nodes = True
    cube.data.materials.append(mat)
    cube.active_material = mat
    return cube, light, mat


def main():
    host = fs.FakeStruKture()
    rt = runtime.RT
    scene = bpy.context.scene
    cube, light, mat = build()

    # ---- every kind of value: found, named, read back by its name, written and put back
    listed, cast = 0, sc.Cast(scene)
    for actor in sc.actors(scene):
        for idb in actor.parts:
            for path, index in sc.values_of(idb):
                a = sc.Access(idb, path, index)
                group, prop = sc.parts_of(idb, path, index, a)
                name = core.lane_name(actor.label, group, prop, 0, 1)
                hit = sc.find_named(cast, *core.parse_lane_name(name)[:3])
                want = sc.Target(sc.collection_of(idb), idb.name, path, index)
                if hit is None or (hit[0] != want and hit[1] == 0):
                    check(False, "%s reads back as %s, not %s" % (name, hit, want))
                a.value(), a.suggested(), a.limits()
                listed += 1
    check(listed > 60, "every value listed has a name that finds it again (%d values)" % listed)
    names = {(a["label"], c["name"], p["name"]) for a in sc.inspect(scene, "", 5000)["actors"] for c in a["components"] for p in c["properties"]}
    for want in (("Cube", "", "Location Z"), ("Cube", "", "Rotation X"), ("Cube", "", "glow"), ("Cube", "Copies", "Count"), ("Cube", "Rain", "Amount"), ("Cube", "Shape Keys", "Tall"),
                 ("Key Light", "", "Power"), ("Camera", "", "Focal Length"), ("Fog", "Principled BSDF", "Roughness"), ("Fog", "Principled BSDF", "Base Color R")):
        check(want in names, "RE-READ lists %s" % " > ".join(x for x in want if x))
    few = sc.inspect(scene, "light power", 2000)
    check(few["propertiesMatching"] == 1 and few["actors"][0]["label"] == "Key Light", "RE-READ with words finds one value")
    check(sc.inspect(scene, "", 5)["truncated"] and sc.inspect(scene, "", 5)["propertiesListed"] == 5, "RE-READ stops at its limit and says so")
    tree = sc.target_of(mat.node_tree, 'nodes["Principled BSDF"].inputs["Roughness"].default_value', 0)
    check(tree.coll == "materials" and tree.path.startswith("node_tree."), "a right-clicked shader value belongs to its material")

    # ---- TEST LIVE
    ramp = [[0, 0.0, "linear"], [40, 1.0]]
    host.set_lanes([
        fs.lane("z", "Cube \u203a Location Z [0..300]", ramp),
        fs.lane("rx", "Cube \u203a Rotation X [0..90]", ramp),
        fs.lane("n", "Cube \u203a Copies \u203a Count [1..11]", ramp),
        fs.lane("glow", "Cube \u203a glow [0..2]", ramp),
        fs.lane("rain", "Cube \u203a Rain \u203a Amount [0..10]", ramp),
        fs.lane("tall", "Cube \u203a Shape Keys \u203a Tall [0..1]", ramp),
        fs.lane("pow", "Key Light \u203a Power [0..1000]", ramp),
        fs.lane("rough", "Fog \u203a Principled BSDF \u203a Roughness [0..1]", ramp),
        fs.lane("hide", "Cube \u203a Hidden in Renders [0..1]", [[0, 0, "stepped"], [10, 1, "stepped"], [20, 0]]),
        fs.lane("dup", "Cube \u203a Location Z", ramp),
        fs.lane("gone", "Nobody \u203a Location Z [0..1]", ramp),
        fs.lane("free", "Strobe", ramp),
        fs.lane("none", "Cube \u203a Location X [0..5]", []),
        fs.lane("const", "Cube \u203a Location Y [0..8]", [], constant=0.5),
    ], "k1")
    prefs = bpy.context.preferences.addons[PACKAGE].preferences
    prefs.token, prefs.host, prefs.port = "TEST-2345-6789-ABCD-EFGH", "127.0.0.1", host.port
    check(turn(until=lambda: rt.link.connected and len(rt.rows) == 14), "the add-on connects with what its preferences say")
    status = {r.lane["id"]: r.status for r in rt.rows}
    check([status[i] for i in ("z", "rx", "n", "glow", "rain", "tall", "pow", "rough", "hide", "const")] == ["ok"] * 10, "lanes named after values are linked: %s" % status)
    check((status["dup"], status["gone"], status["free"], status["none"]) == ("problem", "no-actor", "unbound", "no-keys"), "and the others say why not")
    check(turn(until=lambda: host.of("bindings") and host.of("bindings")[-1]["rows"]), "StruKture is told what each lane drives")
    row = next(r for r in host.of("bindings")[-1]["rows"] if r["laneId"] == "rough")
    check(row["target"] == "Fog \u203a Principled BSDF \u203a Roughness" and row["component"] == "Principled BSDF" and row["status"] == "ok", "with the value's full name")

    before = {"z": cube.location.z, "rx": cube.rotation_euler.x, "pow": light.data.energy, "n": cube.modifiers["Copies"].count, "glow": cube["glow"],
              "rough": mat.node_tree.nodes["Principled BSDF"].inputs["Roughness"].default_value, "hide": cube.hide_render, "y": cube.location.y}
    turn(0.3)
    check(cube.location.z == before["z"] and not held(), "nothing moves while TEST LIVE is off")

    def seen(seconds):
        s = seconds / 20
        return {"z": (cube.location.z, 300 * s), "rx": (math.degrees(cube.rotation_euler.x), 90 * s), "pow": (light.data.energy, 1000 * s), "n": (cube.modifiers["Copies"].count, 1 + 10 * s),
                "glow": (cube["glow"], 2 * s), "tall": (cube.data.shape_keys.key_blocks["Tall"].value, s), "hide": cube.hide_render,
                "rough": (mat.node_tree.nodes["Principled BSDF"].inputs["Roughness"].default_value, s), "rain": (cube.path_resolve('modifiers["Rain"].properties.inputs.%s.value' % ng_socket(cube)), 10 * s)}

    def at(seconds):
        """Every lane at this song second, in Blender."""
        s = seconds / 20
        return (near(cube.location.z, 300 * s, 2e-4) and near(math.degrees(cube.rotation_euler.x), 90 * s, 1e-3) and near(light.data.energy, 1000 * s, 1e-3)
                and cube.modifiers["Copies"].count == math.floor(1 + 10 * s + 0.5) and near(cube["glow"], 2 * s) and near(cube.data.shape_keys.key_blocks["Tall"].value, s)
                and near(mat.node_tree.nodes["Principled BSDF"].inputs["Roughness"].default_value, s) and near(
                    cube.path_resolve('modifiers["Rain"].properties.inputs.%s.value' % ng_socket(cube)), 10 * s) and cube.hide_render == (5 <= seconds < 10 and seconds != 5))
    host.play(8.0, False, True)
    check(turn(until=lambda: at(8.0)) or print(seen(8.0)), "TEST LIVE: every linked value is where StruKture's playhead has it")
    check(cube.location.y == 4.0, "a lane without keys plays its constant")
    host.play(15.0)
    check(turn(until=lambda: at(15.0)), "a seek moves them all")
    deps = bpy.context.evaluated_depsgraph_get()
    check(near(cube.evaluated_get(deps).matrix_world.translation.z, 225, 1e-3), "what Blender draws follows")
    host.play(2.0, True)
    turn(1.0)
    err = cube.location.z / 15 - rt.link.position()
    check(abs(err) < 0.03, "playing, it stays with the playhead (%.1f ms)" % (err * 1000))
    host.play(4.0, False)
    turn(until=lambda: at(4.0))

    # saving, undoing and rendering never keep a played value
    blend = TMP / "show.blend"
    bpy.ops.wm.save_as_mainfile(filepath=str(blend), copy=True)
    with bpy.data.libraries.load(str(blend)) as (src, dst):
        dst.objects = ["Cube"]
    check(near(dst.objects[0].location.z, before["z"]) and near(dst.objects[0]["glow"], 0.25), "a file saved during TEST LIVE has the scene's own values")
    bpy.data.objects.remove(dst.objects[0])
    check(turn(until=lambda: at(4.0)), "and TEST LIVE plays on after the save")
    check(held(cube)["location", 2] == before["z"], "the object itself remembers what its value was")
    rt.render_runs = lambda: True
    runtime.on_render()
    check(near(cube.location.z, before["z"]), "a render starts from the scene's own values")
    turn(0.2)
    check(near(cube.location.z, before["z"]), "and keeps them until it ends")
    del rt.render_runs
    runtime.on_render_end()
    check(turn(until=lambda: at(4.0)), "then TEST LIVE plays on")

    # what is held follows a rename; a deleted object is only a lane without a target
    cube.name = "Hero"
    light.select_set(True)
    turn(0.2)
    host.play(live=False)
    turn(until=lambda: not held())
    after = {"z": cube.location.z, "rx": cube.rotation_euler.x, "pow": light.data.energy, "n": cube.modifiers["Copies"].count, "glow": cube["glow"],
             "rough": mat.node_tree.nodes["Principled BSDF"].inputs["Roughness"].default_value, "hide": cube.hide_render, "y": cube.location.y}
    check(after == before, "TEST LIVE off: every value is exactly what it was, a renamed object's too")
    cube.name = "Cube"
    rt.dirty = True
    turn(0.1)

    # the link drops: the pose holds, then goes back; StruKture closing puts it back at once
    host.play(10.0, live=True)
    turn(until=lambda: near(cube.location.z, 150, 1e-3))
    k, was = rt.link, rt.link.now
    k.now = lambda: link._replace(transport=None, in_step=False, position=None) if (link := was()) else None      # lost while a tick runs
    turn(0.1)
    check(near(cube.location.z, 150, 1e-3), "a link lost in the middle of a tick moves nothing")
    k.now = was
    turn(0.1)
    runtime.LOST_HOLD_SEC = 1.0
    host.version_was, port = host.version, host.port
    host.server.close()
    host.drop()
    turn(0.5)
    check(near(cube.location.z, 150, 1e-3) and not rt.link.connected, "a lost link holds the pose (%s, connected %s)" % (cube.location.z, rt.link.connected))
    turn(1.2)
    check(cube.location.z == before["z"], "and lets go of it after a while")
    runtime.LOST_HOLD_SEC = 10.0
    lanes, song = host.lanes, host.song
    host = fs.FakeStruKture(port)
    host.set_lanes(lanes, "k1")
    host.play(10.0, live=True)
    check(turn(12, until=lambda: near(cube.location.z, 150, 1e-3)), "StruKture back: it follows again by itself")
    host.server.close()
    host.drop(bye=True)
    check(turn(1.5, until=lambda: cube.location.z == before["z"]), "StruKture closing puts every value back at once")
    host = fs.FakeStruKture(port)
    host.play(0.0, live=False)

    # ---- links made in Blender
    host.set_lanes([fs.lane("a", "Wash", ramp), fs.lane("b", "Key Light \u203a Power [0..1000]", ramp)], "k2")
    turn(12, until=lambda: rt.link.connected and len(rt.rows) == 2)
    t = sc.target_of(cube, "location", 0)
    rt.link_lane(scene, "a", "Wash", t, -5.0, 5.0)
    host.play(5.0, live=True)
    check(turn(until=lambda: near(cube.location.x, -2.5)), "a lane linked by hand drives its value over the range given")
    rt.unlink(scene, "b", "Key Light \u203a Power [0..1000]")
    turn(0.2)
    check(light.data.energy == 210, "unlinking a lane puts its value back, and its name links it no more")
    host.set_lanes([fs.lane("n", "Cube \u203a Location X [0..9]", ramp), fs.lane("a", "Wash", ramp)], "k2b")
    turn(until=lambda: len(rt.rows) == 2 and rt.rows[0].lane["id"] == "n")
    check([(r.status, r.where) for r in rt.rows] == [("problem", "Cube \u203a Location X"), ("ok", "Cube \u203a Location X")] and rt.rows[0].note == "Wash drives it already",
          "of two lanes for one value the one linked by hand drives it, wherever it is in the list")
    check(near(cube.location.x, -2.5, 1e-3), "and the value is that lane's")
    host.song = dict(host.song, id="song_b", name="Paper Moons")
    host.set_lanes([fs.lane("other", "Wash", ramp)], "k3")
    host.play(10.0)
    check(turn(until=lambda: near(cube.location.x, 0.0) and rt.rows[0].lane["id"] == "other"), "the next song's lane of the same name drives it too")
    check(scene.strukture.links[0].lane_ids.split() == ["song_a|a", "song_b|other"], "and the link knows both")
    asked = []
    host.on_ask = lambda m: asked.append(m) or {"ok": True, "lanes": [{"id": "new1", "name": l["name"]} for l in m.get("lanes", [])]}
    r = bpy.ops.strukture.new_lane(coll="objects", id_name="Cube", path="scale", index=1, name="Cube \u203a Scale Y", lo=0.0, hi=4.0)
    check(r == {"FINISHED"} and turn(until=lambda: any("song_b|new1" in k.lane_ids for k in scene.strukture.links)), "New StruKture lane makes the lane and the link")
    check(rt.message == ("CHECKMARK", "New lane: Cube \u203a Scale Y") and turn(until=lambda: setattr(rt, "message_until", 0.0) or rt.message == ("", "")), "the panel says so, for a while")
    bpy.context.view_layer.objects.active = cube
    ui = sys.modules[PACKAGE + ".ui"]
    ui._selected[:] = [(sc.target_of(cube, "scale", 2), "Scale Z")]
    check(bpy.ops.strukture.link_selected(value="0", lane_id="other") == {"FINISHED"} and turn(until=lambda: rt.by_id["other"].where == "Cube \u203a Scale Z"), "LINK TO SELECTED moves the lane to the value picked")
    check(asked[0]["what"] == "createLanes" and asked[0]["lanes"][0] == {"name": "Cube \u203a Scale Y [0..4]", "value": 0.25}, "with its range in the name and its first key where the value is: %s" % asked[0]["lanes"])
    bpy.ops.strukture.live(on=False)
    check(turn(until=lambda: asked[-1].get("what") == "live" and asked[-1].get("on") is False), "TEST LIVE asks StruKture")
    said = []
    for now in (True, False):                # the button carries no state: Blender keeps a button's properties while the mouse rests on it
        host.play(live=now)
        turn(until=lambda: rt.link.transport.get("live") is now)
        bpy.ops.strukture.live()
        turn(until=lambda: len(host.of("ask", what="live")) == 2 + len(said))
        said.append(asked[-1].get("on"))
    check(said == [False, True], "and its button always asks for the other state: %s" % said)
    host.play(live=True)
    wm = bpy.context.window_manager
    wm.strukture_lane = next(i for i, x in enumerate(wm.strukture_lanes) if x.lane_id == "other")
    check(bpy.ops.strukture.select() == {"FINISHED"} and bpy.ops.strukture.unlink() == {"FINISHED"} and turn(until=lambda: rt.by_id["other"].target is None), "the buttons under Lanes act on the lane picked there")
    host.on_ask = lambda m: {"ok": False, "error": "no song is open"}
    bpy.ops.strukture.bake()
    check(turn(until=lambda: rt.message == ("ERROR", "no song is open")), "what StruKture refuses is said in the panel")
    host.request("inspectRequest", filter="cube location", maxProperties=100)
    check(turn(until=lambda: host.of("inspect")) and host.of("inspect")[-1]["propertiesMatching"] == 3, "RE-READ from StruKture is answered")
    host.play(live=False)
    turn(0.2)
    scene.strukture.links.clear()

    # ---- BAKE
    tone = TMP / "Night Signal.wav"
    with wave.open(str(tone), "wb") as w:
        w.setparams((1, 2, 8000, 0, "NONE", ""))
        w.writeframes(b"".join(struct.pack("<h", int(8000 * math.sin(i / 5))) for i in range(8000 * 20)))
    host.audio = tone
    host.song = dict(host.song, id="song_a", name="Night Signal", tempoMap=[{"start": 0.0, "bpm": 120.0}, {"start": 7.0, "bpm": 90.0}])
    wild = [[0, 0.1, "smooth"], [6, 0.9, "bend:0.7"], [11, 0.3, "easein"], [15.5, 1.0, "stepped"], [18, 0.0, "ease:1.5,0.4"], [22, 0.6, "linear"], [22, 0.05, "easeout"], [30, 0.8]]
    host.set_lanes([
        fs.lane("z", "Cube \u203a Location Z [0..300]", wild), fs.lane("rx", "Cube \u203a Rotation X [0..90]", wild), fs.lane("n", "Cube \u203a Copies \u203a Count [1..11]", wild),
        fs.lane("glow", "Cube \u203a glow [0..2]", wild, smooth=False), fs.lane("rain", "Cube \u203a Rain \u203a Amount [0..10]", wild), fs.lane("tall", "Cube \u203a Shape Keys \u203a Tall [0..1]", wild),
        fs.lane("pow", "Key Light \u203a Power [0..1000]", wild), fs.lane("rough", "Fog \u203a Principled BSDF \u203a Roughness [0..1]", wild),
        fs.lane("hide", "Cube \u203a Hidden in Renders [0..1]", [[0, 0, "stepped"], [10, 1, "stepped"], [20, 0]]), fs.lane("y", "Cube \u203a Location Y [0..8]", [], constant=0.5),
        fs.lane("mess", "Cube \u203a Location X [0..5]", [[4, 1.0], [0, 0.2], [12, 0.7]]), fs.lane("gone", "Nobody \u203a Location Z [0..1]", wild)], "k4")
    turn(until=lambda: rt.link.lanes_version == "k4" and len(rt.rows) == 12)

    def baked(**more):
        n = len(host.of("bakeReport"))
        host.bake(**more)
        turn(60, until=lambda: len(host.of("bakeReport")) > n)
        return host.of("bakeReport")[-1]
    rep = baked()
    check(rep["ok"] and len(rep["lanes"]) == 11 and rep["frames"] == 601, "BAKE: %s" % {k: rep.get(k) for k in ("ok", "code", "message", "frames")})
    check(rep["selfCheck"]["passed"] and rep["worst"]["maxError"] < 1e-3, "every frame is StruKture's own value (worst %.2g of the range)" % rep["worst"]["maxError"])
    check([s["laneId"] for s in rep["skipped"]] == [], "a lane whose thing is not here is not a failed one")
    check(rep["audio"]["included"] and Path(rep["audio"]["assetPath"]).read_bytes() == tone.read_bytes(), "the song's audio came along")
    strips = list(scene.sequence_editor.strips)
    check(len(strips) == 1 and strips[0].type == "SOUND" and int(strips[0].left_handle) == 1, "and lies in the sequencer from frame 1")
    check((scene.frame_start, scene.frame_end, scene.render.fps, scene.sync_mode) == (1, 601, 30, "AUDIO_SYNC"), "the timeline is the song's")
    z = curve(cube, "location", 2)
    check(len(z.keyframe_points) <= len(wild) + 2 and len(z.keyframe_points) < 12, "a few keys, not one a frame (%d)" % len(z.keyframe_points))
    body = rt.link.baked["vk4"]
    lanes_by = {l["id"]: l for l in body["lanes"]}
    worst = {}
    for f in range(1, 602, 7):
        scene.frame_set(f)
        s = (f - 1) / 30
        want = {i: core.lane_value(l, body, [], s) for i, l in lanes_by.items()}
        near_jump = {i: [core.lane_value(l, body, [], max(0, s + d)) for d in (-7e-4, 7e-4)] for i, l in lanes_by.items()}
        got = {"z": cube.location.z / 300, "rx": math.degrees(cube.rotation_euler.x) / 90, "glow": cube["glow"] / 2, "pow": light.data.energy / 1000, "tall": cube.data.shape_keys.key_blocks["Tall"].value,
               "rough": mat.node_tree.nodes["Principled BSDF"].inputs["Roughness"].default_value, "y": cube.location.y / 8, "x": cube.location.x / 5,
               "rain": cube.path_resolve('modifiers["Rain"].properties.inputs.%s.value' % ng_socket(cube)) / 10}
        for i, v in got.items():
            key = "mess" if i == "x" else i
            worst[i] = max(worst.get(i, 0), min(abs(v - w) for w in [want[key], *near_jump[key]]))
        n = 1 + 10 * want["n"]
        if cube.modifiers["Copies"].count not in {math.floor(n + 0.5 + d) for d in (-1e-3, 1e-3)} and not any(abs(1 + 10 * w - n) > 0.4 for w in near_jump["n"]):
            check(False, "frame %d: %d copies, StruKture %.3f" % (f, cube.modifiers["Copies"].count, n))
        if cube.hide_render != (want["hide"] >= 0.5) and not any((w >= 0.5) != (want["hide"] >= 0.5) for w in near_jump["hide"]):
            check(False, "frame %d: hidden %s" % (f, cube.hide_render))
    check(max(worst.values()) < 1e-3, "played by Blender's own timeline, frame by frame: worst %s" % {k: "%.1e" % v for k, v in worst.items()})

    rep = baked()
    check(rep["ok"], "baking the same song again replaces its own keys without a question")
    check(len(scene.sequence_editor.strips) == 1, "and leaves one audio strip")
    z = curve(cube, "location", 2)
    z.keyframe_points[1].co.y += 5
    z.update()
    rep = baked()
    check(not rep["ok"] and rep["code"] == "exists" and "Cube \u203a Location Z" in rep["message"] and rep["existing"]["editedInSequencer"], "a key moved by hand is never replaced without asking: %s" % rep["message"])
    kept = z.keyframe_points[1].co.y
    rep2 = baked(replace=True, expect={"assetPath": rep["assetPath"], "revision": rep["existing"]["revision"]})
    check(rep2["ok"] and not near(curve(cube, "location", 2).keyframe_points[1].co.y, kept), "REPLACE replaces it")
    host.song = dict(host.song, id="song_b", name="Paper Moons")
    host.set_lanes([fs.lane("z2", "Cube \u203a Location Z [0..300]", ramp)], "k5")
    host.play(0.0)
    turn(until=lambda: rt.link.lanes_version == "k5" and len(rt.rows) == 1)
    rep = baked(includeAudio=False)
    check(rep["code"] == "exists" and rep["existing"]["songName"] == "Night Signal" and not rep["existing"]["editedInSequencer"], "another song's bake is not overwritten without asking: %s" % rep["message"])
    rep = baked(includeAudio=False, startAt="timecode", replace=True, expect={"assetPath": rep["assetPath"], "revision": rep["existing"]["revision"]})
    check(rep["ok"] and rep["startTimecode"] == "01:00:00:00" and scene.frame_start == 108000, "from the song's timecode: frame %d" % scene.frame_start)
    check(rep["selfCheck"]["passed"], "and still right that late (worst %.2g)" % rep["worst"]["maxError"])
    check(curve(light.data, "energy") is None and curve(cube, "location", 1) is None, "keys of lanes that are gone go with them")
    check(not len(scene.sequence_editor.strips), "no audio asked for, no audio left behind")
    host.song = dict(host.song, tcOffset="23:00:00:00", tcOffsetSec=82800.0)
    rep = baked(includeAudio=False, startAt="timecode")
    check(not rep["ok"] and "1048574" in rep["message"], "a timecode past Blender's last frame is refused: %s" % rep["message"])
    host.set_lanes([fs.lane("q", "Strobe", ramp)], "k6")
    turn(until=lambda: rt.link.lanes_version == "k6")
    check(baked(includeAudio=False)["code"] == "no-lanes", "nothing linked: nothing baked")
    check(not [a for a in bpy.data.actions if "scratch" in a.name], "the bake leaves no scratch behind")

    # a cancel, and a file opened in the middle of TEST LIVE
    host.set_lanes([fs.lane("z%d" % i, "Cube \u203a %s [0..3]" % p, wild) for i, p in enumerate(("Location Z", "Location X", "Scale X", "Scale Y"))], "k7")
    host.song = dict(host.song, tcOffsetSec=0.0, durationSec=900.0)
    host._lanes("keys", "k7")
    turn(until=lambda: rt.link.lanes_version == "k7" and len(rt.rows) == 4)
    n, rid = len(host.of("bakeReport")), host.bake(includeAudio=False, replace=True, expect={"assetPath": scene.name, "revision": str(json.loads(scene.strukture.baked)["rev"])})
    turn(until=lambda: rt.job is not None and rt.job.progress > 0.5)
    was = scene.strukture.baked
    host.request("bakeCancel", bake=rid)
    turn(until=lambda: len(host.of("bakeReport")) > n)
    check(host.of("bakeReport")[-1]["code"] == "cancelled" and scene.strukture.baked == was and host.of("ack")[-1]["ok"], "a cancelled bake changes nothing")
    host.play(3.0, live=True)
    turn(until=lambda: len(held()) > 2)
    live_file = TMP / "crash.blend"
    handlers = bpy.app.handlers.save_pre[:]
    bpy.app.handlers.save_pre.clear()                     # as Blender's autosave writes it: no handler runs
    bpy.ops.wm.save_as_mainfile(filepath=str(live_file), copy=True)
    bpy.app.handlers.save_pre.extend(handlers)
    own = [held(bpy.data.objects["Cube"])["scale", 0]]
    host.play(live=False)
    turn(0.2)
    bpy.ops.wm.open_mainfile(filepath=str(live_file))
    check(not held() and near(bpy.data.objects["Cube"].scale.x, own[0]), "a file rescued from a crash during TEST LIVE opens with its own values")
    turn(0.3)
    check(rt.link.connected and len(rt.rows) == 4, "and the link carries on in the new file")

    # off: everything as it was, nothing left in Blender
    host.play(5.0, live=True)
    turn(until=lambda: len(held()) > 0)
    bpy.ops.preferences.addon_disable(module=PACKAGE)
    check(near(bpy.data.objects["Cube"].scale.x, own[0]) and not hasattr(bpy.types.Scene, "strukture"), "switching the add-on off puts every value back")
    check(not any(getattr(f, "__module__", "").startswith(PACKAGE) for hs in (bpy.app.handlers.save_pre, bpy.app.handlers.load_post, bpy.app.handlers.undo_post) for f in hs), "and leaves no handler")
    bpy.ops.preferences.addon_enable(module=PACKAGE)
    check(sys.modules[PACKAGE + ".runtime"].RT is not None, "on again, it runs again")
    bpy.ops.preferences.addon_disable(module=PACKAGE)
    host.close()


def ng_socket(ob):
    return next(i.identifier for i in ob.modifiers["Rain"].node_group.interface.items_tree if i.name == "Amount")


try:
    edges()
    main()
except Exception:
    traceback.print_exc()
    failures += 1
shutil.rmtree(TMP, ignore_errors=True)
print("IN BLENDER %s: %d checks, %d failed" % (bpy.app.version_string, checks, failures), flush=True)
sys.stdout.flush()
os._exit(1 if failures else 0)
