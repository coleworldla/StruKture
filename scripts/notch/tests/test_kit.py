"""Offline tests of the StruKture -> Notch kit (no StruKture, no Notch): python -m unittest discover -s tests"""
import io
import json
import math
import os
import random
import sys
import tempfile
import unittest
import zipfile
from pathlib import Path

HERE = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(HERE))

from notch_dfx import Dfx, DfxError  # noqa: E402
from stk_bake import (INTERP_BEZIER, INTERP_STEP, STEEP_TOL, cut_tick, jump_tick, lane_to_notch,  # noqa: E402
                      lane_to_notch_steps, notch_value, parse_lane_name, resolve, self_check)
from stk_eval import (MIN_SEGMENT_BEATS, Timing, apply_moods, bend_tau, ease_slopes, ease_unit, hermite,  # noqa: E402
                      js_number, mood_key_of, sample_keys, sample_keys_scan, segment_kind, segment_value, slopes_of,
                      track_value_at)

REPO = HERE.parents[1]
FIXTURE = Path(os.environ.get("STRUKTURE_EVAL3_FIXTURE") or HERE / "eval3_conformance.json")
GRAMMAR_BEGIN = "# ---- strukture.eval.3 mode grammar (begin)"
GRAMMAR_END = "# ---- strukture.eval.3 mode grammar (end)"

TIMING = Timing(0.4665629860031104)          # 128.6 BPM, the demo song


class EvaluatorTests(unittest.TestCase):
    def test_named_modes_are_hermites(self):
        for mode in ("linear", "smooth", "easein", "easeout", "bend:0.35", "bend:-0.8", "ease:2.5,0.25"):
            s0, s1 = slopes_of(mode)
            kind = segment_kind(mode)
            for i in range(11):
                u = i / 10
                self.assertAlmostEqual(ease_unit(kind, u, mode), hermite(u, s0, s1), places=12, msg=mode)

    def test_key_beat_belongs_to_the_arriving_segment(self):
        keys = [[0, 0.0, "stepped"], [4, 1.0, "linear"], [4, 0.2, "linear"], [8, 0.0]]
        self.assertEqual(sample_keys(keys, 4.0), 0.0)        # stepped: the old value still shows on the beat
        self.assertAlmostEqual(sample_keys(keys, 4.0001), 0.2 - 0.2 * 0.0001 / 4)
        cut = [[0, 0.0, "linear"], [4, 1.0, "linear"], [4, 0.2, "linear"], [8, 0.0]]
        self.assertEqual(sample_keys(cut, 4.0), 1.0)         # a cut: the arriving value on the beat
        self.assertAlmostEqual(sample_keys(cut, 4.000001), 0.2, places=5)

    def test_outside_the_keys_holds(self):
        keys = [[2, 0.3, "smooth"], [6, 0.9]]
        self.assertEqual(sample_keys(keys, 0), 0.3)
        self.assertEqual(sample_keys(keys, 100), 0.9)
        self.assertEqual(sample_keys([], 3), 0.0)

    def test_tempo_map_round_trip(self):
        tm = Timing(0.5, [{"start": 0, "bpm": 120}, {"start": 3.3, "bpm": 90}, {"start": 7.1, "bpm": 140}])
        for s in (0, 1.2, 3.3, 5.0, 7.1, 9.9):
            self.assertAlmostEqual(tm.seconds(tm.beat(s)), s, places=9)


def random_lane(seed, n=60):
    rnd = random.Random(seed)
    modes = ["linear", "smooth", "stepped", "easein", "easeout", "bend:0.4", "bend:-0.6", "ease:0.3,2.7"]
    keys, b = [], 0.0
    for _ in range(n):
        b += rnd.choice([0.001, 0.009, 0.06, 0.25, 0.5, 1, 2, 4])
        keys.append([round(b, 3), round(rnd.random(), 3), rnd.choice(modes)])
        if rnd.random() < 0.15:                               # a cut
            keys.append([round(b, 3), round(rnd.random(), 3), rnd.choice(modes)])
    return keys


