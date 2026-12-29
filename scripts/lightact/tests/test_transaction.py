from __future__ import annotations

import copy
import hashlib
import json
import tempfile
import unittest
from pathlib import Path

import fixtures
from fixtures import DURATION, package, project, write_project

import la_transaction
from la_transaction import ExportError, classify, publish_exclusive, read_journal, recover, run_export, semantic_diff, stage_bytes
from lightact_adapter import VENDORED_SHA256
from lightact_adapter import curve_import as adapter
from lightact_adapter.strukture_native import SENTINEL, native_saved_keys, serialize_coordinate

ARTIFACT_ORDER = ["backup", "package", "targets", "native_keys", "output", "provenance", "report"]


BUILD_4165 = "4.16.5-0-g99f45723d"
BUILD_417 = "4.17.0-0-ga53e80a17"
BUILD_418 = "4.18.0-0-g39c26b16a"


def sha(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


class Workspace:
    def __init__(self, data: dict | None = None):
        self._tmp = tempfile.TemporaryDirectory()
        self.root = Path(self._tmp.name)
        self.show = self.root / "Show"
        self.show.mkdir()
        self.project_path, self.source = write_project(self.show, data)
        self.digest = sha(self.source)
        self.package_path = self.root / "job" / "package.json"
        self.package_path.parent.mkdir()
        self.write_package(package(self.digest))

    def write_package(self, data: dict) -> None:
        self.package_path.write_text(json.dumps(data), encoding="utf-8")

    def files(self) -> list[str]:
        return sorted(p.relative_to(self.show).as_posix() for p in self.show.rglob("*") if p.is_file())

    def temps(self) -> list[str]:
        return [f for f in self.files() if f.endswith(".tmp")]

    def close(self) -> None:
        self._tmp.cleanup()


class VendoredAdapter(unittest.TestCase):
    def test_vendored_files_are_byte_identical_to_what_was_measured(self):
        folder = fixtures.ROOT / "lightact_adapter"
        for name, expected in VENDORED_SHA256.items():
            self.assertEqual(sha((folder / name).read_bytes()), expected, f"{name} drifted from the vendored copy")

    def test_every_adapter_refusal_maps_to_a_code(self):
        source = json.dumps(project(), separators=(",", ":")).encode()
        digest = sha(source)

        def code(mutate_package=None, mutate_project=None) -> str:
            data, pack = project(), package(digest)
            if mutate_project:
                mutate_project(data)
                raw = json.dumps(data, separators=(",", ":")).encode()
                pack = package(sha(raw))
            else:
                raw = source
            if mutate_package:
                mutate_package(pack)
            with self.assertRaises(ExportError) as caught:
                la_transaction.plan(raw, json.dumps(pack).encode())
            return caught.exception.code

        first = lambda p: p["parameters"][0]["components"][0]                      # noqa: E731
        self.assertEqual(code(lambda p: p["target"].update(project_sha256="0" * 64)), "STALE_PROJECT")
        self.assertEqual(code(lambda p: p["target"].update(lightact_version="4.15")), "UNSUPPORTED_LIGHTACT_BUILD")
        self.assertEqual(code(mutate_project=lambda d: d.update(Version="4.17.0")), "UNSUPPORTED_LIGHTACT_BUILD")
        self.assertEqual(code(lambda p: p["target"].update(layer_id=999)), "AMBIGUOUS_DESTINATION")
        self.assertEqual(code(lambda p: p["target"].update(track_id=11)), "AMBIGUOUS_DESTINATION")
        self.assertEqual(code(lambda p: p.update(duration_seconds=7.5)), "DURATION_MISMATCH")
        self.assertEqual(code(lambda p: p["parameters"][1]["components"][0].update(variable_id=1001, curve_id=1002)), "DUPLICATE_DESTINATION")
        self.assertEqual(code(lambda p: first(p).update(variable_id=1102)), "UNSUPPORTED_NATIVE_TYPE")
        self.assertEqual(code(lambda p: first(p).update(keys=[[0.0, 0.0, "linear"], [DURATION, 1.5, "hold"]])), "INVALID_KEYS")
        self.assertEqual(code(lambda p: first(p).update(keys=[[0.0, 0.0, "smooth"], [DURATION, 1.0, "hold"]])), "INVALID_KEYS")
        self.assertEqual(code(lambda p: first(p).update(keys=[[0.0, 0.0, "linear"], [4.0, 1.0, "hold"]])), "INVALID_KEYS")
        self.assertEqual(code(lambda p: first(p).update(keys=[[0.0, 0.0, "linear"], [4.0, 1.0, "linear"], [4.0 + 1e-10, 0.5, "linear"], [DURATION, 1.0, "hold"]])), "TIME_QUANTIZATION_COLLISION")

        def shift(d):
            d["Groups"][0]["Timelines"][0]["Layers"][0]["Pos"][0] = 2.0
        self.assertEqual(code(mutate_project=shift), "NONZERO_LAYER_START")

        def odd_keys(d):                                                                             # a key layout no measured save has
            d["Groups"][0]["Timelines"][0]["Layers"][0]["Setup"]["Variables"][0]["Vars"][0]["VariableCurve"]["Curves"][0]["Keys"] = [[0.0, 0.2, SENTINEL, 7], [1.0, 0.2, SENTINEL, 0]]
        self.assertEqual(code(mutate_project=odd_keys), "UNSUPPORTED_NATIVE_TYPE")
        self.assertEqual(code(mutate_project=lambda d: d.update(Version=BUILD_4165)), "UNSUPPORTED_LIGHTACT_BUILD")   # a listed build, but not the package's
        self.assertEqual(classify("something nobody mapped"), "INVALID_REQUEST")

    def test_package_limits(self):
        pack = package("0" * 64)
        with self.assertRaises(ExportError) as caught:
            old, la_transaction.MAX_TOTAL_KEYS = la_transaction.MAX_TOTAL_KEYS, 3
            try:
                la_transaction.plan(json.dumps(project()).encode(), json.dumps(pack).encode())
            finally:
                la_transaction.MAX_TOTAL_KEYS = old
        self.assertEqual(caught.exception.code, "RESOURCE_LIMIT")


class LightActBuilds(unittest.TestCase):
    """The builds the writer takes are the vendored WRITER_BUILDS: 4.16.5 writes exactly as 4.16.0 does (its own Save measured
    on the real show, la_transaction.NATIVE_SAVE_MEASURED: verified, though the vendored table says pending), an unlisted
    build writes nothing at all."""

    def stamped(self, version: str) -> Workspace:
        data = project()
        data["Version"] = version
        ws = Workspace(data)
        self.addCleanup(ws.close)
        pack = package(ws.digest)
        pack["target"]["lightact_version"] = version
        ws.write_package(pack)
        return ws

    @staticmethod
    def mapping() -> dict:
        return {"name": "mapping lane", "layer_id": 400, "variable_id": 4005, "curve_id": 4006, "duration_seconds": DURATION,
                "keys": [[0, 7002, 0.25], [2.5, 7001, 0.75], [6.0, 7002, 0.25]]}

    def test_a_4165_project_exports_the_same_keys_as_a_4160_one(self):
        old, new = self.stamped(fixtures.BUILD), self.stamped(BUILD_4165)
        a = run_export(old.project_path, old.package_path, job_id="job_build4160")
        b = run_export(new.project_path, new.package_path, job_id="job_build4165")
        self.assertEqual((a["status"], a["lightact_version"], a["writer_evidence"]), ("complete", fixtures.BUILD, "native_save_verified"))
        self.assertEqual((b["status"], b["lightact_version"], b["writer_evidence"]), ("complete", BUILD_4165, "native_save_verified"))
        out_a, out_b = (adapter._decode(Path(r["output_path"]).read_bytes()) for r in (a, b))
        self.assertEqual(out_b["Version"], BUILD_4165)                                               # the project keeps the build that saved it
        out_b["Version"] = out_a["Version"]
        self.assertEqual(out_b, out_a)                                                               # and nothing else differs
        provenance = json.loads(Path(b["provenance_path"]).read_text(encoding="utf-8"))
        self.assertEqual((provenance["helper"]["lightact_version"], provenance["helper"]["writer_evidence"]), (BUILD_4165, "native_save_verified"))
        self.assertEqual(new.project_path.read_bytes(), new.source)

    def test_a_4170_project_exports_the_same_keys_its_own_save_still_pending(self):
        """LightAct 4.17.0 stores variables, curves and keys as 4.16 does (la_transaction.LATER_BUILDS): the writer takes it
        and writes exactly what it writes into a 4.16.0 project, said to be `native_save_pending` until 4.17's own Save of a
        written project is measured. Its graph nodes are LAType 50: one with LightAct's null id does not stop the read."""
        old, new = self.stamped(fixtures.BUILD), self.stamped(BUILD_417)
        a = run_export(old.project_path, old.package_path, job_id="job_build4160b")
        b = run_export(new.project_path, new.package_path, job_id="job_build4170")
        self.assertEqual((b["status"], b["lightact_version"], b["writer_evidence"]), ("complete", BUILD_417, "native_save_pending"))
        out_a, out_b = (adapter._decode(Path(r["output_path"]).read_bytes()) for r in (a, b))
        out_b["Version"] = out_a["Version"]
        self.assertEqual(out_b, out_a)
        data = project()
        data["Version"] = BUILD_417
        data["Groups"][0]["Timelines"][0]["Layers"][0]["Setup"]["Nodes"].append({"LAId": SENTINEL, "LAType": 50, "Type": 8, "Data": {"Output": True}, "Inputs": [], "Outputs": []})
        la_transaction._check_ids(data)                                                              # a 4.17 getter left with the null id
        data["Groups"][0]["Timelines"][0]["Layers"][0]["Setup"]["Nodes"][-1]["LAType"] = 29
        with self.assertRaises(ValueError):
            la_transaction._check_ids(data)                                                          # anything else with it still cannot be read

    def test_a_4180_project_exports_the_same_keys_as_a_4160_one_its_own_save_measured(self):
        """LightAct 4.18.0 stores what the writer touches as 4.17.0 does, and its own Save kept every key the writer wrote
        (la_transaction.NATIVE_SAVE_MEASURED): the same bytes as into a 4.16.0 project but for the build, and no "pending"."""
        old, new = self.stamped(fixtures.BUILD), self.stamped(BUILD_418)
        a = run_export(old.project_path, old.package_path, job_id="job_build4160c")
        b = run_export(new.project_path, new.package_path, job_id="job_build4180")
        self.assertEqual((b["status"], b["lightact_version"], b["writer_evidence"]), ("complete", BUILD_418, "native_save_verified"))
        out_a, out_b = (adapter._decode(Path(r["output_path"]).read_bytes()) for r in (a, b))
        self.assertEqual(out_b["Version"], BUILD_418)                                                # the project keeps the build that saved it
        out_b["Version"] = out_a["Version"]
        self.assertEqual(out_b, out_a)
        self.assertEqual(new.project_path.read_bytes(), new.source)

    def test_the_catalog_names_the_build_and_what_is_known_of_it(self):
        import strukture_lightact
        for version, writer, evidence in ((fixtures.BUILD, fixtures.BUILD, "native_save_verified"), (BUILD_4165, BUILD_4165, "native_save_verified"),
                                          (BUILD_417, BUILD_417, "native_save_pending"), (BUILD_418, BUILD_418, "native_save_verified"),
                                          ("4.18.0-0-gabcdef123", None, None)):
            ws = self.stamped(version)
            out = strukture_lightact.run({"command": "catalog", "project": str(ws.project_path)})
            self.assertTrue(out["ok"], out)
            catalog = out["result"]
            self.assertEqual((catalog["lightact_version"], catalog["writer_version"], catalog["writer_evidence"]), (version, writer, evidence))
            self.assertEqual(catalog["supported_writer_versions"], list(adapter.WRITER_BUILDS))
            floats = [v for g in catalog["groups"] for t in g["timelines"] for tr in t["tracks"] for l in tr["layers"] if l["start_seconds"] == 0
                      for v in l["variables"] if v["native_type"] == 1 and v["name"] == "Opacity"]
            self.assertTrue(floats)
            self.assertEqual({v["import_supported"] for v in floats}, {writer is not None}, version)
        selftest = strukture_lightact.run({"command": "selftest"})["result"]
        self.assertEqual(selftest["writer_builds"], adapter.WRITER_BUILDS)
        self.assertTrue(selftest["vendored_intact"])

    def test_an_unlisted_build_writes_nothing_not_even_a_mapping_alone(self):
        ws = self.stamped("4.18.0-0-gabcdef123")
        for document in (None, {"schema": la_transaction.BUNDLE_SCHEMA, "packages": [], "references": [self.mapping()]}):
            if document:
                ws.write_package(document)
            with self.assertRaises(ExportError) as caught:
                run_export(ws.project_path, ws.package_path, job_id="job_build4170")
            self.assertEqual(caught.exception.code, "UNSUPPORTED_LIGHTACT_BUILD")
            self.assertIn(f"supported: {fixtures.BUILD}, {BUILD_4165}, {BUILD_417}, {BUILD_418}", str(caught.exception))
            self.assertEqual(ws.files(), ["Show.la"])
        listed = self.stamped(BUILD_4165)                                                            # a listed build takes a Mapping alone
        listed.write_package({"schema": la_transaction.BUNDLE_SCHEMA, "packages": [], "references": [self.mapping()]})
        report = run_export(listed.project_path, listed.package_path, job_id="job_build4165m")
        self.assertEqual((report["changed_components"], report["lightact_version"], report["writer_evidence"]), (1, BUILD_4165, "native_save_verified"))

    def test_a_build_is_promoted_only_on_measured_evidence(self):
        # the vendored file itself still says pending (it is hash-pinned); the promotion is ours, with its evidence
        self.assertIn("4.16.5-0-g99f45723d", la_transaction.NATIVE_SAVE_MEASURED)
        source = (fixtures.ROOT / "lightact_adapter" / "curve_import.py").read_text(encoding="utf-8")
        self.assertIn('"4.16.5-0-g99f45723d": "native_save_pending"', source)
        self.assertEqual(adapter.WRITER_BUILDS, {fixtures.BUILD: "native_save_verified", BUILD_4165: "native_save_verified", BUILD_417: "native_save_pending",
                                                 BUILD_418: "native_save_verified"})
        # a build the vendored table does not know: listed with what was compared, verified only with its own Save measured
        self.assertEqual(sorted(la_transaction.LATER_BUILDS), [BUILD_417, BUILD_418])
        self.assertIn(BUILD_418, la_transaction.NATIVE_SAVE_MEASURED)
        self.assertNotIn(BUILD_417, la_transaction.NATIVE_SAVE_MEASURED)


class Publication(unittest.TestCase):
    def test_publish_never_replaces(self):
        with tempfile.TemporaryDirectory() as raw:
            folder = Path(raw)
            final = folder / "Show__curves_x.la"
            tmp = stage_bytes(final, "jobjobjob1", b"new")
            self.assertEqual(tmp.parent, final.parent)                           # same folder, same filesystem
            final.write_bytes(b"already here")
            with self.assertRaises(FileExistsError):
                publish_exclusive(tmp, final)
            self.assertEqual(final.read_bytes(), b"already here")
            final.unlink()
            publish_exclusive(tmp, final)
            self.assertEqual(final.read_bytes(), b"new")
            self.assertFalse(tmp.exists())

    def test_semantic_diff_sees_anything_outside_the_selected_fields(self):
        before = project()
        after = copy.deepcopy(before)
        layer = after["Groups"][0]["Timelines"][0]["Layers"][0]
        var = layer["Setup"]["Variables"][0]["Vars"][0]
        var["InputSource"] = 3
        var["VariableCurve"]["Curves"][0]["Keys"] = [[0.0, 1.0, SENTINEL, 0]]
        self.assertEqual(semantic_diff(before, after, curve_ids={1002}, variable_ids={1001}), [])
        self.assertTrue(semantic_diff(before, after, curve_ids={1002}, variable_ids=set()))          # InputSource of an unselected variable
        self.assertTrue(semantic_diff(before, after, curve_ids=set(), variable_ids={1001}))
        after["ProjectSettings"]["Count"] = 1.0                                                   # 1 became 1.0: types are compared strictly
        self.assertIn("/ProjectSettings/Count: int became float", semantic_diff(before, after, curve_ids={1002}, variable_ids={1001}))
        other = copy.deepcopy(before)
        other["Groups"][0]["Timelines"][0]["Layers"][0]["Size"] = 9.0
        self.assertEqual(len(semantic_diff(before, other, curve_ids=set(), variable_ids=set())), 1)


class Export(unittest.TestCase):
    def setUp(self):
        self.ws = Workspace()
        self.addCleanup(self.ws.close)

    def test_backup_first_then_a_new_sibling_project_and_the_source_is_untouched(self):
        stages: list[str] = []
        report = run_export(self.ws.project_path, self.ws.package_path, job_id="job_0000001", expected_project_sha256=self.ws.digest,
                            provenance={"source": {"song": "Fathom"}}, progress=lambda p, s, m: stages.append(s))
        self.assertEqual(report["status"], "complete")
        self.assertEqual(self.ws.project_path.read_bytes(), self.ws.source)
        self.assertEqual(self.ws.files(), [
            "Curve Imports/Backups/Show__before_curves_job_0000001.la", "Curve Imports/Inbox/job_0000001.curves.json",
            "Curve Imports/Reports/job_0000001.export-provenance.json", "Curve Imports/Reports/job_0000001.journal.jsonl",
            "Curve Imports/Reports/job_0000001.native-keys.json", "Curve Imports/Reports/job_0000001.report.json",
            "Curve Imports/Targets/job_0000001.targets.json", "Show.la", "Show__curves_job_0000001.la"])
        self.assertEqual(Path(report["backup_path"]).read_bytes(), self.ws.source)                   # byte-identical
        self.assertEqual(report["backup_sha256"], self.ws.digest)
        self.assertEqual(Path(report["output_path"]).parent, self.ws.project_path.resolve().parent)  # beside the source: relative media paths resolve
        journal = read_journal(Path(report["journal_path"]))
        self.assertEqual([r["artifact"] for r in journal if r["stage"] == "published"], ARTIFACT_ORDER)
        self.assertEqual(journal[-1]["stage"], "complete")
        self.assertEqual([s for i, s in enumerate(stages) if i == 0 or stages[i - 1] != s], ["validating", "backing_up", "writing_copy", "complete"])

        output = adapter._decode(Path(report["output_path"]).read_bytes())
        self.assertEqual(semantic_diff(adapter._decode(self.ws.source), output, curve_ids={1002, 1004, 1006}, variable_ids={1001, 1003, 1005}), [])
        var = output["Groups"][0]["Timelines"][0]["Layers"][0]["Setup"]["Variables"][0]["Vars"][0]
        self.assertEqual(var["InputSource"], 3)
        keys = var["VariableCurve"]["Curves"][0]["Keys"]
        self.assertEqual(keys, [[0.0, 0.0, SENTINEL, 1], [serialize_coordinate(2.5 / DURATION), 1.0, SENTINEL, 1], [1.0, 0.25, SENTINEL, 0]])
        other = output["Groups"][0]["Timelines"][1]["Layers"][0]["Setup"]["Variables"][0]["Vars"][0]
        self.assertEqual(other["InputSource"], 0)                                                     # the same-named variable of another layer is not touched

        native = json.loads(Path(report["native_keys_path"]).read_text(encoding="utf-8"))
        self.assertEqual(native["components"][0]["keys"], keys)
        self.assertEqual(native["components"][0]["keys_after_one_save"], native_saved_keys(keys))
        provenance = json.loads(Path(report["provenance_path"]).read_text(encoding="utf-8"))
        self.assertEqual(provenance["source"], {"song": "Fathom"})                                     # the frontend's record is kept as it came
        self.assertEqual(provenance["lightact_project"]["sha256"], self.ws.digest)
        self.assertEqual(provenance["milestones"], {"packageStaged": True, "projectCopyCreated": True, "opened": False, "playbackChecked": False, "visualResultAccepted": False})
        self.assertFalse(report["runtime_verified"])

    def test_two_exports_never_share_or_overwrite_a_file(self):
        a = run_export(self.ws.project_path, self.ws.package_path)
        b = run_export(self.ws.project_path, self.ws.package_path)
        self.assertNotEqual(a["job_id"], b["job_id"])
        self.assertNotEqual(a["backup_path"], b["backup_path"])
        self.assertEqual(Path(a["backup_path"]).read_bytes(), self.ws.source)
        with self.assertRaises(ExportError) as caught:                                                # a job id whose files exist is refused outright
            run_export(self.ws.project_path, self.ws.package_path, job_id=a["job_id"])
        self.assertEqual(caught.exception.code, "RECOVERY_REQUIRED")
        self.assertEqual(Path(a["output_path"]).read_bytes(), Path(b["output_path"]).read_bytes())

    def test_a_project_saved_again_is_stale_before_anything_is_written(self):
        with self.assertRaises(ExportError) as caught:
            run_export(self.ws.project_path, self.ws.package_path, expected_project_sha256="1" * 64)
        self.assertEqual(caught.exception.code, "STALE_PROJECT")
        self.assertEqual(self.ws.files(), ["Show.la"])
        changed = project()
        changed["ProjectSettings"]["Ratio"] = 2.0
        self.ws.project_path.write_bytes(json.dumps(changed, separators=(",", ":")).encode())
        with self.assertRaises(ExportError) as caught:                                                # the package still carries the old fingerprint
            run_export(self.ws.project_path, self.ws.package_path)
        self.assertEqual(caught.exception.code, "STALE_PROJECT")
        self.assertEqual(self.ws.files(), ["Show.la"])

    def test_lightact_saving_during_the_export_ends_stale_with_the_backup_kept(self):
        def save_in_between(stage: str) -> None:
            if stage == "stage:native_keys":
                self.ws.project_path.write_bytes(self.ws.source + b" ")
        with self.assertRaises(ExportError) as caught:
            run_export(self.ws.project_path, self.ws.package_path, job_id="job_stale001", fault=save_in_between)
        self.assertEqual(caught.exception.code, "STALE_PROJECT")
        files = self.ws.files()
        self.assertNotIn("Show__curves_job_stale001.la", files)                                       # no project copy was published
        self.assertEqual((self.ws.show / "Curve Imports/Backups/Show__before_curves_job_stale001.la").read_bytes(), self.ws.source)
        self.assertEqual(self.ws.temps(), [])
        stages = [r["stage"] for r in read_journal(self.ws.show / "Curve Imports/Reports/job_stale001.journal.jsonl")]
        self.assertIn("stale", stages)
        self.assertNotIn("complete", stages)

    def test_a_failure_at_any_publication_step_leaves_the_source_earlier_artifacts_and_no_temp_files(self):
        for step in [f"{kind}:{name}" for name in ARTIFACT_ORDER for kind in ("stage", "publish")]:
            with self.subTest(step=step):
                ws = Workspace()
                try:
                    def fail(stage: str, step=step) -> None:
                        if stage == step:
                            raise OSError(28, "No space left on device")
                    with self.assertRaises(ExportError) as caught:
                        run_export(ws.project_path, ws.package_path, job_id="job_fault001", fault=fail)
                    name = step.split(":")[1]
                    self.assertEqual(caught.exception.code, "BACKUP_FAILED" if name == "backup" else "OUTPUT_PUBLISH_FAILED")
                    self.assertEqual(ws.project_path.read_bytes(), ws.source)
                    self.assertEqual(ws.temps(), [])
                    published = list(caught.exception.detail["published"])
                    self.assertEqual(published, ARTIFACT_ORDER[:ARTIFACT_ORDER.index(name)])
                    for earlier in published:
                        self.assertTrue(Path(caught.exception.detail["published"][earlier]["path"]).is_file())
                    if name == "backup":
                        self.assertNotIn("Show__curves_job_fault001.la", ws.files())
                    self.assertFalse((ws.show / "Curve Imports/Reports/job_fault001.report.json").exists())   # no receipt: not complete
                    state = recover(ws.project_path, "job_fault001")
                    self.assertEqual(state["state"], "nothing_published" if name == "backup" else
                                     "output_without_receipt" if name == "provenance" else
                                     "complete" if name == "report" else "backup_only")
                    self.assertEqual(ws.project_path.read_bytes(), ws.source)
                finally:
                    ws.close()

    def test_recovery_writes_only_the_missing_receipt_and_is_idempotent(self):
        def die_before_receipt(stage: str) -> None:
            if stage == "stage:report":
                raise OSError("power cut")
        with self.assertRaises(ExportError):
            run_export(self.ws.project_path, self.ws.package_path, job_id="job_recover1", fault=die_before_receipt)
        before = self.ws.files()
        first = recover(self.ws.project_path, "job_recover1")
        self.assertEqual(first["state"], "complete")
        self.assertEqual(sorted(set(self.ws.files()) - set(before)), ["Curve Imports/Reports/job_recover1.report.json"])
        receipt = json.loads(Path(first["report_path"]).read_text(encoding="utf-8"))
        self.assertTrue(receipt["recovered"])
        self.assertTrue(all(a["verified"] for a in first["artifacts"].values()))
        after = self.ws.files()
        self.assertEqual(recover(self.ws.project_path, "job_recover1")["state"], "complete")           # again: nothing new, nothing overwritten
        self.assertEqual(self.ws.files(), after)
        with self.assertRaises(ExportError):
            recover(self.ws.project_path, "job_unknown01")

    def test_a_leftover_temp_file_of_this_job_is_removed_and_nobody_elses(self):
        folder = adapter.setup_folder(self.ws.project_path)
        mine = folder / "Backups" / ".Show__before_curves_job_temp0001.la.job_temp0001.tmp"
        theirs = folder / "Backups" / ".Show__before_curves_other.la.job_other001.tmp"
        def crash(stage: str) -> None:
            if stage == "publish:backup":
                raise KeyboardInterrupt()                                                              # the process dies with a staged temp on disk
        with self.assertRaises(KeyboardInterrupt):
            theirs.write_bytes(b"x")
            run_export(self.ws.project_path, self.ws.package_path, job_id="job_temp0001", fault=crash)
        self.assertFalse(mine.exists())
        self.assertTrue(theirs.exists())

    def test_cancel_before_publication_writes_nothing_but_the_journal(self):
        with self.assertRaises(ExportError) as caught:
            run_export(self.ws.project_path, self.ws.package_path, job_id="job_cancel01", cancelled=lambda: True)
        self.assertEqual(caught.exception.code, "CANCELLED")
        self.assertEqual(self.ws.files(), ["Curve Imports/Reports/job_cancel01.journal.jsonl", "Show.la"])
        calls = {"n": 0}
        def after_backup() -> bool:
            calls["n"] += 1
            return calls["n"] > 1
        with self.assertRaises(ExportError):
            run_export(self.ws.project_path, self.ws.package_path, job_id="job_cancel02", cancelled=after_backup)
        self.assertIn("Curve Imports/Backups/Show__before_curves_job_cancel02.la", self.ws.files())    # a published backup is kept and reported
        self.assertNotIn("Show__curves_job_cancel02.la", self.ws.files())

    def test_a_changed_block_is_stale(self):
        block = self.ws.root / "Block.dfxdll"
        block.write_bytes(b"revision one")
        good = [{"path": block.as_posix(), "sha256": sha(b"revision one")}]
        self.assertEqual(run_export(self.ws.project_path, self.ws.package_path, expected_blocks=good)["status"], "complete")
        block.write_bytes(b"revision two")
        with self.assertRaises(ExportError) as caught:
            run_export(self.ws.project_path, self.ws.package_path, expected_blocks=good)
        self.assertEqual(caught.exception.code, "STALE_BLOCK")

    def test_video_opacity_exports_with_no_notch_profile_at_all(self):
        ramp = [[0.0, 0.0, "linear"], [4.0, 0.5, "linear"], [DURATION, 1.0, "hold"]]                  # opacity 0 -> an intermediate value -> 1
        pack = package(self.ws.digest, components=[{"name": "Opacity", "kind": "float", "components": [
            {"name": "value", "variable_id": 4001, "curve_id": 4002, "keys": ramp}]}])
        pack["target"].update(track_id=11, layer_id=400)
        self.ws.write_package(pack)
        report = run_export(self.ws.project_path, self.ws.package_path, job_id="job_video001")
        self.assertEqual((report["status"], report["changed_components"]), ("complete", 1))
        out = adapter._decode(Path(report["output_path"]).read_bytes())
        clip = out["Groups"][0]["Timelines"][0]["Layers"][1]
        var = clip["Setup"]["Variables"][0]["Vars"][0]
        self.assertEqual((var["Name"], var["InputSource"]), ("Opacity", 3))
        self.assertEqual([k[:2] for k in var["VariableCurve"]["Curves"][0]["Keys"]], [[0.0, 0.0], [0.5, 0.5], [1.0, 1.0]])
        self.assertEqual(clip["Setup"]["Variables"][0]["Vars"][1]["InputSource"], 0)
        notch_layer = out["Groups"][0]["Timelines"][0]["Layers"][0]
        self.assertEqual(notch_layer, adapter._decode(self.ws.source)["Groups"][0]["Timelines"][0]["Layers"][0])   # the Notch layer beside it is untouched
        self.assertEqual(self.ws.project_path.read_bytes(), self.ws.source)

    def bundle(self, *packs: dict) -> dict:
        return {"schema": la_transaction.BUNDLE_SCHEMA, "packages": list(packs)}

    def video_package(self, **target) -> dict:
        ramp = [[0.0, 0.0, "linear"], [4.0, 0.5, "linear"], [DURATION, 1.0, "hold"]]
        pack = package(self.ws.digest, components=[{"name": "Opacity", "kind": "float", "components": [
            {"name": "value", "variable_id": 4001, "curve_id": 4002, "keys": ramp}]}])
        pack["target"].update(track_id=11, layer_id=400, **target)
        return pack

    def test_a_bundle_writes_several_layers_of_one_timeline_in_one_transaction(self):
        self.ws.write_package(self.bundle(package(self.ws.digest), self.video_package()))
        report = run_export(self.ws.project_path, self.ws.package_path, job_id="job_bundle01")
        self.assertEqual((report["status"], report["changed_components"]), ("complete", 4))
        self.assertEqual([(l["target"]["layer_id"], l["changed_components"]) for l in report["layers"]], [(100, 3), (400, 1)])
        self.assertEqual(sorted({c["layer_id"] for c in report["changes"]}), [100, 400])
        self.assertEqual(sum(1 for f in self.ws.files() if f.endswith(".la")), 3)                 # the source, ONE backup, ONE new project
        out = adapter._decode(Path(report["output_path"]).read_bytes())
        notch_layer, clip = out["Groups"][0]["Timelines"][0]["Layers"][:2]
        self.assertEqual([v["InputSource"] for v in notch_layer["Setup"]["Variables"][0]["Vars"][:4]], [3, 3, 3, 0])
        self.assertEqual(clip["Setup"]["Variables"][0]["Vars"][0]["InputSource"], 3)
        self.assertEqual([k[:2] for k in clip["Setup"]["Variables"][0]["Vars"][0]["VariableCurve"]["Curves"][0]["Keys"]], [[0.0, 0.0], [0.5, 0.5], [1.0, 1.0]])
        native = json.loads(Path(report["native_keys_path"]).read_text(encoding="utf-8"))
        self.assertEqual(sorted((c["layer_id"], c["variable_id"]) for c in native["components"]), [(100, 1001), (100, 1003), (100, 1005), (400, 4001)])
        self.assertTrue(all(c["duration_seconds"] == DURATION for c in native["components"]))
        self.assertEqual(json.loads(Path(report["package_path"]).read_text(encoding="utf-8"))["schema"], la_transaction.BUNDLE_SCHEMA)   # staged as it was sent
        self.assertEqual(self.ws.project_path.read_bytes(), self.ws.source)
        # the same two packages one after the other give the same project: the bundle is the chain, in one go
        single = Workspace()
        try:
            first = run_export(single.project_path, single.package_path, job_id="job_chain001")
            self.assertEqual(adapter._decode(Path(first["output_path"]).read_bytes())["Groups"][0]["Timelines"][0]["Layers"][0], notch_layer)
        finally:
            single.close()

    def test_a_bundle_is_all_or_nothing(self):
        late = self.video_package()
        late["target"]["layer_id"] = 410                                                             # the clip placed later on the timeline
        late["parameters"][0]["components"][0].update(variable_id=4101, curve_id=4102)
        for packs, code, words in (((package(self.ws.digest), late), "NONZERO_LAYER_START", "Layer 410"),
                                   ((package(self.ws.digest), package(self.ws.digest)), "DUPLICATE_DESTINATION", "A layer takes one package"),
                                   ((package(self.ws.digest), self.video_package(project_sha256="0" * 64)), "STALE_PROJECT", "Layer 400")):
            self.ws.write_package(self.bundle(*packs))
            with self.assertRaises(ExportError) as caught:
                run_export(self.ws.project_path, self.ws.package_path, job_id="job_bundle02")
            self.assertEqual(caught.exception.code, code)
            self.assertIn(words, str(caught.exception))
            self.assertEqual(self.ws.files(), ["Show.la"])                                           # the good first package wrote nothing either
        for broken in ({"schema": la_transaction.BUNDLE_SCHEMA, "packages": []}, {"schema": la_transaction.BUNDLE_SCHEMA, "packages": [package(self.ws.digest)], "extra": 1}):
            self.ws.write_package(broken)
            with self.assertRaises(ExportError) as caught:
                run_export(self.ws.project_path, self.ws.package_path, job_id="job_bundle03")
            self.assertEqual(caught.exception.code, "INVALID_REQUEST")

    def reference(self, keys=None, **more) -> dict:
        ref = {"name": "mapping lane", "layer_id": 400, "variable_id": 4005, "curve_id": 4006, "duration_seconds": DURATION,
               "keys": keys or [[0, 7002, 0.25], [2.5, 7001, 0.75], [6.0, 7002, 0.25]]}
        ref.update(more)
        return ref

    def test_a_mapping_is_keyed_the_way_lightact_itself_saved_one(self):
        self.ws.write_package({"schema": la_transaction.BUNDLE_SCHEMA, "packages": [self.video_package()], "references": [self.reference()]})
        report = run_export(self.ws.project_path, self.ws.package_path, job_id="job_mapping01")
        self.assertEqual((report["status"], report["changed_components"]), ("complete", 2))
        out = adapter._decode(Path(report["output_path"]).read_bytes())
        opacity, _unread, mapping, _blend = out["Groups"][0]["Timelines"][0]["Layers"][1]["Setup"]["Variables"][0]["Vars"]
        self.assertEqual((mapping["Name"], mapping["InputSource"], mapping["Data"]), ("Mapping", 3, {"Selected": False, "SrcData": {"Parent": 7001}}))
        # [x, editor height, OBJECT ID, mode]: hold on the first key, 1 on the added ones, LightAct's own end key kept
        self.assertEqual(mapping["VariableCurve"]["Curves"][0]["Keys"],
                         [[0.0, 0.25, 7002, 2], [serialize_coordinate(2.5 / DURATION), 0.75, 7001, 1], [0.75, 0.25, 7002, 1], [1.0, 0.5, SENTINEL, 2]])
        self.assertEqual(opacity["InputSource"], 3)                                                  # the Float package of the same layer went in with it
        native = json.loads(Path(report["native_keys_path"]).read_text(encoding="utf-8"))
        ref = [c for c in native["components"] if c["variable_id"] == 4005][0]
        self.assertEqual([k[2] for k in ref["keys"]], [7002, 7001, 7002, SENTINEL])
        self.assertEqual([k[2:] for k in ref["keys_after_one_save"]], [k[2:] for k in ref["keys"]])   # a Save moves coordinates, never the object
        self.assertEqual(self.ws.project_path.read_bytes(), self.ws.source)

    def test_a_mapping_alone_is_an_export_and_a_bad_one_writes_nothing(self):
        self.ws.write_package({"schema": la_transaction.BUNDLE_SCHEMA, "packages": [], "references": [self.reference()]})
        self.assertEqual(run_export(self.ws.project_path, self.ws.package_path, job_id="job_mapping02")["changed_components"], 1)
        fresh = Workspace()
        try:
            for ref, code, words in ((self.reference(keys=[[0, 7003, 0.5]]), "AMBIGUOUS_DESTINATION", "not an object this project uses as a mapping"),   # a 3D prop
                                     (self.reference(keys=[[1.0, 7001, 0.5]]), "INVALID_KEYS", "first key is not at 0"),
                                     (self.reference(keys=[[0, 7001, 0.5], [3.0, 7002, 0.5], [3.0, 7001, 0.5]]), "TIME_QUANTIZATION_COLLISION", "same native time"),
                                     (self.reference(variable_id=4001, curve_id=4002), "UNSUPPORTED_NATIVE_TYPE", "not a reference control"),
                                     (self.reference(layer_id=410, variable_id=4101, curve_id=4102), "NONZERO_LAYER_START", "starts at"),
                                     (self.reference(duration_seconds=7.0), "DURATION_MISMATCH", "runtime_duration_seconds"),
                                     (self.reference(extra=1), "INVALID_REQUEST", "Unknown field")):
                fresh.write_package({"schema": la_transaction.BUNDLE_SCHEMA, "packages": [package(fresh.digest)], "references": [ref]})
                with self.assertRaises(ExportError) as caught:
                    run_export(fresh.project_path, fresh.package_path, job_id="job_mapping03")
                self.assertEqual(caught.exception.code, code, ref)
                self.assertIn(words, str(caught.exception))
                self.assertEqual(fresh.files(), ["Show.la"])                                         # the good Float package wrote nothing either
            fresh.write_package({"schema": la_transaction.BUNDLE_SCHEMA, "packages": [], "references": [self.reference(), self.reference()]})
            with self.assertRaises(ExportError) as caught:
                run_export(fresh.project_path, fresh.package_path, job_id="job_mapping04")
            self.assertEqual(caught.exception.code, "DUPLICATE_DESTINATION")
        finally:
            fresh.close()

    def test_an_export_from_an_exported_project_does_not_stack_its_name_and_a_path_windows_cannot_write_is_refused_by_name(self):
        import os
        import shutil
        self.assertEqual(la_transaction.export_stem("mara_vell__curves_20260920T025023234Z_35fb4001__curves_20260920T033434372Z_77d7a37b"), "mara_vell")
        self.assertEqual(la_transaction.export_stem("Show__curves_20260920T025023234Z_35fb4001"), "Show")
        for kept in ("Show", "Show__curves_final", "my__curves_20260920T025023234Z_35fb4001_edit", "__curves_20260920T025023234Z_35fb4001"):
            self.assertEqual(la_transaction.export_stem(kept), kept, kept)                          # only the tails an export made, and never the whole name
        # the project LightAct was opened on after three exports, as on the real show
        long_name = "Show__curves_20260920T025023234Z_35fb4001__curves_20260920T033434372Z_77d7a37b.la"
        renamed = self.ws.project_path.with_name(long_name)
        shutil.copyfile(self.ws.project_path, renamed)
        report = run_export(renamed, self.ws.package_path, job_id="20260920T041934175Z_e17ef9e2")
        self.assertEqual(report["status"], "complete")
        self.assertEqual(Path(report["output_path"]).name, "Show__curves_20260920T041934175Z_e17ef9e2.la")
        self.assertIn("Curve Imports/Backups/Show__before_curves_20260920T041934175Z_e17ef9e2.la", self.ws.files())
        self.assertEqual((self.ws.show / "Curve Imports/Backups/Show__before_curves_20260920T041934175Z_e17ef9e2.la").read_bytes(), renamed.read_bytes())
        if os.name != "nt":
            return
        # a folder so deep that even the short names do not fit: refused before anything is staged, the length and the path named
        deep = self.ws.show / ("d" * 60) / ("e" * 60) / ("f" * 60)
        deep.mkdir(parents=True)
        far = deep / "Show.la"
        shutil.copyfile(self.ws.project_path, far)
        before = self.ws.files()
        with self.assertRaises(ExportError) as caught:
            run_export(far, self.ws.package_path, job_id="20260920T041934175Z_aaaaaaaa")
        self.assertEqual(caught.exception.code, "OUTPUT_PUBLISH_FAILED")
        self.assertRegex(str(caught.exception), r"Windows cannot write a path this long \(\d+ characters, the limit is 259\)")
        self.assertEqual(self.ws.files(), before)

    def test_a_whole_number_of_a_notch_block_binds_once_it_has_a_range_and_is_written_as_lightact_keyed_it(self):
        import la_reference
        from fixtures import project as make_project

        def with_integer(low, high):
            data = make_project()
            notch_vars = data["Groups"][0]["Timelines"][0]["Layers"][0]["Setup"]["Variables"][0]["Vars"]
            self.assertEqual(notch_vars[0]["Name"], "block_a_opacity")
            notch_vars.append({"LAId": 1110, "LAType": 6, "Type": 2, "Name": "Blend Mode", "Layer": 100, "Sublist": 102, "InputSource": 0, "Normalize": False,
                               "VariableCurve": {"Curves": [{"LAId": 1111, "LAType": 14, "Type": 2, "Abs": True, "Keys": [[0.0, 0.5, SENTINEL, 1], [1.0, 0.5, SENTINEL, 1]]}]},
                               "Data": {"IOAttribute": "NLSPMTHMONLUWJfm", "Selected": False, "SrcData": {"Enumerator": 0, "Value": 2, "Min": [low], "Max": [high], "Scroll": 4, "Mode": 0, "Labels": [], "Default": 2}}})
            return data

        def control(ws):
            import strukture_lightact
            request, result = ws.root / "catalog-request.json", ws.root / "catalog-result.json"
            request.write_text(json.dumps({"command": "catalog", "project": Path(ws.project_path).as_posix()}), encoding="utf-8")
            self.assertEqual(strukture_lightact.main(["--request", str(request), "--result", str(result)]), 0)
            catalog = json.loads(result.read_text(encoding="utf-8"))["result"]
            layer = catalog["groups"][0]["timelines"][0]["tracks"][1]["layers"][0]
            self.assertEqual(layer["name"], "Notch")
            return next(v for v in layer["variables"] if v["id"] == 1110)

        # as LightAct makes it - no range: not a choice, and the reason says what to do in LightAct
        bare = Workspace(with_integer(-536870911, 536870911))
        try:
            found = control(bare)
            self.assertNotIn("reference", found)
            self.assertIn("Give it a Min and a Max in LightAct", found["unsupported_reason"])
        finally:
            bare.close()
        # with Min 0 / Max 3 it is a choice of 0..3, by number (nothing names the entries of a shader's own list)
        ws = Workspace(with_integer(0, 3))
        try:
            found = control(ws)
            self.assertEqual(found["reference"], {"kind": "enum", "options": [{"id": n, "name": str(n)} for n in range(4)], "current": 2, "keyed": False, "min": 0, "max": 3})
            ref = {"name": "shader blend", "kind": "enum", "layer_id": 100, "variable_id": 1110, "curve_id": 1111, "duration_seconds": DURATION, "keys": [[0, 0], [2.0, 3], [4.0, 2]]}
            ws.write_package({"schema": la_transaction.BUNDLE_SCHEMA, "packages": [], "references": [ref]})
            report = run_export(ws.project_path, ws.package_path, job_id="job_notchint1")
            self.assertEqual(report["status"], "complete")
            out = adapter._decode(Path(report["output_path"]).read_bytes())
            var = next(v for v in out["Groups"][0]["Timelines"][0]["Layers"][0]["Setup"]["Variables"][0]["Vars"] if v["LAId"] == 1110)
            self.assertEqual(var["InputSource"], 1)                                                  # 0 -> 1, as LightAct keyed this one by hand - not the 3 of its own controls
            keys = var["VariableCurve"]["Curves"][0]["Keys"]
            self.assertEqual([k[1] for k in keys], [serialize_coordinate(v) for v in (0.0, 0.0, 1.0, 1.0, 2 / 3, 2 / 3)])   # top of the range = 3, as the hand-made keys
            self.assertEqual(keys[2][0], serialize_coordinate(2.0 / DURATION))
            self.assertEqual(keys[1][0], serialize_coordinate(keys[2][0] - la_reference.ENUM_GAP))   # 0 held until just before: never 1 or 2 on the way to 3
            self.assertEqual(round(keys[4][1] * 3), 2)
            # exported again from the project it wrote: the control now reads as keyed
            again = Workspace(out)
            try:
                self.assertTrue(control(again)["reference"]["keyed"])
            finally:
                again.close()
        finally:
            ws.close()

    def test_a_rangeless_whole_number_is_given_the_blocks_range_by_the_export_and_nothing_else_of_it_moves(self):
        from fixtures import project as make_project

        def with_integer(low, high, value=1):
            data = make_project()
            notch_vars = data["Groups"][0]["Timelines"][0]["Layers"][0]["Setup"]["Variables"][0]["Vars"]
            notch_vars.append({"LAId": 1110, "LAType": 6, "Type": 2, "Name": "Auto Shift", "Layer": 100, "Sublist": 102, "InputSource": 0, "Normalize": False,
                               "VariableCurve": {"Curves": [{"LAId": 1111, "LAType": 14, "Type": 2, "Abs": True, "Keys": [[0.0, 0.5, SENTINEL, 1], [1.0, 0.5, SENTINEL, 1]]}]},
                               "Data": {"IOAttribute": "BDEMvrcGSRrJCLXR", "Selected": False, "SrcData": {"Enumerator": 0, "Value": value, "Min": [low], "Max": [high], "Scroll": 4, "Mode": 0, "Labels": [], "Default": 1}}})
            return data

        ref = {"name": "autoshift", "kind": "enum", "layer_id": 100, "variable_id": 1110, "curve_id": 1111, "duration_seconds": DURATION, "keys": [[0, 0], [2.0, 2], [4.0, 1]], "range": [0, 2]}
        ws = Workspace(with_integer(-536870911, 536870911))
        try:
            ws.write_package({"schema": la_transaction.BUNDLE_SCHEMA, "packages": [], "references": [ref]})
            report = run_export(ws.project_path, ws.package_path, job_id="job_range0001")
            self.assertEqual(report["status"], "complete")
            out = adapter._decode(Path(report["output_path"]).read_bytes())
            before = adapter._decode(ws.source)
            var = next(v for v in out["Groups"][0]["Timelines"][0]["Layers"][0]["Setup"]["Variables"][0]["Vars"] if v["LAId"] == 1110)
            was = next(v for v in before["Groups"][0]["Timelines"][0]["Layers"][0]["Setup"]["Variables"][0]["Vars"] if v["LAId"] == 1110)
            self.assertEqual((var["Data"]["SrcData"]["Min"], var["Data"]["SrcData"]["Max"], var["InputSource"]), ([0], [2], 1))   # what LightAct changed when its user typed them
            self.assertEqual({k: v for k, v in var["Data"]["SrcData"].items() if k not in ("Min", "Max")}, {k: v for k, v in was["Data"]["SrcData"].items() if k not in ("Min", "Max")})
            keys = var["VariableCurve"]["Curves"][0]["Keys"]
            self.assertEqual([k[1] for k in keys], [serialize_coordinate(v) for v in (0.0, 0.0, 1.0, 1.0, 0.5, 0.5)])       # 0, 2, 1 of 0..2
            # the strict diff lets exactly that through: another field of the same control is still a difference
            touched = adapter._decode(Path(report["output_path"]).read_bytes())
            next(v for v in touched["Groups"][0]["Timelines"][0]["Layers"][0]["Setup"]["Variables"][0]["Vars"] if v["LAId"] == 1110)["Data"]["SrcData"]["Default"] = 2
            self.assertTrue(semantic_diff(before, touched, curve_ids={1111}, variable_ids={1110}, range_ids={1110}))
            self.assertFalse(semantic_diff(before, out, curve_ids={1111}, variable_ids={1110}, range_ids={1110}))
            self.assertTrue(semantic_diff(before, out, curve_ids={1111}, variable_ids={1110}))                         # and without the permission, the range is one
        finally:
            ws.close()
        for data, bad, code, words in ((with_integer(0, 5), ref, "AMBIGUOUS_DESTINATION", "has the range 0 to 5 in LightAct; it is not replaced"),          # its user's own range
                                       (with_integer(-536870911, 536870911, value=4), ref, "AMBIGUOUS_DESTINATION", "is 4 now, outside 0 to 2"),             # the block's range is not this control's
                                       (with_integer(-536870911, 536870911), {**ref, "range": [0, 0]}, "INVALID_REQUEST", "two whole numbers"),
                                       (with_integer(-536870911, 536870911), {**ref, "range": [0, 2.0]}, "INVALID_REQUEST", "two whole numbers"),
                                       (with_integer(-536870911, 536870911), {**ref, "keys": [[0, 0], [2.0, 3]]}, "AMBIGUOUS_DESTINATION", "has 0 to 2")):
            fresh = Workspace(data)
            try:
                fresh.write_package({"schema": la_transaction.BUNDLE_SCHEMA, "packages": [], "references": [bad]})
                with self.assertRaises(ExportError) as caught:
                    run_export(fresh.project_path, fresh.package_path, job_id="job_range0002")
                self.assertEqual(caught.exception.code, code, bad)
                self.assertIn(words, str(caught.exception))
                self.assertEqual(fresh.files(), ["Show.la"])
            finally:
                fresh.close()
        # a control that already has exactly that range: nothing to set, the export is the ordinary one
        same = Workspace(with_integer(0, 2))
        try:
            same.write_package({"schema": la_transaction.BUNDLE_SCHEMA, "packages": [], "references": [ref]})
            self.assertEqual(run_export(same.project_path, same.package_path, job_id="job_range0003")["status"], "complete")
        finally:
            same.close()

    def test_a_blend_mode_is_keyed_by_height_with_every_stretch_flat(self):
        import la_reference
        ref = {"name": "blend lane", "kind": "enum", "layer_id": 400, "variable_id": 4007, "curve_id": 4008, "duration_seconds": DURATION,
               "keys": [[0, 0], [2.0, 17], [4.0, 1], [6.0, 8]]}
        self.ws.write_package({"schema": la_transaction.BUNDLE_SCHEMA, "packages": [], "references": [ref, self.reference()]})   # with a Mapping beside it
        report = run_export(self.ws.project_path, self.ws.package_path, job_id="job_blend001")
        self.assertEqual((report["status"], report["changed_components"]), ("complete", 2))
        out = adapter._decode(Path(report["output_path"]).read_bytes())
        blend = out["Groups"][0]["Timelines"][0]["Layers"][1]["Setup"]["Variables"][0]["Vars"][3]
        self.assertEqual((blend["Name"], blend["InputSource"]), ("Blend mode", 3))
        keys = blend["VariableCurve"]["Curves"][0]["Keys"]
        gap = la_reference.ENUM_GAP
        # y = entry / 20 as LightAct itself wrote it (17 -> 0.85, 1 -> 0.05, 8 -> 0.4); the third field stays the sentinel
        self.assertEqual([k[1] for k in keys], [serialize_coordinate(v) for v in (0.0, 0.0, 0.85, 0.85, 0.05, 0.05, 0.4, 0.4)])   # float32, as every key the writer makes
        self.assertTrue(all(k[2] == SENTINEL for k in keys))
        self.assertEqual([k[3] for k in keys], [2, 1, 1, 1, 1, 1, 1, 2])
        # every switch is two keys a hair apart: the old value pinned just before, the new value AT the switch
        for at, pair in ((2.0, keys[1:3]), (4.0, keys[3:5]), (6.0, keys[5:7])):
            self.assertEqual(pair[1][0], serialize_coordinate(at / DURATION))
            self.assertEqual(pair[0][0], serialize_coordinate(serialize_coordinate(at / DURATION) - gap))
            self.assertLess(pair[0][0], pair[1][0])
        # so every stretch between switches is FLAT - whatever LightAct does between two keys - and the end holds the last value
        for left, right in ((keys[0], keys[1]), (keys[2], keys[3]), (keys[4], keys[5]), (keys[6], keys[7])):
            self.assertEqual(left[1], right[1])
        self.assertEqual(keys[-1][0], 1.0)
        saved = native_saved_keys(keys)
        self.assertTrue(all(a[0] < b[0] for a, b in zip(saved, saved[1:])))                        # still separate keys after a native Save
        for bad, code, words in (({**ref, "keys": [[0, 0], [2.0, 21]]}, "AMBIGUOUS_DESTINATION", "has 0 to 20"),
                                 ({**ref, "keys": [[0, 0], [2.0, 5], [2.0000001, 6]]}, "TIME_QUANTIZATION_COLLISION", "too close"),
                                 ({**ref, "variable_id": 4001, "curve_id": 4002}, "UNSUPPORTED_NATIVE_TYPE", "not a numbered-choice"),
                                 ({**ref, "kind": "colour"}, "INVALID_REQUEST", "Unknown kind")):
            fresh = Workspace()
            try:
                fresh.write_package({"schema": la_transaction.BUNDLE_SCHEMA, "packages": [], "references": [bad]})
                with self.assertRaises(ExportError) as caught:
                    run_export(fresh.project_path, fresh.package_path, job_id="job_blend002")
                self.assertEqual(caught.exception.code, code, bad)
                self.assertIn(words, str(caught.exception))
                self.assertEqual(fresh.files(), ["Show.la"])
            finally:
                fresh.close()

    def test_a_project_lightact_saved_with_its_null_id_on_graph_nodes_is_read_and_exported(self):
        # measured on a show after a Notch block was reloaded: getter nodes that name no variable, wired to nothing, every one of
        # them with LightAct's "no object" id - the whole project used to be refused ("LAId must be a nonnegative object ID …")
        data = project()
        layer = data["Groups"][0]["Timelines"][0]["Layers"][0]
        for n in range(3):
            layer["Setup"]["Nodes"].append({"LAId": SENTINEL, "LAType": 2, "ElementType": 0, "Window": 100, "Type": 8, "_name": "Reference", "Inputs": [],
                                            "Outputs": [fixtures.pin(f"NULLGETTERPIN{n:03d}", SENTINEL, output=True, name="Video")], "Data": {"Output": True}})
        ws = Workspace(data)
        self.addCleanup(ws.close)
        source = adapter._decode(ws.source)
        adapter.inspect_project(source, project_sha256=ws.digest)                                     # reads
        self.assertEqual(la_transaction.null_nodes(source), [{"timeline": data["Groups"][0]["Timelines"][0]["Name"], "layer": layer["Name"], "layer_id": layer["LAId"], "count": 3, "unreferencing": 3}])
        self.assertEqual(la_transaction.null_nodes(project()), [])
        report = run_export(ws.project_path, ws.package_path, job_id="job_0000021", expected_project_sha256=ws.digest, provenance={})
        self.assertEqual(report["status"], "complete")
        output = adapter._decode(Path(report["output_path"]).read_bytes())
        written = output["Groups"][0]["Timelines"][0]["Layers"][0]
        self.assertEqual([n for n in written["Setup"]["Nodes"] if n.get("LAId") == SENTINEL], [n for n in layer["Setup"]["Nodes"] if n.get("LAId") == SENTINEL])   # left exactly as LightAct wrote them
        self.assertEqual(semantic_diff(source, output, curve_ids={1002, 1004, 1006}, variable_ids={1001, 1003, 1005}), [])

        # the id stays refused wherever it could be taken for an object an export addresses, and as a binding's target
        def spoiled(change):
            bad = project()
            change(bad["Groups"][0]["Timelines"][0]["Layers"][0])
            return bad
        for change in (lambda l: l["Setup"]["Variables"][0]["Vars"][0].__setitem__("LAId", SENTINEL),
                       lambda l: l["Setup"]["Variables"][0]["Vars"][0]["VariableCurve"]["Curves"][0].__setitem__("LAId", SENTINEL),
                       lambda l: l.__setitem__("LAId", SENTINEL)):
            with self.assertRaisesRegex(ValueError, "native sentinel"):
                adapter.inspect_project(spoiled(change), project_sha256="0" * 64)
        aimed = package(ws.digest)
        aimed["parameters"][0]["components"][0]["variable_id"] = SENTINEL
        with self.assertRaisesRegex(ValueError, "native sentinel"):
            adapter.plan_import(source, aimed, project_sha256=ws.digest)
        # … and two real objects of one id are still a project that cannot be read
        twin = project()
        twin["Groups"][0]["Timelines"][0]["Layers"][0]["Setup"]["Variables"][0]["Vars"][1]["LAId"] = 1001
        with self.assertRaisesRegex(ValueError, "duplicate native object IDs"):
            adapter.inspect_project(twin, project_sha256="0" * 64)

    def test_a_clip_placed_later_on_the_timeline_is_refused_not_shifted(self):
        pack = package(self.ws.digest, components=[{"name": "Opacity", "kind": "float", "components": [
            {"name": "value", "variable_id": 4101, "curve_id": 4102, "keys": [[0.0, 0.0, "linear"], [DURATION, 1.0, "hold"]]}]}])
        pack["target"].update(track_id=11, layer_id=410)
        self.ws.write_package(pack)
        with self.assertRaises(ExportError) as caught:
            run_export(self.ws.project_path, self.ws.package_path)
        self.assertEqual(caught.exception.code, "NONZERO_LAYER_START")
        self.assertEqual(self.ws.files(), ["Show.la"])

    def test_a_bad_job_id_or_a_file_that_is_not_a_project_is_refused(self):
        with self.assertRaises(ExportError):
            run_export(self.ws.project_path, self.ws.package_path, job_id="../../evil")
        not_la = self.ws.show / "Show.json"
        not_la.write_bytes(self.ws.source)
        with self.assertRaises(ExportError):
            run_export(not_la, self.ws.package_path)


# the residue LightAct leaves when a layer is put back at the timeline's start - measured on a real show
# (2026-11-11): -2^-14 s (a strobe layer), +2^-18 s (a Notch and a chaser layer), -7.86e-06 s (a strobe layer)
HAIRS = (-2.0 ** -14, 2.0 ** -18, -7.86e-06)


def hair_project(start: float, layer: int = 0) -> dict:
    data = project()
    data["Groups"][0]["Timelines"][0]["Layers"][layer]["Pos"][0] = start
    return data


def catalog_layer(catalog: dict, layer_id: int) -> dict:
    return next(l for g in catalog["groups"] for t in g["timelines"] for tr in t["tracks"] for l in tr["layers"] if l["id"] == layer_id)


class LayerStartHair(unittest.TestCase):
    """A layer a few microseconds off the timeline's start is taken as starting at 0; one placed later is still refused."""

    def workspace(self, data: dict) -> Workspace:
        ws = Workspace(data)
        self.addCleanup(ws.close)
        return ws

    def video_package(self, ws: Workspace) -> dict:
        ramp = [[0.0, 0.0, "linear"], [4.0, 0.5, "linear"], [DURATION, 1.0, "hold"]]
        pack = package(ws.digest, components=[{"name": "Opacity", "kind": "float", "components": [
            {"name": "value", "variable_id": 4001, "curve_id": 4002, "keys": ramp}]}])
        pack["target"].update(track_id=11, layer_id=400)
        return pack

    def test_the_catalog_takes_a_hair_off_zero_as_zero_and_says_by_how_much(self):
        for start in HAIRS + (la_transaction.LAYER_START_TOLERANCE_SECONDS, -la_transaction.LAYER_START_TOLERANCE_SECONDS):
            data = hair_project(start)
            layer = catalog_layer(adapter.inspect_project(data, project_sha256="0" * 64), 100)
            self.assertEqual((layer["start_seconds"], layer["start_offset_seconds"]), (0.0, start))
            opacity = next(v for v in layer["variables"] if v["id"] == 1001)
            self.assertEqual((opacity["import_supported"], opacity["unsupported_reason"]), (True, None))
            self.assertEqual(data["Groups"][0]["Timelines"][0]["Layers"][0]["Pos"], [start, 1.0])       # the project read is never touched
        plain = catalog_layer(adapter.inspect_project(project(), project_sha256="0" * 64), 100)
        self.assertEqual(plain["start_seconds"], 0.0)
        self.assertNotIn("start_offset_seconds", plain)                                               # a layer AT 0 carries no offset

    def test_a_layer_placed_later_than_the_hair_is_still_refused(self):
        for start in (2 * la_transaction.LAYER_START_TOLERANCE_SECONDS, -2 * la_transaction.LAYER_START_TOLERANCE_SECONDS, 0.5):
            layer = catalog_layer(adapter.inspect_project(hair_project(start), project_sha256="0" * 64), 100)
            self.assertEqual(layer["start_seconds"], start)
            self.assertNotIn("start_offset_seconds", layer)
            self.assertIn("nonzero start", next(v for v in layer["variables"] if v["id"] == 1001)["unsupported_reason"])
            ws = self.workspace(hair_project(start))
            with self.assertRaises(ExportError) as caught:
                run_export(ws.project_path, ws.package_path, job_id="job_late0001")
            self.assertEqual(caught.exception.code, "NONZERO_LAYER_START")
            self.assertEqual(ws.files(), ["Show.la"])                                                  # nothing written

    def test_an_export_onto_a_hair_off_zero_layer_writes_its_curves_and_leaves_the_layer_where_lightact_put_it(self):
        for i, start in enumerate(HAIRS):
            ws = self.workspace(hair_project(start))
            report = run_export(ws.project_path, ws.package_path, job_id=f"job_hair{i:04d}")
            self.assertEqual((report["status"], report["changed_components"]), ("complete", 3))
            self.assertEqual(report["layer_start_offset_seconds"], start)
            self.assertTrue(any(f"microseconds {'early' if start < 0 else 'late'}" in n and "Layer 100" in n for n in report["notes"]), report["notes"])
            output = adapter._decode(Path(report["output_path"]).read_bytes())
            self.assertEqual(output["Groups"][0]["Timelines"][0]["Layers"][0]["Pos"], [start, 1.0])     # LightAct's own start, to the bit
            self.assertEqual(semantic_diff(adapter._decode(ws.source), output, curve_ids={1002, 1004, 1006}, variable_ids={1001, 1003, 1005}), [])
            var = output["Groups"][0]["Timelines"][0]["Layers"][0]["Setup"]["Variables"][0]["Vars"][0]
            self.assertEqual(var["InputSource"], 3)
            self.assertEqual(var["VariableCurve"]["Curves"][0]["Keys"],                               # the same keys as on a layer AT 0
                             [[0.0, 0.0, SENTINEL, 1], [serialize_coordinate(2.5 / DURATION), 1.0, SENTINEL, 1], [1.0, 0.25, SENTINEL, 0]])
            self.assertEqual(ws.project_path.read_bytes(), ws.source)

    def test_a_bundle_names_the_layer_that_was_a_hair_off_and_a_mapping_on_it_goes_in_too(self):
        start = -2.0 ** -14
        ws = self.workspace(hair_project(start, layer=1))                                              # the Clip, layer 400
        reference = {"name": "mapping lane", "layer_id": 400, "variable_id": 4005, "curve_id": 4006, "duration_seconds": DURATION,
                     "keys": [[0, 7002, 0.25], [2.5, 7001, 0.75], [6.0, 7002, 0.25]]}
        ws.write_package({"schema": la_transaction.BUNDLE_SCHEMA, "packages": [package(ws.digest), self.video_package(ws)], "references": [reference]})
        report = run_export(ws.project_path, ws.package_path, job_id="job_hairbndl")
        self.assertEqual((report["status"], report["changed_components"]), ("complete", 5))
        self.assertEqual([(l["target"]["layer_id"], l.get("start_offset_seconds")) for l in report["layers"]], [(100, None), (400, start)])
        self.assertNotIn("layer_start_offset_seconds", report)                                         # per layer, in `layers`
        self.assertTrue(any("Layer 400" in n and "microseconds early" in n for n in report["notes"]), report["notes"])
        out = adapter._decode(Path(report["output_path"]).read_bytes())
        clip = out["Groups"][0]["Timelines"][0]["Layers"][1]
        self.assertEqual(clip["Pos"][0], start)
        mapping = clip["Setup"]["Variables"][0]["Vars"][2]
        self.assertEqual((mapping["Name"], mapping["InputSource"]), ("Mapping", 3))
        import la_reference
        source = adapter._decode(ws.source)
        catalog = adapter.inspect_project(source, project_sha256=ws.digest)
        la_reference.annotate_catalog(source, catalog)
        self.assertIn("reference", next(v for v in catalog_layer(catalog, 400)["variables"] if v["id"] == 4005))   # offered as a choice


if __name__ == "__main__":
    unittest.main()
