# SPDX-License-Identifier: MIT
"""StruKture Link's rules, with no Blender in them: how a lane plays at a moment (evaluator strukture.eval.3), the bridge
token and its challenge, lane names, and a lane's keys as exact Bezier keys. docs/UNREAL_BRIDGE_PROTOCOL.md and
docs/BLENDER_BRIDGE_PROTOCOL.md describe the wire; blender/tests/ holds this file to StruKture's own answers."""
from __future__ import annotations

import hashlib
import hmac
import json
import math
import re
import unicodedata

GT = "\u203a"          # the lane-name separator
TOKEN_ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"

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


# ---------------------------------------------------------------------------------------------- evaluating a lane
def segment_value(k0, k1, b: float, smooth=True) -> float:
    """segmentValueAt: the segment k0 -> k1 at beat b, in the engine's expressions and order."""
    b0, v0 = k0[0], k0[1]
    m = lane_mode(k0[2] if len(k0) > 2 else None, smooth)
    kind = segment_kind(m, smooth)
    if kind == "stepped":
        return v0
    b1, v1 = k1[0], k1[1]
    t = (b - b0) / max(MIN_SEGMENT_BEATS, b1 - b0)
    if kind == "smooth":
        t = t * t * (3 - 2 * t)
    elif kind == "easein":
        t = t * t * t
    elif kind == "easeout":
        t = 1 - (1 - t) ** 3
    elif kind == "bend":
        tau = bend_tau(m)
        t = (1 - tau) * t + tau * (1 - (1 - t) ** 3) if tau > 0 else (1 + tau) * t - tau * (t * t * t)
    elif kind == "ease":
        s0, s1 = ease_slopes(m)
        t = t * t * (3 - 2 * t) + s0 * (t * (1 - t) * (1 - t)) + s1 * (t * t * (t - 1))
    return v0 + (v1 - v0) * t


def sample_keys_scan(keys, b: float, smooth=True) -> float:
    """sampleKeys, the reference: right for keys in any order."""
    if not keys:
        return 0.0
    if b <= keys[0][0]:
        return keys[0][1]
    for i in range(1, len(keys)):
        if b <= keys[i][0]:
            return segment_value(keys[i - 1], keys[i], b, smooth)
    return keys[-1][1]


def sample_keys_sorted(keys, b: float, smooth=True) -> float:
    """sampleKeysSorted: the same answer for keys sorted by beat, by a binary search (a lane's `sorted` says when)."""
    if not keys:
        return 0.0
    n = len(keys)
    if b <= keys[0][0]:
        return keys[0][1]
    if not b <= keys[n - 1][0]:
        return keys[n - 1][1]
    lo, hi = 1, n - 1
    while lo < hi:
        mid = (lo + hi) // 2
        if b <= keys[mid][0]:
            hi = mid
        else:
            lo = mid + 1
    return segment_value(keys[lo - 1], keys[lo], b, smooth)


def beat_at(seconds: float, beat_dur: float, tempo_map=None) -> float:
    """Song seconds to lane beats: seconds / beatDur, or the tempo map's ranges {start, bpm}."""
    if not tempo_map:
        return seconds / beat_dur
    beat = 0.0
    for i, r in enumerate(tempo_map):
        end = tempo_map[i + 1]["start"] if i + 1 < len(tempo_map) else math.inf
        if seconds < end:
            return beat + (seconds - r["start"]) * r["bpm"] / 60
        beat += (end - r["start"]) * r["bpm"] / 60
    return beat


def mood_key_of(lane) -> str:
    """moodKeyOf: a lane's pinned moodKey, else name:<its name trimmed, lower case>, else id:<its id>."""
    pinned = lane.get("moodKey")
    if js_truthy(pinned):
        return pinned
    n = str(lane.get("name") or "").strip(JS_WHITESPACE).lower()
    return "name:" + n if n else "id:" + str(lane.get("id"))


def _clamp01(v: float) -> float:
    return max(0.0, min(1.0, v))


def apply_moods(key: str, v: float, moods) -> float:
    """applyMoods: every mood with weight > 0 that has a row for `key`, in stack order."""
    out = v
    for m in moods or []:
        w = m.get("weight")
        if not isinstance(w, (int, float)) or w <= 0:
            continue
        mod = (m.get("mods") or {}).get(key)
        if not isinstance(mod, dict):
            continue
        base = 1 - out if js_truthy(mod.get("invert")) else out
        target = _clamp01(base * float(mod.get("gain", 1)) + float(mod.get("offset", 0)))
        out = out + (target - out) * _clamp01(w)
    return out


