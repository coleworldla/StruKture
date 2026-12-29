"""Every numeric control of a layer takes a lane [0.71.0]: a slider of any range, a whole number, and each value of a
colour, a position or a size - beside the 0..1 Float the vendored adapter writes, which stays that adapter's.

What was measured, in LightAct 4.18.0 on 2026-12-29 (a TouchDesigner component's 57 controls and the layer's own):

    A control stores ONE curve for each number it holds - one on a slider, three on a component's colour (Type 13), four
    on LightAct's own colour (Type 6: R, G, B, A), two on a pair of whole numbers (Type 21) - and a key's height is the
    share of that number's own Min..Max:

        value = Min[i] + height * (Max[i] - Min[i])

  - 49 sliders of ranges from -180..180 to 0..255, five keys each, read at eight moments: within 1e-7 of the range.
  - whole numbers (Type 2, and each number of a Type 21): the same, ROUNDED to the nearest one.
  - a Type 6 colour stores no Min / Max: its height is the value.
  - read back out of the project's own Save, which writes the value a control plays at that moment into SrcData.Value.

ONE switch plays them all: bit 0 of the control's InputSource (la_reference.py) is per control, not per curve. A colour
whose R alone gets a lane would play LightAct's resting curves on G and B (height 0.5 on a control never keyed), so the
values no lane drives are written flat at what the control holds now - unless LightAct plays the control's keys already.

In StruKture's documents each value of such a control is a control of its own: its `id` is its curve's native id (ids are
unique across a project), its name the control's plus R G B A or X Y Z W, and `component_of` says whose it is. A lane, a
binding, a package and a report then need nothing new.

Left out on purpose:
  - a range of more than MAX_SPAN, "no range" as LightAct stores it (0 to 3.4e38, +-1e9): a height cannot tell its values
    apart in float32. Its user gives it a Min and a Max in LightAct.
  - a layer's OWN settings - Start, Duration, Disabled, its DMX address: the groups LightAct marks `Editable: false`,
    whose controls it does not let anyone key (InputSource 0 on all 14,000 of them in saves of 4.16 to 4.18). A key on Start
    or Duration moves the layer itself: measured, a layer of 60 s became one of 0.02 s.
  - a control of a kind that was not measured, or whose keys are not stored as measured.
"""
from __future__ import annotations

import copy
import math

import la_reference
from la_transaction import ExportError, layer_start_offset, start_offset_note
from lightact_adapter import curve_import as adapter
from lightact_adapter.strukture_native import float32

FLOAT, WHOLE = 1, 2
# the kinds measured, by the control's native type: how many curves it has, and what its values are called
KINDS = {1: 1, 2: 1, 6: 4, 11: 2, 13: 3, 21: 2}
COLOURS = frozenset({6, 13})
NOT_NUMBERS = {4: "a text", 7: "a picture"}
MAX_SPAN = 1e6

OWN_SETTING = "This is the layer's own setting (its place, its length, its DMX address): set it in LightAct, not from a lane."


def _finite(x) -> bool:
    return isinstance(x, (int, float)) and not isinstance(x, bool) and math.isfinite(x)


def _source(var: dict) -> dict:
    data = (var.get("Data") or {}).get("SrcData")
    return data if isinstance(data, dict) else {}


def curves_of(var: dict) -> list:
    curves = (var.get("VariableCurve") or {}).get("Curves")
    return curves if isinstance(curves, list) else []


def own_setting(vgroup: dict, var: dict) -> bool:
    """A layer's own setting: LightAct marks its group not editable, and offers no curve on it (bit 1 of InputSource)."""
    source = var.get("InputSource")
    return vgroup.get("Editable") is False and not (type(source) is int and source & 2)


def label_of(var: dict, index: int) -> str:
    return ("RGBA" if var.get("Type") in COLOURS else "XYZW")[index]


