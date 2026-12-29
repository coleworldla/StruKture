"""SEND TO OPEN LIGHTACT: the layer that makes a running LightAct open the exported project.

LightAct 4.18.0 crashed on a layer without the General and DMX settings every layer has (2026-12-29), so the layer is
made from a real one of the project: these tests hold it to that.
"""
from __future__ import annotations

import copy
import json
import tempfile
import unittest
from pathlib import Path

import fixtures                                             # noqa: F401 - puts the helper on the path

import la_open_layer
import strukture_lightact
from la_transaction import ExportError
from lightact_adapter import curve_import as adapter

SAMPLE = Path(__file__).resolve().parent / "samples" / "la_timeline_sample_417_start.la"
TARGET = "C:/Shows/Northline__curves_20261229T192519045Z_d71407a4.la"


def layers(project: dict) -> list[dict]:
    return [layer for g in project["Groups"] for t in g["Timelines"] for layer in t["Layers"]]


def general(variables: list[dict]) -> dict:
    return {v["Name"]: v for v in variables[0]["Vars"]}


class OpenLayer(unittest.TestCase):
    def setUp(self):
        self.project = adapter._decode(SAMPLE.read_bytes())

    def test_it_holds_one_repeating_trigger_wired_to_open_project_file(self):
        data = la_open_layer.open_layer(self.project, TARGET)["Data"]
        run, opens = data["Nodes"]
        self.assertEqual([(n["_name"], n["Type"]) for n in (run, opens)], [("Run Every", 116), ("Open Project File", 160)])
        self.assertEqual(opens["Inputs"][0]["Data"]["Value"], TARGET)
        (wire,) = data["Connections"]
        self.assertEqual((wire["Node0"], wire["Node1"]), (run["Outputs"][0]["ID"], opens["InLife"]["ID"]))

    def test_it_is_a_whole_layer_with_the_settings_of_a_real_one(self):
        source = layers(self.project)[0]
        layer = la_open_layer.open_layer(self.project, TARGET)
        self.assertEqual([d["Label"] for d in layer["Data"]["Variables"]], ["General", "DMX"])
        self.assertEqual([[v["Name"] for v in d["Vars"]] for d in layer["Data"]["Variables"]],
                         [[v["Name"] for v in d["Vars"]] for d in source["Setup"]["Variables"][:2]])
        self.assertEqual((layer["Version"], layer["VersionTag"], layer["Source"]), (self.project["Version"], self.project["VersionTag"], "LayerLayouts"))
        self.assertEqual({n["LAType"] for n in layer["Data"]["Nodes"]}, {source["Setup"]["Nodes"][0]["LAType"]})
        self.assertEqual({c["LAType"] for c in layer["Data"]["Connections"]}, {source["Setup"]["Connections"][0]["LAType"]})
        self.assertEqual({x["Window"] for x in layer["Data"]["Nodes"] + layer["Data"]["Connections"]}, {source["LAId"]})

    def test_a_disabled_or_renamed_source_layer_makes_no_difference(self):
        for layer in layers(self.project):
            for v in layer["Setup"]["Variables"][0]["Vars"]:
                if v["Name"] == "Disabled":
                    v["Data"]["SrcData"]["Value"] = True
        settings = general(la_open_layer.open_layer(self.project, TARGET)["Data"]["Variables"])
        self.assertIs(settings["Disabled"]["Data"]["SrcData"]["Value"], False)
        self.assertEqual(settings["Name"]["Data"]["SrcData"]["Value"], la_open_layer.NAME)

    def test_a_layer_whose_disabled_plays_a_curve_is_not_the_source(self):
        first, second = layers(self.project)[:2]
        next(v for v in first["Setup"]["Variables"][0]["Vars"] if v["Name"] == "Disabled")["InputSource"] = 3
        self.assertEqual(la_open_layer.open_layer(self.project, TARGET)["Data"]["Nodes"][0]["Window"], second["LAId"])

    def test_ids_and_pins_are_its_own(self):
        data = la_open_layer.open_layer(self.project, TARGET)["Data"]
        ids = la_open_layer._ids(data)
        self.assertEqual(len(ids), len(set(ids)))
        pins = [p["ID"] for n in data["Nodes"] for p in [*n["Inputs"], *n["Outputs"], *(n[k] for k in ("InLife", "OutLife") if k in n)]]
        self.assertEqual(len(pins), len(set(pins)))
        for n in data["Nodes"]:
            for p in [*n["Inputs"], *n["Outputs"], *(n[k] for k in ("InLife", "OutLife") if k in n)]:
                self.assertEqual(p["Parent"], n["LAId"])

    def test_the_project_it_reads_is_not_changed(self):
        before = copy.deepcopy(self.project)
        la_open_layer.open_layer(self.project, TARGET)
        self.assertEqual(self.project, before)

    def test_a_project_without_an_ordinary_layer_is_refused(self):
        for t in (t for g in self.project["Groups"] for t in g["Timelines"]):
            t["Layers"] = []
        with self.assertRaises(ExportError) as caught:
            la_open_layer.open_layer(self.project, TARGET)
        self.assertEqual(caught.exception.code, "INVALID_REQUEST")

    def test_the_command_fills_the_job_file_and_nothing_beside_the_project(self):
        with tempfile.TemporaryDirectory() as show, tempfile.TemporaryDirectory() as job:
            target, out = Path(show) / "Northline.la", Path(job) / "open.lay"
            target.write_bytes(SAMPLE.read_bytes())
            out.write_text("")
            answer = strukture_lightact.run({"command": "open-layer", "project": str(target), "out": str(out)})
            self.assertTrue(answer["ok"], answer)
            self.assertEqual(Path(answer["result"]["path"]), out)
            layer = json.loads(out.read_text(encoding="utf-8"))
            self.assertEqual(Path(layer["Data"]["Nodes"][1]["Inputs"][0]["Data"]["Value"]), target)
            self.assertEqual([p.name for p in Path(show).iterdir()], ["Northline.la"])

    def test_lightact_is_told_the_path_as_it_was_asked_for(self):
        # a mapped drive stays one: resolved, LightAct would go on with a network path it never had
        with tempfile.TemporaryDirectory() as tmp:
            show = Path(tmp) / "Show"
            show.mkdir()
            (show / "Northline.la").write_bytes(SAMPLE.read_bytes())
            out = Path(tmp) / "open.lay"
            out.write_text("")
            asked = f"{Path(tmp).as_posix()}/Show/../Show/Northline.la"
            answer = strukture_lightact.run({"command": "open-layer", "project": asked, "out": str(out)})
            self.assertTrue(answer["ok"], answer)
            self.assertEqual(json.loads(out.read_text(encoding="utf-8"))["Data"]["Nodes"][1]["Inputs"][0]["Data"]["Value"], asked)

    def test_the_command_never_makes_a_file_or_writes_over_a_project(self):
        with tempfile.TemporaryDirectory() as tmp:
            target = Path(tmp) / "Northline.la"
            target.write_bytes(SAMPLE.read_bytes())
            for out in (str(Path(tmp) / "new.lay"), str(target), None):
                answer = strukture_lightact.run({"command": "open-layer", "project": str(target), "out": out})
                self.assertEqual(answer["error"]["code"], "INVALID_REQUEST", out)
            self.assertEqual(target.read_bytes(), SAMPLE.read_bytes())


if __name__ == "__main__":
    unittest.main()