def track_value_at(track, beat_dur: float, tempo_map, moods, seconds: float, constant=None) -> float:
    """evaluateScalar: a lane's keys at `seconds` (a keyless lane plays `constant`, else 0), reshaped by the moods."""
    keys = track.get("keys") or []
    if keys:
        b = beat_at(seconds, beat_dur, tempo_map)
        smooth = track.get("smooth", True)
        base = sample_keys_sorted(keys, b, smooth) if track.get("sorted") is True else sample_keys_scan(keys, b, smooth)
    else:
        base = constant if constant is not None else 0.0
    return apply_moods(mood_key_of(track), base, moods)


_SEPARATORS = re.compile(r"\s*(?:›|>|::|/)\s*")
_RANGE_SUFFIX = re.compile(r"\s*\[\s*([-+]?[\d.eE+-]+)\s*(?:\.\.|,|to)\s*([-+]?[\d.eE+-]+)\s*\]\s*$")


def parse_lane_name(name: str):
    """'Actor > Property' or 'Actor > Component > Property' (separators U+203A, '>', '::', '/'), with an optional range
    suffix [lo..hi], [lo,hi] or [lo to hi]: (actor, component or None, property, (lo, hi) or None), or None."""
    rng = None
    m = _RANGE_SUFFIX.search(name)
    base = name
    if m:
        try:
            rng = (float(m.group(1)), float(m.group(2)))
            base = name[:m.start()]
        except ValueError:
            rng = None
    parts = [p for p in _SEPARATORS.split(base.strip()) if p]
    if len(parts) < 2:
        return None
    if len(parts) == 2:
        return parts[0], None, parts[1], rng
    return (" " + GT + " ").join(parts[:-2]) if len(parts) > 3 else parts[0], parts[-2], parts[-1], rng


def norm(s) -> str:
    """Loose matching: the letters and digits only, of any alphabet."""
    return "".join(c for c in (s or "").lower() if c.isalnum() or ord(c) > 127 and unicodedata.category(c)[0] == "M")


def same_name(a, b) -> bool:
    na, nb = norm(a), norm(b)
    return (na != "" and na == nb) or (a or "") == (b or "")


# ---------------------------------------------------------------------------------------------- token and HMAC
def normalize_token(text: str) -> str:
    """The normalised form: upper case, '-', ' ' and '_' removed, O -> 0, I and L -> 1 (is_token says whether it is one)."""
    out = []
    for c in (text or "").upper():
        if c in "- _":
            continue
        out.append("0" if c == "O" else "1" if c in "IL" else c)
    return "".join(out)


def is_token(normalized: str) -> bool:
    return len(normalized) == 20 and all(c in TOKEN_ALPHABET for c in normalized)


def hmac_hex(normalized: str, message: str) -> str:
    return hmac.new(normalized.encode("ascii"), message.encode("utf-8"), hashlib.sha256).hexdigest()


def token_id(normalized: str) -> str:
    return hmac_hex(normalized, "strukture-bridge-1|id")[:8]


def client_proof(normalized: str, client_id: str, nonce: str, client_nonce: str) -> str:
    return hmac_hex(normalized, "strukture-bridge-1|client|" + client_id + "|" + nonce + "|" + client_nonce)


def server_proof(normalized: str, client_nonce: str, nonce: str) -> str:
    return hmac_hex(normalized, "strukture-bridge-1|server|" + client_nonce + "|" + nonce)


def json_depth_ok(text: str, limit: int = 32) -> bool:
    """Nesting no deeper than `limit` and no single quote outside a string, checked before parsing anything from the
    network (Python's parser recurses). The rest of the strict grammar StruKture holds a line to is parse_line's."""
    depth, in_str, esc = 0, False, False
    for c in text:
        if in_str:
            if esc:
                esc = False
            elif c == "\\":
                esc = True
            elif c == '"':
                in_str = False
        elif c == '"':
            in_str = True
        elif c == "'":
            return False
        elif c in "[{":
            depth += 1
            if depth > limit:
                return False
        elif c in "]}":
            depth -= 1
    return True


