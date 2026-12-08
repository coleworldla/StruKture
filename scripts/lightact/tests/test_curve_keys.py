"""KEYS FROM LIGHTACT [0.57.0]: a control's curve read back out of a saved project (la_curve_keys, helper `curve-keys`)."""
from __future__ import annotations

import copy
import hashlib
import tempfile
import unittest
from pathlib import Path

import fixtures
from fixtures import SENTINEL, project, write_project

import la_curve_keys
import strukture_lightact

# the video layer's Render > Opacity (4001, curve 4002), keyed by hand as LightAct writes it (01_peak.la / 02_stepped.la):
# endpoints mode 0, a Linear key, a Stepped key
HAND = [[0.0, 0.5, SENTINEL, 0], [0.25, 0.8, SENTINEL, 1], [0.5, 0.2, SENTINEL, 2], [1.0, 0.9, SENTINEL, 0]]


def keyed(keys=HAND, input_source: int = 3) -> dict:
    data = project()
    for var in data["Groups"][0]["Timelines"][0]["Layers"][1]["Setup"]["Variables"][0]["Vars"]:
        if var["LAId"] == 4001:
            var["InputSource"] = input_source
            var["VariableCurve"]["Curves"][0]["Keys"] = copy.deepcopy(keys)
    return data


def catalog_variable(catalog: dict, variable_id: int) -> dict:
    for group in catalog["groups"]:
        for timeline in group["timelines"]:
            for track in timeline["tracks"]:
                for layer in track["layers"]:
                    for variable in layer["variables"]:
                        if variable["id"] == variable_id:
                            return variable
    raise KeyError(variable_id)


