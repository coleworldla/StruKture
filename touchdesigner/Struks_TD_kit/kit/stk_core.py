"""StruKture for TouchDesigner: the kit's pure logic (no TouchDesigner imports).

Shared by the kit's components (StruKture Link, Lanes CHOP, Live CHOP, Musical Clock, Recorder) and tested
with pytest (tests/test_stk_core.py). Each component's module DAT imports this file.

- **Lanes:** StruKture's own keyframe evaluator, ported from the POPtober rig. Beats = seconds × BPM / 60
  (never get_song's rounded beatDur: findings #24), a tempo map when present, and per-key modes
  stepped / linear / easein / easeout / smooth / bend:<t> / ease:<s0>,<s1> (measured: findings #28), read by
  StruKture's own mode grammar and checked against its conformance file (scripts/notch/eval3_conformance.json).
- **Clock:** beat / bar / phrase counters and phases at 60/BPM, anchored at a chosen time (the IN cue by
  default), because StruKture's own grid and `phase:bar` can sit off the music (findings #19, #22).
- **Ranges:** IN/OUT from cue-name patterns, else the transport loop.
- **Live conditioning:** a one-euro filter for ~14 Hz OSC, a wrap-safe phase smoother, and a kick shaper
  with attack/release and a soft-knee saturation guard.
- **Grid check:** where the `low` analysis curve rises near a start, in beats.
- **Timestamped stream:** StruKture's `/strukture/time t beat bar playing tick heard` (first in every OSC
  bundle when a destination's timestamp is on): find its channels, follow `heard`, check bake coverage.
- **Live bake:** time-stamped live-route events -> song-frame samples, phase unwrapping, self-calibration
  against StruKture's beat grid (POPtober findings #17, #20).
- **Song audio:** the song's audio file: `get_song`'s `audioPath` (findings #21, resolved by StruKture's
  2026-10-05 update). The song-folder read (song_audio) is only the fallback for older StruKture.
"""
from __future__ import annotations

import fnmatch
import json
import math
import os
import re
from pathlib import Path

import numpy as np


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


# ---------------------------------------------------------------- lanes
def beats(ts, bpm, tempo_map=None, beat_dur=None):
    """Song seconds -> StruKture lane beats (the app's evaluator)."""
    ts = np.asarray(ts, float)
    tm = tempo_map or []
    if not tm:
        bd = 60.0 / float(bpm) if bpm and float(bpm) > 0 else float(beat_dur or 0.5)
        return ts / bd
    out = np.zeros_like(ts)
    acc = 0.0
    done = np.zeros(ts.shape, bool)
    for i, r in enumerate(tm):
        nxt = tm[i + 1]['start'] if i + 1 < len(tm) else float('inf')
        sel = (~done) & (ts < nxt)
        out[sel] = acc + (ts[sel] - r['start']) * r['bpm'] / 60.0
        done |= sel
        if nxt != float('inf'):
            acc += (nxt - r['start']) * r['bpm'] / 60.0
    out[~done] = acc
    return out


_KINDS = {'linear': 0, 'smooth': 1, 'easein': 2, 'easeout': 3, 'stepped': 4, 'bend': 5, 'ease': 6}


def _key_mode(mode, smooth=True):
    """(kind, p0, p1) for one key's mode by StruKture's grammar (the block above): a bend's clamped tau, an ease's two
    clamped slopes; a falsy mode is the lane default, anything unreadable plays linear."""
    m = lane_mode(mode, smooth)
    kind = segment_kind(m, smooth)
    if kind == 'bend':
        return 5, bend_tau(m), 0.0
    if kind == 'ease':
        s0, s1 = ease_slopes(m)
        return 6, s0, s1
    return _KINDS[kind], 0.0, 0.0