def span_of(var: dict, index: int) -> tuple[float, float] | None:
    """(Min, Max) of one value of a control, or None when LightAct gives it none a height can be measured over."""
    src = _source(var)
    low, high = src.get("Min"), src.get("Max")
    if low is None and high is None and var.get("Type") == 6:
        return 0.0, 1.0
    if not isinstance(low, list) or not isinstance(high, list) or index >= len(low) or index >= len(high):
        return None
    low, high = low[index], high[index]
    if not _finite(low) or not _finite(high) or not 0 < high - low <= MAX_SPAN:
        return None
    return low, high


def reason(vgroup: dict, var: dict) -> str | None:
    """Why no lane can be written to this control by this module, or None."""
    if var.get("LAType") != 6 or var.get("Type") not in KINDS:
        return adapter._variable_reason(var) or "This kind of control was not measured."
    curves = curves_of(var)
    if len(curves) != KINDS[var["Type"]] or any(not isinstance(c, dict) or c.get("LAType") != 14 or c.get("Type") not in (FLOAT, WHOLE) or c.get("Abs") is not True for c in curves):
        return "Its curves are not stored the way they were measured."
    if any(not isinstance(c.get("Keys"), list) or not all(adapter._measured_key(k) for k in c["Keys"]) for c in curves):
        return "Existing curve keys do not match the measured [time, value, sentinel, mode] layout."
    if own_setting(vgroup, var):
        return OWN_SETTING
    if la_reference.is_menu(var):
        return "This is a menu, not a number: it takes a choice of its entries."
    if any(span_of(var, i) is None for i in range(len(curves))):
        src = _source(var)
        shown = f" ({src['Min'][0]:g} to {src['Max'][0]:g})" if all(isinstance(src.get(k), list) and src[k] and _finite(src[k][0]) for k in ("Min", "Max")) else ""
        return f"LightAct gives this control no usable range{shown}, and it stores a key as a height over that range. Give it a Min and a Max in LightAct, save the project and refresh."
    return None


def value_of(var: dict, index: int) -> float | None:
    """What one value of a control is now, as the project saved it."""
    value = _source(var).get("Value")
    if isinstance(value, list):
        value = value[index] if index < len(value) else None
    return float(value) if _finite(value) else None


def height_of(var: dict, index: int) -> float:
    """That value as a key's height: its share of the range, held inside it."""
    low, high = span_of(var, index) or (0.0, 1.0)
    value = value_of(var, index)
    return 0.0 if value is None else max(0.0, min(1.0, (value - low) / (high - low)))


def controls(project: dict):
    """Every control of every layer: (timeline, layer, its group, the control)."""
    for group in project.get("Groups") or []:
        for timeline in group.get("Timelines") or []:
            for layer in timeline.get("Layers") or []:
                for vgroup in (layer.get("Setup") or {}).get("Variables") or []:
                    for var in vgroup.get("Vars") or []:
                        if isinstance(var, dict) and type(var.get("LAId")) is int:
                            yield timeline, layer, vgroup, var


def _range(var: dict, index: int) -> dict:
    low, high = span_of(var, index)
    whole = curves_of(var)[index].get("Type") == WHOLE
    return {} if (low, high) == (0, 1) and not whole else {"range": {"min": low, "max": high, "whole": whole}}


# ---------------------------------------------------------------- the catalog

