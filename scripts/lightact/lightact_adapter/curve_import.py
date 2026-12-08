"""Inspect saved LightAct targets and import curves into a backed-up project copy.

The native adapter is intentionally limited to listed 4.16 builds and existing
normalized Float variables on layers starting at zero. Vector tracks can group
separate Float bindings; native vector/color storage is not guessed. Every
target curve must still have the measured key layout, so a format change in a
listed build is rejected before any file is written.
"""
from __future__ import annotations

import argparse
import copy
import hashlib
import json
import math
import os
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from .strukture_native import SENTINEL, float32, native_saved_keys, serialize_coordinate

# Builds the native writer accepts, with the strongest evidence recorded for each.
# native_save_verified: written keys survived LightAct's own Save in that build.
# native_save_pending: same project/curve structure checks apply; confirm with verify-save.
WRITER_BUILDS = {
    "4.16.0-0-geeb329161": "native_save_verified",
    "4.16.5-0-g99f45723d": "native_save_pending",
}
# Outgoing-mode values found in all 809,857 Float keys of 36 saved 4.16.0 project files.
MEASURED_KEY_MODES = {-2, 0, 1, 2}
PACKAGE_SCHEMA = "lightact.curve-import.v1"
CATALOG_SCHEMA = "lightact.curve-targets.v1"
VERIFY_SCHEMA = "lightact.curve-save-verification.v1"
SAVE_TOLERANCE = 1e-6
KINDS = {"float": 1, "vec2": 2, "vec3": 3, "vec4": 4, "color": 4}


