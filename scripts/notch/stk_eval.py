"""StruKture's keyframe evaluator (strukture.eval.3), ported from frontend/src/engine/parameterEvaluation.ts and
tempoMap.ts so a bake reproduces what StruKture itself plays.

- A lane is [[beat, value 0-1, mode?], ...]. A segment takes its LEFT key's mode; a key whose mode is falsy in
  JavaScript (none, null, false, 0, "") takes the lane default (smooth unless the lane says linear). Before the first
  key the first value holds, after the last the last.
- The mode grammar [0.41.0] is the JS engine's to the bit (the block between the "mode grammar" markers below, kept
  identical in touchdesigner/Struks_TD_kit/kit/stk_core.py and scripts/unreal_bridge_fake.py): the five names, a
  bend:<tau> whose tau JavaScript's Number() reads as finite (blanks trimmed, 0x / 0b / 0o integers, never "1_0" or
  "inf"), an ease:<s0>,<s1> of two plain decimals; anything else plays linear. scripts/notch/eval3_conformance.json,
  written by the JS engine itself, holds its answers; tests/test_kit.py's ConformanceTests check this file against it.
- sampleKeys picks the first key with b <= key beat, so a key's own beat belongs to the segment that ENDS there:
  a stepped segment still shows its left value on the next key's beat, and a cut (two keys on one beat) shows the
  arriving value on the beat and the leaving value right after it.
- Every non-stepped mode is a cubic Hermite in segment progress u with end slopes (s0, s1) as shares of the chord:
  linear (1,1), smooth (0,0), easein (0,3), easeout (3,0), bend tau>0 (1+2tau, 1-tau), tau<0 (1+tau, 1-2tau),
  ease:<s0>,<s1> (clamped to 0..3). That is what lets the baker write each segment as ONE exact Notch Bezier key.
- Beats are song seconds / beatDur, or the tempo map's piecewise BPM ranges.
"""
from __future__ import annotations

import math
import re

# ---- strukture.eval.3 mode grammar (begin) -----------------------------------------------------------------------
# Kept identical in scripts/notch/stk_eval.py, touchdesigner/Struks_TD_kit/kit/stk_core.py and
# scripts/unreal_bridge_fake.py (scripts/notch/tests/test_kit.py compares the three). It is the JS engine's grammar
# (frontend/src/engine/parameterEvaluation.ts) to the bit; docs/UNREAL_BRIDGE_PROTOCOL.md "Evaluating a lane" states it.
MIN_SEGMENT_BEATS = 1e-6
BEND_MIN = 5e-4
EASE_MAX = 3.0
NAMED_MODES = ("linear", "smooth", "stepped", "easein", "easeout")
# what JavaScript's Number() trims: WhiteSpace and LineTerminator (ECMA-262 StrWhiteSpaceChar), 25 code points
JS_WHITESPACE = ("\t\n\v\f\r              "
                 "    　﻿")
# a plain ASCII decimal: JavaScript's StrDecimalLiteral without Infinity, and the engine's EASE_HALF (matched whole)
_JS_DECIMAL = re.compile(r"[+-]?(?:[0-9]+\.?[0-9]*|\.[0-9]+)(?:[eE][+-]?[0-9]+)?")
_JS_INFINITY = re.compile(r"[+-]?Infinity")
_JS_RADIX = {"x": (re.compile(r"[0-9a-fA-F]+"), 16), "b": (re.compile(r"[01]+"), 2), "o": (re.compile(r"[0-7]+"), 8)}


def js_truthy(x) -> bool:
    """JavaScript's truthiness of a JSON value: null, false, 0 and "" are false; every other value, [] and {} included, is true."""
    if x is None or x is False:
        return False
    if x is True:
        return True
    if isinstance(x, (int, float)):
        return not (x == 0 or x != x)
    if isinstance(x, str):
        return x != ""
    return True


def js_number(text: str) -> float:
    """JavaScript's Number(text): blanks trimmed, "" is 0, an ASCII decimal, [+-]Infinity, 0x / 0b / 0o integers (no sign),
    anything else NaN. Never float() alone: it takes "1_0", "inf" and Unicode digits, and refuses a BOM."""
    s = text.strip(JS_WHITESPACE)
    if s == "":
        return 0.0
    if _JS_DECIMAL.fullmatch(s):
        return float(s)
    if _JS_INFINITY.fullmatch(s):
        return -math.inf if s[0] == "-" else math.inf
    if len(s) > 2 and s[0] == "0" and s[1] in "xXbBoO":
        digits, base = _JS_RADIX[s[1].lower()]
        if digits.fullmatch(s[2:]):
            try:
                return float(int(s[2:], base))
            except OverflowError:
                return math.inf
    return math.nan


