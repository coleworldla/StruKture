"""Turn StruKture keyframe lanes into native Notch keyframes.

One Notch key per StruKture key. Notch's keyframe codes were measured in NotchRenderNodeCLI 1.0.2.24
(kf_calib, see README "What was measured"):
  interp 11  Bezier that follows the key's stored bez2d handles exactly ("inDt,inDv,outDt,outDv", ticks and units)
  interp 4   step: holds the key's value until the next key's time (the next key's own in-handle still counts)
  interp 3   linear
  pre/post 1 hold the first / last value outside the keys
Every StruKture segment except stepped is a cubic Hermite in time, and a 2D Bezier whose handles sit at a third of
the segment IS that Hermite, so each segment is written exactly: out handle (L/3, dv/dw(0)/3), in handle
(-L/3, -dv/dw(1)/3). A segment crossing a tempo change is split at the change (u is linear in time on each side).

Ticks are integers (6000 a second). StruKture plays a key's own beat as the END of the segment arriving there, so a
key that ends a stepped segment or a cut (two keys on one beat) is written one tick late: the beat itself still
shows the old / arriving value, the next tick the new one, as in StruKture.
"""
from __future__ import annotations

import math
import re
from dataclasses import dataclass, field, asdict

from stk_eval import MIN_SEGMENT_BEATS, Timing, hermite, hermite_slope, sample_keys, segment_kind, slopes_of
from notch_dfx import TICKS, Dfx, Layer, key_xml, keyframe_block, norm

INTERP_BEZIER = 11
INTERP_STEP = 4
INTERP_LINEAR = 3
SEPARATORS = re.compile(r"\s*(?:›|>|::|/)\s*")
RANGE_SUFFIX = re.compile(r"\s*\[\s*([-+]?[\d.eE+-]+)\s*(?:\.\.|,|to)\s*([-+]?[\d.eE+-]+)\s*\]\s*$")


@dataclass
class NotchKey:
    tick: int
    value: float
    interp: int
    h_in: tuple[float, float]
    h_out: tuple[float, float]


@dataclass
class Binding:
    lane: str
    node: str
    group: str
    prop: str
    lo: float = 0.0
    hi: float = 1.0
    integer: bool = False
    lane_id: str = ""
    node_guid: str = ""
    range_from: str = "default"
    source: str = "name"


def parse_lane_name(name: str):
    """'Node › Property', 'Node › Group › Property' (also '>' '::' '/'), with an optional '[lo..hi]' range suffix."""
    rng = None
    m = RANGE_SUFFIX.search(name)
    base = name
    if m:
        try:
            rng = (float(m.group(1)), float(m.group(2)))
            base = name[:m.start()]
        except ValueError:
            rng = None
    parts = [p for p in SEPARATORS.split(base.strip()) if p]
    if len(parts) < 2:
        return None
    if len(parts) == 2:
        return parts[0], None, parts[1], rng
    return " › ".join(parts[:-2]) if len(parts) > 3 else parts[0], parts[-2], parts[-1], rng


def default_range(prop) -> tuple[float, float, str]:
    ex = prop.exposed or {}
    try:
        lo, hi = float(ex.get("minVal", "")), float(ex.get("maxVal", ""))
        if hi > lo and abs(lo) < 3e38 and abs(hi) < 3e38:
            return lo, hi, "exposed range"
    except ValueError:
        pass
    return 0.0, 1.0, "default 0..1"


