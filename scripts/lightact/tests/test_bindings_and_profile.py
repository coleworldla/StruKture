from __future__ import annotations

import hashlib
import io
import json
import tempfile
import unittest
import zipfile
from pathlib import Path

import fixtures
from fixtures import ATTR_OPACITY, ATTR_TINT, ATTR_X, ATTR_Y, COMPOSITION_GUID, NOTCH_XML, project, write_block

import la_bindings
import la_reference
import notch_profile
import strukture_lightact
from notch_profile import BlockFormatError, build_profile


def inspect(data: dict, folder: Path, index=notch_profile.block_index) -> dict:
    return la_bindings.inspect_bindings(data, project_sha256="ab" * 32, project_dir=folder, layer_id=100, block_index=index)


def status(report: dict) -> dict:
    return {v["variable_name"]: v["status"] for v in report["variables"]}


class Bindings(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self._tmp.cleanup)
        self.folder = Path(self._tmp.name)
        self.block = write_block(self.folder / "Block.dfxdll")
        self.block_sha = hashlib.sha256(self.block.read_bytes()).hexdigest()

    def test_direct_wiring_is_found_by_ids_and_resolved_to_block_composition_and_attribute(self):
        report = inspect(project(self.block.as_posix()), self.folder)
        self.assertEqual(report["schema"], "strukture.lightact-bindings.v1")
        node = report["notch_nodes"][0]
        self.assertEqual((node["node_id"], node["asset_id"], node["block_exists"], node["block_sha256"]), (150, 300, True, self.block_sha))
        self.assertEqual((node["composition_index"], node["composition_name"], node["composition_guid"]), (1, "Fathom", COMPOSITION_GUID))
        # the group header pin repeats its first child's Attribute and is not an input
        self.assertEqual([i["attribute_id"] for i in node["inputs"]], [ATTR_OPACITY, ATTR_X, ATTR_Y, ATTR_TINT])
        self.assertTrue(all(i["active_export_in_block"] for i in node["inputs"]))
        by_name = {v["variable_name"]: v for v in report["variables"]}
        self.assertEqual(by_name["block_a_opacity"]["status"], "direct")
        self.assertEqual(by_name["block_a_opacity"]["targets"], [{"node_id": 150, "attribute_id": ATTR_OPACITY, "input_name": "block_a_opacity"}])
        self.assertEqual(by_name["block_a_x"]["status"], "direct")                  # its connection is stored output-last: direction comes from the pins
        self.assertEqual(by_name["block_a_y"]["status"], "indirect")                # through a Multiply node: the raw value does not reach Notch
        self.assertIn("Multiply", by_name["block_a_y"]["evidence"])
        self.assertEqual(by_name["unused_z"]["status"], "unconnected")
        self.assertEqual(next(i for i in node["inputs"] if i["attribute_id"] == ATTR_Y)["source"], "other")

    def test_anything_that_can_override_a_variable_makes_it_ambiguous(self):
        data = project(self.block.as_posix())
        data["LayerConnections"] = [{"LAId": 900, "LAType": 33, "dstLayer": 100, "dstVariable": 1001, "srcLayer": 200, "srcVariable": 2001, "Enabled": True},
                                    {"LAId": 901, "LAType": 33, "dstLayer": 100, "dstVariable": 1003, "Enabled": False}]
        self.assertEqual(status(inspect(data, self.folder))["block_a_opacity"], "ambiguous")
        self.assertEqual(status(inspect(data, self.folder))["block_a_x"], "direct")     # a disabled layer connection changes nothing
        data = project(self.block.as_posix())
        setup = data["Groups"][0]["Timelines"][0]["Layers"][0]["Setup"]
        setup["Nodes"].append({"LAId": 190, "LAType": 2, "Type": 8, "_name": "Reference", "Inputs": [fixtures.pin("sIn", 190, output=False)], "Outputs": [], "Data": {"Parent": 1001}})
        self.assertEqual(status(inspect(data, self.folder))["block_a_opacity"], "ambiguous")   # a setter writes to it
        data = project(self.block.as_posix())
        setup = data["Groups"][0]["Timelines"][0]["Layers"][0]["Setup"]
        setup["Connections"].append(fixtures.link(195, "gOpacity", "mB"))                   # the same getter also feeds a math node
        self.assertEqual(status(inspect(data, self.folder))["block_a_opacity"], "ambiguous")

    def test_a_block_that_does_not_match_is_reported_not_guessed(self):
        # another revision of the block: the opacity id changed although the name did not
        other = write_block(self.folder / "Other.dfxdll", {"Demolition.script": NOTCH_XML.replace(ATTR_OPACITY, "Current Value::Attributes::ZZZZ9999").encode()})
        report = inspect(project(other.as_posix()), self.folder)
        opacity = next(v for v in report["variables"] if v["variable_name"] == "block_a_opacity")
        self.assertEqual(opacity["status"], "ambiguous")
        self.assertIn("not an active export", opacity["evidence"])
        # the composition the project selects is not the one at that index in the block
        shuffled = write_block(self.folder / "Shuffled.dfxdll", {"Demolition.script": NOTCH_XML.replace('name="Template"', 'name="Fathom2"').replace('name="Fathom"', 'name="Template"').replace('name="Fathom2"', 'name="Fathom"').encode()})
        report = inspect(project(shuffled.as_posix()), self.folder)
        self.assertIsNone(report["notch_nodes"][0]["composition_guid"])
        self.assertTrue(any("index" in w for w in report["warnings"]))

    def test_a_moved_show_folder_resolves_the_block_through_the_repository(self):
        repo = self.folder / "Assets" / "Notch"
        repo.mkdir(parents=True)
        write_block(repo / "Block.dfxdll")
        report = inspect(project("D:/old/machine/Block.dfxdll"), self.folder)
        self.assertTrue(report["notch_nodes"][0]["block_exists"])
        self.assertTrue(report["notch_nodes"][0]["block_resolved_path"].endswith("Assets/Notch/Block.dfxdll"))
        missing = inspect(project("D:/old/machine/Block.dfxdll"), self.folder / "elsewhere")
        self.assertFalse(missing["notch_nodes"][0]["block_exists"])
        self.assertIsNone(missing["notch_nodes"][0]["composition_guid"])                  # no block, no GUID: never a guess

    def test_a_4_17_project_keeps_only_the_blocks_file_name_and_it_still_resolves(self):
        """LightAct 4.17.0 (measured 2026-11-18 on 42 assets of a show saved by 4.16.5 and then 4.17.0) drops `Path` from an
        asset and its versions and keeps the file name on the version's proxy; Assets\\<Repository>\\<Filename> is the file.
        Its graph nodes are LAType 50 and connections 52 - read by their pins as before."""
        repo = self.folder / "Assets" / "Notch"
        repo.mkdir(parents=True)
        write_block(repo / "Block.dfxdll")
        data = project("")
        data["Version"] = "4.17.0-0-ga53e80a17"
        asset = next(a for a in data["RAssets"] if a["LAId"] == 300)
        del asset["Path"]
        asset["Versions"] = [{"LAId": 301, "LAType": 46, "Version": "No version", "ProxyList": [{"LAId": 302, "LAType": 45, "Filename": "Block.dfxdll", "Scale": 1}]}]
        setup = data["Groups"][0]["Timelines"][0]["Layers"][0]["Setup"]
        for n in setup["Nodes"]:
            n["LAType"] = 50
        for c in setup["Connections"]:
            c["LAType"] = 52
        report = inspect(data, self.folder)
        node = report["notch_nodes"][0]
        self.assertTrue(node["block_exists"])
        self.assertTrue(node["block_resolved_path"].endswith("Assets/Notch/Block.dfxdll"))
        self.assertEqual(node["composition_name"], "Fathom")
        self.assertEqual(status(report)["block_a_opacity"], "direct")
        self.assertFalse(inspect(data, self.folder / "elsewhere")["notch_nodes"][0]["block_exists"])

    def test_a_curve_driven_composition_or_a_disagreeing_node_note_is_not_certified(self):
        data = project(self.block.as_posix())
        layer_var = data["Groups"][0]["Timelines"][0]["Layers"][0]["Setup"]["Variables"][0]["Vars"][5]
        layer_var["InputSource"] = 3
        report = inspect(data, self.folder)
        self.assertIsNone(report["notch_nodes"][0]["composition_guid"])
        self.assertTrue(any("curve-driven" in w for w in report["warnings"]))
        data = project(self.block.as_posix())
        data["Groups"][0]["Timelines"][0]["Layers"][0]["Setup"]["Nodes"][0]["Data"]["Layer"] = "'Template'"
        self.assertIsNone(inspect(data, self.folder)["notch_nodes"][0]["composition_name"])

    def test_a_repeated_pin_id_or_an_unknown_layer_is_refused(self):
        data = project(self.block.as_posix())
        nodes = data["Groups"][0]["Timelines"][0]["Layers"][0]["Setup"]["Nodes"]
        nodes[2]["Outputs"][0]["ID"] = "gX"
        with self.assertRaises(ValueError):
            inspect(data, self.folder)
        with self.assertRaises(ValueError):
            la_bindings.inspect_bindings(project(), project_sha256="0" * 64, project_dir=self.folder, layer_id=12345)

    def test_a_layer_without_a_notch_node_says_so(self):
        report = la_bindings.inspect_bindings(project(), project_sha256="0" * 64, project_dir=self.folder, layer_id=200)
        self.assertEqual(report["notch_nodes"], [])
        self.assertEqual(status(report), {"block_a_opacity": "not_notch"})

    def test_an_ordinary_video_layer_reports_what_each_control_drives_without_any_notch(self):
        report = la_bindings.inspect_bindings(project(), project_sha256="0" * 64, project_dir=self.folder, layer_id=400, block_index=None)
        self.assertEqual((report["notch_nodes"], report["warnings"]), ([], []))
        opacity, unread = (next(v for v in report["variables"] if v["variable_name"] == n) for n in ("Opacity", "Unread"))
        self.assertEqual((opacity["status"], opacity["variable_group_name"], opacity["overwritten"]), ("not_notch", "Render", False))
        # both getters count, whichever way round a connection was stored: Opacity of Render Texture is the evidence for "video opacity"
        self.assertEqual(sorted((c["input_name"], c["node_name"], c["node_id"]) for c in opacity["consumers"]),
                         [("Input", "Larger", 470), ("Opacity", "Render Texture", 450)])
        self.assertTrue(all(c["notch_attribute_id"] is None for c in opacity["consumers"]))
        self.assertEqual(unread["consumers"], [])                                # a valid control nothing reads: exportable, its effect not certified
        notch = inspect(project(self.block.as_posix()), self.folder)
        by_name = {v["variable_name"]: v for v in notch["variables"]}
        self.assertEqual(by_name["block_a_opacity"]["consumers"][0]["notch_attribute_id"], ATTR_OPACITY)
        self.assertEqual([c["node_name"] for c in by_name["block_a_y"]["consumers"]], ["Multiply"])