def annotate_catalog(project: dict, catalog: dict) -> None:
    """Open the controls this module writes, say each one's range, and list every value of a colour or a vector as a
    control of its own in the place of the control it belongs to. Last of the annotations: what the others say of a
    control (its choices, its keys) stays."""
    import la_curve_keys
    stored = {var["LAId"]: (vgroup, var) for _t, _l, vgroup, var in controls(project)}
    writable = project.get("Version") in adapter.WRITER_BUILDS
    for group in catalog["groups"]:
        for timeline in group["timelines"]:
            for track in timeline["tracks"]:
                for layer in track["layers"]:
                    layer_ok = writable and layer["start_seconds"] == 0 and layer["duration_seconds"] > 0
                    out = []
                    for variable in layer["variables"]:
                        vgroup, var = stored.get(variable["id"], (None, None))
                        if var is None or variable["import_supported"] or variable.get("reference"):
                            out.append(variable)
                            continue
                        if own_setting(vgroup, var):
                            if layer_ok:
                                variable["unsupported_reason"] = OWN_SETTING
                            out.append(variable)
                            continue
                        if var.get("Type") not in KINDS:
                            if layer_ok and var.get("Type") in NOT_NUMBERS:
                                variable["unsupported_reason"] = f"This control holds {NOT_NUMBERS[var['Type']]}, not a number: there is nothing for a lane to play on it."
                            out.append(variable)
                            continue
                        why = reason(vgroup, var)
                        count = KINDS[var["Type"]]
                        # (a whole number without a range keeps what la_reference says of it: it can become a choice)
                        if layer_ok and not (why and var["Type"] == WHOLE):
                            variable.update(import_supported=why is None, unsupported_reason=why)
                        if why is not None or count == 1:
                            if why is None:
                                variable.update(_range(var, 0))
                            out.append(variable)
                            continue
                        for index, curve in enumerate(curves_of(var)):
                            label = label_of(var, index)
                            out.append(dict(variable, id=curve["LAId"], name=f"{variable['name']} {label}", native_type=curve["Type"],
                                            curves=[{"id": curve["LAId"], "index": 0, "native_type": curve["Type"]}],
                                            current_value=value_of(var, index), lightact_keys=la_curve_keys.summary_of(var, curve),
                                            component_of={"variable_id": var["LAId"], "name": variable["name"], "kind": "color" if var["Type"] in COLOURS else "vector",
                                                          "label": label, "index": index, "count": count}, **_range(var, index)))
                    layer["variables"] = out
    # an OSC IN address of one value of a colour (its Component, 0 = R: measured) names that value
    for row in catalog.get("osc_in") or []:
        found = stored.get(row["variable_id"])
        if row.get("variable") is None or found is None or KINDS.get(found[1].get("Type"), 1) == 1 or reason(*found) is not None:
            continue
        var, index = found[1], row["component"]
        if 0 <= index < len(curves_of(var)):
            curve = curves_of(var)[index]
            row.update(variable_id=curve["LAId"], variable=f"{row['variable']} {label_of(var, index)}", native_type=curve["Type"], current_value=value_of(var, index))


def expand_bindings(project: dict, report: dict) -> dict:
    """What a colour or a vector drives, said for each of its values too: they are bound by their own ids."""
    stored = {var["LAId"]: var for _t, layer, _g, var in controls(project) if layer.get("LAId") == report["layer_id"]}
    for row in list(report["variables"]):
        var = stored.get(row["variable_id"])
        if var is None or KINDS.get(var.get("Type"), 1) == 1 or len(curves_of(var)) != KINDS[var["Type"]]:
            continue
        for index, curve in enumerate(curves_of(var)):
            report["variables"].append(dict(row, variable_id=curve.get("LAId"), variable_name=f"{row['variable_name']} {label_of(var, index)}"))
    return report


def find(project: dict, control_id: int):
    """(layer, control, curve) of a control, or of one value of a colour or a vector by its curve's id; else None."""
    for _timeline, layer, _vgroup, var in controls(project):
        curves = curves_of(var)
        if var["LAId"] == control_id:
            return layer, var, curves[0] if len(curves) == 1 else None
        if KINDS.get(var.get("Type"), 1) > 1 and len(curves) == KINDS[var["Type"]]:
            for curve in curves:
                if isinstance(curve, dict) and curve.get("LAId") == control_id:
                    return layer, var, curve
    return None


# ---------------------------------------------------------------- the writer

def _layer(project: dict, target: dict) -> tuple[dict, dict]:
    """The timeline and the layer a package names, held to what the vendored adapter holds one to."""
    group = adapter._one(project.get("Groups", []), target.get("group_id"), "Group")
    timeline = adapter._one(group.get("Timelines", []), target.get("timeline_id"), "Timeline")
    track = adapter._one(timeline.get("Lanes", []), target.get("track_id"), "Track")
    layer = adapter._one(timeline.get("Layers", []), target.get("layer_id"), "Layer")
    if timeline["Lanes"][adapter._track_index(layer, timeline)]["LAId"] != track["LAId"]:
        raise ValueError("Selected layer is not on the selected track")
    return timeline, layer