def resolve(dfx: Dfx, layer: Layer, lanes: list[dict], explicit: list[dict] | None = None):
    """Bindings for the lanes: explicit entries first, then every lane whose name names a node and property of the
    composition. Returns (bindings, unmatched lane names, problems)."""
    out: list[Binding] = []
    problems: list[str] = []
    taken = set()
    by_name = {l["name"]: l for l in lanes}
    by_id = {l["id"]: l for l in lanes}
    for e in explicit or []:
        lane = by_id.get(e.get("laneId", "")) or by_name.get(e.get("lane", ""))
        if lane is None:
            problems.append(f"binding for lane {e.get('lane') or e.get('laneId')!r}: no such lane in the song")
            continue
        fx = (dfx.effect_by_guid(e["nodeGuid"]) if e.get("nodeGuid") else None) or layer.effect(e.get("node", ""))
        if fx is None:
            problems.append(f"binding for {lane['name']!r}: no single node {e.get('node')!r} in {layer.name!r}")
            continue
        p = fx.prop(e["property"], e.get("group"))
        if p is None or not p.numeric:
            problems.append(f"binding for {lane['name']!r}: {fx.label} has no single numeric property {e.get('group') or ''}.{e['property']}")
            continue
        lo, hi, why = default_range(p)
        if "min" in e and "max" in e:
            lo, hi, why = float(e["min"]), float(e["max"]), "binding file"
        out.append(Binding(lane["name"], fx.label, p.group, p.name, lo, hi, bool(e.get("integer", p.looks_int)),
                           lane["id"], fx.guid, why, "binding file"))
        taken.add(lane["id"])
    unmatched = []
    for lane in lanes:
        if lane["id"] in taken:
            continue
        parsed = parse_lane_name(lane["name"])
        if not parsed:
            unmatched.append(lane["name"])
            continue
        node, group, prop, rng = parsed
        fx = layer.effect(node)
        if fx is None:
            unmatched.append(lane["name"])
            continue
        p = fx.prop(prop, group)
        if p is None and group:
            p = fx.prop(group + " " + prop)
        if p is None:
            cands = [q for q in fx.props if norm(q.name) == norm(prop)]
            problems.append(f"lane {lane['name']!r}: {fx.label} has {len(cands) or 'no'} properties named {prop!r}"
                            + (" (name the group: Node › Group › Property)" if cands else ""))
            continue
        if not p.numeric or p.channels != 1:
            problems.append(f"lane {lane['name']!r}: {fx.label}.{p.name} has {p.channels} channels / type {p.ptype}; "
                            "only one-channel numbers bake from a lane name (use a binding file with a channel)")
            continue
        lo, hi, why = default_range(p)
        if rng:
            lo, hi, why = rng[0], rng[1], "lane name"
        out.append(Binding(lane["name"], fx.label, p.group, p.name, lo, hi, p.looks_int, lane["id"], fx.guid, why))
    return out, unmatched, problems


def _seconds_ticks(sec: float) -> float:
    return sec * TICKS


def _has_rate(fps) -> bool:
    """A usable render rate: a positive finite number (None, 0, NaN and a bool mean none)."""
    return isinstance(fps, (int, float)) and not isinstance(fps, bool) and math.isfinite(fps) and fps > 0


def _frames_around(T: float, fps: float | None) -> tuple[float, float]:
    """(last frame tick <= T, first frame tick > T) for the render rate; (-inf, inf) when no rate is given."""
    if not _has_rate(fps):
        return -math.inf, math.inf
    per = TICKS / fps
    k = math.floor(T / per + 1e-9)
    prev = k * per
    if prev > T + 1e-6:
        k -= 1
        prev = k * per
    return prev, (k + 1) * per


def jump_tick(T: float, fps: float | None = None) -> int:
    """The tick for a key whose value must show from just after T: frames <= T keep the old value, frames > T show
    the new one. floor(T)+1, moved back to floor(T) when a frame of the render rate falls inside that tick."""
    j = math.floor(T + 1e-6) + 1
    if not _has_rate(fps):
        return j            # no render rate: the tick after T; the frame guard needs a rate [0.41.0]
    f_prev, f_next = _frames_around(T, fps)
    lo, hi = math.floor(f_prev + 1e-6) + 1, math.floor(f_next + 1e-6)
    return int(min(max(j, lo), hi)) if lo <= hi else j


def cut_tick(T: float, fps: float | None = None) -> int:
    """The tick for the ARRIVING key of a cut at T (the leaving key goes one tick later): no frame of the render rate
    may fall strictly between the two, frames <= T must come at or before the arriving key, frames > T at or after
    the leaving one."""
    a = math.floor(T + 1e-6)
    if not _has_rate(fps):
        return a            # no render rate: the tick of T itself; the frame guard needs a rate [0.41.0]
    f_prev, f_next = _frames_around(T, fps)
    lo, hi = math.ceil(f_prev - 1e-6), math.floor(f_next + 1e-6) - 1
    return int(min(max(a, lo), hi)) if lo <= hi else a


STEEP_TOL = 2e-3     # a key is bracketed when rounding it to a tick could move a frame by more than this share of the range