class ConversionTests(unittest.TestCase):
    def test_random_lanes_match_at_every_frame(self):
        for seed in range(6):
            keys = random_lane(seed)
            dur = TIMING.seconds(keys[-1][0]) + 1
            for fps in (24, 25, 30, 60):
                nk = lane_to_notch(keys, TIMING, -3.0, 7.0, fps=fps)
                r = self_check(keys, nk, TIMING, -3.0, 7.0, False, fps, dur)
                self.assertLessEqual(r["maxError"], 2.5e-3, f"seed {seed} fps {fps}: {r}")

    def test_smooth_lane_is_one_key_per_key_and_exact(self):
        keys = [[0, 0.0, "smooth"], [8, 1.0, "easeout"], [16, 0.25, "bend:0.5"], [32, 0.75]]
        nk = lane_to_notch(keys, TIMING, fps=30)
        self.assertEqual(len(nk), 4)
        r = self_check(keys, nk, TIMING, 0, 1, False, 30, 20)
        self.assertLess(r["maxError"], 1e-5)     # what is left is the keys' times rounded to whole ticks

    def test_steps_use_the_step_code(self):
        keys = [[0, 0.0, "stepped"], [1, 1.0, "stepped"], [2, 0.5]]
        nk = lane_to_notch(keys, TIMING, fps=30)
        self.assertEqual([k.interp for k in nk[:2]], [INTERP_STEP, INTERP_STEP])
        self.assertEqual(nk[-1].interp, INTERP_BEZIER)

    def test_ticks_strictly_increase(self):
        for seed in range(6):
            nk = lane_to_notch(random_lane(seed), TIMING, fps=30)
            self.assertTrue(all(b.tick > a.tick for a, b in zip(nk, nk[1:])))

    def test_whole_numbers(self):
        keys = [[0, 0.0, "linear"], [10, 1.0, "linear"]]
        nk = lane_to_notch_steps(keys, TIMING, 0, 3, 30, 6)
        self.assertEqual([k.value for k in nk], [0.0, 1.0, 2.0, 3.0])
        r = self_check(keys, nk, TIMING, 0, 3, True, 30, 6)
        self.assertEqual(r["maxError"], 0)


class NameTests(unittest.TestCase):
    def test_lane_names(self):
        self.assertEqual(parse_lane_name("Orbit Camera › Camera Distance [16..6]"),
                         ("Orbit Camera", None, "Camera Distance", (16.0, 6.0)))
        self.assertEqual(parse_lane_name("Orbit Camera › Transform › Rotation Heading [-0.7..0.7]"),
                         ("Orbit Camera", "Transform", "Rotation Heading", (-0.7, 0.7)))
        self.assertEqual(parse_lane_name("Light > Brightness"), ("Light", None, "Brightness", None))
        self.assertIsNone(parse_lane_name("MIDI·SNARE"))


MINI = """<Demolition guid="X" version="1" build="1.0.2.024 : RFX" timeBase="6000">
<Scene name="Main Scene">
<Layer name="Comp" guid="L1">
	<Time>
	<Segment start="0" end="180000" startOffset="0" anchors="0" uid="0" name="S1"/>
	</Time>
<Effect classId="c1" visible="1" name="Root" guid="E1" >
	<Time>
	<Segment start="0" end="180000" startOffset="0" anchors="0" uid="0" name="S1"/>
	</Time>
	<PropertyManager>
		<GRP name="Attributes" expand="1">
			<PRP name="Background Colour" propertyType="1" numChannels="4" locked="0" groupVisible="0" instance="0" value="0.000000,0.000000,0.000000,0.000000">
			</PRP>
			<PRP name="Composition Alpha" propertyType="1" numChannels="1" locked="0" groupVisible="0" instance="0" value="1.000000">
			</PRP>
		</GRP>
	</PropertyManager>
</Effect>
<Effect classId="c2" visible="1" name="Orbit Camera" guid="E2" >
	<Time>
	<Segment start="0" end="180000" startOffset="0" anchors="0" uid="0" name="S1"/>
	</Time>
	<PropertyManager>
		<GRP name="Attributes" expand="1">
			<PRP name="Camera Distance" propertyType="1" numChannels="1" locked="0" groupVisible="0" instance="0" value="10.000000">
			</PRP>
		</GRP>
	</PropertyManager>
	<InputLinks>
		<InputLink guid="E3" inputName="Camera Distance"/>
	</InputLinks>
</Effect>
<Effect classId="c3" visible="1" name="OSC Modifier" guid="E3" >
	<Time>
	<Segment start="0" end="90000" startOffset="0" anchors="0" uid="0" name="S1"/>
	</Time>
	<PropertyManager>
	</PropertyManager>
</Effect>
</Layer>
</Scene>
</Demolition>
"""


