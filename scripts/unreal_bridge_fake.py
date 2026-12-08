#!/usr/bin/env python3
"""unreal_bridge_fake.py - a pretend Unreal for StruKture's UNREAL BRIDGE (bridge protocol 1, StruKture 0.41.0).

Run it on the Unreal computer before the real StruKture Link plugin: it checks the network, the bridge token and the
protocol with no Unreal at all. It finds StruKture by its beacon (or by --host), pairs with the token's challenge,
syncs the clock, follows the playhead, reads the lanes and the moods, binds them against a small fake level, answers
RE-READ, BAKE and OPEN IN UNREAL, fetches the song's audio while StruKture is stopped, and ends with a summary and,
with --check, the checks that passed or failed. StruKture shows it as a TEST CLIENT: its answers are never stamped
and SHOW CHECK ignores what it reports.

    python unreal_bridge_fake.py --discover
    python unreal_bridge_fake.py --primary --seconds 30 --check --audio
    python unreal_bridge_fake.py --host 192.168.1.5 --port 47930 --primary --seconds 10 --json
    python unreal_bridge_fake.py --wrong-token --check
    python unreal_bridge_fake.py --conformance eval3_conformance.json

The token: --token, else the STRUKTURE_BRIDGE_TOKEN environment variable, else StruKture's own unreal-bridge.json when
--host names this computer (or, with no --host, when that file says StruKture's bridge runs on this computer), else it
asks. It says where the token came from, never the token. Python 3.8 or later, standard library only.

On StruKture's own computer the discovery file finds it, not the beacon: StruKture's beacon to 127.0.0.1 is one unicast
datagram, which Windows hands to one listener only (StruKture Link, when it runs there). So with no --host, when this
computer's unreal-bridge.json says its bridge runs with the token, the fake connects to 127.0.0.1 at that file's port
at once; otherwise it listens for the beacon, and a StruKture heard at 127.0.0.1 is reached at 127.0.0.1.

Windows asks once whether Python may receive on the network: allow it (only the beacon needs it; connecting to a typed
address does not). On a Mac, macOS may ask whether Python may accept incoming network connections, for the beacon.

Exit codes: 0 ok (every check passed, or without --check once paired); 1 a check failed; 2 refused, a wrong server
proof, or closed early; 3 could not connect, no beacon, or no unambiguous beacon; 4 no transport within 3 s of the
welcome; 5 bad arguments or no token.

docs/UNREAL_BRIDGE_PROTOCOL.md (beside this file in StruKture's Helpers/unreal folder) is the protocol it speaks.
"""
from __future__ import annotations

import argparse
import base64
import getpass
import hashlib
import hmac
import json
import math
import os
import platform
import queue
import re
import secrets
import socket
import statistics
import sys
import threading
import time
from pathlib import Path

FAKE_VERSION = "unreal_bridge_fake 1"
PROTOCOL = 1
DEFAULT_PORT = 47930
BEACON_PORT = 47939
# A StruKture with an Unreal driving its panel beacons every 10 s: the fake always listens this long, so a copy of the
# beacon sent from another computer is heard beside the real one (and refused as one session at two addresses)
DISCOVER_SECONDS = 11
DEFAULT_LEVEL = "/Game/StruKtureFake/FakeLevel"
TOKEN_ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"
EM = "—"          # the em dash of every console line
GT = "›"          # the lane-name separator
ASSET_NAME = re.compile(r"[A-Za-z0-9_-]{1,64}")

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
    """Loose matching: a-z and 0-9 only."""
    return re.sub(r"[^a-z0-9]+", "", (s or "").lower())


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


def random_token() -> str:
    return "".join(secrets.choice(TOKEN_ALPHABET) for _ in range(20))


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


# ---------------------------------------------------------------------------------------------- the fake level
def _prop(name, path, value, suggested, units="", integer=False, kind="float"):
    return {"name": name, "path": path, "type": "int" if integer else kind, "value": value, "lo": None, "hi": None,
            "suggested": list(suggested), "integer": integer, "keyable": True, "units": units, "ambiguous": False, "note": ""}


FAKE_LEVEL = [
    {"name": "SM_Cube8", "label": "SM_Cube8", "class": "StaticMeshActor", "mobility": "Movable",
     "components": [{"name": "StaticMeshComponent0", "class": "StaticMeshComponent", "root": True, "properties": [
         _prop("Location X", "RelativeLocation.X", 0.0, (-400, 400), "cm"),
         _prop("Location Y", "RelativeLocation.Y", 0.0, (-400, 400), "cm"),
         _prop("Location Z", "RelativeLocation.Z", 100.0, (-400, 400), "cm"),
         _prop("Rotation Yaw", "RelativeRotation.Yaw", 0.0, (-180, 180), "deg"),
         _prop("Scale X", "RelativeScale3D.X", 1.0, (0, 4))]}]},
    {"name": "PointLight1", "label": "PointLight1", "class": "PointLight", "mobility": "Static",
     "components": [{"name": "LightComponent0", "class": "PointLightComponent", "root": True, "properties": [
         _prop("Intensity", "Intensity", 5000.0, (0, 20000), "cd"),
         _prop("Light Color R", "LightColor.R", 1.0, (0, 1)),
         _prop("Light Color G", "LightColor.G", 1.0, (0, 1)),
         _prop("Light Color B", "LightColor.B", 1.0, (0, 1))]}]},
    {"name": "CineCameraActor1", "label": "CineCameraActor1", "class": "CineCameraActor", "mobility": "Movable",
     "components": [{"name": "CameraComponent", "class": "CineCameraComponent", "root": True, "properties": [
         _prop("Current Focal Length", "CurrentFocalLength", 35.0, (12, 120), "mm")]}]},
    {"name": "BP_Strobe", "label": "BP_Strobe", "class": "Actor", "mobility": "Movable",
     "components": [{"name": "Root", "class": "SceneComponent", "root": True, "properties": [
         _prop("Rate", "Rate", 4, (0, 16), integer=True)]}]},
]


def level_actor(name: str):
    for a in FAKE_LEVEL:
        if same_name(a["label"], name) or same_name(a["name"], name):
            return a
    return None


def actor_property(actor, component, prop):
    """(component, property) of the fake actor that a lane names, or (None, None)."""
    for c in actor["components"]:
        if component and not same_name(c["name"], component):
            continue
        for p in c["properties"]:
            if same_name(p["name"], prop):
                return c, p
    return None, None


def inspect_answer(req_id, level: str, flt: str = "", max_properties: int = 2000) -> dict:
    """The fake level as an inspect answer: properties whose actor or name contains `filter` (loosely), at most max."""
    q = norm(flt)
    listed = matching = 0
    actors = []
    for a in FAKE_LEVEL:
        comps = []
        for c in a["components"]:
            props = []
            for p in c["properties"]:
                if q and q not in norm(a["label"]) and q not in norm(a["name"]) and q not in norm(p["name"]):
                    continue
                matching += 1
                if listed < max_properties:
                    listed += 1
                    props.append(dict(p))
            if props:
                comps.append({"name": c["name"], "class": c["class"], "root": c["root"], "properties": props})
        if comps:
            actors.append({"name": a["name"], "label": a["label"], "class": a["class"],
                           "path": level + "." + level.rsplit("/", 1)[-1] + ":PersistentLevel." + a["name"],
                           "mobility": a["mobility"], "hidden": False, "components": comps})
    return {"v": 1, "type": "inspect", "id": req_id, "ok": True, "project": "StruKture fake", "level": level, "levelVersion": "1",
            "truncated": matching > listed, "propertiesListed": listed, "propertiesMatching": matching, "actors": actors}


def bind_lanes(body) -> list:
    """The bindings rows of a lanes body against the fake level (2.10): every lane, with its status."""
    rows = []
    groups = {g.get("id"): g for g in (body or {}).get("groups") or [] if isinstance(g, dict)}
    for lane in (body or {}).get("lanes") or []:
        if not isinstance(lane, dict):
            continue
        name = str(lane.get("name") or "")
        row = {"laneId": lane.get("id"), "lane": name, "target": None, "actor": None, "component": None, "property": None,
               "lo": None, "hi": None, "rangeFrom": "default", "integer": False, "groupId": None, "status": "unbound",
               "value": None, "note": ""}
        parsed = parse_lane_name(name)
        if parsed is None:
            row["note"] = "the lane's name links no actor (name it Actor " + GT + " Property)"
            rows.append(row)
            continue
        actor_name, component, prop_name, rng = parsed
        row.update(actor=actor_name, component=component, property=prop_name)
        actor = level_actor(actor_name)
        if actor is None:
            row.update(status="no-actor", note="no actor " + actor_name + " in the fake level")
            rows.append(row)
            continue
        comp, prop = actor_property(actor, component, prop_name)
        if prop is None:
            row.update(status="problem", note=actor["label"] + " has no keyable property " + prop_name + " in the fake level")
            rows.append(row)
            continue
        g = lane.get("group") if isinstance(lane.get("group"), dict) else None
        authored = None
        if g:
            row["groupId"] = g.get("id")
            for c in (groups.get(g.get("id")) or {}).get("components") or []:
                if c.get("id") == g.get("componentId") and isinstance(c.get("authoredRange"), list):
                    authored = c["authoredRange"]
        if rng is not None:
            lo, hi, frm = rng[0], rng[1], "name"
        elif authored and len(authored) == 2:
            lo, hi, frm = float(authored[0]), float(authored[1]), "group"
        else:
            lo, hi, frm = float(prop["suggested"][0]), float(prop["suggested"][1]), "suggested"
        keyed = bool(lane.get("keys"))
        row.update(target=actor["label"] + " " + GT + " " + comp["name"] + " " + GT + " " + prop["path"], actor=actor["label"],
                   component=component, property=prop["name"], lo=lo, hi=hi, rangeFrom=frm, integer=bool(prop["integer"]),
                   status="ok" if keyed else "no-keys", note="" if keyed else "the lane has no keys: it plays its constant")
        rows.append(row)
    return rows


def lane_value(lane, body, moods, seconds: float):
    """A lane of a lanes body at `seconds`: its keys (or constant) and the moods, as StruKture plays them; None without timing."""
    song = (body or {}).get("song") or {}
    beat_dur = song.get("beatDur")
    if not isinstance(beat_dur, (int, float)) or not beat_dur > 0:
        return None
    return track_value_at(lane, beat_dur, song.get("tempoMap"), moods, seconds, lane.get("constant"))


def song_id(msg):
    """The song id a transport or a lanes body names (its `song` object), None with no song."""
    song = (msg or {}).get("song")
    return song.get("id") if isinstance(song, dict) else None


def mime_of(ext: str) -> str:
    return {"mp3": "audio/mpeg", "wav": "audio/wav", "aif": "audio/aiff", "aiff": "audio/aiff", "flac": "audio/flac",
            "m4a": "audio/mp4", "ogg": "audio/ogg"}.get((ext or "").lower(), "application/octet-stream")