def lane_to_notch(keys: list, timing: Timing, lo: float = 0.0, hi: float = 1.0, integer: bool = False,
                  smooth: bool = True, fps: float | None = None, tol: float = STEEP_TOL) -> list[NotchKey]:
    """The Notch keys that play a StruKture lane (see the module notes).

    Notch keys sit on whole ticks; StruKture keys rarely do. Each Notch segment is made to lie inside ONE StruKture
    segment and is given that segment's own cubic (values and slopes taken from it at the Notch key times), so it is
    exact wherever it lies. Where that needs care:
      - the end of a stepped segment and the leaving key of a cut go on jump_tick / one tick after the arriving key
        (cut_tick): with `fps`, no frame of that rate falls on the wrong side of a jump;
      - a key between two steep segments (a drum attack ramp can be 0.001 beat) is bracketed by two keys, one tick
        apart around its time, each with its own side's value, when rounding it to one tick could move a frame by
        more than `tol` of the range; any other key is rounded to the nearest tick (moving no frame by more than tol);
      - a segment crossing a tempo change gets a key at the change (u is linear in time on each side).
    """
    if not keys:
        return []
    keys = sorted(keys, key=lambda k: k[0])          # stable: a cut keeps its order
    span = hi - lo
    scale = abs(span) or 1.0
    n = len(keys)

    def f(v: float) -> float:
        return lo + v * span

    kinds = [segment_kind(k[2] if len(k) > 2 else None, smooth) for k in keys]
    slopes = [slopes_of(k[2] if len(k) > 2 else None, smooth) for k in keys]
    T = [_seconds_ticks(timing.seconds(k[0])) for k in keys]
    cut_after = [i + 1 < n and keys[i + 1][0] - keys[i][0] < MIN_SEGMENT_BEATS for i in range(n)]

    def u_at(s: int, tick: float) -> float:
        return (timing.beat(tick / TICKS) - keys[s][0]) / max(MIN_SEGMENT_BEATS, keys[s + 1][0] - keys[s][0])

    def poly(s: int, tick: float) -> float:
        """Segment s's own curve at `tick` (extended past its ends); a stepped segment holds its first value."""
        if slopes[s] is None:
            return f(keys[s][1])
        return f(keys[s][1]) + (f(keys[s + 1][1]) - f(keys[s][1])) * hermite(u_at(s, tick), *slopes[s])

    def slope_per_tick(s: int, end: int) -> float:
        if s < 0 or s >= n - 1 or slopes[s] is None or cut_after[s]:
            return 0.0
        return abs((f(keys[s + 1][1]) - f(keys[s][1])) * slopes[s][end] / max(1e-9, T[s + 1] - T[s]))

    nodes: list[list] = []           # [tick, value, piece kind after it: segment index | "step" | "line" | None]

    def add(tick: int, value: float, after) -> None:
        if nodes and tick <= nodes[-1][0]:
            tick = nodes[-1][0] + 1
        nodes.append([tick, value, after])

    for i in range(n):
        Ti = T[i]
        last = i == n - 1
        after = None if last else ("step" if kinds[i] == "stepped" else ("line" if cut_after[i] else i))
        leaving = i > 0 and cut_after[i - 1]
        stepped_in = i > 0 and kinds[i - 1] == "stepped"
        arriving = cut_after[i] and not (leaving or stepped_in)

        def own(tick: int) -> float:  # the value this key's outgoing piece starts with
            return poly(i, tick) if isinstance(after, int) else f(keys[i][1])

        if leaving and nodes:
            t = nodes[-1][0] + 1
            add(t, own(t), after)
        elif stepped_in:
            t = jump_tick(Ti, fps)
            add(t, own(t), after)
        elif arriving:
            t = cut_tick(Ti, fps)
            add(t, poly(i - 1, t) if i > 0 and kinds[i - 1] != "stepped" else f(keys[i][1]), "line")
        else:
            r = int(round(Ti))
            off = abs(Ti - r)
            steep = max(slope_per_tick(i - 1, 1), slope_per_tick(i, 0)) * off / scale
            if off > 1e-6 and steep > tol and 0 < i < n - 1:
                L = math.floor(Ti)
                add(L, poly(i - 1, L), "line")
                add(L + 1, own(L + 1), after)
            else:
                add(r, f(keys[i][1]), after)
        if isinstance(after, int):     # a key at every tempo change inside the segment
            for tb in timing.boundaries(timing.seconds(keys[i][0]), timing.seconds(keys[i + 1][0])):
                tt = int(round(_seconds_ticks(tb)))
                if nodes[-1][0] < tt < T[i + 1] - 1:
                    add(tt, poly(i, tt), i)

    out = [NotchKey(t, v, INTERP_BEZIER, (-2000.0, 0.0), (2000.0, 0.0)) for t, v, _ in nodes]
    for j in range(len(out) - 1):
        a, b, after = out[j], out[j + 1], nodes[j][2]
        L = b.tick - a.tick
        dv = b.value - a.value
        if after == "step":
            a.interp = INTERP_STEP
            a.h_out, b.h_in = (L / 3.0, 0.0), (-L / 3.0, 0.0)
        elif after == "line" or after is None:
            a.h_out, b.h_in = (L / 3.0, dv / 3.0), (-L / 3.0, -dv / 3.0)
        else:
            s = after
            ua, ub = u_at(s, a.tick), u_at(s, b.tick)
            dseg = f(keys[s + 1][1]) - f(keys[s][1])
            d0 = dseg * hermite_slope(ua, *slopes[s]) * (ub - ua)
            d1 = dseg * hermite_slope(ub, *slopes[s]) * (ub - ua)
            a.h_out, b.h_in = (L / 3.0, d0 / 3.0), (-L / 3.0, -d1 / 3.0)
    return out