class Profile(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self._tmp.cleanup)
        self.folder = Path(self._tmp.name)

    def test_exact_identities_active_and_disabled_and_what_cannot_be_a_curve(self):
        block = write_block(self.folder / "Nate.dfxdll")
        profile = build_profile(block)
        self.assertEqual(profile["schema"], "strukture.notch-profile.v1")
        self.assertEqual(profile["source"]["sha256"], hashlib.sha256(block.read_bytes()).hexdigest())   # the whole file, not the XML
        self.assertEqual(profile["source"]["xmlSha256"], hashlib.sha256(NOTCH_XML.encode()).hexdigest())
        self.assertEqual((profile["source"]["notchBuild"], profile["source"]["timeBase"], profile["source"]["xmlMember"]), ("1.0.2.017 : RFX", "6000", "Demolition.script"))
        self.assertEqual([(c["xmlIndex"], c["name"], len(c["parameters"])) for c in profile["compositions"]], [(0, "Template", 0), (1, "Fathom", 6)])
        fathom = {p["name"]: p for p in profile["compositions"][1]["parameters"]}
        opacity, ghost = fathom["block_a_opacity"], fathom["ghost count"]
        self.assertEqual(opacity["xmlUniqueId"], ATTR_OPACITY)                                          # literal, case-preserved
        self.assertTrue(opacity["activeExport"])
        self.assertFalse(ghost["activeExport"])                                                         # same effect, another property: never bound
        self.assertEqual(ghost["xmlUniqueId"], "Value::Attributes::AAAA0001")
        self.assertEqual((opacity["propertyName"], opacity["propertyGroup"], opacity["ownerGuid"], opacity["ownerName"]), ("Current Value", "Attributes", "AAAA0001", "block_a_opacity"))
        self.assertEqual(opacity["storedValue"], {"raw": "1.000000", "parsed": [1.0]})
        self.assertEqual(fathom["block_a_x"]["range"], {"min": -2.0, "max": 2.0, "rawMin": "-2.000000", "rawMax": "2.000000"})
        tint = fathom["Global Tint Colour"]
        self.assertEqual((tint["channels"], tint["valueKind"], tint["semanticType"]), (4, "numbers", "vector"))   # four channels are not called a colour
        self.assertEqual([m["label"] for m in tint["componentMappings"]], ["", "", "", ""])
        self.assertEqual(tint["storedValue"]["parsed"], [0.5, 0.5, 0.5, 0.0])
        video = fathom["Video"]
        self.assertEqual((video["valueKind"], video["range"]["min"], video["storedValue"]["parsed"]), ("resource", None, None))
        self.assertIn("resource", video["unsupportedReason"])
        index = notch_profile.block_index(block, profile["source"]["sha256"])
        self.assertEqual(index["compositions"][1]["exported_ids"], {ATTR_OPACITY, ATTR_X, ATTR_Y, ATTR_TINT, "Video::Attributes::AAAA0005"})

    def test_a_file_name_is_not_an_identity(self):
        a = build_profile(write_block(self.folder / "Mara_Vell.dfxdll"))
        (self.folder / "again").mkdir()
        b = build_profile(write_block(self.folder / "again" / "Mara_Vell.dfxdll",                       # a re-export under the same file name
                                      {"Demolition.script": NOTCH_XML.replace(ATTR_OPACITY, "Current Value::Attributes::BBBB0001").encode()}))
        self.assertEqual(a["source"]["fileName"], b["source"]["fileName"])
        self.assertNotEqual(a["source"]["sha256"], b["source"]["sha256"])
        names = lambda p: {x["name"]: x["xmlUniqueId"] for x in p["compositions"][1]["parameters"]}    # noqa: E731
        self.assertNotEqual(names(a)["block_a_opacity"], names(b)["block_a_opacity"])

    def test_unreadable_or_unsafe_metadata_is_refused(self):
        cases = {
            "not an archive": lambda p: p.write_bytes(b"MZ" + b"\x00" * 2048),
            "no metadata member": lambda p: write_block(p, {"something.else": b"x"}),
            "two metadata members": lambda p: write_block(p, {"Demolition.script": NOTCH_XML.encode(), "sub/demolition.SCRIPT": NOTCH_XML.encode()}),
            "malformed": lambda p: write_block(p, {"Demolition.script": b"<Demolition><Scene></Demolition>"}),
            "doctype": lambda p: write_block(p, {"Demolition.script": b'<?xml version="1.0"?><!DOCTYPE d [<!ENTITY x "y">]><Demolition><Scene><Layer guid="g" name="n"/></Scene></Demolition>'}),
            "wrong root": lambda p: write_block(p, {"Demolition.script": b"<Other><Scene><Layer guid='g'/></Scene></Other>"}),
            "no compositions": lambda p: write_block(p, {"Demolition.script": b"<Demolition><Scene/></Demolition>"}),
        }
        for name, make in cases.items():
            with self.subTest(case=name):
                path = self.folder / f"{name.replace(' ', '_')}.dfxdll"
                make(path)
                with self.assertRaises(BlockFormatError):
                    build_profile(path)

    def test_limits_hold(self):
        block = write_block(self.folder / "big.dfxdll")
        for limits in ({"max_xml_bytes": 512}, {"max_nodes": 5}, {"max_depth": 3}, {"max_zip_entries": 1}, {"max_inflation_ratio": 1}):
            with self.subTest(limits=limits), self.assertRaises(BlockFormatError):
                build_profile(block, limits)
        with self.assertRaises(ValueError):
            build_profile(block, {"max_file_bytes": 100})
        self.assertEqual(len(build_profile(block, {"max_nodes": -5, "nonsense": 1})["compositions"]), 2)   # a bad override is ignored, not obeyed

    def test_an_encrypted_member_is_refused_before_it_is_read(self):
        raw = io.BytesIO()
        with zipfile.ZipFile(raw, "w", zipfile.ZIP_DEFLATED) as archive:
            archive.writestr("Demolition.script", NOTCH_XML.encode())
        data = bytearray(raw.getvalue())
        local = data.find(b"PK\x03\x04")
        central = data.find(b"PK\x01\x02")
        data[local + 6] |= 1                                                                             # general purpose bit 0: encrypted
        data[central + 8] |= 1
        path = self.folder / "locked.dfxdll"
        path.write_bytes(bytes(data))
        with self.assertRaises(BlockFormatError) as caught:
            build_profile(path)
        self.assertIn("encrypted", str(caught.exception))

    def test_nothing_is_extracted_or_executed(self):
        marker = self.folder / "ran.txt"
        payload = f"import pathlib; pathlib.Path(r'{marker}').write_text('x')".encode()
        block = write_block(self.folder / "b.dfxdll", {"Demolition.script": NOTCH_XML.encode(), "autorun.py": payload, "../escape.txt": b"x"})
        before = sorted(p.name for p in self.folder.iterdir())
        build_profile(block)
        self.assertEqual(sorted(p.name for p in self.folder.iterdir()), before)
        self.assertFalse(marker.exists())
        self.assertFalse((self.folder.parent / "escape.txt").exists())


