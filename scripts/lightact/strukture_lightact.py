"""StruKture's LightAct helper - the one entry point the desktop app runs.

    python strukture_lightact.py --request <request.json> --result <result.json> [--cancel-flag <file>]

The request is a JSON object with a `command`; the result file always gets one of

    {"ok": true,  "command": ..., "result": {...}}
    {"ok": false, "command": ..., "error": {"code": "STALE_PROJECT", "message": "...", "detail": {...}}}

and the process exits 0 whenever that file was written (a non-zero exit means the helper
itself broke). Progress goes to stdout as one JSON object per line. Standard library only;
Python 3.9 or newer. Nothing is ever executed from a block or a project, and no command
writes anywhere except `export` / `recover`, which write only beside the selected .la.

Commands
    selftest        {}                                   versions, vendored hashes
    catalog         {project}                            lightact.curve-targets.v1 (writes nothing)
    bindings        {project, layer_id}                  strukture.lightact-bindings.v1
    notch-profile   {block, limits?}                     strukture.notch-profile.v1
    curve-keys      {project, variable_ids, expected_sha256?}  strukture.lightact-curve-keys.v1 (writes nothing) [0.57.0]
    validate        {project, package}                   the adapter's in-memory plan
    export          {project, package, job_id?, expected_project_sha256?, expected_blocks?, provenance?}
                    (the package may be a bundle with `timelines` beside `packages` / `references`: CREATE TIMELINES)
    recover         {project, job_id}
    open-layer      {project, out}                       the layer that makes a running LightAct open it, into the job's own
                                                         file `out` (a .lay that is already there) [0.70.0]
"""
from __future__ import annotations

import argparse
import hashlib
import json
import sys
import traceback
from datetime import datetime, timezone
from pathlib import Path

HERE = Path(__file__).resolve().parent
if str(HERE) not in sys.path:
    sys.path.insert(0, str(HERE))

import la_bindings                                         # noqa: E402
import la_transaction                                      # noqa: E402
import notch_profile                                       # noqa: E402
from la_transaction import ExportError                     # noqa: E402
from lightact_adapter import VENDORED_FROM, VENDORED_SHA256  # noqa: E402
from lightact_adapter import curve_import as adapter       # noqa: E402

HELPER_VERSION = "strukture-lightact-helper-1"


def emit(progress: float, stage: str, message: str) -> None:
    sys.stdout.write(json.dumps({"progress": round(progress, 3), "stage": stage, "message": message}) + "\n")
    sys.stdout.flush()


def _path(request: dict, key: str) -> Path:
    value = request.get(key)
    if not isinstance(value, str) or not value.strip():
        raise ExportError("INVALID_REQUEST", f"The request names no {key}.")
    path = Path(value)
    if not path.is_absolute():
        raise ExportError("INVALID_REQUEST", f"{key} must be an absolute path.")
    if not path.is_file():
        raise ExportError("INVALID_REQUEST", f"{path.name} was not found.")
    return path


def _project(request: dict) -> tuple[Path, bytes, dict, str]:
    path = _path(request, "project").resolve()
    if path.suffix.lower() != ".la":
        raise ExportError("INVALID_REQUEST", "Select a saved .la project.")
    if path.stat().st_size > la_transaction.MAX_PROJECT_BYTES:
        raise ExportError("RESOURCE_LIMIT", f"{path.name} is larger than this helper reads.")
    data = path.read_bytes()
    try:
        project = adapter._decode(data)
    except ValueError as exc:
        raise ExportError("INVALID_REQUEST", f"{path.name} is not a LightAct project this helper can read: {exc}") from exc
    return path, data, project, hashlib.sha256(data).hexdigest()


def cmd_selftest(_request: dict) -> dict:
    actual = {name: hashlib.sha256((HERE / "lightact_adapter" / name).read_bytes()).hexdigest() for name in VENDORED_SHA256}
    return {"helper": HELPER_VERSION, "python": sys.version.split()[0], "adapter_writer_version": ", ".join(adapter.WRITER_BUILDS),
            "writer_builds": dict(adapter.WRITER_BUILDS),
            "vendored_from": VENDORED_FROM, "vendored_intact": actual == VENDORED_SHA256, "vendored_sha256": actual,
            "notch_parser": notch_profile.PARSER_VERSION}


MAX_OSC_IN = 20_000