def _in_layer(layer: dict) -> tuple[dict, dict]:
    """The layer's controls by id, and the values of its colours and vectors by curve id: (group, control, index)."""
    whole, parts = {}, {}
    for vgroup in (layer.get("Setup") or {}).get("Variables") or []:
        for var in vgroup.get("Vars") or []:
            if not isinstance(var, dict) or type(var.get("LAId")) is not int:
                continue
            whole[var["LAId"]] = (vgroup, var, 0)
            if KINDS.get(var.get("Type"), 1) > 1:
                for index, curve in enumerate(curves_of(var)):
                    if isinstance(curve, dict) and type(curve.get("LAId")) is int:
                        parts[curve["LAId"]] = (vgroup, var, index)
    return whole, parts


def split(project: dict, package: dict) -> tuple[dict | None, list[tuple[str, dict]]]:
    """A package in two: what the vendored adapter writes (None when nothing is left for it), and [(parameter, component)]
    for this module. A package that is not made as one, or names a control nobody has, goes to the adapter whole: its
    refusals are the ones to give."""
    try:
        _timeline, layer = _layer(project, package["target"])
        parameters = package["parameters"]
        whole, parts = _in_layer(layer)
        def mine_is(component: dict) -> bool:
            found = parts.get(component["variable_id"]) or whole.get(component["variable_id"])
            return found is not None and (component["variable_id"] in parts or found[1].get("Type") in KINDS and adapter._variable_reason(found[1]) is not None)
        if not any(mine_is(c) for p in parameters for c in p["components"]):
            return package, []
        kept, mine = [], []
        for parameter in parameters:
            taken = [c for c in parameter["components"] if mine_is(c)]
            if not taken:
                kept.append(parameter)
                continue
            if parameter.get("kind") not in adapter.KINDS or len(parameter["components"]) != adapter.KINDS[parameter["kind"]]:
                return package, []
            several = len(parameter["components"]) > 1
            for component in parameter["components"]:
                name = f"{parameter['name']} {component['name']}" if several else parameter["name"]
                if component in taken:
                    mine.append((name, component))
                else:                                       # a lane of the parameter that goes to a 0..1 Float, on its own now
                    kept.append({"name": name, "kind": "float", "components": [component]})
    except (ValueError, KeyError, TypeError, AttributeError, IndexError):
        return package, []
    return (dict(package, parameters=kept) if kept else None), mine


