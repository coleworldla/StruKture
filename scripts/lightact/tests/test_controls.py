"""Every numeric control takes a lane: wide sliders, whole numbers, each value of a colour or a position, switches."""
from __future__ import annotations

import copy
import hashlib
import json
import tempfile
import unittest
from pathlib import Path

import fixtures
from fixtures import BUILD, DURATION, SENTINEL, link, getter, project, variable, write_project

import la_controls
import strukture_lightact as helper
from lightact_adapter import curve_import as adapter

LAYER, GROUP = 400, 600
ORBIT, WIDTH, RATE = 6001, 6003, 6005
COLOUR, C_R, C_G, C_B = 6010, 6011, 6012, 6013
TINT, T_R, T_G, T_B, T_A = 6020, 6021, 6022, 6023, 6024
SIZE, S_X, S_Y = 6030, 6031, 6032
RESTART, RESTART_CURVE = 6040, 6041
TWOTONE, TWOTONE_CURVE, FRAMES, OUTPUT = 6060, 6061, 6062, 6064
START, START_CURVE, DISABLED = 6050, 6051, 6052


def curve(curve_id: int, kind: int = 1) -> dict:
    return {"LAId": curve_id, "LAType": 14, "Type": kind, "Abs": True, "Keys": [[0.0, 0.5, SENTINEL, 1], [1.0, 0.5, SENTINEL, 1]]}


def control(variable_id: int, name: str, kind: int, curves: list[dict], src: dict, *, group: int = GROUP, source: int = 0) -> dict:
    return variable(variable_id, 0, name, LAYER, group, Type=kind, InputSource=source,
                    VariableCurve={"Curves": curves}, Data={"Selected": False, "SrcData": src})


def show() -> dict:
    """The fixture's video layer with a TouchDesigner component's controls on it, as LightAct 4.18 stored them."""
    data = project()
    layer = next(l for l in data["Groups"][0]["Timelines"][0]["Layers"] if l["LAId"] == LAYER)
    layer["Setup"]["Variables"] += [
        {"LAId": GROUP, "LAType": 15, "Layer": LAYER, "Label": "TD Looks", "Editable": True, "Vars": [
            control(ORBIT, "Orbit", 1, [curve(6002)], {"Value": 90.0, "Default": 0.0, "Min": [-180.0], "Max": [180.0]}),
            control(WIDTH, "Width", 2, [curve(6004, 2)], {"Value": 1920, "Default": 1280, "Min": [256], "Max": [3840]}),
            control(RATE, "Rate", 1, [curve(6006)], {"Value": 0.0, "Default": 0.0, "Min": [0.0], "Max": [3.4028234663852886e+38]}),
            control(COLOUR, "Colour", 13, [curve(C_R), curve(C_G), curve(C_B)], {"Value": [0.25, 0.5, 1.0], "Min": [0.0] * 3, "Max": [1.0] * 3}),
            control(TINT, "Tint", 6, [curve(T_R), curve(T_G), curve(T_B), curve(T_A)], {"Value": [0.1, 0.2, 0.3, 1.0]}, source=2),
            control(SIZE, "Resolution", 21, [curve(S_X, 2), curve(S_Y, 2)], {"Value": [1920, 1080], "Min": [1, 1], "Max": [30720, 30720]}, source=2),
            # menus with written names (Mode 1), as LightAct stores a component's and its own: Min and Max mean nothing there
            control(TWOTONE, "Twotoneby", 2, [curve(TWOTONE_CURVE, 2)], {"Enumerator": 0, "Value": 1, "Min": [0], "Max": [2], "Mode": 1, "Labels": ["Speed", "Age", "Random"], "Default": 0}),
            control(FRAMES, "Render", 2, [curve(6063, 2)], {"Enumerator": -1, "Value": 0, "Min": [-100], "Max": [100], "Mode": 1, "Labels": ["Every frame", "Every 2nd frame"], "Default": 0}),
            control(OUTPUT, "TD output", 2, [curve(6065, 2)], {"Enumerator": 0, "Value": 0, "Min": [-100], "Max": [100], "Mode": 1, "Labels": ["out1"], "Default": 0}),
            control(RESTART, "Restart", 3, [curve(RESTART_CURVE, 3)], {"Value": True, "Default": False}),
        ]},
        {"LAId": 601, "LAType": 15, "Layer": LAYER, "Label": "General", "Editable": False, "Vars": [
            control(START, "Start", 1, [curve(START_CURVE)], {"Value": 0.0, "Default": 0.0, "Min": [0.0], "Max": [600.0]}, group=601),
            control(DISABLED, "Disabled", 3, [curve(6053, 3)], {"Value": False, "Default": False}, group=601),
        ]},
    ]
    layer["Setup"]["Nodes"].append(getter(6100, COLOUR, "gColour", "Colour"))
    layer["Setup"]["Connections"].append(link(6101, "gColour", "vOp"))
    return data


