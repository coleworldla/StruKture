"""CREATE TIMELINES: LightAct timelines and their sections from the songs of the set list, through the export transaction.

Measured on the five saves LightAct 4.16.5 made in tests/samples/ (NOTES.md there). The tests write INTO those saves:
  sample 1  Timeline 1 (LAId 2) and Timeline 2 (LAId 28), each with LightAct's untouched default Section 1
  sample 4  Timeline 1 and `samplesong` (LAId 28) with three sections made by hand (intro with a Start TC, verse 1, outro)
and check every record against what LightAct itself wrote - field for field, in its order, with its number types.
"""
from __future__ import annotations

import copy
import hashlib
import json
import random
import re
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

import fixtures
from fixtures import write_project

import la_timeline_format as fmt
import la_timelines
from unittest import mock
import la_transaction
import strukture_lightact
from la_transaction import ExportError, run_export, semantic_diff
from lightact_adapter import curve_import as adapter

BUNDLE = "strukture.lightact-curve-bundle.v1"
HELPER = Path(strukture_lightact.__file__)
SAMPLES = Path(__file__).resolve().parent / "samples"
BUILD = "4.16.5-0-g99f45723d"
WRITE = re.compile(r"(-?\d+\.\d+)")


def sample(n: int) -> dict:
    name = ["0_empty", "1_timeline", "2_cues", "3_tc", "4_edited"][n]
    return adapter._decode((SAMPLES / f"la_timeline_sample_{name}.la").read_bytes())


def timeline(project: dict, timeline_id: int) -> dict:
    return next(t for g in project["Groups"] for t in g["Timelines"] if t["LAId"] == timeline_id)


def create(name="Fathom", length=187.25, cues=(("Intro", 0.0), ("Verse", 12.5), ("Chorus", 61.25)), group_id=1, tc=None, color=(0.25, 0.5, 1.0)) -> dict:
    out = {"song": name, "song_id": "song_" + name.lower(), "action": "create", "group_id": group_id, "name": name, "length_seconds": length,
           "cues": [{"name": n, "seconds": t, "color": list(color)} for n, t in cues]}
    if tc is not None:
        out["tc_start_seconds"] = tc
    return out


def update(cues, timeline_id=28, timeline_name="Timeline 2", remove=(), tc=None) -> dict:
    out = {"song": "Main song", "song_id": "song_main", "action": "update", "group_id": 1, "timeline_id": timeline_id, "timeline_name": timeline_name,
           "cues": [dict(name=n, seconds=t, **({"cue_id": i} if i else {})) for n, t, i in cues], "remove": list(remove)}
    if tc is not None:
        out["tc_start_seconds"] = tc
    return out


def plan(data: dict, timelines: list, packages=()) -> tuple[dict, dict, dict]:
    raw = json.dumps(data, separators=(",", ":")).encode()
    bundle = json.dumps({"schema": BUNDLE, "packages": list(packages), "timelines": timelines}).encode()
    source, updated, report, _package = la_transaction.plan(raw, bundle)
    return source, updated, report


def _real_verify(before, after, changes):
    """la_timelines.verify with the format module's REAL layout and id allocation, whatever a test patched into apply."""
    import importlib.util
    spec = importlib.util.spec_from_file_location("la_timelines_verify", Path(la_timelines.__file__))
    fresh = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(fresh)
    fmt_real = importlib.util.module_from_spec(importlib.util.spec_from_file_location("la_timeline_format_real", Path(fmt.__file__)))
    importlib.util.spec_from_file_location("la_timeline_format_real", Path(fmt.__file__)).loader.exec_module(fmt_real)
    fresh.fmt = fmt_real
    return fresh.verify(before, after, changes)


def lightact_save(project: dict) -> dict:
    """What LightAct's own Save does to the numbers this writes (measured on curves and on these samples: a float32 is
    written truncated to 8 decimals - 72.94999694 for 72.95), applied to every section's Pos and OffsetStart and every
    timeline's Duration."""
    def cut(x: float) -> float:
        text = f"{x:.12f}"
        whole, frac = text.split(".")
        return float(f"{whole}.{frac[:8]}")
    out = copy.deepcopy(project)
    for g in out["Groups"]:
        for t in g["Timelines"]:
            t["Duration"] = cut(t["Duration"])
            for s in t.get("Sections") or []:
                s["Pos"] = [cut(v) for v in s["Pos"]]
                s["OffsetStart"] = cut(s["OffsetStart"])
    return out


class Workspace:
    def __init__(self, data: dict | bytes):
        self._tmp = tempfile.TemporaryDirectory()
        self.root = Path(self._tmp.name)
        self.show = self.root / "Show"
        self.show.mkdir()
        if isinstance(data, bytes):
            self.project_path = self.show / "Show.la"
            self.project_path.write_bytes(data)
            self.source = data
        else:
            self.project_path, self.source = write_project(self.show, data)
        self.digest = hashlib.sha256(self.source).hexdigest()
        self.package_path = self.root / "job" / "package.json"
        self.package_path.parent.mkdir()

    def bundle(self, timelines, packages=()) -> Path:
        self.package_path.write_text(json.dumps({"schema": BUNDLE, "packages": list(packages), "timelines": timelines}), encoding="utf-8")
        return self.package_path

    def files(self) -> list[str]:
        return sorted(p.relative_to(self.show).as_posix() for p in self.show.rglob("*") if p.is_file())

    def close(self):
        self._tmp.cleanup()


class TheFormatIsLightActs(unittest.TestCase):
    """Every record this writes, against the one LightAct itself wrote in the samples."""

    def test_the_samples_are_the_measured_evidence(self):
        self.assertIn("la_timeline_sample_0_empty .. 4_edited", fmt.MEASURED)
        self.assertEqual(sorted(fmt.MEASURED_BUILDS), [BUILD, fmt.BUILD_417, fmt.BUILD_418])
        for n in range(5):
            self.assertEqual(sample(n)["Version"], BUILD)

    def test_a_new_timeline_is_the_record_lightact_made_field_for_field(self):
        theirs = timeline(sample(1), 28)
        mine = fmt.new_timeline([28, 29, 330, 331, 334, 335, 336, 337, 338, 339, 340], name="Timeline 2", length=600.0, build=BUILD)
        section = fmt.new_section(332, 333, 28, name="Section 1", start=0.0, length=600.0, color=theirs["Sections"][0]["Color"], build=BUILD)
        section["Notes"] = ""                                                  # LightAct's own; StruKture marks its sections
        mine["Sections"] = [section]
        self.assertEqual((theirs["PlayOnOpen"], theirs["BehOnOpen"]), (False, 2), "LightAct's own opens on Pause")
        theirs["BehOnOpen"] = 0                                                # ... and a song's on Stop (TheTimelinesOnOpen)
        self.assertEqual(json.dumps(mine), json.dumps(theirs), "keys, their order and number types (600.0 is not 600)")

    def test_a_new_section_and_a_start_tc_are_the_records_lightact_made(self):
        verse = timeline(sample(2), 28)["Sections"][1]
        mine = fmt.new_section(341, 342, 28, name="verse ", start=72.94999694, length=113.38333129, color=verse["Color"], build=BUILD)
        mine["Notes"] = ""
        self.assertEqual(json.dumps(mine), json.dumps(verse))
        intro = timeline(sample(3), 28)["Sections"][0]
        mine = fmt.new_section(332, 333, 28, name="intro", start=0.0, length=72.94999694, color=intro["Color"], build=BUILD, tc_seconds=3600.0, first=True)
        mine["Notes"] = ""
        self.assertEqual(json.dumps(mine), json.dumps(intro), "OffsetStart 3600.0 and Mode 1 on the first section")
        self.assertIs(timeline(sample(3), 28)["ShowOffsetLabels"], True)

    def test_new_ids_count_on_from_the_highest_never_into_ids_lightact_holds(self):
        """Sample 0 -> 1: LightAct wrote asset folders 15-20 and 27 only in its next save - it held those ids already. An id
        below the highest one in the file may be one of those (review 2: the lowest free ids gave 17, 18, 27 here)."""
        self.assertEqual(fmt.allocate_ids(sample(0), 3), [452, 453, 454], "above 451, the highest id below LightAct's own range")
        self.assertFalse({15, 16, 17, 18, 19, 20, 27} & set(fmt.allocate_ids(sample(0), 50)))
        self.assertTrue(all(i < fmt.RESERVED_IDS_FROM for i in fmt.allocate_ids(sample(0), 5)), "never into 1,000,000,000 and up")
        project = sample(1)
        project["Viewport"]["Objects"][0]["Parent"] = 452                       # a stale reference to an id no object holds
        self.assertEqual(fmt.allocate_ids(project, 2), [453, 454], "an id something names is never handed out")

    def test_sections_tile_as_lightact_keeps_them(self):
        places = fmt.layout([0.0, 72.95, 186.33333], 342.48333)
        theirs = [s["Pos"] for s in timeline(sample(2), 28)["Sections"]]
        for (start, length), pos in zip(places[:2], theirs[:2]):
            self.assertAlmostEqual(start, pos[0], delta=1e-8)
            self.assertAlmostEqual(length, pos[1], delta=1e-8)
        self.assertEqual([round(s + l, 3) for s, l in places], [72.95, 186.333, 342.483])

    def test_what_strukture_may_take_over_and_what_it_never_touches(self):
        self.assertEqual(fmt.adoptable(timeline(sample(1), 28), build=BUILD), 332, "LightAct's untouched default Section 1")
        self.assertEqual(fmt.adoptable(timeline(sample(1), 2), build=BUILD), 6)
        self.assertIsNone(fmt.adoptable(timeline(sample(4), 28), build=BUILD), "sections made by hand")
        renamed = sample(1)
        timeline(renamed, 28)["Sections"][0]["Name"] = "intro"
        self.assertIsNone(fmt.adoptable(timeline(renamed, 28), build=BUILD))
        # review 2: anything its user changed makes it theirs - locked, a fade, a level
        for field, value in (("Locked", True), ("Fade.In", 1.5), ("MasterVol", 0.5), ("Cue", False)):
            touched = sample(1)
            timeline(touched, 28)["Sections"][0][field] = value
            self.assertIsNone(fmt.adoptable(timeline(touched, 28), build=BUILD), field)
        # its Start TC is compared with the song's by the caller: a TC equal to the song's is taken over as it is
        with_tc = sample(3)
        timeline(with_tc, 28)["Sections"][:] = timeline(with_tc, 28)["Sections"][:1]
        first = timeline(with_tc, 28)["Sections"][0]
        first.update(Name="Section 1", Pos=[0.0, timeline(with_tc, 28)["Duration"], 0.0])
        self.assertEqual(fmt.adoptable(timeline(with_tc, 28), build=BUILD), 332)
        read = fmt.read_section(first)
        self.assertFalse(fmt.tc_conflict(read, 3600.0))
        self.assertTrue(fmt.tc_conflict(read, 0.0))
        self.assertTrue(fmt.tc_conflict(read, 4500.0))


