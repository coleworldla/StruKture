"""Bake normalized StruKture export2tuple curves into native linear key tuples.

This module produces a manifest, not a LightAct project or invented Notch
connections.  Tuple order and linear mode are the measured LightAct 4.16 format:
``[normalized_time, normalized_value, 4294967294, outgoing_mode]``.

The error bound covers piecewise-linear evaluation of serialized coordinates,
not undocumented rounding inside LightAct's evaluator.  Source checkpoints are
retained as provenance; their native coordinates necessarily have float32 error.
"""

from __future__ import annotations

import argparse
import bisect
import json
import math
import struct
from collections.abc import Mapping, Sequence
from pathlib import Path
from typing import Any


SENTINEL = 4294967294
DEFAULT_DURATION_SECONDS = 109.565
DEFAULT_BEATS_PER_SECOND = 3.0
DEFAULT_TOLERANCE = 1e-4
SERIALIZATION = "float32_then_8_decimal_then_float32"


def _number(value: Any, label: str) -> float:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise ValueError(f"{label} must be a finite number")
    try:
        number = float(value)
    except OverflowError as exc:
        raise ValueError(f"{label} must be a finite number") from exc
    if not math.isfinite(number):
        raise ValueError(f"{label} must be a finite number")
    return number


def _positive(value: Any, label: str) -> float:
    result = _number(value, label)
    if result <= 0:
        raise ValueError(f"{label} must be positive")
    return result


def _validate_track(keys: Any, name: str) -> list[tuple[float, float]]:
    if not isinstance(keys, (list, tuple)) or not keys:
        raise ValueError(f"track {name!r} must contain at least one key")
    validated = []
    previous = -math.inf
    for index, key in enumerate(keys):
        label = f"track {name!r} key {index}"
        if not isinstance(key, (list, tuple)) or len(key) != 2:
            raise ValueError(f"{label} must be [beat, normalized_value]")
        beat = _number(key[0], f"{label} beat")
        value = _number(key[1], f"{label} value")
        if beat < 0 or beat <= previous:
            raise ValueError(f"{label} beats must be nonnegative and strictly increasing")
        if not 0 <= value <= 1:
            raise ValueError(f"{label} value must be normalized to [0, 1]")
        validated.append((beat, value))
        previous = beat
    return validated


def validate_export(payload: Any) -> dict[str, list[tuple[float, float]]]:
    """Validate export2tuple's ``{track_name: [[beat, value], ...]}`` shape.

    Duplicate timestamps are rejected rather than silently merged.  Equal values
    at different timestamps are preserved because they define holds and ramps.
    """
    if not isinstance(payload, Mapping) or not payload:
        raise ValueError("export must be a nonempty object of named tracks")
    result = {}
    for name, keys in payload.items():
        if not isinstance(name, str) or not name.strip():
            raise ValueError("track names must be nonempty strings")
        result[name] = _validate_track(keys, name)
    return result


def _unique_pairs(pairs: list[tuple[str, Any]]) -> dict[str, Any]:
    result = {}
    for name, value in pairs:
        if name in result:
            raise ValueError(f"duplicate JSON member {name!r}")
        result[name] = value
    return result


def load_export(path: str | Path) -> dict[str, list[tuple[float, float]]]:
    """Read and validate an export without executing its accompanying scripts."""
    with Path(path).open(encoding="utf-8-sig") as handle:
        return validate_export(json.load(handle, object_pairs_hook=_unique_pairs))


def float32(value: float) -> float:
    """Return the IEEE-754 binary32 value, rejecting overflow."""
    try:
        result = struct.unpack("<f", struct.pack("<f", value))[0]
    except (OverflowError, struct.error) as exc:
        raise ValueError("value cannot be represented as float32") from exc
    if not math.isfinite(result):
        raise ValueError("value cannot be represented as finite float32")
    return result


def serialize_coordinate(value: float) -> float:
    """Model the measured float32 / eight-decimal native coordinate round trip."""
    return float32(float(format(float32(value), ".8f")))


def smoothstep(u: float) -> float:
    return u * u * (3.0 - 2.0 * u)


