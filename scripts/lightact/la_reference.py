"""Reference curves: a layer control that points at an object — a layer's Mapping — keyed over time.

The vendored adapter writes Float curves only, and is not edited. This module writes the one other
curve kind that was measured, in LightAct 4.16.0, from a project its user keyed by hand and saved:

    variable   Type 89, Data.SrcData.Parent = the LAId of a Viewport object (the mapping in use)
    its curve  Type 89, Keys = [[x, y, OBJECT_ID, mode], ...]

The third field — a constant sentinel (4294967294) on every Float curve — carries the LAId of the
object that is selected FROM that key on. `y` is only where the key sits in LightAct's curve editor.
LightAct itself wrote mode 2 on the first key, mode 1 on the keys its user added, and left its own
default end key `[1.0, 0.5, 4294967294, 2]` (no object) in place; all of that is reproduced as it
was found, nothing is "improved". Setting InputSource to 3 is what makes LightAct play a curve, as
for a Float control.

What is NOT claimed: how LightAct evaluates such a curve between keys was observed by its user in
LightAct (the mapping switches at a key and stays until the next one), not measured here.

ENUM curves (0.20.2) — a layer's Blend mode, and any other control that is a numbered choice. Measured
the same way, from a Blend mode keyed by hand in LightAct 4.16.0 and saved:

    variable   Type 2, Normalize false, Data.SrcData = {Enumerator, Value, Min: [0], Max: [20], Labels}
    its curve  Type 2, Keys = [[x, (index - Min) / (Max - Min), 4294967294, mode], ...]

The user picked modes 17, 1 and 8 of 0..20 and LightAct wrote y = 0.85, 0.05 and 0.4: the index is the
key's HEIGHT, the third field stays the sentinel. LightAct gave the added keys mode 1 (linear). Whether
it interpolates an enum between two keys of different height was NOT measured, so nothing here depends
on it: a switch is written as TWO keys a hair apart - the old value just before, the new value at the
switch - and every stretch between switches is flat, whatever LightAct does between keys. The end key
carries the last value for the same reason. The names of an enumerator's entries are not in the project
(Labels is empty for Blend mode): they are LightAct's own, listed in ENUMERATOR_NAMES when known - Blend
mode's 21 (0.20.3) were read off the dropdown in LightAct 4.16.0; that an entry's number is its place in
that list is taken from the list starting at Normal = 0, the value 44 of 48 layers of the measured show hold.

A WHOLE NUMBER a Notch block exposes (0.20.5) - measured from a 'Blend Mode' of a Custom Shader Post Effect
(a float 0..3 in the block) that its user keyed by hand on the Notch layer and saved. LightAct makes such a
parameter a Type 2 variable with NO range (Min [-536870911], Max [536870911], Enumerator 0, no Labels): a
height over that range cannot tell 0 from 3 in float32, so it is not offered until its user gives it a Min
and a Max in LightAct (0 and 3 here). Then it is the enum format above: the keys dragged to the top were
y = 1.0 (3), to the bottom 0.0 (0), one in between 0.69075822 - the height is (value - Min) / (Max - Min).
Two things differ from a layer's own Blend mode, and both are reproduced:
  - InputSource. LightAct's own controls are 2 unkeyed and 3 keyed; a Notch parameter is 0 unkeyed and this
    one, keyed by hand, 1. Bit 0 is "plays its curve", so the writer sets InputSource | 1 - 3 where LightAct
    wrote 3, 1 where it wrote 1 - and `keyed` reads that bit.
  - LightAct interpolates an enum between two keys: a saved Blend mode held Value 18 between its keys for 17
    and 19, and Value 19 on a key of height 0.95 (18.9999998 in float32), so it ROUNDS. Hence the two keys a
    hair apart at every switch - without them a change from 0 to 3 would pass through 1 and 2.
The end keys' modes (2) are those measured on the layer Blend mode; this curve's hand-made keys were all
mode 1. With every stretch flat the mode cannot change what plays.

THE RANGE FROM THE BLOCK (0.22.2). LightAct loses the range again whenever the block is reloaded (it makes the
variable anew), so typing Min / Max by hand does not last. The block's author gave the parameter a range
(`minVal` / `maxVal` of the exposed property: 0..3 for that Blend Mode, 0..2 for an Auto Shift), which
la_bindings reports per Play Notch input (`block_range`). A reference entry may carry `range: [low, high]`:
the writer then SETS the variable's SrcData.Min / Max - the only thing LightAct changed when its user typed
them (measured: the Play Notch pin kept its rangeless Min / Max, nothing else moved) - and keys the curve over
that range. Refused: a control that already has another usable range (its user's is never replaced), a saved
value outside the asked range (then the block's range is not this control's), a range of fewer than 2 or
more than 64 entries.

A MENU WITH NAMES (0.71.0) - SrcData.Mode 1, its entries' names in Labels: a TouchDesigner component's menu, a layer's
Resolution mode. Its height is NOT a share of Min..Max, which LightAct leaves at -100..100 or rangeless on many of them.
Measured in LightAct 4.18.0 (2026-12-29), 41 heights on four such menus (3 to 6 names; Enumerator 0 and -1, Min/Max
0..2, -100..100 and rangeless): the entry played is round(height x the number of names), the last one at most, counted from
0 - no miss. Mode 0 with the same Labels follows Min..Max, as above; Mode 1 without Labels always plays 0. So entry i is
written at i / names. Until 0.71.0 such a menu was written over Min..Max, and an entry in its middle could play the next one.

A SWITCH (0.71.0) - Type 3, a component's toggle or a layer's Flip - is written as a choice of two, Off and On. Measured in
LightAct 4.18.0 (2026-12-29), keys of this very layout on four switches: heights 0, 0.1 and 0.25 play Off, 0.5 and 1 On. It
stores no Min / Max; its height is 0 or 1. A layer's own switches (Disabled) are not offered: la_controls.own_setting.
"""
from __future__ import annotations