# ---------------------------------------------------------------------------------------------- the console
class Out:
    """Console lines prefixed [  12.345] (seconds since start), or with --json one JSON object a line."""

    def __init__(self, json_mode=False, quiet=False, verbose=False, stream=None):
        self.json, self.quiet, self.verbose = json_mode, quiet, verbose
        self.stream = stream or sys.stdout
        self.t0 = time.perf_counter()
        self.lock = threading.Lock()

    def now(self) -> float:
        return time.perf_counter() - self.t0

    def say(self, event: str, text: str, level: str = "info", **fields) -> None:
        if self.quiet and level == "info":
            return
        if level == "debug" and not self.verbose:
            return
        with self.lock:
            if self.json:
                line = json.dumps(clean({"t": round(self.now(), 3), "event": event, "text": text, **fields}), ensure_ascii=True)
            else:
                line = "[%8.3f] %s" % (self.now(), text)
            try:
                print(line, file=self.stream, flush=True)
            except (OSError, ValueError):
                pass

    def obj(self, obj: dict) -> None:
        with self.lock:
            try:
                print(json.dumps(clean(obj), ensure_ascii=True), file=self.stream, flush=True)
            except (OSError, ValueError):
                pass


# ---------------------------------------------------------------------------------------------- lines on a socket
class LineReader:
    """Lines split on bytes and decoded one by one (a multi-byte character may straddle two reads)."""

    def __init__(self, sock: socket.socket):
        self.sock = sock
        self.buf = bytearray()
        self.scan = 0

    def read_line(self, timeout: float):
        """(text or None, eof): None on timeout."""
        deadline = time.perf_counter() + timeout
        while True:
            nl = self.buf.find(b"\n", self.scan)
            if nl >= 0:
                raw = bytes(self.buf[:nl])
                del self.buf[:nl + 1]
                self.scan = 0
                if raw.endswith(b"\r"):
                    raw = raw[:-1]
                return raw.decode("utf-8", errors="replace"), False
            self.scan = len(self.buf)
            left = deadline - time.perf_counter()
            if left <= 0:
                return None, False
            try:
                self.sock.settimeout(left)
                chunk = self.sock.recv(262144)
            except socket.timeout:
                return None, False
            except OSError:
                return None, True
            if not chunk:
                return None, True
            self.buf += chunk


def _not_json(name: str):
    raise ValueError("%s is not JSON" % name)


def parse_line(text: str):
    """One JSON object, or None. Strict, as StruKture reads a line (section 4): Python's json already refuses single
    quotes, other escapes, 01 / 1. / .5 / +1, trailing commas, a raw control character in a string and anything after
    the object; NaN and Infinity, which it would take, are refused here. (Valid UTF-8 is the reader's: StruKture's
    lines always are.)"""
    if not text or not text.startswith("{") or not json_depth_ok(text, 64):
        return None
    try:
        v = json.loads(text, parse_constant=_not_json)
    except (ValueError, RecursionError):
        return None
    return v if isinstance(v, dict) else None


# ---------------------------------------------------------------------------------------------- the pretend Unreal
class Refused(Exception):
    def __init__(self, code: int, text: str, server_code: str = ""):
        super().__init__(text)
        self.exit_code, self.text, self.server_code = code, text, server_code