def smoothstep_chord_error(a: float, b: float, value_delta: float = 1.0) -> float:
    """Exact maximum cubic-to-chord error on a subinterval of smoothstep.

    Both derivative roots are considered.  Testing only the midpoint misses the
    entire error on [0, 1], where the cubic and chord both equal 0.5 at the center.
    The factored remainder avoids cancellation on small intervals.
    """
    a = _number(a, "a")
    b = _number(b, "b")
    delta = _number(value_delta, "value_delta")
    if not 0 <= a < b <= 1:
        raise ValueError("smoothstep interval must satisfy 0 <= a < b <= 1")
    slope = 3 * (a + b) - 2 * (a * a + a * b + b * b)
    root = math.sqrt(max(0.0, 1 - 2 * slope / 3))
    candidates = ((1 - root) / 2, (1 + root) / 2)
    return abs(delta) * max(
        (abs((u - a) * (u - b) * (3 - 2 * (u + a + b)))
         for u in candidates if a < u < b),
        default=0.0,
    )


class _SourceTrack:
    def __init__(self, keys: Sequence[tuple[float, float]], bps: float, smooth: bool):
        self.times = [beat / bps for beat, _ in keys]
        self.values = [value for _, value in keys]
        self.smooth = smooth

    def evaluate(self, time: float) -> float:
        index = bisect.bisect_right(self.times, time) - 1
        if index < 0:
            return self.values[0]
        if index >= len(self.times) - 1:
            return self.values[-1]
        u = (time - self.times[index]) / (self.times[index + 1] - self.times[index])
        weight = smoothstep(u) if self.smooth else u
        return self.values[index] + (self.values[index + 1] - self.values[index]) * weight

    def chord_error(self, t0: float, y0: float, t1: float, y1: float) -> float:
        """Maximum source-minus-line error, including crossed source boundaries."""
        slope = (y1 - y0) / (t1 - t0)
        first = bisect.bisect_right(self.times, t0)
        last = bisect.bisect_left(self.times, t1)
        cuts = [t0, *self.times[first:last], t1]
        maximum = 0.0
        for left, right in zip(cuts, cuts[1:]):
            candidates = [left, right]
            index = bisect.bisect_right(self.times, (left + right) / 2) - 1
            if self.smooth and 0 <= index < len(self.times) - 1:
                start = self.times[index]
                span = self.times[index + 1] - start
                delta = self.values[index + 1] - self.values[index]
                if delta:
                    discriminant = 1 - 2 * slope * span / (3 * delta)
                    if discriminant >= 0:
                        root = math.sqrt(discriminant)
                        for u in ((1 - root) / 2, (1 + root) / 2):
                            time = start + span * u
                            if left < time < right:
                                candidates.append(time)
            for time in candidates:
                line = y0 + slope * (time - t0)
                maximum = max(maximum, abs(self.evaluate(time) - line))
        return maximum