def lane_mode(mode, smooth=True):
    """The mode a segment plays by: its key's own when that is truthy, else the lane default (smooth unless the lane says not)."""
    return mode if js_truthy(mode) else ("smooth" if smooth is not False else "linear")


def bend_tau(mode) -> float:
    """bendTau: the curvature of bend:<tau> clamped to -1..1; NaN for any other mode, a non-finite tau or one under BEND_MIN."""
    if not isinstance(mode, str) or not mode.startswith("bend:"):
        return math.nan
    tau = js_number(mode[5:])
    if not math.isfinite(tau):
        return math.nan
    t = max(-1.0, min(1.0, tau))
    return math.nan if abs(t) < BEND_MIN else t


def ease_slopes(mode):
    """easeSlopes: (s0, s1) of ease:<s0>,<s1>, each half an ASCII decimal, clamped to 0..EASE_MAX; None for anything else."""
    if not isinstance(mode, str) or not mode.startswith("ease:"):
        return None
    parts = mode[5:].split(",")
    if len(parts) != 2 or not _JS_DECIMAL.fullmatch(parts[0]) or not _JS_DECIMAL.fullmatch(parts[1]):
        return None
    return max(0.0, min(EASE_MAX, float(parts[0]))), max(0.0, min(EASE_MAX, float(parts[1])))


def segment_kind(mode, smooth=True) -> str:
    """'linear' | 'smooth' | 'stepped' | 'easein' | 'easeout' | 'bend' | 'ease': what the segment a key starts plays as."""
    m = lane_mode(mode, smooth)
    if isinstance(m, str) and m in NAMED_MODES:
        return m
    if not math.isnan(bend_tau(m)):
        return "bend"
    if ease_slopes(m) is not None:
        return "ease"
    return "linear"
# ---- strukture.eval.3 mode grammar (end) -------------------------------------------------------------------------


def slopes_of(mode, smooth: bool = True) -> tuple[float, float] | None:
    """End slopes (s0, s1) of a segment's Hermite, as shares of its chord; None for stepped (a hold)."""
    m = lane_mode(mode, smooth)
    kind = segment_kind(m, smooth)
    if kind == "stepped":
        return None
    if kind == "linear":
        return 1.0, 1.0
    if kind == "smooth":
        return 0.0, 0.0
    if kind == "easein":
        return 0.0, 3.0
    if kind == "easeout":
        return 3.0, 0.0
    if kind == "bend":
        tau = bend_tau(m)
        return (1 + 2 * tau, 1 - tau) if tau > 0 else (1 + tau, 1 - 2 * tau)
    return ease_slopes(m)


def ease_unit(kind: str, u: float, mode=None) -> float:
    """Progress 0..1 at u, with StruKture's own expression per kind (bit-for-bit where it has one)."""
    if kind == "smooth":
        return u * u * (3 - 2 * u)
    if kind == "easein":
        return u * u * u
    if kind == "easeout":
        return 1 - (1 - u) ** 3
    if kind == "bend":
        tau = bend_tau(mode)
        return (1 - tau) * u + tau * (1 - (1 - u) ** 3) if tau > 0 else (1 + tau) * u - tau * (u * u * u)
    if kind == "ease":
        s0, s1 = ease_slopes(mode)
        return u * u * (3 - 2 * u) + s0 * (u * (1 - u) * (1 - u)) + s1 * (u * u * (u - 1))
    return u  # linear, stepped


def hermite(u: float, s0: float, s1: float) -> float:
    return u * u * (3 - 2 * u) + s0 * u * (1 - u) * (1 - u) + s1 * u * u * (u - 1)


def hermite_slope(u: float, s0: float, s1: float) -> float:
    """d/du of hermite()."""
    return 6 * u - 6 * u * u + s0 * (1 - 4 * u + 3 * u * u) + s1 * (3 * u * u - 2 * u)


def segment_value(k0, k1, b: float, smooth: bool = True) -> float:
    """segmentValueAt: the segment k0 -> k1 at beat b (no guard: the caller knows k0 <= b <= k1, or wants the formula)."""
    b0, v0 = k0[0], k0[1]
    mode = lane_mode(k0[2] if len(k0) > 2 else None, smooth)
    kind = segment_kind(mode, smooth)
    if kind == "stepped":
        return v0
    b1, v1 = k1[0], k1[1]
    t = (b - b0) / max(MIN_SEGMENT_BEATS, b1 - b0)
    return v0 + (v1 - v0) * ease_unit(kind, t, mode)


def sample_keys(keys, b: float, smooth: bool = True) -> float:
    """StruKture's sampleKeysSorted: the lane's value at beat b, for keys SORTED by beat (a binary search); a lane in any
    order needs sample_keys_scan."""
    if not keys:
        return 0.0
    if b <= keys[0][0]:
        return keys[0][1]
    lo, hi = 1, len(keys) - 1
    if not b <= keys[hi][0]:
        return keys[-1][1]
    while lo < hi:
        mid = (lo + hi) // 2
        if b <= keys[mid][0]:
            hi = mid
        else:
            lo = mid + 1
    return segment_value(keys[lo - 1], keys[lo], b, smooth)