def eval_track(keys, b, smooth=True):
    """Values of one keyframe lane at beats `b` (keys: [[beat, value] or [beat, value, mode], ...]).

    StruKture's sampleKeys, checked against its own conformance file (scripts/notch/eval3_conformance.json in the
    StruKture repository): a segment takes its LEFT key's mode, read by StruKture's grammar; smooth = smoothstep,
    easein = h^3, easeout = 1-(1-h)^3, stepped holds the left value, `bend:t` blends linear toward easeout (t > 0) or
    easein (t < 0), and `ease:s0,s1` = the cubic Hermite with start slope s0 and end slope s1 (in units of the
    segment's rise per segment length) - each in the engine's own expression and order. Keys out of beat order are
    read as StruKture reads them: the first key at or after the beat, scanning from the second.
    """
    b = np.asarray(b, float)
    if not keys:
        return np.zeros_like(b)
    kb = np.array([k[0] for k in keys], float)
    kv = np.array([k[1] for k in keys], float)
    km = np.array([_key_mode(k[2] if len(k) > 2 else None, smooth) for k in keys], float).reshape(-1, 3)
    out = np.empty_like(b)
    if np.any(np.diff(kb) < 0):                     # out of order: the scan, as StruKture's sampleKeys
        flat = b.reshape(-1)
        after = flat[:, None] <= kb[None, 1:]
        idx = np.where(after.any(axis=1), after.argmax(axis=1) + 1, len(kb))
        idx = np.where(flat <= kb[0], 0, idx).reshape(b.shape)
    else:
        idx = np.searchsorted(kb, b, side='left')   # first key with kb >= b
    lo = idx == 0
    hi = idx >= len(kb)
    out[lo] = kv[0]
    out[hi] = kv[-1]
    mid = ~(lo | hi)
    a = idx[mid]
    f, m, r, u = kb[a - 1], kv[a - 1], kb[a], kv[a]
    h = (b[mid] - f) / np.maximum(1e-6, r - f)
    kind, p0, p1 = km[a - 1, 0], km[a - 1, 1], km[a - 1, 2]
    hs = h.copy()                                   # linear (and stepped, held below)
    sel = kind == 1
    x = h[sel]
    hs[sel] = x * x * (3 - 2 * x)
    sel = kind == 2
    x = h[sel]
    hs[sel] = x * x * x
    sel = kind == 3
    hs[sel] = 1 - np.power(1 - h[sel], 3)
    sel = kind == 5
    x, t = h[sel], p0[sel]
    hs[sel] = np.where(t > 0, (1 - t) * x + t * (1 - np.power(1 - x, 3)), (1 + t) * x - t * (x * x * x))
    sel = kind == 6
    x = h[sel]
    hs[sel] = x * x * (3 - 2 * x) + p0[sel] * (x * (1 - x) * (1 - x)) + p1[sel] * (x * x * (x - 1))
    v = m + (u - m) * hs
    sel = kind == 4
    v[sel] = m[sel]
    out[mid] = v
    return out


def sanitize(name):
    return re.sub(r'^_+|_+$', '', re.sub(r'[^a-z0-9]+', '_', str(name).strip().lower()))


def lane_channel(prefix, name):
    return prefix + sanitize(name)


# ---------------------------------------------------------------- clock
def clock(t, bpm, anchor, offset=0.0, beats_per_bar=4, bars_per_phrase=8, loop=None):
    """Musical position of song time `t`, counted at 60/BPM from `anchor` (+ `offset`) = beat 0 of bar 0.

    Counters floor toward minus infinity, so times before the anchor give negative counters with phases
    in 0..1. `loop` = (IN, OUT) adds `loop_phase` (0 at IN, 1 at OUT).
    """
    bd = 60.0 / float(bpm)
    x = (t - (anchor + offset)) / bd                 # beats since the anchor
    beat = math.floor(x + 1e-9)
    bars = x / beats_per_bar
    bar = math.floor(bars + 1e-9)
    phrases = bars / bars_per_phrase
    phrase = math.floor(phrases + 1e-9)
    out = {'t_song': t, 'beat': beat, 'bar': bar, 'phrase': phrase,
           'beat_phase': max(0.0, x - beat), 'bar_phase': max(0.0, bars - bar),
           'phrase_phase': max(0.0, phrases - phrase), 'beat_dur': bd}      # max(): no -0.0 at the wrap
    if loop:
        a, b = loop
        out['loop_phase'] = min(max((t - a) / (b - a), 0.0), 1.0) if b > a else 0.0
    return out