class FakeUnreal:
    """One run of the pretend Unreal against one StruKture (run() returns the exit code; stop() ends it early)."""

    def __init__(self, opts, out: Out, token: str, host: str, port: int, beacon_heard: bool = False):
        self.o, self.out, self.token, self.host, self.port = opts, out, token, host, port
        self.beacon_heard = beacon_heard
        self.client_id = opts.client_id or ("fake-" + hashlib.sha1((platform.node() or "fake").encode("utf-8")).hexdigest()[:12])
        self.client_nonce = secrets.token_hex(8)
        self.want_primary = bool(opts.primary or opts.take_over)
        self.lock = threading.RLock()
        self.send_lock = threading.Lock()
        self.stop_event = threading.Event()
        self.inbox: "queue.Queue" = queue.Queue()
        self.sock = None
        self.reader = None
        # pairing
        self.paired = False
        self.proof_ok = False
        self.welcome = None
        self.welcome_at = None
        self.role = None
        self.session = None
        # clock: (t3, rtt, offset) on this computer's perf_counter; StruKture's mono = this clock + offset
        self.samples: list = []
        self.ping_t0: dict = {}
        self.pings_sent = 0
        self.ping_replies = 0
        self.next_ping_at = 0.0
        self.clock_said = False
        # transport
        self.tr = None
        self.tr_at = None
        self.last_seq = None
        self.seq_ok = True
        self.seq_gaps = 0
        self.transports = 0
        self.arrivals: list = []
        self.gaps: list = []
        self.extrap: list = []          # (arrival, signed residual ms) while playing at one rate
        self.delays: list = []          # one-way delay ms
        self.ever_played = False
        # lanes and moods
        self.transfers: dict = {}
        self.begun_at: dict = {}
        self.keys_body = None
        self.keys_version = None
        self.keys_at = None
        self.baked: dict = {}
        self.moods_msg = None
        self.mismatch_since = None
        self.last_lanes_request = -1e9
        self.lanes_requests = 0
        # bindings and the apply loop
        self.rows: list = []
        self.rows_sig = None
        self.rows_sent_sig = None
        self.bindings_rev = 0
        self.applying = False
        self.applied_mono = None
        self.applied_pos = None
        self.applied_at = None
        self.next_apply_at = 0.0
        self.next_eval_at = 0.0
        self.next_hello_at = 0.0
        # requests
        self.inspects = 0
        self.bakes = 0
        self.bake_threads: dict = {}
        self.bake_cancel: dict = {}
        self.assets: dict = {}
        # audio
        self.audio = {"state": "idle", "id": None, "song": None, "want": None, "begin": None, "chunks": [], "got": 0,
                      "t": None, "result": None, "next_ask": 0.0, "seq": 0, "asked": 0, "refused": 0, "backoff": 0}
        self.audio_n = 0
        # the end
        self.bye_reason = None
        self.closed = False
        self.closed_at = None
        self.wrong_token = bool(opts.wrong_token)

    # -------------------------------------------------------------------------------------------- sending
    def send(self, msg: dict) -> bool:
        data = (json.dumps(clean(msg), ensure_ascii=False, separators=(",", ":")) + "\n").encode("utf-8")
        with self.send_lock:
            if self.sock is None:
                return False
            try:
                self.sock.sendall(data)
                return True
            except OSError:
                return False

    def stop(self) -> None:
        self.stop_event.set()

    # -------------------------------------------------------------------------------------------- the clock
    def best_sample(self, now=None):
        """The min-rtt sample of the last 8 s (else the newest); None before the first."""
        if not self.samples:
            return None
        now = time.perf_counter() if now is None else now
        recent = [s for s in self.samples if now - s[0] <= 8.0] or self.samples[-1:]
        return min(recent, key=lambda s: s[1])

    def offset(self):
        s = self.best_sample()
        return None if s is None else s[2]

    def clock_info(self) -> dict:
        s = self.best_sample()
        if s is None:
            return {"offsetMs": None, "rttMs": None, "samples": 0}
        return {"offsetMs": round(s[2] * 1000.0, 3), "rttMs": round(s[1] * 1000.0, 3), "samples": len(self.samples)}

    def add_sample(self, t0: float, rx: float, tx: float, t3: float) -> None:
        rtt = (t3 - t0) - (tx - rx)
        off = ((rx - t0) + (tx - t3)) / 2.0
        self.samples.append((t3, rtt, off))
        if len(self.samples) > 400:
            del self.samples[:100]

    # -------------------------------------------------------------------------------------------- connecting and pairing
    def hello_fields(self, pairing: bool = False) -> dict:
        """The hello's fields: the heartbeat's, and at pairing the same (a pairing line may be 64 KiB). takeOver is true only
        in the pairing hello of a --take-over run: StruKture acts on it when it turns true, so it is one press, never a flag
        left on (a heartbeat saying true again would take the panel back from a real Unreal)."""
        tr = self.tr or {}
        song = tr.get("song") if isinstance(tr.get("song"), dict) else None
        now = time.perf_counter()
        recent = [e for t, e in self.extrap if now - t <= 1.0]
        ok = [r for r in self.rows if r.get("status") == "ok"]
        return {
            "app": "StruKture fake Unreal", "plugin": FAKE_VERSION, "engine": "none", "host": platform.node() or "fake",
            "os": platform.platform(), "project": "StruKture fake", "level": self.o.level, "levelVersion": "1", "mode": "editor",
            "role": "primary" if self.want_primary else "watcher", "takeOver": bool(self.o.take_over) and pairing, "fake": True,
            "live": self.applying, "following": True, "playing": bool(tr.get("playing")), "song": song.get("id") if song else None,
            "lanesVersion": self.keys_version, "moodsVersion": (self.moods_msg or {}).get("version"),
            # at most 200 ids: all StruKture keeps (and what keeps a pairing hello under its 64 KiB)
            "applied": len(ok) if self.applying else 0, "missing": [r["laneId"] for r in self.rows if r.get("status") == "no-actor"][:200],
            "problems": 0, "feedErrMs": round(statistics.median(recent), 3) if recent else None,
            "appliedMonoSec": self.applied_mono, "appliedPositionSec": self.applied_pos,
            "appliedAgoMs": round((now - self.applied_at) * 1000.0, 1) if self.applied_at is not None else None,
            "fps": 60.0, "clock": self.clock_info(), "bindingsRev": self.bindings_rev,
        }

    def connect(self) -> None:
        where = "%s:%d" % (self.host, self.port)
        t = time.perf_counter()
        try:
            sock = socket.create_connection((self.host, self.port), timeout=3.0)
        except socket.timeout:
            if self.beacon_heard:
                raise Refused(3, "found by its beacon, but TCP %d timed out %s StruKture's firewall on that computer blocks it" % (self.port, EM))
            raise Refused(3, self._connect_advice(where, "it did not answer in 3 s"))
        except OSError as e:
            raise Refused(3, self._connect_advice(where, e.strerror or str(e)))
        try:
            sock.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
        except OSError:
            pass
        self.sock = sock
        self.reader = LineReader(sock)
        self.out.say("connected", "connected to %s in %.1f ms %s pairing" % (where, (time.perf_counter() - t) * 1000.0, EM))

    @staticmethod
    def _connect_advice(where: str, reason: str) -> str:
        return ("could not connect to %s %s %s. On StruKture's computer: Settings %s UNREAL BRIDGE on, the port, and its firewall "
                "(an install for all users already allows it; otherwise allow StruKture on this network %s Public too when the show "
                "network shows as Public)" % (where, EM, reason, GT, EM))

    def _read_msg(self, timeout: float):
        deadline = time.perf_counter() + timeout
        while True:
            left = deadline - time.perf_counter()
            if left <= 0:
                return None, False, None
            text, eof = self.reader.read_line(left)
            t = time.perf_counter()
            if eof:
                return None, True, t
            if text is None:
                return None, False, t
            if not text:
                continue
            msg = parse_line(text)
            if msg is not None:
                return msg, False, t

    def _refusal(self, msg) -> Refused:
        code = msg.get("code") or ""
        text = "refused %s StruKture says: %s" % (EM, msg.get("message") or code)
        if code == "auth-wait":
            text += " (try again in %s s)" % msg.get("retryAfterSec", 60)
        return Refused(2, text, code)

    def handshake(self) -> None:
        tok_id = token_id(self.token)
        h1 = {"v": PROTOCOL, "type": "hello", "clientId": self.client_id, "tokenId": tok_id, "clientNonce": self.client_nonce,
              **self.hello_fields(pairing=True)}
        self.send(h1)
        msg, eof, _ = self._read_msg(2.5)
        if msg is None:
            raise Refused(2, "StruKture closed the connection before pairing" if eof else "StruKture did not answer the hello in 2.5 s")
        if msg.get("type") == "error" and msg.get("code") != "auth-challenge":
            raise self._refusal(msg)
        if msg.get("type") != "error" or not re.fullmatch(r"[0-9a-f]{16}", str(msg.get("nonce") or "")):
            raise Refused(2, "StruKture answered the hello with %s, not the challenge %s is it a StruKture of 0.41.0 or later?" % (msg.get("type"), EM))
        nonce = msg["nonce"]
        h2 = dict(h1, proof=client_proof(self.token, self.client_id, nonce, self.client_nonce), t0=time.perf_counter())
        t0 = h2["t0"]
        self.send(h2)
        msg, eof, t3 = self._read_msg(2.5)
        if msg is None:
            raise Refused(2, "StruKture closed the connection during pairing" if eof else "StruKture did not answer the proof in 2.5 s")
        if msg.get("type") == "error":
            raise self._refusal(msg)
        if msg.get("type") != "welcome":
            raise Refused(2, "StruKture answered the proof with %s, not a welcome" % msg.get("type"))
        want = server_proof(self.token, self.client_nonce, nonce)
        if not hmac.compare_digest(str(msg.get("serverProof") or ""), want):
            raise Refused(2, "this StruKture does not hold your token (its proof is wrong) %s nothing applied" % EM, "server-proof")
        self.proof_ok = True
        self.paired = True
        self.welcome = msg
        self.welcome_at = t3
        self.role = msg.get("role")
        self.session = msg.get("session")
        try:
            self.add_sample(t0, float(msg["rxMono"]), float(msg["txMono"]), t3)
        except (KeyError, TypeError, ValueError):
            pass
        what = "driving the panel" if self.role == "primary" else "watching (--primary drives the panel)"
        if self.role != "primary" and self.want_primary:
            what = "watching %s another Unreal drives the panel (--take-over takes it)" % EM
        self.out.say("paired", "paired %s StruKture %s (build %s) on %s, project %s %s %s" % (
            EM, msg.get("version"), msg.get("build"), msg.get("host"), msg.get("project") or "(none)", EM, what),
            role=self.role, version=msg.get("version"), host=msg.get("host"))

    # -------------------------------------------------------------------------------------------- the session
    def _reader_loop(self) -> None:
        while not self.stop_event.is_set():
            text, eof = self.reader.read_line(0.5)
            t = time.perf_counter()
            if eof:
                self.inbox.put((t, None))
                return
            if text:
                msg = parse_line(text)
                if msg is not None:
                    self.inbox.put((t, msg))

    def run(self) -> int:
        """Connect, pair, follow for --seconds (until stop() or Ctrl+C without), then the summary; the exit code."""
        try:
            self.connect()
            self.handshake()
        except Refused as r:
            if self.wrong_token and r.server_code == "auth":
                self._close()
                self.out.say("refused", "refused as expected %s the wrong token was turned away: %s" % (EM, r.text), level="warn", expected=True)
                self.checks = {"refused": {"ok": True, "value": "auth", "want": "auth"}}
                self._summary(refused_as_expected=True)
                return 0
            self.out.say("refused" if r.exit_code == 2 else "connect-failed", r.text, level="error", code=r.server_code or None)
            self._close()
            return r.exit_code
        if self.wrong_token:
            self.out.say("wrong-token", "StruKture paired with a random token %s it should have refused it" % EM, level="error")
            self.checks = {"refused": {"ok": False, "value": "paired", "want": "auth"}}
            self._close()
            self._summary()
            return 1
        threading.Thread(target=self._reader_loop, name="bridge-reader", daemon=True).start()
        code = self._loop()
        self._close(bye=not self.closed)
        self.checks = self._checks()
        self._summary()
        if code:
            return code
        if self.o.check and not all(c["ok"] is not False for c in self.checks.values()):
            return 1
        return 0

    def _close(self, bye: bool = False) -> None:
        if self.sock is None:
            return
        if bye:
            self.send({"v": 1, "type": "bye", "reason": "the fake's run ended"})
        self.stop_event.set()
        try:
            self.sock.close()          # never a half-close
        except OSError:
            pass
        with self.send_lock:
            self.sock = None

    def _loop(self) -> int:
        start = time.perf_counter()
        end = start + self.o.seconds if self.o.seconds is not None else None
        self.next_ping_at = start
        self.next_hello_at = start + 1.0
        grace_until = None
        try:
            while not self.stop_event.is_set():
                now = time.perf_counter()
                if end is not None and now >= end:
                    busy = self.audio["state"] in ("asked", "receiving") or any(th.is_alive() for th in self.bake_threads.values())
                    if busy and (grace_until is None or now < grace_until):
                        if grace_until is None:
                            grace_until = now + 15.0
                            self.out.say("note", "the run is over; waiting up to 15 s for the audio or the bake to finish")
                    else:
                        return 0
                if self.tr is None and now - self.welcome_at > 3.0:
                    self.out.say("no-transport", "no transport from StruKture within 3 s of pairing %s the bridge is up but StruKture's "
                                 "interface is not pushing the playhead (is the song open?)" % EM, level="error")
                    return 4
                try:
                    item = self.inbox.get(timeout=max(0.0, min(1.0 / 120.0, self._next_due(now) - now)))
                except queue.Empty:
                    item = None
                while item is not None:
                    t, msg = item
                    if msg is None:
                        self.closed = True
                        self.closed_at = t
                        self.out.say("closed", "StruKture closed the connection (%s)" % (self.bye_reason or "no reason given"), level="warn",
                                     reason=self.bye_reason)
                        return 2
                    with self.lock:
                        self._handle(t, msg)
                    try:
                        item = self.inbox.get_nowait()
                    except queue.Empty:
                        item = None
                with self.lock:
                    self._timers(time.perf_counter())
        except KeyboardInterrupt:
            self.out.say("note", "stopped (Ctrl+C)")
        return 0

    def _next_due(self, now: float) -> float:
        return min(self.next_ping_at, self.next_hello_at, self.next_apply_at, now + 0.1)

    # -------------------------------------------------------------------------------------------- timers
    def _timers(self, now: float) -> None:
        if now >= self.next_ping_at:
            self.pings_sent += 1
            self.ping_t0[self.pings_sent] = now
            self.send({"v": 1, "type": "time", "id": self.pings_sent, "t0": now})
            self.next_ping_at = now + (0.1 if self.pings_sent < 8 else 1.0)
        if now >= self.next_hello_at:
            self.send({"v": 1, "type": "hello", "clientId": self.client_id, **self.hello_fields()})
            self.next_hello_at = now + 1.0
        if now >= self.next_apply_at:
            self._apply(now)
            self.next_apply_at = now + 1.0 / 60.0
        if now >= self.next_eval_at:
            self._evaluate(now)
            self.next_eval_at = now + 1.0
        self._lanes_in_step(now)
        self._audio_tick(now)

    def position_at(self, tc: float):
        """The song position at this computer's time tc, followed from the last transport (section 9); None before a sample.
        Right after a play, a seek or a loop wrap monoSec is ahead (the target is not heard yet): it holds at positionSec
        until then, never running backwards past it."""
        tr, off = self.tr, self.offset()
        if tr is None or off is None:
            return None
        p = float(tr.get("positionSec") or 0.0)
        if tr.get("playing"):
            p0 = p
            p = p0 + float(tr.get("rate") or 1.0) * max(0.0, (tc + off) - float(tr.get("monoSec") or 0.0))
            loop = tr.get("loop") if isinstance(tr.get("loop"), dict) else None
            if loop and p0 < loop["b"] <= p and loop["b"] > loop["a"]:
                p = loop["a"] + math.fmod(p - loop["a"], loop["b"] - loop["a"])
        dur = tr.get("durationSec")
        if isinstance(dur, (int, float)) and dur > 0:
            p = min(p, dur)
        return max(0.0, p)

    def _apply(self, now: float) -> None:
        tr = self.tr
        # a keys body plays only under the transport that names it (lanesVersion) and its song (both None with no song):
        # across a song change the two can disagree for a moment, and for a whole song whose lanes StruKture cannot send
        in_step = tr is not None and tr.get("lanesVersion") == self.keys_version and song_id(tr) == song_id(self.keys_body)
        can = tr is not None and bool(tr.get("live")) and not tr.get("stale") and self.offset() is not None and in_step
        if can:
            p = self.position_at(now)
            self.applied_mono = round(now + self.offset(), 6)
            self.applied_pos = round(p, 6)
            self.applied_at = now
        self.applying = bool(can)

    def _evaluate(self, now: float) -> None:
        p = self.position_at(now)
        if p is None or self.keys_body is None:
            return
        moods = (self.moods_msg or {}).get("moods") or []
        by_id = {l.get("id"): l for l in self.keys_body.get("lanes") or [] if isinstance(l, dict)}
        for r in self.rows:
            if r.get("status") not in ("ok", "no-keys"):
                continue
            lane = by_id.get(r["laneId"])
            v = lane_value(lane, self.keys_body, moods, p) if lane else None
            if v is None:
                continue
            x = r["lo"] + v * (r["hi"] - r["lo"])
            r["value"] = float(round(x)) if r.get("integer") else round(x, 6)
        if self.rows and self.out.verbose:
            shown = ", ".join("%s = %s" % (r["lane"], r["value"]) for r in self.rows if r.get("value") is not None)
            if shown:
                self.out.say("values", "at %.3f s: %s" % (p, shown), level="debug")

    def _lanes_in_step(self, now: float) -> None:
        tr = self.tr
        want = tr.get("lanesVersion") if tr else None
        if not want or want == self.keys_version:
            self.mismatch_since = None
            return
        if self.mismatch_since is None:
            self.mismatch_since = now
        started = self.begun_at.get(want)
        if started is not None and started >= self.mismatch_since:
            return
        if now - self.mismatch_since >= 1.0 and now - self.last_lanes_request >= 3.0:
            self.lanes_requests += 1
            self.last_lanes_request = now
            self.send({"v": 1, "type": "lanesRequest", "id": "l%d" % self.lanes_requests, "kind": "keys", "have": self.keys_version})
            self.out.say("lanes", "lanes %s announced but not here for 1 s %s asked for them" % (want, EM), level="debug")

    # -------------------------------------------------------------------------------------------- messages
    def _handle(self, t: float, msg: dict) -> None:
        kind = msg.get("type")
        if kind == "transport":
            self._on_transport(t, msg)
        elif kind == "time":
            t0 = self.ping_t0.pop(msg.get("id"), None)
            try:
                if t0 is not None:
                    self.add_sample(t0, float(msg["rxMono"]), float(msg["txMono"]), t)
                    self.ping_replies += 1
            except (KeyError, TypeError, ValueError):
                pass
            if not self.clock_said and self.ping_replies >= 8:
                self.clock_said = True
                c = self.clock_info()
                self.out.say("clock", "clock %s offset %+.3f ms, round trip %.2f ms (best of %d)" % (EM, c["offsetMs"], c["rttMs"], len(self.samples)), **c)
        elif kind == "lanesBegin":
            v = msg.get("version")
            self.transfers[v] = {"kind": msg.get("kind"), "parts": msg.get("parts"), "bytes": msg.get("bytes"), "data": [], "song": msg.get("song")}
            self.begun_at[v] = t
        elif kind == "lanesPart":
            tr = self.transfers.get(msg.get("version"))
            if tr is not None:
                if msg.get("i") != len(tr["data"]):
                    self.transfers.pop(msg.get("version"), None)
                    self.out.say("warn", "lanes %s: part %s came out of order %s dropped" % (msg.get("version"), msg.get("i"), EM), level="warn")
                else:
                    tr["data"].append(str(msg.get("data") or ""))
        elif kind == "lanesEnd":
            self._on_lanes_end(t, msg)
        elif kind == "lanesUnchanged":
            self.out.say("lanes", "lanes %s unchanged" % msg.get("version"), level="debug")
        elif kind == "moods":
            prev = self.moods_msg or {}
            changed = prev.get("version") != msg.get("version")
            self.moods_msg = msg            # the newest applies: keysVersion only says which keys body it was cut for
            if not changed and (prev.get("keysVersion"), prev.get("song")) != (msg.get("keysVersion"), msg.get("song")):
                self.out.say("moods", "moods %s again, for lanes %s" % (msg.get("version"), msg.get("keysVersion")), level="debug")
            if changed:
                up = [m for m in msg.get("moods") or [] if isinstance(m, dict) and isinstance(m.get("weight"), (int, float)) and m["weight"] > 0]
                names = ", ".join("%s %d %%" % (m.get("name"), round(m["weight"] * 100)) for m in up[:4])
                self.out.say("moods", "moods %s %s %d up%s" % (msg.get("version"), EM, len(up), " (%s)" % names if names else ""), version=msg.get("version"))
        elif kind == "role":
            self.role = msg.get("role")
            why = {"promoted": "the Unreal that drove the panel left", "taken-over": "another Unreal took it over",
                   "took-over": "it asked to take over"}.get(msg.get("reason"), msg.get("reason"))
            self.out.say("role", ("now driving the panel (%s)" if self.role == "primary" else "now watching (%s)") % why, role=self.role)
            if self.role == "primary":
                self.rows_sent_sig = None
                self._send_bindings()
        elif kind == "bye":
            self.bye_reason = msg.get("message") or msg.get("reason")
        elif kind == "error":
            self._on_error(msg)
        elif kind == "inspectRequest":
            self._on_inspect(msg)
        elif kind == "bakeRequest":
            self._on_bake(msg)
        elif kind == "bakeCancel":
            self._on_bake_cancel(msg)
        elif kind == "openAsset":
            self.send({"v": 1, "type": "ack", "id": msg.get("id"), "ok": True})
            self.out.say("open-asset", "OPEN IN UNREAL asked %s %s (the fake has no Sequencer; answered ok)" % (EM, msg.get("assetPath")))
        elif kind == "audioBegin":
            self._on_audio_begin(t, msg)
        elif kind == "audioChunk":
            self._on_audio_chunk(msg)
        elif kind == "audioEnd":
            self._on_audio_end(t, msg)
        elif kind == "welcome":
            pass
        else:
            self.out.say("message", "StruKture sent %s" % kind, level="debug")

    def _on_transport(self, t: float, msg: dict) -> None:
        seq = msg.get("seq")
        if not isinstance(seq, (int, float)):
            return
        if self.last_seq is not None and seq <= self.last_seq:
            self.seq_ok = False
            return
        if self.last_seq is not None and seq > self.last_seq + 1:
            self.seq_gaps += int(seq - self.last_seq - 1)
        self.last_seq = seq
        prev, prev_at = self.tr, self.tr_at
        self.transports += 1
        if self.arrivals:
            self.gaps.append((t - self.arrivals[-1]) * 1000.0)
        self.arrivals.append(t)
        if len(self.arrivals) > 100000:
            del self.arrivals[:50000]
        song = msg.get("song") if isinstance(msg.get("song"), dict) else None
        psong = (prev.get("song") or {}) if prev and isinstance(prev.get("song"), dict) else {}
        try:
            mono, pos, rate = float(msg["monoSec"]), float(msg["positionSec"]), float(msg.get("rate") or 1.0)
        except (KeyError, TypeError, ValueError):
            return
        if msg.get("playing"):
            self.ever_played = True
        # the extrapolation of the previous transport, against this one (a tick while playing at one rate, no seek)
        if prev is not None and prev.get("playing") and msg.get("playing") and msg.get("reason") == "tick" and not prev.get("stale") \
                and float(prev.get("rate") or 1.0) == rate and psong.get("id") == (song or {}).get("id"):
            err = pos - (float(prev["positionSec"]) + rate * max(0.0, mono - float(prev["monoSec"])))
            if abs(err) < 0.25:
                self.extrap.append((t, err * 1000.0))
                if len(self.extrap) > 100000:
                    del self.extrap[:50000]
        off = self.offset()
        if off is not None:
            self.delays.append(((t + off) - mono) * 1000.0)
            if len(self.delays) > 100000:
                del self.delays[:50000]
        self.tr, self.tr_at = msg, t
        self._say_transport(prev, msg)
        if prev is not None and prev.get("playing") and not msg.get("playing") and self.audio["state"] == "refused":
            self.audio["next_ask"] = t          # StruKture paused: the likeliest moment the show stopped - ask at once
        if prev is None or bool(prev.get("playing")) != bool(msg.get("playing")):
            self._audio_tick(t)

    def _say_transport(self, prev, msg) -> None:
        pos = float(msg.get("positionSec") or 0.0)
        live = "TEST LIVE on" if msg.get("live") else "TEST LIVE off"
        song = msg.get("song") if isinstance(msg.get("song"), dict) else None
        if prev is None:
            state = ("playing at %.3f\u00d7, %.3f s" % (float(msg.get("rate") or 1.0), pos)) if msg.get("playing") else "paused at %.3f s" % pos
            self.out.say("transport", "transport %s %s, %s%s" % (EM, state, live, "" if song else " (no song open)"), playing=bool(msg.get("playing")))
            return
        reason = msg.get("reason")
        psong = prev.get("song") if isinstance(prev.get("song"), dict) else None
        if (song or {}).get("id") != (psong or {}).get("id"):
            self.out.say("transport", "transport %s song \"%s\"" % (EM, (song or {}).get("name") or "none"), song=(song or {}).get("id"))
        if bool(prev.get("playing")) != bool(msg.get("playing")) and not msg.get("stale") and not prev.get("stale"):
            if msg.get("playing"):
                self.out.say("transport", "transport %s playing at %.3f\u00d7, %.3f s, %s" % (EM, float(msg.get("rate") or 1.0), pos, live), playing=True)
            else:
                self.out.say("transport", "transport %s paused at %.3f s" % (EM, pos), playing=False)
        elif reason == "seek":
            self.out.say("transport", "transport %s sought to %.3f s" % (EM, pos))
        if bool(prev.get("live")) != bool(msg.get("live")):
            self.out.say("transport", "transport %s %s" % (EM, "TEST LIVE on" if msg.get("live") else "TEST LIVE off: letting go"), live=bool(msg.get("live")))
        if bool(prev.get("stale")) != bool(msg.get("stale")):
            self.out.say("transport", "transport %s %s" % (EM, "StruKture's interface stopped answering %s holding" % EM if msg.get("stale")
                                                          else "StruKture's interface answers again %s following" % EM), level="warn" if msg.get("stale") else "info")
        if reason == "stopping":
            self.out.say("transport", "transport %s StruKture lets go (%s)" % (EM, live))

    def _on_lanes_end(self, t: float, msg: dict) -> None:
        v = msg.get("version")
        tr = self.transfers.pop(v, None)
        if tr is None or msg.get("aborted"):
            return
        text = "".join(tr["data"])
        if isinstance(tr.get("bytes"), int) and len(text.encode("utf-8")) != tr["bytes"]:
            self.out.say("warn", "lanes %s: %d bytes arrived, lanesBegin said %d" % (v, len(text.encode("utf-8")), tr["bytes"]), level="warn")
        if len(tr["data"]) != tr.get("parts"):
            self.out.say("warn", "lanes %s: %d parts arrived, lanesBegin said %s" % (v, len(tr["data"]), tr.get("parts")), level="warn")
        body = parse_line(text) if json_depth_ok(text, 64) else None
        if body is None:
            self.out.say("warn", "lanes %s did not make a JSON object %s dropped" % (v, EM), level="warn")
            return
        if tr.get("kind") == "baked":
            self.baked[v] = body
            if len(self.baked) > 8:
                self.baked.pop(next(iter(self.baked)))
            self.out.say("lanes", "lanes %s (baked, for BAKE) %s %d lanes" % (v, EM, len(body.get("lanes") or [])), level="debug")
            return
        self.keys_body, self.keys_version = body, v
        if self.keys_at is None:
            self.keys_at = t
        song = body.get("song") if isinstance(body.get("song"), dict) else None
        lanes = [l for l in body.get("lanes") or [] if isinstance(l, dict)]
        keyed = sum(1 for l in lanes if l.get("keys"))
        if song:
            head = "\"%s\", %s s" % (song.get("name"), song.get("durationSec"))
        else:
            head = "no song open"
        self.out.say("lanes", "lanes %s %s %s, %d lanes (%d with keys), %d groups" % (v, EM, head, len(lanes), keyed, len(body.get("groups") or [])),
                     version=v, lanes=len(lanes))
        self.rows = bind_lanes(body)
        self._send_bindings()

    def _send_bindings(self) -> None:
        sig = json.dumps([{k: r[k] for k in r if k != "value"} for r in self.rows], sort_keys=True)
        if sig != self.rows_sig:
            self.rows_sig = sig
            ok = [r for r in self.rows if r["status"] == "ok"]
            no_actor = [r for r in self.rows if r["status"] == "no-actor"]
            if self.rows:
                shown = ", ".join(r["lane"] for r in ok[:3]) + (" …" if len(ok) > 3 else "")
                self.out.say("bindings", "bindings %s %d bound%s, %d with no actor in the fake level" % (
                    EM, len(ok), " (%s)" % shown if ok else "", len(no_actor)), bound=len(ok), noActor=len(no_actor))
        if self.role != "primary" or sig == self.rows_sent_sig:
            return
        self.rows_sent_sig = sig
        self.bindings_rev += 1
        song = (self.keys_body or {}).get("song")
        self.send({"v": 1, "type": "bindings", "rev": self.bindings_rev, "song": song.get("id") if isinstance(song, dict) else None,
                   "lanesVersion": self.keys_version, "rows": self.rows[:5000]})

    def _on_error(self, msg: dict) -> None:
        code = msg.get("code")
        a = self.audio
        if msg.get("id") is not None and msg.get("id") == a.get("id") and a["state"] in ("asked", "receiving"):
            if code == "show-running":
                wait = self._audio_backoff()
                # StruKture's message names what sends the show ("StruKture is sending the show (Art-Net timecode out is
                # sending) - ask for the audio again once it is stopped"): say that part, then when the fake asks again
                why = str(msg.get("message") or "StruKture is sending the show").split(" %s ask " % EM)[0]
                self.out.say("audio", "audio refused %s %s; asking again in %d s, or at once when it pauses" % (EM, why, wait),
                             level="info" if a["refused"] <= 1 else "debug")
            else:
                a.update(state="failed", result={"ok": False, "error": msg.get("message") or code, "code": code})
                self.out.say("audio", "audio refused %s %s" % (EM, msg.get("message") or code), level="warn", code=code)
            return
        self.out.say("error", "StruKture says (%s): %s" % (code, msg.get("message") or ""), level="warn", code=code)

    def _on_inspect(self, msg: dict) -> None:
        try:
            limit = int(msg.get("maxProperties") or 2000)
        except (TypeError, ValueError):
            limit = 2000
        ans = inspect_answer(msg.get("id"), self.o.level, str(msg.get("filter") or ""), max(1, limit))
        self.send(ans)
        self.inspects += 1
        self.out.say("inspect", "inspect asked %s answered with %d actors, %d properties (the fake level)" % (EM, len(ans["actors"]), ans["propertiesListed"]))

    # -------------------------------------------------------------------------------------------- audio
    def _audio_backoff(self) -> int:
        """A show-running refusal (or abort): no message says when the show stops, and each refusal is a line in StruKture's
        LOG, so the next ask waits 2 s, then twice as long after each further refusal, up to 30 s (a pause asks at once)."""
        a = self.audio
        a["refused"] += 1
        a["backoff"] = a.get("backoff", 0) + 1
        wait = min(30, 2 ** a["backoff"])
        a.update(state="refused", next_ask=time.perf_counter() + wait)
        return wait

    def want_audio(self, song_id: str) -> None:
        a = self.audio
        if a["state"] in ("idle", "failed") or (a["state"] == "done" and a["song"] != song_id):
            a.update(state="pending", song=song_id, next_ask=0.0, result=None if a["state"] != "done" or a["song"] != song_id else a["result"])

    def _audio_tick(self, now: float) -> None:
        a = self.audio
        if self.o.audio and a["state"] == "idle" and self.tr is not None:
            song = self.tr.get("song") if isinstance(self.tr.get("song"), dict) else None
            if song and song.get("id"):
                a.update(state="pending", song=song["id"])
        if a["state"] not in ("pending", "refused") or self.role != "primary" or self.tr is None:
            return
        if self.tr.get("playing") or now < a["next_ask"]:
            return
        self.audio_n += 1
        a.update(state="asked", id="a%d" % self.audio_n, asked=a["asked"] + 1, chunks=[], got=0, begin=None, seq=0, t=now)
        self.send({"v": 1, "type": "audioRequest", "id": a["id"], "song": a["song"], "offset": 0})

    def _on_audio_begin(self, t: float, msg: dict) -> None:
        a = self.audio
        if msg.get("id") != a.get("id"):
            return
        a.update(state="receiving", begin=msg, chunks=[], got=0, seq=0, t=t)
        size = msg.get("size") or 0
        self.out.say("audio", "audio %s receiving %s (%.1f MB)" % (EM, msg.get("name"), size / 1048576.0), level="debug")

    def _on_audio_chunk(self, msg: dict) -> None:
        a = self.audio
        if msg.get("id") != a.get("id") or a["state"] != "receiving":
            return
        try:
            data = base64.b64decode(str(msg.get("data") or ""), validate=True)
        except (ValueError, TypeError):
            data = None
        if data is None or msg.get("seq") != a["seq"] or msg.get("offset") != a["got"] or len(data) != msg.get("bytes"):
            a.update(state="failed", result={"ok": False, "error": "chunk %s did not follow (seq, offset or size)" % msg.get("seq")})
            self.send({"v": 1, "type": "audioCancel", "id": a["id"]})
            self.out.say("audio", "audio %s chunk %s did not follow %s cancelled" % (EM, msg.get("seq"), EM), level="warn")
            return
        a["chunks"].append(data)
        a["got"] += len(data)
        a["seq"] += 1

    def _on_audio_end(self, t: float, msg: dict) -> None:
        a = self.audio
        if msg.get("id") != a.get("id") or a["state"] != "receiving":
            return
        if msg.get("aborted"):
            if msg.get("reason") == "show-running":
                wait = self._audio_backoff()
                a.update(result=None)
                self.out.say("audio", "audio %s StruKture stopped the transfer (show-running); asking again in %d s, or at once when it pauses"
                             % (EM, wait), level="warn")
            else:
                a.update(state="failed", result={"ok": False, "error": "aborted: %s" % msg.get("reason")})
                self.out.say("audio", "audio %s StruKture stopped the transfer (%s)" % (EM, msg.get("reason")), level="warn")
            return
        begin = a["begin"] or {}
        data = b"".join(a["chunks"])
        sha = hashlib.sha256(data).hexdigest()
        seconds = t - (a["t"] or t)
        ok = len(data) == begin.get("size") == msg.get("size") and sha == begin.get("sha256") == msg.get("sha256")
        saved = None
        if ok and self.o.cache:
            try:
                folder = Path(self.o.cache)
                folder.mkdir(parents=True, exist_ok=True)
                saved = folder / ("%s.%s" % (sha, begin.get("ext") or "bin"))
                saved.write_bytes(data)
            except OSError as e:
                self.out.say("audio", "audio %s could not save it in %s: %s" % (EM, self.o.cache, e), level="warn")
                saved = None
        a.update(state="done" if ok else "failed", chunks=[], backoff=0,
                 result={"ok": ok, "bytes": len(data), "seconds": round(seconds, 3), "sha256": sha, "name": begin.get("name"),
                         "ext": begin.get("ext"), "path": str(saved) if saved else None,
                         "error": None if ok else "the file's size or sha256 is not what StruKture announced"})
        mb = len(data) / 1048576.0
        if ok:
            self.out.say("audio", "audio %s %s, %.1f MB in %.2f s (%.1f MB/s), sha256 matches%s" % (
                EM, begin.get("name"), mb, seconds, mb / seconds if seconds > 0 else 0.0, " %s saved as %s" % (EM, saved) if saved else ""),
                bytes=len(data), seconds=round(seconds, 3))
        else:
            self.out.say("audio", "audio %s %s: the size or sha256 differs from what StruKture announced" % (EM, begin.get("name")), level="warn")

    # -------------------------------------------------------------------------------------------- bake
    def _on_bake(self, msg: dict) -> None:
        rid = msg.get("id")
        ev = threading.Event()
        self.bake_cancel[rid] = ev
        th = threading.Thread(target=self._bake, args=(msg, ev), name="bake-" + str(rid), daemon=True)
        self.bake_threads[rid] = th
        th.start()

    def _on_bake_cancel(self, msg: dict) -> None:
        """bakeCancel: its ok ack ends the bake in StruKture, so it goes only once the bake has stopped (its thread done,
        nothing half-written); a bake that is not running, or will not stop in 4 s (the ack's deadline is 5 s), is ok:false
        and ends with its own bakeReport."""
        bake, cid = msg.get("bake"), msg.get("id")
        ev, th = self.bake_cancel.get(bake), self.bake_threads.get(bake)
        self.out.say("bake", "bake %s cancel asked" % bake)
        if ev is None or th is None or not th.is_alive():
            self.send({"v": 1, "type": "ack", "id": cid, "ok": False, "error": "no bake %s is running" % bake})
            return
        ev.set()

        def ack_when_stopped() -> None:
            th.join(4.0)
            if th.is_alive():
                self.send({"v": 1, "type": "ack", "id": cid, "ok": False, "error": "the bake %s did not stop in 4 s; its report follows" % bake})
            else:
                self.send({"v": 1, "type": "ack", "id": cid, "ok": True})

        threading.Thread(target=ack_when_stopped, name="cancel-" + str(bake), daemon=True).start()

    def _wait(self, pred, timeout: float, cancel=None) -> bool:
        deadline = time.perf_counter() + timeout
        while time.perf_counter() < deadline and not self.stop_event.is_set() and not (cancel is not None and cancel.is_set()):
            with self.lock:
                if pred():
                    return True
            time.sleep(0.01)
        with self.lock:
            return bool(pred())

    def _bake(self, req: dict, cancel: threading.Event) -> None:
        rid, name = req.get("id"), str(req.get("assetName") or "")
        started = time.perf_counter()
        fps_r = req.get("fpsRational") if isinstance(req.get("fpsRational"), list) and len(req.get("fpsRational")) == 2 else None
        fps = float(req.get("fps") or 30.0)
        num, den = (int(fps_r[0]), int(fps_r[1])) if fps_r else (int(round(fps * 1000)), 1000)
        audio_on = bool(req.get("includeAudio"))
        head = "bake asked %s %s at %d/%d fps, audio %s" % (EM, name, num, den, "on" if audio_on else "off")
        path = "/Game/StruKtureFake/" + name

        def report(**fields) -> None:
            self.send({"v": 1, "type": "bakeReport", "id": rid, **fields})
            with self.lock:
                self.bakes += 1

        def cancelled() -> bool:
            if cancel.is_set():
                report(ok=False, code="cancelled", assetPath=path, message="StruKture cancelled the bake")
                self.out.say("bake", head + " %s cancelled" % EM)
                return True
            return False

        if not ASSET_NAME.fullmatch(name):
            report(ok=False, code="error", message="the asset name must be 1 to 64 letters, digits, _ or -")
            self.out.say("bake", head + " %s refused: a bad asset name" % EM, level="warn")
            return
        if self.o.fail_bake:
            report(ok=False, code="error", assetPath=path, message="the fake was told to fail")
            self.out.say("bake", head + " %s answered \"error\" (--fail-bake)" % EM)
            return
        song = req.get("song") if isinstance(req.get("song"), dict) else {}
        with self.lock:
            existing = self.assets.get(name)
            if existing is None and self.o.bake_exists:
                existing = self.assets[name] = {"songId": song.get("id"), "songName": song.get("name"), "project": "StruKture fake",
                                                "bakedAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(time.time() - 3600)),
                                                "lanesVersion": req.get("lanesVersion"), "editedInSequencer": False, "revision": "1"}
        # replace only the asset at expect.assetPath while it is at expect.revision ("" = it has no revision); StruKture
        # never sends replace:true without expect - anything else is "exists" again, with what the asset holds now
        expect = req.get("expect") if isinstance(req.get("expect"), dict) else None
        if existing is not None and (not req.get("replace") or expect is None or str(expect.get("revision")) != existing.get("revision", "")
                                     or expect.get("assetPath") != path):
            why = "%s exists" % path if not req.get("replace") else "%s is at revision %s, not the one StruKture expected" % (path, existing.get("revision") or "(none)")
            report(ok=False, code="exists", assetPath=path, existing=dict(existing), message=why)
            self.out.say("bake", head + " %s answered \"exists\"" % EM)
            return
        # the baked body the request names (StruKture pushed it just before; ask for it when it is not here)
        version = req.get("lanesVersion")
        if not self._wait(lambda: version in self.baked, 0.5, cancel):
            if cancelled():
                return
            with self.lock:
                self.lanes_requests += 1
                self.send({"v": 1, "type": "lanesRequest", "id": "l%d" % self.lanes_requests, "kind": "baked", "have": None})
            if not self._wait(lambda: version in self.baked, 10.0, cancel):
                if cancelled():
                    return
                report(ok=False, code="stale-lanes", assetPath=path, lanesVersion=version,
                       message="the fake does not hold the lanes %s after asking for them" % version)
                self.out.say("bake", head + " %s answered \"stale-lanes\"" % EM, level="warn")
                return
        with self.lock:
            body = self.baked[version]
        notes = []
        audio = {"included": False, "assetPath": None, "sha256": None}
        if audio_on and isinstance(req.get("audio"), dict):
            want_sha = req["audio"].get("sha256")
            with self.lock:
                have = self.audio["result"] if self.audio["state"] == "done" else None
                if not (have and have.get("sha256") == want_sha):
                    self.want_audio(song.get("id"))
            # a bakeProgress at least every 10 s while the audio comes (StruKture gives a bake up after 30 s of silence)
            audio_until = time.perf_counter() + 120.0
            while not self._wait(lambda: self.audio["state"] in ("done", "failed", "refused"), 5.0, cancel):
                if cancel.is_set() or self.stop_event.is_set() or time.perf_counter() >= audio_until:
                    break
                self.send({"v": 1, "type": "bakeProgress", "id": rid, "progress": 0.1, "stage": "fetching the song's audio"})
            with self.lock:
                st, res = self.audio["state"], self.audio["result"]
            if st == "done" and res and res.get("sha256") == want_sha:
                audio = {"included": True, "assetPath": "/Game/StruKtureFake/Audio/" + name, "sha256": res["sha256"]}
            elif st == "refused":
                notes.append("no audio: StruKture was sending the show")
                with self.lock:
                    self.audio.update(state="idle")
            else:
                notes.append("no audio: %s" % ((res or {}).get("error") or "it did not arrive"))
        if cancelled():
            return
        self.send({"v": 1, "type": "bakeProgress", "id": rid, "progress": 0.2, "stage": "binding"})
        rows = bind_lanes(body)
        if cancelled():
            return
        self.send({"v": 1, "type": "bakeProgress", "id": rid, "progress": 0.6, "stage": "writing keys"})
        bsong = body.get("song") if isinstance(body.get("song"), dict) else {}
        duration = float(bsong.get("durationSec") or 0.0)
        frames = int(math.floor(duration * num / den + 1e-9)) + 1 if duration > 0 else 0
        moods = body.get("moods") or []
        by_id = {l.get("id"): l for l in body.get("lanes") or [] if isinstance(l, dict)}
        self.send({"v": 1, "type": "bakeProgress", "id": rid, "progress": 0.9, "stage": "checking every frame"})
        lanes_rep, used_baked, moods_up = [], False, False
        last_progress = time.perf_counter()
        for r in rows:
            if r["status"] != "ok":
                continue
            lane = by_id.get(r["laneId"]) or {}
            baked_keys = lane.get("keysMoodBaked")
            if isinstance(baked_keys, list):
                used_baked = True
                track, lane_moods, keys = dict(lane, keys=baked_keys), [], baked_keys
            else:
                track, lane_moods, keys = lane, moods, lane.get("keys") or []
            if isinstance(lane.get("moodsUp"), (int, float)) and lane["moodsUp"] > 0:
                moods_up = True
            for k in range(frames):
                if k % 500 == 0:
                    if cancelled():
                        return
                    if time.perf_counter() - last_progress > 5.0:
                        last_progress = time.perf_counter()
                        self.send({"v": 1, "type": "bakeProgress", "id": rid, "progress": 0.9, "stage": "checking every frame of %s" % r["lane"]})
                lane_value(track, body, lane_moods, k * den / num)
            lanes_rep.append({"laneId": r["laneId"], "lane": r["lane"], "target": r["target"], "laneKeys": len(lane.get("keys") or []),
                              "unrealKeys": len(keys), "maxError": 0.0, "atSec": 0.0, "selfCheck": "ok"})
            if r["actor"] == "PointLight1" and "PointLight1" not in " ".join(notes):
                notes.append("PointLight1 is Static: set the light to Movable, or it will not animate")
        skipped = [{"laneId": r["laneId"], "lane": r["lane"], "why": r["note"] or r["status"]} for r in rows if r["status"] != "ok"]
        with self.lock:
            revision = str(int(existing["revision"]) + 1) if existing else "1"
            self.assets[name] = {"songId": song.get("id"), "songName": song.get("name"), "project": "StruKture fake",
                                 "bakedAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()), "lanesVersion": version,
                                 "editedInSequencer": False, "revision": revision}
        start_tc = str(req.get("tcOffset") or "00:00:00:00") if req.get("startAt") == "timecode" else "00:00:00:00"
        worst = {"laneId": lanes_rep[0]["laneId"] if lanes_rep else None, "maxError": 0.0, "atSec": 0.0}
        report(ok=True, assetPath=path, revision=revision, lanesVersion=version, fps=[num, den], frames=frames, startTimecode=start_tc,
               seconds=round(time.perf_counter() - started, 3), moods=("baked" if moods_up else "none-up") if used_baked or moods else "raw",
               audio=audio, worst=worst, lanes=lanes_rep, skipped=skipped,
               selfCheck={"frames": frames, "maxError": 0.0, "atSec": 0.0, "passed": True, "reference": "keysMoodBaked"}, notes=notes)
        self.out.say("bake", head + " %s answered ok: %d lanes, worst 0 (the fake writes nothing in Unreal)" % (EM, len(lanes_rep)))

    # -------------------------------------------------------------------------------------------- the end
    def _checks(self) -> dict:
        c = {}

        def chk(name, ok, value, want):
            c[name] = {"ok": ok, "value": value, "want": want}

        chk("paired", self.paired, self.paired, "yes")
        chk("serverProof", self.proof_ok, self.proof_ok, "right")
        first_song = (self.tr or {}).get("song") if self.tr else None
        if self.keys_at is not None:
            chk("lanes", self.keys_at - self.welcome_at <= 2.0, round((self.keys_at - self.welcome_at) * 1000.0, 1), "a keys body within 2 s of the welcome")
        elif not first_song:
            chk("lanes", None, "no song open", "a keys body within 2 s of the welcome")
        else:
            chk("lanes", False, "none", "a keys body within 2 s of the welcome")
        span = self.arrivals[-1] - self.arrivals[0] if len(self.arrivals) > 1 else 0.0
        rate = (len(self.arrivals) - 1) / span if span > 0 else 0.0
        chk("transport cadence", rate >= 15.0, round(rate, 1), "15 or more a second")
        worst_gap = max(self.gaps) if self.gaps else None
        chk("longest gap", worst_gap is not None and worst_gap <= 250.0, round(worst_gap, 1) if worst_gap is not None else None, "250 ms or less")
        chk("seq rising", self.seq_ok, self.seq_ok, "strictly rising")
        best = self.best_sample()
        rtt = best[1] * 1000.0 if best else None
        chk("clock", len(self.samples) >= 4 and rtt is not None and rtt <= 50.0,
            "%d samples, best round trip %s ms" % (len(self.samples), "%.2f" % rtt if rtt is not None else "?"), "4 or more samples, best round trip 50 ms or less")
        errs = [abs(e) for _, e in self.extrap]
        if not self.ever_played or not errs:
            chk("extrapolation", None, "StruKture never played", "median 2 ms or less, worst 20 ms or less")
        else:
            med, worst = statistics.median(errs), max(errs)
            chk("extrapolation", med <= 2.0 and worst <= 20.0, "median %.3f ms, worst %.3f ms" % (med, worst), "median 2 ms or less, worst 20 ms or less")
        if self.delays:
            med = statistics.median(self.delays)
            chk("one-way delay", med <= 20.0, round(med, 3), "median 20 ms or less")
        else:
            chk("one-way delay", None, "no clock sample", "median 20 ms or less")
        if self.o.audio:
            res = self.audio["result"]
            if self.role != "primary":
                chk("audio sha256", False, "watching", "the song's audio, its sha256 matching (needs --primary: only the Unreal that drives the panel gets audio)")
            elif not first_song:
                chk("audio sha256", None, "no song open", "the song's audio, its sha256 matching")
            else:
                chk("audio sha256", bool(res and res.get("ok")), (res or {}).get("error") or ("matches" if res else self.audio["state"]), "the song's audio, its sha256 matching")
        return c

    def summary_obj(self) -> dict:
        gaps = self.gaps
        errs = [abs(e) for _, e in self.extrap]
        res = self.audio["result"]
        return {
            "event": "summary", "paired": self.paired, "role": self.role, "version": (self.welcome or {}).get("version"),
            "host": (self.welcome or {}).get("host"), "transports": self.transports, "seqMonotonic": self.seq_ok, "seqGaps": self.seq_gaps,
            "cadenceMedianMs": round(statistics.median(gaps), 2) if gaps else None, "cadenceWorstMs": round(max(gaps), 2) if gaps else None,
            "extrapolationMedianMs": round(statistics.median(errs), 3) if errs else None,
            "extrapolationWorstMs": round(max(errs), 3) if errs else None,
            "delayMedianMs": round(statistics.median(self.delays), 3) if self.delays else None,
            "lanesVersion": self.keys_version, "lanes": len((self.keys_body or {}).get("lanes") or []),
            "clock": self.clock_info(), "inspectAnswered": self.inspects, "bakeAnswered": self.bakes,
            "audio": {"ok": bool(res and res.get("ok")), "bytes": (res or {}).get("bytes"), "seconds": (res or {}).get("seconds")} if self.o.audio else None,
            "checks": getattr(self, "checks", {}),
        }

    def _summary(self, refused_as_expected: bool = False) -> None:
        checks = getattr(self, "checks", {})
        if self.out.json:
            obj = self.summary_obj()
            if refused_as_expected:
                obj["refusedAsExpected"] = True
            self.out.obj(obj)
            return
        if refused_as_expected:
            self.out.say("summary", "SUMMARY %s paired no; the wrong token was refused, as it should be" % EM, level="result")
        else:
            gaps = self.gaps
            errs = [abs(e) for _, e in self.extrap]
            c = self.clock_info()
            res = self.audio["result"]
            audio = "" if not self.o.audio else "; audio " + ("ok" if res and res.get("ok") else (res or {}).get("error") or self.audio["state"])
            self.out.say("summary", "SUMMARY %s paired %s; transports %d (longest gap %s ms, seq gaps %d); clock offset %s ms, best round trip %s ms; "
                         "extrapolation %s ms median; lanes %s (%d lanes); inspect %d; bake %d%s" % (
                             EM, "yes" if self.paired else "no", self.transports, "%.0f" % max(gaps) if gaps else "-", self.seq_gaps,
                             "%+.3f" % c["offsetMs"] if c["offsetMs"] is not None else "-", "%.2f" % c["rttMs"] if c["rttMs"] is not None else "-",
                             "%.1f" % statistics.median(errs) if errs else "-", self.keys_version or "none",
                             len((self.keys_body or {}).get("lanes") or []), self.inspects, self.bakes, audio), level="result")
        if self.o.check:
            failed = ["%s (%s, want %s)" % (k, v["value"], v["want"]) for k, v in checks.items() if v["ok"] is False]
            self.out.say("checks", "CHECKS %s all passed" % EM if not failed else "CHECKS %s failed: %s" % (EM, "; ".join(failed)), level="result")