def _bake_track(
    keys: list[tuple[float, float]], *, bps: float, duration: float,
    tolerance: float, smooth: bool, quantize: bool, max_points: int,
) -> dict[str, Any]:
    source = _SourceTrack(keys, bps, smooth)
    if source.times[-1] > duration:
        raise ValueError("source key exceeds duration_seconds; truncation is not allowed")
    runtime_duration = float32(duration) if quantize else duration
    if runtime_duration <= 0:
        raise ValueError("duration_seconds underflows the native float32 format")
    coordinate = serialize_coordinate if quantize else float
    checkpoints = [coordinate(time / duration) for time in source.times]
    if any(left >= right for left, right in zip(checkpoints, checkpoints[1:])):
        raise ValueError("source checkpoints collide after native time serialization")
    seeds = sorted({0.0, 1.0, *checkpoints})
    if len(seeds) > max_points:
        raise ValueError("source checkpoints exceed max_points_per_track")
    values = {x: coordinate(source.evaluate(x * runtime_duration)) for x in seeds}
    if not quantize:
        # Preserve source values exactly even if x * duration rounds across a knot.
        values.update({x: value for x, (_, value) in zip(checkpoints, keys)})
    # Reserve ten percent for round-off outside this explicit serialization model.
    budget = tolerance * 0.9
    pending = list(reversed(list(zip(seeds, seeds[1:]))))
    accepted: list[tuple[float, float]] = []
    maximum = 0.0
    while pending:
        left, right = pending.pop()
        error = source.chord_error(
            left * runtime_duration, values[left], right * runtime_duration, values[right]
        )
        if error <= budget:
            accepted.append((left, values[left]))
            maximum = max(maximum, error)
            continue
        middle = coordinate((left + right) / 2)
        if not left < middle < right:
            raise ValueError("requested tolerance is below native coordinate precision")
        if len(values) >= max_points:
            raise ValueError("adaptive subdivision exceeds max_points_per_track")
        values[middle] = coordinate(source.evaluate(middle * runtime_duration))
        pending.append((middle, right))
        pending.append((left, middle))
    accepted.append((1.0, values[1.0]))
    indexes = {x: index for index, (x, _) in enumerate(accepted)}
    checkpoint_indexes = [indexes[x] for x in checkpoints]
    native_keys = [[x, y, SENTINEL, 1] for x, y in accepted]
    native_keys[-1][3] = 0
    return {
        "Keys": native_keys,
        "source_keys": [list(key) for key in keys],
        "checkpoint_indices": checkpoint_indexes,
        "source_key_count": len(keys),
        "native_key_count": len(native_keys),
        "max_analytic_error": maximum,
        "max_checkpoint_time_error_seconds": max(
            abs(x * runtime_duration - time) for x, time in zip(checkpoints, source.times)
        ),
        "max_checkpoint_value_error": max(
            abs(native_keys[index][1] - value)
            for index, (_, value) in zip(checkpoint_indexes, keys)
        ),
    }


def bake_export(
    payload: Any, *, beats_per_second: float = DEFAULT_BEATS_PER_SECOND,
    duration_seconds: float = DEFAULT_DURATION_SECONDS,
    tolerance: float = DEFAULT_TOLERANCE, smooth: bool = True,
    quantize: bool = True, max_points_per_track: int = 1_000_000,
) -> dict[str, Any]:
    """Bake an export to a manifest whose ``tracks[name]['Keys']`` are native keys.

    ``smooth=True`` is explicit because export2tuple omits interpolation flags;
    the FATHOM source project was independently confirmed to use smoothstep.
    ``quantize=False`` retains original float64 key times/values exactly and is
    useful for inspection, but does not model LightAct's saved coordinates.
    Values remain source-normalized: target Notch bounds/connections are outside
    this converter's scope.  No source key is removed, even on constant segments.
    """
    tracks = validate_export(payload)
    bps = _positive(beats_per_second, "beats_per_second")
    duration = _positive(duration_seconds, "duration_seconds")
    tolerance = _positive(tolerance, "tolerance")
    if type(smooth) is not bool or type(quantize) is not bool:
        raise ValueError("smooth and quantize must be booleans")
    if type(max_points_per_track) is not int or max_points_per_track < 2:
        raise ValueError("max_points_per_track must be an integer >= 2")
    converted = {}
    for name, keys in tracks.items():
        try:
            converted[name] = _bake_track(
                keys, bps=bps, duration=duration, tolerance=tolerance, smooth=smooth,
                quantize=quantize, max_points=max_points_per_track,
            )
        except ValueError as exc:
            raise ValueError(f"track {name!r}: {exc}") from exc
    return {
        "schema": "lightact.strukture-native-curves.v1",
        "beats_per_second": bps,
        "duration_seconds": duration,
        "serialized_duration_seconds": float32(duration) if quantize else duration,
        "source_interpolation": "smoothstep" if smooth else "linear",
        "native_interpolation": "piecewise_linear",
        "serialization": SERIALIZATION if quantize else "float64",
        "tolerance": tolerance,
        "approximation_budget": tolerance * 0.9,
        "error_model": "analytic source minus linear evaluation of serialized coordinates",
        "track_count": len(converted),
        "source_key_count": sum(track["source_key_count"] for track in converted.values()),
        "native_key_count": sum(track["native_key_count"] for track in converted.values()),
        "max_analytic_error": max(track["max_analytic_error"] for track in converted.values()),
        "tracks": converted,
    }