class DfxTests(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.src = Path(self.dir.name) / "mini.dfx"
        with zipfile.ZipFile(self.src, "w", zipfile.ZIP_DEFLATED) as z:
            z.writestr("Demolition.script", MINI.encode("latin-1") + b"<!-- \xa2 -->")
            z.writestr("_dfx_thumbnail_.png", b"png")

    def tearDown(self):
        self.dir.cleanup()

    def test_bake_round_trip(self):
        import notch_bridge
        song = {"id": "s", "name": "S", "durationSec": 40.0, "beatDur": 0.5, "tempoMap": None}
        lanes = [{"id": "k1", "name": "Orbit Camera › Camera Distance [16..6]",
                  "keys": [[0, 0.0, "smooth"], [40, 1.0, "linear"], [60, 0.5]]},
                 {"id": "k2", "name": "MIDI·KICK", "keys": [[0, 1]]}]
        out = Path(self.dir.name) / "baked.dfx"
        rep = notch_bridge.bake(str(self.src), "Comp", song, lanes, fps=30, out_path=str(out), detach_drivers=True)
        self.assertTrue(rep["verified"])
        self.assertEqual(rep["unmatchedLanes"], ["MIDI·KICK"])
        self.assertEqual(rep["extend"]["newEnd"], 240000)
        self.assertEqual(rep["opaque"]["backgroundColour"]["now"], "0.000000,0.000000,0.000000,1.000000")
        self.assertEqual(rep["drivers"][0]["driver"], "OSC Modifier")
        d = Dfx(out)
        cam = d.layer("Comp").effect("Orbit Camera")
        self.assertEqual(cam.prop("Camera Distance").keyed, 3)
        self.assertEqual(cam.inputs, [])
        # the OSC modifier ended before the old end (90000): it keeps its own length
        self.assertIn('end="90000"', d.xml[d.layer("Comp").effect("OSC Modifier").start:])
        # bytes this module did not touch survive (a non-UTF-8 byte)
        self.assertIn(b"\xa2", zipfile.ZipFile(out).read("Demolition.script"))
        with self.assertRaises(DfxError):
            d.save(out)
        # the default output name is <project>_BAKED.dfx, and an existing output needs a confirmation
        rep2 = notch_bridge.bake(str(self.src), "Comp", song, lanes, fps=30)
        self.assertTrue(rep2["out"].endswith("mini_BAKED.dfx"))
        with self.assertRaises(notch_bridge.JobError):
            notch_bridge.bake(str(self.src), "Comp", song, lanes, fps=30)

    def test_extend_leaves_the_other_compositions_alone(self):
        # each node repeats its length in its Time group: only the extended composition's may change
        times = ('<GRP name="Time" expand="0">\n<PRP name="Node Time" propertyType="1" numChannels="2" value="0,180000">\n</PRP>\n'
                 '<PRP name="Duration (Timecode)" propertyType="2" numChannels="1" value="180000">\n</PRP>\n</GRP>\n'
                 '\t\t<GRP name="Attributes" expand="1">\n\t\t\t<PRP name="Background Colour"')
        comp = MINI.replace('<GRP name="Attributes" expand="1">\n\t\t\t<PRP name="Background Colour"', times)
        layer = comp[comp.index("<Layer "):comp.index("</Layer>") + len("</Layer>\n")]
        other = layer.replace('name="Comp" guid="L1"', 'name="Other" guid="L2"').replace('guid="E', 'guid="F')
        with zipfile.ZipFile(self.src, "w", zipfile.ZIP_DEFLATED) as z:
            z.writestr("Demolition.script", comp.replace("</Scene>", other + "</Scene>").encode("latin-1"))
        d = Dfx(self.src)
        self.assertIn(other, d.xml)
        d.extend("Comp", 240000)
        self.assertIn(other, d.xml)
        mine = d.xml[d.layer("Comp").start:d.layer("Comp").end]
        self.assertIn('name="Node Time" propertyType="1" numChannels="2" value="0,240000"', mine)
        self.assertIn('name="Duration (Timecode)" propertyType="2" numChannels="1" value="240000"', mine)

    def test_inspect_lists_nodes_properties_and_ranges(self):
        import notch_bridge
        rep = notch_bridge.inspect(str(self.src))
        self.assertEqual(rep["composition"], "Comp")
        comp = rep["compositions"][0]
        self.assertFalse(comp["root"]["opaque"])
        cam = next(n for n in comp["nodeList"] if n["node"] == "Orbit Camera")
        dist = cam["properties"][0]
        self.assertEqual((dist["name"], dist["channels"], dist["rangeFrom"], dist["drivenBy"]),
                         ("Camera Distance", 1, "default 0..1", ["OSC Modifier"]))

    def test_prepare_refreshes_the_link_script_and_clears_keys(self):
        import notch_bridge
        song = {"id": "s", "name": "S", "durationSec": 40.0, "beatDur": 0.5}
        lanes = [{"id": "k1", "name": "Orbit Camera › Camera Distance [16..6]", "keys": [[0, 0.0], [8, 1.0]]}]
        baked = Path(self.dir.name) / "with_keys.dfx"
        notch_bridge.bake(str(self.src), "Comp", song, lanes, out_path=str(baked))
        # a project that carries the StruKture Link node with its embedded script
        with zipfile.ZipFile(baked) as z:
            xml = z.read("Demolition.script").decode("latin-1")
        node = ('<Effect classId="js" visible="0" name="StruKture Link" guid="E9" >\n'
                '\t<PropertyManager>\n\t\t<GRP name="Attributes">\n'
                '\t\t\t<PRP name="Filename" propertyType="0" numChannels="0" value="C:\\Notch\\StruKture Link.js">\n'
                '\t\t\t</PRP>\n\t\t</GRP>\n\t</PropertyManager>\n</Effect>\n')
        xml = xml.replace("</Layer>", node + "</Layer>")
        linked = Path(self.dir.name) / "linked.dfx"
        with zipfile.ZipFile(linked, "w") as z:
            z.writestr("Demolition.script", xml.encode("latin-1"))
            z.writestr("notch/strukture link.js", b"// old loader")
        rep = notch_bridge.prepare(str(linked), "Comp", song, lanes, loader_js="// new loader")
        self.assertTrue(rep["out"].endswith("linked_WORK.dfx"))
        self.assertEqual(rep["clearedKeys"][0]["keys"], 2)
        self.assertEqual(rep["linkNodes"], ["StruKture Link"])
        self.assertEqual(rep["linkScripts"], ["C:\\Notch\\StruKture Link.js"])
        with zipfile.ZipFile(rep["out"]) as z:
            self.assertEqual(z.read("notch/strukture link.js"), b"// new loader")
        d = Dfx(rep["out"])
        self.assertEqual(d.layer("Comp").effect("StruKture Link").visible, "1")
        self.assertEqual(d.layer("Comp").effect("Orbit Camera").prop("Camera Distance").keyed, 0)

    def test_prepare_without_a_loader_uses_the_shipped_one(self):
        import notch_bridge
        shipped = notch_bridge.shipped_loader()
        self.assertIsNotNone(shipped)
        self.assertIn('var STK_BRIDGE = "http://127.0.0.1:47910";', shipped)
        job = Path(self.dir.name) / "job"
        job.mkdir()
        (job / "job.json").write_text(json.dumps({"project": str(self.src), "composition": "Comp",
                                                  "song": {"id": "s", "name": "S", "durationSec": 40.0, "beatDur": 0.5},
                                                  "lanes": []}), encoding="utf-8")
        self.assertEqual(notch_bridge.main(["notch_bridge.py", "prepare", str(job)]), 0)
        result = json.loads((job / "result.json").read_text(encoding="utf-8"))
        self.assertTrue(result["ok"] and result["out"].endswith("_WORK.dfx"))

    def test_bake_takes_the_precision_tolerance(self):
        """[0.41.0] NOTCH BRIDGE › BAKE › PRECISION: job.json "tol" reaches the placement and the tie rule."""
        import notch_bridge
        song = {"id": "s", "name": "S", "durationSec": 40.0, "beatDur": 0.5}
        lanes = [{"id": "k1", "name": "Orbit Camera › Camera Distance [16..6]", "keys": [[0, 0.0, "smooth"], [40, 1.0]]}]
        fine = notch_bridge.bake(str(self.src), "Comp", song, lanes, fps=30, out_path=str(Path(self.dir.name) / "fine.dfx"),
                                 tol=1e-6)
        self.assertEqual(fine["tol"], 1e-6)
        self.assertEqual(fine["bindings"][0]["selfCheck"]["tieTol"], 1e-5)
        std = notch_bridge.bake(str(self.src), "Comp", song, lanes, fps=30, out_path=str(Path(self.dir.name) / "std.dfx"))
        self.assertEqual(std["tol"], STEEP_TOL)
        self.assertEqual(std["tol"], 2e-3)
        self.assertEqual(std["bindings"][0]["selfCheck"]["tieTol"], 1e-3)

    def test_run_job_reads_tol_and_refuses_a_bad_one(self):
        import notch_bridge
        job = Path(self.dir.name) / "job"
        job.mkdir()
        base = {"project": str(self.src), "composition": "Comp", "song": {"id": "s", "name": "S", "durationSec": 40.0, "beatDur": 0.5},
                "lanes": [{"id": "k1", "name": "Orbit Camera › Camera Distance [16..6]", "keys": [[0, 0.0], [40, 1.0]]}],
                "fps": 30, "replace": True}
        (job / "job.json").write_text(json.dumps(dict(base, tol=1e-6, out=str(Path(self.dir.name) / "a.dfx"))), encoding="utf-8")
        self.assertEqual(notch_bridge.run_job("bake", job)["tol"], 1e-6)
        (job / "job.json").write_text(json.dumps(dict(base, out=str(Path(self.dir.name) / "b.dfx"))), encoding="utf-8")
        self.assertEqual(notch_bridge.run_job("bake", job)["tol"], 2e-3)        # an older app sends none
        for bad in (0, "fine", True, 1.0, -1e-6):
            (job / "job.json").write_text(json.dumps(dict(base, tol=bad)), encoding="utf-8")
            with self.assertRaises(notch_bridge.JobError) as cm:
                notch_bridge.run_job("bake", job)
            self.assertIn("tol must be a number from 1e-9 to 0.05", str(cm.exception))


class FpsGuardTests(unittest.TestCase):
    """[0.41.0] no render rate (None, 0, NaN) bakes on whole ticks instead of raising OverflowError on -inf."""

    def test_ticks_without_a_rate(self):
        for fps in (None, 0, math.nan):
            self.assertEqual(jump_tick(1234.4, fps), 1235, fps)
            self.assertEqual(jump_tick(1234.0, fps), 1235, fps)
            self.assertEqual(cut_tick(1234.4, fps), 1234, fps)
            self.assertEqual(cut_tick(1234.0000001, fps), 1234, fps)
        self.assertEqual(jump_tick(1234.4), 1235)
        self.assertEqual(jump_tick(400.0, 30), 401)
        self.assertEqual(cut_tick(400.0, 30), 400)

    def test_random_lanes_bake_without_a_rate(self):
        for seed in range(6):
            keys = random_lane(seed)
            ordered = sorted(keys, key=lambda k: k[0])
            steps_and_cuts = sum(1 for k in ordered if segment_kind(k[2] if len(k) > 2 else None) == "stepped") + \
                sum(1 for a, b in zip(ordered, ordered[1:]) if b[0] - a[0] < MIN_SEGMENT_BEATS)
            with_rate = lane_to_notch(keys, TIMING, fps=30)
            for fps in (None, 0):
                nk = lane_to_notch(keys, TIMING, fps=fps)
                self.assertTrue(all(b.tick > a.tick for a, b in zip(nk, nk[1:])), f"seed {seed} fps {fps}")
                self.assertLessEqual(abs(len(nk) - len(with_rate)), 2 * steps_and_cuts, f"seed {seed} fps {fps}")


def kick_lane(hits: int, beats_apart: float = 1.0) -> list:
    """A drum lane as the generators write it: per hit a 0.004-beat attack to 1, an ease-out fall to 0 over half a beat,
    then 0 until the next hit - the steep keys PRECISION is for."""
    keys = []
    for i in range(hits):
        b = i * beats_apart
        keys += [[b, 0.0, "linear"], [b + 0.004, 1.0, "easeout"], [b + 0.5, 0.0, "linear"]]
    return keys


class PrecisionTests(unittest.TestCase):
    """[0.41.0] NOTCH BRIDGE › BAKE › PRECISION: FINE (tol 1e-6) follows a fast move to a millionth of the range, at
    most twice the keys, and is never worse than STANDARD (tol 2e-3, every bake before 0.41.0)."""

    def test_fine_follows_a_kick_lane(self):
        keys = kick_lane(64)
        dur = TIMING.seconds(keys[-1][0]) + 1
        for fps in (30, 60):
            std = lane_to_notch(keys, TIMING, -3.0, 7.0, fps=fps)
            fine = lane_to_notch(keys, TIMING, -3.0, 7.0, fps=fps, tol=1e-6)
            r_std = self_check(keys, std, TIMING, -3.0, 7.0, False, fps, dur)
            r_fine = self_check(keys, fine, TIMING, -3.0, 7.0, False, fps, dur, tie_tol=1e-5)
            self.assertLessEqual(r_fine["maxError"], 1e-6, f"fps {fps}: {r_fine}")
            self.assertLessEqual(len(fine), 2 * len(std), f"fps {fps}")
            self.assertLessEqual(r_fine["maxError"], r_std["maxError"], f"fps {fps}")

    def test_fine_is_never_worse_on_random_lanes(self):
        for seed in range(6):
            keys = random_lane(seed)
            dur = TIMING.seconds(keys[-1][0]) + 1
            for fps in (30, 60):
                r = {}
                for name, tol in (("standard", STEEP_TOL), ("fine", 1e-6)):
                    nk = lane_to_notch(keys, TIMING, -3.0, 7.0, fps=fps, tol=tol)
                    r[name] = self_check(keys, nk, TIMING, -3.0, 7.0, False, fps, dur)["maxError"]
                self.assertLessEqual(r["fine"], r["standard"] + 1e-12, f"seed {seed} fps {fps}: {r}")
                self.assertLessEqual(r["standard"], 2.5e-3, f"seed {seed} fps {fps}: {r}")


# ---------------------------------------------------------------- the one mode grammar [0.41.0]
def _close(a: float, b: float, tol: float = 1e-12) -> bool:
    return abs(a - b) <= tol * max(1.0, abs(b))


@unittest.skipUnless(FIXTURE.is_file(), f"{FIXTURE} not found (run in the StruKture repository or set STRUKTURE_EVAL3_FIXTURE)")
class ConformanceTests(unittest.TestCase):
    """stk_eval against scripts/notch/eval3_conformance.json, the JS engine's own answers."""

    @classmethod
    def setUpClass(cls):
        cls.x = json.loads(FIXTURE.read_text(encoding="utf-8"))

    def test_fixture_is_this_evaluator(self):
        self.assertEqual(self.x["evaluatorVersion"], "strukture.eval.3")
        self.assertEqual(self.x["constants"], {"MIN_SEGMENT_BEATS": 1e-6, "BEND_MIN": 5e-4, "EASE_MAX": 3})

    def test_modes(self):
        k1, bs = self.x["segment"]["k1"], self.x["segment"]["b"]
        for m in self.x["modes"]:
            key = m["key"]
            mode = key[2] if len(key) > 2 else None
            label = repr(mode) if len(key) > 2 else "(no mode)"
            tau = bend_tau(mode)
            if m["tau"] is None:
                self.assertTrue(math.isnan(tau), f"{label}: bend_tau {tau}, StruKture: not a bend")
            else:
                self.assertEqual(tau, m["tau"], label)
            slopes = ease_slopes(mode)
            self.assertEqual(list(slopes) if slopes is not None else None, m["slopes"], label)
            for smooth, side in ((True, m["smooth"]), (False, m["linear"])):
                self.assertEqual(segment_kind(mode, smooth), side["plays"], f"{label} (smooth {smooth})")
                for b, want in zip(bs, side["v"]):
                    got = segment_value(key, k1, b, smooth)
                    self.assertTrue(_close(got, want), f"{label} (smooth {smooth}) at beat {b}: {got} vs StruKture {want}")

    def test_lanes(self):
        for lane in self.x["lanes"]:
            for b, want in zip(lane["b"], lane["v"]):
                got = sample_keys_scan(lane["keys"], b, lane["smooth"])
                self.assertTrue(_close(got, want), f"{lane['name']} (smooth {lane['smooth']}) at {b}: {got} vs {want}")
                if lane["sorted"]:
                    got = sample_keys(lane["keys"], b, lane["smooth"])
                    self.assertTrue(_close(got, want), f"{lane['name']} sorted at {b}: {got} vs {want}")

    def test_timing(self):
        for t in self.x["timing"]:
            timing = Timing(t["beatDur"], t["tempoMap"])
            for s, want in zip(t["s"], t["beat"]):
                self.assertTrue(_close(timing.beat(s), want), f"{t['name']} at {s} s: {timing.beat(s)} vs {want}")

    def test_mood_keys(self):
        for c in self.x["moodKeys"]:
            self.assertEqual(mood_key_of(c["lane"]), c["key"], repr(c["lane"]))

    def test_moods(self):
        for c in self.x["moods"]:
            for v, want in zip(c["in"], c["out"]):
                self.assertTrue(_close(apply_moods(c["key"], v, c["moods"]), want), f"moods {c['name']} at {v}")

    def test_tracks(self):
        for c in self.x["tracks"]:
            timing = Timing(c["timing"]["beatDur"], c["timing"]["tempoMap"])
            for s, want in zip(c["s"], c["v"]):
                got = track_value_at(c["track"], timing, c["moods"], s, c["constant"])
                self.assertTrue(_close(got, want), f"{c['name']} at {s} s: {got} vs {want}")


class GrammarTests(unittest.TestCase):
    def test_js_number_matches_javascript(self):
        cases = {"0x1": 1, "0b1": 1, "0o7": 7, "1_0": math.nan, "﻿0.5": 0.5, "٣": math.nan, "1e400": math.inf,
                 "5.": 5, "+": math.nan, "0x" + "f" * 300: math.inf, "": 0, " ": 0, "Infinity": math.inf, "inf": math.nan,
                 "-0x1": math.nan, "0x": math.nan, ".5": 0.5, ".": math.nan, "1e": math.nan, "-Infinity": -math.inf,
                 "  0.25 ": 0.25, "​1": math.nan, "\u00851": math.nan, "08": 8, "+.5e1": 5}
        for text, want in cases.items():
            got = js_number(text)
            if math.isnan(want):
                self.assertTrue(math.isnan(got), f"{text!r}: {got}")
            else:
                self.assertEqual(got, want, repr(text))

    def test_the_grammar_reads_like_the_engine(self):
        self.assertEqual(segment_kind("smooth:x"), "linear")
        self.assertEqual(segment_kind("bend:0x1"), "bend")
        self.assertEqual(bend_tau("bend:5"), 1.0)
        self.assertEqual(ease_slopes("ease:7,-2"), (3.0, 0.0))
        self.assertIsNone(ease_slopes("ease:1,2\n"))
        self.assertEqual(segment_kind([]), "linear")
        self.assertEqual(segment_kind(0), "smooth")
        self.assertEqual(segment_kind(0, smooth=False), "linear")
        self.assertEqual(segment_kind(True), "linear")


class GrammarCopyTests(unittest.TestCase):
    """The mode grammar block is the same text in every Python port (a port that is not in this checkout is skipped)."""

    def test_the_three_copies_are_identical(self):
        files = [HERE / "stk_eval.py", REPO / "touchdesigner" / "Struks_TD_kit" / "kit" / "stk_core.py",
                 REPO / "scripts" / "unreal_bridge_fake.py"]
        blocks = {}
        for f in files:
            if not f.is_file():
                continue
            text = f.read_text(encoding="utf-8")
            a, b = text.find(GRAMMAR_BEGIN), text.find(GRAMMAR_END)
            self.assertTrue(0 <= a < b, f"{f}: no mode grammar block")
            blocks[f] = text[a:b]
        self.assertIn(HERE / "stk_eval.py", blocks)
        first = blocks[HERE / "stk_eval.py"]
        for f, block in blocks.items():
            self.assertEqual(block, first, f"{f}'s mode grammar differs from stk_eval.py's: copy the block between the markers")


if __name__ == "__main__":
    unittest.main()