def sample_keys_scan(keys, b: float, smooth: bool = True) -> float:
    """StruKture's sampleKeys, the reference: no keys 0; b <= the first key's beat its value; else the first i >= 1 with
    b <= keys[i]'s beat plays segment(keys[i-1], keys[i]); none (or b NaN) the last value. Right for keys in any order."""
    if not keys:
        return 0.0
    if b <= keys[0][0]:
        return keys[0][1]
    for i in range(1, len(keys)):
        if b <= keys[i][0]:
            return segment_value(keys[i - 1], keys[i], b, smooth)
    return keys[-1][1]


def mood_key_of(lane) -> str:
    """moodKeyOf: a lane's pinned moodKey when it has one, else name:<its name trimmed, lower case>, else id:<its id>."""
    pinned = lane.get("moodKey")
    if js_truthy(pinned):
        return pinned
    n = str(lane.get("name") or "").strip(JS_WHITESPACE).lower()
    return "name:" + n if n else "id:" + str(lane.get("id"))


def _clamp01(v: float) -> float:
    return max(0.0, min(1.0, v))


def apply_moods(key: str, v: float, moods) -> float:
    """applyMoods: one sampled value reshaped by every mood with weight > 0 that has a row for `key`, in stack order."""
    out = v
    for m in moods or []:
        w = m.get("weight")
        if w is None or w <= 0:
            continue
        mod = (m.get("mods") or {}).get(key)
        if not js_truthy(mod):
            continue
        base = 1 - out if js_truthy(mod.get("invert")) else out
        target = _clamp01(base * mod.get("gain") + mod.get("offset"))
        out = out + (target - out) * _clamp01(w)
    return out


class Timing:
    """A song's beat clock: beatDur, or a tempo map of {start seconds, bpm} ranges (start of the first = 0)."""

    def __init__(self, beat_dur: float, tempo_map=None) -> None:
        self.beat_dur = float(beat_dur)
        self.tempo_map = sorted(({"start": float(r["start"]), "bpm": float(r["bpm"])} for r in (tempo_map or [])),
                                key=lambda r: r["start"])

    @classmethod
    def from_song(cls, song: dict) -> "Timing":
        bd = song.get("beatDur")
        if not bd:
            bpm = song.get("bpmExact") or song.get("bpm")
            bd = 60.0 / float(bpm)
        return cls(bd, song.get("tempoMap"))

    def beat(self, seconds: float) -> float:
        m = self.tempo_map
        if not m:
            return seconds / self.beat_dur
        beat = 0.0
        for i, r in enumerate(m):
            end = m[i + 1]["start"] if i + 1 < len(m) else math.inf
            if seconds < end:
                return beat + (seconds - r["start"]) * r["bpm"] / 60.0
            beat += (end - r["start"]) * r["bpm"] / 60.0
        return beat

    def seconds(self, beat: float) -> float:
        m = self.tempo_map
        if not m:
            return beat * self.beat_dur
        base = 0.0
        for i, r in enumerate(m):
            nxt = m[i + 1]["start"] if i + 1 < len(m) else math.inf
            span = (nxt - r["start"]) * r["bpm"] / 60.0
            if beat < base + span:
                return r["start"] + (beat - base) * 60.0 / r["bpm"]
            base += span
        return 0.0

    def boundaries(self, t0: float, t1: float) -> list[float]:
        """Tempo-range starts strictly inside (t0, t1), in seconds."""
        return [r["start"] for r in self.tempo_map if t0 < r["start"] < t1]

    def bpm_at(self, seconds: float) -> float:
        if not self.tempo_map:
            return 60.0 / self.beat_dur
        bpm = self.tempo_map[0]["bpm"]
        for r in self.tempo_map:
            if r["start"] <= seconds:
                bpm = r["bpm"]
        return bpm


def lane_value_at(keys, timing: Timing, seconds: float, smooth: bool = True) -> float:
    return sample_keys(keys, timing.beat(seconds), smooth)


def track_value_at(track, timing: Timing, moods, seconds: float, constant=None) -> float:
    """evaluateScalar: a lane's output at `seconds` of song time - its keys sampled on the beat clock (a keyless lane plays
    `constant`, 0 when it has none), reshaped by the moods. `track` is {id, name, moodKey?, smooth, keys}."""
    keys = track.get("keys") or []
    if keys:
        base = sample_keys_scan(keys, timing.beat(seconds), track.get("smooth", True))
    else:
        base = constant if constant is not None else 0.0
    return apply_moods(mood_key_of(track), base, moods)