class CurveKeys(unittest.TestCase):
    def test_the_catalog_says_which_float_controls_hold_keys_lightact_plays(self):
        with tempfile.TemporaryDirectory() as tmp:
            path, _raw = write_project(Path(tmp), keyed())
            out = strukture_lightact.run({"command": "catalog", "project": str(path)})
        self.assertTrue(out["ok"], out)
        cat = out["result"]
        self.assertEqual(catalog_variable(cat, 4001)["lightact_keys"], {"keys": 4, "plays": True, "varies": True})
        # LightAct's default curve: two keys of one value, not played
        self.assertEqual(catalog_variable(cat, 4003)["lightact_keys"], {"keys": 2, "plays": False, "varies": False})
        # a Mapping and a Blend mode are not float controls: nothing to bring into a lane
        self.assertIsNone(catalog_variable(cat, 4005)["lightact_keys"])
        self.assertIsNone(catalog_variable(cat, 4007)["lightact_keys"])

    def test_keys_held_but_not_played_are_said_as_such(self):
        # InputSource 2: LightAct plays the saved value, whatever the curve holds
        found = la_curve_keys.summary(next(v for v in keyed(input_source=2)["Groups"][0]["Timelines"][0]["Layers"][1]["Setup"]["Variables"][0]["Vars"] if v["LAId"] == 4001))
        self.assertEqual(found, {"keys": 4, "plays": False, "varies": True})
        # bit 0 is what plays: a Notch parameter keyed by hand is 1
        self.assertTrue(la_curve_keys.plays_curve({"InputSource": 1}))
        self.assertFalse(la_curve_keys.plays_curve({"InputSource": 2}))
        self.assertFalse(la_curve_keys.plays_curve({}))

    def test_a_layer_a_hair_off_zero_reads_as_starting_at_zero_and_a_later_one_does_not(self):
        # LightAct's residue after a layer is put back at the start (-2^-14 s, measured on a real show) is taken as 0,
        # as the export takes it; a layer placed later keeps its start, and the page refuses its keys as before
        for start, expected, offset in ((-2.0 ** -14, 0.0, -2.0 ** -14), (2.0 ** -18, 0.0, 2.0 ** -18), (0.5, 0.5, None)):
            data = keyed()
            data["Groups"][0]["Timelines"][0]["Layers"][1]["Pos"][0] = start
            (control,) = la_curve_keys.read_keys(data, [4001])
            self.assertEqual((control["layer_start_seconds"], control.get("layer_start_offset_seconds")), (expected, offset))
            self.assertEqual(data["Groups"][0]["Timelines"][0]["Layers"][1]["Pos"][0], start)              # read only

    def test_curve_keys_reads_the_keys_with_their_layer_and_nothing_is_written(self):
        with tempfile.TemporaryDirectory() as tmp:
            path, raw = write_project(Path(tmp), keyed())
            digest = hashlib.sha256(raw).hexdigest()
            out = strukture_lightact.run({"command": "curve-keys", "project": str(path), "variable_ids": [4001], "expected_sha256": digest})
            self.assertEqual(path.read_bytes(), raw)
        self.assertTrue(out["ok"], out)
        result = out["result"]
        self.assertEqual(result["schema"], "strukture.lightact-curve-keys.v1")
        self.assertEqual(result["project_sha256"], digest)
        (control,) = result["controls"]
        self.assertEqual(control["variable_id"], 4001)
        self.assertEqual(control["curve_id"], 4002)
        self.assertEqual(control["layer_id"], 400)
        self.assertEqual(control["layer_start_seconds"], 0.0)
        self.assertEqual(control["layer_seconds"], fixtures.LAYER_SIZE)
        self.assertTrue(control["plays"])
        self.assertEqual(control["keys"], [[0.0, 0.5, 0], [0.25, 0.8, 1], [0.5, 0.2, 2], [1.0, 0.9, 0]])
        self.assertEqual(control["unmeasured_modes"], [])

    def test_a_mode_no_measured_file_has_is_passed_on_and_named(self):
        odd = [[0.0, 0.1, SENTINEL, -2], [0.5, 0.6, SENTINEL, 7], [1.0, 0.1, SENTINEL, 0]]
        (control,) = la_curve_keys.read_keys(keyed(odd), [4001])
        self.assertEqual([k[2] for k in control["keys"]], [-2, 7, 0])
        self.assertEqual(control["unmeasured_modes"], [7])

    def test_what_cannot_be_read_is_refused_with_the_export_codes(self):
        with tempfile.TemporaryDirectory() as tmp:
            path, raw = write_project(Path(tmp), keyed())
            run = lambda **extra: strukture_lightact.run({"command": "curve-keys", "project": str(path), **extra})
            # the project saved again since the catalog was read
            self.assertEqual(run(variable_ids=[4001], expected_sha256="0" * 64)["error"]["code"], "STALE_PROJECT")
            # a control the project does not have (any more)
            self.assertEqual(run(variable_ids=[999999])["error"]["code"], "STALE_PROJECT")
            # a Mapping: not a float control
            self.assertEqual(run(variable_ids=[4005])["error"]["code"], "UNSUPPORTED_NATIVE_TYPE")
            # no ids, too many, not ids
            self.assertEqual(run(variable_ids=[])["error"]["code"], "INVALID_REQUEST")
            self.assertEqual(run(variable_ids=list(range(la_curve_keys.MAX_CONTROLS + 1)))["error"]["code"], "INVALID_REQUEST")
            self.assertEqual(run(variable_ids=["4001"])["error"]["code"], "INVALID_REQUEST")
        # keys out of the measured layout
        for bad in ([[0.0, 0.5, 0, 0], [1.0, 0.5, SENTINEL, 0]],                 # no sentinel
                    [[0.0, 0.5, SENTINEL, 0], [0.6, 0.5, SENTINEL, 1], [0.4, 0.5, SENTINEL, 0]],   # time going back
                    [[0.0, 0.5, SENTINEL, 0], [1.5, 0.5, SENTINEL, 0]],          # past the layer
                    [[0.0, 0.5, SENTINEL]]):                                    # three fields
            with self.assertRaises(la_curve_keys.KeysError) as caught:
                la_curve_keys.read_keys(keyed(bad), [4001])
            self.assertEqual(caught.exception.code, "INVALID_KEYS")
        # a relative curve was never measured
        data = keyed()
        data["Groups"][0]["Timelines"][0]["Layers"][1]["Setup"]["Variables"][0]["Vars"][0]["VariableCurve"]["Curves"][0]["Abs"] = False
        with self.assertRaises(la_curve_keys.KeysError) as caught:
            la_curve_keys.read_keys(data, [4001])
        self.assertEqual(caught.exception.code, "UNSUPPORTED_NATIVE_TYPE")

    def test_the_samples_lightact_saved_read_back(self):
        # every float control of LightAct's own saves (tests/samples) reads, and its summary agrees with its keys. A curve
        # need not start at the layer's start: a layer connection's Start / Duration keys sit at 0.1 and 0.89999 there
        from lightact_adapter import curve_import as adapter
        for sample in sorted((Path(__file__).resolve().parent / "samples").glob("*.la")):
            proj = adapter._decode(sample.read_bytes())
            found = {var["LAId"]: la_curve_keys.summary(var) for _layer, var in la_curve_keys._variables(proj)}
            ids = [i for i, s in found.items() if s]
            self.assertTrue(ids, sample.name)
            for control in la_curve_keys.read_keys(proj, ids[:la_curve_keys.MAX_CONTROLS]):
                xs = [k[0] for k in control["keys"]]
                self.assertTrue(all(0 <= x <= 1 for x in xs) and xs == sorted(xs), sample.name)
                self.assertEqual(len(control["keys"]), found[control["variable_id"]]["keys"], sample.name)
                self.assertEqual(control["unmeasured_modes"], [], sample.name)


if __name__ == "__main__":
    unittest.main()