def pulse(phase, cycle_s, decay_s):
    """1 at the start of each cycle (phase 0), decaying exponentially with time constant `decay_s`."""
    return math.exp(-max(phase, 0.0) * cycle_s / max(decay_s, 1e-6))


def loop_phase(bar, bar_phase, bars):
    """0 -> 1 over `bars` bars, wrapping seamlessly (bars counted from the clock's anchor)."""
    return ((bar + bar_phase) % bars) / bars


def match_any(name, patterns):
    """True when `name` matches any space-separated glob in `patterns` (case-insensitive)."""
    n = name.lower()
    return any(fnmatch.fnmatch(n, p.lower()) for p in str(patterns).split())


# ---------------------------------------------------------------- ranges
def pick_range(cues, in_pattern, out_pattern, loop=None):
    """(start, end, source) from cue-name patterns (fnmatch, case-insensitive), else the transport loop."""
    def find(pat):
        p = pat.lower()
        for c in cues or []:
            name = ' '.join(str(c.get('name', '')).split()).lower()
            if fnmatch.fnmatch(name, p):
                try:
                    return float(c['t'])
                except (KeyError, TypeError, ValueError):
                    continue
        return None
    a, b = find(in_pattern), find(out_pattern)
    if a is not None and b is not None and b > a:
        return a, b, 'cues'
    if loop:
        try:
            la, lb = float(loop['a']), float(loop['b'])
        except (KeyError, TypeError, ValueError):
            return None
        if lb > la:
            return la, lb, 'loop'
    return None


# ---------------------------------------------------------------- live conditioning
class OneEuro:
    """One-euro filter (Casiez et al.): low lag on fast moves, strong smoothing when still."""

    def __init__(self, min_cutoff=1.0, beta=0.5, d_cutoff=1.0):
        self.min_cutoff, self.beta, self.d_cutoff = min_cutoff, beta, d_cutoff
        self.x = None
        self.dx = 0.0

    @staticmethod
    def _alpha(cutoff, dt):
        tau = 1.0 / (2 * math.pi * cutoff)
        return 1.0 / (1.0 + tau / max(dt, 1e-6))

    def step(self, x, dt):
        if self.x is None:
            self.x = float(x)
            return self.x
        dx = (x - self.x) / max(dt, 1e-6)
        self.dx += self._alpha(self.d_cutoff, dt) * (dx - self.dx)
        cutoff = self.min_cutoff + self.beta * abs(self.dx)
        self.x += self._alpha(cutoff, dt) * (x - self.x)
        return self.x


class PhaseSmoother:
    """Smooths a 0..1 phase on the unit circle (lag the cos/sin, rebuild with atan2): never runs backwards."""

    def __init__(self, lag=0.05):
        self.lag = lag
        self.c = self.s = None

    def step(self, phase, dt):
        ang = 2 * math.pi * phase
        c, s = math.cos(ang), math.sin(ang)
        if self.c is None or self.lag <= 0:
            self.c, self.s = c, s
        else:
            k = 1.0 - math.exp(-max(dt, 0.0) / self.lag)
            self.c += k * (c - self.c)
            self.s += k * (s - self.s)
        return (math.atan2(self.s, self.c) / (2 * math.pi)) % 1.0


class KickShaper:
    """Gain → soft-knee guard (linear below `knee`, approaching 1 above it, never pinned) → attack/release."""

    def __init__(self, gain=1.6, attack=0.0, release=0.18, knee=0.8):
        self.gain, self.attack, self.release, self.knee = gain, attack, release, knee
        self.y = 0.0

    def shape(self, x):
        v = max(0.0, x) * self.gain
        if v <= self.knee:
            return v
        room = 1.0 - self.knee
        return self.knee + room * (1.0 - math.exp(-(v - self.knee) / room))

    def step(self, x, dt):
        target = self.shape(x)
        tc = self.attack if target > self.y else self.release
        if tc <= 0:
            self.y = target
        else:
            self.y += (1.0 - math.exp(-max(dt, 0.0) / tc)) * (target - self.y)
        return self.y