import copy
from typing import Any

from la_transaction import ExportError
from lightact_adapter import curve_import as adapter
from lightact_adapter.strukture_native import SENTINEL, serialize_coordinate

REFERENCE_TYPE = 89
ENUM_TYPE = 2
SWITCH_TYPE = 3
END_KEY = [1.0, 0.5, SENTINEL, 2]
MAX_REFERENCE_KEYS = 20_000
MAX_ENUM_OPTIONS = 64
# how far before a switch the old value is pinned, as a share of the layer: a few steps of the native time grid
# (float32 near 1.0 resolves 6e-8), so the two keys stay two keys through a native Save
ENUM_GAP = 2e-7
# LightAct's built-in enumerators by id: the names of their entries, in order. Not in a project file; filled in as
# they become known. An entry without a name is shown by its number. A list is used only for a control whose range
# has exactly as many entries - another build of LightAct with a longer or shorter list falls back to numbers.
ENUMERATOR_NAMES: dict[int, list[str]] = {
    # Blend mode, read off the layer's own dropdown in LightAct 4.16.0 (2026-09-19), top to bottom, Normal = 0
    6: [
        "Normal", "Add", "Subtract", "Multiply", "Difference", "Lighten", "Darken", "Average", "ColorBurn",
        "ColorDodge", "Exclusion", "Glow", "Overlay", "HardLight", "SoftLight", "Screen", "Phoenix", "Negation",
        "PremultipliedAlpha", "HSV Hue", "HSV Saturation",
    ],
}


def _mapping_variables(project: dict):
    for obj in adapter._objects(project):
        if obj.get("Type") == REFERENCE_TYPE and "VariableCurve" in obj and type(obj.get("LAId")) is int:
            yield obj


def reference_options(project: dict) -> list[dict]:
    """The objects a Mapping may point at: the Viewport objects of a kind that some layer of THIS project already
    uses as its mapping. A kind no layer uses (a 3D prop, say) is not offered — nothing shows it can be one."""
    objects = [o for o in ((project.get("Viewport") or {}).get("Objects") or []) if isinstance(o, dict) and type(o.get("LAId")) is int]
    by_id = {o["LAId"]: o for o in objects}
    kinds = set()
    for var in _mapping_variables(project):
        parent = ((var.get("Data") or {}).get("SrcData") or {}).get("Parent")
        if parent in by_id:
            kinds.add(by_id[parent].get("Type"))
        for curve in ((var.get("VariableCurve") or {}).get("Curves") or []):
            for key in curve.get("Keys") or []:
                if isinstance(key, list) and len(key) == 4 and key[2] in by_id:
                    kinds.add(by_id[key[2]].get("Type"))
    return [{"id": o["LAId"], "name": str(o.get("Name") or o["LAId"]), "kind": o.get("Type")} for o in objects if o.get("Type") in kinds]


