"""Strukture Timeline's pure logic (no TouchDesigner imports): timecode maths that exactly inverts the labels
StruKture's TIMECODE OUT sends (frame counts, drop-frame included), scene ranges and which scene drives a show time (tcRanges / songAtShowTime),
the timecode clock that keeps counting through a short dropout, and the Animation COMP table rows a contract
channel's keys become (laid out as measured in TouchDesigner, tests/fixtures/timeline/td_keys_golden.json)."""
import base64
import hashlib
import hmac
import ipaddress
import json
import math
import re
import struct
from dataclasses import dataclass, field
from typing import Optional, Sequence

RATES = ('23.976', '24', '25', '29.97 NDF', '29.97 DF', '30', '50', '60')

_TC = re.compile(r'^(\d{1,2})[:;.](\d{1,2})[:;.](\d{1,2})[:;.](\d{1,2})$')


def tc_fps(sel):
    """(rate, drop-frame?, frames per second) - an unknown rate is '30', as in StruKture."""
    s = sel if sel in RATES else '30'
    if s == '23.976':
        fps = 23.976
    elif s.startswith('29.97'):
        fps = 29.97
    else:
        fps = float(s) or 30.0
    return s, s == '29.97 DF', fps


def real_scale(sel):
    """1.001 for the two rates whose labels run slow against the wall clock (29.97 NDF, 23.976), else 1. Kept for
    callers that compare label seconds with real ones; the conversions below count frames instead."""
    return 1.001 if sel in ('29.97 NDF', '23.976') else 1.0


def nominal_fps(sel):
    """The frames a label second counts: 24 at 23.976, 30 at both 29.97 rates, else the rate."""
    s, _, fps = tc_fps(sel)
    if s == '23.976':
        return 24
    if s.startswith('29.97'):
        return 30
    return int(round(fps)) or 30


def true_fps(sel):
    """Frames per real second, as StruKture's TIMECODE OUT runs them: 24000/1001 at 23.976, 30000/1001 at both 29.97
    rates (drop-frame only relabels), else the rate itself."""
    s, _, fps = tc_fps(sel)
    if s == '23.976':
        return 24000.0 / 1001.0
    if s.startswith('29.97'):
        return 30000.0 / 1001.0
    return fps