# ---------------------------------------------------------------------------------------------- discovery and the token
def local_addresses() -> set:
    out = {"127.0.0.1", "localhost", "::1"}
    try:
        out.update(socket.gethostbyname_ex(socket.gethostname())[2])
    except OSError:
        pass
    return out


def token_files() -> list:
    out = []
    for env in ("APPDATA", "LOCALAPPDATA"):
        if os.environ.get(env):
            out.append(Path(os.environ[env]) / "StruKture" / "unreal-bridge.json")
    home = Path.home()
    out += [home / "Library" / "StruKture" / "unreal-bridge.json", home / ".config" / "StruKture" / "unreal-bridge.json"]
    return out


def stdin_is_a_terminal() -> bool:
    """A person can type here (on Windows a redirected NUL also says isatty: the console must answer too)."""
    try:
        if sys.stdin is None or not sys.stdin.isatty():
            return False
    except (AttributeError, ValueError):
        return False
    if os.name != "nt":
        return True
    try:
        import ctypes
        import msvcrt
        mode = ctypes.c_uint32()
        return bool(ctypes.windll.kernel32.GetConsoleMode(msvcrt.get_osfhandle(sys.stdin.fileno()), ctypes.byref(mode)))
    except (ImportError, AttributeError, OSError, ValueError):
        return False