# ---------------------------------------------------------------- grid check
def onset_offset(start, curve, fps, t0, beat_dur, before_beats=1.0, after_beats=4.0, lookback_s=0.5, frac=0.3,
                 min_rise=0.15):
    """Beats from `start` to the first strong rise of StruKture's `low` curve (0.0 when there's no clear rise).

    Same method as POPtober's tools/excerpt.refine_to_onset: within start - before .. start + after beats,
    the first sample reaching half the strongest rise above the previous `lookback_s`, crossed at `frac`.
    """
    n = len(curve)
    if n < 3:
        return 0.0
    lb = max(1, int(round(lookback_s * fps)))
    lo_i = max(lb, int(math.floor((start - before_beats * beat_dur - t0) * fps)))
    hi_i = min(n - 1, int(math.ceil((start + after_beats * beat_dur - t0) * fps)))
    strength = []
    for i in range(lo_i, hi_i + 1):
        floor = sum(curve[i - lb:i]) / lb
        strength.append((curve[i] - floor, i, floor))
    if not strength:
        return 0.0
    best = max(s for s, _, _ in strength)
    if best < min_rise:
        return 0.0
    _, i, floor = next(x for x in strength if x[0] >= 0.5 * best)
    peak = max(curve[i:min(n, i + lb)])
    level = floor + frac * (peak - floor)
    j = i
    while j > 0 and curve[j - 1] >= level:
        j -= 1
    a, b = (curve[j - 1] if j > 0 else curve[j]), curve[j]
    x = (level - a) / (b - a) if b != a else 1.0
    t = t0 + (j - 1 + min(max(x, 0.0), 1.0)) / fps
    return (t - start) / beat_dur


# ---------------------------------------------------------------- StruKture's timestamped stream
# With a destination's `timestamp` on, every send is an OSC bundle that starts
# `/strukture/time t beat bar playing tick heard`. `t` is the song time the bundle's values describe, `heard`
# the audible song time (48 ms behind `t` on 2026-10-05: findings #20), `tick` counts bundles. An OSC In
# CHOP shows the message as six channels, `<address>1` .. `<address>6`.
STREAM_ROLES = ('t', 'beat', 'bar', 'playing', 'tick', 'heard')


def stream_clock_names(names):
    """{role: channel} for the six /strukture/time arguments among `names`, else None.

    The OSC In CHOP names them `strukture/time1` .. `strukture/time6`, or `time1` .. `time6` when it strips
    the whole address. All six must be there, and a route channel like `d06_cl_time1` never counts.
    """
    have = set(names)
    for prefix in ('strukture/', ''):
        found = [n for n in have if n.endswith(prefix + 'time1') and
                 (n == prefix + 'time1' or n[:-len(prefix + 'time1')].endswith('/'))]
        for first in sorted(found, key=len):
            base = first[:-1]
            group = [base + str(i) for i in range(1, 7)]
            if all(g in have for g in group):
                return dict(zip(STREAM_ROLES, group))
    return None