class Plan(unittest.TestCase):
    def test_a_new_timeline_with_its_sections_and_start_tc(self):
        source, updated, report = plan(sample(4), [create(tc=6300.0)])
        made = updated["Groups"][0]["Timelines"][-1]
        self.assertEqual(len(updated["Groups"][0]["Timelines"]), len(source["Groups"][0]["Timelines"]) + 1)
        self.assertEqual((made["Name"], made["Duration"], made["AutoDuration"], made["ShowOffsetLabels"]), ("Fathom", fmt.float32(187.25), True, True))
        read = [fmt.read_section(s) for s in made["Sections"]]
        self.assertEqual([(r["name"], r["seconds"], r["ours"], r["tc_mode"], r["tc_seconds"]) for r in read],
                         [("Intro", 0.0, True, 1, 6300.0), ("Verse", 12.5, True, 0, 0.0), ("Chorus", 61.25, True, 0, 0.0)])
        self.assertEqual([round(r["seconds"] + r["length"], 4) for r in read], [12.5, 61.25, 187.25], "back to back to the song's end")
        self.assertEqual(made["Sections"][1]["Color"], [0.25, 0.5, 1.0])
        before = {o["LAId"] for o in adapter._objects(source) if type(o.get("LAId")) is int}
        new = [o["LAId"] for o in adapter._objects(made) if type(o.get("LAId")) is int]
        self.assertEqual(len(new), fmt.IDS_PER_TIMELINE + 3 * fmt.IDS_PER_SECTION)
        self.assertFalse(before & set(new))
        self.assertEqual(len(new), len(set(new)))
        self.assertEqual(made["OSC.Bind"][0]["Address.root"], f"/la/playctrl/timeline/{made['LAId']}/play")
        (change,) = report["timelines"]
        self.assertEqual((change["action"], change["timeline_id"], change["tc_start_seconds"]), ("create", made["LAId"], 6300.0))
        self.assertEqual([c["action"] for c in change["cues"]], ["add", "add", "add"])
        self.assertEqual(report["timeline_paths"], {"appended": {"/Groups/0/Timelines": 1}, "free": [], "reordered": {}})
        self.assertEqual(report["changes"], [], "a timeline is not a curve")
        self.assertLessEqual(change["max_error_seconds"], fmt.time_tolerance(61.25))
        self.assertEqual(semantic_diff(source, updated, curve_ids=set(), variable_ids=set(), appended={"/Groups/0/Timelines": 1}), [])
        self.assertEqual(la_timelines.verify(source, updated, report["timelines"]), [])

    def test_lightacts_default_section_is_taken_over_and_the_timeline_keeps_its_length(self):
        source, updated, report = plan(sample(1), [update([("Intro", 0.0, 332), ("Drop", 80.0, None)], tc=3600.0)])
        t = timeline(updated, 28)
        read = [fmt.read_section(s) for s in t["Sections"]]
        self.assertEqual([(r["id"], r["name"], r["seconds"], r["ours"]) for r in read], [(332, "Intro", 0.0, True), (read[1]["id"], "Drop", 80.0, True)])
        self.assertEqual(read[1]["seconds"] + read[1]["length"], 600.0)
        self.assertEqual(t["Duration"], 600.0)
        self.assertEqual(t["Sections"][0]["OSC.BindV2"]["LAId"], 333, "the section keeps its OSC row")
        self.assertEqual(t["Sections"][0]["Color"], timeline(source, 28)["Sections"][0]["Color"])
        (change,) = report["timelines"]
        self.assertEqual((change["adopted"], [c["action"] for c in change["cues"]]), (332, ["update", "add"]))
        self.assertEqual(report["timeline_paths"]["free"], ["/Groups/0/Timelines/1/Sections", "/Groups/0/Timelines/1/ShowOffsetLabels"])
        self.assertEqual(la_timelines.verify(source, updated, report["timelines"]), [])

    def test_a_start_tc_typed_on_the_default_section_is_never_replaced(self):
        data = sample(1)
        timeline(data, 28)["Sections"][0].update(OffsetStart=3600.0, Mode=1)
        with self.assertRaises(ExportError) as caught:
            plan(data, [update([("Intro", 0.0, 332)])])
        self.assertIn("was set by hand and is not the song's", caught.exception.message)
        _s, updated, _r = plan(data, [update([("Intro", 0.0, 332)], tc=3600.0)])
        self.assertEqual((timeline(updated, 28)["Sections"][0]["Mode"], timeline(updated, 28)["Sections"][0]["OffsetStart"]), (1, 3600.0))

    def test_a_timeline_with_sections_made_by_hand_is_never_written(self):
        with self.assertRaises(ExportError) as caught:
            plan(sample(4), [update([("Intro", 0.0, 332)], timeline_name="samplesong")])
        self.assertEqual(caught.exception.code, "AMBIGUOUS_DESTINATION")
        self.assertIn("sections made by hand ('intro', 'verse 1', 'outro')", caught.exception.message)

    def test_timelines_go_out_with_curves_in_one_bundle(self):
        data = fixtures.project()
        data["Version"] = BUILD
        digest = hashlib.sha256(json.dumps(data, separators=(",", ":")).encode()).hexdigest()
        package = fixtures.package(digest)
        package["target"]["lightact_version"] = BUILD
        _s, updated, report = plan(data, [create("Brand new", group_id=1)], packages=[package])
        self.assertEqual(len(report["changes"]), 3)
        self.assertEqual(len(report["timelines"]), 1)