def clean(x):
    """A JSON value with every non-finite number written null (StruKture refuses NaN)."""
    if isinstance(x, float) and not math.isfinite(x):
        return None
    if isinstance(x, dict):
        return {k: clean(v) for k, v in x.items()}
    if isinstance(x, (list, tuple)):
        return [clean(v) for v in x]
    return x


def _not_json(name: str):
    raise ValueError("%s is not JSON" % name)


def parse_line(text: str):
    """One JSON object, or None: strict, as StruKture reads a line (no NaN, nothing nested deeper than 64)."""
    if not text or not text.startswith("{") or not json_depth_ok(text, 64):
        return None
    try:
        v = json.loads(text, parse_constant=_not_json)
    except (ValueError, RecursionError):
        return None
    return v if isinstance(v, dict) else None


# ---------------------------------------------------------------------------------------------- the playhead
def position_at(transport, mono: float):
    """The song position at StruKture's clock `mono`, followed from its last transport line. Right after a play, a seek or a
    loop wrap monoSec is ahead (the target is not heard yet): it holds at positionSec until then."""
    if not transport:
        return None
    p0 = p = float(transport.get("positionSec") or 0.0)
    if transport.get("playing"):
        p = p0 + float(transport.get("rate") or 1.0) * max(0.0, mono - float(transport.get("monoSec") or 0.0))
        loop = transport.get("loop")
        if isinstance(loop, dict) and p0 < loop["b"] <= p and loop["b"] > loop["a"]:
            p = loop["a"] + math.fmod(p - loop["a"], loop["b"] - loop["a"])
    dur = transport.get("durationSec")
    if isinstance(dur, (int, float)) and dur > 0:
        p = min(p, dur)
    return max(0.0, p)


def song_id(msg):
    song = (msg or {}).get("song")
    return song.get("id") if isinstance(song, dict) else None


def constant_of(lane):
    """What a lane without keys plays: the constant of the parameter it belongs to. A lane of no parameter plays nothing
    here (None): StruKture sends 0 for it, and a light would go out because its lane is not drawn yet."""
    return lane.get("constant") if lane.get("group") else None


def lane_value(lane, body, moods, seconds: float):
    """A lane of a lanes body at `seconds`, 0..1, as StruKture plays it; None while the song has no timing or the lane no key."""
    song = (body or {}).get("song") or {}
    beat_dur = song.get("beatDur")
    if not isinstance(beat_dur, (int, float)) or not beat_dur > 0:
        return None
    constant = constant_of(lane)
    if not lane.get("keys") and constant is None:
        return None
    return track_value_at(lane, beat_dur, song.get("tempoMap"), moods, seconds, constant)