def lane_to_notch_steps(keys: list, timing: Timing, lo: float, hi: float, fps: float, duration: float,
                        smooth: bool = True) -> list[NotchKey]:
    """A whole-number property (a dropdown, a mode index): the lane's value rounded at every frame, written as step
    keys where it changes, so every rendered frame shows exactly StruKture's rounded value."""
    if not keys:
        return []
    out: list[NotchKey] = []
    last = None
    for fr in range(int(duration * fps) + 1):
        t = fr / fps
        v = float(round(lo + sample_keys(keys, timing.beat(t), smooth) * (hi - lo)))
        if v != last:
            out.append(NotchKey(int(round(t * TICKS)), v, INTERP_STEP, (-100.0, 0.0), (100.0, 0.0)))
            last = v
    return out


# ---------------------------------------------------------------------------- Notch-side evaluation (self-check)
def _bezier_y(p0, p1, p2, p3, x: float) -> float:
    lo, hi = 0.0, 1.0
    for _ in range(60):
        s = (lo + hi) / 2
        xs = (1 - s) ** 3 * p0[0] + 3 * (1 - s) ** 2 * s * p1[0] + 3 * (1 - s) * s * s * p2[0] + s ** 3 * p3[0]
        if xs < x:
            lo = s
        else:
            hi = s
    s = (lo + hi) / 2
    return (1 - s) ** 3 * p0[1] + 3 * (1 - s) ** 2 * s * p1[1] + 3 * (1 - s) * s * s * p2[1] + s ** 3 * p3[1]


def notch_value(keys: list[NotchKey], tick: float) -> float:
    """What Notch plays at `tick` for these keys, per the measured semantics (codes 11, 4, 3; pre/post hold)."""
    if not keys:
        return 0.0
    if tick <= keys[0].tick:
        return keys[0].value
    if tick >= keys[-1].tick:
        return keys[-1].value
    lo, hi = 0, len(keys) - 1
    while hi - lo > 1:
        mid = (lo + hi) // 2
        if keys[mid].tick <= tick:
            lo = mid
        else:
            hi = mid
    a, b = keys[lo], keys[hi]
    if a.interp == INTERP_STEP:
        return a.value
    if a.interp == INTERP_LINEAR:
        return a.value + (b.value - a.value) * (tick - a.tick) / (b.tick - a.tick)
    return _bezier_y((a.tick, a.value), (a.tick + a.h_out[0], a.value + a.h_out[1]),
                     (b.tick + b.h_in[0], b.value + b.h_in[1]), (b.tick, b.value), tick)


def self_check(lane_keys: list, nkeys: list[NotchKey], timing: Timing, lo: float, hi: float, integer: bool,
               fps: float, duration: float, smooth: bool = True, tie_tol: float = 1e-3) -> dict:
    """Compare StruKture's value with the Notch keys' value at every frame of the song. A frame that sits on a key's
    time to within float noise (1e-9 s) is a tie both programs may round either way: it counts as `ties` when its
    error is over `tie_tol` (a share of the range) and the value one nanosecond to either side agrees within it.
    A FINE bake passes a smaller tie_tol [0.41.0], so a tie never hides a difference bigger than its tolerance."""
    worst, worst_t, ties, n = 0.0, 0.0, 0, int(duration * fps) + 1
    scale = abs(hi - lo) or 1.0

    def want_at(t: float) -> float:
        w = lo + sample_keys(lane_keys, timing.beat(t), smooth) * (hi - lo)
        return float(round(w)) if integer else w

    for fr in range(n):
        t = fr / fps
        got = notch_value(nkeys, round(t * TICKS, 6))
        err = abs(got - want_at(t)) / scale
        if err > tie_tol and min(abs(got - want_at(t - 1e-9)), abs(got - want_at(t + 1e-9))) / scale <= tie_tol:
            ties += 1
            continue
        if err > worst:
            worst, worst_t = err, t
    return {"frames": n, "fps": fps, "maxError": worst, "atSecond": round(worst_t, 4), "ties": ties, "tieTol": tie_tol}


def block_for(nkeys: list[NotchKey]) -> str:
    return keyframe_block([key_xml(k.tick, k.value, k.interp, k.h_in, k.h_out) for k in nkeys], pre=1, post=1)


def as_dict(b: Binding) -> dict:
    return asdict(b)