def osc_in(project: dict, catalog: dict) -> list[dict]:
    """LightAct's OSC IN list, as the project stores it: `OSC.Table` = [{Address.root, Variable (an LAId), Component,
    Label, Regenerate}, ...] - the addresses LightAct itself generated (`/la/lv/<timeline>/<layer>/<variable>`, its own
    spelling: `reveal_thresh` is `revealthresh`) or its user typed. Read, never guessed: each entry comes back with the
    control it drives, so a lane can be routed to the address LightAct already listens on."""
    table = (project.get("OSC") or {}).get("Table")
    if not isinstance(table, list):
        return []
    where = {}
    for group in catalog["groups"]:
        for timeline in group["timelines"]:
            for track in timeline["tracks"]:
                for layer in track["layers"]:
                    for variable in layer["variables"]:
                        where[variable["id"]] = (group, timeline, track, layer, variable)
    out = []
    for entry in table[:MAX_OSC_IN]:
        if not isinstance(entry, dict):
            continue
        address = entry.get("Address.root")
        if not isinstance(address, str) or not address.startswith("/") or len(address) > 512:
            continue
        found = where.get(entry.get("Variable")) if type(entry.get("Variable")) is int else None
        row = {"address": address, "label": str(entry.get("Label") or ""), "variable_id": entry.get("Variable") if type(entry.get("Variable")) is int else None,
               "component": entry.get("Component") if type(entry.get("Component")) is int else 0, "regenerate": bool(entry.get("Regenerate"))}
        if found:
            group, timeline, track, layer, variable = found
            row.update(group_id=group["id"], timeline_id=timeline["id"], timeline=timeline["name"], track_id=track["id"], layer_id=layer["id"], layer=layer["name"],
                       variable_group=variable.get("variable_group_name"), variable=variable["name"], native_type=variable.get("native_type"),
                       current_value=variable.get("current_value"))
        else:
            # a global variable or a viewport object: listed with its address, not resolved to a layer
            row.update(group_id=None, timeline_id=None, timeline=None, track_id=None, layer_id=None, layer=None, variable_group=None, variable=None, native_type=None, current_value=None)
        out.append(row)
    return out


def _control_rows(rows) -> list[dict]:
    """The rows of one Control by OSC list (a timeline's `OSC.Bind`, the project's `OSC.Control.Master`) - the same entry
    shape as `OSC.Table`, with `Variable` = LightAct's no-object id: these bind a command, not a variable. The command is
    the address's last segment; a row whose address is not a string starting with `/` is skipped."""
    if not isinstance(rows, list):
        return []
    out = []
    for entry in rows[:MAX_OSC_IN]:
        if not isinstance(entry, dict):
            continue
        address = entry.get("Address.root")
        if not isinstance(address, str) or not address.startswith("/") or len(address) > 512:
            continue
        out.append({"command": address.rsplit("/", 1)[-1], "address": address, "label": str(entry.get("Label") or ""), "regenerate": bool(entry.get("Regenerate"))})
    return out


def playctrl(project: dict, catalog: dict) -> list[dict]:
    """What LightAct listens on for each timeline's transport, as the project stores it [0.26.0]: `Groups[g].Timelines[t]["OSC.Bind"]`
    = the seven rows of Control by OSC > Timeline control (play, playloop, playpause, pause, stop, jumpnext, jumpprev). LightAct
    generates them from the timeline's name or its id when they are made and keeps them through a rename - measured on a
    show whose timeline was renamed: play, pause and stop still in the OLD name form, the other four in the id form - so a
    renamed timeline may answer a name it no longer shows. Read, never guessed: one entry per timeline of the catalog, in
    its order, and a timeline without the key comes back with an empty list."""
    stored = {}
    for group in project.get("Groups") or []:
        for timeline in (group.get("Timelines") or []) if isinstance(group, dict) else []:
            if isinstance(timeline, dict) and type(timeline.get("LAId")) is int:
                stored[timeline["LAId"]] = timeline.get("OSC.Bind")
    out = []
    for group in catalog["groups"]:
        for timeline in group["timelines"]:
            out.append({"group_id": group["id"], "timeline_id": timeline["id"], "timeline": timeline["name"], "commands": _control_rows(stored.get(timeline["id"]))})
    return out


def master_control(project: dict) -> list[dict]:
    """The master rows of Control by OSC (`OSC.Control.Master`): fade and volume, each with the address LightAct listens on [0.26.0]."""
    osc = project.get("OSC")
    rows = _control_rows(osc.get("Control.Master")) if isinstance(osc, dict) else []
    return [{"command": r["command"], "address": r["address"], "label": r["label"]} for r in rows]