def timecode(seconds: float, fps: float, drop: bool = False) -> str:
    """HH:MM:SS:FF of a time at a rate (29.97 and 23.976 count 30 and 24 frames a second; `drop` skips the labels drop-frame skips)."""
    base = max(1, int(round(fps)))
    f = int(math.floor(max(0.0, seconds) * fps + 1e-6))
    if drop and base == 30:
        d, m = divmod(f, 17982)
        f += 18 * d + (2 * ((m - 2) // 1798) if m >= 2 else 0)
    s, ff = divmod(f, base)
    return "%02d:%02d:%02d%s%02d" % (s // 3600 % 24, s // 60 % 60, s % 60, ";" if drop else ":", ff)


def show_second(offset_sec: float, num: int, den: int, drop: bool) -> float:
    """Where a song's timecode offset lies on a clock. The feed counts it in label seconds (01:00:00:00 is 3600), and at 29.97
    non-drop and 23.976 a label second lasts 1.001 s: TIMECODE OUT sends 01:00:00:00 after 3603.6."""
    return offset_sec * (1.001 if den == 1001 and not drop else 1.0)


def offset_frame(offset_sec: float, num: int, den: int, drop: bool) -> int:
    """The number of the frame TIMECODE OUT labels with that offset."""
    return int(math.floor(show_second(offset_sec, num, den, drop) * num / den + 1e-6))


def song_timecode(body: dict, pos: float) -> str:
    """The show's timecode at a place in the song, as TIMECODE OUT sends it. project.fps is a label ('29.97'), fpsRational the rate."""
    project, song = body.get("project") or {}, body.get("song") or {}
    num, den = (project.get("fpsRational") or (30, 1))[:2]
    drop = bool(project.get("df"))
    return timecode(show_second(song.get("tcOffsetSec") or 0, num, den, drop) + pos, num / den, drop)


# ---------------------------------------------------------------------------------------------- a lane as Bezier keys
def seconds_at(beat: float, beat_dur: float, tempo_map=None) -> float:
    """beat_at, backwards: lane beats to song seconds."""
    if not tempo_map:
        return beat * beat_dur
    at = 0.0
    for i, r in enumerate(tempo_map):
        if i + 1 < len(tempo_map):
            n = (tempo_map[i + 1]["start"] - r["start"]) * r["bpm"] / 60
            if beat >= at + n:
                at += n
                continue
        return r["start"] + (beat - at) * 60 / r["bpm"]
    return 0.0


def tempo_beats(tempo_map) -> list:
    """The lane beats at which the tempo changes."""
    out, at = [], 0.0
    for i, r in enumerate((tempo_map or [])[:-1]):
        at += (tempo_map[i + 1]["start"] - r["start"]) * r["bpm"] / 60
        out.append(at)
    return out


def end_slopes(mode, smooth=True):
    """(s0, s1): how steep a segment leaves its first key and reaches its second, for a segment from 0 to 1 in a time of 1.
    Every shape StruKture draws is a cubic with these two slopes, so the pair says all of it; None for a step."""
    m = lane_mode(mode, smooth)
    kind = segment_kind(m, smooth)
    if kind == "stepped":
        return None
    if kind == "smooth":
        return 0.0, 0.0
    if kind == "easein":
        return 0.0, 3.0
    if kind == "easeout":
        return 3.0, 0.0
    if kind == "bend":
        tau = bend_tau(m)
        return (1 + 2 * tau, 1 - tau) if tau > 0 else (1 + tau, 1 - 2 * tau)
    if kind == "ease":
        return ease_slopes(m)
    return 1.0, 1.0


def _shape(t: float, s0: float, s1: float) -> float:
    return t * t * (3 - 2 * t) + s0 * t * (1 - t) * (1 - t) + s1 * t * t * (t - 1)


def _shape_slope(t: float, s0: float, s1: float) -> float:
    return 6 * t * (1 - t) + s0 * (1 - 4 * t + 3 * t * t) + s1 * (3 * t * t - 2 * t)


def frame_gap(frame: float) -> float:
    """The smallest step between two keys that stay two in Blender at this frame: it makes one of keys closer than 0.01, and
    keeps frames as 32-bit floats."""
    return max(0.02, abs(frame) * 2.0 ** -21)


def bezier_keys(keys, smooth, beat_dur: float, tempo_map, fps: float, start_frame: float, lo: float, hi: float) -> list:
    """A lane's keys as Blender keys: [frame, value, interpolation, left handle (frame, value), right handle (frame, value)].
    A segment is a cubic in the beat, and seconds are straight in the beat between two tempo changes: so one Bezier with its
    handles at the thirds is that cubic exactly, and a segment is cut where the tempo changes. Two keys on one beat (a jump)
    become two keys frame_gap apart, the first held. A whole frame between them, or right on the jump, has the second's value, as in StruKture."""
    out: list = []
    span = hi - lo
    cuts = tempo_beats(tempo_map)

    def frame_of(beat):
        return start_frame + seconds_at(beat, beat_dur, tempo_map) * fps

    def put(frame, value, left=None):
        gap = frame_gap(frame)
        if out and frame < out[-1][0] + gap:
            held = out[-1]
            held[2] = "CONSTANT"
            frame, left = held[0] + gap, None
            whole = math.ceil(held[0] - gap / 4)           # on the frame itself: a jump on the beat shows on the beat
            if whole < frame and (len(out) < 2 or out[-2][0] + 2 * gap <= whole):
                by = whole - gap - held[0]
                held[0] += by
                held[3], held[4] = ((h[0] + by, h[1]) for h in held[3:5])
                frame = whole
        out.append([frame, value, "LINEAR", left or (frame - 1.0, value), (frame + 1.0, value)])

    left = None
    for i, k in enumerate(keys):
        put(frame_of(k[0]), lo + k[1] * span, left)
        left = None
        if i + 1 == len(keys):
            break
        n = keys[i + 1]
        mode = k[2] if len(k) > 2 else None
        slopes = end_slopes(mode, smooth)
        if slopes is None:
            out[-1][2] = "CONSTANT"
            continue
        if frame_of(n[0]) - out[-1][0] < frame_gap(out[-1][0]):
            continue                         # a jump: put() holds this key
        s0, s1 = slopes
        straight = segment_kind(mode, smooth) == "linear"
        length, rise = n[0] - k[0], (n[1] - k[1]) * span
        ts = [0.0] + [(c - k[0]) / length for c in cuts if k[0] < c < n[0]] + [1.0]
        for a, b in zip(ts, ts[1:]):
            here = out[-1]
            fb = frame_of(k[0] + b * length)
            vb = lo + k[1] * span + rise * _shape(b, s0, s1)
            if not straight:
                third, part = (fb - here[0]) / 3, rise * (b - a) / 3
                here[2] = "BEZIER"
                here[4] = (here[0] + third, here[1] + part * _shape_slope(a, s0, s1))
                left = (fb - third, vb - part * _shape_slope(b, s0, s1))
            if b < 1.0:
                put(fb, vb, left)
                left = None
    return out


def frame_keys(track, beat_dur: float, tempo_map, moods, fps: float, start_frame: float, lo: float, hi: float, frames: int) -> list:
    """A lane no curve follows (keys out of order, or moods StruKture did not work into the keys): one straight key on every
    frame instead."""
    out = []
    for i in range(frames):
        v = lo + track_value_at(track, beat_dur, tempo_map, moods, i / fps, track.get("constant")) * (hi - lo)
        f = start_frame + i
        out.append([float(f), v, "LINEAR", (f - 1.0, v), (f + 1.0, v)])
    return out


def step_keys(values, start_frame: float) -> list:
    """An on/off value: held keys, one wherever `values` (one a frame, True or False) changes."""
    out = []
    for i, on in enumerate(values):
        if not out or (out[-1][1] >= 0.5) != bool(on):
            f, v = float(start_frame + i), 1.0 if on else 0.0
            out.append([f, v, "CONSTANT", (f - 1.0, v), (f + 1.0, v)])
    return out


# ---------------------------------------------------------------------------------------------- lane names
def base_name(name: str) -> str:
    """A lane's name without its range."""
    return _RANGE_SUFFIX.sub("", name or "").strip()


def link_name(name: str) -> str:
    """What a link knows a lane by in another song: its name without the range, capitals, blanks and the kind of separator apart.
    Stricter than `norm`, where Pan + and Pan - are one."""
    return " ".join((" %s " % GT).join(_SEPARATORS.split(base_name(name))).casefold().split())


def lane_key(song, lane_id: str) -> str:
    """A lane, whatever the song: every song's first lane is called kt1."""
    return re.sub(r"\s", "_", "%s|%s" % (song or "", lane_id))


def shortened(text: str, room: int) -> str:
    """A lane's name in little room: the property whole, what comes before it cut in its middle ('K\u2026t \u203a Power')."""
    if len(text) <= room:
        return text
    head, sep, last = text.rpartition(" %s " % GT)
    if sep and room - len(sep + last) >= 3:
        return shortened(head, room - len(sep + last)) + sep + last
    room = max(3, room)
    end = room // 2
    return text[:room - 1 - end].rstrip() + "\u2026" + text[-end:].lstrip()


def number(x: float) -> str:
    """A range's end as StruKture writes it in a lane's name: at most six digits, never an exponent."""
    r = float("%.6g" % x)
    text = "%d" % r if r == int(r) and abs(r) < 1e15 else ("%.12f" % r).rstrip("0").rstrip(".")
    return "0" if text in ("-0", "") else text


def name_part(text: str) -> str:
    """One part of a lane's name: the separators and brackets that would cut it in two become spaces."""
    return " ".join(re.sub(r"::|[\u203a>/\[\]]", " ", text or "").split())


def lane_name(node: str, group, prop: str, lo: float, hi: float) -> str:
    parts = [name_part(p) for p in (node, group, prop) if p]
    return (" %s " % GT).join(parts) + " [%s..%s]" % (number(lo), number(hi))