def _sha(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def _pairs(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError(f"Duplicate JSON field: {key}")
        result[key] = value
    return result


def _decode(data: bytes) -> dict:
    def invalid(value):
        raise ValueError(f"Nonfinite JSON number: {value}")
    result = json.loads(data.decode("utf-8-sig"), object_pairs_hook=_pairs,
                        parse_constant=invalid)
    if not isinstance(result, dict):
        raise ValueError("Expected a JSON object")
    return result


def _encode(value: Any) -> bytes:
    return (json.dumps(value, indent=2, ensure_ascii=False, allow_nan=False) + "\n").encode("utf-8")


def _number(value, label):
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
        raise ValueError(f"{label} must be finite and numeric")
    return float(value)


def _fields(value, allowed, label):
    if not isinstance(value, dict):
        raise ValueError(f"{label} must be an object")
    unknown = set(value) - set(allowed)
    if unknown:
        raise ValueError(f"{label} has unsupported fields: {', '.join(sorted(unknown))}")


def _id(value, label):
    if type(value) is not int or not 0 <= value < SENTINEL:
        raise ValueError(f"{label} must be a nonnegative object ID, not a native sentinel")
    return value


def _one(items, identifier, label):
    _id(identifier, label)
    found = [item for item in items if item.get("LAId") == identifier]
    if len(found) != 1:
        raise ValueError(f"{label} {identifier} is missing or ambiguous")
    return found[0]


def _objects(value):
    if isinstance(value, dict):
        yield value
        for child in value.values():
            yield from _objects(child)
    elif isinstance(value, list):
        for child in value:
            yield from _objects(child)


def _check_ids(project):
    # Real projects repeat this null reference in untyped viewport Data records.
    # It is not an object identity and must never be accepted as a binding ID.
    ids = [_id(obj["LAId"], "LAId") for obj in _objects(project)
           if "LAId" in obj and not (obj["LAId"] == SENTINEL and "LAType" not in obj)]
    if len(ids) != len(set(ids)):
        raise ValueError("Project contains duplicate native object IDs")


def _track_index(layer, timeline):
    position = layer.get("Pos")
    if not isinstance(position, list) or len(position) != 2:
        raise ValueError("Layer has an unknown position layout")
    value = _number(position[1], "Layer track index")
    index = int(value)
    if value != index or index < 0 or index >= len(timeline.get("Lanes", [])):
        raise ValueError("Layer track index is invalid")
    if layer.get("Timeline") != timeline.get("LAId"):
        raise ValueError("Layer belongs to a different timeline")
    return index


def _variable_reason(var):
    if var.get("LAType") != 6 or var.get("Type") != 1:
        return "Only existing Float variables are validated; native vector/color variables need a tested adapter."
    curves = var.get("VariableCurve", {}).get("Curves", [])
    if len(curves) != 1 or curves[0].get("LAType") != 14 or curves[0].get("Type") != 1 or curves[0].get("Abs") is not True:
        return "The existing curve structure does not match the measured Float adapter."
    data = var.get("Data", {}).get("SrcData", {})
    if data.get("Min") != [0.0] or data.get("Max") != [1.0]:
        return "Only the measured 0..1 Float range is supported."
    keys = curves[0].get("Keys", [])
    if not isinstance(keys, list) or not all(_measured_key(key) for key in keys):
        return "Existing curve keys do not match the measured [time, value, sentinel, mode] layout."
    return None


def _measured_key(key) -> bool:
    return (isinstance(key, list) and len(key) == 4
            and all(isinstance(v, (int, float)) and not isinstance(v, bool) for v in key[:2])
            and type(key[2]) is int and key[2] == SENTINEL
            and type(key[3]) is int and key[3] in MEASURED_KEY_MODES)


def _writer_reason(project: dict) -> str | None:
    if project.get("Version") not in WRITER_BUILDS:
        return "This LightAct build has no validated native writer."
    return None


def inspect_project(project: dict, *, project_sha256: str) -> dict:
    """Return an ID-based selection catalog without requiring a running app."""
    _check_ids(project)
    groups = []
    for group in project.get("Groups", []):
        timelines = []
        for timeline in group.get("Timelines", []):
            tracks = [{"id": lane["LAId"], "name": lane.get("Name", ""),
                       "index": index, "layers": []}
                      for index, lane in enumerate(timeline.get("Lanes", []))]
            for layer in timeline.get("Layers", []):
                index = _track_index(layer, timeline)
                reason = _writer_reason(project)
                if reason is None and layer["Pos"][0] != 0:
                    reason = "Curve timing on layers with nonzero start has not been validated."
                duration = _number(layer.get("Size"), "Layer duration")
                if duration <= 0:
                    reason = "Layer duration must be positive."
                variables = []
                for vgroup in layer.get("Setup", {}).get("Variables", []):
                    for var in vgroup.get("Vars", []):
                        variables.append({
                            "id": var["LAId"], "name": var.get("Name", ""),
                            "variable_group_id": vgroup["LAId"],
                            "variable_group_name": vgroup.get("Label", ""),
                            "native_type": var.get("Type"),
                            "curves": [{"id": c["LAId"], "index": i, "native_type": c.get("Type")}
                                       for i, c in enumerate(var.get("VariableCurve", {}).get("Curves", []))],
                            "import_supported": not (reason or _variable_reason(var)),
                            "unsupported_reason": reason or _variable_reason(var),
                        })
                tracks[index]["layers"].append({
                    "id": layer["LAId"], "name": layer.get("Name", ""),
                    "start_seconds": layer["Pos"][0], "duration_seconds": duration,
                    "runtime_duration_seconds": float32(duration), "variables": variables,
                })
            timelines.append({"id": timeline["LAId"], "name": timeline.get("Name", ""), "tracks": tracks})
        groups.append({"id": group["LAId"], "name": group.get("Name", ""), "timelines": timelines})
    version = project.get("Version")
    return {"schema": CATALOG_SCHEMA, "project_sha256": project_sha256,
            "lightact_version": version,
            "writer_version": version if version in WRITER_BUILDS else None,
            "writer_evidence": WRITER_BUILDS.get(version),
            "supported_writer_versions": list(WRITER_BUILDS), "groups": groups,
            "notes": ["Saved project only; save LightAct changes and refresh this catalog before export.",
                      "Select existing timeline, track, layer and variable IDs; names are display labels.",
                      "Vector/color groups can bind component curves to separate supported Float variables."]}


def _native_keys(keys, duration, label):
    if not isinstance(keys, list) or len(keys) < 2:
        raise ValueError(f"{label}: at least two endpoint keys are required")
    result = []
    previous_time = previous_x = -1.0
    for index, key in enumerate(keys):
        if not isinstance(key, list) or len(key) != 3:
            raise ValueError(f"{label}: each key must be [seconds, value, outgoing interpolation]")
        seconds = _number(key[0], "Key time")
        value = _number(key[1], "Key value")
        if not 0 <= seconds <= duration or seconds <= previous_time:
            raise ValueError(f"{label}: times must increase strictly within the layer duration")
        if not 0 <= value <= 1:
            raise ValueError(f"{label}: values must be normalized to 0..1")
        if key[2] not in ("linear", "hold"):
            raise ValueError(f"{label}: only evaluated linear or hold segments are supported")
        x = serialize_coordinate(seconds / duration)
        if x <= previous_x:
            raise ValueError(f"{label}: keys collide after native time quantization")
        result.append([x, serialize_coordinate(value), SENTINEL,
                       0 if index == len(keys) - 1 else (1 if key[2] == "linear" else 2)])
        previous_time, previous_x = seconds, x
    if keys[0][0] != 0 or keys[-1][0] != duration:
        raise ValueError(f"{label}: keys must explicitly span 0 through duration_seconds")
    return result


def plan_import(project: dict, package: dict, *, project_sha256: str) -> tuple[dict, dict]:
    """Validate every binding before making an in-memory copy; never guess targets."""
    _check_ids(project)
    _fields(package, ("schema", "target", "duration_seconds", "value_space", "parameters"), "Package")
    if package.get("schema") != PACKAGE_SCHEMA:
        raise ValueError("Unsupported curve-import schema")
    if package.get("value_space") != "normalized_0_1":
        raise ValueError("value_space must be normalized_0_1")
    target = package.get("target", {})
    _fields(target, ("project_sha256", "lightact_version", "group_id", "timeline_id", "track_id", "layer_id"), "Target")
    if not isinstance(target, dict) or target.get("project_sha256") != project_sha256:
        raise ValueError("Stale or wrong project fingerprint; regenerate the target catalog")
    version = project.get("Version")
    if version not in WRITER_BUILDS:
        raise ValueError(f"LightAct {version} has no validated writer; supported: {', '.join(WRITER_BUILDS)}")
    if target.get("lightact_version") != version:
        raise ValueError("Package lightact_version does not match the saved project; regenerate the target catalog")
    group = _one(project.get("Groups", []), target.get("group_id"), "Group")
    timeline = _one(group.get("Timelines", []), target.get("timeline_id"), "Timeline")
    track = _one(timeline.get("Lanes", []), target.get("track_id"), "Track")
    layer = _one(timeline.get("Layers", []), target.get("layer_id"), "Layer")
    if timeline["Lanes"][_track_index(layer, timeline)]["LAId"] != track["LAId"]:
        raise ValueError("Selected layer is not on the selected track")
    if layer["Pos"][0] != 0:
        raise ValueError("Nonzero layer start timing is not yet validated; no timing changes were made")
    duration = _number(package.get("duration_seconds"), "Package duration")
    if duration <= 0 or duration != float32(_number(layer.get("Size"), "Layer duration")):
        raise ValueError("Package duration must equal the catalog runtime_duration_seconds; resizing is not automatic")
    variables = []
    for vgroup in layer.get("Setup", {}).get("Variables", []):
        for var in vgroup.get("Vars", []):
            if var.get("Layer") != layer["LAId"] or var.get("Sublist") != vgroup.get("LAId"):
                raise ValueError("Variable ownership does not match its layer/group")
            variables.append(var)
    parameters = package.get("parameters")
    if not isinstance(parameters, list) or not parameters:
        raise ValueError("Package must contain parameters")
    bindings, seen, names = [], set(), set()
    for parameter in parameters:
        _fields(parameter, ("name", "kind", "components"), "Parameter")
        name, kind = parameter.get("name"), parameter.get("kind")
        if not isinstance(name, str) or not name.strip() or name in names:
            raise ValueError("Parameter names must be nonempty and unique")
        names.add(name)
        components = parameter.get("components")
        if not isinstance(kind, str) or kind not in KINDS or not isinstance(components, list) or len(components) != KINDS[kind]:
            raise ValueError(f"{name}: component count does not match kind")
        component_names = set()
        for component in components:
            _fields(component, ("name", "variable_id", "curve_id", "keys"), f"{name} component")
            component_name = component.get("name")
            if not isinstance(component_name, str) or not component_name.strip() or component_name in component_names:
                raise ValueError(f"{name}: component names must be nonempty and unique")
            component_names.add(component_name)
            var = _one(variables, component.get("variable_id"), "Variable")
            reason = _variable_reason(var)
            if reason:
                raise ValueError(f"{name}.{component_name}: {reason}")
            if var["LAId"] in seen:
                raise ValueError("A destination variable is bound more than once")
            seen.add(var["LAId"])
            curve = _one(var["VariableCurve"]["Curves"], component.get("curve_id"), "Curve")
            keys = _native_keys(component.get("keys"), duration, f"{name}.{component_name}")
            bindings.append({"parameter": name, "component": component_name,
                             "variable_id": var["LAId"], "variable_name": var.get("Name"),
                             "curve_id": curve["LAId"], "old_key_count": len(curve.get("Keys", [])),
                             "new_key_count": len(keys), "old_input_source": var.get("InputSource"),
                             "keys": keys})
    updated = copy.deepcopy(project)
    by_id = {obj["LAId"]: obj for obj in _objects(updated) if "LAId" in obj}
    for binding in bindings:
        by_id[binding["variable_id"]]["InputSource"] = 3
        by_id[binding["curve_id"]]["Keys"] = binding["keys"]
    report = {"schema": "lightact.curve-import-report.v1", "status": "validated_in_memory",
              "target": copy.deepcopy(target), "lightact_version": version,
              "writer_evidence": WRITER_BUILDS[version], "duration_seconds": duration,
              "changed_components": len(bindings),
              "changes": [{k: v for k, v in b.items() if k != "keys"} for b in bindings],
              "runtime_verified": False,
              "notes": ["Only selected curve keys and their variables' InputSource were changed.",
                        "Project media assets are shared in place; the backup is the saved .la file, not a media archive."]}
    return updated, report


def _write_new(path: Path, data: bytes):
    created = False
    try:
        with path.open("xb") as handle:
            created = True
            handle.write(data)
            handle.flush()
            os.fsync(handle.fileno())
    except BaseException:
        if created:
            path.unlink(missing_ok=True)
        raise


def setup_folder(project_path: Path) -> Path:
    folder = project_path.resolve().parent / "Curve Imports"
    for name in ("Inbox", "Backups", "Reports", "Targets", "Examples"):
        (folder / name).mkdir(parents=True, exist_ok=True)
    return folder


def _stamp():
    return datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%S%fZ") + "_" + uuid.uuid4().hex[:8]


def write_catalog(project_path: Path) -> Path:
    project_path = project_path.resolve(strict=True)
    data = project_path.read_bytes()
    catalog = inspect_project(_decode(data), project_sha256=_sha(data))
    catalog["project_path"] = project_path.as_posix()
    folder = setup_folder(project_path)
    path = folder / "Targets" / f"{project_path.stem}__{_stamp()}.targets.json"
    _write_new(path, _encode(catalog))
    return path


def apply_import(project_path: Path, package_path: Path) -> dict:
    project_path = project_path.resolve(strict=True)
    package_path = package_path.resolve(strict=True)
    if project_path.suffix.lower() != ".la":
        raise ValueError("Select a saved .la project")
    source = project_path.read_bytes()
    package_bytes = package_path.read_bytes()
    digest = _sha(source)
    updated, report = plan_import(_decode(source), _decode(package_bytes), project_sha256=digest)
    encoded = _encode(updated)
    if project_path.read_bytes() != source:
        raise ValueError("Project changed during import; refresh its target catalog")
    folder = setup_folder(project_path)
    stamp = _stamp()
    backup = folder / "Backups" / f"{project_path.stem}__before_curves_{stamp}.la"
    output = project_path.with_name(f"{project_path.stem}__curves_{stamp}.la")
    receipt = folder / "Reports" / f"{project_path.stem}__{stamp}.report.json"
    package_copy = folder / "Inbox" / f"{project_path.stem}__{stamp}.curves.json"
    # A byte-identical backup exists and is verified BEFORE the new project is written.
    _write_new(backup, source)
    if _sha(backup.read_bytes()) != digest:
        raise OSError("Backup verification failed; no output project written")
    _write_new(package_copy, package_bytes)
    _write_new(output, encoded)
    output_digest = _sha(output.read_bytes())
    if output_digest != _sha(encoded):
        raise OSError("Output verification failed; original and backup are intact")
    report.update(status="written_copy", source_path=project_path.as_posix(),
                  source_sha256=digest, backup_path=backup.as_posix(),
                  backup_sha256=digest, output_path=output.as_posix(),
                  output_sha256=output_digest, package_sha256=_sha(package_bytes),
                  package_copy_path=package_copy.as_posix(), report_path=receipt.as_posix())
    _write_new(receipt, _encode(report))
    return report


def _compare_saved_curve(change: dict, by_id: dict, expected: list) -> tuple[dict, float, bool]:
    """Compare one imported curve after a native Save; return (result, max drift, matches 4.16.0 save model)."""
    curve, var = by_id.get(change["curve_id"]), by_id.get(change["variable_id"])
    result = {"parameter": change["parameter"], "component": change["component"],
              "curve_id": change["curve_id"], "expected_keys": len(expected), "problems": []}
    if curve is None or var is None:
        result["problems"].append("curve or variable is missing from the saved project")
        return result, 0.0, False
    got = curve.get("Keys", [])
    result["saved_keys"] = len(got) if isinstance(got, list) else None
    if var.get("InputSource") != 3:
        result["problems"].append("variable no longer reads its curve (InputSource changed)")
    if not isinstance(got, list) or len(got) != len(expected):
        result["problems"].append("key count changed")
        return result, 0.0, False
    if not all(_measured_key(g) and g[2] == w[2] and g[3] == w[3] for g, w in zip(got, expected)):
        result["problems"].append("key layout or interpolation mode changed")
        return result, 0.0, False
    drift = max(abs(g[i] - w[i]) for g, w in zip(got, expected) for i in (0, 1))
    result["max_coordinate_drift"] = drift
    if drift > SAVE_TOLERANCE:
        result["problems"].append(f"coordinate drift {drift:.3g} exceeds {SAVE_TOLERANCE}")
    model = native_saved_keys(expected)
    matches_model = all(float32(g[i]) == m[i] for g, m in zip(got, model) for i in (0, 1))
    return result, drift, matches_model


def verify_native_save(report_path: Path, saved_path: Path) -> dict:
    """Check a project LightAct re-saved against the keys a completed import wrote."""
    report = _decode(Path(report_path).read_bytes())
    if report.get("schema") != "lightact.curve-import-report.v1" or report.get("status") != "written_copy":
        raise ValueError("Select the report.json of a completed curve import")
    package_bytes = Path(report["package_copy_path"]).read_bytes()
    if _sha(package_bytes) != report.get("package_sha256"):
        raise ValueError("The archived package changed after import; cannot rebuild the written keys")
    package, duration = _decode(package_bytes), report["duration_seconds"]
    expected = {component["curve_id"]: _native_keys(component["keys"], duration,
                                                     f"{parameter['name']}.{component['name']}")
                for parameter in package["parameters"] for component in parameter["components"]}
    saved_path = Path(saved_path).resolve(strict=True)
    saved_bytes = saved_path.read_bytes()
    saved = _decode(saved_bytes)
    _check_ids(saved)
    result = {"schema": VERIFY_SCHEMA, "saved_path": saved_path.as_posix(), "saved_sha256": _sha(saved_bytes),
              "saved_version": saved.get("Version"), "imported_version": report.get("lightact_version"),
              "tolerance": SAVE_TOLERANCE}
    if result["saved_sha256"] == report.get("output_sha256"):
        result.update(status="not_resaved", next_step=(
            "This is still the importer's own output. Open it in LightAct, Save, then run verify-save again."))
        return result
    by_id = {obj["LAId"]: obj for obj in _objects(saved) if "LAId" in obj and "LAType" in obj}
    bindings, drift, model_match = [], 0.0, True
    for change in report["changes"]:
        binding, binding_drift, matches = _compare_saved_curve(change, by_id, expected[change["curve_id"]])
        bindings.append(binding)
        drift, model_match = max(drift, binding_drift), model_match and matches
    passed = not any(binding["problems"] for binding in bindings)
    result.update(status="passed" if passed else "failed", bindings=bindings, max_coordinate_drift=drift,
                  matches_4_16_0_save_model=passed and model_match)
    if passed and WRITER_BUILDS.get(result["saved_version"]) == "native_save_pending":
        result["next_step"] = (f"LightAct {result['saved_version']} preserved every imported key through a native Save; "
                               "its WRITER_BUILDS entry can be promoted to native_save_verified.")
    return result


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="command", required=True)
    catalog = sub.add_parser("catalog", help="Create Curve Imports and inventory saved destination IDs")
    catalog.add_argument("project", type=Path)
    for command in ("validate", "apply"):
        cmd = sub.add_parser(command, help="Validate a package" if command == "validate" else "Back up and write a new project copy")
        cmd.add_argument("project", type=Path)
        cmd.add_argument("package", type=Path)
    verify = sub.add_parser("verify-save", help="After opening and saving an imported copy in LightAct, confirm its curves survived")
    verify.add_argument("report", type=Path, help="Curve Imports/Reports/<name>.report.json from the import")
    verify.add_argument("saved_project", type=Path, help="The .la LightAct saved")
    args = parser.parse_args(argv)
    try:
        if args.command == "catalog":
            result = {"catalog_path": write_catalog(args.project).as_posix()}
        elif args.command == "verify-save":
            result = verify_native_save(args.report, args.saved_project)
        elif args.command == "apply":
            result = apply_import(args.project, args.package)
        else:
            source = args.project.read_bytes()
            _, result = plan_import(_decode(source), _decode(args.package.read_bytes()), project_sha256=_sha(source))
        print(json.dumps(result, indent=2, ensure_ascii=False, allow_nan=False))
    except (OSError, ValueError, KeyError, TypeError, OverflowError) as exc:
        parser.error(str(exc))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