def cmd_catalog(request: dict) -> dict:
    path, data, project, digest = _project(request)
    emit(0.5, "inspecting", f"reading {path.name}")
    try:
        catalog = adapter.inspect_project(project, project_sha256=digest)
    except (ValueError, KeyError, TypeError) as exc:
        raise ExportError(la_transaction.classify(str(exc)), f"{path.name}: {exc}") from exc
    # what the adapter's catalog does not carry: each control's saved value, so a lane made FROM a control can
    # start at the value the show already has (added here - the vendored catalog code is never edited)
    saved = {}
    for group in project.get("Groups") or []:
        for timeline in group.get("Timelines") or []:
            for layer in timeline.get("Layers") or []:
                for vgroup in (layer.get("Setup") or {}).get("Variables") or []:
                    for var in vgroup.get("Vars") or []:
                        value = ((var.get("Data") or {}).get("SrcData") or {}).get("Value")
                        if type(var.get("LAId")) is int and isinstance(value, (int, float)) and not isinstance(value, bool):
                            saved[var["LAId"]] = float(value)
    for group in catalog["groups"]:
        for timeline in group["timelines"]:
            for track in timeline["tracks"]:
                for layer in track["layers"]:
                    for variable in layer["variables"]:
                        variable["current_value"] = saved.get(variable["id"])
    # a layer's Mapping points at an object, not a number: what it may point at, and what it points at now
    import la_reference
    la_reference.annotate_catalog(project, catalog)
    # KEYS FROM LIGHTACT [0.57.0]: how many keys each float control holds, whether LightAct plays them, whether they vary
    import la_curve_keys
    la_curve_keys.annotate_catalog(project, catalog)
    catalog["osc_in"] = osc_in(project, catalog)
    # every numeric control [0.71.0]: sliders of any range, whole numbers, each value of a colour as a control of its own
    import la_controls
    la_controls.annotate_catalog(project, catalog)
    # what each timeline's transport listens on (Control by OSC > Timeline control), and the master rows [0.26.0]
    catalog["playctrl"] = playctrl(project, catalog)
    catalog["master"] = master_control(project)
    # graph nodes LightAct saved with its "no object" id (getters a reloaded Notch block left behind): read past, and said
    catalog["null_nodes"] = la_transaction.null_nodes(project)
    # CREATE TIMELINES: every timeline with its length and cues, and whether their format is measured for this build -
    # read through the one module that holds that format (measured on LightAct 4.16.5)
    import la_timeline_format
    import la_timelines
    catalog["timelines"] = la_timelines.catalog_timelines(project)
    catalog["timeline_format"] = la_timeline_format.status(project.get("Version"))
    stat = path.stat()
    catalog.update(project_path=path.as_posix(), project_size=len(data),
                   project_mtime=datetime.fromtimestamp(stat.st_mtime, timezone.utc).isoformat(timespec="seconds"))
    return catalog


def cmd_bindings(request: dict) -> dict:
    import la_controls
    path, _data, project, digest = _project(request)
    layer_ids = request.get("layer_ids")
    if layer_ids is not None:
        # several layers of one project in one process: the project is read once and a block is hashed once
        if not isinstance(layer_ids, list) or not layer_ids or len(layer_ids) > 2048 or not all(type(i) is int for i in layer_ids):
            raise ExportError("INVALID_REQUEST", "layer_ids must be a list of 1 to 2048 native layer ids.")   # a whole show: every layer of every mapped timeline
        reports = []
        for n, one in enumerate(layer_ids):
            emit(0.2 + 0.7 * n / len(layer_ids), "binding", f"reading the node graph of layer {one} ({n + 1} of {len(layer_ids)})")
            try:
                reports.append(la_controls.expand_bindings(project, la_bindings.inspect_bindings(
                    project, project_sha256=digest, project_dir=path.parent, layer_id=one, block_index=notch_profile.block_index)))
            except ValueError as exc:
                raise ExportError("AMBIGUOUS_DESTINATION", f"Layer {one}: {exc}") from exc
        return {"schema": "strukture.lightact-bindings-set.v1", "project_sha256": digest, "reports": reports}
    layer_id = request.get("layer_id")
    if type(layer_id) is not int:
        raise ExportError("INVALID_REQUEST", "layer_id must be the layer's native id.")
    emit(0.3, "binding", "reading the layer's node graph")
    try:
        return la_controls.expand_bindings(project, la_bindings.inspect_bindings(
            project, project_sha256=digest, project_dir=path.parent, layer_id=layer_id, block_index=notch_profile.block_index))
    except ValueError as exc:
        raise ExportError("AMBIGUOUS_DESTINATION", str(exc)) from exc


def cmd_curve_keys(request: dict) -> dict:
    """KEYS FROM LIGHTACT [0.57.0]: the keys of the controls asked for, read from the saved project - never written."""
    import la_curve_keys
    path, _data, project, digest = _project(request)
    expected = request.get("expected_sha256")
    if expected and expected != digest:
        raise ExportError("STALE_PROJECT", f"{path.name} was saved again since it was read - REFRESH, then read the keys.")
    emit(0.5, "reading", f"reading keys from {path.name}")
    try:
        controls = la_curve_keys.read_keys(project, request.get("variable_ids"))
    except la_curve_keys.KeysError as exc:
        raise ExportError(exc.code, str(exc)) from exc
    return {"schema": "strukture.lightact-curve-keys.v1", "project_sha256": digest, "lightact_version": project.get("Version"),
            "controls": controls}