RAMP = [[0.0, 0.0, "linear"], [4.0, 1.0, "linear"], [DURATION, 0.25, "hold"]]
FLAT = [[0.0, 0.75, "hold"], [DURATION, 0.75, "hold"]]


class Controls(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.folder = Path(self._tmp.name)
        self.path, self.raw = write_project(self.folder, show())
        self.sha = hashlib.sha256(self.raw).hexdigest()

    def tearDown(self):
        self._tmp.cleanup()

    def run_ok(self, request: dict) -> dict:
        out = helper.run(request)
        self.assertTrue(out["ok"], out.get("error"))
        return out["result"]

    def variables(self, data: dict | None = None) -> dict:
        path = self.path if data is None else write_project(self.folder, data, "Other.la")[0]
        catalog = self.run_ok({"command": "catalog", "project": str(path)})
        layer = next(l for g in catalog["groups"] for t in g["timelines"] for tr in t["tracks"] for l in tr["layers"] if l["id"] == LAYER)
        return {v["id"]: v for v in layer["variables"]}

    def package(self, parameters: list[dict]) -> dict:
        return {"schema": "lightact.curve-import.v1",
                "target": {"project_sha256": self.sha, "lightact_version": BUILD, "group_id": 1, "timeline_id": 10, "track_id": 11, "layer_id": LAYER},
                "duration_seconds": DURATION, "value_space": "normalized_0_1", "parameters": parameters}

    @staticmethod
    def one(name: str, variable_id: int, curve_id: int, keys=None) -> dict:
        return {"name": name, "kind": "float", "components": [{"name": "value", "variable_id": variable_id, "curve_id": curve_id, "keys": copy.deepcopy(keys or RAMP)}]}

    def export(self, package: dict) -> tuple[dict, dict]:
        path = self.folder / "package.json"
        path.write_text(json.dumps(package), encoding="utf-8")
        out = helper.run({"command": "export", "project": str(self.path), "package": str(path)})
        if not out["ok"]:
            return out, {}
        written = json.loads(Path(out["result"]["artifacts"]["output"]["path"]).read_text(encoding="utf-8")) if "artifacts" in out["result"] else None
        if written is None:
            written = json.loads(next(self.folder.glob("Show__curves_*.la")).read_text(encoding="utf-8"))
        return out, {o["LAId"]: o for o in adapter._objects(written) if type(o.get("LAId")) is int and o["LAId"] != SENTINEL}

    # ---- the catalog

    def test_a_slider_of_any_range_takes_a_lane_and_says_its_range(self):
        v = self.variables()[ORBIT]
        self.assertEqual((v["import_supported"], v["unsupported_reason"], v["range"], v["current_value"]), (True, None, {"min": -180.0, "max": 180.0, "whole": False}, 90.0))

    def test_a_whole_number_with_a_long_range_is_a_slider_not_a_choice(self):
        v = self.variables()[WIDTH]
        self.assertEqual((v["import_supported"], v.get("reference"), v["range"]), (True, None, {"min": 256, "max": 3840, "whole": True}))

    def test_a_slider_with_no_real_range_stays_refused_and_says_what_to_do(self):
        v = self.variables()[RATE]
        self.assertFalse(v["import_supported"])
        self.assertIn("Give it a Min and a Max in LightAct", v["unsupported_reason"])

    def test_each_value_of_a_colour_is_a_control_of_its_own(self):
        found = self.variables()
        self.assertNotIn(COLOUR, found)
        self.assertEqual([(found[i]["name"], found[i]["curves"], found[i]["current_value"], found[i]["import_supported"]) for i in (C_R, C_G, C_B)],
                         [("Colour R", [{"id": C_R, "index": 0, "native_type": 1}], 0.25, True), ("Colour G", [{"id": C_G, "index": 0, "native_type": 1}], 0.5, True),
                          ("Colour B", [{"id": C_B, "index": 0, "native_type": 1}], 1.0, True)])
        self.assertEqual(found[C_G]["component_of"], {"variable_id": COLOUR, "name": "Colour", "kind": "color", "label": "G", "index": 1, "count": 3})
        self.assertNotIn("range", found[C_R])                       # 0 to 1 already

    def test_a_lightact_colour_has_alpha_as_its_fourth_value_and_a_size_has_two(self):
        found = self.variables()
        self.assertEqual([found[i]["component_of"]["label"] for i in (T_R, T_G, T_B, T_A)], ["R", "G", "B", "A"])
        self.assertEqual(found[T_A]["current_value"], 1.0)
        self.assertEqual([(found[i]["name"], found[i]["range"], found[i]["current_value"], found[i]["component_of"]["kind"]) for i in (S_X, S_Y)],
                         [("Resolution X", {"min": 1, "max": 30720, "whole": True}, 1920.0, "vector"), ("Resolution Y", {"min": 1, "max": 30720, "whole": True}, 1080.0, "vector")])

    def test_a_switch_is_a_choice_of_off_and_on(self):
        v = self.variables()[RESTART]
        self.assertEqual((v["reference"]["kind"], v["reference"]["options"], v["reference"]["current"], v["reference"]["keyed"]),
                         ("enum", [{"id": 0, "name": "Off"}, {"id": 1, "name": "On"}], 1, False))

    def test_a_menu_with_names_is_a_choice_of_its_names_whatever_its_range_says(self):
        found = self.variables()
        self.assertEqual([(o["id"], o["name"]) for o in found[TWOTONE]["reference"]["options"]], [(0, "Speed"), (1, "Age"), (2, "Random")])
        self.assertEqual(([(o["id"], o["name"]) for o in found[FRAMES]["reference"]["options"]], found[FRAMES]["reference"]["current"]), ([(0, "Every frame"), (1, "Every 2nd frame")], 0))
        self.assertEqual((found[TWOTONE]["reference"]["menu"], found[FRAMES]["reference"]["menu"]), (True, True))   # the page predicts the same heights
        self.assertFalse(found[FRAMES]["import_supported"])                     # not a slider of -100 to 100
        self.assertEqual((found[OUTPUT]["import_supported"], found[OUTPUT].get("reference")), (False, None))
        self.assertIn("one entry", found[OUTPUT]["unsupported_reason"])

    def test_a_menu_with_names_is_keyed_by_its_place_among_them(self):
        # LightAct 4.18.0 plays entry round(height x the number of names), the last one at most: 41 heights on four menus, no miss
        ref = lambda i, c, keys: {"name": "menu", "kind": "enum", "layer_id": LAYER, "variable_id": i, "curve_id": c, "duration_seconds": DURATION, "keys": keys}
        out, by_id = self.export({"schema": "strukture.lightact-curve-bundle.v1", "packages": [], "references": [ref(TWOTONE, TWOTONE_CURVE, [[0.0, 0], [2.0, 1], [6.0, 2]]), ref(FRAMES, 6063, [[0.0, 1]])]})
        self.assertTrue(out["ok"], out.get("error"))
        self.assertEqual([round(k[1], 6) for k in by_id[TWOTONE_CURVE]["Keys"]], [0.0, 0.0, 0.333333, 0.333333, 0.666667, 0.666667])
        self.assertEqual([k[1] for k in by_id[6063]["Keys"]], [0.5, 0.5])
        self.assertEqual(by_id[FRAMES]["Data"]["SrcData"], show_var(FRAMES)["Data"]["SrcData"])

    def test_the_layers_own_start_and_switch_off_stay_out(self):
        found = self.variables()
        for i in (START, DISABLED):
            self.assertFalse(found[i]["import_supported"])
            self.assertIsNone(found[i].get("reference"))
            self.assertIn("layer's own", found[i]["unsupported_reason"])

    def test_on_a_layer_placed_later_none_of_them_is_offered(self):
        data = show()
        next(l for l in data["Groups"][0]["Timelines"][0]["Layers"] if l["LAId"] == LAYER)["Pos"][0] = 4.0
        found = self.variables(data)
        for i in (ORBIT, WIDTH, C_R, T_A, RESTART):
            self.assertFalse(found[i]["import_supported"], i)
            self.assertIsNone(found[i].get("reference"), i)
        self.assertIn("nonzero start", found[ORBIT]["unsupported_reason"])

    def test_a_build_with_no_writer_offers_none_of_them(self):
        found = self.variables(dict(show(), Version="4.99.0-0-g000000000"))
        for i in (ORBIT, WIDTH, C_R):
            self.assertFalse(found[i]["import_supported"], i)

    def test_an_osc_address_of_one_value_of_a_colour_names_that_value(self):
        data = show()
        data["OSC"] = {"Table": [{"Address.root": "/look/green", "Variable": COLOUR, "Component": 1, "Label": "", "Regenerate": False},
                                 {"Address.root": "/look/orbit", "Variable": ORBIT, "Component": 0, "Label": "", "Regenerate": False}]}
        path = write_project(self.folder, data, "Osc.la")[0]
        rows = self.run_ok({"command": "catalog", "project": str(path)})["osc_in"]
        self.assertEqual([(r["address"], r["variable_id"], r["variable"], r["current_value"]) for r in rows], [("/look/green", C_G, "Colour G", 0.5), ("/look/orbit", ORBIT, "Orbit", 90.0)])

    def test_a_picture_is_not_a_number(self):
        data = show()
        next(o for o in adapter._objects(data) if o.get("LAId") == RATE)["Type"] = 7
        self.assertIn("holds a picture, not a number", self.variables(data)[RATE]["unsupported_reason"])

    # ---- what is written

    def test_a_lane_is_written_as_the_height_over_the_range_beside_an_ordinary_one(self):
        out, by_id = self.export(self.package([self.one("Orbit", ORBIT, 6002), self.one("Width", WIDTH, 6004), self.one("Opacity", 4001, 4002)]))
        self.assertTrue(out["ok"], out.get("error"))
        want = [[0.0, 0.0, SENTINEL, 1], [0.5, 1.0, SENTINEL, 1], [1.0, 0.25, SENTINEL, 0]]
        self.assertEqual([by_id[i]["Keys"] for i in (6002, 6004, 4002)], [want, want, want])
        self.assertEqual([by_id[i]["InputSource"] for i in (ORBIT, WIDTH, 4001)], [1, 1, 3])
        self.assertEqual((by_id[ORBIT]["Data"], by_id[WIDTH]["Data"]["SrcData"]["Max"]), (show_var(ORBIT)["Data"], [3840]))

    def test_the_report_names_the_control_that_was_asked_for(self):
        report = self.plan(self.package([self.one("Colour R", C_R, C_R), self.one("Orbit", ORBIT, 6002)]))
        asked = [(c["parameter"], c["variable_id"], c["curve_id"]) for c in report["changes"] if not c.get("kept")]
        self.assertEqual(asked, [("Colour R", C_R, C_R), ("Orbit", ORBIT, 6002)])

    def test_a_whole_colour_is_written_curve_by_curve(self):
        parameter = {"name": "Tint", "kind": "color", "components": [
            {"name": n, "variable_id": i, "curve_id": i, "keys": copy.deepcopy(RAMP if n != "A" else FLAT)} for n, i in (("R", T_R), ("G", T_G), ("B", T_B), ("A", T_A))]}
        out, by_id = self.export(self.package([parameter]))
        self.assertTrue(out["ok"], out.get("error"))
        self.assertEqual([by_id[i]["Keys"][1][1] for i in (T_R, T_G, T_B, T_A)], [1.0, 1.0, 1.0, 0.75])
        self.assertEqual(by_id[TINT]["InputSource"], 3)

    def test_a_value_of_a_colour_no_lane_drives_keeps_what_it_is(self):
        # one switch plays all of a colour's curves: G and B would jump to LightAct's resting 0.5
        out, by_id = self.export(self.package([self.one("Colour R", C_R, C_R)]))
        self.assertTrue(out["ok"], out.get("error"))
        self.assertEqual([[k[1] for k in by_id[i]["Keys"]] for i in (C_G, C_B)], [[0.5, 0.5], [1.0, 1.0]])
        self.assertEqual(by_id[COLOUR]["InputSource"], 1)
        self.assertEqual(by_id[COLOUR]["Data"], show_var(COLOUR)["Data"])

    def test_a_value_lightact_already_plays_keys_on_is_left_alone(self):
        data = show()
        var = next(o for o in adapter._objects(data) if o.get("LAId") == COLOUR)
        var["InputSource"] = 1
        var["VariableCurve"]["Curves"][1]["Keys"] = [[0.0, 0.1, SENTINEL, 1], [1.0, 0.9, SENTINEL, 1]]
        self.path, self.raw = write_project(self.folder, data)
        self.sha = hashlib.sha256(self.raw).hexdigest()
        _out, by_id = self.export(self.package([self.one("Colour R", C_R, C_R)]))
        self.assertEqual(by_id[C_G]["Keys"], [[0.0, 0.1, SENTINEL, 1], [1.0, 0.9, SENTINEL, 1]])

    def test_a_switch_is_keyed_off_and_on(self):
        ref = {"name": "Restart", "kind": "enum", "layer_id": LAYER, "variable_id": RESTART, "curve_id": RESTART_CURVE, "duration_seconds": DURATION, "keys": [[0.0, 0], [2.0, 1], [6.0, 0]]}
        out, by_id = self.export({"schema": "strukture.lightact-curve-bundle.v1", "packages": [], "references": [ref]})
        self.assertTrue(out["ok"], out.get("error"))
        self.assertEqual([k[1] for k in by_id[RESTART_CURVE]["Keys"]], [0.0, 0.0, 1.0, 1.0, 0.0, 0.0])
        self.assertEqual((by_id[RESTART]["InputSource"], by_id[RESTART]["Data"]["SrcData"]["Value"]), (1, True))

    def plan(self, package: dict) -> dict:
        path = self.folder / "plan.json"
        path.write_text(json.dumps(package), encoding="utf-8")
        return self.run_ok({"command": "validate", "project": str(self.path), "package": str(path)})

    def refused(self, package: dict) -> str:
        out, _ = self.export(package)
        self.assertFalse(out["ok"])
        self.assertEqual([p.name for p in self.folder.glob("*__curves_*")], [])
        return out["error"]["code"]

    def test_what_cannot_be_written_is_refused_and_nothing_is(self):
        self.assertEqual(self.refused(self.package([self.one("Rate", RATE, 6006)])), "UNSUPPORTED_NATIVE_TYPE")
        self.assertEqual(self.refused(self.package([self.one("Start", START, START_CURVE)])), "UNSUPPORTED_NATIVE_TYPE")
        self.assertEqual(self.refused(self.package([self.one("Colour", COLOUR, C_R)])), "UNSUPPORTED_NATIVE_TYPE")
        self.assertEqual(self.refused(self.package([self.one("Orbit", ORBIT, 6004)])), "AMBIGUOUS_DESTINATION")
        self.assertEqual(self.refused(self.package([self.one("a", C_R, C_R), self.one("b", C_R, C_R)])), "DUPLICATE_DESTINATION")
        self.assertEqual(self.refused(self.package([self.one("Orbit", ORBIT, 6002, [[0.0, 0.0, "linear"], [DURATION, 1.5, "hold"]])])), "INVALID_KEYS")
        self.assertEqual(self.refused(dict(self.package([self.one("Orbit", ORBIT, 6002)]), duration_seconds=5.0)), "DURATION_MISMATCH")
        stale = self.package([self.one("Orbit", ORBIT, 6002)])
        stale["target"]["project_sha256"] = "0" * 64
        self.assertEqual(self.refused(stale), "STALE_PROJECT")
        wrong_track = self.package([self.one("Orbit", ORBIT, 6002)])
        wrong_track["target"]["track_id"] = 12
        self.assertEqual(self.refused(wrong_track), "AMBIGUOUS_DESTINATION")

    # ---- read back, and the graph

    def test_the_keys_of_a_wide_slider_and_of_one_value_of_a_colour_are_read(self):
        data = show()
        for o in adapter._objects(data):
            if o.get("LAId") in (ORBIT, COLOUR):
                o["InputSource"] = 1
            if o.get("LAId") in (6002, C_B):
                o["Keys"] = [[0.0, 0.25, SENTINEL, 1], [1.0, 0.75, SENTINEL, 0]]
        path, _raw = write_project(self.folder, data, "Keyed.la")
        found = self.variables(data)
        self.assertEqual((found[ORBIT]["lightact_keys"], found[C_B]["lightact_keys"], found[C_R]["lightact_keys"]),
                         ({"keys": 2, "plays": True, "varies": True}, {"keys": 2, "plays": True, "varies": True}, {"keys": 2, "plays": True, "varies": False}))
        read = self.run_ok({"command": "curve-keys", "project": str(path), "variable_ids": [C_B, ORBIT]})["controls"]
        self.assertEqual([(c["variable_id"], c["curve_id"], c["keys"]) for c in read], [(C_B, C_B, [[0.0, 0.25, 1], [1.0, 0.75, 0]]), (ORBIT, 6002, [[0.0, 0.25, 1], [1.0, 0.75, 0]])])

    def test_what_a_colour_drives_is_said_for_each_of_its_values(self):
        report = self.run_ok({"command": "bindings", "project": str(self.path), "layer_id": LAYER})
        rows = {v["variable_id"]: v for v in report["variables"]}
        self.assertEqual([rows[C_G]["variable_name"], rows[C_G]["consumers"][0]["node_name"], rows[C_G]["consumers"]], ["Colour G", "Render Texture", rows[COLOUR]["consumers"]])

    def test_the_module_ships_with_the_app(self):
        cmake = Path(la_controls.__file__).resolve().parents[2] / "cpp" / "juce_app" / "CMakeLists.txt"
        self.assertIn("la_controls.py", cmake.read_text(encoding="utf-8"))


def show_var(variable_id: int) -> dict:
    return next(o for o in adapter._objects(show()) if o.get("LAId") == variable_id)


if __name__ == "__main__":
    unittest.main()