class Cli(unittest.TestCase):
    def test_every_answer_is_a_result_file_with_a_code_never_a_traceback(self):
        with tempfile.TemporaryDirectory() as raw:
            folder = Path(raw)
            block = write_block(folder / "Block.dfxdll")
            la, _ = fixtures.write_project(folder, project(block.as_posix()))

            def call(request: dict) -> dict:
                (folder / "request.json").write_text(json.dumps(request), encoding="utf-8")
                self.assertEqual(strukture_lightact.main(["--request", str(folder / "request.json"), "--result", str(folder / "result.json")]), 0)
                return json.loads((folder / "result.json").read_text(encoding="utf-8"))

            self.assertTrue(call({"command": "selftest"})["result"]["vendored_intact"])
            catalog = call({"command": "catalog", "project": la.as_posix()})
            self.assertEqual(catalog["result"]["schema"], "lightact.curve-targets.v1")
            self.assertEqual(catalog["result"]["project_size"], la.stat().st_size)
            layer = catalog["result"]["groups"][0]["timelines"][0]["tracks"][1]["layers"][0]
            self.assertEqual([v["import_supported"] for v in layer["variables"]], [True, True, True, True, False, False, False])
            clip, late = catalog["result"]["groups"][0]["timelines"][0]["tracks"][0]["layers"]
            self.assertEqual([(v["variable_group_name"], v["name"], v["import_supported"], v["current_value"]) for v in clip["variables"]],
                             [("Render", "Opacity", True, 1.0), ("Render", "Unread", True, 0.2), ("Render", "Mapping", False, None), ("Render", "Blend mode", False, 0.0)])          # the saved value rides along for "create a lane from a control"
            # the Mapping is a reference: what it may point at (objects of a kind some layer already maps to), and what it points at now
            self.assertEqual(clip["variables"][2]["reference"], {"options": [{"id": 7001, "name": "Stage centre", "kind": 0}, {"id": 7002, "name": "IMAG left", "kind": 0}], "current": 7001, "keyed": False})
            self.assertNotIn("reference", clip["variables"][0])
            # a Blend mode is a numbered choice: 0..20, under the names of LightAct's own dropdown (they are in no project file)
            blend = clip["variables"][3]["reference"]
            self.assertEqual((blend["kind"], blend["min"], blend["max"], blend["current"], blend["keyed"], len(blend["options"])), ("enum", 0, 20, 0, False, 21))
            self.assertEqual([blend["options"][i] for i in (0, 1, 8, 17, 20)],
                             [{"id": 0, "name": "Normal"}, {"id": 1, "name": "Add"}, {"id": 8, "name": "ColorBurn"}, {"id": 17, "name": "Negation"}, {"id": 20, "name": "HSV Saturation"}])
            self.assertEqual(len({o["name"] for o in blend["options"]}), 21)
            # the names belong to THAT list: a control of the same enumerator with another range, or of an enumerator not known, is shown by number -
            # and a control that carries its own labels shows those
            def names(src):
                return [o["name"] for o in la_reference.enum_options({"Data": {"SrcData": src}})]
            self.assertEqual(names({"Enumerator": 6, "Min": [0], "Max": [21], "Labels": []})[:2], ["0", "1"])
            self.assertEqual(names({"Enumerator": 5, "Min": [0], "Max": [3], "Labels": []}), ["0", "1", "2", "3"])
            self.assertEqual(names({"Enumerator": 6, "Min": [0], "Max": [1], "Labels": ["'Off'", "On"]}), ["Off", "On"])
            self.assertEqual((late["start_seconds"], late["variables"][0]["import_supported"]), (4.0, False))
            self.assertIn("nonzero start", late["variables"][0]["unsupported_reason"])                   # a clip placed later is listed, with the reason, not offered
            self.assertEqual(sorted(p.name for p in folder.iterdir()), ["Block.dfxdll", "Show.la", "request.json", "result.json"])   # catalog wrote nothing
            self.assertEqual(call({"command": "bindings", "project": la.as_posix(), "layer_id": 100})["result"]["notch_nodes"][0]["composition_guid"], COMPOSITION_GUID)
            # several layers of a timeline in one call: one report each, in the order asked
            both = call({"command": "bindings", "project": la.as_posix(), "layer_ids": [400, 100]})["result"]
            self.assertEqual([(r["layer_id"], len(r["notch_nodes"])) for r in both["reports"]], [(400, 0), (100, 1)])
            self.assertEqual(both["reports"][1], call({"command": "bindings", "project": la.as_posix(), "layer_id": 100})["result"])
            self.assertEqual(both["project_sha256"], catalog["result"]["project_sha256"])
            self.assertEqual(call({"command": "notch-profile", "block": block.as_posix()})["result"]["compositions"][1]["name"], "Fathom")
            for request, code in (({"command": "nope"}, "INVALID_REQUEST"), ({"command": "catalog", "project": "relative.la"}, "INVALID_REQUEST"),
                                  ({"command": "catalog", "project": (folder / "missing.la").as_posix()}, "INVALID_REQUEST"),
                                  ({"command": "bindings", "project": la.as_posix(), "layer_id": "100"}, "INVALID_REQUEST"),
                                  ({"command": "bindings", "project": la.as_posix(), "layer_id": 4242}, "AMBIGUOUS_DESTINATION"),
                                  ({"command": "bindings", "project": la.as_posix(), "layer_ids": [100, 4242]}, "AMBIGUOUS_DESTINATION"),
                                  ({"command": "bindings", "project": la.as_posix(), "layer_ids": []}, "INVALID_REQUEST"),
                                  ({"command": "notch-profile", "block": la.as_posix()}, "UNSUPPORTED_BLOCK_FORMAT")):
                answer = call(request)
                self.assertFalse(answer["ok"])
                self.assertEqual(answer["error"]["code"], code, request)