def find_token(opts, host_is_local: bool, interactive: bool = True, host_given: bool = True):
    """(normalized token or None, where it came from). StruKture's own unreal-bridge.json is read only for the StruKture on
    this computer: when --host names this computer, or with no --host while that file says its bridge is running here (a
    StruKture installed on the Unreal computer must never lend its token to a run aimed at the show's StruKture)."""
    if opts.token:
        return normalize_token(opts.token), "the --token argument"
    env = os.environ.get("STRUKTURE_BRIDGE_TOKEN")
    if env:
        return normalize_token(env), "STRUKTURE_BRIDGE_TOKEN"
    if host_is_local or not host_given:
        for f in token_files():
            try:
                data = json.loads(f.read_text(encoding="utf-8"))
                t = data.get("token")
            except (OSError, ValueError, AttributeError):
                continue
            if not host_is_local and data.get("running") is not True:
                continue                    # no --host: only a StruKture whose bridge runs on this computer
            if isinstance(t, str) and is_token(normalize_token(t)):
                return normalize_token(t), "%s (the StruKture on this computer)" % f
    if interactive and stdin_is_a_terminal():
        try:
            t = getpass.getpass("bridge token (StruKture %s Settings %s UNREAL BRIDGE shows it): " % (GT, GT))
        except (EOFError, KeyboardInterrupt):
            t = ""
        if t.strip():
            return normalize_token(t), "the prompt"
    return None, None