def apply(project: dict, package: dict, mine: list[tuple[str, dict]], *, project_sha256: str) -> tuple[dict, dict]:
    """Write this module's part of a package into a copy: every binding is validated before anything is changed.
    Raises ValueError with the vendored adapter's own messages, which the transaction turns into its codes."""
    target = package["target"]
    if package.get("schema") != adapter.PACKAGE_SCHEMA or package.get("value_space") != "normalized_0_1":
        raise ValueError("Unsupported curve-import schema")
    if target.get("project_sha256") != project_sha256:
        raise ValueError("Stale or wrong project fingerprint; regenerate the target catalog")
    version = project.get("Version")
    if version not in adapter.WRITER_BUILDS:
        raise ValueError(f"LightAct {version} has no validated writer; supported: {', '.join(adapter.WRITER_BUILDS)}")
    if target.get("lightact_version") != version:
        raise ValueError("Package lightact_version does not match the saved project; regenerate the target catalog")
    updated = copy.deepcopy(project)
    _timeline, layer = _layer(updated, target)
    start = layer["Pos"][0]
    offset = layer_start_offset(start)
    if start != 0 and offset is None:
        raise ValueError("Nonzero layer start timing is not yet validated; no timing changes were made")
    duration = adapter._number(package.get("duration_seconds"), "Package duration")
    if duration <= 0 or duration != float32(adapter._number(layer.get("Size"), "Layer duration")):
        raise ValueError("Package duration must equal the catalog runtime_duration_seconds; resizing is not automatic")
    whole, parts = _in_layer(layer)
    changes, planned, seen, touched = [], [], set(), {}
    for name, component in mine:
        adapter._fields(component, ("name", "variable_id", "curve_id", "keys"), f"{name} component")
        control_id = component["variable_id"]
        vgroup, var, index = parts.get(control_id) or whole[control_id]
        why = reason(vgroup, var) or ("Only one of its values can take a lane: pick R, G, B or A - X or Y - of it." if control_id not in parts and KINDS[var["Type"]] > 1 else None)
        if why:
            raise ExportError("UNSUPPORTED_NATIVE_TYPE", f"{name}: {why}")
        if var["Type"] == WHOLE and la_reference.enum_range(var):
            raise ExportError("UNSUPPORTED_NATIVE_TYPE", f"{name}: {var.get('Name')} is a numbered choice; it takes a choice's keys.")
        if control_id in seen:
            raise ValueError("A destination variable is bound more than once")
        seen.add(control_id)
        curve = curves_of(var)[index]
        if component["curve_id"] != curve["LAId"]:
            raise ValueError("Curve is missing or ambiguous")
        keys = adapter._native_keys(component["keys"], duration, name)
        planned.append((curve, keys))
        touched.setdefault(var["LAId"], (var, set()))[1].add(index)
        changes.append({"parameter": name, "component": component["name"], "variable_id": control_id, "owner_id": var["LAId"], "variable_name": var.get("Name"),
                        "curve_id": curve["LAId"], "old_key_count": len(curve["Keys"]), "new_key_count": len(keys), "old_input_source": var.get("InputSource")})
    notes = ["Only selected curve keys and their variables' InputSource were changed.",
             "Project media assets are shared in place; the backup is the saved .la file, not a media archive."]
    for var, driven in touched.values():
        source = var.get("InputSource")
        plays = la_reference._plays_curve(var)
        held = [i for i in range(len(curves_of(var))) if i not in driven]
        if held and not plays:                              # one switch plays them all: the others keep what they are
            for index in held:
                curve, height = curves_of(var)[index], height_of(var, index)
                keys = adapter._native_keys([[0.0, height, "hold"], [duration, height, "hold"]], duration, str(var.get("Name")))
                changes.append({"parameter": f"{var.get('Name')} {label_of(var, index)}", "component": "value", "variable_id": curve["LAId"], "owner_id": var["LAId"],
                                "variable_name": var.get("Name"), "curve_id": curve["LAId"], "old_key_count": len(curve["Keys"]), "new_key_count": len(keys),
                                "old_input_source": source, "kept": True})
                planned.append((curve, keys))
            notes.append(f"{var.get('Name')}: {', '.join(label_of(var, i) for i in held)} {'has' if len(held) == 1 else 'have'} no lane and stay{'s' if len(held) == 1 else ''} at the value saved now.")
        var["InputSource"] = (source | 1) if type(source) is int and 0 <= source <= 3 else 3
    for curve, keys in planned:
        curve["Keys"] = keys
    report = {"schema": "lightact.curve-import-report.v1", "status": "validated_in_memory", "target": copy.deepcopy(target), "lightact_version": version,
              "writer_evidence": adapter.WRITER_BUILDS[version], "duration_seconds": duration, "changed_components": len(changes), "changes": changes,
              "runtime_verified": False, "notes": notes}
    if offset is not None:
        report["layer_start_offset_seconds"] = offset
        report["notes"].append(start_offset_note(layer["LAId"], offset))
    return updated, report


def merge(first: dict | None, second: dict) -> dict:
    """The adapter's report on a layer and this module's, as one."""
    if first is None:
        return second
    out = dict(first, changes=first["changes"] + second["changes"], changed_components=first["changed_components"] + second["changed_components"])
    out["notes"] = list(first.get("notes") or []) + [n for n in second["notes"] if n not in (first.get("notes") or [])]
    return out