class AgainstWhatWasWritten(unittest.TestCase):
    """A plan made from a project this wrote - before and after LightAct saved it - has nothing left to write."""

    def round_trip(self, after_save: bool):
        _s, written, report = plan(sample(4), [create(cues=(("Intro", 0.0), ("Verse", 22.3), ("Chorus", 100.1)), length=200.7, tc=6300.0)])
        if after_save:
            written = lightact_save(written)
        made = report["timelines"][0]
        row = next(t for t in la_timelines.catalog_timelines(written) if t["timeline_id"] == made["timeline_id"])
        self.assertTrue(all(c["ours"] for c in row["cues"]))
        again = update([(c["name"], w, c["id"]) for c, w in zip(row["cues"], [0.0, 22.3, 100.1])], timeline_id=made["timeline_id"], timeline_name="Fathom", tc=6300.0)
        _s2, updated, report2 = plan(written, [again])
        self.assertEqual([c["action"] for c in report2["timelines"][0]["cues"]], ["keep", "keep", "keep"])
        self.assertEqual(updated, written)

    def test_as_written(self):
        self.round_trip(after_save=False)

    def test_after_lightacts_save_truncated_every_time_to_8_decimals(self):
        self.round_trip(after_save=True)

    def test_a_moved_section_moves_the_one_before_it_too(self):
        _s, written, report = plan(sample(4), [create()])
        tid = report["timelines"][0]["timeline_id"]
        ids = [c["cue_id"] for c in report["timelines"][0]["cues"]]
        _s2, updated, report2 = plan(written, [update([("Intro", 0.0, ids[0]), ("Verse", 20.0, ids[1]), ("Chorus", 61.25, ids[2])], timeline_id=tid, timeline_name="Fathom")])
        self.assertEqual([c["action"] for c in report2["timelines"][0]["cues"]], ["update", "update", "keep"])
        read = [fmt.read_section(s) for s in timeline(updated, tid)["Sections"]]
        self.assertEqual([round(r["length"], 4) for r in read], [20.0, 41.25, 126.0])


class Refusals(unittest.TestCase):
    def refused(self, timelines, code, data=None, needle=""):
        with self.assertRaises(ExportError) as caught:
            plan(data or sample(1), timelines)
        self.assertEqual(caught.exception.code, code, caught.exception.message)
        self.assertIn(needle, caught.exception.message)

    def test_a_song_whose_timeline_exists_is_never_given_a_second_one(self):
        self.refused([create("Timeline 2")], "DUPLICATE_DESTINATION", needle="never made")
        self.refused([create("Fathom"), create("fathom!")], "DUPLICATE_DESTINATION", needle="two new timelines")
        data = sample(1)
        timeline(data, 28)["Name"] = "FATHOM_TC_01450000"
        self.refused([create("FATHOM")], "DUPLICATE_DESTINATION", data=data, needle="never made")
        self.assertEqual(la_timelines.name_key("STRATA TC 01150000 v2"), "strata")

    def test_sections_start_at_0_and_run_forward_inside_the_timeline(self):
        self.refused([create(cues=(("Verse", 2.0),))], "INVALID_KEYS", needle="must start at 0")
        self.refused([create(cues=(("Intro", 0.0), ("Late", 187.25)))], "INVALID_KEYS", needle="outside the timeline")
        self.refused([create(cues=(("Intro", 0.0), ("A", 5.0), ("B", 5.0 + 1e-9)))], "TIME_QUANTIZATION_COLLISION")
        self.refused([create(cues=(("Intro", 0.0), ("B", 6.0), ("A", 5.0)))], "TIME_QUANTIZATION_COLLISION")
        self.refused([create(cues=())], "INVALID_REQUEST")
        self.refused([create(length=0.0)], "INVALID_REQUEST")

    def test_a_name_is_written_as_sent_or_refused(self):
        self.refused([create(" Fathom")], "INVALID_REQUEST", needle="no spaces at either end")
        self.refused([create("Fathom\x85")], "INVALID_REQUEST", needle="control characters")
        self.refused([create(cues=(("Intro\x07", 0.0),))], "INVALID_REQUEST")

    def test_only_the_sections_strukture_may_write_are_named(self):
        self.refused([update([("Intro", 0.0, 6)])], "AMBIGUOUS_DESTINATION", needle="not one StruKture made")
        self.refused([update([("Intro", 0.0, None)])], "STALE_PROJECT", needle="Section 1")
        self.refused([update([("Intro", 0.0, 332)], timeline_name="Old name")], "STALE_PROJECT")
        self.refused([update([], timeline_id=99)], "AMBIGUOUS_DESTINATION")
        self.refused([create(group_id=77)], "AMBIGUOUS_DESTINATION")
        cues = [("Intro", 0.0, 332)]
        self.refused([update(cues), update(cues)], "DUPLICATE_DESTINATION", needle="written twice")

    def test_a_build_the_format_was_not_measured_in_is_refused(self):
        data = sample(1)
        data["Version"] = "4.16.0-0-geeb329161"
        self.refused([create()], "UNSUPPORTED_LIGHTACT_BUILD", data=data, needle="measured in LightAct 4.16.5")
        self.assertFalse(fmt.status("4.16.0-0-geeb329161")["writable"])

    def test_unknown_fields_and_colours_are_refused(self):
        entry = create()
        entry["colour"] = "red"
        self.refused([entry], "INVALID_REQUEST", needle="colour")
        self.refused([create(color=(2.0, 0, 0))], "INVALID_REQUEST", needle="0 to 1")


class ReadBack(unittest.TestCase):
    def test_verify_rebuilds_every_record_and_sees_any_other(self):
        source, updated, report = plan(sample(1), [create(tc=60.0), update([("Intro", 0.0, 332), ("Drop", 80.0, None)])])
        self.assertEqual(la_timelines.verify(source, updated, report["timelines"]), [])
        new_id = report["timelines"][0]["timeline_id"]
        for harm, needle in [
            (lambda p: timeline(p, 28)["Sections"][0].update(Color=[0, 0, 0]), "Main song" and "Timeline 2: the timeline in the copy is not the planned one (Sections)"),
            (lambda p: timeline(p, 28)["Sections"][1]["OSC.BindV2"].update(Label="x"), "not the planned one (Sections)"),
            (lambda p: timeline(p, new_id).update(Zoom=11.0), "Fathom: the timeline in the copy is not the planned one (Zoom)"),
            (lambda p: timeline(p, new_id)["Layers"].append({"LAId": 99999}), "(Layers)"),
            (lambda p: timeline(p, new_id)["Sections"][1]["Pos"].__setitem__(0, 13.0), "do not run back to back"),
            (lambda p: timeline(p, 28).update(Duration=500.0), "(Duration)"),
        ]:
            tampered = copy.deepcopy(updated)
            harm(tampered)
            found = la_timelines.verify(source, tampered, report["timelines"])
            self.assertTrue(any(needle in line for line in found), (needle, found))

    def test_a_writer_that_gets_the_numbers_wrong_writes_nothing(self):
        """Review 2: verify used to rebuild the copy from apply's own numbers, so apply's mistakes passed. Three planted
        ones - a gap before the end, every start shifted, a reused id - each stop the export before a project exists."""
        real_layout, real_allocate = fmt.layout, fmt.allocate_ids
        harms = {
            "gap": (lambda starts, end: [(s, l - 10.0) if i == len(starts) - 1 else (s, l) for i, (s, l) in enumerate(real_layout(starts, end))], None),
            "shift": (lambda starts, end: [(s + 2.0 if i else s, l) for i, (s, l) in enumerate(real_layout(starts, end))], None),
            "reused id": (None, lambda project, count: [6] + real_allocate(project, count)[1:]),
        }
        for name, (layout, allocate) in harms.items():
            ws = Workspace((SAMPLES / "la_timeline_sample_4_edited.la").read_bytes())
            self.addCleanup(ws.close)
            with mock.patch.object(la_timelines.fmt, "layout", layout or real_layout), mock.patch.object(la_timelines.fmt, "allocate_ids", allocate or real_allocate):
                # verify recomputes with the real format: patch only what apply calls
                with mock.patch.object(la_timelines, "verify", lambda b, a, c: _real_verify(b, a, c)):
                    with self.assertRaises(ExportError, msg=name) as caught:
                        run_export(ws.project_path, ws.bundle([create()]))
            self.assertEqual(caught.exception.code, "OUTPUT_PUBLISH_FAILED", name)
            self.assertNotIn("Show__curves_", " ".join(ws.files()), f"{name}: no project copy")

    def test_the_diff_allowances_hide_nothing_else(self):
        source, updated, report = plan(sample(1), [create(), update([("Intro", 0.0, 332)])])
        paths = report["timeline_paths"]
        updated["Groups"][0]["Timelines"][0]["Name"] = "Renamed"
        found = semantic_diff(source, updated, curve_ids=set(), variable_ids=set(), free_paths=set(paths["free"]), appended=paths["appended"])
        self.assertEqual(found, ["/Groups/0/Timelines/0/Name: 'Timeline 1' became 'Renamed'"])
        timeline(updated, 28)["Duration"] = 1.0
        found = semantic_diff(source, updated, curve_ids=set(), variable_ids=set(), free_paths=set(paths["free"]), appended=paths["appended"])
        self.assertIn("/Groups/0/Timelines/1/Duration: 600.0 became 1.0", found)