def _enum_variables(project: dict):
    for obj in adapter._objects(project):
        if obj.get("Type") in (ENUM_TYPE, SWITCH_TYPE) and "VariableCurve" in obj and type(obj.get("LAId")) is int:
            yield obj


def is_menu(var: dict) -> bool:
    """A menu with names: its entries are its Labels, whatever its Min and Max say."""
    return var.get("Type") == ENUM_TYPE and ((var.get("Data") or {}).get("SrcData") or {}).get("Mode") == 1


def menu_names(var: dict) -> list:
    labels = ((var.get("Data") or {}).get("SrcData") or {}).get("Labels")
    return labels if isinstance(labels, list) else []


def enum_range(var: dict) -> tuple[int, int] | None:
    """(Min, Max) of a numbered-choice control, or None when it is not one this writer takes."""
    src = (var.get("Data") or {}).get("SrcData") or {}
    if var.get("Type") == SWITCH_TYPE:
        return (0, 1) if type(src.get("Value")) is bool else None
    if is_menu(var):
        names = menu_names(var)
        return (0, len(names) - 1) if 2 <= len(names) <= MAX_ENUM_OPTIONS else None
    low, high = src.get("Min"), src.get("Max")
    if not (isinstance(low, list) and isinstance(high, list) and len(low) == 1 and len(high) == 1):
        return None
    low, high = low[0], high[0]
    if type(low) is not int or type(high) is not int or not (1 <= high - low <= MAX_ENUM_OPTIONS - 1):
        return None
    return low, high


def enum_options(var: dict) -> list[dict]:
    if var.get("Type") == SWITCH_TYPE:
        return [{"id": 0, "name": "Off"}, {"id": 1, "name": "On"}] if enum_range(var) else []
    low, high = enum_range(var) or (0, -1)
    src = (var.get("Data") or {}).get("SrcData") or {}
    labels = src.get("Labels") if isinstance(src.get("Labels"), list) else []
    known = ENUMERATOR_NAMES.get(src.get("Enumerator")) if type(src.get("Enumerator")) is int else None
    if known is not None and len(known) != high - low + 1:
        known = None
    out = []
    for index in range(low, high + 1):
        name = None
        if index - low < len(labels) and isinstance(labels[index - low], str) and labels[index - low].strip():
            name = labels[index - low].strip().strip("'")
        elif known and index - low < len(known):
            name = known[index - low]
        out.append({"id": index, "name": name or str(index)})
    return out


def annotate_catalog(project: dict, catalog: dict) -> None:
    """Mark the reference controls of a catalog: what they may point at, and what they point at now."""
    import la_controls
    own = {var["LAId"] for _t, _l, vgroup, var in la_controls.controls(project) if var.get("Type") == SWITCH_TYPE and la_controls.own_setting(vgroup, var)}
    enums = {v["LAId"]: v for v in _enum_variables(project) if enum_range(v) and v["LAId"] not in own}
    unranged, menus = {}, {}
    for v in _enum_variables(project):
        src = (v.get("Data") or {}).get("SrcData") or {}
        low, high = src.get("Min"), src.get("Max")
        if is_menu(v):
            if not enum_range(v):
                menus[v["LAId"]] = len(menu_names(v))
        elif not enum_range(v) and isinstance(low, list) and isinstance(high, list) and len(low) == 1 and len(high) == 1 and type(low[0]) is int and type(high[0]) is int:
            unranged[v["LAId"]] = (low[0], high[0])
    for group in catalog["groups"]:
        for timeline in group["timelines"]:
            for track in timeline["tracks"]:
                for layer in track["layers"]:
                    for variable in layer["variables"]:
                        var = enums.get(variable["id"])
                        if not var and variable.get("native_type") == ENUM_TYPE and variable["id"] in unranged and layer["start_seconds"] == 0:
                            low, high = unranged[variable["id"]]
                            variable["unsupported_reason"] = (f"A whole number with no usable range ({low} to {high}): LightAct stores a key of it as a height over that range. "
                                                              "Give it a Min and a Max in LightAct (0 and 3, say), save the project and refresh - it then binds as a choice of its values.")
                        if not var and variable["id"] in menus and layer["start_seconds"] == 0:
                            count = menus[variable["id"]]
                            variable["unsupported_reason"] = "A menu with one entry: there is nothing to switch to." if count == 1 else f"A menu of {count} entries: a choice is made of 2 to {MAX_ENUM_OPTIONS}."
                        if not var or variable.get("native_type") != var.get("Type") or len(variable.get("curves") or []) != 1 or layer["start_seconds"] != 0:
                            continue
                        low, high = enum_range(var)
                        value = ((var.get("Data") or {}).get("SrcData") or {}).get("Value")
                        variable["reference"] = {"kind": "enum", "options": enum_options(var), "current": int(value) if type(value) in (int, bool) else None,
                                                 "keyed": _plays_curve(var), "min": low, "max": high, **({"menu": True} if is_menu(var) else {})}
    options = reference_options(project)
    current = {v["LAId"]: ((v.get("Data") or {}).get("SrcData") or {}).get("Parent") for v in _mapping_variables(project)}
    keyed = {v["LAId"]: _plays_curve(v) for v in _mapping_variables(project)}
    for group in catalog["groups"]:
        for timeline in group["timelines"]:
            for track in timeline["tracks"]:
                for layer in track["layers"]:
                    for variable in layer["variables"]:
                        if variable.get("native_type") != REFERENCE_TYPE or len(variable.get("curves") or []) != 1:
                            continue
                        if layer["start_seconds"] != 0:
                            continue                      # a layer placed later is refused for every control alike
                        now = current.get(variable["id"])
                        variable["reference"] = {"options": options, "current": now if type(now) is int else None, "keyed": bool(keyed.get(variable["id"]))}