def cmd_notch_profile(request: dict) -> dict:
    block = _path(request, "block")
    emit(0.2, "inspecting", f"hashing {block.name}")
    try:
        return notch_profile.build_profile(block, request.get("limits") if isinstance(request.get("limits"), dict) else None)
    except notch_profile.BlockFormatError as exc:
        raise ExportError("UNSUPPORTED_BLOCK_FORMAT", str(exc)) from exc
    except ValueError as exc:
        raise ExportError("STALE_BLOCK" if "changed while" in str(exc) else "RESOURCE_LIMIT", str(exc)) from exc


def cmd_validate(request: dict) -> dict:
    project, package = _path(request, "project"), _path(request, "package")
    emit(0.4, "validating", "checking the package against the project")
    _source, _updated, report, _package = la_transaction.plan(project.read_bytes(), package.read_bytes())
    return report


def cmd_export(request: dict, cancel_flag: Path | None) -> dict:
    provenance = request.get("provenance")
    if isinstance(provenance, str):                        # a path to provenance.json in the job folder
        provenance = json.loads(Path(provenance).read_text(encoding="utf-8-sig"))
    blocks = request.get("expected_blocks")
    return la_transaction.run_export(
        _path(request, "project"), _path(request, "package"), job_id=request.get("job_id") or None,
        expected_project_sha256=request.get("expected_project_sha256") or None,
        expected_blocks=blocks if isinstance(blocks, list) else None,
        provenance=provenance if isinstance(provenance, dict) else None,
        progress=emit, cancelled=(lambda: cancel_flag is not None and cancel_flag.exists()))


def cmd_open_layer(request: dict) -> dict:
    import la_open_layer
    project = _project(request)[2]
    out = _path(request, "out")
    if out.suffix.lower() != ".lay":
        raise ExportError("INVALID_REQUEST", "The layer goes into a .lay file.")
    out.write_text(json.dumps(la_open_layer.open_layer(project, _path(request, "project").as_posix()), ensure_ascii=False, allow_nan=False), encoding="utf-8")
    return {"path": out.as_posix()}


def cmd_recover(request: dict) -> dict:
    return la_transaction.recover(_path(request, "project"), str(request.get("job_id") or ""))


def run(request: dict, cancel_flag: Path | None = None) -> dict:
    command = request.get("command")
    try:
        if command == "selftest":
            result = cmd_selftest(request)
        elif command == "catalog":
            result = cmd_catalog(request)
        elif command == "bindings":
            result = cmd_bindings(request)
        elif command == "notch-profile":
            result = cmd_notch_profile(request)
        elif command == "curve-keys":
            result = cmd_curve_keys(request)
        elif command == "validate":
            result = cmd_validate(request)
        elif command == "export":
            result = cmd_export(request, cancel_flag)
        elif command == "recover":
            result = cmd_recover(request)
        elif command == "open-layer":
            result = cmd_open_layer(request)
        else:
            raise ExportError("INVALID_REQUEST", f"Unknown command {command!r}.")
        return {"ok": True, "command": command, "helper": HELPER_VERSION, "result": result}
    except ExportError as exc:
        return {"ok": False, "command": command, "helper": HELPER_VERSION,
                "error": {"code": exc.code, "message": exc.message, "detail": exc.detail}}
    except MemoryError:
        return {"ok": False, "command": command, "helper": HELPER_VERSION,
                "error": {"code": "RESOURCE_LIMIT", "message": "The helper ran out of memory.", "detail": {}}}
    except Exception as exc:                                # noqa: BLE001 - the boundary: nothing escapes as a traceback
        return {"ok": False, "command": command, "helper": HELPER_VERSION,
                "error": {"code": "INTERNAL", "message": f"{type(exc).__name__}: {exc}",
                          "detail": {"traceback": traceback.format_exc(limit=6)}}}


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description="StruKture LightAct helper")
    parser.add_argument("--request", type=Path, required=True)
    parser.add_argument("--result", type=Path, required=True)
    parser.add_argument("--cancel-flag", type=Path, default=None)
    args = parser.parse_args(argv)
    try:
        request = json.loads(args.request.read_text(encoding="utf-8-sig"))
        if not isinstance(request, dict):
            raise ValueError("the request must be a JSON object")
    except (OSError, ValueError) as exc:
        outcome = {"ok": False, "command": None, "helper": HELPER_VERSION,
                   "error": {"code": "INVALID_REQUEST", "message": f"Unreadable request: {exc}", "detail": {}}}
    else:
        outcome = run(request, args.cancel_flag)
    tmp = args.result.with_name(args.result.name + ".tmp")
    tmp.write_text(json.dumps(outcome, ensure_ascii=False, allow_nan=False), encoding="utf-8")
    tmp.replace(args.result)                                # the job folder is the helper's own scratch space
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