class EndToEnd(unittest.TestCase):
    def test_through_the_real_helper_backup_first_then_a_new_project_and_a_receipt(self):
        ws = Workspace((SAMPLES / "la_timeline_sample_4_edited.la").read_bytes())
        self.addCleanup(ws.close)
        request, result = ws.root / "request.json", ws.root / "result.json"
        request.write_text(json.dumps({"command": "export", "project": str(ws.project_path), "expected_project_sha256": ws.digest,
                                       "job_id": "20261104T120000000Z_abcdef12", "package": str(ws.bundle([create(tc=6300.0)]))}), encoding="utf-8")
        done = subprocess.run([sys.executable, "-I", str(HELPER), "--request", str(request), "--result", str(result)], capture_output=True, text=True, timeout=120)
        self.assertEqual(done.returncode, 0, done.stderr)
        answer = json.loads(result.read_text(encoding="utf-8"))
        self.assertTrue(answer["ok"], answer)
        receipt = answer["result"]
        self.assertEqual(receipt["status"], "complete")
        self.assertEqual(ws.project_path.read_bytes(), ws.source, "the show file is never written")
        self.assertEqual(Path(receipt["backup_path"]).read_bytes(), ws.source)
        self.assertEqual(Path(receipt["output_path"]).name, "Show__curves_20261104T120000000Z_abcdef12.la")
        written = adapter._decode(Path(receipt["output_path"]).read_bytes())
        self.assertEqual([t["Name"] for t in written["Groups"][0]["Timelines"]], ["Timeline 1", "samplesong", "Fathom"])
        self.assertEqual(timeline(written, 28), timeline(sample(4), 28), "the timeline made by hand is as it was")
        self.assertEqual(json.loads(Path(receipt["report_path"]).read_text(encoding="utf-8"))["timelines"], receipt["timelines"])
        catalog = strukture_lightact.run({"command": "catalog", "project": receipt["output_path"]})["result"]
        fathom = next(t for t in catalog["timelines"] if t["name"] == "Fathom")
        self.assertEqual([(c["name"], c["seconds"], c["ours"], c["tc_mode"]) for c in fathom["cues"]], [("Intro", 0.0, True, 1), ("Verse", 12.5, True, 0), ("Chorus", 61.25, True, 0)])
        self.assertTrue(catalog["timeline_format"]["writable"])
        self.assertIn(fathom["timeline_id"], [p["timeline_id"] for p in catalog["playctrl"]], "LightAct's transport rows are read like its own")

    def test_a_refusal_writes_nothing(self):
        ws = Workspace((SAMPLES / "la_timeline_sample_1_timeline.la").read_bytes())
        self.addCleanup(ws.close)
        out = strukture_lightact.run({"command": "export", "project": str(ws.project_path), "package": str(ws.bundle([create("Timeline 1")]))})
        self.assertFalse(out["ok"])
        self.assertEqual(out["error"]["code"], "DUPLICATE_DESTINATION")
        self.assertEqual(ws.files(), ["Show.la"])

    def test_the_catalog_of_a_build_that_was_not_measured_says_so(self):
        ws = Workspace(fixtures.project())
        self.addCleanup(ws.close)
        catalog = strukture_lightact.run({"command": "catalog", "project": str(ws.project_path)})["result"]
        self.assertFalse(catalog["timeline_format"]["writable"])
        self.assertIn("measured in LightAct 4.16.5", catalog["timeline_format"]["note"])


def retime(timeline_id=28, name="samplesong", to=10800.0, frm=3600.0, **extra) -> dict:
    return {"song": "Main song", "song_id": "song_main", "action": "retime", "group_id": 1, "timeline_id": timeline_id, "timeline_name": name,
            "tc_start_seconds": to, "tc_from_seconds": frm, **extra}


def plan_order(data: dict, timelines: list, order: list | None) -> tuple[dict, dict, dict]:
    raw = json.dumps(data, separators=(",", ":")).encode()
    bundle = {"schema": BUNDLE, "packages": [], "timelines": timelines}
    if order is not None:
        bundle["timeline_order"] = order
    source, updated, report, _package = la_transaction.plan(raw, json.dumps(bundle).encode())
    return source, updated, report