def _plays_curve(var: dict) -> bool:
    """InputSource bit 0: 3 on a keyed control of LightAct's own, 1 on a keyed parameter of a Notch block."""
    source = var.get("InputSource")
    return type(source) is int and source >= 0 and bool(source & 1)


def _layer_of(catalog: dict, layer_id: int):
    for group in catalog["groups"]:
        for timeline in group["timelines"]:
            for track in timeline["tracks"]:
                for layer in track["layers"]:
                    if layer["id"] == layer_id:
                        return group, timeline, track, layer
    return None


def apply(project: dict, references: list, *, project_sha256: str) -> tuple[dict, list[dict]]:
    """Validate every reference curve, then write them into a copy. Returns (updated project, changes)."""
    if not isinstance(references, list) or not all(isinstance(r, dict) for r in references):
        raise ExportError("INVALID_REQUEST", "references must be a list of reference curves.")
    if not references:
        return project, []
    catalog = adapter.inspect_project(project, project_sha256=project_sha256)
    options = {o["id"]: o for o in reference_options(project)}
    seen: set[int] = set()
    planned = []
    for ref in references:
        extra = set(ref) - {"name", "kind", "layer_id", "variable_id", "curve_id", "duration_seconds", "keys", "range"}
        enum = ref.get("kind") == "enum"
        if ref.get("kind") not in (None, "object", "enum"):
            raise ExportError("INVALID_REQUEST", f"Unknown kind of reference curve: {ref.get('kind')!r}")
        if extra:
            raise ExportError("INVALID_REQUEST", f"Unknown field(s) in a reference curve: {', '.join(sorted(extra))}")
        name = str(ref.get("name") or ref.get("variable_id"))
        found = _layer_of(catalog, ref.get("layer_id"))
        if type(ref.get("layer_id")) is not int or not found:
            raise ExportError("AMBIGUOUS_DESTINATION", f"{name}: layer {ref.get('layer_id')} is not in this project.")
        layer = found[3]
        if layer["start_seconds"] != 0:
            raise ExportError("NONZERO_LAYER_START", f"{name}: layer {layer['id']} starts at {layer['start_seconds']} s. Nonzero layer start timing is not yet validated; no timing changes were made")
        duration = ref.get("duration_seconds")
        if not isinstance(duration, (int, float)) or isinstance(duration, bool) or duration != layer["runtime_duration_seconds"]:
            raise ExportError("DURATION_MISMATCH", f"{name}: the duration must equal the layer's runtime_duration_seconds ({layer['runtime_duration_seconds']}); resizing is not automatic")
        variable = next((v for v in layer["variables"] if v["id"] == ref.get("variable_id")), None)
        if not variable:
            raise ExportError("AMBIGUOUS_DESTINATION", f"{name}: control {ref.get('variable_id')} is not on layer {layer['id']}.")
        if variable.get("native_type") not in ((ENUM_TYPE, SWITCH_TYPE) if enum else (REFERENCE_TYPE,)) or len(variable["curves"]) != 1 or variable["curves"][0]["id"] != ref.get("curve_id"):
            raise ExportError("UNSUPPORTED_NATIVE_TYPE", f"{name}: control {variable['name']} is not {'a numbered-choice' if enum else 'a reference'} control with the one curve {ref.get('curve_id')}.")
        if variable["id"] in seen:
            raise ExportError("DUPLICATE_DESTINATION", f"{variable['name']} ({variable['id']}) is written twice in this export.")
        seen.add(variable["id"])
        keys = ref.get("keys")
        if not isinstance(keys, list) or not keys or len(keys) > MAX_REFERENCE_KEYS:
            raise ExportError("INVALID_KEYS", f"{name}: a reference curve needs 1 to {MAX_REFERENCE_KEYS} keys.")
        if ref.get("range") is not None and not enum:
            raise ExportError("INVALID_REQUEST", f"{name}: only a numbered choice takes a range.")
        if enum:
            span = _requested_range(name, ref.get("range"), project, variable)
            planned.append((name, layer, variable, _enum_keys(name, keys, duration, project, variable, span), variable["native_type"], span))
            continue
        native, last_x = [], -1.0
        for index, key in enumerate(keys):
            if not isinstance(key, list) or len(key) != 3 or any(isinstance(n, bool) or not isinstance(n, (int, float)) for n in key):
                raise ExportError("INVALID_KEYS", f"{name}: key {index} must be [seconds, object id, editor height].")
            seconds, object_id, height = key
            if type(object_id) is not int or object_id not in options:
                raise ExportError("AMBIGUOUS_DESTINATION", f"{name}: key {index} points at {object_id}, which is not an object this project uses as a mapping.")
            if not (0 <= seconds < duration) or not (0 <= height <= 1) or (index == 0 and seconds != 0):
                raise ExportError("INVALID_KEYS", f"{name}: key {index} is outside the layer, or the first key is not at 0.")
            x = serialize_coordinate(seconds / duration)
            if not (x > last_x) or not (x < 1):
                raise ExportError("TIME_QUANTIZATION_COLLISION", f"{name}: two switches land on the same native time ({seconds:.6f} s).")
            last_x = x
            # as LightAct wrote them: hold on the first key, its default for an added key on the others
            native.append([x, serialize_coordinate(height), object_id, 2 if index == 0 else 1])
        native.append(list(END_KEY))
        planned.append((name, layer, variable, native, REFERENCE_TYPE, None))

    updated = copy.deepcopy(project)
    by_id = {obj["LAId"]: obj for obj in adapter._objects(updated) if type(obj.get("LAId")) is int and ("VariableCurve" in obj or "Keys" in obj)}
    changes = []
    for name, layer, variable, native, native_type, span in planned:
        var, curve = by_id.get(variable["id"]), by_id.get(variable["curves"][0]["id"])
        if not var or not curve or var.get("Type") != native_type or curve.get("Type") != native_type or "Keys" not in curve:
            raise ExportError("UNSUPPORTED_NATIVE_TYPE", f"{name}: the control or its curve is not stored the way this kind of curve was measured.")
        # "plays its curve" is bit 0: 2 -> 3 on a control of LightAct's own, 0 -> 1 on a Notch parameter, as LightAct itself wrote them
        source = var.get("InputSource")
        var["InputSource"] = (source | 1) if type(source) is int and 0 <= source <= 3 else 3
        curve["Keys"] = native
        change = {"parameter": name, "component": "reference", "variable_id": variable["id"], "curve_id": curve["LAId"],
                  "layer_id": layer["id"], "duration_seconds": layer["runtime_duration_seconds"], "kind": "reference" if native_type == REFERENCE_TYPE else "enum"}
        if span is not None:
            # the range a rangeless whole number is given: exactly what LightAct changed when its user typed a Min and a
            # Max by hand - the variable's own SrcData.Min / Max, as one-item integer lists; the Play Notch pin keeps its own
            src = (var.get("Data") or {}).get("SrcData")
            if not isinstance(src, dict) or not isinstance(src.get("Min"), list) or not isinstance(src.get("Max"), list):
                raise ExportError("UNSUPPORTED_NATIVE_TYPE", f"{name}: the control does not store a range the way it was measured.")
            src["Min"], src["Max"] = [span[0]], [span[1]]
            change["range"] = [span[0], span[1]]
        changes.append(change)
    return updated, changes