def local_bridge():
    """This computer's StruKture bridge while it runs, from its unreal-bridge.json: (port, tokenId, the file) or None. On
    StruKture's own computer that file finds it, not the beacon: the beacon's copy to 127.0.0.1 is one unicast datagram,
    and Windows hands it to one of the sockets bound to the beacon port only (StruKture Link's, when it listens there).
    The bridge always listens on 127.0.0.1, whatever network it is set to."""
    for f in token_files():
        try:
            data = json.loads(f.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            continue
        if not isinstance(data, dict) or data.get("running") is not True:
            continue
        t, port = data.get("token"), data.get("port")
        if isinstance(t, str) and is_token(normalize_token(t)) and isinstance(port, int) and not isinstance(port, bool) and 1 <= port <= 65535:
            return port, token_id(normalize_token(t)), str(f)
    return None


_BEACON_APP = re.compile(rb'"app"\s*:\s*"StruKture"')     # checked on the bytes, before anything is parsed


def _loopback(address) -> bool:
    return str(address).startswith("127.")


def pick_beacon(beacons: list, my_token_id, wrong_token: bool = False):
    """(the beacon to connect to, or None, and why not): the one StruKture whose tokenId is this token's - never a guess
    (with --wrong-token and no token of its own, the only StruKture heard). Its "address" is the one to connect to."""
    mine = [b for b in beacons if my_token_id and b.get("tokenId") == my_token_id]
    if wrong_token and not mine:
        mine = list(beacons)
    if not mine:
        return None, "no StruKture with this token answered %s check the token, or pass --host <address>" % EM
    # a session heard at 127.0.0.1 is the StruKture on this computer: connect there, whatever else carried the tokenId
    # (its bridge always listens on 127.0.0.1, and no other computer can sit between two programs on this one)
    here = [b for b in mine if any(_loopback(a) for a in b.get("_addresses") or [b.get("address")])]
    if len(here) == 1:
        return dict(here[0], address="127.0.0.1"), ""
    if len(mine) > 1:
        return None, "several StruKture computers answered %s pass --host <address>" % EM
    # a beacon is not authenticated: one session heard at two network addresses may be a copy sent from another computer
    others = sorted(a for a in mine[0].get("_addresses") or [] if not _loopback(a))
    if len(others) > 1:
        return None, "one StruKture session answered from %s %s pass --host <address> (the one you know is StruKture's)" % (" and ".join(others), EM)
    return (dict(mine[0], address=others[0]) if others else mine[0]), ""


def discover(out: Out, port: int, seconds: float, my_token_id, bind: str = "") -> list:
    """Every StruKture beacon heard on UDP `port` in `seconds`, one per session (the newest, with every address it was heard
    from in "_addresses"; pick_beacon chooses among them). It listens the whole time, also once this token's StruKture is
    heard: a beacon is not authenticated, and with an Unreal driving its panel the real one comes only every 10 s, so
    stopping at the first one could take a copy sent from another computer for it. `bind` "" hears the network's
    broadcasts; the tests bind 127.0.0.1 (a loopback socket never brings up a firewall prompt)."""
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    if hasattr(socket, "SO_REUSEPORT"):
        try:
            s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEPORT, 1)
        except OSError:
            pass
    s.setsockopt(socket.SOL_SOCKET, socket.SO_BROADCAST, 1)
    try:
        s.bind((bind, port))
    except OSError as e:
        s.close()
        raise Refused(3, "could not listen for the beacon on UDP %d %s %s" % (port, EM, e.strerror or e))
    s.settimeout(0.2)
    found: dict = {}
    deadline = time.perf_counter() + seconds
    try:
        while time.perf_counter() < deadline:
            try:
                data, addr = s.recvfrom(4096)
            except socket.timeout:
                continue
            except OSError:
                continue
            if len(data) > 1500 or not _BEACON_APP.search(data):
                continue
            text = data.decode("utf-8", errors="replace")
            b = parse_line(text) if json_depth_ok(text, 32) else None
            if b is None or b.get("type") != "beacon":
                continue
            key = b.get("session") or (b.get("address"), b.get("bridgePort"))
            at = str(b.get("address", ""))
            prev = found.get(key)
            addresses = set(prev.get("_addresses") or []) if prev else set()
            fresh = prev is None or (bool(at) and at not in addresses)  # each address a session is heard at is listed
            addresses.add(at)
            b["_addresses"] = sorted(a for a in addresses if a)
            found[key] = b
            if fresh:
                match = "token not checked" if not my_token_id else ("token matches" if b.get("tokenId") == my_token_id else "another token")
                out.say("found", "%s %s %s:%s %s project %s %s StruKture %s %s %s" % (
                    b.get("host"), EM, b.get("address"), b.get("bridgePort"), EM, b.get("project") or "(none)", EM, b.get("version"), EM, match),
                    host=b.get("host"), address=b.get("address"), bridgePort=b.get("bridgePort"), tokenMatches=b.get("tokenId") == my_token_id)
    finally:
        s.close()
    return list(found.values())