class TimecodeAndOrder(unittest.TestCase):
    """TIMECODE & ORDER [0.59.12]: the set list re-ordered and its TC offsets changed - each timeline's Start TC moved and
    the timelines put in the set list's order, and nothing else of the project. Sample 4's `samplesong` has sections made by
    hand (intro with Start TC 01:00:00:00, verse 1, outro): CREATE TIMELINES refuses it; this does not."""

    def refused(self, code, data, timelines, order=None):
        with self.assertRaises(ExportError) as caught:
            plan_order(data, timelines, order)
        self.assertEqual(caught.exception.code, code)
        return str(caught.exception)

    def test_a_retime_moves_the_first_sections_start_tc_and_nothing_else_even_beside_sections_made_by_hand(self):
        source, updated, report = plan_order(sample(4), [retime()], None)
        before, after = timeline(source, 28), timeline(updated, 28)
        self.assertEqual((after["Sections"][0]["OffsetStart"], after["Sections"][0]["Mode"]), (10800.0, 1))
        expected = copy.deepcopy(before)
        expected["Sections"][0]["OffsetStart"] = 10800.0
        self.assertEqual(after, expected, "only the Start TC moved")
        change = report["timelines"][0]
        self.assertEqual((change["action"], change["tc_from_seconds"], change["tc_start_seconds"]), ("retime", 3600.0, 10800.0))
        self.assertEqual(change["moved"], [{"cue_id": 332, "name": "intro", "from": 3600.0, "to": 10800.0}])
        self.assertIn("Only timelines' Start TCs", " ".join(report["notes"]))
        self.assertEqual(_real_verify(source, updated, report["timelines"]), [])

    def test_a_later_section_with_its_own_start_tc_keeps_its_place_against_the_first(self):
        data = sample(4)
        verse = timeline(data, 28)["Sections"][1]
        verse["OffsetStart"], verse["Mode"] = fmt.stored_seconds(3600.0 + 72.95), 1
        _source, updated, report = plan_order(data, [retime(to=7200.0)], None)
        moved = timeline(updated, 28)["Sections"]
        self.assertEqual(moved[0]["OffsetStart"], 7200.0)
        self.assertEqual(moved[1]["OffsetStart"], fmt.stored_seconds(fmt.stored_seconds(3600.0 + 72.95) + 3600.0))
        self.assertEqual(moved[2]["Mode"], 0, "a section without a Start TC is left without one")
        self.assertEqual([m["cue_id"] for m in report["timelines"][0]["moved"]], [332, 341])

    def test_a_timeline_with_no_start_tc_gets_it_on_its_first_section(self):
        source, updated, report = plan_order(sample(1), [retime(name="Timeline 2", to=7200.0, frm=None)], None)
        after = timeline(updated, 28)
        self.assertEqual((after["Sections"][0]["OffsetStart"], after["Sections"][0]["Mode"], after["ShowOffsetLabels"]), (7200.0, 1, True))
        self.assertEqual(report["timelines"][0]["moved"], [{"cue_id": 332, "name": "Section 1", "from": None, "to": 7200.0}])
        self.assertIn("/Groups/0/Timelines/1/ShowOffsetLabels", report["timeline_paths"]["free"])
        self.assertEqual(_real_verify(source, updated, report["timelines"]), [])

    def test_what_a_retime_refuses(self):
        later = sample(4)
        intro, outro = timeline(later, 28)["Sections"][0], timeline(later, 28)["Sections"][2]
        intro["Mode"], intro["OffsetStart"], outro["Mode"], outro["OffsetStart"] = 0, 0.0, 1, 3700.0
        self.assertIn("on a later section", self.refused("AMBIGUOUS_DESTINATION", later, [retime(frm=None)]))
        self.assertIn("is now 3600 s, not the one read (1800 s)", self.refused("STALE_PROJECT", sample(4), [retime(frm=1800.0)]))
        self.refused("STALE_PROJECT", sample(1), [retime(name="Timeline 2", frm=3600.0)])
        self.refused("STALE_PROJECT", sample(4), [retime(name="Timeline 2")])
        self.assertIn("needs the song's Start TC", self.refused("INVALID_REQUEST", sample(4), [retime(to=0.0)]))
        self.assertIn("Start TC only", self.refused("INVALID_REQUEST", sample(4), [retime(cues=[{"name": "x", "seconds": 0.0}])]))
        early = sample(4)
        verse = timeline(early, 28)["Sections"][1]
        verse["OffsetStart"], verse["Mode"] = 100.0, 1
        self.assertIn("before 00:00:00:00", self.refused("INVALID_KEYS", early, [retime(to=60.0)]))

    def test_the_order_puts_a_groups_timelines_as_asked_and_each_is_the_record_it_was(self):
        source, updated, report = plan_order(sample(4), [], [{"group_id": 1, "timeline_ids": [28, 2]}])
        self.assertEqual([t["LAId"] for t in updated["Groups"][0]["Timelines"]], [28, 2])
        self.assertEqual(updated["Groups"][0]["Timelines"][0], timeline(source, 28))
        change = report["timelines"][0]
        self.assertEqual((change["kind"], change["before"], change["after"], change["names"]), ("order", [2, 28], [28, 2], ["samplesong", "Timeline 1"]))
        paths = report["timeline_paths"]
        self.assertEqual(paths["reordered"], {"/Groups/0/Timelines": [1, 0]})
        diff = lambda: semantic_diff(source, updated, curve_ids=set(), variable_ids=set(), free_paths=set(paths["free"]), appended=paths["appended"], reordered=paths["reordered"])
        self.assertEqual(diff(), [])
        self.assertTrue(semantic_diff(source, updated, curve_ids=set(), variable_ids=set()), "without the allowance a re-order is a difference")
        updated["Groups"][0]["Timelines"][1]["Name"] = "Renamed"     # Timeline 1, moved to index 1: named by its source path
        self.assertEqual(diff(), ["/Groups/0/Timelines/0/Name: 'Timeline 1' became 'Renamed'"])
        self.assertEqual(_real_verify(source, plan_order(sample(4), [], [{"group_id": 1, "timeline_ids": [28, 2]}])[1], report["timelines"]), [])

    def test_retimes_and_the_order_in_one_export(self):
        source, updated, report = plan_order(sample(4), [retime()], [{"group_id": 1, "timeline_ids": [28, 2]}])
        self.assertEqual([t["LAId"] for t in updated["Groups"][0]["Timelines"]], [28, 2])
        self.assertEqual(updated["Groups"][0]["Timelines"][0]["Sections"][0]["OffsetStart"], 10800.0)
        paths = report["timeline_paths"]
        self.assertEqual(semantic_diff(source, updated, curve_ids=set(), variable_ids=set(), free_paths=set(paths["free"]), appended=paths["appended"], reordered=paths["reordered"]), [])
        self.assertEqual(_real_verify(source, updated, report["timelines"]), [])

    def test_what_an_order_refuses(self):
        self.assertIn("does not hold the timelines the order names", self.refused("STALE_PROJECT", sample(4), [], [{"group_id": 1, "timeline_ids": [28]}]))
        self.refused("STALE_PROJECT", sample(4), [], [{"group_id": 1, "timeline_ids": [28, 28]}])
        self.refused("AMBIGUOUS_DESTINATION", sample(4), [], [{"group_id": 99, "timeline_ids": [28, 2]}])
        self.refused("DUPLICATE_DESTINATION", sample(4), [], [{"group_id": 1, "timeline_ids": [28, 2]}, {"group_id": 1, "timeline_ids": [2, 28]}])
        self.assertIn("gets a new timeline", self.refused("INVALID_REQUEST", sample(4), [create()], [{"group_id": 1, "timeline_ids": [28, 2]}]))
        self.assertIn("Nothing to write", self.refused("INVALID_REQUEST", sample(4), [], [{"group_id": 1, "timeline_ids": [2, 28]}]))

    def test_verify_catches_a_retime_that_touched_more_and_an_order_that_is_not_the_plan(self):
        source, updated, report = plan_order(sample(4), [retime()], [{"group_id": 1, "timeline_ids": [28, 2]}])
        timeline(updated, 28)["Sections"][1]["Name"] = "verse 2"
        self.assertIn("samplesong: the timeline in the copy is not the planned one - only its Start TC was to move", _real_verify(source, updated, report["timelines"]))
        updated["Groups"][0]["Timelines"].reverse()
        self.assertIn("group Group 1: its timelines are not in the planned order", _real_verify(source, updated, report["timelines"]))

    def test_through_the_real_transaction_the_show_file_untouched(self):
        ws = Workspace((SAMPLES / "la_timeline_sample_4_edited.la").read_bytes())
        self.addCleanup(ws.close)
        ws.package_path.write_text(json.dumps({"schema": BUNDLE, "packages": [], "timelines": [retime()], "timeline_order": [{"group_id": 1, "timeline_ids": [28, 2]}]}), encoding="utf-8")
        receipt = run_export(ws.project_path, ws.package_path, job_id="20261112T120000000Z_abcdef12")
        self.assertEqual(ws.project_path.read_bytes(), ws.source, "the show file is never written")
        written = adapter._decode(Path(receipt["output_path"]).read_bytes())
        self.assertEqual([t["Name"] for t in written["Groups"][0]["Timelines"]], ["samplesong", "Timeline 1"])
        self.assertEqual(timeline(written, 28)["Sections"][0]["OffsetStart"], 10800.0)
        self.assertEqual(timeline(written, 2), timeline(sample(4), 2), "the other timeline is as it was")
        self.assertEqual([c.get("kind") for c in receipt["timelines"]], ["timeline", "order"])


PIN_IN, PIN_OUT, PIN_LIFE, PIN_GROUP = "a" * 16, "b" * 16, "c" * 16, "d" * 16
ATTRIBUTE = "k" * 16                                            # an IOAttribute that is no pin here: kept, like PIN_IN's


def with_template(data: dict | None = None, *, crossing=False) -> dict:
    """Sample 1 with its Timeline 2 (LAId 28) made a template the way the real ones are stored (show A's TEMPLATE,
    show B's Template): two layers with a node graph - pins, a connection, a variable with its curve - a layer
    connection between them, a link out of it (Parent 2, Timeline 1), an enum that equals one of its ids by chance (Kind 600)
    and a getter node with LightAct's null identity (la_transaction.is_null_identity)."""
    data = data or sample(1)
    t = timeline(data, 28)
    t["Name"] = "Template"

    def pin(pin_id, parent, output, **extra):
        return {"LAType": 6, "Parent": parent, "ID": pin_id, "Type": 1, "Description": "value", **extra, "IsOutput": output, "Watch": False, "Flags": 0,
                "Data": {"Kind": 600}}

    audio = {"LAId": 600, "LAType": 29, "Name": "Audio", "Notes": "", "Timeline": 28, "Pos": [0.0, 0.0], "Size": 600.0, "Locked": False, "WorkOn": [],
             "Setup": {"LAId": 601, "TemplateName": "Template: Audio.lay", "Variables": [
                 {"LAId": 602, "LAType": 14, "Open": False, "Layer": 600, "Private": 606, "_private": False, "Label": "Volume", "Editable": True, "Vars": [
                     {"LAId": 603, "LAType": 15, "Layer": 600, "Sublist": 604, "InputSource": 1, "Exposed": 0,
                      "Data": {"IOAttribute": PIN_IN, "Selected": False, "SrcData": {"Filter": 8, "Value": 0.5, "Parent": 605}},
                      "Keys": [[0.0, 0.5, 4294967294, 0], [1.0, 0.5, 4294967294, 0]]},
                     {"LAId": 604, "LAType": 15, "Layer": 600, "Sublist": 4294967295, "InputSource": 0, "Exposed": 0,
                      "Data": {"IOAttribute": ATTRIBUTE, "Selected": False, "SrcData": {"Filter": 32, "Value": 1}}}]}],
                 "Nodes": [{"LAId": 605, "LAType": 2, "Parent": 2, "Inputs": [pin(PIN_IN, 605, False, Group=PIN_GROUP), pin(PIN_GROUP, 605, False)],
                            "Outputs": [pin(PIN_OUT, 605, True)], "InLife": {"ID": PIN_LIFE}, "Data": {"Layer": 600}},
                           {"LAId": 4294967294, "LAType": 2, "Inputs": [], "Outputs": []}],
                 "Connections": [{"LAId": 606, "LAType": 2, "ElementType": 3, "Type": 1, "Window": 600, "Node0": PIN_OUT, "Node1": PIN_IN}],
                 "Comments": []}}
    notch = {"LAId": 610, "LAType": 29, "Name": "Notch", "Notes": "", "Timeline": 28, "Pos": [12.0, 1.0], "Size": 30.0, "Locked": False, "WorkOn": [],
             "Setup": {"LAId": 611, "TemplateName": "Template: Notch.lay", "Variables": [], "Nodes": [], "Connections": [], "Comments": []}}
    t["Layers"] = [audio, notch]
    data["LayerConnections"] = [{"LAId": 620, "LAType": 33, "srcTimeline": 28, "srcLayer": 600, "srcVariable": 603, "dstTimeline": 28, "dstLayer": 610,
                                 "dstVariable": 604, "Enabled": True}]
    if crossing:
        data["LayerConnections"].append({"LAId": 621, "LAType": 33, "srcTimeline": 2, "srcLayer": 600, "srcVariable": 603, "dstTimeline": 28,
                                         "dstLayer": 600, "dstVariable": 603, "Enabled": True})
    return data