def _requested_range(name: str, requested, project: dict, variable: dict):
    """A range the export asks to SET on a whole number that has none (a Notch block's parameter: LightAct makes it
    rangeless, the block says 0..3). Taken only where the control has no usable range of its own - one its user set
    in LightAct is never replaced - and only when the control's saved value lies inside it."""
    if requested is None:
        return None
    if (not isinstance(requested, list) or len(requested) != 2 or any(type(n) is not int for n in requested)
            or not (1 <= requested[1] - requested[0] <= MAX_ENUM_OPTIONS - 1)):
        raise ExportError("INVALID_REQUEST", f"{name}: a range is two whole numbers, 2 to {MAX_ENUM_OPTIONS} entries apart.")
    var = next((v for v in _enum_variables(project) if v["LAId"] == variable["id"]), None)
    if var is None:
        raise ExportError("UNSUPPORTED_NATIVE_TYPE", f"{name}: control {variable['name']} is not a whole number.")
    own = enum_range(var)
    if own is None and is_menu(var):
        raise ExportError("UNSUPPORTED_NATIVE_TYPE", f"{name}: {variable['name']} is a menu; its entries are its names, not a range.")
    if own is not None:
        if list(own) != requested:
            raise ExportError("AMBIGUOUS_DESTINATION", f"{name}: {variable['name']} has the range {own[0]} to {own[1]} in LightAct; it is not replaced by {requested[0]} to {requested[1]}. Refresh the project.")
        return None                                            # it already has this range: nothing to set
    value = ((var.get("Data") or {}).get("SrcData") or {}).get("Value")
    if type(value) is int and not (requested[0] <= value <= requested[1]):
        raise ExportError("AMBIGUOUS_DESTINATION", f"{name}: {variable['name']} is {value} now, outside {requested[0]} to {requested[1]} - the block's range is not this control's.")
    return requested[0], requested[1]