class StreamClock:
    """Follows StruKture's /strukture/time stream.

    `heard` comes from audio-buffer callbacks and jitters by tens of ms (t - heard measured 23-53 ms), so
    while playing the audible time is now + the median of (heard - wall time) over the last `window` bundles.
    A pause, a restart or a jump over `jump` s (a seek) starts the median afresh.
    """

    def __init__(self, min_age=0.1, bundles=3, window=30, jump=0.25):
        self.min_age, self.bundles, self.window, self.jump = min_age, bundles, window, jump
        self.tick = self.wall = None
        self.t = self.heard = 0.0
        self.playing = False
        self.interval = 0.0
        self.offsets = []

    def update(self, vals, now):
        """Take one reading of the six roles; True when it's a new bundle (its tick changed)."""
        tick = vals.get('tick')
        if tick is None or tick == self.tick:
            return False
        if self.wall is not None:
            self.interval = now - self.wall
        was_playing = self.playing
        self.tick, self.wall = tick, now
        self.t, self.heard = float(vals['t']), float(vals['heard'])
        self.playing = float(vals.get('playing', 0.0)) >= 0.5
        off = self.heard - now
        if not (self.playing and was_playing) or (self.offsets and abs(off - self._median()) > self.jump):
            self.offsets = []
        if self.playing:
            self.offsets = (self.offsets + [off])[-self.window:]
        return True

    def _median(self):
        return float(np.median(self.offsets))

    def max_age(self):
        return max(self.min_age, self.bundles * self.interval)

    def fresh(self, now):
        return self.wall is not None and now - self.wall <= self.max_age()

    def song_time(self, now, which='heard'):
        if which == 'heard':
            return now + self._median() if self.playing and self.offsets else self.heard
        if not self.playing or self.wall is None:
            return self.t
        return self.t + min(now - self.wall, self.max_age())


def stamp(events, t, values):
    """Append (t, v) to events[name] for every value that changed since its last event."""
    for name, v in values.items():
        ev = events.setdefault(name, [])
        if not ev or ev[-1][1] != v:
            ev.append((t, v))


def stream_covers(stamps, start, end, max_gap=0.25):
    """Do bundle times cover start..end, beginning by start + max_gap, with no gap over max_gap inside?"""
    inside = sorted(s for s in stamps if start - max_gap <= s <= end + max_gap)
    if not inside or inside[0] > start + max_gap or inside[-1] < end - max_gap:
        return False
    return all(b - a <= max_gap for a, b in zip(inside, inside[1:]))


# ---------------------------------------------------------------- live bake (copied from rig/livebake.py; tests/test_livebake.py runs on both)
def flow_start(events):
    """Earliest time any channel changed after its first sample, or None (nothing flowed)."""
    ts = [pts[1][0] for pts in events.values() if len(pts) > 1]
    return min(ts) if ts else None


def phase_kinds(routes):
    """{channel name (last address segment): 'bar' | 'beat' | ...} for `phase:*` routes to TouchDesigner."""
    out = {}
    for r in routes or []:
        key = str(r.get('sourceKey') or '')
        if r.get('target') != 'TouchDesigner' or not key.startswith('phase:'):
            continue
        addr = str(r.get('addr') or '').rstrip('/')
        if addr:
            out[addr.rsplit('/', 1)[-1]] = key.split(':', 1)[1]
    return out


def wrap_names(routes):
    """Channel names of `phase:*` routes to TouchDesigner: they wrap 1 -> 0."""
    return set(phase_kinds(routes))


def phase_wraps(vals, k0, fps):
    """Song times (s) where a phase sampled on song frames k0.. wraps 1 -> 0, to sub-frame accuracy."""
    out = []
    for i in range(1, len(vals)):
        a, b = vals[i - 1], vals[i]
        if b - a < -0.5:
            frac = (1.0 - a) / max(1e-9, (b + 1.0) - a)
            out.append((k0 + i - 1 + frac) / float(fps))
    return out


def calibration_ms(wraps, beats, kind, downbeats=None):
    """Median offset (ms) of phase wraps from StruKture's beat grid; negative = the live values run early.

    `phase:beat` wraps on every beat. Since StruKture's 2026-10-05 update `phase:bar` wraps on the analysis
    `downbeats` (findings #19): pass them. Without them, bar wraps are measured against beat indices
    0, 4, 8 ... (older StruKture).
    """
    if not wraps:
        return None
    if kind == 'bar' and downbeats:
        grid = np.asarray(downbeats, float)
    elif beats:
        grid = np.asarray(beats[::4 if kind == 'bar' else 1], float)
    else:
        return None
    offs = [w - grid[int(np.argmin(np.abs(grid - w)))] for w in wraps]
    return float(np.median(offs) * 1000.0)