def from_template(name="Fathom", length=187.25, template_id=28, template_name="Template", **extra) -> dict:
    out = create(name=name, length=length, **extra)
    out.update(template_id=template_id, template_name=template_name)
    return out


class TheTimelinesOnOpen(unittest.TestCase):
    """What a timeline does when its project opens [0.72.2]: `BehOnOpen` 0 = Stop, 1 = Play (with `PlayOnOpen` true), 2 = Pause.
    LightAct draws a paused timeline: with every song on Pause all their pictures were on as soon as the project opened."""

    def test_a_new_timeline_opens_on_stop(self):
        for build in fmt.MEASURED_BUILDS:
            made = fmt.new_timeline(list(range(100, 111)), name="Fathom", length=60.0, build=build)
            self.assertEqual((made["PlayOnOpen"], made["BehOnOpen"]), (False, 0), build)

    def test_a_timeline_that_was_there_keeps_its_own(self):
        source, updated, _report = plan(sample(1), [update([("Intro", 0.0, 332), ("Verse", 20.0, None)]), create("Fathom")])
        was, now = timeline(source, 28), timeline(updated, 28)
        self.assertNotEqual(now["Sections"], was["Sections"])
        self.assertEqual((now["PlayOnOpen"], now["BehOnOpen"]), (False, 2))
        self.assertEqual(updated["Groups"][0]["Timelines"][-1]["BehOnOpen"], 0)


class NewTimelinesFromTemplate(unittest.TestCase):
    """NEW TIMELINES FROM [0.60.0]: a new timeline as a copy of the user's template - its tracks, layers, node graphs and
    layer connections - with the song's name, length, sections and Start TC. The rule is LightAct's own duplicate
    (la_timeline_format.TEMPLATE_MEASURED): new ids and pins, every link to one of them re-pointed, all else kept."""

    def refused(self, code, data, timelines):
        with self.assertRaises(ExportError) as caught:
            plan(data, timelines)
        self.assertEqual(caught.exception.code, code)
        return str(caught.exception)

    def test_a_copy_is_the_template_as_lightact_duplicates_one_with_the_songs_name_length_and_sections(self):
        source, updated, report = plan(with_template(), [from_template(tc=3600.0)])
        template, copy_ = timeline(source, 28), updated["Groups"][0]["Timelines"][-1]
        self.assertEqual(timeline(updated, 28), template, "the template itself is not touched")
        change = report["timelines"][0]
        self.assertEqual((change["action"], change["template_id"], change["template_name"], change["tracks"]), ("create", 28, "Template", 3))
        self.assertEqual((copy_["Name"], copy_["Duration"], copy_["ShowOffsetLabels"]), ("Fathom", fmt.stored_seconds(187.25), True))
        self.assertEqual(copy_["LAId"], change["timeline_id"])
        old_ids, old_pins = fmt.template_ids(template)
        new_ids, new_pins = fmt.template_ids(copy_)
        source_ids = {o["LAId"] for o in adapter._objects(source) if type(o.get("LAId")) is int}
        self.assertEqual(len(new_ids), len(old_ids))
        self.assertFalse(source_ids & set(new_ids), "every object has a new LAId")
        self.assertFalse(set(old_pins) & set(new_pins), "every pin has a new id")
        self.assertTrue(all(fmt.PIN.match(p) for p in new_pins))
        ids, pins = dict(zip(old_ids, new_ids)), dict(zip(old_pins, new_pins))
        audio, notch = copy_["Layers"]
        node = audio["Setup"]["Nodes"][0]
        # links to the template's own objects follow; a link out of it, an enum and the null identity stay
        self.assertEqual((audio["Timeline"], audio["Setup"]["Variables"][0]["Layer"], audio["Setup"]["Variables"][0]["Private"]), (copy_["LAId"], ids[600], ids[606]))
        self.assertEqual(audio["Setup"]["Variables"][0]["Vars"][0]["Sublist"], ids[604])
        self.assertEqual(audio["Setup"]["Variables"][0]["Vars"][0]["Data"]["SrcData"]["Parent"], ids[605])
        self.assertEqual(audio["Setup"]["Connections"][0]["Window"], ids[600])
        self.assertEqual((node["Parent"], node["Inputs"][0]["Data"]["Kind"], audio["Setup"]["Nodes"][1]["LAId"]), (2, 600, 4294967294))
        self.assertEqual(audio["Setup"]["Variables"][0]["Vars"][1]["Sublist"], 4294967295)
        # pins follow in ID, Node0 / Node1 and Group; an IOAttribute is kept as it was, as LightAct keeps it
        self.assertEqual([p["ID"] for p in node["Inputs"]], [pins[PIN_IN], pins[PIN_GROUP]])
        self.assertEqual((node["Inputs"][0]["Group"], node["InLife"]["ID"], node["Outputs"][0]["ID"]), (pins[PIN_GROUP], pins[PIN_LIFE], pins[PIN_OUT]))
        self.assertEqual((audio["Setup"]["Connections"][0]["Node0"], audio["Setup"]["Connections"][0]["Node1"]), (pins[PIN_OUT], pins[PIN_IN]))
        self.assertEqual([v["Data"]["IOAttribute"] for v in audio["Setup"]["Variables"][0]["Vars"]], [PIN_IN, ATTRIBUTE])
        self.assertEqual(audio["Setup"]["TemplateName"], "Template: Audio.lay")
        # its play controls name the copy; a layer as long as the template runs the song's length, another keeps its own
        self.assertEqual([r["Address.root"] for r in copy_["OSC.Bind"]], [f"/la/playctrl/timeline/{copy_['LAId']}/{c}" for c, _label in fmt.COMMANDS])
        self.assertEqual((audio["Size"], audio["Pos"], notch["Size"], notch["Pos"]), (fmt.stored_seconds(187.25), [0.0, 0.0], 30.0, [12.0, 1.0]))
        self.assertEqual([(l["name"], l["resized"], l["past_end"]) for l in change["layers"]], [("Audio", True, False), ("Notch", False, False)])
        self.assertEqual([t["Name"] for t in copy_["Lanes"]], ["Track 1", "Track 2", "Track 3"])
        # the song's sections, as CREATE TIMELINES writes them; the template's own Section 1 is not copied
        self.assertEqual([(s["Name"], s["Pos"][0], s["Notes"], s["Timeline"]) for s in copy_["Sections"]],
                         [("Intro", 0.0, fmt.OURS_NOTE, copy_["LAId"]), ("Verse", 12.5, fmt.OURS_NOTE, copy_["LAId"]), ("Chorus", 61.25, fmt.OURS_NOTE, copy_["LAId"])])
        self.assertEqual((copy_["Sections"][0]["OffsetStart"], copy_["Sections"][0]["Mode"]), (3600.0, 1))
        # the layer connection between its layers is copied onto the copy's
        self.assertEqual(updated["LayerConnections"][0], source["LayerConnections"][0])
        self.assertEqual(updated["LayerConnections"][1], {"LAId": change["connections"][0], "LAType": 33, "srcTimeline": copy_["LAId"], "srcLayer": ids[600],
                                                          "srcVariable": ids[603], "dstTimeline": copy_["LAId"], "dstLayer": ids[610], "dstVariable": ids[604], "Enabled": True})
        paths = report["timeline_paths"]
        self.assertEqual(paths["appended"], {"/Groups/0/Timelines": 1, "/LayerConnections": 1})
        self.assertEqual(semantic_diff(source, updated, curve_ids=set(), variable_ids=set(), free_paths=set(paths["free"]), appended=paths["appended"]), [])
        self.assertEqual(_real_verify(source, updated, report["timelines"]), [])
        la_transaction._check_ids(updated)

    def test_copies_share_no_id_and_no_pin_and_a_blank_timeline_still_comes_from_lightacts_record(self):
        source, updated, report = plan(with_template(), [from_template("Fathom"), from_template("Anchor", length=20.0, cues=(("Start", 0.0),)), create("Blank one")])
        a, b, blank = updated["Groups"][0]["Timelines"][-3:]
        (ids_a, pins_a), (ids_b, pins_b) = fmt.template_ids(a), fmt.template_ids(b)
        self.assertFalse(set(ids_a) & set(ids_b))
        self.assertFalse(set(pins_a) & set(pins_b))
        self.assertEqual(len(updated["LayerConnections"]), 3)
        self.assertEqual([l["Size"] for l in b["Layers"]], [20.0, 30.0])
        self.assertEqual([(l["name"], l["past_end"]) for l in report["timelines"][1]["layers"]], [("Audio", False), ("Notch", True)])
        self.assertEqual((blank["Layers"], len(blank["Lanes"]), "template_id" in report["timelines"][2]), ([], 3, False))
        self.assertEqual(_real_verify(source, updated, report["timelines"]), [])

    def test_a_copy_opens_on_stop_whatever_the_template_does_on_open(self):
        for play, behaviour in ((False, 2), (True, 1), (False, 0)):                # Pause, Play, Stop
            data = with_template()
            timeline(data, 28).update(PlayOnOpen=play, BehOnOpen=behaviour)
            source, updated, report = plan(data, [from_template()])
            copy_ = updated["Groups"][0]["Timelines"][-1]
            self.assertEqual((copy_["PlayOnOpen"], copy_["BehOnOpen"]), (False, 0))
            self.assertEqual(timeline(updated, 28), timeline(source, 28), "the template keeps its own")
            self.assertEqual(_real_verify(source, updated, report["timelines"]), [])

    def test_what_a_template_refuses(self):
        self.assertIn("is not in this project", self.refused("AMBIGUOUS_DESTINATION", with_template(), [from_template(template_id=99)]))
        self.assertIn("now named 'Template'", self.refused("STALE_PROJECT", with_template(), [from_template(template_name="TEMPLATE")]))
        self.assertIn("to another timeline", self.refused("UNSUPPORTED_NATIVE_TYPE", with_template(crossing=True), [from_template()]))
        follows = with_template()
        timeline(follows, 28)["followSections"] = [332]
        self.assertIn("followSections", self.refused("UNSUPPORTED_NATIVE_TYPE", follows, [from_template()]))
        twice = with_template()
        timeline(twice, 28)["Layers"][1]["Setup"]["Nodes"] = [{"LAId": 612, "LAType": 2, "Inputs": [{"ID": PIN_IN}], "Outputs": []}]
        self.assertIn("pin id appears twice", self.refused("UNSUPPORTED_NATIVE_TYPE", twice, [from_template()]))
        self.assertIn("only a new timeline", self.refused("INVALID_REQUEST", with_template(), [dict(update([("Intro", 0.0, None)], timeline_name="Template", remove=[332]), template_id=28)]))
        self.assertIn("named by its id", self.refused("INVALID_REQUEST", with_template(), [dict(create(), template_name="Template")]))
        self.assertIn("already has a timeline named like", self.refused("DUPLICATE_DESTINATION", with_template(), [from_template(name="TEMPLATE")]))

    def test_verify_sees_a_link_back_into_the_template_a_reused_pin_and_a_wrong_connection(self):
        source, updated, report = plan(with_template(), [from_template()])

        def broken(change):
            bad = copy.deepcopy(updated)
            change(bad)
            return _real_verify(source, bad, report["timelines"])

        def link_back(bad):
            bad["Groups"][0]["Timelines"][-1]["Layers"][0]["Setup"]["Connections"][0]["Window"] = 600

        def pin_reused(bad):
            node = bad["Groups"][0]["Timelines"][-1]["Layers"][0]["Setup"]["Nodes"][0]
            node["InLife"]["ID"] = PIN_LIFE

        def connection(bad):
            bad["LayerConnections"][1]["dstLayer"] = 610

        self.assertIn("Fathom: the timeline in the copy is not the planned one (Layers)", broken(link_back))
        self.assertIn("Fathom: a pin of the copy is one the source already has", broken(pin_reused))
        self.assertIn("the layer connections the copies added are not their templates' own", broken(connection))

    def test_the_catalog_says_which_timelines_can_be_templates(self):
        rows = {r["timeline_id"]: r for r in la_timelines.catalog_timelines(with_template())}
        self.assertEqual((rows[28]["layers"], rows[28]["tracks"], rows[28]["template_problem"]),
                         ([{"name": "Audio", "start": 0.0, "seconds": 600.0, "track": 0}, {"name": "Notch", "start": 12.0, "seconds": 30.0, "track": 1}], 3, None))
        self.assertEqual([l["name"] for l in rows[2]["layers"]], [l["Name"] for l in timeline(sample(1), 2)["Layers"]])
        crossing = {r["timeline_id"]: r for r in la_timelines.catalog_timelines(with_template(crossing=True))}
        self.assertIn("another timeline", crossing[28]["template_problem"])

    def test_through_the_real_transaction_the_show_file_untouched(self):
        ws = Workspace(with_template())
        self.addCleanup(ws.close)
        receipt = run_export(ws.project_path, ws.bundle([from_template(tc=3600.0)]), job_id="20261116T120000000Z_abcdef12")
        self.assertEqual(ws.project_path.read_bytes(), ws.source, "the show file is never written")
        written = adapter._decode(Path(receipt["output_path"]).read_bytes())
        copy_ = written["Groups"][0]["Timelines"][-1]
        self.assertEqual(([l["Name"] for l in copy_["Layers"]], copy_["Name"]), (["Audio", "Notch"], "Fathom"))
        self.assertEqual(timeline(written, 28), timeline(with_template(), 28), "the template is as it was")
        self.assertEqual(receipt["timelines"][0]["template_name"], "Template")