def audit_native_track(
    source_keys: Any, native_keys: Sequence[Sequence[float | int]], *,
    beats_per_second: float = DEFAULT_BEATS_PER_SECOND,
    duration_seconds: float = DEFAULT_DURATION_SECONDS,
    smooth: bool = True, quantize: bool = True,
) -> float:
    """Independently scan every native chord against the original source curve."""
    keys = _validate_track(source_keys, "audit")
    bps = _positive(beats_per_second, "beats_per_second")
    duration = _positive(duration_seconds, "duration_seconds")
    runtime_duration = float32(duration) if quantize else duration
    if runtime_duration <= 0 or len(native_keys) < 2:
        raise ValueError("audit needs positive native duration and at least two keys")
    if type(smooth) is not bool or type(quantize) is not bool:
        raise ValueError("smooth and quantize must be booleans")
    previous = -math.inf
    validated = []
    for index, key in enumerate(native_keys):
        if len(key) != 4 or key[2] != SENTINEL or key[3] != (0 if index == len(native_keys) - 1 else 1):
            raise ValueError("unexpected native tuple, sentinel, or outgoing mode")
        x = _number(key[0], "native x")
        y = _number(key[1], "native y")
        if not 0 <= x <= 1 or not 0 <= y <= 1 or x <= previous:
            raise ValueError("native coordinates must be ordered and normalized")
        validated.append((x, y))
        previous = x
    if validated[0][0] != 0 or validated[-1][0] != 1:
        raise ValueError("native keys must span the whole layer")
    source = _SourceTrack(keys, bps, smooth)
    if source.times[-1] > duration:
        raise ValueError("source key exceeds duration_seconds")
    return max(
        source.chord_error(x0 * runtime_duration, y0, x1 * runtime_duration, y1)
        for (x0, y0), (x1, y1) in zip(validated, validated[1:])
    )


def native_saved_keys(
    keys: Sequence[Sequence[float | int]],
) -> list[list[float | int]]:
    """Copy keys through one measured LightAct 4.16 native Save operation.

    Native Save truncates float32 coordinates to eight decimal places. This
    differs from the initial import serializer and can shift steep ramps.
    The transform was verified for normalized nonnegative coordinates; it does
    not model undocumented evaluator arithmetic or promise repeated-save
    stability. Sentinel and interpolation fields are copied unchanged.
    """
    saved = []
    for index, key in enumerate(keys):
        if not isinstance(key, (list, tuple)) or len(key) != 4:
            raise ValueError(f"native key {index} must contain four fields")
        result = list(key)
        for component in (0, 1):
            coordinate = float32(_number(key[component], "native coordinate"))
            result[component] = float32(math.trunc(coordinate * 1e8) / 1e8)
        saved.append(result)
    return saved


def audit_native_save(
    source_keys: Any, native_keys: Sequence[Sequence[float | int]],
    **auditargs: Any,
) -> float:
    """Audit source error after one modeled native Save, without editing keys."""
    return audit_native_track(source_keys, native_saved_keys(native_keys), **auditargs)


def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path)
    parser.add_argument("output", type=Path, help="new manifest file; existing files are not overwritten")
    parser.add_argument("--beats-per-second", type=float, default=DEFAULT_BEATS_PER_SECOND)
    parser.add_argument("--duration-seconds", type=float, default=DEFAULT_DURATION_SECONDS)
    parser.add_argument("--tolerance", type=float, default=DEFAULT_TOLERANCE)
    parser.add_argument("--linear-source", action="store_true")
    parser.add_argument("--float64", action="store_true", help="disable native coordinate serialization model")
    args = parser.parse_args(argv)
    try:
        manifest = bake_export(
            load_export(args.source), beats_per_second=args.beats_per_second,
            duration_seconds=args.duration_seconds, tolerance=args.tolerance,
            smooth=not args.linear_source, quantize=not args.float64,
        )
        encoded = json.dumps(manifest, indent=2, allow_nan=False) + "\n"
        with args.output.open("x", encoding="utf-8") as handle:
            handle.write(encoded)
    except (OSError, ValueError) as exc:
        parser.error(str(exc))
    print(json.dumps({key: manifest[key] for key in (
        "track_count", "source_key_count", "native_key_count", "max_analytic_error"
    )}))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