def shift_events(events, shift_ms):
    s = shift_ms / 1000.0
    return {k: [(t + s, v) for t, v in pts] for k, pts in events.items()}


def _points(pts, t_flow):
    if t_flow is None:
        return list(pts)
    kept = [p for p in pts if p[0] >= t_flow]
    prev = [p for p in pts if p[0] < t_flow]
    if prev and (not kept or kept[0][0] > t_flow):
        kept.insert(0, (t_flow, prev[-1][1]))
    return kept


def _unwrap(vs):
    out, off = [], 0.0
    for i, v in enumerate(vs):
        if i:
            d = v - vs[i - 1]
            if d < -0.5:
                off += 1.0
            elif d > 0.5:
                off -= 1.0
        out.append(v + off)
    return out


def resample(events, k0, n, fps, t_flow=None, wrap=None):
    """{name: [(t, v), ...]} -> {name: n values at song frames k0 .. k0+n-1}.

    Linear between samples, held before the first and after the last. Samples before `t_flow` are stale
    (left over from before the seek): only the last one survives, moved to `t_flow`. Channels in `wrap`
    are phases in 0..1, interpolated forward across a wrap and folded back into 0..1.
    """
    wrap = set(wrap or ())
    times = (k0 + np.arange(n)) / float(fps)
    out = {}
    for name, pts in events.items():
        p = _points(pts, t_flow)
        if not p:
            continue
        ts = [q[0] for q in p]
        vs = [float(q[1]) for q in p]
        if name in wrap:
            v = np.interp(times, ts, _unwrap(vs)) % 1.0
        else:
            v = np.interp(times, ts, vs)
        out[name] = [float(x) for x in v]
    return out


def loop_extension(loop, need, margin=1.0):
    """The transport loop to use during a bake, or None to leave it alone.

    StruKture wraps the playhead at the loop's B; a B before the bake's end (`need` = OUT + Postroll)
    would feed IN's values back in as if they came after OUT. Widen B to `need + margin`.
    """
    try:
        a, b = float(loop['a']), float(loop['b'])
    except (TypeError, KeyError, ValueError):
        return None
    if b >= need:
        return None
    return {'a': a, 'b': round(need + margin, 3)}


def frame_range(start, end, pre, post, fps):
    """(first song frame, frame count) covering start - pre .. end + post inclusive."""
    k0 = int(round((start - pre) * fps))
    k1 = int(round((end + post) * fps))
    return k0, max(1, k1 - k0 + 1)


def bake_index(song_frame, k0, n):
    return min(max(int(song_frame) - k0, 0), n - 1)


def payload(song, day, fps, k0, channels, wrap, start, end, pre, post, info=None):
    n = len(next(iter(channels.values()))) if channels else 0
    data = {'version': 1, 'song': song, 'day': day, 'fps': fps, 'k0': k0, 'n': n,
            'start': start, 'end': end, 'pre': pre, 'post': post, 'wrap': sorted(wrap or ()),
            'channels': channels}
    data.update(info or {})
    return data


def value_at(data, name, song_frame):
    vals = data['channels'][name]
    return vals[bake_index(song_frame, data['k0'], len(vals))]


# ---------------------------------------------------------------- song audio (the one StruKture-folder read: findings #21)
def default_songs_root():
    return Path(os.path.expanduser('~')) / 'Documents' / 'StruKture' / 'Songs'


def find_song_dir(songs_root, song_id):
    """The song folder '<name> (<last 6 of id>)', which holds analysis.json and song.json."""
    root = Path(songs_root)
    tag = '(%s)' % song_id[-6:]
    hits = sorted(p for p in root.iterdir() if p.is_dir() and p.name.endswith(tag))
    if not hits:
        raise FileNotFoundError('no song folder ending in %s under %s' % (tag, root))
    return hits[0]