def sample417() -> dict:
    """LightAct 4.17.0's own start project (samples/NOTES.md): Timeline 1 (LAId 2) with two Color grid layers, two tracks and
    LightAct's default Section 1 (LAId 6), every record in 4.17's form."""
    return adapter._decode((SAMPLES / "la_timeline_sample_417_start.la").read_bytes())


class LightAct417(unittest.TestCase):
    """LightAct 4.17.0 [0.60.1]: timelines, sections and tracks are stored with other fields (la_timeline_format RECORDS_417),
    measured on a show saved by 4.16.5 and again by 4.17.0 and on 4.17.0's own start project - every record written into a
    4.17 project is 4.17's, field for field, and a 4.16.5 project still gets 4.16.5's."""

    def keys_of(self, record: dict) -> list[str]:
        return list(record.keys())

    def test_a_new_timeline_and_section_are_lightact_4_17s_records_field_for_field(self):
        theirs = timeline(sample417(), 2)
        binds = [r["LAId"] for r in theirs["OSC.Bind"]]
        mine = fmt.new_timeline([2] + [t["LAId"] for t in theirs["Lanes"]] + [999] + binds, name="Timeline 1", length=600.0, build=fmt.BUILD_417)
        # what a start project's timeline has that a new one does not (4.16.5, samples 0 -> 1): its view and two tracks, not three
        for field in ("Video.Pre", "WinPanUni", "Zoom"):
            mine[field] = theirs[field]
        mine["Lanes"] = mine["Lanes"][:2]
        mine["Layers"] = theirs["Layers"]
        section = fmt.new_section(6, 7, 2, name="Section 1", start=0.0, length=600.0, color=theirs["Sections"][0]["Color"], build=fmt.BUILD_417)
        section["Notes"] = ""
        mine["Sections"] = [section]
        theirs["BehOnOpen"] = 0                                                # a song's timeline opens on Stop (TheTimelinesOnOpen)
        self.assertEqual(json.dumps(mine), json.dumps(theirs), "keys, their order and number types")
        old = fmt.new_timeline(list(range(100, 111)), name="x", length=600.0, build=BUILD)
        self.assertNotIn("LayerGroups", old)
        self.assertIn("Muted", old["Lanes"][0])
        self.assertIn("CFMode", fmt.new_section(1, 2, 3, name="x", start=0.0, length=1.0, color=[0.5, 0.5, 0.5], build=BUILD))

    def test_4_17s_default_section_is_taken_over_and_its_size_follows_its_length(self):
        t = timeline(sample417(), 2)
        self.assertEqual(fmt.adoptable(t, build=fmt.BUILD_417), 6)
        self.assertIsNone(fmt.adoptable(t, build=BUILD), "4.16.5's record is not 4.17's")
        record = copy.deepcopy(t["Sections"][0])
        fmt.set_section(record, name="Intro", start=0.0, length=12.5)
        self.assertEqual((record["Pos"], record["Size"]), ([0.0, 12.5, 0.0], [12.5, 0.0, 0.0]))

    def test_into_a_4_17_project_through_the_real_transaction_every_record_4_17s(self):
        ws = Workspace((SAMPLES / "la_timeline_sample_417_start.la").read_bytes())
        self.addCleanup(ws.close)
        receipt = run_export(ws.project_path, ws.bundle([create("Fathom", tc=3600.0), from_template("Anchor", template_id=2, template_name="Timeline 1", length=95.5)]),
                             job_id="20261118T120000000Z_abcdef17")
        self.assertEqual(ws.project_path.read_bytes(), ws.source, "the show file is never written")
        written = adapter._decode(Path(receipt["output_path"]).read_bytes())
        theirs = timeline(sample417(), 2)
        fathom, anchor = written["Groups"][0]["Timelines"][-2:]
        for made in (fathom, anchor):
            self.assertEqual(self.keys_of(made), self.keys_of(theirs), made["Name"])
            self.assertEqual({tuple(self.keys_of(t)) for t in made["Lanes"]}, {tuple(self.keys_of(theirs["Lanes"][0]))})
            for s in made["Sections"]:
                self.assertEqual(self.keys_of(s), self.keys_of(theirs["Sections"][0]))
                self.assertEqual(s["Size"], [s["Pos"][1], 0.0, 0.0])
        self.assertEqual((fathom["Sections"][0]["OffsetStart"], fathom["Sections"][0]["Mode"]), (3600.0, 1))
        self.assertEqual([l["Name"] for l in anchor["Layers"]], [l["Name"] for l in theirs["Layers"]])
        self.assertEqual({n["LAType"] for l in anchor["Layers"] for n in l["Setup"]["Nodes"]}, {50}, "4.17's graph nodes, copied as they are")
        self.assertEqual(timeline(written, 2), theirs, "the template is as it was")
        self.assertEqual([c.get("template_name") for c in receipt["timelines"]], [None, "Timeline 1"])

    def test_a_template_whose_layers_carry_ids_of_1_000_000_000_and_up_is_copied_with_new_ones(self):
        """Tools that build layers from outside LightAct number them from 1,000,000,000 up (measured 2026-12-21: 220 of 340
        projects read, none of those ids used outside the timeline). They are the timeline's own objects like any other: a
        copy that kept them would share them with the template."""
        project = sample417()
        layers = timeline(project, 2)["Layers"]
        inside = {o["LAId"] for o in adapter._objects(layers) if "LAId" in o}

        def renumber(value, key=None):
            if isinstance(value, dict):
                return {k: renumber(v, k) for k, v in value.items()}
            if isinstance(value, list):
                return [renumber(v, key) for v in value]
            return value + 1_300_000_000 if key in ("LAId", *fmt.TEMPLATE_LINKS) and type(value) is int and value in inside else value

        timeline(project, 2)["Layers"] = renumber(layers)
        ws = Workspace(project)
        self.addCleanup(ws.close)
        receipt = run_export(ws.project_path, ws.bundle([from_template("Anchor", template_id=2, template_name="Timeline 1", length=95.5)]),
                             job_id="20261221T120000000Z_abcdef18")
        written = adapter._decode(Path(receipt["output_path"]).read_bytes())
        theirs, anchor = timeline(written, 2), written["Groups"][0]["Timelines"][-1]
        self.assertEqual(theirs, timeline(project, 2), "the template is as it was")
        ids = [{o["LAId"] for o in adapter._objects(t["Layers"]) if "LAId" in o} for t in (theirs, anchor)]
        self.assertEqual(len(ids[0]), len(inside))
        self.assertEqual((len(ids[1]), ids[0] & ids[1]), (len(inside), set()), "every object of the copy has an id of its own")
        links = {o[k] for o in adapter._objects(anchor["Layers"]) for k in fmt.TEMPLATE_LINKS if type(o.get(k)) is int}
        self.assertEqual(links & ids[0], set(), "and no link of the copy points into the template")

    def test_an_update_takes_4_17s_default_over_and_a_retime_moves_only_the_start_tc(self):
        source, updated, report = plan(sample417(), [update([("Intro", 0.0, 6), ("Verse", 20.0, None)], timeline_id=2, timeline_name="Timeline 1", tc=3600.0)])
        t = timeline(updated, 2)
        self.assertEqual(report["timelines"][0]["adopted"], 6)
        self.assertEqual([(s["Name"], s["Pos"], s["Size"], s["Mode"]) for s in t["Sections"]],
                         [("Intro", [0.0, 20.0, 0.0], [20.0, 0.0, 0.0], 1), ("Verse", [20.0, 580.0, 0.0], [580.0, 0.0, 0.0], 0)])
        self.assertEqual({tuple(s.keys()) for s in t["Sections"]}, {tuple(timeline(source, 2)["Sections"][0].keys())})
        self.assertEqual(_real_verify(source, updated, report["timelines"]), [])
        with_tc = sample417()
        timeline(with_tc, 2)["Sections"][0].update(OffsetStart=3600.0, Mode=1)
        source, updated, report = plan_order(with_tc, [retime(timeline_id=2, name="Timeline 1", to=7200.0, frm=3600.0)], None)
        expected = copy.deepcopy(timeline(source, 2))
        expected["Sections"][0]["OffsetStart"] = 7200.0
        expected["ShowOffsetLabels"] = True
        self.assertEqual(timeline(updated, 2), expected)
        self.assertEqual(_real_verify(source, updated, report["timelines"]), [])


