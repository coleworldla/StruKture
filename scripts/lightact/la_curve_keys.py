"""KEYS FROM LIGHTACT [0.57.0]: a control's curve read back out of a saved LightAct project, so a lane can start from
what the show already plays. Read only - nothing here writes a project.

What a key is, as measured (tests/samples, the curve experiment of 2026-09-18, and the export's own writer):

    [x, y, 4294967294, mode]

  x     the share of the LAYER: 0 its start, 1 its end (a float32 in the file)
  y     the control's value as a share of its range, 0..1 (a float control's Normalize)
  4294967294  a constant on every key of a Float curve
  mode  the segment that LEAVES the key, as LightAct's curve editor names it: 1 Linear, 2 Stepped. LightAct writes 0 on
        the first and the last key of a curve it keys by hand (01_peak.la: [[0, .5, s, 0], [.341, .8, s, 1], [1, .5, s, 0]]),
        and the export writes the same; a straight line from a 0 key is what the export has always played.
        -2 was found on 15 of the 8,135 curves of five of Cole's shows (2026-11-05) - every one of them flat, so what it
        plays cannot be told from them.

The modes are passed on as numbers; the frontend (engine/lightactKeys.ts) says what each one becomes in a lane, in one
place. A control plays its curve only when bit 0 of its InputSource is set (3 on a control of LightAct's own, 1 on a
Notch parameter keyed by hand - la_reference.py); one that does not plays its saved value, whatever keys it holds.

Read: the controls a lane drives - a float control, a whole number with a long range, and each value of a colour or a
position by its own curve's id [0.71.0, la_controls.py]. A height is a share of the control's range in all of them, which
is what a lane holds. A Mapping, a Blend mode, a switch - no.
"""
from __future__ import annotations

import math

from la_transaction import layer_start_offset              # the one rule for a layer a hair off 0

SENTINEL = 4294967294
MEASURED_MODES = frozenset({-2, 0, 1, 2})
MAX_CONTROLS = 256


class KeysError(ValueError):
    """Why a control's keys cannot be read; `code` is one of the export's error codes."""

    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code = code


def _number(x) -> bool:
    return isinstance(x, (int, float)) and not isinstance(x, bool) and math.isfinite(x)


def plays_curve(var: dict) -> bool:
    """InputSource bit 0: LightAct plays the control's curve, not its saved value."""
    source = var.get("InputSource")
    return type(source) is int and source >= 0 and bool(source & 1)


def _float_curve(var: dict) -> dict | None:
    """The one curve of a float control, or None when the control is not one (a reference, an enum, a vector, a colour)."""
    import la_reference
    whole = var.get("Type") == 2 and la_reference.enum_range(var) is None and not la_reference.is_menu(var)      # a long range is a slider, a short one a choice
    if var.get("Type") != 1 and not whole:
        return None
    curves = (var.get("VariableCurve") or {}).get("Curves")
    if not isinstance(curves, list) or len(curves) != 1 or not isinstance(curves[0], dict) or curves[0].get("Type") != var["Type"]:
        return None
    return curves[0]


def _layout(keys) -> str | None:
    """None when every key has the measured layout, else what is wrong with the first one that has not."""
    if not isinstance(keys, list) or not keys:
        return "the curve holds no keys"
    last = -1.0
    for i, key in enumerate(keys):
        if not isinstance(key, list) or len(key) != 4:
            return f"key {i + 1} is not [time, value, {SENTINEL}, mode]"
        x, y, sentinel, mode = key
        if not _number(x) or not _number(y) or sentinel != SENTINEL or type(mode) is not int:
            return f"key {i + 1} is not [time, value, {SENTINEL}, mode]"
        if x < 0 or x > 1 or x < last:
            return f"key {i + 1}'s time {x} is not a share of the layer at or after the key before it"
        last = x
    return None


def summary(var: dict) -> dict | None:
    """What the catalog says about a control's keys: how many, whether LightAct plays them, whether they vary."""
    return summary_of(var, _float_curve(var))


def summary_of(var: dict, curve: dict | None) -> dict | None:
    """The same of one curve of a control: a value of a colour or a position [0.71.0]."""
    keys = curve.get("Keys") if curve else None
    if not curve or _layout(keys) is not None:
        return None
    first = keys[0][1]
    return {"keys": len(keys), "plays": plays_curve(var), "varies": any(k[1] != first for k in keys)}


def _variables(project: dict):
    for group in project.get("Groups") or []:
        for timeline in group.get("Timelines") or []:
            for layer in timeline.get("Layers") or []:
                for vgroup in (layer.get("Setup") or {}).get("Variables") or []:
                    for var in vgroup.get("Vars") or []:
                        if isinstance(var, dict) and type(var.get("LAId")) is int:
                            yield layer, var


def annotate_catalog(project: dict, catalog: dict) -> None:
    """Every float control of the catalog gets `lightact_keys`: {keys, plays, varies} - or null."""
    found = {var["LAId"]: summary(var) for _layer, var in _variables(project)}
    for group in catalog["groups"]:
        for timeline in group["timelines"]:
            for track in timeline["tracks"]:
                for layer in track["layers"]:
                    for variable in layer["variables"]:
                        variable["lightact_keys"] = found.get(variable["id"])


def read_keys(project: dict, variable_ids: list) -> list[dict]:
    """The keys of each control asked for, in the order asked: [[x, y, mode], ...] with what they need to be placed."""
    if not isinstance(variable_ids, list) or not variable_ids or len(variable_ids) > MAX_CONTROLS \
            or not all(type(i) is int for i in variable_ids):
        raise KeysError("INVALID_REQUEST", f"variable_ids must be a list of 1 to {MAX_CONTROLS} native control ids.")
    import la_controls
    where = {var["LAId"]: (layer, var) for layer, var in _variables(project)}
    out = []
    for variable_id in variable_ids:
        found = None if variable_id in where else la_controls.find(project, variable_id)
        if found:
            where[variable_id] = found[:2]
        if variable_id not in where:
            raise KeysError("STALE_PROJECT", f"Control {variable_id} is not in the project any more - read it again (REFRESH).")
        layer, var = where[variable_id]
        name = var.get("Name") or f"control {variable_id}"
        curve = found[2] if found else _float_curve(var)
        if curve is None:
            raise KeysError("UNSUPPORTED_NATIVE_TYPE", f"{name} is not a float control with one curve - its keys cannot become a lane.")
        if curve.get("Abs") is not True:
            raise KeysError("UNSUPPORTED_NATIVE_TYPE", f"{name}'s curve is not an absolute one (Abs) - only those were measured.")
        keys = curve.get("Keys")
        wrong = _layout(keys)
        if wrong:
            raise KeysError("INVALID_KEYS", f"{name}: {wrong}.")
        pos, size = layer.get("Pos"), layer.get("Size")
        start = pos[0] if isinstance(pos, list) and pos and _number(pos[0]) else None
        offset = layer_start_offset(start)                  # a layer a hair off 0 is taken as 0, as the export takes it
        if not _number(size) or size <= 0:
            raise KeysError("INVALID_KEYS", f"{name}: its layer has no length.")
        out.append({
            "variable_id": variable_id, "curve_id": curve.get("LAId"), "layer_id": layer.get("LAId"),
            "layer_start_seconds": 0.0 if offset is not None else start, "layer_seconds": float(size), "plays": plays_curve(var),
            "keys": [[float(k[0]), float(k[1]), k[3]] for k in keys],
            "unmeasured_modes": sorted({k[3] for k in keys if k[3] not in MEASURED_MODES}),
            **({"layer_start_offset_seconds": offset} if offset is not None else {}),
        })
    return out