def hmsf_to_frames(h, m, s, f, sel):
    """The frame count of a label (frame 0 at 00:00:00:00). Drop-frame (29.97 DF) labels skip frames 0 and 1 of every
    minute that is not a tenth one: frames = 30 x label seconds + f - 2 x (minutes - minutes // 10). Negative fields
    (an Offset of -n frames) count back."""
    n = nominal_fps(sel)
    mins = h * 60 + m
    frames = (mins * 60 + s) * n + f
    if tc_fps(sel)[1]:
        frames -= 2 * (mins - mins // 10)
    return frames


def frames_to_hmsf(frames, sel):
    """(h, m, s, f) of a frame count, as StruKture's TIMECODE OUT labels it (native SmpteEngine / LtcRenderer): at
    drop-frame D = N // 17982, M = N % 17982, N += 18 D + 2 max(0, (M - 2) // 1798); hours wrap at 24."""
    n, df = nominal_fps(sel), tc_fps(sel)[1]
    N = max(0, int(frames))
    if df:
        d, mm = divmod(N, 17982)
        N += 18 * d + 2 * max(0, (mm - 2) // 1798)
    return (N // (n * 3600)) % 24, (N // (n * 60)) % 60, (N // n) % 60, N % n


def hmsf_to_seconds(h, m, s, f, sel):
    """Real seconds of a label: its frame count over the true frame rate (exactly inverts StruKture's TIMECODE OUT,
    drop-frame included)."""
    return hmsf_to_frames(h, m, s, f, sel) / true_fps(sel)


def tc_valid(tc):
    """Is `tc` an 'HH:MM:SS:FF' label (separators : ; .)?"""
    return bool(tc) and bool(_TC.match(str(tc).strip()))


def anim_end(end, rate):
    """The Animation COMP range end (seconds) for a scene whose keys need `end`: the smallest end at or after it whose
    rate * end is a whole number (in double). TouchDesigner samples the range in ceil(rate * end) steps, and a range
    that is not a whole number of frames spreads them, so the scene plays progressively late (measured: 0.108 frame
    by 104 s with end 200.129875 at 60 fps). A whole-number rate: the next whole second."""
    end, rate = float(end), float(rate)
    if rate <= 0 or not math.isfinite(end):
        return end
    if rate == int(rate):
        return float(math.ceil(end))
    n = math.ceil(rate * end)
    for _ in range(1000):
        e0 = n / rate
        step = max(1.0, abs(e0)) * 2.220446049250313e-16 / 2
        for i in range(-64, 65):
            e = e0 + i * step
            if e >= end and e * rate == float(n):
                return e
        n += 1
    return math.ceil(rate * end) / rate


def tc_to_seconds(tc, sel):
    """Real seconds of a 'HH:MM:SS:FF' label (separators : ; .) at rate `sel`; invalid -> 0.0."""
    if not tc:
        return 0.0
    m = _TC.match(str(tc).strip())
    if not m:
        return 0.0
    h, mi, s, f = (int(g) for g in m.groups())
    return hmsf_to_seconds(h, mi, s, f, sel)


def seconds_to_tc(sec, sel):
    """The label for real seconds at `sel`: frame floor(sec x true fps) labelled as StruKture's TIMECODE OUT labels it
    (drop-frame counted, wraps at 24 h, ';' before frames for DF). A time a hair under a frame (floating error of a
    label's own seconds) is that frame."""
    s_sel, df, _ = tc_fps(sel)
    frames = int(math.floor(max(0.0, sec) * true_fps(s_sel) + 1e-6))
    h, m, s, f = frames_to_hmsf(frames, s_sel)
    return '%02d:%02d:%02d%s%02d' % (h, m, s, ';' if df else ':', f)


@dataclass(frozen=True)
class SceneSpan:
    id: str
    start: float
    length: Optional[float]
    order: int
    baked_at: str = ''


@dataclass(frozen=True)
class Range:
    id: str
    start: float
    end: float
    unset: bool


def scene_ranges(scenes: Sequence[SceneSpan]):
    """Each scene runs from its start to its length or the next scene's start, whichever is first."""
    starts = sorted({sc.start for sc in scenes if sc.start > 0})
    out = []
    for sc in scenes:
        nxt = next((v for v in starts if v > sc.start), math.inf)
        by_len = sc.start + sc.length if sc.length is not None else math.inf
        out.append(Range(sc.id, sc.start, min(by_len, nxt), not sc.start > 0))
    return out


@dataclass(frozen=True)
class Resolution:
    driving: Optional[str]
    scene_time: float
    cooking: frozenset
    next: Optional[str]
    to_next: Optional[float]
    warnings: tuple
    roles: dict = field(default_factory=dict)  # each cooking scene: 'live' (drives), 'preroll' or 'tail'


def _newest(group):
    # newest bake first; the list order breaks a tie
    return max(group, key=lambda sc: (sc.baked_at, -sc.order))


class Plan:
    """The scenes with their ranges and same-start warnings worked out once (they change only with the scenes table);
    resolve() then costs one pass over the scenes per frame."""

    def __init__(self, scenes):
        self.scenes = list(scenes)
        self.ranges = {r.id: r for r in scene_ranges(self.scenes)}
        groups = {}
        for sc in self.scenes:
            if sc.start > 0:
                groups.setdefault(sc.start, []).append(sc)
        self.warnings = tuple('same-start:' + ','.join(sorted(sc.id for sc in groups[start]))
                              for start in sorted(groups) if len(groups[start]) > 1)

    def __iter__(self):
        return iter(self.scenes)

    def __len__(self):
        return len(self.scenes)


def resolve(scenes, t, preroll, tail):
    """Which scene drives show time `t`, its scene time, the scenes that cook (driving, pre-roll, tail), each cooking
    scene's role (the strongest: live, then preroll, then tail) and the next. `scenes` is a Plan, or a sequence of
    SceneSpan (a Plan is made of it)."""
    plan = scenes if isinstance(scenes, Plan) else Plan(scenes)
    scenes, ranges, warnings = plan.scenes, plan.ranges, list(plan.warnings)
    if t is None:
        return Resolution(None, 0.0, frozenset(), None, None, tuple(warnings))

    live = [sc for sc in scenes if ranges[sc.id].start <= t < ranges[sc.id].end]
    set_live = [sc for sc in live if not ranges[sc.id].unset]
    driving = None
    if set_live:
        driving = _newest(set_live)
    elif live:
        driving = min(live, key=lambda sc: sc.order)

    cooking, roles = set(), {}
    if driving:
        cooking.add(driving.id)
        roles[driving.id] = 'live'
    for sc in scenes:
        r = ranges[sc.id]
        if r.start - preroll <= t < r.start and not r.unset:
            cooking.add(sc.id)
            roles.setdefault(sc.id, 'preroll')
        if r.end <= t < r.end + tail and r.end != math.inf:
            cooking.add(sc.id)
            roles.setdefault(sc.id, 'tail')

    ahead = [sc for sc in scenes if sc.start > t]
    nxt = None
    if ahead:
        soonest = min(sc.start for sc in ahead)
        nxt = _newest([sc for sc in ahead if sc.start == soonest])
    return Resolution(
        driving.id if driving else None,
        t - ranges[driving.id].start if driving else 0.0,
        frozenset(cooking),
        nxt.id if nxt else None,
        nxt.start - t if nxt else None,
        tuple(warnings),
        roles)


def rate_warning(source, scene_rates):
    """'' when the incoming timecode rate is unknown or is the set list's; else a sentence naming both."""
    if source is None or not scene_rates or set(scene_rates) == {source}:
        return ''
    return 'Timecode is %s fps but the set list is %s fps.' % (source, ' / '.join(sorted(scene_rates)))


# Clock sources: timecode (a Timecode OP: LTC In, MIDI In for MTC, Timecode CHOP), artnet (ArtTimeCode packets),
# internal (the show clock below), project (TouchDesigner's own timeline), chop (a CHOP channel of show seconds).
CLOCK_SOURCES = ('timecode', 'artnet', 'internal', 'project', 'chop')
EXTERNAL = ('timecode', 'artnet', 'chop')  # read through Clock: glitch refusal, hold, freewheel, latency


def tc_fields_ok(h, m, s, f, sel):
    """Can a timecode reading at rate `sel` have these fields? A garbled LTC frame reads frame 35 at 30 fps, minute
    61 or hour 25; drop-frame timecode has no frames 0 and 1 at the start of a minute that is not a tenth one."""
    try:
        h, m, s, f = int(h), int(m), int(s), int(f)
    except (TypeError, ValueError):
        return False
    s_sel, df, fps = tc_fps(sel)
    if not (0 <= h <= 23 and 0 <= m <= 59 and 0 <= s <= 59 and 0 <= f < int(round(fps))):
        return False
    return not (df and s == 0 and f < 2 and m % 10 != 0)


class Clock:
    """Timecode in, show time out. update(wall, reading, frame) -> (show seconds or None, state), state LOCKED,
    FREEWHEEL or LOST; `frame` is one timecode frame in seconds.

    - Readings that advance are followed smoothly: between them the time runs on with the wall clock, never more
      than one timecode frame past the last reading (timecode arrives 25-30 times a second, TouchDesigner draws 60).
    - A reading more than JUMP_FRAMES frames from where the timecode should be (the running time, the held reading,
      or the freewheel time) is not followed until CONFIRM readings in a row continue each other, or one has stood for
      CONFIRM frames (a locate while stopped): a real jump lands within about four drawn frames, while a garbled
      reading (an LTC decoder fed a short audio buffer reads a flipped bit for a frame) is refused; the time runs on
      meanwhile. A candidate given up (a reading went on from the old time) is counted in `glitches` only once
      GRACE frames passed without a reading going on from it: a sender that sends one more frame of the old place
      after a seek makes a jump (counted in `jumps`, like every jump followed), not a glitch. The caller refuses
      readings with impossible fields itself (refuse(): a glitch at once). With no time to compare against (never
      locked, or LOST) the first reading is taken at once.
    - A reading unchanged for more than 2 frames is held (stall='hold'): the time is that reading exactly, still
      LOCKED, no dropout (`held` is True). With stall='freewheel' (a source that freezes its last value when its
      signal goes) it is a loss instead, counted from when the reading last changed.
    - A missing reading counts on at rate 1 from the last good time for `freewheel` seconds (FREEWHEEL), then is
      LOST. The first missing reading after a good one is one dropout, however late it comes.
    - `latency` (seconds) is added to the time while it runs (LOCKED and not held, FREEWHEEL): the timecode a
      decoder reads is older than the sound heard with it. A held reading is the stop position exactly."""

    JUMP_FRAMES = 2.0
    CONFIRM = 3
    GRACE = 6  # frames a candidate given up may still be gone on from (then it was a jump) before it is a glitch

    def __init__(self, freewheel=2.0, frame=1 / 30.0, stall='hold', latency=0.0):
        self.freewheel = float(freewheel)
        self.frame = float(frame)
        self.stall = stall
        self.latency = float(latency)
        self.last = None  # the last good show time
        self.dropouts = 0
        self.glitches = 0  # readings refused: impossible fields, or a candidate nothing went on from
        self.jumps = 0  # jumps followed once confirmed: a locate, a seek, the next song
        self._good_wall = 0.0
        self._state = 'LOST'
        self._refused = None
        self.reset()

    def reset(self, lose=False):
        """Forget the reading history (another timecode source): its first reading is new and a hold is timed
        afresh. The last good time stays for a freewheel unless `lose` (the clock source changed)."""
        self.held = False
        self._reading = None
        self._changed = 0.0
        self._anchor = None
        self._pending = None  # a jump waiting for confirmation: [wall it came, wall of its last new reading, reading, n]
        self._given_up = None  # the last candidate given up, the same fields: a glitch unless gone on from in GRACE
        if lose:
            self.last, self._state = None, 'LOST'

    @property
    def reading(self):
        """The last reading the clock followed (None before the first, or after reset())."""
        return self._reading

    @property
    def pending(self):
        """A reading off the expected timecode waiting for confirmation, or None."""
        return self._pending[2] if self._pending else None

    def _lock(self, wall, t):
        self.last, self._good_wall, self._state = t, wall, 'LOCKED'
        return t, 'LOCKED'

    def _run_on(self, wall, frames=1.0):
        aw, at = self._anchor
        return at + min(max(0.0, wall - aw), frames * self.frame)  # a wall clock that steps back is no time passed

    def _expect(self, wall):
        """Where the timecode should be now, or None with nothing to compare against."""
        if self._state == 'LOCKED' and self._anchor is not None:
            if self.held:
                return self._reading
            aw, at = self._anchor
            return at + max(0.0, wall - aw)
        if self._state == 'FREEWHEEL' and self.last is not None:
            return self.last + max(0.0, wall - self._good_wall)
        return None

    def _give_up(self, p):
        """Candidate `p` is not followed now; a glitch once GRACE frames pass with nothing going on from it."""
        if self._given_up is not None:
            self.glitches += self._given_up[3]
        self._given_up = p

    def _expire(self, wall):
        g = self._given_up
        if g is not None and wall - g[1] > self.GRACE * self.frame:
            self.glitches += g[3]
            self._given_up = None

    def _drop_pending(self):
        if self._pending is not None:
            self._give_up(self._pending)
            self._pending = None

    def _goes_on(self, p, wall, tc):
        return abs(tc - (p[2] + max(0.0, wall - p[1]))) <= self.JUMP_FRAMES * self.frame

    def _confirmed(self, wall, tc):
        p = self._pending
        if p is not None:
            if tc == p[2]:  # the candidate again: confirmed once it has stood for CONFIRM frames
                return wall - p[1] >= self.CONFIRM * self.frame
            if self._goes_on(p, wall, tc):
                p[1], p[2], p[3] = wall, tc, p[3] + 1
                return p[3] >= self.CONFIRM
            self._give_up(p)  # it did not go on; this reading may start a jump of its own
        g = self._given_up
        if g is not None and tc != g[2] and self._goes_on(g, wall, tc):
            self._given_up = None  # a candidate given up goes on after all: the same jump, taken up again
            self._pending = [g[0], wall, tc, g[3] + 1]
            return self._pending[3] >= self.CONFIRM
        self._pending = [wall, wall, tc, 1]
        return False

    def _coast(self, wall):
        """No reading to follow this frame (a refused or unconfirmed one): run on, or keep freewheeling."""
        if self._state == 'LOCKED' and self._anchor is not None:
            if self.held:
                return self._lock(wall, self._reading)
            return self._lock(wall, self._run_on(wall, self.CONFIRM + 1))
        return self._missing(wall, count=False)

    def refuse(self, wall, key=None):
        """A reading the caller refused (impossible fields): counted once per distinct `key`, never followed."""
        if key is None or key != self._refused:
            self.glitches += 1
        self._refused = key
        self._expire(float(wall))
        return self._out(*self._coast(float(wall)))

    def update(self, wall, tc, frame=None):
        self._refused = None
        return self._out(*self._update(wall, tc, frame))

    def _out(self, t, state):
        if t is not None and self.latency and not self.held:
            t += self.latency
        return t, state

    def _update(self, wall, tc, frame):
        if frame:
            self.frame = float(frame)
        wall = float(wall)
        self._expire(wall)
        if tc is not None:
            tc = float(tc)
            if tc != self._reading:
                exp = self._expect(wall)
                if exp is None or abs(tc - exp) <= self.JUMP_FRAMES * self.frame:
                    self._drop_pending()  # it goes on from where the time had got to: a candidate is given up
                elif self._confirmed(wall, tc):
                    self._pending = None  # a real jump: a locate, a seek, the next song
                    self.jumps += 1
                else:
                    return self._coast(wall)
                self._reading, self._changed, self._anchor, self.held = tc, wall, (wall, tc), False
                return self._lock(wall, tc)
            self._drop_pending()
            if wall - self._changed <= 2 * self.frame:  # the same reading, still within its frames: run on
                return self._lock(wall, self._run_on(wall))
            if self.stall != 'freewheel':  # standing still: held
                self.held = True
                return self._lock(wall, tc)
            if self._state == 'LOCKED':  # frozen: lost since the reading last changed
                self.last, self._good_wall = tc, self._changed
        return self._missing(wall)

    def _missing(self, wall, count=True):
        self.held = False  # no reading, or a frozen one
        if self.last is None:
            self._state = 'LOST'
            return None, 'LOST'
        if self._state == 'LOCKED' and count:
            self.dropouts += 1
        elapsed = max(0.0, wall - self._good_wall)
        if elapsed > self.freewheel:
            self._state = 'LOST'
            return None, 'LOST'
        self._state = 'FREEWHEEL'
        return self.last + elapsed, 'FREEWHEEL'


# ArtTimeCode (Art-Net 4): ID 'Art-Net\0', OpCode 0x9700 little-endian, ProtVer hi/lo, Filler1, StreamId, Frames,
# Seconds, Minutes, Hours, Type (0 Film 24, 1 EBU 25, 2 DF 29.97, 3 SMPTE 30).
ARTNET_ID = b'Art-Net\x00'
ARTNET_OP_TIMECODE = 0x9700
ARTNET_TC_RATES = {0: '24', 1: '25', 2: '29.97 DF', 3: '30'}


def parse_art_timecode(data):
    """An ArtTimeCode packet -> (hours, minutes, seconds, frames, rate label); None for anything else: another
    Art-Net packet (ArtDmx, ArtPoll ...), a packet too short, an unknown Type. Fields are not range-checked here
    (tc_fields_ok does that)."""
    if isinstance(data, str):
        data = data.encode('latin-1', 'replace')
    try:
        b = bytes(data)
    except (TypeError, ValueError):
        return None
    if len(b) < 19 or b[:8] != ARTNET_ID or (b[8] | b[9] << 8) != ARTNET_OP_TIMECODE:
        return None
    rate = ARTNET_TC_RATES.get(b[18])
    if rate is None:
        return None
    return b[17], b[16], b[15], b[14], rate


def art_timecode_packet(h, m, s, f, kind=3):
    """An ArtTimeCode packet (tests, and a stand-in sender)."""
    return ARTNET_ID + bytes([0x00, 0x97, 0, 14, 0, 0, f, s, m, h, kind])


class ShowClock:
    """Clock Source Internal: show seconds that run through the whole set list, the gaps between scenes included,
    while it plays; it drives the outputs like timecode (a preview does not). It starts stopped: a reload never starts
    a show by itself.
    - play() runs from where it stands; pause() stops there; stop() stops and goes back to where play() last started
      (or where locate() put it while stopped).
    - go(start) jumps to a scene's Start TC and plays.
    - With `loop` on, the scene the clock is in plays again from its start when it reaches its end (where its length,
      or the next scene's start, ends it)."""

    def __init__(self, pos=0.0):
        self.pos = max(0.0, float(pos))
        self.home = self.pos
        self.playing = False
        self.loop = False

    @classmethod
    def from_saved(cls, pos, playing=False):
        """The clock a saved project comes back with: at its saved position, stopped whatever it was doing."""
        return cls(pos)

    def play(self):
        if not self.playing:
            self.home, self.playing = self.pos, True

    def pause(self):
        self.playing = False

    def stop(self):
        self.playing, self.pos = False, self.home

    def locate(self, t):
        self.pos = max(0.0, float(t))
        if not self.playing:
            self.home = self.pos

    def go(self, start):
        self.pos = self.home = max(0.0, float(start))
        self.playing = True

    def advance(self, dt, scenes=()):
        """Move on by `dt` wall seconds while playing; returns the position."""
        if not self.playing or dt <= 0:
            return self.pos
        new = self.pos + dt
        if self.loop and scenes:
            r = scene_range_at(scenes, self.pos)
            if r is not None and r.end != math.inf and new >= r.end > r.start:
                new = r.start + (new - r.start) % (r.end - r.start)
        self.pos = new
        return new


# Show Rate: the rate the component's own time runs at, so StruKture bakes at it and each timecode frame is one scene
# frame. (menu name, rate); 'auto' takes the incoming timecode's rate once one is read, else 30.
SHOW_RATES = (('23976', 23.976), ('24', 24.0), ('25', 25.0), ('2997', 29.97), ('30', 30.0), ('50', 50.0),
              ('60', 60.0))
_TC_SHOW_RATE = {'23.976': 23.976, '24': 24.0, '25': 25.0, '29.97 NDF': 29.97, '29.97 DF': 29.97, '30': 30.0,
                 '50': 50.0, '60': 60.0}


_TRUE_RATES = ((23.976, 24000.0 / 1001.0), (29.97, 30000.0 / 1001.0))


def frame_rate(rate):
    """Frames per real second of a Show Rate or a scene's rate: 23.976 and 29.97 (however they are written: the
    menu's 23.976, StruKture's 29.97 or 30000/1001) are 24000/1001 and 30000/1001, the rates TIMECODE OUT counts
    frames at and hmsf_to_seconds reads labels at; every other rate is itself. Frame k of a scene is at k / this."""
    r = float(rate or 0.0)
    for nominal, true in _TRUE_RATES:
        if abs(r - nominal) < 1e-3:
            return true
    return r


def same_rate(a, b):
    """Do two rates count the same frames (29.97 and 30000/1001 do)?"""
    return abs(frame_rate(a) - frame_rate(b)) < 1e-9


def show_rate(choice, tc_label=None):
    """The Show Rate (frames per real second, frame_rate) for the menu choice: a rate of SHOW_RATES, or 'auto': the
    incoming timecode's rate (a label of RATES), else 30."""
    rates = dict(SHOW_RATES)
    if choice in rates:
        return frame_rate(rates[choice])
    return frame_rate(_TC_SHOW_RATE.get(tc_label, 30.0))


def show_rate_name(rate):
    """The Show Rate menu name of a rate (fps, 29.97 or 30000/1001 alike), or None when it is none of SHOW_RATES."""
    return next((n for n, r in SHOW_RATES if same_rate(r, rate)), None)


def frame_index(v, rate):
    """The scene frame scene time `v` (s) falls in at `rate` (frame_rate: the timecode's own frame length, so the
    frame a label decodes to is that label's frame at every rate, 29.97 and 23.976 included). A time a hair under a
    frame (floating error of the timecode's own frame) is that frame."""
    return int(math.floor(float(v) * frame_rate(rate) + 1e-4))


def scene_frame(v, rate):
    """Scene time `v` (s) on its frame at `rate`: the start of the frame it falls in (frame_index), so each timecode
    frame plays one whole scene frame (no in-between frames when TouchDesigner cooks faster than the show rate). The
    Animation COMP reads its curve at whole frames and blends linearly between them (measured), so an index on the
    frame gives that frame's value."""
    if v is None or rate <= 0:
        return v
    return frame_index(v, rate) / frame_rate(rate)


class Drops:
    """TouchDesigner frames missed: absTime.frame jumping by more than one between two Ticks (TouchDesigner skips
    frames to keep real time). total since start; last_minute(now)."""

    def __init__(self):
        self.total, self._last, self._log = 0, None, []

    def tick(self, frame, now):
        last, self._last = self._last, frame
        if last is not None and frame - last > 1:
            n = frame - last - 1
            self.total += n
            self._log.append((float(now), n))
            if len(self._log) > 600:
                del self._log[:300]
            return n
        return 0

    def last_minute(self, now):
        while self._log and now - self._log[0][0] > 60.0:
            self._log.pop(0)
        return sum(n for _, n in self._log)

    def reset(self):
        self.total, self._log = 0, []


def scene_range_at(scenes, t):
    """The Range of the scene that drives show time `t`, or None."""
    plan = scenes if isinstance(scenes, Plan) else Plan(scenes)
    sid = resolve(plan, t, 0.0, 0.0).driving
    return plan.ranges.get(sid) if sid is not None else None


class Confirm:
    """Two clicks for a change that would disturb a running show: ask(key, now) is False the first time (the caller
    says "click again"), True when the same key is asked again within `window` seconds."""

    def __init__(self, window=2.0):
        self.window = float(window)
        self._key, self._at = None, -math.inf

    def ask(self, key, now):
        if key == self._key and 0.0 <= now - self._at <= self.window:
            self._key, self._at = None, -math.inf
            return True
        self._key, self._at = key, float(now)
        return False


def show_running(src, state, held, playing):
    """Does the show clock run (a change of source, port or scenes would be seen)? Timecode, Art-Net or CHOP seconds
    LOCKED and moving, or FREEWHEEL; the internal clock playing."""
    if src in EXTERNAL:
        return state == 'FREEWHEEL' or (state == 'LOCKED' and not held)
    return src == 'internal' and bool(playing)


def scrub_refusal(src, previewing):
    """None when the show strip may move the time (the internal clock, or a preview), else the sentence why not."""
    if previewing or src == 'internal':
        return None
    if src == 'project':
        return "TouchDesigner's timeline drives the show: scrub it there, or switch to INTERNAL."
    return 'Timecode drives the show: the strip only scrubs INTERNAL or a preview.'


# ---- GPU: the scene COMPs that cook, and the memory of those off screen ----

ROLES = ('live', 'preroll', 'tail')  # a cooking scene COMP's role (resolve), strongest first
UNLOAD_STATES = ROLES + ('unloading', 'unloaded', 'loaded')  # off screen: being released, released, kept
UNLOAD_METHODS = ('progressive', 'immediate')
_RANK = {'live': 3, 'preroll': 2, 'tail': 1}


def comp_roles(roles, comp_paths):
    """{scene id: role} -> {scene COMP path: role}; a COMP several scenes use takes the strongest of their roles."""
    out = {}
    for sid, role in roles.items():
        path = comp_paths.get(sid)
        if path is not None and _RANK.get(role, 0) > _RANK.get(out.get(path), 0):
            out[path] = role
    return out


def comp_holds(outer, inner):
    """True when the COMP at path `outer` holds the operator at `inner` (inside it, at any depth; not itself)."""
    return bool(outer) and bool(inner) and inner.startswith(outer.rstrip('/') + '/')


def with_relatives(roles, comps):
    """`roles` ({scene COMP path: role}, comp_roles) and every other scene COMP of `comps` that holds one of them or
    is inside one, with the strongest role of those: switching a COMP's cooking off stops everything inside it (a
    scene COMP holding the live one would black it out), and a scene COMP inside the live one is part of its picture.
    Those cook, and are never unloaded, while that role lasts."""
    out = dict(roles)
    for c in comps:
        if c in roles:
            continue
        best = None
        for p, r in roles.items():
            if (comp_holds(c, p) or comp_holds(p, c)) and _RANK.get(r, 0) > _RANK.get(best, 0):
                best = r
        if best is not None:
            out[c] = best
    return out


def cooking_comps(on, holding, comps):
    """The scene COMPs whose cooking is on (Control Cook): those with a role (`on`, with_relatives), those whose
    unload delay or release runs (`holding`) and every scene COMP of `comps` that holds one of those or is inside one.
    TouchDesigner releases a COMP's TOPs and POPs (all but locked ones) the moment its cooking goes off, so a scene
    COMP off screen keeps cooking until its unload is done: a scene that comes back within its delay still has its
    memory, and the release is spread as Unload Method says."""
    out = set(on)
    hold = [p for p in holding if p not in out]
    out.update(hold)
    for c in comps:
        if c not in out and any(comp_holds(c, p) or comp_holds(p, c) for p in hold):
            out.add(c)
    return out


def scene_overlaps(song_comps):
    """`song_comps`: [(song id, its scene COMP's path)] in set-list order. Every song whose scene COMP holds another
    song's: [{'song', 'comp', 'contains': [song ids, in set-list order]}]. (Two songs on the same COMP share it:
    that is no overlap.)"""
    out = []
    for sid, path in song_comps:
        inside = [s for s, p in song_comps if s != sid and comp_holds(path, p)]
        if inside:
            out.append({'song': sid, 'comp': path, 'contains': inside})
    return out


def overlaps_of(path, song_comps, sid=None):
    """What scene COMP `path` (song `sid`'s, or a new one) overlaps among `song_comps` (other songs' COMPs):
    ([song ids whose COMP it holds], [song ids whose COMP holds it])."""
    others = [(s, p) for s, p in song_comps if s != sid]
    return [s for s, p in others if comp_holds(path, p)], [s for s, p in others if comp_holds(p, path)]


def outside_paths(comp, paths):
    """The operator paths of `paths` (a scene's bindings) that are neither scene COMP `comp` nor inside it, sorted,
    each once (status bindingsOutside). [] when there is no scene COMP to compare with."""
    if not comp:
        return []
    return sorted({p for p in paths if p and p != comp and not comp_holds(comp, p)})


def unload_families(method):
    """What an unload releases: Progressive, TOPs and POPs, a few at a time; Immediate, every TOP at once."""
    return ('TOP', 'POP') if method == 'progressive' else ('TOP',)


def unload_targets(ops, families):
    """The operators of a scene COMP an unload releases: those of `families` that are not locked (a locked operator
    keeps its data)."""
    return [o for o in ops if o.family in families and not o.lock]


class Unloader:
    """Releases the CPU and GPU memory of scene COMPs that went off screen.

    Each scene COMP has a state: its role while it cooks (live, preroll, tail: comp_roles); off screen 'unloading' (its
    Unload Delay runs, then its operators are released), 'unloaded' (all of them released) or 'loaded' (Unload GPU is
    off: nothing releases it here. It keeps its memory only while its cooking stays on, Control Cook off: TouchDesigner
    frees a COMP's TOPs and POPs the moment its cooking goes off, so with Control Cook on the component reports it
    'unloaded'). A COMP that cooks again before its unload is done is left alone from then on (what was
    already released comes back on its next cook): a jump back, a preview, a thumbnail.

    set_comps() whenever the scene COMPs or their roles change; tick() once a frame (nothing to do costs one test). A
    tick starts the unloads whose delay ran out (gather(path, families) lists what to release: the caller leaves locked
    operators out, they keep their data) and releases operators, at most budget_ms milliseconds a frame (at least one)
    when the method is Progressive, every one in that frame when Immediate."""

    def __init__(self, delay=30, method='progressive', budget_ms=1.0, active=True):
        self.delay, self.method, self.budget_ms, self.active = int(delay), method, float(budget_ms), bool(active)
        self.state = {}  # scene COMP path -> state
        self.info = {}  # scene COMP path -> its latest unload: started, done (frames), items, ms, worst (ms a frame)
        self.last = None  # the latest unload that finished: its info and 'comp'
        self._due = {}  # scene COMP path -> the frame its unload starts
        self._queue = []  # [scene COMP path, its operators left (last first)], in the order their delays ran out

    @property
    def busy(self):
        return bool(self._due or self._queue)

    def pending(self, path, frame):
        """Frames from `frame` until the unload of `path` starts (0: due or being released), or None when none waits."""
        if any(q[0] == path for q in self._queue):
            return 0
        due = self._due.get(path)
        return None if due is None else max(0, due - frame)

    def set_comps(self, frame, comps, roles):
        """`comps`: every scene COMP (paths); `roles`: {path: live | preroll | tail} of those that cook now. A COMP
        that cooks again cancels its unload; one that stops cooking (or is first seen off screen) starts its delay.
        Returns the COMPs that just started their pre-roll from off screen: the caller cooks their picture back now,
        so the first frame on screen does not stall."""
        back = []
        for path in [p for p in self.state if p not in comps]:
            self._forget(path)
        for path in sorted(comps):
            role, prev = roles.get(path), self.state.get(path)
            if role is not None:
                self._cancel(path)
                if role == 'preroll' and prev not in ROLES:
                    back.append(path)
                self.state[path] = role
            elif prev is None or prev in ROLES:
                self._off(path, frame)
        return back

    def set_active(self, frame, active):
        """Unload GPU on or off. Off cancels every unload waiting or under way (those COMPs keep what they still hold);
        on starts the delay of every COMP off screen that holds its memory."""
        active = bool(active)
        if active == self.active:
            return
        self.active = active
        for path, st in sorted(self.state.items()):
            if not active and st == 'unloading':
                self._cancel(path)
                self.state[path] = 'loaded'
            elif active and st == 'loaded':
                self._off(path, frame)

    def _off(self, path, frame):
        if self.active:
            self.state[path] = 'unloading'
            self._due[path] = frame + max(0, int(self.delay))
        else:
            self.state[path] = 'loaded'

    def _cancel(self, path):
        self._due.pop(path, None)
        if any(q[0] == path for q in self._queue):
            self._queue = [q for q in self._queue if q[0] != path]

    def _forget(self, path):
        self._cancel(path)
        self.state.pop(path, None)
        self.info.pop(path, None)

    def tick(self, frame, gather, unload, clock):
        """Once a frame: start the unloads due at `frame`, then release operators (unload(op)). clock() reads
        milliseconds. Returns how many operators were released."""
        if not self._due and not self._queue:
            return 0
        t0 = clock()
        families = unload_families(self.method)
        for path in sorted((p for p, f in self._due.items() if frame >= f), key=lambda p: (self._due[p], p)):
            del self._due[path]
            t1 = clock()
            items = list(gather(path, families))
            items.reverse()  # released in the order gathered, from the end of the list
            took = clock() - t1
            self.info[path] = {'started': frame, 'done': None, 'items': len(items), 'ms': took, 'worst': took,
                               'frames': 0, 'method': self.method}
            self._queue.append([path, items])
        immediate, n, spent = self.method == 'immediate', 0, False
        while self._queue and not spent:
            path, items = self._queue[0]
            info = self.info[path]
            t1 = clock()
            while items:
                unload(items.pop())
                n += 1
                if not immediate and clock() - t0 >= self.budget_ms:
                    spent = True
                    break
            took = clock() - t1
            info['ms'] += took
            info['worst'] = max(info['worst'], took)
            info['frames'] = frame - info['started'] + 1
            if not items:
                info['done'] = frame
                self.state[path] = 'unloaded'
                self.last = dict(info, comp=path)
                self._queue.pop(0)
        return n


def gpu_status(control_cook, unload, method, budget_ms, preroll, delay, comps, states, mem, card=None):
    """The `gpu` block of status: the settings, each scene COMP (in set-list order) with its state and its GPU memory in
    MB (None until measured), and the card's figures (or None)."""
    return {'controlCook': bool(control_cook), 'unload': bool(unload), 'method': method,
            'budgetMs': float(budget_ms), 'prerollSec': float(preroll), 'delayFrames': int(delay),
            'scenes': [{'comp': p, 'state': states.get(p, 'loaded'), 'mem_mb': mem.get(p)} for p in comps],
            'card': card}


# ---- the project's output: one resolution and aspect every picture follows ----

RESOLUTIONS = (('1280x720', '1280 × 720', 1280, 720), ('1920x1080', '1920 × 1080 (HD)', 1920, 1080),
               ('2560x1440', '2560 × 1440', 2560, 1440), ('3840x2160', '3840 × 2160 (UHD)', 3840, 2160),
               ('1080x1920', '1080 × 1920 (portrait)', 1080, 1920))
ASPECTS = (('auto', 'From resolution', None), ('16x9', '16:9', (16, 9)), ('4x3', '4:3', (4, 3)),
           ('1x1', '1:1', (1, 1)), ('21x9', '21:9', (21, 9)), ('9x16', '9:16', (9, 16)))
FITS = (('fit', 'Fit (letterbox)'), ('fill', 'Fill (crop)'), ('stretch', 'Stretch'), ('native', 'Native'))
FIT_TOP = {'fit': 'fitbest', 'fill': 'fitoutside', 'stretch': 'fill', 'native': 'nativeres'}  # the Fit TOP's Fit
RES_MIN, RES_MAX = 16, 16384
THUMB_LONG = 320  # a thumbnail's long side; its aspect is the output's
PREVIEW_BOX = (1280, 720)  # the display's live picture is drawn within this at the output's aspect


def _whole(v, default):
    try:
        v = int(round(float(v)))
    except (TypeError, ValueError):
        return default
    return min(RES_MAX, max(RES_MIN, v))


def resolution_size(res, w, h):
    """Resolution (a preset's name, or 'custom' with W x H) -> (W, H) in whole pixels, each RES_MIN..RES_MAX."""
    for name, _, pw, ph in RESOLUTIONS:
        if res == name:
            return pw, ph
    return _whole(w, 1920), _whole(h, 1080)


def fit_size(aspect, box_w, box_h):
    """The largest whole-pixel frame of `aspect` (width / height) inside box_w x box_h (at least 1 x 1)."""
    if box_w / float(box_h) > aspect:
        return max(1, int(round(box_h * aspect))), int(box_h)
    return int(box_w), max(1, int(round(box_w / aspect)))


def output_format(res, w, h, aspect, aw, ah, fit):
    """The output every picture follows: {'w', 'h', 'aspect' (w / h of the frame, as set), 'fit'}. Resolution: a
    preset or Custom W x H; Aspect 'auto' takes the resolution's own, an override (a preset, or 'custom' aw:ah) makes
    the frame the largest of that aspect inside the resolution (pixels stay square); Fit: how a picture of another
    size lands in it (fit, fill, stretch, native)."""
    W, H = resolution_size(res, w, h)
    ratio = None
    for name, _, pair in ASPECTS:
        if aspect == name and pair is not None:
            ratio = pair[0] / float(pair[1])
    if aspect == 'custom':
        try:
            a, b = float(aw), float(ah)
            ratio = a / b if a > 0 and b > 0 else None
        except (TypeError, ValueError):
            ratio = None
    if ratio is None:
        ow, oh, ratio = W, H, W / float(H)
    else:
        ow, oh = fit_size(ratio, W, H)
    return {'w': ow, 'h': oh, 'aspect': round(ratio, 6), 'fit': fit if fit in FIT_TOP else 'fit'}


def fit_rect(sw, sh, dw, dh, fit):
    """Where a picture sw x sh lands in an output dw x dh: (x, y, w, h) from the output's bottom left, centred.
    fit: whole picture inside (letterbox); fill: the output covered (cropped); stretch: the output exactly; native:
    the picture's own pixels."""
    if fit == 'stretch':
        return 0.0, 0.0, float(dw), float(dh)
    if fit == 'native':
        s = 1.0
    elif fit == 'fill':
        s = max(dw / float(sw), dh / float(sh))
    else:
        s = min(dw / float(sw), dh / float(sh))
    w, h = sw * s, sh * s
    return (dw - w) / 2.0, (dh - h) / 2.0, w, h


def thumb_size(aspect):
    """A thumbnail at the output's aspect, its long side THUMB_LONG: 16:9 320 x 180, 9:16 180 x 320."""
    return fit_size(aspect, THUMB_LONG, THUMB_LONG)


def output_label(fmt):
    """'1920 × 1080 · 16:9 · FIT' for the display."""
    a = fmt['aspect']
    name = next((lab for n, lab, pair in ASPECTS if pair and abs(pair[0] / float(pair[1]) - a) < 1e-4), '%.3g:1' % a)
    return '%d × %d · %s · %s' % (fmt['w'], fmt['h'], name, fmt['fit'].upper())


class PayloadError(ValueError):
    """A request the component cannot take; `code` is the link's error code ('BAD_REQUEST', 'PROTOCOL', ...)."""

    def __init__(self, code, message):
        super().__init__(message)
        self.code = code
        self.message = message


# The key layout key_rows writes; a golden table measured otherwise must not be written with it.
_KEY_LAYOUT = {'segmentFnOn': 'right', 'lastSegmentFnRow': 'last', 'slopeUnit': 'per-frame',
               'slopeColumns': {'start': 'inslope', 'end': 'outslope of the next row',
                                'lastEnd': 'inslope of the last row'}}


def _cell(v):
    return repr(float(v))


def key_rows(channel_id, keys, golden_meta, start=0, stop=None):
    """Keys-table rows (columns golden_meta['keysColumns']) for one channel's contract keys [t, v, fn, inSlope?,
    outSlope?]: fn is the function of the segment starting at the key, and a cubic key's slopes are that
    segment's start and end slopes in value units per second. As TouchDesigner was measured to read them:
    x = xOrigin + rate * t, slopes per frame, a row's inslope starts its segment and the next row's outslope
    ends it, and the last segment takes its function and end slope from the last row. `start`/`stop`: the rows of
    keys[start:stop] only (each row reads its neighbours), so a big channel can be laid out a slice at a time."""
    m = golden_meta
    bad = [k for k, v in _KEY_LAYOUT.items() if m.get(k) != v]
    if bad:
        raise ValueError('key_rows cannot lay out keys measured as ' + ', '.join('%s=%r' % (k, m.get(k)) for k in bad))
    fns = m['fnExpr']
    n = len(keys)
    stop = n if stop is None else min(stop, n)
    for i in range(start, stop):
        if keys[i][2] not in fns:
            raise PayloadError('BAD_REQUEST', '%s: unknown key function %r' % (channel_id, keys[i][2]))
    rate, origin = float(m['rate']), float(m['xOrigin'])
    cols = m['keysColumns']
    pos = {c: j for j, c in enumerate(cols)}
    blank = ['0.0'] * len(cols)
    jid, jx, jy, jin, jout, jex = (pos.get(c) for c in ('id', 'x', 'y', 'inslope', 'outslope', 'expression'))
    zero = repr(0.0)

    def end_slope(k):  # a cubic key's segment end slope, per frame
        return repr(float(k[4]) / rate) if k[2] == 'cubic' and len(k) > 4 else zero

    rows = []
    for i in range(start, stop):
        k = keys[i]
        last = n > 1 and i == n - 1
        seg = keys[i - 1] if last else k  # the segment this row's function (and inslope) belongs to
        if last:
            ins = end_slope(seg)
        elif i < n - 1 and k[2] == 'cubic' and len(k) > 3:
            ins = repr(float(k[3]) / rate)
        else:
            ins = zero
        row = blank[:]
        if jid is not None:
            row[jid] = channel_id
        if jx is not None:
            row[jx] = repr(float(origin + rate * k[0]))
        if jy is not None:
            row[jy] = repr(float(k[1]))
        if jin is not None:
            row[jin] = ins
        if jout is not None:
            row[jout] = end_slope(keys[i - 1]) if i > 0 else zero
        if jex is not None:
            row[jex] = fns[seg[2]]
        rows.append(row)
    return rows


def channel_row(name, channel_id, golden_meta):
    """The channels-table row for one channel, with TouchDesigner's own defaults (hold before and after)."""
    m = golden_meta
    return [{'name': name, 'id': channel_id}.get(c, m['channelDefaults'].get(c, '')) for c in m['channelsColumns']]


# ---- the link contract (strukture.timeline.1): validation, routing, PIN, ids, sidecar path, chunk assembly ----

PROTOCOL = 'strukture.timeline.1'
PREFIX = '/strukture/v1/'
MAX_VERIFY_TIMES = 20000
_FNS = ('constant', 'linear', 'cubic')
_KINDS = ('float', 'int', 'toggle', 'menu')


def _bad(msg):
    return PayloadError('BAD_REQUEST', msg)


def _num(v, what):
    if not isinstance(v, bool) and isinstance(v, (int, float)):
        try:
            f = float(v)
        except OverflowError:  # an integer past float range
            f = math.inf
        if math.isfinite(f):
            return f
    raise _bad('%s must be a finite number' % what)


def _str(v, what, nonempty=False):
    if not isinstance(v, str) or (nonempty and not v):
        raise _bad('%s must be %s string' % (what, 'a non-empty' if nonempty else 'a'))
    return v


def _dict(v, what):
    if not isinstance(v, dict):
        raise _bad('%s must be an object' % what)
    return v


def _check_protocol(payload):
    _dict(payload, 'the request')
    if payload.get('protocol') != PROTOCOL:
        raise PayloadError('PROTOCOL', 'protocol must be %s, got %r' % (PROTOCOL, payload.get('protocol')))


def _opt(v, what, fn):
    return None if v is None else fn(v, what)


def _path_or_empty(v, what):
    """An operator path from a payload: '' (none) or an absolute path of plain names (op_path)."""
    s = _str(v, what)
    return op_path(s, what) if s else s


def _scene_record(r):
    _dict(r, 'scene')
    out = {'id': _str(r.get('id'), 'scene.id', True), 'name': _str(r.get('name'), 'scene.name'),
           'order': _num(r.get('order'), 'scene.order'), 'startTc': _str(r.get('startTc'), 'scene.startTc'),
           'startSec': _num(r.get('startSec'), 'scene.startSec'), 'fps': _str(r.get('fps'), 'scene.fps'),
           'rate': _num(r.get('rate'), 'scene.rate'),
           'length': _opt(r.get('length'), 'scene.length', _num),
           'sceneComp': _path_or_empty(r.get('sceneComp'), 'scene.sceneComp'),
           'target': _opt(r.get('target'), 'scene.target', _path_or_empty),
           'bakeVersion': _str(r.get('bakeVersion'), 'scene.bakeVersion'),
           'bakedAt': _str(r.get('bakedAt'), 'scene.bakedAt'), 'baker': _str(r.get('baker'), 'scene.baker'),
           'worstError': _num(r.get('worstError'), 'scene.worstError'),
           'thumbAt': _opt(r.get('thumbAt'), 'scene.thumbAt', _num)}
    if out['rate'] <= 0:
        raise _bad('scene.rate must be greater than 0')
    return out


def _key(cid, i, k):
    if not isinstance(k, (list, tuple)) or not 3 <= len(k) <= 5:
        raise _bad('%s key %d must be [t, v, fn, inSlope?, outSlope?]' % (cid, i))
    t, v = _num(k[0], '%s key %d t' % (cid, i)), _num(k[1], '%s key %d value' % (cid, i))
    fn = k[2]
    if fn not in _FNS:
        raise _bad('%s key %d: unknown function %r' % (cid, i, fn))
    if fn == 'cubic':
        if len(k) != 5:
            raise _bad('%s key %d: a cubic key needs inSlope and outSlope' % (cid, i))
        return [t, v, fn, _num(k[3], '%s key %d inSlope' % (cid, i)), _num(k[4], '%s key %d outSlope' % (cid, i))]
    if len(k) != 3:
        raise _bad('%s key %d: slopes only belong on a cubic key' % (cid, i))
    return [t, v, fn]


def _channel(c):
    _dict(c, 'channel')
    cid = _str(c.get('id'), 'channel.id', True)
    kind = c.get('kind')
    if kind not in _KINDS:
        raise _bad('%s: unknown kind %r' % (cid, kind))
    out = {'id': cid, 'op': op_path(c.get('op'), cid + ' op'), 'par': _str(c.get('par'), cid + ' par'),
           'kind': kind, 'lane': _str(c.get('lane'), cid + ' lane')}
    if kind == 'menu':
        menu = c.get('menu')
        if not isinstance(menu, list) or not menu or not all(isinstance(m, str) for m in menu):
            raise _bad('%s: a menu channel needs menu, a list of names' % cid)
        out['menu'] = list(menu)
    elif c.get('menu') is not None:
        raise _bad('%s: menu only belongs on a menu channel' % cid)
    keys = c.get('keys')
    if not isinstance(keys, list) or not keys:
        raise _bad('%s: keys must be a non-empty list' % cid)
    out['keys'] = _keys(cid, keys)
    return out


_FLOATS = (int, float)


def _keys(cid, keys):
    """Every key of a channel checked and coerced, times strictly increasing. The common key (a list of finite
    numbers and a known function) takes a fast path; anything else goes through _key for its sentence."""
    out, prev, isfin = [], None, math.isfinite
    for i, k in enumerate(keys):
        try:
            t, v, fn = k[0], k[1], k[2]
            n = len(k)
            fast = (type(k) is list and type(t) in _FLOATS and type(v) in _FLOATS and isfin(t) and isfin(v)
                    and ((n == 3 and fn in ('constant', 'linear'))
                         or (n == 5 and fn == 'cubic' and type(k[3]) in _FLOATS and type(k[4]) in _FLOATS
                             and isfin(k[3]) and isfin(k[4]))))
        except (TypeError, KeyError, IndexError, OverflowError):
            fast = False
        if fast:
            r = [float(t), float(v), fn] if n == 3 else [float(t), float(v), fn, float(k[3]), float(k[4])]
        else:
            r = _key(cid, i, k)
        if prev is not None and not r[0] > prev:
            raise _bad('%s: key times must strictly increase (%r then %r)' % (cid, prev, r[0]))
        prev = r[0]
        out.append(r)
    return out


def validate_scene(payload):
    """Check a TdScenePayload and return it with numbers coerced to float. Raises PayloadError. The optional `layout`
    (KEYFRAMES' group tree) and `reference` (StruKture's value at every frame) are checked when present and kept."""
    _check_protocol(payload)
    channels = payload.get('channels')
    if not isinstance(channels, list):
        raise _bad('channels must be a list')
    out = {'protocol': PROTOCOL, 'scene': _scene_record(payload.get('scene')),
           'channels': [_channel(c) for c in channels]}
    ids = [c['id'] for c in out['channels']]
    seen = set()
    dup = sorted({i for i in ids if i in seen or seen.add(i)})
    if dup:
        raise _bad('duplicate channel ids: ' + ', '.join(dup))
    if payload.get('layout') is not None:
        out['layout'] = validate_layout(payload['layout'], set(ids))
    if payload.get('reference') is not None:
        out['reference'] = validate_reference(payload['reference'], set(ids))
    return out


_COLOR = re.compile(r'#[0-9a-fA-F]{6}')
_B64 = re.compile(r'[A-Za-z0-9+/]*={0,2}')
MAX_REFERENCE_B64 = 32 * 1024 * 1024  # StruKture keeps a scene's reference under 8 MiB (it thins frames to fit)


def _color(v, what):
    if v is None:
        return None
    s = _str(v, what)
    if not _COLOR.fullmatch(s):
        raise _bad('%s must be #rrggbb or null, got %r' % (what, s[:20]))
    return s.lower()


def _ref_id(v, what):
    return None if v is None else _str(v, what, True)


def validate_layout(v, channel_ids):
    """`layout` {groups: [{id, name, color, parent, order, collapsed}], lanes: [{channel, laneId, name, color, group,
    order}]}: groups nest by parent (null at the top), to any depth, without a loop; a lane names one of the scene's
    channels and its group (null at the top). Unknown fields are dropped."""
    _dict(v, 'layout')
    groups, lanes = v.get('groups', []), v.get('lanes', [])
    if not isinstance(groups, list) or not isinstance(lanes, list):
        raise _bad('layout.groups and layout.lanes must be lists')
    gs, by_id = [], {}
    for i, g in enumerate(groups):
        w = 'layout.groups[%d]' % i
        _dict(g, w)
        gid = _str(g.get('id'), w + '.id', True)
        if gid in by_id:
            raise _bad('layout: group %s appears twice' % gid)
        collapsed = g.get('collapsed', False)
        if not isinstance(collapsed, bool):
            raise _bad('%s.collapsed must be true or false' % w)
        r = {'id': gid, 'name': _str(g.get('name', ''), w + '.name'), 'color': _color(g.get('color'), w + '.color'),
             'parent': _ref_id(g.get('parent'), w + '.parent'), 'order': _num(g.get('order', i), w + '.order'),
             'collapsed': collapsed}
        by_id[gid] = r
        gs.append(r)
    for r in gs:
        seen, p = {r['id']}, r['parent']
        while p is not None:
            if p not in by_id:
                raise _bad('layout: group %s sits in %s, which the layout does not list' % (r['id'], p))
            if p in seen:
                raise _bad('layout: group %s is inside itself' % r['id'])
            seen.add(p)
            p = by_id[p]['parent']
    ls, chans = [], set()
    for i, ln in enumerate(lanes):
        w = 'layout.lanes[%d]' % i
        _dict(ln, w)
        ch = _str(ln.get('channel'), w + '.channel', True)
        if ch not in channel_ids:
            raise _bad('layout: lane %s names channel %s, which the scene does not have' % (i, ch))
        if ch in chans:
            raise _bad('layout: channel %s has two lanes' % ch)
        chans.add(ch)
        grp = _ref_id(ln.get('group'), w + '.group')
        if grp is not None and grp not in by_id:
            raise _bad('layout: lane %s sits in group %s, which the layout does not list' % (ch, grp))
        ls.append({'channel': ch, 'laneId': _str(ln.get('laneId', ''), w + '.laneId'),
                   'name': _str(ln.get('name', ''), w + '.name'), 'color': _color(ln.get('color'), w + '.color'),
                   'group': grp, 'order': _num(ln.get('order', i), w + '.order')})
    return {'groups': gs, 'lanes': ls}


def validate_reference(v, channel_ids):
    """`reference` {rate, start, step?, channels: {c<n>: base64 of little-endian float32s}}: StruKture's value of each
    channel at frames start, start + step, ... (frame k = k / rate s). The base64 is checked for its form and length
    here and decoded only when the CURVES view draws it."""
    _dict(v, 'reference')
    rate = _num(v.get('rate'), 'reference.rate')
    start = _num(v.get('start', 0), 'reference.start')
    step = _num(v.get('step', 1), 'reference.step')
    if rate <= 0:
        raise _bad('reference.rate must be greater than 0')
    if start < 0 or start != int(start) or step < 1 or step != int(step):
        raise _bad('reference.start must be a whole number >= 0 and reference.step one >= 1')
    chans = _dict(v.get('channels'), 'reference.channels')
    out, total = {}, 0
    for cid, b in chans.items():
        if cid not in channel_ids:
            raise _bad('reference: channel %s is not in the scene' % cid)
        if not isinstance(b, str) or len(b) % 4:
            raise _bad('reference: channel %s must be base64 text' % cid)
        total += len(b)
        if total > MAX_REFERENCE_B64:
            raise _bad('reference: more than %d MiB of base64' % (MAX_REFERENCE_B64 // 1048576))
        if (len(b) * 3 // 4 - b[-2:].count('=')) % 4:
            raise _bad('reference: channel %s is not whole float32 values' % cid)
        out[cid] = b
    return {'rate': rate, 'start': int(start), 'step': int(step), 'channels': out}


_LANE_RANGE = re.compile(r'\s*\[\s*[-+0-9.eE]+\s*\.\.\s*[-+0-9.eE]+\s*\]\s*$')
_LANE_SEPS = (' › ', ' > ')


SEP = ' › '


def param_label(scene_comp, path, par):
    """How the display names a bound parameter: '<scene COMP name> › <parameter>' ('scene_a › Hue'); an operator
    inside the scene COMP puts its path from there between them ('scene_a › noise › Period'); an operator elsewhere
    is named by itself ('level1 › Opacity'). `par`: the parameter's label, else its name. Never an absolute path."""
    path = (path or '').rstrip('/')
    sc = (scene_comp or '').rstrip('/')
    if sc and path and (path == sc or comp_holds(sc, path)):
        parts = [sc.rsplit('/', 1)[-1]] + [p for p in path[len(sc):].split('/') if p]
    elif path:
        parts = [path.rsplit('/', 1)[-1]]
    else:
        parts = []
    return SEP.join(parts + [par]) if par else SEP.join(parts)


def lane_target(lane, scene_comp=None):
    """The operator and parameter a lane's name says, or None. Two forms: the long one CREATE LANES made first,
    '<operator path> › <parameter> [lo..hi]', and the short one, '<scene COMP name> › [<path under it> › ...]
    <parameter>' ('scene_a › Hue', 'scene_a › noise › Period'), its first part the scene COMP's own name. A range at
    the end is dropped. -> (operator path, parameter label)."""
    text = _LANE_RANGE.sub('', lane or '').strip()
    for sep in _LANE_SEPS:
        parts = [p.strip() for p in text.split(sep)]
        if len(parts) < 2 or not all(parts):
            continue
        if parts[0].startswith('/'):
            return '/'.join([parts[0].rstrip('/')] + parts[1:-1]), parts[-1]
        sc = (scene_comp or '').rstrip('/')
        if sc and parts[0] == sc.rsplit('/', 1)[-1]:
            return '/'.join([sc] + parts[1:-1]), parts[-1]
    return None


def lane_label(lane, path, par, scene_comp=None):
    """The name a bound parameter shows as: param_label of its operator `path` and parameter `par` (its label, else
    its name). A binding with no operator: what its lane's name says (lane_target, either form), else that name
    without a range."""
    if path:
        return param_label(scene_comp, path, par)
    t = lane_target(lane, scene_comp)
    if t is not None:
        return param_label(scene_comp, t[0], t[1])
    return _LANE_RANGE.sub('', lane or '').strip() or par


def layout_rows(layout, channels, collapsed=(), clean=None):
    """The parameter list as StruKture's KEYFRAMES shows it: groups (folders, any depth) and lanes, siblings in their
    `order`. `channels`: [(channel id, name)] in the scene's order (the name a lane without one shows); `collapsed`:
    the ids of the groups shut now; `clean(channel id, lane name)`: the label a layout lane's name shows as (lane_label;
    None: as sent). Rows, top to bottom:
    {'kind': 'group', 'id', 'name', 'color', 'depth', 'count' (channels inside, at any depth), 'collapsed'} and
    {'kind': 'chan', 'channel', 'name', 'color' (its own, else its nearest group's), 'depth'}.
    What is inside a shut group is left out; a group with no channel inside is too. A channel the layout does not place
    comes last at the top level; no layout: every channel at the top level, in scene order."""
    names = dict(channels)
    order = [c for c, _ in channels]
    if not layout:
        return [{'kind': 'chan', 'channel': c, 'name': names[c], 'color': None, 'depth': 0} for c in order]
    groups = {g['id']: g for g in layout.get('groups', [])}
    kids = {}
    placed = set()
    for g in groups.values():
        kids.setdefault(g['parent'] if g['parent'] in groups else None, []).append((g['order'], 0, g['id'], g))
    for i, ln in enumerate(layout.get('lanes', [])):
        if ln['channel'] in names and ln['channel'] not in placed:
            placed.add(ln['channel'])
            kids.setdefault(ln['group'] if ln['group'] in groups else None, []).append((ln['order'], 1, i, ln))
    for v in kids.values():
        v.sort(key=lambda x: (x[0], x[1], str(x[2])))
    count = {}

    def tally(gid):
        n = 0
        for _, kind, key, item in kids.get(gid, []):
            n += tally(key) if kind == 0 else 1
        if gid is not None:
            count[gid] = n
        return n
    tally(None)
    shut = set(collapsed)
    rows = []

    def emit(gid, depth, color):
        for _, kind, key, item in kids.get(gid, []):
            if kind == 0:
                if not count.get(key):
                    continue
                c = item['color'] or color
                rows.append({'kind': 'group', 'id': key, 'name': item['name'] or key, 'color': c, 'depth': depth,
                             'count': count[key], 'collapsed': key in shut})
                if key not in shut:
                    emit(key, depth + 1, c)
            else:
                c, nm = item['channel'], item['name']
                rows.append({'kind': 'chan', 'channel': c,
                             'name': (clean(c, nm) if clean else nm) if nm else names[c],
                             'color': item['color'] or color, 'depth': depth})
    emit(None, 0, None)
    rows += [{'kind': 'chan', 'channel': c, 'name': names[c], 'color': None, 'depth': 0} for c in order
             if c not in placed]
    return rows


def max_diff(a, b, lo, hi):
    """(largest |a - b| over the frames both have, that as a fraction of the range lo..hi, frames compared); NaN
    frames are skipped. (None, None, 0) when no frame has both."""
    import numpy as np  # TouchDesigner ships numpy; the pure tests that call this have it too
    a, b = np.asarray(a, dtype=np.float64), np.asarray(b, dtype=np.float64)
    n = min(len(a), len(b))
    if not n:
        return None, None, 0
    d = np.abs(a[:n] - b[:n])
    ok = ~np.isnan(d)
    if not ok.any():
        return None, None, 0
    m = float(d[ok].max())
    span = abs(float(hi) - float(lo))
    return m, (m / span if span > 0 else (0.0 if m == 0 else math.inf)), int(ok.sum())


def diff_grade(frac):
    """'ok' (within 1e-4 of the range), 'warn' (within 1%), 'err' (more), or '' (nothing compared)."""
    if frac is None:
        return ''
    return 'ok' if frac <= 1e-4 else ('warn' if frac <= 1e-2 else 'err')


def reference_values(b64):
    """The float32 values of one reference channel (a list of floats); [] when its base64 is not readable."""
    try:
        raw = base64.b64decode(b64, validate=True)
    except (ValueError, TypeError):
        return []
    n = len(raw) // 4
    return list(struct.unpack('<%df' % n, raw[:n * 4]))


def validate_times(payload):
    """Check a times request; returns the scene rows ({id, order, startTc, startSec, fps, length})."""
    _check_protocol(payload)
    rows = payload.get('scenes')
    if not isinstance(rows, list):
        raise _bad('scenes must be a list')
    out = []
    for r in rows:
        _dict(r, 'scene row')
        out.append({'id': _str(r.get('id'), 'scene row id', True), 'order': _num(r.get('order'), 'order'),
                    'startTc': _str(r.get('startTc'), 'startTc'), 'startSec': _num(r.get('startSec'), 'startSec'),
                    'fps': _str(r.get('fps'), 'fps'), 'length': _opt(r.get('length'), 'length', _num)})
    return out


def validate_verify(payload):
    """Check a verify request; returns (scene id, times) with at most MAX_VERIFY_TIMES times."""
    _check_protocol(payload)
    sid = _str(payload.get('id'), 'id', True)
    times = payload.get('times')
    if not isinstance(times, list):
        raise _bad('times must be a list')
    if len(times) > MAX_VERIFY_TIMES:
        raise _bad('at most %d times per verify, got %d' % (MAX_VERIFY_TIMES, len(times)))
    return sid, [_num(t, 'times[%d]' % i) for i, t in enumerate(times)]


_ROUTES = {('GET', 'status'): 'status', ('GET', 'inspect'): 'inspect', ('POST', 'scene'): 'scene',
           ('DELETE', 'scene'): 'delete', ('POST', 'verify'): 'verify', ('POST', 'times'): 'times',
           ('POST', 'scenecomp'): 'scenecomp', ('POST', 'thumb'): 'thumb_post', ('GET', 'thumb'): 'thumb_get',
           ('POST', 'preview'): 'preview', ('POST', 'latency'): 'latency', ('POST', 'setlist'): 'setlist'}
_ENDPOINTS = {e for _, e in _ROUTES}


def route(method, path):
    """The endpoint name for a request, or None. OPTIONS on any known endpoint is the CORS preflight."""
    path = path.split('?', 1)[0]
    if not path.startswith(PREFIX):
        return None
    ep = path[len(PREFIX):]
    if ep not in _ENDPOINTS:
        return None
    method = method.upper()
    return 'options' if method == 'OPTIONS' else _ROUTES.get((method, ep))


def client_host(address):
    """The host of a Web Server DAT clientAddress, which carries the port ('127.0.0.1:55493', '[::1]:55493')."""
    a = (address or '').strip()
    if a.startswith('['):
        end = a.find(']')
        return a[1:end] if end > 0 else ''
    try:
        ipaddress.ip_address(a.split('%', 1)[0])
        return a  # a bare address (an IPv6 one has colons of its own)
    except ValueError:
        pass
    host, sep, port = a.rpartition(':')
    return host if sep and port.isdigit() else a


def is_local(address):
    """Is the client this computer: a loopback address (IPv4, IPv6 or IPv4-mapped) or 'localhost'."""
    host = client_host(address)
    if host.lower() == 'localhost':
        return True
    try:
        ip = ipaddress.ip_address(host.split('%', 1)[0])
    except ValueError:
        return False
    mapped = getattr(ip, 'ipv4_mapped', None)
    return (mapped or ip).is_loopback


def pin_ok(client, local_only, pin, given):
    """(allowed, reason). This Computer Only (local_only), or no PIN set: the server listens on 127.0.0.1 alone, so
    only this computer can connect, and a loopback client passes. All Adapters with a PIN set: every client sends
    that PIN in X-Strukture-Pin, this computer included. The Web Server DAT hands a request's headers over in the
    same dict as the client address it measured, and a header named clientAddress replaces it, so on a network no
    client address proves the client is this computer."""
    if local_only or not pin:
        return (True, '') if is_local(client) else (False, 'this computer only')
    if not given:
        return False, 'PIN needed'
    if not hmac.compare_digest(str(given).encode('utf-8'), str(pin).encode('utf-8')):
        return False, 'wrong PIN'
    return True, ''


def _host_part(value):
    """The host of a Host header or an origin's authority, lower case, without port or brackets."""
    v = (value or '').strip().lower()
    if v.startswith('['):
        end = v.find(']')
        return v[1:end] if end > 0 else v
    if v.count(':') == 1:
        v = v.split(':', 1)[0]
    return v.rstrip('.')


def host_ok(host, machine_names, pin_guarded):
    """(allowed, reason) for a request's Host header. A web page that rebinds its own name to this computer (DNS
    rebinding) still sends that name. Without a PIN the server listens on 127.0.0.1 alone, so only this computer's
    names pass: localhost, a loopback address or this machine's name. With a PIN guarding the link (All Adapters with
    a PIN) any name passes: the PIN is the lock. No Host header (not a browser) passes. (The address the request came
    in on is not asked: the Web Server DAT lets a header of that name replace it.)"""
    if host is None or not str(host).strip() or pin_guarded:
        return True, ''
    h = _host_part(host)
    names = {n.lower().rstrip('.') for n in machine_names if n}
    if h == 'localhost' or h in names:
        return True, ''
    try:
        ip = ipaddress.ip_address(h.split('%', 1)[0])
        if (getattr(ip, 'ipv4_mapped', None) or ip).is_loopback:
            return True, ''
    except ValueError:
        pass
    return False, 'Host %s is not this computer' % h[:80]


# StruKture's own pages: the desktop app (https://juce.backend, which calls through its native side and sends no
# Origin) and the dev page on this computer (http://localhost:5173). A request from any other page is refused.
_OWN_ORIGINS = ('https://juce.backend', 'juce://juce.backend')


def origin_ok(origin):
    """Is an Origin header one of StruKture's own pages (None: no Origin, not a browser page)? A loopback http(s)
    origin is the dev page; 'null' (a file or sandboxed page) is not."""
    if origin is None:
        return True
    o = str(origin).strip().lower()
    if o in _OWN_ORIGINS:
        return True
    m = re.fullmatch(r'https?://(\[[0-9a-f:.]+\]|[a-z0-9.-]+)(:\d{1,5})?', o)
    return bool(m) and is_local(m.group(1).strip('[]'))


HTTP_STATUS = {'BAD_REQUEST': 400, 'PROTOCOL': 400, 'NOT_FOUND': 404, 'PIN': 403, 'FORBIDDEN': 403, 'REFUSED': 409,
               'BUSY': 409, 'INTERNAL': 500}
MAX_UPLOAD_PARTS = 4096
MAX_UPLOAD_CHARS = 96 * 1024 * 1024  # one upload's joined text (a scene with its reference stays well under it)
_OP_PATH = re.compile(r'/(?:[A-Za-z0-9_]+(?:/[A-Za-z0-9_]+)*)?')


def _no_constant(name):
    raise ValueError('%s is not a JSON number' % name)


def body_text(data):
    """A request body (bytes from the Web Server DAT) as text."""
    if isinstance(data, (bytes, bytearray)):
        try:
            return bytes(data).decode('utf-8')
        except UnicodeDecodeError:
            raise _bad('the body is not UTF-8 text') from None
    return data


def parse_body(data):
    """A request body (bytes from the Web Server DAT, or a joined upload's text) -> its JSON object."""
    data = body_text(data)
    if not isinstance(data, str) or not data.strip():
        raise _bad('the body is empty; send a JSON object')
    try:
        v = json.loads(data, parse_constant=_no_constant)
    except RecursionError:
        raise _bad('the body is nested too deeply') from None
    except ValueError as e:  # JSONDecodeError, NaN/Infinity, an integer too long to read
        raise _bad('the body is not valid JSON: %s' % e) from None
    if not isinstance(v, dict):
        raise _bad('the body must be a JSON object')
    return v


def is_chunk(payload):
    return isinstance(payload, dict) and 'upload' in payload


def validate_chunk(payload):
    """A chunk envelope {protocol, upload: {id, part, parts}, text} -> (upload id, part, parts, text)."""
    _check_protocol(payload)
    up = _dict(payload.get('upload'), 'upload')
    uid = _str(up.get('id'), 'upload.id', True)
    if len(uid) > 200:
        raise _bad('upload.id is longer than 200 characters')
    part, parts = up.get('part'), up.get('parts')
    for v, what in ((part, 'upload.part'), (parts, 'upload.parts')):
        if isinstance(v, bool) or not isinstance(v, int):
            raise _bad('%s must be a whole number' % what)
    if not 1 <= parts <= MAX_UPLOAD_PARTS:
        raise _bad('upload.parts must be 1..%d, got %d' % (MAX_UPLOAD_PARTS, parts))
    if not 0 <= part < parts:
        raise _bad('upload part %d is outside 0..%d' % (part, parts - 1))
    return uid, part, parts, _str(payload.get('text'), 'text')


def op_path(v, what='op'):
    """An absolute operator path of plain names (/project1/scenes/night_signal); never a pattern or expression."""
    s = _str(v, what, True)
    if not _OP_PATH.fullmatch(s):
        raise _bad('%s must be an absolute operator path such as /project1/scene, got %r' % (what, s[:120]))
    return s


def query_str(pars, name):
    v = (pars or {}).get(name)
    if not isinstance(v, str) or not v:
        raise _bad('the query needs %s=' % name)
    return v


def query_flag(pars, name):
    return str((pars or {}).get(name, '')).lower() in ('1', 'true', 'yes', 'on')


def validate_preview(payload):
    """{protocol, id, at?, play?} -> (scene id or None to stop, at, play)."""
    _check_protocol(payload)
    if 'id' not in payload:
        raise _bad('id is required (null stops the preview)')
    sid = _opt(payload['id'], 'id', lambda v, w: _str(v, w, True))
    at = _opt(payload.get('at'), 'at', _num)
    play = payload.get('play')
    if play is not None and not isinstance(play, bool):
        raise _bad('play must be true or false')
    return sid, at or 0.0, bool(play)


MAX_LATENCY_MS = 500.0


def validate_latency(payload):
    """{protocol, latencyMs} -> latency in ms (0 to MAX_LATENCY_MS): how long TouchDesigner's timecode reading trails
    the sound StruKture plays (decode, audio buffer, virtual cable)."""
    _check_protocol(payload)
    ms = _num(payload.get('latencyMs'), 'latencyMs')
    if not 0.0 <= ms <= MAX_LATENCY_MS:
        raise _bad('latencyMs must be from 0 to %g, got %g' % (MAX_LATENCY_MS, ms))
    return ms


def validate_thumb(payload):
    """{protocol, id, at} -> (scene id, at)."""
    _check_protocol(payload)
    return _str(payload.get('id'), 'id', True), _num(payload.get('at'), 'at')


TEMPLATE_KINDS = ('2d', '3d', 'custom')  # GENERATE SCENE's templates; Default Template is one of them


def validate_scenecomp(payload):
    """{protocol, name, template?} -> (name, template): template '2d' or '3d' (the built-in scene templates),
    'custom' (the Scene Template COMP or .tox), true (Default Template; absent: true) or false (an empty Base COMP)."""
    _check_protocol(payload)
    t = payload.get('template', True)
    if not (isinstance(t, bool) or t in TEMPLATE_KINDS):
        raise _bad("template must be '2d', '3d', 'custom', true or false")
    return _str(payload.get('name'), 'name', True), t


def template_kind(template, default):
    """What a new scene COMP is made from: template ('2d', '3d', 'custom', True, False) and Default Template ->
    '2d', '3d', 'custom' or None (an empty Base COMP)."""
    if template is False:
        return None
    if template is True:
        return default if default in TEMPLATE_KINDS else '2d'
    return template if template in TEMPLATE_KINDS else None


MAX_SETLIST = 1000


def validate_setlist(payload):
    """{protocol, songs: [{id, name, order, startTc, startSec, length, sceneComp}]} -> the songs, in set-list order:
    {id, name, order, startTc, startSec, length (None: unknown), sceneComp ('' when none)}. StruKture sends the whole
    set list on connect and on every change."""
    _check_protocol(payload)
    songs = payload.get('songs')
    if not isinstance(songs, list):
        raise _bad('songs must be a list')
    if len(songs) > MAX_SETLIST:
        raise _bad('at most %d songs, got %d' % (MAX_SETLIST, len(songs)))
    out, seen = [], set()
    for i, r in enumerate(songs):
        _dict(r, 'songs[%d]' % i)
        sid = _str(r.get('id'), 'songs[%d].id' % i, True)
        if sid in seen:
            raise _bad('song id %s twice' % sid)
        seen.add(sid)
        comp = r.get('sceneComp')
        out.append({'id': sid, 'name': _str(r.get('name'), 'songs[%d].name' % i),
                    'order': _num(r.get('order'), 'songs[%d].order' % i),
                    'startTc': _str(r.get('startTc'), 'songs[%d].startTc' % i),
                    'startSec': _num(r.get('startSec'), 'songs[%d].startSec' % i),
                    'length': _opt(r.get('length'), 'songs[%d].length' % i, _num),
                    'sceneComp': '' if comp is None else _path_or_empty(comp, 'songs[%d].sceneComp' % i)})
    out.sort(key=lambda s: (s['order'], s['id']))
    return out


def merge_setlist(songs, held, now):
    """The set list kept after StruKture sent `songs` (validate_setlist), given what was `held` ({id: entry}).
    Entry: the song's fields and sceneComp ('' for none), assignedBy ('strukture' or 'td'), assignedAt (ISO or None),
    and `sent` (the sceneComp StruKture last sent). A COMP given in TouchDesigner (assignedBy td, which StruKture takes
    from status when it is newer than its own) stands while StruKture still sends what it sent before; once StruKture
    sends the same COMP it adopted it (assignedBy strukture, the stamp kept), and when it sends another one it changed
    its own mind since, and that wins (stamped `now`). Returns the entries in set-list order."""
    out = []
    for s in songs:
        h = held.get(s['id']) or {}
        e = dict(s, sent=s['sceneComp'])
        same = h and h.get('sceneComp', '') == s['sceneComp']
        if h.get('assignedBy') == 'td' and not same and s['sceneComp'] == h.get('sent', s['sceneComp'] + '\0'):
            e.update(sceneComp=h.get('sceneComp', ''), assignedBy='td', assignedAt=h.get('assignedAt'))
        elif same:
            e.update(assignedBy='strukture', assignedAt=h.get('assignedAt'))
        else:
            e.update(assignedBy='strukture', assignedAt=now if (s['sceneComp'] or h.get('sceneComp')) else None)
        out.append(e)
    return out


def setlist_away(songs, held, limit=MAX_SETLIST):
    """The scene COMPs given in TouchDesigner (assignedBy td) to songs StruKture did not send this time (another of its
    projects is open), from `held` ({id: entry}): {id: entry}, the newest `limit`. Kept aside, never listed, they
    stand again through merge_setlist when that set list comes back, instead of being lost."""
    sent = {s['id'] for s in songs}
    away = sorted(((e.get('assignedAt') or '', sid, e) for sid, e in held.items()
                   if sid not in sent and e.get('assignedBy') == 'td'), key=lambda x: (x[0], x[1]), reverse=True)
    return {sid: e for _, sid, e in away[:limit]}


def setlist_status(entries):
    """status.setlist: each song with its scene COMP (null for none) and who gave it, when."""
    return [{'id': e['id'], 'name': e.get('name', ''), 'order': e.get('order', 0), 'startTc': e.get('startTc', ''),
             'sceneComp': e.get('sceneComp') or None, 'assignedBy': e.get('assignedBy') or 'strukture',
             'assignedAt': e.get('assignedAt')} for e in entries]


_VERSION = re.compile(r'(?<![a-z0-9])v\d+(?:[._]\d+)*(?![a-z0-9])')
_BPM = re.compile(r'(?<![a-z0-9])(?:bpm\s*\d+(?:\.\d+)?|\d+(?:\.\d+)?\s*bpm)(?![a-z0-9])')


def name_tokens(name):
    """A song or file name as words to match on: lower case, no extension, no version ("v1.3"), no tempo ("bpm77"),
    punctuation as spaces, a leading track number dropped, runs of single letters joined ("l o w" -> "low")."""
    s = (name or '').strip().lower()
    s = re.sub(r'\.(tox|toe|comp)$', '', s)
    s = _VERSION.sub(' ', s)
    s = _BPM.sub(' ', s)
    s = re.sub(r'[^a-z0-9]+', ' ', s)
    words = s.split()
    if len(words) > 1 and words[0].isdigit():
        words = words[1:]
    out = []
    for w in words:
        if len(w) == 1 and w.isalpha() and out and out[-1][1]:
            out[-1] = (out[-1][0] + w, True)
        else:
            out.append((w, len(w) == 1 and w.isalpha()))
    return [w for w, _ in out]


def name_score(a, b):
    """How well name `a` (a file) names `b` (a song), 0..1: every word of the file found in the song scores high,
    the song's other words lower it a little; a near-identical spelling (one letter off) scores by similarity."""
    from difflib import SequenceMatcher
    ta, tb = name_tokens(a), name_tokens(b)
    if not ta or not tb:
        return 0.0
    ja, jb = ''.join(ta), ''.join(tb)
    if ja == jb:
        return 1.0
    sa, sb = set(ta), set(tb)
    contain = len(sa & sb) / len(sa)
    jac = len(sa & sb) / len(sa | sb)
    score = 0.75 * contain + 0.25 * jac
    if contain == 1.0 and tb[:len(ta)] == ta:
        score = max(score, 0.85)  # the song's name starts with the file's
    return max(score, SequenceMatcher(None, ja, jb).ratio() * 0.95)


MATCH_AT = 0.6


def match_names(files, songs, at=MATCH_AT):
    """Pair files with songs by name, best pairs first, each used once. songs: [(id, name)]. Returns
    {'pairs': [(file, song id, score)] in the files' order, 'unmatched': [file], 'left': [song id]}."""
    scored = sorted(((name_score(f, n), i, j) for i, f in enumerate(files) for j, (_, n) in enumerate(songs)),
                    key=lambda x: (-x[0], x[1], x[2]))
    used_f, used_s, pairs = set(), set(), {}
    for score, i, j in scored:
        if score < at:
            break
        if i in used_f or j in used_s:
            continue
        used_f.add(i)
        used_s.add(j)
        pairs[i] = (files[i], songs[j][0], round(score, 3))
    return {'pairs': [pairs[i] for i in sorted(pairs)], 'unmatched': [f for i, f in enumerate(files) if i not in pairs],
            'left': [sid for j, (sid, _) in enumerate(songs) if j not in used_s]}



def td_par(a):
    """A TdPar from a parameter's plain attributes (read off the TouchDesigner Par by the extension). `ownExport`:
    the parameter is exported by this component's own out1 (Write Mode export), so it is drivable like a constant one;
    an export from anything else, an expression or a bind is not."""
    kind, reason = None, None
    if a['isToggle']:
        kind = 'toggle'
    elif a['isMenu'] and a['menuNames']:
        kind = 'menu'
    elif a['isMenu']:
        reason = 'a %s parameter without entries cannot be keyed' % a['style']
    elif a['isFloat'] and not (a['isPulse'] or a['isMomentary']):
        kind = 'float'
    elif a['isInt'] and not (a['isPulse'] or a['isMomentary']):
        kind = 'int'
    else:
        reason = 'a %s parameter cannot be keyed' % a['style']
    mode = a['mode']
    # Write Mode export: this component's own out1 exports to the parameter, and a bake keeps driving it the same way
    own = mode == 'export' and bool(a.get('ownExport'))
    if kind is not None and mode != 'constant' and not own:
        reason = 'it is in %s mode' % mode
    elif kind is not None and a.get('readOnly'):
        reason = 'it is read-only'
    out = {k: a[k] for k in ('name', 'label', 'style', 'page')}
    out.update({k: float(a[k]) for k in ('min', 'max', 'normMin', 'normMax')})
    out.update(clampMin=bool(a['clampMin']), clampMax=bool(a['clampMax']), mode=mode, kind=kind,
               drivable=reason is None)
    if kind == 'menu':
        out['menuNames'], out['menuLabels'] = list(a['menuNames'] or []), list(a['menuLabels'] or [])
    if reason:
        out['reason'] = reason
    return out


def safe_id(song_id):
    """A file-name-safe, collision-resistant form of a song id: [a-z0-9_], at most 49 characters."""
    s = re.sub(r'[^a-z0-9_]', '_', song_id.lower())[:40]
    if s == song_id:
        return s
    return s + '_' + hashlib.sha1(song_id.encode('utf-8')).hexdigest()[:8]


def op_name(name):
    """A TouchDesigner-legal operator name from a song name."""
    s = re.sub(r'[^A-Za-z0-9]+', '_', name).strip('_')
    if not s:
        return 'scene'
    return 'n' + s if s[0].isdigit() else s


class Backoff:
    """Wrong PINs from one client: after `limit` within `window` seconds it is refused for `hold` seconds, before any
    body is read (a client guessing a 4-digit PIN in a loop would otherwise cost the show frames)."""

    def __init__(self, limit=5, window=60.0, hold=30.0):
        self.limit, self.window, self.hold = limit, window, hold
        self._fails, self._until = {}, {}

    def blocked(self, client, now):
        """Seconds left of a refusal, or 0."""
        until = self._until.get(client)
        if until is None:
            return 0.0
        if now >= until:
            del self._until[client]
            return 0.0
        return until - now

    def failed(self, client, now):
        fails = [t for t in self._fails.get(client, []) if now - t <= self.window] + [now]
        if len(fails) >= self.limit:
            self._until[client], fails = now + self.hold, []
        self._fails[client] = fails
        if len(self._fails) > 256:  # many clients: forget the oldest
            for k in sorted(self._fails, key=lambda k: self._fails[k][-1] if self._fails[k] else 0)[:128]:
                del self._fails[k]

    def passed(self, client):
        self._fails.pop(client, None)


def splice_written_at(text, stamp):
    """A sidecar from the bake's own JSON text: `writtenAt` added as its last field (no re-encoding of the payload)."""
    t = text.rstrip()
    if not t.endswith('}'):
        raise ValueError('not a JSON object')
    return t[:-1].rstrip() + ',"writtenAt":' + json.dumps(stamp) + '}'


def sidecar_dir(project_folder, project_saved):
    """Where scenes are kept beside the project, or None while the project was never saved."""
    if not project_saved or not project_folder:
        return None
    return project_folder.rstrip('/\\') + '/strukture_timeline'


class Assembler:
    """Joins a chunked scene upload; an upload idle for more than `ttl` seconds is dropped by expire(), at most `cap`
    uploads are held at once (a new one past that drops the one idle longest), and an upload whose text grows past
    `max_chars` is dropped."""

    def __init__(self, ttl=60.0, cap=8, max_chars=MAX_UPLOAD_CHARS):
        self.ttl, self.cap, self.max_chars = ttl, cap, max_chars
        self._up = {}

    def add(self, now, upload_id, part, parts, text):
        if any(isinstance(v, bool) or not isinstance(v, int) for v in (part, parts)) or parts < 1 \
                or not 0 <= part < parts:
            raise _bad('upload part %r is outside 0..%r' % (part, parts))
        up = self._up.get(upload_id)
        if up is None:
            while len(self._up) >= self.cap:
                del self._up[min(self._up, key=lambda k: self._up[k]['seen'])]
            up = self._up[upload_id] = {'parts': parts, 'texts': {}, 'seen': now, 'chars': 0}
        elif up['parts'] != parts:
            raise _bad('upload %s changed its part count from %d to %d' % (upload_id, up['parts'], parts))
        held = up['chars'] - len(up['texts'].get(part, '')) + len(text)
        if held > self.max_chars:
            del self._up[upload_id]
            raise _bad('upload %s is larger than %d MiB: dropped' % (upload_id, self.max_chars // 1048576))
        up['texts'][part], up['chars'] = text, held
        up['seen'] = now
        if len(up['texts']) < parts:
            return None
        del self._up[upload_id]
        return ''.join(up['texts'][i] for i in range(parts))

    def expire(self, now):
        stale = [k for k, u in self._up.items() if now - u['seen'] > self.ttl]
        for k in stale:
            del self._up[k]
        return stale

    def pending(self):
        return sorted(self._up)

    def received(self, upload_id):
        up = self._up.get(upload_id)
        return len(up['texts']) if up else 0