def _enum_keys(name: str, keys: list, duration: float, project: dict, variable: dict, requested=None) -> list[list]:
    """[[seconds, index], ...] -> native tuples: flat stretches, each switch as two keys ENUM_GAP apart."""
    var = next((v for v in _enum_variables(project) if v["LAId"] == variable["id"]), None)
    span = requested or (enum_range(var) if var else None)
    if not span:
        raise ExportError("UNSUPPORTED_NATIVE_TYPE", f"{name}: control {variable['name']} is not a numbered choice with a range of 2 to {MAX_ENUM_OPTIONS} entries.")
    low, high = span
    # a menu counts its names, every other choice is a share of its range (the docstring has both measurements)
    whole = high - low + 1 if is_menu(var) else high - low
    height = lambda index: serialize_coordinate((index - low) / whole)
    native, last_x, last_y = [], -1.0, None
    for index, key in enumerate(keys):
        if not isinstance(key, list) or len(key) != 2 or any(isinstance(n, bool) or not isinstance(n, (int, float)) for n in key):
            raise ExportError("INVALID_KEYS", f"{name}: key {index} must be [seconds, entry number].")
        seconds, entry = key
        if type(entry) is not int or not (low <= entry <= high):
            raise ExportError("AMBIGUOUS_DESTINATION", f"{name}: key {index} asks for entry {entry}; {variable['name']} has {low} to {high}.")
        if not (0 <= seconds < duration) or (index == 0 and seconds != 0):
            raise ExportError("INVALID_KEYS", f"{name}: key {index} is outside the layer, or the first key is not at 0.")
        x, y = serialize_coordinate(seconds / duration), height(entry)
        if index == 0:
            native.append([x, y, SENTINEL, 2])
        else:
            before = serialize_coordinate(x - ENUM_GAP)
            if not (before > last_x) or not (x > before) or not (x < 1):
                raise ExportError("TIME_QUANTIZATION_COLLISION", f"{name}: two switches land too close on the native time grid ({seconds:.6f} s).")
            native.append([before, last_y, SENTINEL, 1])        # the old value, pinned just before the switch
            native.append([x, y, SENTINEL, 1])
        last_x, last_y = x, y
    native.append([1.0, last_y, SENTINEL, 2])                 # flat to the end: the last value, not LightAct's default 0.5
    return native