def song_audio(song_id, songs_root=None):
    """The song's original audio file, as a string path.

    StruKture's MCP doesn't report it (findings #21), so this is the one place the rig looks in the song
    folder: `source/*_original.*` (written by stem separation), else the imported file that
    `song.json` records as `audio.path` (songs that were never stem-separated have no `source/`).
    """
    d = find_song_dir(songs_root or default_songs_root(), song_id)
    hits = sorted((d / 'source').glob('*_original.*'))
    if hits:
        return str(hits[0])
    try:
        with open(d / 'song.json', encoding='utf-8') as f:
            p = (json.load(f).get('audio') or {}).get('path')
    except (OSError, ValueError):
        p = None
    if p and Path(p).is_file():
        return str(p)
    raise FileNotFoundError('no source/*_original.* audio and no existing song.json audio.path in %s' % d)


def audio_path(info, song_id=None, songs_root=None):
    """The song's audio file: `get_song`'s `audioPath` (StruKture 2026-10-05+), else the song-folder read
    (song_audio, older StruKture), else '' (no audio found)."""
    p = (info or {}).get('audioPath')
    if p and Path(p).is_file():
        return str(p)
    try:
        return song_audio(song_id, songs_root) if song_id else ''
    except (OSError, ValueError):
        return ''


# ---------------------------------------------------------------- recorder self-check
def repeated_runs(diffs, thresh=0.2, min_run=3):
    """Frozen frames from per-step mean abs differences (diffs[i] = frame i+1 vs frame i, 8-bit gray scale).

    Returns (number of repeated frames, [(first, last) 1-based frame index of each run of >= min_run]).
    """
    idx = [i + 1 for i, d in enumerate(diffs) if d < thresh]
    runs = []
    for i in idx:
        if runs and i == runs[-1][1] + 1:
            runs[-1][1] = i
        else:
            runs.append([i, i])
    return len(idx), [(a, b) for a, b in runs if b - a + 1 >= min_run]


def low_onset_ms(samples, sr, window_s=0.5, band=(35.0, 140.0), frac=0.5, min_peak=0.05):
    """ms to the first strong low-band rise in the first `window_s` (a clip that opens on the drop's kick)."""
    x = np.asarray(samples, float)[: int(window_s * sr)]
    if len(x) < 32:
        return None
    spec = np.fft.rfft(x)
    f = np.fft.rfftfreq(len(x), 1.0 / sr)
    spec[(f < band[0]) | (f > band[1])] = 0
    lo = np.fft.irfft(spec, len(x))
    hop = max(1, int(sr * 0.005))
    env = np.array([np.sqrt(np.mean(lo[i:i + hop] ** 2)) for i in range(0, len(lo) - hop + 1, hop)])
    if env.size == 0 or env.max() < min_peak:
        return None
    i = int(np.argmax(env >= frac * env.max()))
    return round(i * hop * 1000.0 / sr, 1)


def verdict(report, expected_frames, fps, mode='offline', av_tol_s=0.05, static_frac=0.9, silent_rms=1e-4):
    """pass/fail of a render's self-check report; `failures` names each failed check.

    - frames: exactly the expected count; av_length: audio as long as the video;
    - silent: the audio track is (near) silent (POPtober Day 4's export would have shipped silent);
    - static: >= `static_frac` of frames repeat, i.e. the clock never drove the scene;
    - freezes: runs of 3+ frozen frames, a failure ONLY for realtime captures: an offline / baked render draws
      every frame deterministically, so a still scene between hits is intended, not a capture stall.
    """
    fails = []
    if int(report.get('frames', -1)) != int(expected_frames):
        fails.append('frames')
    a = report.get('audio_s')
    if a is None or abs(float(report.get('video_s', 0.0)) - float(a)) > max(av_tol_s, 1.5 / fps):
        fails.append('av_length')
    if a is not None and float(report.get('audio_rms', 1.0)) < silent_rms:
        fails.append('silent')
    if expected_frames and float(report.get('repeated', 0)) >= static_frac * float(expected_frames):
        fails.append('static')
    if mode == 'realtime' and report.get('runs'):
        fails.append('freezes')
    return {'pass': not fails, 'failures': fails}