class OscIn(unittest.TestCase):
    def test_the_projects_own_osc_in_list_comes_back_with_the_control_each_address_drives(self):
        from lightact_adapter import curve_import as adapter
        data = project()
        data["OSC"] = {"Table": [
            {"LAId": 9001, "LAType": 10, "Address.root": "/la/lv/Main/Notch/blockaopacity", "Label": "", "Variable": 1001, "Component": 0, "Regenerate": True},   # LightAct's own spelling: no underscores
            {"LAId": 9002, "LAType": 10, "Address.root": "/my/own/address", "Label": "fade", "Variable": 4001, "Component": 0, "Regenerate": False},               # typed by hand, on the video layer
            {"LAId": 9003, "LAType": 10, "Address.root": "/la/gv/something", "Label": "", "Variable": 424242, "Component": 0, "Regenerate": True},               # a global variable: listed, not resolved
            {"LAId": 9004, "LAType": 10, "Address.root": "no-slash", "Variable": 1003}, "not an entry"], "Control.Enable": False}
        catalog = adapter.inspect_project(data, project_sha256="0" * 64)
        rows = strukture_lightact.osc_in(data, catalog)
        self.assertEqual([r["address"] for r in rows], ["/la/lv/Main/Notch/blockaopacity", "/my/own/address", "/la/gv/something"])
        self.assertEqual({k: rows[0][k] for k in ("variable_id", "timeline", "layer", "layer_id", "variable_group", "variable", "native_type", "regenerate")},
                         {"variable_id": 1001, "timeline": "Main", "layer": "Notch", "layer_id": 100, "variable_group": "Notch", "variable": "block_a_opacity", "native_type": 1, "regenerate": True})
        self.assertEqual((rows[1]["layer"], rows[1]["variable"], rows[1]["label"], rows[1]["regenerate"]), ("Clip", "Opacity", "fade", False))
        self.assertEqual((rows[2]["variable_id"], rows[2]["timeline"], rows[2]["variable"]), (424242, None, None))
        # a project with no OSC section has an empty list, not an error
        self.assertEqual(strukture_lightact.osc_in(project(), catalog), [])


if __name__ == "__main__":
    unittest.main()