# ---------------------------------------------------------------------------------------------- the conformance fixture
def run_conformance(path, out: Out) -> int:
    """Every section of eval3_conformance.json through this file's evaluator: 0 when every case agrees, else 1."""
    try:
        x = json.loads(Path(path).read_text(encoding="utf-8"))
    except (OSError, ValueError) as e:
        out.say("conformance", "conformance %s could not read %s: %s" % (EM, path, e), level="error")
        return 5
    cases, diffs = 0, []

    def close(a, b):
        return isinstance(a, (int, float)) and isinstance(b, (int, float)) and abs(a - b) <= 1e-12 * max(1.0, abs(b))

    def case(name, problems):
        nonlocal cases
        cases += 1
        if problems:
            diffs.append("%s: %s" % (name, problems[0]))

    k1, bs = x["segment"]["k1"], x["segment"]["b"]
    for m in x.get("modes", []):
        key = m["key"]
        mode = key[2] if len(key) > 2 else None
        label = repr(mode) if len(key) > 2 else "(no mode)"
        p = []
        tau = bend_tau(mode)
        if (m["tau"] is None) != math.isnan(tau) or (m["tau"] is not None and tau != m["tau"]):
            p.append("tau %r, StruKture %r" % (tau, m["tau"]))
        sl = ease_slopes(mode)
        if (list(sl) if sl is not None else None) != m["slopes"]:
            p.append("slopes %r, StruKture %r" % (sl, m["slopes"]))
        case("mode " + label, p)
        for smooth, side in ((True, m["smooth"]), (False, m["linear"])):
            p = []
            if segment_kind(mode, smooth) != side["plays"]:
                p.append("plays %s, StruKture %s" % (segment_kind(mode, smooth), side["plays"]))
            for b, want in zip(bs, side["v"]):
                got = segment_value(key, k1, b, smooth)
                if not close(got, want):
                    p.append("at beat %r %r, StruKture %r" % (b, got, want))
                    break
            case("mode %s (smooth %s)" % (label, smooth), p)
    for lane in x.get("lanes", []):
        p = []
        for b, want in zip(lane["b"], lane["v"]):
            got = sample_keys_scan(lane["keys"], b, lane["smooth"])
            got2 = sample_keys_sorted(lane["keys"], b, lane["smooth"]) if lane.get("sorted") else got
            if not close(got, want) or not close(got2, want):
                p.append("at beat %r %r, StruKture %r" % (b, got, want))
                break
        case("lane %s (smooth %s)" % (lane["name"], lane["smooth"]), p)
    for t in x.get("timing", []):
        p = ["at %r s %r, StruKture %r" % (s, beat_at(s, t["beatDur"], t["tempoMap"]), w)
             for s, w in zip(t["s"], t["beat"]) if not close(beat_at(s, t["beatDur"], t["tempoMap"]), w)]
        case("timing " + t["name"], p)
    for c in x.get("moodKeys", []):
        got = mood_key_of(c["lane"])
        case("mood key %r" % c["lane"].get("name"), [] if got == c["key"] else ["%r, StruKture %r" % (got, c["key"])])
    for c in x.get("moods", []):
        p = ["at %r %r, StruKture %r" % (v, apply_moods(c["key"], v, c["moods"]), w)
             for v, w in zip(c["in"], c["out"]) if not close(apply_moods(c["key"], v, c["moods"]), w)]
        case("moods " + c["name"], p)
    for c in x.get("tracks", []):
        tm = c["timing"]
        p = []
        for s, w in zip(c["s"], c["v"]):
            got = track_value_at(c["track"], tm["beatDur"], tm["tempoMap"], c["moods"], s, c["constant"])
            if not close(got, w):
                p.append("at %r s %r, StruKture %r" % (s, got, w))
                break
        case("track " + c["name"], p)
    if not diffs:
        out.say("conformance", "conformance %s every case agrees (%d cases)" % (EM, cases), level="result", cases=cases)
        return 0
    out.say("conformance", "conformance %s %d of %d cases differ" % (EM, len(diffs), cases), level="result", cases=cases, differ=len(diffs))
    for d in diffs[:10]:
        out.say("conformance", "  " + d, level="result")
    return 1