class LightAct418(unittest.TestCase):
    """LightAct 4.18.0: its timelines, sections, tracks and layers have 4.17.0's fields (samples/NOTES.md), so a 4.18 project gets
    exactly the records a 4.17 one gets - a new timeline, a copy of a template, sections, a Start TC."""

    def test_a_4_18_project_gets_the_records_a_4_17_one_gets(self):
        entries = [create("Fathom", tc=3600.0), update([("Intro", 0.0, 6), ("Verse", 20.0, None)], timeline_id=2, timeline_name="Timeline 1", tc=7200.0)]
        out = {}
        for build in (fmt.BUILD_417, fmt.BUILD_418):
            project = sample417()
            project["Version"] = build
            ws = Workspace(project)
            self.addCleanup(ws.close)
            self.assertTrue(strukture_lightact.run({"command": "catalog", "project": str(ws.project_path)})["result"]["timeline_format"]["writable"], build)
            for name, timelines in (("made", entries), ("copied", [from_template("Anchor", template_id=2, template_name="Timeline 1", length=95.5)])):
                with mock.patch.object(fmt.secrets, "choice", random.Random(418).choice):          # the same new pins in both
                    receipt = run_export(ws.project_path, ws.bundle(timelines), job_id=f"job_{name}_{build.split('-')[0].replace('.', '')}")
                self.assertEqual((receipt["status"], receipt["lightact_version"]), ("complete", build))
                written = adapter._decode(Path(receipt["output_path"]).read_bytes())
                self.assertEqual(written.pop("Version"), build)
                out[(build, name)] = json.dumps(written)                                              # fields, their order and number types
            self.assertEqual(ws.project_path.read_bytes(), ws.source, "the show file is never written")
        for name in ("made", "copied"):
            self.assertEqual(out[(fmt.BUILD_418, name)], out[(fmt.BUILD_417, name)], name)


class Bundled(unittest.TestCase):
    def test_every_module_of_the_helper_is_in_the_apps_bundle_list(self):
        """The app copies the helper by an explicit list (cpp/juce_app/CMakeLists.txt): a module missing there is missing
        from the installed app, and a command that imports it fails only on the user's machine."""
        cmake = (fixtures.ROOT.parents[1] / "cpp" / "juce_app" / "CMakeLists.txt").read_text(encoding="utf-8")
        listed = set(re.findall(r'\$\{STRUKTURE_LIGHTACT_HELPER_DIR\}/([A-Za-z0-9_]+\.py)"', cmake))
        modules = {p.name for p in fixtures.ROOT.glob("*.py")}
        self.assertEqual(modules - listed, set(), "add these to STRUKTURE_LIGHTACT_HELPER_FILES")


if __name__ == "__main__":
    unittest.main()