# ---------------------------------------------------------------------------------------------- the command line
class ArgsError(Exception):
    pass


class _Parser(argparse.ArgumentParser):
    def error(self, message):
        raise ArgsError(message)


def parse_args(argv):
    p = _Parser(prog="unreal_bridge_fake.py", description="A pretend Unreal for StruKture's UNREAL BRIDGE: it checks the network, "
                "the bridge token and the protocol, with no Unreal.")
    p.add_argument("--discover", action="store_true", help="list every StruKture beacon heard in %d s, and this computer's own "
                   "StruKture bridge from its unreal-bridge.json, then exit (one with an Unreal driving its panel beacons every 10 s)" % DISCOVER_SECONDS)
    p.add_argument("--host", help="StruKture's address (default: this computer's StruKture when its unreal-bridge.json says its bridge "
                   "runs with this token, else the StruKture whose beacon carries this token)")
    p.add_argument("--port", type=int, default=DEFAULT_PORT, help="the bridge port (default %d)" % DEFAULT_PORT)
    p.add_argument("--token", help="the bridge token (better: STRUKTURE_BRIDGE_TOKEN, or let the script ask)")
    p.add_argument("--client-id", help="this fake's client id (default: one per computer)")
    p.add_argument("--primary", action="store_true", help="ask to drive the panel (default: watch)")
    p.add_argument("--take-over", action="store_true", help="take the panel from the Unreal driving it")
    p.add_argument("--seconds", type=float, help="run this long after pairing (default: until Ctrl+C)")
    p.add_argument("--audio", action="store_true", help="fetch the song's audio while StruKture is stopped (needs --primary)")
    p.add_argument("--cache", help="keep fetched audio in this folder, as <sha256>.<ext>")
    p.add_argument("--fetch-audio", metavar="DIR", help="--audio --cache DIR")
    p.add_argument("--level", default=DEFAULT_LEVEL, help="the fake level's path (default %s)" % DEFAULT_LEVEL)
    p.add_argument("--bake-exists", action="store_true", help="answer every BAKE without REPLACE with \"exists\"")
    p.add_argument("--fail-bake", action="store_true", help="answer every BAKE with an error")
    p.add_argument("--wrong-token", action="store_true", help="pair with a random token and expect to be refused")
    p.add_argument("--check", action="store_true", help="end with the checks; exit 1 when one fails")
    p.add_argument("--json", action="store_true", help="one JSON object a line, the summary last")
    p.add_argument("--verbose", action="store_true", help="say more (every lane's value once a second)")
    p.add_argument("--quiet", action="store_true", help="say only problems and the summary")
    p.add_argument("--conformance", metavar="FILE", help="run eval3_conformance.json through this file's evaluator, then exit")
    p.add_argument("--beacon-port", type=int, default=BEACON_PORT, help="the beacon's UDP port (default %d)" % BEACON_PORT)
    o = p.parse_args(argv)
    if o.fetch_audio:
        o.audio, o.cache = True, o.fetch_audio
    if o.take_over:
        o.primary = True
    if o.seconds is not None and not (o.seconds > 0 and math.isfinite(o.seconds)):
        raise ArgsError("--seconds must be a positive number")
    if not 1 <= o.port <= 65535 or not 1 <= o.beacon_port <= 65535:
        raise ArgsError("a port is 1 to 65535")
    return o


def main(argv=None) -> int:
    argv = sys.argv[1:] if argv is None else argv
    try:
        sys.stdout.reconfigure(errors="replace")
    except (AttributeError, ValueError):
        pass
    json_mode = "--json" in argv
    try:
        opts = parse_args(argv)
    except ArgsError as e:
        Out(json_mode).say("arguments", "bad arguments %s %s (python unreal_bridge_fake.py --help lists them)" % (EM, e), level="error")
        return 5
    out = Out(opts.json, opts.quiet, opts.verbose)
    if opts.conformance:
        return run_conformance(opts.conformance, out)
    out.say("start", "StruKture bridge fake 1 %s pretending to be Unreal, with no Unreal (it only checks the network, the token and the protocol)" % EM)
    host_is_local = opts.host is not None and opts.host in local_addresses()
    token, source = find_token(opts, host_is_local, interactive=not opts.discover and not opts.wrong_token, host_given=opts.host is not None)
    if token is not None and not is_token(token):
        out.say("token", "that is not a bridge token (20 letters and digits in 5 groups, like 7K3Q-9XWM-2PDA-H4TN-ZB8R) %s copy it from "
                "StruKture %s Settings %s UNREAL BRIDGE" % (EM, GT, GT), level="error")
        return 5
    if token is None and not opts.discover and not opts.wrong_token:
        out.say("token", "give the bridge token: set STRUKTURE_BRIDGE_TOKEN, or --token (StruKture %s Settings %s UNREAL BRIDGE shows it)" % (GT, GT), level="error")
        return 5
    my_id = token_id(token) if token else None
    if token is not None and not opts.wrong_token:
        out.say("token", "token %s from %s (tokenId %s)" % (EM, source, my_id), source=source, tokenId=my_id)
    host, port, beacon_heard = opts.host, opts.port, False
    # on StruKture's own computer its unreal-bridge.json finds it, not the beacon: Windows hands the beacon's copy to
    # 127.0.0.1 to one listener only (StruKture Link's, when it runs here)
    here = local_bridge() if opts.discover or host is None else None
    if here is not None and not opts.discover and (here[1] == my_id or (opts.wrong_token and my_id is None)):
        out.say("beacon", "the StruKture on this computer runs its bridge with this token (%s) %s connecting to 127.0.0.1:%d, no "
                "beacon needed (--host <address> for another computer's StruKture)" % (here[2], EM, here[0]))
        host, port = "127.0.0.1", here[0]
    if opts.discover or host is None:
        # a StruKture with an Unreal driving its panel beacons every 10 s: listen 11 s, all of it (a copy of its beacon from
        # another computer is then heard beside the real one, and nothing is picked)
        out.say("beacon", "listening %d s for StruKture's beacon on UDP %d%s" % (
            DISCOVER_SECONDS, opts.beacon_port, "" if opts.discover else " (--host <address> skips it)"))
        try:
            beacons = discover(out, opts.beacon_port, DISCOVER_SECONDS, my_id)
        except Refused as r:
            out.say("beacon", r.text, level="error")
            return r.exit_code
        if here is not None and opts.discover:
            out.say("found", "this computer %s StruKture's bridge runs on 127.0.0.1:%d (%s) %s %s" % (
                EM, here[0], here[2], EM, "token not checked" if not my_id else ("token matches" if here[1] == my_id else "another token")),
                address="127.0.0.1", bridgePort=here[0], tokenMatches=here[1] == my_id)
        if not beacons and (here is None or not opts.discover):
            out.say("beacon", "no StruKture beacon on UDP %d in %d s %s is UNREAL BRIDGE on, with its beacon, on this network? Connect by "
                    "address: --host <address>" % (opts.beacon_port, DISCOVER_SECONDS, EM), level="error")
            return 3
        if opts.discover:
            return 0
        chosen, why = pick_beacon(beacons, my_id, opts.wrong_token)
        if chosen is None:
            if source and "this computer" in source and why.startswith("no StruKture with this token"):
                why += " (the token came from the StruKture on this computer: for another computer's StruKture set STRUKTURE_BRIDGE_TOKEN or pass --token)"
            out.say("beacon", why, level="error")
            return 3
        host, port, beacon_heard = str(chosen.get("address")), int(chosen.get("bridgePort") or opts.port), True
    if opts.wrong_token:
        token = random_token()
        while my_id and token_id(token) == my_id:
            token = random_token()
    fake = FakeUnreal(opts, out, token, host, port, beacon_heard)
    try:
        return fake.run()
    except KeyboardInterrupt:
        fake.stop()
        return 0


if __name__ == "__main__":
    sys.exit(main())
