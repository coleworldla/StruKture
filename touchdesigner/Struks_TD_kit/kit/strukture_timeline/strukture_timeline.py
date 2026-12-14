"""Strukture Timeline's engine: the extension of the Strukture Timeline component (ownerComp.ext.Timeline).

Every StruKture set-list song is a scene: an Animation COMP of native keys in scenes_root, played from show time:
LTC / MTC through a Timecode OP, Art-Net timecode, the internal show clock (which plays the whole set list on its own),
TouchDesigner's timeline, or a CHOP channel of show seconds. A preview plays one scene on its own time without
touching the show clock. Once a frame Tick() reads the clock, works out
which scene drives (tl_core.resolve), lets only the scene COMPs near the playhead cook, and writes the driving
scene's channels to the parameters they are bound to (Write Mode write) or exports them from out1 (export). A hand
change to a driven parameter is an override until Back to Timeline. Every bake is also kept beside the saved project
as a JSON sidecar and comes back on start.

Playing costs a table lookup: each scene's Animation COMP is sampled once, at every frame of the scene, through the
same evaluation path that played it frame by frame (an index input of the times the engine would write, one cook),
and the table plays; the Animation COMPs never cook during the show. A bake, a removal and those tables are built a
few milliseconds a frame (the jobs) while the old scene keeps playing; a song-sized bake finishes inside its request. The link server (tl_server, the Web Server DAT `server`) calls the public
methods, which return JSON-ready dicts and raise tl_core.PayloadError. The show display (tl_display, the `display`
panel) redraws from the end of each Tick, only when something it shows changed and only while it is open; every
control on it calls a public method here, so scripts and Perform mode can do all it does.
"""
import base64
import datetime
import hashlib
import json
import math
import os
import re
import time
import traceback

import numpy as np

VERSION = '1.3.1'
SCENE_COLS = ('id', 'name', 'order', 'start_tc', 'start_sec', 'fps', 'length', 'scene_comp', 'target', 'bake_version',
              'baked_at', 'baker', 'channels', 'keys', 'worst_error', 'thumb_at', 'keys_hash', 'rate', 'written_at')
BIND_COLS = ('channel', 'op', 'par', 'kind', 'menu', 'lane')
SAVE = 'Save this project so baked scenes survive a restart.'
PERIOD = 10  # frames between status refreshes; each refresh re-checks one scene's bindings
THUMB_FRAMES = 2  # frames between a thumbnail's preview and its save
NOTE_S = 10.0  # how long Status tells that a preview ended by itself
# A hold counts (thumbnails and previews allowed) once the reading has stood still this many Ticks and seconds: one
# Tick after TouchDesigner held a frame up, a source read a frame late looks held while the show runs.
HOLD_TICKS, HOLD_S = 3, 0.2
PREVIEW_ENDED = 'The preview ended: show timecode is running.'
JOB_MS = 4.0  # staged work (bakes, removals, tables) a frame takes, past its first step
SYNC_MS = 12.0  # how far a bake runs inside its request: a song-sized scene is done in that
KEY_SLICE = 1500  # keys laid out per step of a staged bake
ERROR_S = 3.0  # a Tick that failed stays in Status at least this long
ARTNET_STALE = 0.3  # seconds without an ArtTimeCode packet: no timecode (a dropout)
SOURCE_LABELS = {'timecode': 'LTC / MTC', 'artnet': 'ART-NET', 'internal': 'INTERNAL', 'project': 'PROJECT',
                 'chop': 'CHOP SECONDS'}
# settings the display (and SetSetting) may change; those in DISTURB need a second click while the show runs
SETTABLE = ('Betweenscenes', 'Clocksource', 'Timecodeop', 'Artnetport', 'Artnetaddress', 'Secondschop', 'Secondschan',
            'Framerate', 'Offset', 'Latency', 'Stalledtc', 'Freewheel', 'Afterfreewheel', 'Scene', 'Loopscene',
            'Preroll', 'Tail', 'Callbacks', 'Templatecomp', 'Scenesroot', 'Outputtop', 'Writemode', 'Glide', 'Server',
            'Port', 'Network', 'Pin', 'Name', 'Programsource', 'Programtop', 'Windowsize', 'Monitor', 'Showrate',
            'Programmonitor', 'Templatetox', 'Scenesfolder', 'Controlcook', 'Unloadgpu', 'Unloaddelay',
            'Unloadmethod', 'Unloadbudget', 'Gpuindex', 'Gpustrip', 'Resolution', 'Customw', 'Customh',
            'Aspectmode', 'Aspectw', 'Aspecth', 'Fit', 'Defaulttemplate')
# the output format's settings; Resw, Resh (ints) and Aspect (w / h) are what they make, read-only, written by the
# extension: what a scene's TOPs follow (op.Strukture.par.Resw ...)
OUTPUT_PARS = ('Resolution', 'Customw', 'Customh', 'Aspectmode', 'Aspectw', 'Aspecth', 'Fit')
DISTURB = ('Clocksource', 'Timecodeop', 'Artnetport', 'Artnetaddress', 'Secondschop', 'Secondschan', 'Framerate',
           'Offset', 'Scenesroot', 'Writemode', 'Server', 'Port', 'Network', 'Pin', 'Betweenscenes', 'Showrate',
           'Controlcook') + OUTPUT_PARS
SHORTCUT = 'Strukture'  # the component's Global OP Shortcut (the first Strukture Timeline in a project takes it)
MEM_S = 0.5  # how often the scene COMPs' memory is measured (only while the display or a status asks)
# Inside every scene's Animation COMP, made with each bake: a DAT Execute on its sibling keys table. (One DAT Execute
# watching every scene by path stopped firing once a scene COMP was destroyed and rebuilt at the same path.)
KEYS_WATCH = '''# Strukture Timeline: this scene's keys table. Differing from its bake, it was edited in TouchDesigner
# (Status says so; the next bake from StruKture replaces it).

def onTableChange(dat, prevDAT, info):
\ttimeline = getattr(parent(3).ext, 'Timeline', None)
\tif timeline is not None:
\t\ttimeline.OnKeysChanged(dat)
\treturn

def onRowChange(dat, rows):
\treturn

def onColChange(dat, cols):
\treturn

def onCellChange(dat, cells, prev):
\treturn

def onSizeChange(dat):
\treturn
'''


def _num(s, default=None):
    try:
        return float(s)
    except (TypeError, ValueError):
        return default


def _cell(v):
    return '' if v is None else (repr(v) if isinstance(v, float) else str(v))


def _sha1(text):
    return hashlib.sha1(text.encode('utf-8')).hexdigest()


def _smooth(u):
    return u * u * (3.0 - 2.0 * u)


def _par_label(par, name):
    """A parameter's label (what its parameter dialog shows), else its name."""
    try:
        return (par.label if par is not None else '') or name
    except Exception:  # noqa: BLE001 - its operator went away
        return name


def _stamp():
    """writtenAt: when a sidecar (and its row) was last written, UTC to the microsecond; compares as text."""
    return datetime.datetime.now(datetime.timezone.utc).strftime('%Y-%m-%dT%H:%M:%S.%fZ')


class _Bind:
    """One channel of the live scene: the parameter it drives and its state (driven, overridden, gliding,
    missing or refused; 'held' is shown for a driven channel outside its first and last key)."""
    __slots__ = ('cid', 'path', 'name', 'kind', 'menu', 'lane', 'par', 'state', 'mem', 'top', 'why', 'map')

    def __init__(self, cells):
        cells = list(cells) + [''] * (len(BIND_COLS) - len(cells))
        self.cid, self.path, self.name, self.kind, _, self.lane = cells[:6]
        self.par, self.state, self.mem, self.top, self.why, self.menu = None, 'driven', None, 0, '', None
        self.map = None  # menu: the bake's entry index -> TouchDesigner's, when its entries moved since
        try:  # a bindings table edited by hand: this binding is refused, the others still play
            menu = json.loads(cells[4]) if cells[4] else None
            if menu is not None and not (isinstance(menu, list) and all(isinstance(m, str) for m in menu)):
                raise ValueError(cells[4])
            self.menu = menu
        except ValueError:
            self.state, self.why = 'refused', 'its menu cell in the bindings table is not a list of names'


class StruktureTimelineExt:
    """Scenes, clock, output, overrides and sidecars of one Strukture Timeline component."""

    def __init__(self, ownerComp):
        self.ownerComp = ownerComp
        self.tl = ownerComp.op('tl_core').module
        self._meta = json.loads(ownerComp.op('key_meta').text)
        self._scenes = ownerComp.op('scenes')
        self._root = ownerComp.op('scenes_root')
        self._watch = ownerComp.op('watch')
        self._clock_chop = ownerComp.op('clock')
        self._sel = ownerComp.op('live')  # a Script CHOP: the live scene's channels (LiveOut)
        self._sampler = ownerComp.op('scenes_root/sampler')  # a Script CHOP beside the scenes: a table's index
        self._out1 = ownerComp.op('out1')
        self._export_map = ownerComp.op('export_map')
        self._thumb_src, self._thumb_fit = ownerComp.op('thumb_src'), ownerComp.op('thumb_fit')
        self.Uploads = self.tl.Assembler()  # chunked scene uploads from the link server
        self._grab = None  # the thumbnail being made: id, at, the preview to put back
        # a preview: {id, at (its own time), play, watch, tc}. It never touches the show clock, which keeps reading
        # its source. One started from timecode, Art-Net or CHOP seconds that stood still or was lost is watched: it
        # ends once the clock follows a reading other than tc, the one it started on (None: none yet; the first one
        # to appear takes its place)
        self._pv = None
        self._note, self._note_until = '', 0.0  # a passing sentence for Status and the display (Note)
        self._confirm = self.tl.Confirm(2.0)  # the second click a change that disturbs a running show needs
        self._art, self._art_packets = None, 0  # the last ArtTimeCode packet: (h, m, s, f, rate, wall); packets seen
        self._selected = None  # the scene the display (or Scene) picked
        self._latency_set = None  # (ms, time.time()): the last Latency StruKture measured and set over the link
        self._held_ticks, self._held_since = 0, 0.0  # how long the clock has been held: Ticks, since (wall)
        self._thumb_errs = {}  # scene id -> why its last thumbnail could not be made
        rates = self.tl.RATES
        self._rate_names = {''.join(ch for ch in r.lower() if ch.isalnum()): r for r in rates}
        D = tdu.Dependency
        self.LiveId, self.LiveName, self.SceneTime, self.SceneLength = D(''), D(''), D(0.0), D(None)
        self.NextId, self.NextName, self.ToNext, self.TcText = D(''), D(''), D(None), D('')
        self.ClockState, self.Dropouts, self.StatusText = D('LOST'), D(0), D('')
        self.LiveChannels, self.ScenesRev = D([]), D(0)
        self.LinkSeen = 0.0  # time.time() of the last link request that passed the PIN (the display's link stamp)
        self._drev = 0  # counts every change the display shows: it redraws only when this moved
        # test hooks: _test_time 'live' reads the Timecode OP, a number is show seconds, None a dropout;
        # _test_project_time, a number, stands in for TouchDesigner's timeline (Clock Source project);
        # _test_project_saved None asks the project; _test_project_folder stands in for project.folder
        self._test_time = 'live'
        self._test_project_time = None
        self._test_project_saved = None
        self._test_project_folder = None
        self.TickMs = 0.0
        self._clock = self.tl.Clock()
        self._drops = self.tl.Drops()  # TouchDesigner frames missed (absTime.frame skipping), since start / last minute
        self._srate = self._time_rate()  # the Show Rate: scenes are baked and played at it, one frame a timecode frame
        self._trate = self._time_rate()  # the rate TouchDesigner reads the Animation COMPs' keys at (its timeline)
        P = ownerComp.par
        # the internal show clock comes back stopped where it was: a reload never starts a show by itself
        self._show = self.tl.ShowClock.from_saved(float(P.Position.eval()), bool(P.Play.eval()))
        if P.Play.eval():
            P.Play = False
        self._ptc_written = P.Positiontc.eval()
        self._udp = ownerComp.op('artnet')
        self._ident = self._secop = self._secchan = None
        self._frame, self._wall, self._error = 0, absTime.seconds, ''
        self._dirty, self._force, self._reactivate = True, 2, False
        self._mode = self._src = None
        self._key = None
        self._t, self._state, self._held_t, self._src_label = None, 'LOST', None, None
        self._tcop, self._frame_lens, self._was_held = None, {}, False
        self._rate, self._offset, self._after = None, 0, 'hold'
        self._live, self._binds, self._by_key, self._out = None, [], {}, None
        self._vals = self._held = self._ok = self._first = self._last = self._idx = None
        self._chan_rows, self._glides = [], {}
        self._cooking, self._comp_paths, self._managed, self._comp_gone = None, {}, set(), {}
        # each scene COMP's operator id (one made again at its path is another), and per scene the bound operators
        # outside its scene COMP (Status bindingsOutside, cached until a bake or a scene COMP changes)
        self._comp_ids, self._outside = {}, {}
        # GPU: the role of each scene that cooks (live, preroll, tail); each scene COMP's, its relatives included;
        # the unloader (Unload GPU); Control Cook; songs whose scene COMP holds another's; memory per scene COMP (MB)
        self._roles, self._comp_roles = None, {}
        self._unloader = self.tl.Unloader()
        self._control_cook, self._overlaps = True, []
        self._mem, self._mem_at = {}, -1.0
        gm = ownerComp.op('tl_gpu')
        self.tg = gm.module if gm is not None else None
        self.Gpu = self.tg.Monitor() if self.tg is not None else None  # the GPU strip's figures (tl_gpu)
        self._perf, self._perf_gpu = ownerComp.op('perform'), ownerComp.op('perform_gpu')
        self._strip_on = True
        self._clock_vals = {}
        self._tabs = {}  # scene id -> its per-frame table (_sample)
        self._tab_live, self._row_i, self._live_out, self._sample_idx = None, None, ([], None), None
        self._jobs, self._trash, self._pending = [], [], {}  # staged work; operators to destroy; bakes not swapped
        self._extras, self._collapsed = {}, {}  # scene id -> its layout/reference; -> its shut groups
        self._rec, self.CurvesOpen, self._refs = None, False, {}  # the live scene's recorded values (only while CURVES is open)
        self._error_until, self._skipped, self._job_err = 0.0, {}, ''
        self.Backoff = self.tl.Backoff()  # wrong PINs per client (tl_server)
        self._edited, self._missing, self._rr = set(), {}, 0
        self._sidecar_errs = {}  # scene id -> (Status sentence, a path that must go for it to clear, or None)
        self._saved_real = self._real_saved()
        self._status, self._rev = None, 0
        # the set list StruKture sent (every song, the scene COMP each has: StruKture's or given here); a folder of
        # .tox files matched to its songs, waiting for APPLY; a .tox dropped on a song whose name is taken (REPLACE /
        # KEEP BOTH)
        self._setlist = self._read_setlist()
        self._review, self._ask = None, None
        t = self._scenes
        for h in SCENE_COLS:  # a scenes table from an older build: add the columns it lacks
            if t[0, h] is None:
                t.appendCol([h] + [''] * (t.numRows - 1))
        self._activate_arrays([])
        for o in list(self._root.children):  # an older build's per-scene index CHOPs: the tables play now
            if o.isCHOP and o.name.startswith('index_'):
                o.destroy()
        for o in list(self._root.children):  # a bake or removal cut short by a restart
            if '__new' in o.name or '__old' in o.name:
                o.destroy()
        if self._thumb_src is not None:
            self._thumb_src.par.top = ''  # a thumbnail cut short by a restart: nothing pulls a scene at rest
        self._identity()
        self._reload()
        for sid in self._rows:
            try:  # one scene that cannot be read must not stop the others
                self._missing[sid] = self._check_missing(sid)
                a = self._anim(sid)
                if a is not None and _sha1(a.op('keys').text) != self._rows[sid]['keys_hash']:
                    self._edited.add(sid)
            except Exception as e:  # noqa: BLE001
                print('Strukture Timeline: scene %s not checked: %s: %s' % (sid, type(e).__name__, e))
        self._fix_ends()
        self._queue_tables()
        self._settings()
        self._display, self._display_err = None, ''
        dm = ownerComp.op('tl_display')
        if dm is not None and ownerComp.op('display') is not None:
            try:  # the show display (tl_display): a fault there never stops the timeline
                self._display = dm.module.Display(self)
            except Exception as e:
                print('Strukture Timeline: the display did not start: %s: %s' % (type(e).__name__, e))

    # ---- the frame ----

    def Tick(self):
        """Once a frame (the frame Execute DAT): clock, resolution, cooking, output, unloads, displays."""
        t0 = time.perf_counter()
        dropped = self._drops.tick(absTime.frame, absTime.seconds)
        if dropped:
            self._drev += 1
        try:
            self._tick()
        except Exception as e:  # one bad frame must not stop the show: say it (once), show it, try again next frame
            msg = '%s: %s' % (type(e).__name__, e)
            if msg != self._error:
                print('Strukture Timeline: Tick failed:', msg)
                traceback.print_exc()
            self._error, self._key, self._force = msg, None, max(self._force, 1)
            self._error_until = absTime.seconds + ERROR_S  # long enough to read (and for StruKture to see)
            try:
                self._refresh_status()
            except Exception:
                pass
        else:
            if self._error and absTime.seconds >= self._error_until:
                self._error = ''
                self._refresh_status()
        if self._jobs or self._trash:
            self._work(JOB_MS)
        if self._unloader.busy:
            self._unload_step()
        d = self._display
        mon = self.Gpu
        if mon is not None and self._strip_on:  # drops counted while the strip is on; the card read while it shows
            if mon.tick(absTime.frame, dropped, project.cookRate) and d is not None and d._open:
                self._poll_gpu()
        if d is not None:
            try:
                d.update()
            except Exception as e:  # the display must not stop the show: say it once, keep playing
                msg = '%s: %s' % (type(e).__name__, e)
                if msg != self._display_err:
                    self._display_err = msg
                    print('Strukture Timeline: the display failed:', msg)
                    traceback.print_exc()
        self.TickMs = (time.perf_counter() - t0) * 1000.0

    def _tick(self):
        now = absTime.seconds
        self._frame += 1
        # own_pars reports nothing in the frame it was made, and a Tick can run in that frame too: the second Tick
        # reads the settings again, for a parameter set later in the script that built the component
        if self._dirty or self._frame == 2:
            self._settings()
        if self._glides:
            self._step_glides(now)
        if self._frame % PERIOD == 0:
            self._periodic()
        dt, self._wall = now - self._wall, now
        letgo, src = False, self._src
        if src in self.tl.EXTERNAL:
            t, state, letgo = self._external(now)
        elif src == 'internal':  # the show clock: show seconds through the whole set list while it plays
            show = self._show
            if show.playing:
                show.advance(dt, self._spans)
                self._write_transport()
            t, state = show.pos, 'INTERNAL'
        else:
            # TouchDesigner's own timeline (the time COMP this component runs on); its seconds are show seconds,
            # resolved through the scenes' Start TC like timecode
            pt = self._test_project_time
            t, state = float(self.ownerComp.parent().time.seconds if pt is None else pt), 'INTERNAL'
        pv = self._pv
        if pv is not None:
            if pv['watch']:
                self._watch_preview()
                pv = self._pv
            if pv is not None and pv['play'] and dt > 0:
                pv['at'] += dt
        key = (t, state, letgo, self._clock.held, self._clock.glitches, self._rev,
               (pv['id'], pv['at']) if pv is not None else None)
        if self._force:
            self._force -= 1
        elif key == self._key:
            return
        self._key = key
        self._advance(t, state, letgo)

    def _external(self, now):
        """Timecode, Art-Net or CHOP seconds through the clock: (show seconds or None, state, let go?)."""
        r = self._read_source(now)
        if isinstance(r, tuple):  # impossible fields: refused, counted, the time runs on
            t, state = self._clock.refuse(now, r)
        else:
            t, state = self._clock.update(now, r, self._frame_len(self._sel_label()))
        if self._clock.held:
            if not self._held_ticks:
                self._held_since = now
            self._held_ticks += 1
        else:
            self._held_ticks = 0
        letgo = False
        if t is not None:
            self._held_t = t
        elif self._clock.last is not None and self._after != 'stop':  # lost after a lock: After Freewheel
            t, letgo = self._held_t, self._after == 'letgo'
        return t, state, letgo

    def _advance(self, t, state, letgo):
        rows, pv = self._rows, self._pv
        rate, q = self._srate, self.tl.scene_frame
        if pv is not None:  # a preview drives its scene on its own time; the show clock runs on unseen
            sid = pv['id'] if pv['id'] in rows else None
            driving, st, nxt, to_next = sid, (q(pv['at'], rate) if sid else 0.0), None, None
            cooking = frozenset([sid]) if sid else frozenset()
            roles = {sid: 'live'} if sid else {}
            letgo = False
        else:
            r = self.tl.resolve(self._spans, t, self._preroll, self._tail)
            driving, st, cooking, nxt, to_next = r.driving, r.scene_time, r.cooking, r.next, r.to_next
            roles = r.roles
            st = q(st, rate)  # frame-locked: each show frame plays one whole scene frame
        if cooking != self._cooking or roles != self._roles:
            fresh = cooking != self._cooking
            self._set_cooking(cooking, roles)
            for sid in cooking if fresh else ():  # a scene about to play has its table (sampled now if none yet)
                if sid not in self._tabs and sid != driving:
                    self._table(sid)
        drive = None if letgo else driving
        if drive != self._live or self._reactivate:
            self._activate(drive, 'letgo' if letgo else self._between)
        live = self._live
        if live is not None:
            # the live scene's frame at its own rate (a scene baked at another rate plays at its own): each show
            # frame plays one whole scene frame, counted at the timecode's own frame length (tl_core.frame_index:
            # 30000/1001 at 29.97, 24000/1001 at 23.976), as the label was decoded
            rr = rows[live]['rate'] or rate
            pos = pv['at'] if pv is not None else (t - rows[live]['start_sec'] if t is not None else 0.0)
            self._output(st, self.tl.frame_index(pos, rr))
        self._t, prev_state = t, self._state
        self._state = state
        self._set(self.SceneTime, st if live else 0.0)
        if live and self.ownerComp.par.Scenetime.eval() != st:
            self.ownerComp.par.Scenetime = st
        self._set(self.NextId, nxt or '')
        self._set(self.NextName, rows[nxt]['name'] if nxt else '')
        self._set(self.ToNext, to_next)
        self._set(self.TcText, self.tl.seconds_to_tc(t, self._sel_label()) if t is not None else '')
        self._set(self.ClockState, state)
        self._set(self.Dropouts, self._clock.dropouts)
        self._set_clock(tl_scene=rows[live]['order'] if live else -1.0, tl_scene_time=st if live else 0.0,
                        tl_tc_seconds=t if t is not None else 0.0,
                        tl_locked=1.0 if state in ('LOCKED', 'INTERNAL') else 0.0)
        held = self._clock.held and self._src in self.tl.EXTERNAL
        if state != prev_state or held != self._was_held:
            self._was_held = held
            self._refresh_status()
        self._drev += 1

    def _settings(self):
        """Re-read the component's parameters (only after one changed)."""
        self._dirty = False
        P, tl = self.ownerComp.par, self.tl
        mode = P.Writemode.eval()
        if self._mode is not None and mode != self._mode:
            self._reactivate = True
        self._mode = mode
        src = P.Clocksource.eval()
        if src not in tl.CLOCK_SOURCES:
            src = 'timecode'
        tcop, secop, secchan = P.Timecodeop.eval(), P.Secondschop.eval(), P.Secondschan.eval().strip()
        ident = tcop if src == 'timecode' else ((secop, secchan) if src == 'chop' else
                                                (int(P.Artnetport.eval()), P.Artnetaddress.eval()))
        if self._src is not None and src != self._src:
            self._clock.reset(lose=True)  # another clock's time is not this one's
            self._art = None
        elif ident != self._ident:
            self._clock.reset()  # another source: its first reading is new, a hold is timed afresh
            self._art = None
        self._src, self._ident, self._tcop, self._secop, self._secchan = src, ident, tcop, secop, secchan
        if src not in ('timecode', 'artnet'):
            self._src_label = None  # no incoming timecode, so no incoming rate
        self._clock.stall = P.Stalledtc.eval()
        self._clock.latency = min(500.0, max(0.0, float(P.Latency.eval()))) / 1000.0
        self._rate = self._rate_names.get(P.Framerate.eval())
        self._offset = int(P.Offset.eval())
        self._clock.freewheel = float(P.Freewheel.eval())
        self._after = P.Afterfreewheel.eval()
        self._preroll, self._tail = float(P.Preroll.eval()), float(P.Tail.eval())
        self._gpu_settings(P)
        self._output_settings(P)
        self._between = P.Betweenscenes.eval()
        self._glide_s = max(0.0, float(P.Glide.eval()))
        self._callbacks = P.Callbacks.eval()
        # the internal show clock: Play, Position (s), Position (TC), Loop Scene (a change by hand, or a script's)
        show = self._show
        show.loop = bool(P.Loopscene.eval())
        pos = float(P.Position.eval())
        if abs(pos - show.pos) > 1e-9:
            show.locate(pos)
        ptc = P.Positiontc.eval().strip()
        if ptc != (self._ptc_written or '') and tl.tc_valid(ptc):
            show.locate(tl.tc_to_seconds(ptc, self._sel_label()))
        if bool(P.Play.eval()) != show.playing:
            (show.play if P.Play.eval() else show.pause)()
        self._write_transport(force=True)
        sel = P.Scene.eval()
        self._selected = sel if sel in self._rows else None
        self._artnet_listen(src == 'artnet', P)
        self._apply_rate()
        self.ProgramSource()
        self._window_settings()
        self._force = 2
        self._drev += 1
        self._refresh_status()

    @staticmethod
    def _opt(P, name, default):
        """A parameter's value, or `default` on a component built before it existed (until its upgrade)."""
        p = getattr(P, name, None)
        return p.eval() if p is not None else default

    def _gpu_settings(self, P):
        """GPU page: Control Cook, Unload GPU, Unload Delay, Unload Method, Unload Budget, GPU Index, GPU Strip."""
        tl, u, opt = self.tl, self._unloader, self._opt
        cc = bool(opt(P, 'Controlcook', True))
        if cc != self._control_cook:
            self._control_cook, self._roles = cc, None  # the scene COMPs' cooking is set again at the next Tick
        u.delay = max(0, int(opt(P, 'Unloaddelay', 30)))
        m = opt(P, 'Unloadmethod', 'progressive')
        u.method = m if m in tl.UNLOAD_METHODS else 'progressive'
        u.budget_ms = min(50.0, max(0.05, float(opt(P, 'Unloadbudget', 1.0))))
        was = u.active
        u.set_active(self._frame, cc and bool(opt(P, 'Unloadgpu', True)))
        if u.active != was:
            self._roles = None  # off: the COMPs waiting go off now; on: those off screen wait their delay again
        self._strip_on = bool(opt(P, 'Gpustrip', True))
        if self.Gpu is not None:
            self.Gpu.set_index(int(opt(P, 'Gpuindex', 0)))

    def _output_settings(self, P):
        """OUTPUT page: Resolution (a preset, or Custom W x H), Aspect (from the resolution, or an override), Fit.
        Resw / Resh (the output frame, ints) and Aspect (its w / h) are written here, read-only: what a scene's TOPs
        follow (op.Strukture.par.Resw / Resh / Aspect / Fit). The program, the thumbnails and the display's live
        picture take it here; nothing is written that did not change."""
        tl, opt = self.tl, self._opt
        res, mode = opt(P, 'Resolution', '1920x1080'), opt(P, 'Aspectmode', 'auto')
        fmt = tl.output_format(res, opt(P, 'Customw', 1920), opt(P, 'Customh', 1080), mode,
                               opt(P, 'Aspectw', 16), opt(P, 'Aspecth', 9), opt(P, 'Fit', 'fit'))
        for name, v in (('Resw', fmt['w']), ('Resh', fmt['h']), ('Aspect', fmt['aspect'])):
            p = getattr(P, name, None)
            if p is not None and p.eval() != v:
                p.val = v
        for name, on in (('Customw', res == 'custom'), ('Customh', res == 'custom'), ('Aspectw', mode == 'custom'),
                         ('Aspecth', mode == 'custom')):
            p = getattr(P, name, None)
            if p is not None and p.enable != on:
                p.enable = on
        changed = fmt != getattr(self, '_fmt', None)
        self._fmt = fmt
        self._apply_output(fmt)
        if changed:
            self._drev += 1

    def _apply_output(self, fmt):
        """The output format onto the fit stages: program_fit (the program, at the output), thumb_fit (thumbnails
        at its aspect) and the display's live_fit (the live picture at its aspect)."""
        tl = self.tl
        mode = tl.FIT_TOP[fmt['fit']]
        tw, th = tl.thumb_size(fmt['aspect'])
        pw, ph = tl.fit_size(fmt['aspect'], *tl.PREVIEW_BOX)
        for o, (w, h) in ((self.ownerComp.op('program_fit'), (fmt['w'], fmt['h'])), (self._thumb_fit, (tw, th)),
                          (self.ownerComp.op('display/live_fit'), (pw, ph))):
            if o is None or not o.valid:
                continue
            if o.par.outputresolution.eval() != 'custom':
                o.par.outputresolution = 'custom'
            if (o.par.resolutionw.eval(), o.par.resolutionh.eval()) != (w, h):
                o.par.resolutionw, o.par.resolutionh = w, h
            if o.par.fit.eval() != mode:
                o.par.fit = mode

    def OutputFormat(self):
        """Status `output`: {w, h, aspect, fit}, the frame every picture follows."""
        fmt = getattr(self, '_fmt', None)
        return dict(fmt) if fmt else {'w': 1920, 'h': 1080, 'aspect': round(16 / 9.0, 6), 'fit': 'fit'}

    def _poll_gpu(self):
        """Twice a second while the strip shows (or a status asks): the card, TouchDesigner's frame figures. The display
        rewrites the strip's changed cells when Gpu.rev moves (nothing else of it redraws)."""
        mon = self.Gpu
        if mon is not None:
            mon.poll(absTime.frame, project.cookRate, self._perf_figures, self._perf_gpu_figures)

    def _perf_figures(self):
        """FRAME ms, FPS and TouchDesigner's RAM (MB) from the Perform CHOP `perform`."""
        p = self._perf
        if p is None or not p.valid:
            return {}
        out = {}
        for key, name in (('msec', 'msec'), ('fps', 'fps'), ('ram_mb', 'cpu_mem_used')):
            ch = p.chan(name)
            if ch is not None:
                out[key] = float(ch.eval())
        return out

    def _perf_gpu_figures(self):
        """Without the NVIDIA library: the card's memory and temperature from the Perform CHOP `perform_gpu`, which
        asks the driver only while this reads it (it stays unread otherwise)."""
        p = self._perf_gpu
        if p is None or not p.valid:
            return {}
        out = {}
        for key, name in (('used_mb', 'gpu_mem_used'), ('total_mb', 'total_gpu_mem'), ('temp', 'gpu0_chip_temp')):
            ch = p.chan(name)
            if ch is not None:
                out[key] = float(ch.eval())
        return out

    def GpuMemory(self, force=False):
        """{scene COMP path: its operators' GPU memory in MB}, measured at most every MEM_S seconds (force: now)."""
        now = absTime.seconds
        if force or self._mem_at < 0 or now - self._mem_at >= MEM_S:
            self._mem_at = now
            mem = {}
            for path in self._managed:
                c = op(path)
                if c is not None and c.isCOMP:
                    try:
                        mem[path] = round(c.childrenGPUMemory() / 1048576.0, 1)
                    except Exception:  # noqa: BLE001
                        pass
            self._mem = mem
        return self._mem

    def GpuState(self, path):
        """A scene COMP's state: live, preroll, tail (it cooks), unloading, unloaded or loaded. One off screen whose
        cooking Control Cook switched off is unloaded: TouchDesigner released its TOPs and POPs then."""
        st = self._comp_roles.get(path) or self._unloader.state.get(path) or 'loaded'
        if st == 'loaded' and self._control_cook:
            o = op(path)
            if o is not None and not o.allowCooking:
                return 'unloaded'
        return st

    def _gpu_status(self):
        """Status `gpu`: the settings, every scene COMP in set-list order with its state and memory, the card."""
        P, u = self.ownerComp.par, self._unloader
        comps, seen = [], set()
        for _, path in self._song_comps():
            if path in self._managed and path not in seen:
                seen.add(path)
                comps.append(path)
        comps += sorted(self._managed - seen)
        states = {p: self.GpuState(p) for p in comps}
        mon = self.Gpu
        if mon is not None and self._strip_on and (mon.card is None or mon.tick(absTime.frame, 0, project.cookRate)):
            self._poll_gpu()
        return self.tl.gpu_status(self._control_cook, bool(self._opt(P, 'Unloadgpu', True)), u.method,
                                  u.budget_ms, self._preroll, u.delay, comps, states, self.GpuMemory(),
                                  mon.card if mon is not None else None)

    def ResetDrops(self):
        """DROPS on the GPU strip back to 0 (a click on it)."""
        if self.Gpu is not None:
            self.Gpu.reset_drops(absTime.frame)
            self._poll_gpu()
        return {'ok': True}

    def _artnet_listen(self, on, P):
        """The UDP In DAT `artnet` listens only while Art-Net is the clock: one listener owns a port."""
        u = self._udp
        if u is None or not u.valid:
            return
        port, addr = int(P.Artnetport.eval()), P.Artnetaddress.eval()
        local = '' if addr in ('', '0.0.0.0', 'all') else addr
        if int(u.par.port.eval()) != port:
            u.par.port = port
        if u.par.localaddress.eval() != local:
            u.par.localaddress = local
        if bool(u.par.active.eval()) != on:
            u.par.active = on

    def _apply_rate(self):
        """Show Rate: the rate scenes are baked at (StruKture reads it from status) and played at, each timecode frame
        one whole scene frame, whatever rate TouchDesigner cooks or runs its timeline at (the scenes' index is scaled
        to the timeline: no time COMP is made). Auto: the incoming timecode's rate once read, else 30. A change of
        the timeline rate (MATCH can bring one) re-times the scenes' ranges."""
        c = self.ownerComp
        want = self.tl.show_rate(c.par.Showrate.eval(), self._src_label if self._src in ('timecode', 'artnet')
                                 else None)
        tr = self._time_rate()
        if want != self._srate or tr != self._trate:
            self._srate, self._trate = want, tr
            self._force = max(self._force, 1)
            self._fix_ends()
            self._refresh_status()
        return want

    def _fix_ends(self):
        """Every scene's range end a whole number of timeline frames (tl_core.anim_end): TouchDesigner samples the
        range in ceil(rate * end) steps, and a fraction stretches the scene late (scenes baked before, or a new
        timeline rate)."""
        for sid in self._rows:
            a = self._anim(sid)
            if a is not None:
                end = float(a.par.end.eval())
                if self.tl.anim_end(end, self._trate) != end:
                    a.par.end = self.tl.anim_end(end, self._trate)

    def _time_rate(self):
        """The rate of TouchDesigner's timeline this component runs on (the Animation COMPs read their keys at it)."""
        return float(self.ownerComp.time.rate)

    def MatchCookRate(self):
        """MATCH: TouchDesigner's project cook rate becomes the Show Rate (one cook a show frame)."""
        project.cookRate = self._srate
        self._apply_rate()  # the timeline follows the cook rate: the scenes' range ends now, not a Tick later
        self._refresh_status()
        self._drev += 1
        return {'ok': True, 'cookRate': float(project.cookRate)}

    def ProgramSource(self):
        """The program TOP (`program`, this component's TOP out): the live scene's picture (Program Out live), or
        Program TOP (Program Out top)."""
        sel = self.ownerComp.op('program_sel')
        if sel is None:
            return
        P = self.ownerComp.par
        if P.Programsource.eval() == 'top':
            t = P.Programtop.eval()
        else:
            t = self._thumb_source(self._live) if self._live else None
        path = t.path if t is not None else ''
        cur = sel.par.top.eval()
        if (cur.path if cur is not None else '') != path:
            sel.par.top = path

    def _write_transport(self, force=False):
        """Position, Play and Position (TC) follow the internal show clock (Position (TC) every 10 frames while it
        plays). OnOwnPar knows these writes for the clock's own."""
        P, show = self.ownerComp.par, self._show
        if P.Position.eval() != show.pos:
            P.Position = show.pos
        if bool(P.Play.eval()) != show.playing:
            P.Play = show.playing
        if force or not show.playing or self._frame % 10 == 0:
            tc = self.tl.seconds_to_tc(show.pos, self._sel_label())
            if tc != self._ptc_written:
                self._ptc_written = tc
                P.Positiontc = tc

    def _periodic(self):
        """Every PERIOD frames: one scene's bindings and the Status sentence; every 600 frames, is the project
        saved (a file check costs ~0.2 ms; a save in TouchDesigner also reports itself through onProjectPostSave)."""
        if self._frame % 600 == 0:
            self._saved_real = self._real_saved()
        ids = list(self._rows)
        if ids:
            self._rr = (self._rr + 1) % len(ids)
            sid = ids[self._rr]
            missing = self._check_missing(sid)
            if missing != self._missing.get(sid):
                self._missing[sid] = missing
                if sid == self._live:
                    self._reactivate = True
                    self._force = 1
        if self._live is not None and not self._reactivate and self._live_binds_stale():
            self._reactivate, self._force = True, 1  # its operators made again: drive the new ones
        if self._frame % (PERIOD * 6) == 0 or self._trate != self.ownerComp.time.rate:
            self._resolve_comps()  # a scene COMP deleted, or made again, since
            self.ProgramSource()  # a scene COMP given an Out TOP since
            self._apply_rate()  # auto: the incoming timecode's rate, once read; and the timeline's rate
        self._refresh_status()

    # ---- the clock ----

    def _read_source(self, now=None):
        """Show seconds from the clock source (+ Offset frames), None while there is none, or ('bad', h, m, s, f)
        for a reading whose fields cannot be (a garbled LTC frame). A reading that stops changing is still a
        reading: tl_core.Clock holds it (or, Stalled TC freewheel, calls it lost).
        None of the timecode CHOPs reports its signal as valid or lost (no such member or channel in
        TouchDesigner 2025's LTC In, MIDI In, DMX In or Timecode CHOP), so the reading is all there is; an Art-Net
        source is lost ARTNET_STALE seconds after its last ArtTimeCode packet."""
        self._src_label = None
        if self._test_time != 'live':
            return self._test_time
        src, tl = self._src, self.tl
        if src == 'chop':
            v = self._chop_seconds()
            return None if v is None else v + tl.hmsf_to_seconds(0, 0, 0, self._offset, self._sel_label())
        if src == 'artnet':
            a = self._art
            if a is None or (absTime.seconds if now is None else now) - a[5] > ARTNET_STALE:
                return None
            h, m, s, f, rate = a[:5]
            sel = self._rate or rate
        else:
            o = self._tcop
            tc = getattr(o, 'timecode', None) if o is not None and o.valid else None
            if tc is None:
                return None
            h, m, s, f = tc.hour, tc.minute, tc.second, tc.frame
            sel = self._rate or self._label(tc.fps, tc.dropFrame)
        self._src_label = sel
        if not tl.tc_fields_ok(h, m, s, f, sel):
            return ('bad', int(h), int(m), int(s), int(f))
        return tl.hmsf_to_seconds(h, m, s, f, sel) + tl.hmsf_to_seconds(0, 0, 0, self._offset, sel)

    def _chop_seconds(self):
        """Clock Source CHOP Seconds: the channel Seconds Channel (else the first) of Seconds CHOP, or None."""
        o, name = self._secop, self._secchan
        if o is None or not o.valid or not o.isCHOP:
            return None
        ch = o.chan(name) if name else (o[0] if o.numChans else None)
        if ch is None:
            return None
        try:
            return float(ch.eval())
        except Exception:  # noqa: BLE001 - a CHOP that cannot cook this frame: no reading
            return None

    def OnArtnet(self, data):
        """From the UDP In DAT `artnet`: one packet. ArtTimeCode is kept for the next Tick; anything else is not."""
        p = self.tl.parse_art_timecode(data)
        if p is not None:
            self._art = p + (absTime.seconds,)
            self._art_packets += 1

    def _frame_len(self, sel):
        """One timecode frame at `sel`, in show seconds."""
        f = self._frame_lens.get(sel)
        if f is None:
            f = self._frame_lens[sel] = 1.0 / self.tl.true_fps(sel)
        return f

    def _label(self, fps, drop):
        for r in self.tl.RATES:
            _, df, f = self.tl.tc_fps(r)
            if abs(f - fps) < 0.01 and df == bool(drop):
                return r
        return '30'

    def _sel_label(self):
        return self._src_label or self._rate or (self._scene_fps[0] if self._scene_fps else '30')

    # ---- cooking, activation and output ----

    def _set_cooking(self, cooking, roles=None):
        """A scene COMP cooks while any scene that uses it drives, pre-rolls or is in its tail (Control Cook; off,
        every scene COMP cooks), and so does every scene COMP that holds one of those or is inside one: switching a
        COMP's cooking off stops everything inside it (tl_core.with_relatives). Scene COMPs are kept by path: one
        deleted (or made again) under the component is looked up afresh. The unloader hears which went off screen;
        one that starts its pre-roll from off screen has its picture cooked now, not on its first frame live."""
        tl = self.tl
        self._cooking = cooking
        self._roles = dict(roles) if roles is not None else {sid: 'live' for sid in cooking}
        g = self._grab
        roles = dict(self._roles)
        if g is not None and g['id'] in self._rows:  # a thumbnail being taken: its scene stays on screen until saved
            roles.setdefault(g['id'], 'live')
        on = tl.with_relatives(tl.comp_roles(roles, self._comp_paths), self._managed)
        self._comp_roles = on
        back = self._unloader.set_comps(self._frame, self._managed, on)
        self._apply_cooking()
        for path in back:
            self._cook_back(path)
        self._drev += 1

    def _apply_cooking(self):
        """Each scene COMP's cooking: on while it has a role (or holds or sits in one that has), and while its unload
        delay or release runs (TouchDesigner releases a COMP's TOPs and POPs, all but locked ones, the moment its
        cooking goes off: measured, 2025.33230), off otherwise (Control Cook; off, every scene COMP cooks)."""
        u = self._unloader
        holding = [p for p, s in u.state.items() if s == 'unloading'] if u.active else []
        keep = self.tl.cooking_comps(self._comp_roles, holding, self._managed)
        everything = not self._control_cook
        for path in self._managed:
            o = op(path)
            want = everything or path in keep
            if o is not None and o.allowCooking != want:
                o.allowCooking = want

    def _cook_back(self, path):
        """A scene COMP pre-rolling after it went off screen: its picture (first Out TOP) cooks now, bringing back
        what an unload released, so the cut to it does not wait on that."""
        c = op(path)
        if c is None or not c.isCOMP:
            return
        for conn in c.outputConnectors:
            o = conn.outOP
            if o is not None and o.isTOP:
                try:
                    o.cook(force=True)
                except Exception as e:  # noqa: BLE001 - a picture that cannot cook now cooks when it is shown
                    print('Strukture Timeline: %s did not cook back: %s' % (o.path, e))
                return

    def _unload_step(self):
        """From Tick while an unload waits or runs (Unload GPU): start those due, release operators within the
        budget (tl_core.Unloader)."""
        u = self._unloader
        before = dict(u.state)
        u.tick(self._frame, self._gather, self._release, lambda: time.perf_counter() * 1000.0)
        if u.state != before:
            self._apply_cooking()  # a COMP whose release is done stops cooking
            self._mem_at = -1.0  # measured afresh the next time it is shown
            self._drev += 1

    def _gather(self, path, families):
        """The operators of scene COMP `path` an unload releases: its TOPs (and POPs), at any depth, not locked."""
        c = op(path)
        if c is None or not c.isCOMP:
            return []
        ops = list(c.findChildren(type=TOP))
        if 'POP' in families:
            try:
                ops += c.findChildren(type=POP)  # noqa: F821 - a TouchDesigner global (2025 and later)
            except NameError:
                pass
        return self.tl.unload_targets(ops, families)

    @staticmethod
    def _release(o):
        """Release one operator's CPU and GPU memory (it is allocated again when it next cooks)."""
        if o.valid:
            o.unload()

    def _comp(self, sid):
        """The scene COMP of `sid` now (None: none set, or not there)."""
        path = self._comp_paths.get(sid)
        o = op(path) if path else None
        return o if o is not None and o.isCOMP else None

    def _activate(self, sid, rule):
        """Make `sid` (or nothing) the live scene: bindings, watch, output wiring. Another scene clears overrides;
        the same scene again (a new bake, a binding come back) keeps them, glides included."""
        old, old_binds, old_glides = self._live, self._binds, dict(self._glides)
        keep = {}
        if sid is not None and sid == old:
            for i, b in enumerate(old_binds):
                if b.state in ('overridden', 'gliding') and b.par is not None:
                    keep[(b.path, b.name)] = (b.state, b.mem, old_glides.get(i))
        self._reactivate = True  # until this activation has finished: a failure part-way is tried again
        if old is not None and old != sid:
            self._callback('onSceneEnd', old)
        self._live = sid
        if self._mode != 'export' and self._out1.export:
            self._out1.export = False  # before the bindings are read: exported parameters are not CONSTANT
        binds = self._load_binds(sid) if sid else []
        self._activate_arrays(binds)
        for i, b in enumerate(binds):
            k = keep.get((b.path, b.name))
            if k is None or b.state != 'driven':
                continue
            state, mem, glide = k
            if state == 'gliding' and glide is None:
                continue
            b.state, b.mem, self._ok[i] = state, mem, False
            if glide is not None:
                self._glides[i] = glide
            self._chan_rows[i]['state'] = state
        self._wire_output(sid, rule)
        if sid is None and rule == 'defaults':  # after the export (if any) let go of the parameters
            for b in old_binds:
                if b.state in ('driven', 'overridden', 'gliding') and b.par is not None and b.par.valid \
                        and b.par.mode == ParMode.CONSTANT:
                    b.par.val = b.par.default
        self._update_overridden()
        row = self._rows.get(sid) if sid else None
        self._set(self.LiveId, sid or '')
        self._set(self.LiveName, row['name'] if row else '')
        self._set(self.SceneLength, row['length'] if row else None)
        if self.ownerComp.par.Activescene.eval() != (row['name'] if row else ''):
            self.ownerComp.par.Activescene = row['name'] if row else ''
        if self._rec is not None and self._rec['sid'] != sid:
            self._rec = None
        self._reactivate = False
        self.ProgramSource()
        self._refresh_status()  # the live scene's refused bindings are part of it
        if sid is not None and sid != old:
            self._callback('onSceneStart', sid)

    def _activate_arrays(self, binds):
        n = len(binds)
        self._binds = binds
        # menus whose entries moved since the bake: (table column, the bake's entry -> its index now), for out1
        col = self._tab_live['col'] if binds and self._tab_live is not None else {}
        self._menu_maps = [(col[b.cid], b.map) for b in binds if b.map is not None and b.cid in col]
        self._by_key = {(b.par.owner.path, b.name): i for i, b in enumerate(binds) if b.par is not None}
        self._glides = {}
        self._vals = np.full(n, np.nan)
        self._held = np.zeros(n, bool)
        self._ok = np.array([b.state == 'driven' for b in binds], bool)
        self._row_i = None  # the next output writes every channel
        sc = self._comp_paths.get(self._live) if self._live else None
        self._chan_rows = [{'name': self.tl.lane_label(b.lane, b.path, _par_label(b.par, b.name), sc),
                            'value': None, 'state': b.state} for b in binds]
        self.LiveChannels.val = self._chan_rows
        self._drev += 1

    def _chans_modified(self):
        self.LiveChannels.modified()
        self._drev += 1

    def _load_binds(self, sid):
        """The live scene's bindings, each resolved to its parameter, and its table."""
        s = self.tl.safe_id(sid)
        bt = self._root.op('bind_' + s)
        binds = [_Bind([c.val for c in bt.row(r)]) for r in range(1, bt.numRows)] if bt is not None else []
        tab = self._table(sid)
        col = tab['col'] if tab is not None else {}
        idx = []
        for b in binds:
            o = op(b.path)
            p = getattr(o.par, b.name, None) if o is not None else None
            if p is None or b.cid not in col:
                b.state = 'missing'
            elif b.state == 'refused':
                pass  # refused when its row was read
            elif p.isPulse or p.isMomentary or (p.isString and not p.isMenu) or p.isOP or p.isPython:
                b.state, b.why = 'refused', 'a %s parameter cannot be keyed' % p.style
            elif p.isMenu and not p.menuNames:  # a TOP's Channel Mask: a Menu with no entries to choose
                b.state, b.why = 'refused', 'a %s parameter without entries cannot be keyed' % p.style
            elif self._mode == 'write' and p.mode != ParMode.CONSTANT:
                b.state, b.why = 'refused', '%s is in %s mode' % (b.name, str(p.mode).split('.')[-1].lower())
            elif b.kind == 'menu' and b.menu and list(p.menuNames) != b.menu:
                # the keys hold the bake's entry indexes: follow each entry by its name, or refuse
                cur = list(p.menuNames)
                gone = [m for m in b.menu if m not in cur]
                if gone:
                    b.state, b.why = 'refused', 'its menu entries changed since the bake (%s gone): bake again' % (
                        ', '.join(gone[:3]))
                else:
                    b.map = [cur.index(m) for m in b.menu]
            if p is not None:
                b.par = p
                b.top = len(p.menuNames or ()) - 1 if p.isMenu else 0
            idx.append(col.get(b.cid, 0))
        self._tab_live = tab
        self._idx = np.array(idx, int)
        first, last = (tab['first'], tab['last']) if tab is not None else ({}, {})
        self._first = np.array([first.get(b.cid, 0.0) for b in binds])
        self._last = np.array([last.get(b.cid, 0.0) for b in binds])
        return binds

    def _wire_output(self, sid, rule):
        """out1 follows the live scene; export mode maps it onto the parameters, write mode watches them."""
        export = self._mode == 'export'
        if sid is None and export and rule == 'hold':
            return  # between scenes, hold: keep exporting the last scene's values
        tab = self._tab_live if sid else None
        self._live_out = (list(tab['names']), None) if tab is not None else ([], None)
        self._cook_live()
        em = self._export_map
        em.clear(keepFirstRow=True)
        if export:
            for b in self._binds:
                if b.state == 'driven' and b.par is not None:
                    em.appendRow([b.cid, b.path, b.name])
        self._out1.par.exportmethod = 'datname'
        self._out1.par.exporttable = em.name
        self._out1.export = export and em.numRows > 1
        ok = [b for b in self._binds if b.par is not None and b.state != 'missing']
        self._watch.par.op = ' '.join(sorted({self._watch.relativePath(b.par.owner) for b in ok}))
        self._watch.par.pars = ' '.join(sorted({b.name for b in ok}))
        self._watch.par.active = bool(ok) and not export

    def _cook_live(self):
        s = self._sel
        if s is not None and s.valid and s.type == 'script':
            s.cook(force=True)

    def LiveOut(self):
        """For the Script CHOP `live` (out1's scene channels): (channel names, this frame's row or None)."""
        return self._live_out

    def _output(self, st, f):
        """The live scene at scene frame `f`: one row of its table; write only the channels that changed."""
        tab = self._tab_live
        if tab is None:
            if self._live is not None and self._live not in self._tabs:  # its table went (keys edited): again
                self._reactivate, self._force = True, 1
            return
        v = tab['v']
        n = v.shape[0]
        i = 0 if f <= 0 else (n - 1 if f >= n - 1 else f)
        if i == self._row_i:
            return  # the same frame: nothing moved
        self._row_i = i
        row = v[i]
        out = row
        if self._menu_maps:  # out1 (and export mode) gives each remapped menu its entry where it is in the menu now
            out = row.copy()
            for j, m in self._menu_maps:
                out[j] = m[min(len(m) - 1, max(0, int(round(float(row[j])))))]
        self._live_out = (self._live_out[0], out)
        self._cook_live()
        if not len(self._binds):
            return
        vals = row[self._idx].astype(np.float64)
        diff = vals != self._vals  # the first frame after activation (NaN) writes every channel
        self._vals = vals
        if self._mode == 'write':
            for k in np.flatnonzero(diff & self._ok):
                if self._moved(self._binds[k]):  # changed by hand since the last write (this frame, maybe)
                    self._override(k)
                else:
                    self._put(k, float(vals[k]))
        held = (st < self._first) | (st > self._last)
        show = np.flatnonzero(diff | (held != self._held))
        self._held = held
        for k in show:
            self._show_row(k)
        if len(show):
            self._chans_modified()
        if self._rec is not None:
            self._record(i)  # what each parameter holds now, after this frame's writes (CURVES' ACTUAL)

    def _put(self, i, v):
        b = self._binds[i]
        p = b.par
        try:
            if b.kind == 'float':
                p.val = v
            elif b.kind == 'menu':
                k = int(round(v))
                if b.map is not None:  # the bake's entry, where it is in the menu now
                    k = b.map[max(0, min(len(b.map) - 1, k))]
                p.menuIndex = max(0, min(b.top, k))
            else:
                p.val = int(round(v))
            b.mem = p.eval()
        except Exception:  # the operator went away mid-show: stop writing it
            b.state, self._ok[i] = 'missing', False
            self._show_row(i)

    def _show_row(self, i):
        b, row = self._binds[i], self._chan_rows[i]
        v = self._vals[i]
        row['value'] = None if math.isnan(v) else float(v)
        row['state'] = 'held' if b.state == 'driven' and self._held[i] else b.state

    def _set_clock(self, **vals):
        c = self._clock_chop
        for i, name in enumerate(('tl_scene', 'tl_scene_time', 'tl_tc_seconds', 'tl_locked')):
            v = float(vals[name])
            if self._clock_vals.get(name) != v:
                self._clock_vals[name] = v
                setattr(c.par, 'const%dvalue' % i, v)

    @staticmethod
    def _set(dep, v):
        if dep.peekVal != v:
            dep.val = v

    def _callback(self, name, sid):
        dat = self._callbacks
        if dat is None:
            return
        try:
            fn = getattr(dat.module, name, None)
            if fn is not None:
                fn(self._comp(sid), self._summary(sid) if sid in self._rows else {'id': sid})
        except Exception as e:  # a user callback must not stop the timeline
            print('Strukture Timeline: %s in %s failed: %s' % (name, dat.path, e))

    # ---- overrides ----

    def OnParValueChange(self, par, prev):
        """From the watch DAT: a driven parameter changed. Not to what was written: it is overridden."""
        if self._mode != 'write':
            return
        i = self._by_key.get((par.owner.path, par.name))
        if i is None:
            return
        b = self._binds[i]
        if b.state not in ('missing', 'refused', 'overridden') and self._moved(b):
            self._override(i)

    @staticmethod
    def _moved(b):
        """The parameter no longer holds what the timeline last wrote to it."""
        if b.mem is None:
            return False
        try:
            v = b.par.eval()
        except Exception:  # gone: _put finds out and marks it missing
            return False
        return not (v == b.mem or (b.kind == 'float' and abs(float(v) - float(b.mem)) < 1e-9))

    def _override(self, i):
        b = self._binds[i]
        self._glides.pop(i, None)
        b.state, self._ok[i] = 'overridden', False
        self._show_row(i)
        self._chans_modified()
        self._update_overridden()

    def BackToTimeline(self, channel=None):
        """Hand overridden channels back: floats glide over Glide seconds, toggles and menus snap."""
        now, back = absTime.seconds, []
        for i, b in enumerate(self._binds):
            if b.state != 'overridden' or (channel is not None and b.cid != channel):
                continue
            back.append(b.cid)
            if b.kind == 'float' and self._glide_s > 0 and not math.isnan(self._vals[i]):
                b.state = 'gliding'
                self._glides[i] = (float(b.par.eval()), now)
            else:
                b.state, self._ok[i] = 'driven', True
                if not math.isnan(self._vals[i]):
                    self._put(i, float(self._vals[i]))
            self._show_row(i)
        self._chans_modified()
        self._update_overridden()
        return {'ok': True, 'channels': back}

    def _step_glides(self, now):
        """Only while a glide runs: move each gliding channel toward the timeline's current value."""
        for i, (v0, t0) in list(self._glides.items()):
            b, target = self._binds[i], float(self._vals[i])
            u = (now - t0) / self._glide_s if self._glide_s > 0 else 1.0
            if u >= 1.0:
                del self._glides[i]
                b.state, self._ok[i] = 'driven', True
                self._put(i, target)
                self._show_row(i)
                self._chans_modified()
            else:
                self._put(i, v0 + (target - v0) * _smooth(u))

    def _update_overridden(self):
        s = ', '.join('%s.%s' % (b.path.rsplit('/', 1)[-1], b.name) for b in self._binds if b.state == 'overridden')
        if self.ownerComp.par.Overridden.eval() != s:
            self.ownerComp.par.Overridden = s

    # ---- callbacks from the component's DATs ----

    def OnOwnPar(self, par, prev):
        """From own_pars: a setting changed; it is read on the next frame. The show clock's own writes (Position,
        Play, Position (TC)) and the display's scene pick are not changes."""
        n, show = par.name, getattr(self, '_show', None)
        if show is not None:
            if n == 'Position' and abs(float(par.eval()) - show.pos) < 1e-9:
                return
            if n == 'Play' and bool(par.eval()) == show.playing:
                return
            if n == 'Positiontc' and par.eval() == self._ptc_written:
                return
        if n == 'Scene' and (par.eval() or None) == self._selected:
            return
        self._dirty = True

    def OnPulse(self, par):
        n = par.name
        try:
            if n == 'Backtotimeline':
                self.BackToTimeline()
            elif n == 'Opendisplay':
                self.OpenDisplay()
            elif n == 'Perform':
                if not ui.performMode:
                    self.UsePerformWindow()
                self.Perform(not ui.performMode)
            elif n == 'Go':
                self.Go()
            elif n == 'Stop':
                self.Stop()
            elif n == 'Previewscene':
                self.Preview(self._selected, 0.0, True)
            elif n == 'Endpreview':
                self.EndPreview()
            elif n == 'Grabthumb':
                self.GrabThumb(self._selected, self._thumb_at(self._selected))
        except self.tl.PayloadError as e:  # a pulse has no one to answer: Status says it
            self.Note(e.message)

    def OnHud(self, name, panel=None, value=None):
        """From the display's buttons, fields, drags and keys: the display decides what each one asks for and calls
        the public methods below."""
        if self._display is not None:
            self._display.click(name, panel, value)
        elif name == 'back':
            self.BackToTimeline()

    def OnKeysChanged(self, dat):
        """From a scene's keys_watch: its keys table changed. Differing from the bake, it was edited in TouchDesigner."""
        name = dat.parent().name
        sid = self._by_safe.get(name[len('scene_'):]) if name.startswith('scene_') else None
        if sid is None:
            return
        edited = _sha1(dat.text) != self._rows[sid]['keys_hash']
        if edited != (sid in self._edited):
            (self._edited.add if edited else self._edited.discard)(sid)
            self._refresh_status()
        self._tabs.pop(sid, None)  # its table is sampled again from the keys as they are now
        if sid == self._live:
            self._reactivate, self._force = True, 1  # re-read the live scene at the same time (overrides stay)

    def OnProjectSaved(self):
        self._saved_real = self._real_saved()
        self._refresh_status()

    # ---- scenes ----

    def ApplyScene(self, payload, raw=None):
        """Bake one scene: validated whole now (a refusal answers this request), then built off to the side, sampled
        into its table and swapped in, the row and the sidecar written; the old scene plays until the swap. As much
        as SYNC_MS allows runs here (a song-sized scene: all of it, and a sidecar that could not be written is in
        the answer's 'sidecar'); the rest JOB_MS a frame. `raw`: the request's JSON text, kept as the sidecar."""
        tl = self.tl
        v = tl.validate_scene(payload)
        sc = v['scene']
        if self._trate != self._time_rate():  # the timeline's rate changed since the last Tick saw it (MATCH)
            self._apply_rate()
        if not tl.same_rate(sc['rate'], self._srate):
            raise tl.PayloadError('REFUSED', 'TouchDesigner plays scenes at %g fps (Show Rate); bake again' %
                                  self._srate)
        sid = sc['id']
        self._job_err = ''
        self._cancel(sid)  # a bake of the same scene not swapped yet: this one replaces it
        job = self._add_job(sid, 'bake', lambda j: self._bake(j, v, raw, True, _stamp()))
        self._pending[sid] = v
        done = self._run(job, SYNC_MS, raise_errors=True)
        out = {'ok': True, 'id': sid, 'channels': len(v['channels']),
               'keys': sum(len(ch['keys']) for ch in v['channels'])}
        if done and job.get('warning'):
            out['sidecar'] = job['warning']
        warnings = self._overlap_warnings(sc['sceneComp'], sid)
        if warnings:
            out['warnings'] = warnings
        return out

    # ---- staged work: bakes, removals, tables ----

    def _add_job(self, sid, kind, make, first=False):
        job = {'sid': sid, 'kind': kind, 'gen': None, 'warning': None}
        job['gen'] = make(job)
        (self._jobs.insert(0, job) if first else self._jobs.append(job))
        return job

    def _run(self, job, ms, raise_errors=False):
        """Step `job` until it ends or `ms` milliseconds went (None: to its end). True when it ended."""
        t0 = time.perf_counter()
        try:
            while True:
                next(job['gen'])
                if ms is not None and (time.perf_counter() - t0) * 1000.0 >= ms:
                    return False
        except StopIteration:
            self._drop_job(job)
            return True
        except Exception as e:  # noqa: BLE001 - a job that fails is dropped; the show goes on
            self._drop_job(job)
            if raise_errors:
                raise
            msg = '%s: %s' % (type(e).__name__, e)
            print('Strukture Timeline: %s of %s failed: %s' % (job['kind'], job['sid'], msg))
            traceback.print_exc()
            name = self._rows[job['sid']]['name'] if job['sid'] in self._rows else job['sid']
            self._job_err = 'The %s of %s failed (%s); the textport has the details.' % (job['kind'], name, msg)
            self._refresh_status()
            return True

    def _drop_job(self, job):
        if job in self._jobs:
            self._jobs.remove(job)
        if job['kind'] == 'bake' and not any(j['sid'] == job['sid'] and j['kind'] == 'bake' for j in self._jobs):
            self._pending.pop(job['sid'], None)

    def _cancel(self, sid):
        """Drop a bake of `sid` not swapped yet (its half-built operators go with it). One already swapped in plays
        now: it finishes (its sidecar and manifest entry) first, so the sidecar is always the scene that plays."""
        for job in [j for j in self._jobs if j['sid'] == sid and j['kind'] == 'bake']:
            if job.get('swapped'):
                self._run(job, None)
                continue
            job['gen'].close()
            self._drop_job(job)

    def _flush(self, sid=None):
        """Finish now the staged work of `sid` (None: all of it), before something that reads it."""
        for job in [j for j in self._jobs if sid is None or j['sid'] == sid]:
            if job in self._jobs:
                self._run(job, None)

    def _work(self, ms):
        """From Tick: the queued jobs, `ms` milliseconds' worth (at least one step), then one operator to destroy."""
        t0 = time.perf_counter()
        while self._jobs and (time.perf_counter() - t0) * 1000.0 < ms:
            left = ms - (time.perf_counter() - t0) * 1000.0
            self._run(self._jobs[0], max(0.5, left))
        if self._trash and (time.perf_counter() - t0) * 1000.0 < ms:
            o = self._trash.pop(0)
            if o is not None and o.valid:
                o.destroy()

    def _bake(self, job, v, raw, write_sidecar, written_at):
        """The steps of a bake (a generator: each yield is a place to stop for this frame)."""
        tl, sc = self.tl, v['scene']
        # keyed at the scene's own frame rate (the Show Rate's, ApplyScene holds it to; a sidecar read before an auto
        # Show Rate is known keeps its own): frame k at k / rate s, as frame_index plays it
        rate, tr = tl.frame_rate(sc['rate'] or self._srate), self._trate
        meta = dict(self._meta, rate=rate)
        big = sum(len(ch['keys']) for ch in v['channels']) > KEY_SLICE
        # every row first: a bad key raises before anything is built. Channel ids in the Animation COMP are
        # numbers (string ids collapse several channels into one, measured); the channel name is the contract id.
        ch_rows, key_rows = [], []
        for i, ch in enumerate(v['channels'], 1):
            ch_rows.append(tl.channel_row(ch['id'], str(i), meta))
            keys = ch['keys']
            for a0 in range(0, len(keys), KEY_SLICE):
                key_rows += tl.key_rows(str(i), keys, meta, a0, a0 + KEY_SLICE)
                if big:
                    yield
        sid, s = sc['id'], tl.safe_id(sc['id'])
        root = self._root
        for n in ('scene_', 'bind_', 'extra_'):
            o = root.op('%s%s__new' % (n, s))
            if o is not None:
                o.destroy()
        a = b = x = None
        swapped = False
        try:
            a = root.create(animationCOMP, 'scene_%s__new' % s)
            last = max([ch['keys'][-1][0] for ch in v['channels']] + [sc['length'] or 0.0])
            for k, val in dict(meta['compPars'], end=tl.anim_end((last + 10.0) * rate / tr, tr)).items():
                setattr(a.par, k, val)
            a.op('channels').text = '\n'.join('\t'.join(r) for r in [meta['channelsColumns']] + ch_rows)
            a.viewer = True
            a.comment = '%s: keys baked by StruKture (%s)' % (sc['name'], sc['bakeVersion'])
            if big:
                yield
            kt = a.op('keys')
            if big:  # in slices (setting a song's keys as one text is a frame's worth)
                kt.clear()
                kt.appendRow(meta['keysColumns'])
                for a0 in range(0, len(key_rows), KEY_SLICE):
                    kt.appendRows(key_rows[a0:a0 + KEY_SLICE])
                    yield
            else:
                kt.text = '\n'.join('\t'.join(r) for r in [meta['keysColumns']] + key_rows)
            keys_hash = _sha1(kt.text)
            if big:
                yield
            kw = a.create(datexecuteDAT, 'keys_watch')
            kw.nodeX, kw.nodeY, kw.viewer = a.op('keys').nodeX, a.op('keys').nodeY - 150, False
            kw.text = KEYS_WATCH
            kw.par.dat, kw.par.tablechange = 'keys', True
            b = root.create(tableDAT, 'bind_%s__new' % s)
            b.clear()
            b.appendRow(list(BIND_COLS))
            for ch in v['channels']:
                b.appendRow([ch['id'], ch['op'], ch['par'], ch['kind'],
                             json.dumps(ch['menu']) if ch.get('menu') else '', ch['lane']])
            b.viewer = False
            if v.get('layout') or v.get('reference'):
                x = root.create(textDAT, 'extra_%s__new' % s)
                x.viewer = False
                x.comment = '%s: its KEYFRAMES layout and reference curves (the display reads them)' % sc['name']
                x.text = json.dumps({k: v[k] for k in ('layout', 'reference') if v.get(k)}, separators=(',', ':'))
            first = {ch['id']: ch['keys'][0][0] for ch in v['channels']}
            lastk = {ch['id']: ch['keys'][-1][0] for ch in v['channels']}
            tab = self._sample_anim(a, rate, sc['length'], first, lastk)
            if big:
                yield
            # the swap: the old scene played until now; its operators go over the next frames
            for n in ('scene_', 'bind_', 'extra_'):
                o = root.op(n + s)
                if o is not None:
                    o.name = '%s%s__old%d' % (n, s, absTime.frame)
                    self._trash.append(o)
            a.name, b.name = 'scene_' + s, 'bind_' + s
            if x is not None:
                x.name = 'extra_' + s
            swapped = job['swapped'] = True  # from here on it is the scene that plays: _cancel lets it finish
            self._upsert(sc, len(v['channels']), len(key_rows), keys_hash, written_at)
            self._tabs[sid] = tab
        finally:
            if not swapped:
                for o in (a, b, x):
                    if o is not None and o.valid:
                        o.destroy()
            else:
                self._pending.pop(sid, None)
                self._edited.discard(sid)
                self._extras.pop(sid, None)
                self._collapsed.pop(sid, None)
                self._reload()
                self._missing[sid] = self._check_missing(sid)
                if sid == self._live:
                    self._reactivate, self._force = True, 1
                self._refresh_status()
        if write_sidecar:
            if big:
                yield
            job['warning'] = self._write_sidecar(sid, v, raw, written_at)
            self._manifest(add=sid)

    def _queue_tables(self):
        """Every scene without a table gets one, a job each, in show order."""
        want = [sid for sid in sorted(self._rows, key=lambda k: (self._rows[k]['start_sec'], k))
                if sid not in self._tabs and not any(j['sid'] == sid and j['kind'] == 'table' for j in self._jobs)]
        for sid in want:
            self._add_job(sid, 'table', lambda j, sid=sid: self._table_steps(sid))

    def _table_steps(self, sid):
        if sid in self._rows and sid not in self._tabs:
            self._table(sid)
        return
        yield  # a generator of one step

    def _table(self, sid):
        """The per-frame table of `sid`, sampled now when it has none (None: it has no Animation COMP)."""
        tab = self._tabs.get(sid)
        if tab is not None:
            return tab
        a = self._anim(sid)
        if a is None or sid not in self._rows:
            return None
        r = self._rows[sid]
        tab = self._tabs[sid] = self._sample_anim(a, self.tl.frame_rate(r['rate'] or self._srate), r['length'])
        return tab

    def SamplerIndex(self):
        """For the Script CHOP `sampler`: the index samples a table is read through (None: one sample, 0)."""
        return self._sample_idx

    def _sample_anim(self, a, rr, length=None, first=None, last=None):
        """Sample Animation COMP `a` at every frame of its scene, as the engine played it frame by frame: frame i is
        index (i / rr) * rr / timeline rate (float32 in the CHOP, as a Constant CHOP index held it), all N frames in
        one cook through the `sampler` Script CHOP. {v: float32 [N, channels], names, col, first, last, rate, n}."""
        chs = a.op('channels')
        if first is None or last is None:
            first, last = self._key_spans(a, rr)
        end = max(list(last.values()) + [length or 0.0, 0.0])
        n = int(math.floor(end * rr + 1e-6)) + 2
        tr = self._trate
        idx = ((np.arange(n, dtype=np.float64) / rr) * rr / tr).astype(np.float32)
        smp, out = self._sampler, a.op('out')
        if smp is None or not smp.valid or out is None:
            raise RuntimeError('this component has no sampler: build it again (upgrade)')
        kf = a.op('keyframe')
        if kf is not None:
            # a new Animation COMP's keyframe CHOP first cooks at 30 whatever the timeline's rate (its Rate is
            # me.time.rate): sampled before it cooked, a 29.97 or 23.976 timeline reads every key late (measured)
            kf.cook(force=True)
        self._sample_idx = idx
        try:
            smp.cook(force=True)
            a.inputConnectors[0].connect(smp)
            out.cook(force=True)
            arr = out.numpyArray()
            names = [c.name for c in out.chans()]
        finally:
            self._sample_idx = None
            if a.inputConnectors[0].connections:
                a.inputConnectors[0].disconnect()
            smp.cook(force=True)  # back to one sample: it holds nothing between tables
        if arr.shape[1] != n:
            raise RuntimeError('%s gave %d samples for %d frames' % (a.path, arr.shape[1], n))
        if not names:
            names = [chs[r, 'name'].val for r in range(1, chs.numRows)]
        v = np.ascontiguousarray(arr.T, dtype=np.float32)
        return {'v': v, 'names': names, 'col': {nm: j for j, nm in enumerate(names)}, 'first': first, 'last': last,
                'rate': rr, 'n': n}

    def _key_spans(self, a, rr):
        """Each channel's first and last key time (seconds at the scene's rate rr), read from its keys table."""
        first, last = {}, {}
        ch, text = a.op('channels'), a.op('keys').text
        names = {ch[r, 'id'].val: ch[r, 'name'].val for r in range(1, ch.numRows)}
        lines = text.split('\n')
        head = lines[0].split('\t') if lines else []
        if 'id' not in head or 'x' not in head:
            return first, last
        ji, jx = head.index('id'), head.index('x')
        origin = float(self._meta['xOrigin'])
        for line in lines[1:]:
            cells = line.split('\t')
            if len(cells) <= max(ji, jx):
                continue
            name = names.get(cells[ji])
            t = (_num(cells[jx], origin) - origin) / rr
            if name is not None:
                first[name] = min(first.get(name, t), t)
                last[name] = max(last.get(name, t), t)
        return first, last

    def _upsert(self, sc, channels, keys, keys_hash, written_at):
        cells = {'id': sc['id'], 'name': sc['name'], 'order': sc['order'], 'start_tc': sc['startTc'],
                 'start_sec': sc['startSec'], 'fps': sc['fps'], 'length': sc['length'],
                 'scene_comp': sc['sceneComp'], 'target': sc['target'], 'bake_version': sc['bakeVersion'],
                 'baked_at': sc['bakedAt'], 'baker': sc['baker'], 'channels': channels, 'keys': keys,
                 'worst_error': sc['worstError'], 'thumb_at': sc['thumbAt'], 'keys_hash': keys_hash,
                 'rate': sc['rate'], 'written_at': written_at}
        t = self._scenes
        row = [_cell(cells.get(h.val)) for h in t.row(0)]
        if t.row(sc['id']) is None:
            t.appendRow(row)
        else:
            t.replaceRow(sc['id'], row)

    def RemoveScene(self, sid):
        """Remove a scene: its row and sidecar now (a tombstone in the folder's manifest keeps it from coming back
        with a project saved before), its Animation COMP, bindings and layout over the next frames. A sidecar that
        cannot be deleted is reported in 'sidecar' and Status."""
        self._flush(sid)
        if sid not in self._rows:
            raise self.tl.PayloadError('NOT_FOUND', 'TouchDesigner holds no scene %s' % sid)
        s, name = self.tl.safe_id(sid), self._rows[sid]['name'] or sid
        warning = None
        self._sidecar_errs.pop(sid, None)
        self._thumb_errs.pop(sid, None)
        try:
            for n in ('scene_', 'bind_', 'extra_', 'index_'):
                o = self._root.op(n + s)
                if o is not None:
                    o.name = '%s%s__old%d' % (n, s, absTime.frame)
                    self._trash.append(o)
            thumb = self._thumb_path(sid)
            if thumb and os.path.isfile(thumb):
                try:
                    os.remove(thumb)
                except OSError:
                    pass  # a stale still: the next grab of a scene with this id replaces it
            self._scenes.deleteRow(sid)
            path = self._sidecar_path(sid)
            if path and os.path.isfile(path):
                try:
                    os.remove(path)
                except OSError as e:
                    warning = ('%s was removed, but its sidecar %s could not be deleted (%s): delete it, or the '
                               'scene comes back when the project opens.' % (name, os.path.basename(path),
                                                                              e.strerror or e))
                    self._sidecar_errs[sid] = (warning, path)
        finally:
            self._edited.discard(sid)
            self._missing.pop(sid, None)
            self._tabs.pop(sid, None)
            self._extras.pop(sid, None)
            self._collapsed.pop(sid, None)
            self._reload()
            self._manifest(remove=sid)
            if sid == self._live:
                self._reactivate, self._force = True, 1
            self._refresh_status()
        out = {'ok': True, 'id': sid}
        if warning:
            out['sidecar'] = warning
        return out

    def SetTimes(self, items):
        """New set-list order and Start TCs without re-baking keys; the sidecars follow."""
        rows = self.tl.validate_times({'protocol': self.tl.PROTOCOL, 'scenes': items})
        self._flush()  # a bake still being built: its row first
        updated, unknown, warnings = [], [], {}
        t, stamp = self._scenes, _stamp()
        try:
            for r in rows:
                sid = r['id']
                if sid not in self._rows:
                    unknown.append(sid)
                    continue
                for col, key in (('order', 'order'), ('start_tc', 'startTc'), ('start_sec', 'startSec'),
                                 ('fps', 'fps'), ('length', 'length')):
                    t[sid, col] = _cell(r[key])
                t[sid, 'written_at'] = stamp
                updated.append(sid)
                w = self._patch_sidecar(sid, {k: r[k] for k in ('order', 'startTc', 'startSec', 'fps', 'length')},
                                        stamp)
                if w:
                    warnings[sid] = w
        finally:
            self._reload()
            self._refresh_status()
        out = {'ok': True, 'updated': updated, 'unknown': unknown}
        if warnings:
            out['sidecar'] = warnings
        return out

    def _patch_sidecar(self, sid, scene_fields, stamp):
        """Update fields of a sidecar's scene record and its writtenAt (the row carries the same stamp). None, or
        the sentence saying why the sidecar could not be read or written."""
        path = self._sidecar_path(sid)
        if not path or not os.path.isfile(path):
            return None
        try:
            with open(path, encoding='utf-8') as f:
                v = json.load(f)
            v['scene'].update(scene_fields)
        except (OSError, ValueError, KeyError, TypeError, AttributeError) as e:
            return self._sidecar_failed(sid, path, 'read', e)
        v.pop('writtenAt', None)
        return self._write_sidecar(sid, v, None, stamp)

    def Verify(self, sid, times):
        """Sample a held scene at `times` (seconds from its start) as TouchDesigner plays it: a temporary copy of
        its Animation COMP, one cook through the measured evaluation path; the live output is not touched."""
        sid, times = self.tl.validate_verify({'protocol': self.tl.PROTOCOL, 'id': sid, 'times': times})
        self._flush(sid)  # a bake still being built: finished first
        src = self._anim(sid) if sid in self._rows else None
        if src is None:
            raise self.tl.PayloadError('NOT_FOUND', 'TouchDesigner holds no scene %s' % sid)
        names = [src.op('channels')[r, 'name'].val for r in range(1, src.op('channels').numRows)]
        if not times:
            return {'ok': True, 'id': sid, 'values': {n: [] for n in names}}
        rig = self.ownerComp.create(baseCOMP, '__verify')
        try:
            tt = rig.create(tableDAT, 'times')
            # scene seconds -> timeline seconds (the keys sit at x = frame rate x t: tl_core.frame_rate)
            k = self.tl.frame_rate(self._rows[sid]['rate'] or self._srate) / self._trate
            tt.text = 't\n' + '\n'.join(repr(float(x) * k) for x in times)
            d = rig.create(dattoCHOP, 'index')
            d.par.dat, d.par.output, d.par.firstrow, d.par.firstcolumn = 'times', 'chanpercol', 'names', 'values'
            a = rig.create(animationCOMP, 'anim')
            for k, val in dict(self._meta['compPars'],
                               end=self.tl.anim_end(src.par.end.eval(), self._trate)).items():
                setattr(a.par, k, val)
            a.op('channels').text = src.op('channels').text
            a.op('keys').text = src.op('keys').text
            a.inputConnectors[0].connect(d)
            out = a.op('out')
            out.cook(force=True)
            values = {n: [float(x) for x in out[n].vals] for n in names}
        finally:
            rig.destroy()
        return {'ok': True, 'id': sid, 'values': values}

    def LoadSidecars(self):
        """On start: rebuild every scene whose sidecar was written after what the project holds (a bake or new
        Start TCs since the last save), or that the project lacks; remove a scene the folder's manifest says was
        removed after the project was saved. A sidecar another component's manifest entry lists is its, not this
        one's; a file that cannot be read is skipped (Status names it)."""
        d = self._sidecar_dir()
        if not d or not os.path.isdir(d):
            return []
        man = self._read_manifest()
        comps = man.get('components', {})
        mine = comps.get(self._uuid(), {})
        others = set()
        for uid, entry in comps.items():
            if uid != self._uuid():
                others.update(entry.get('scenes', []))
        removed = dict(mine.get('removed', {}))
        for sid, stamp in removed.items():  # removed after the save the project holds
            r = self._rows.get(sid)
            if r is not None and (r['written_at'] or '') <= stamp:
                try:
                    self.RemoveScene(sid)
                except Exception as e:  # noqa: BLE001
                    print('Strukture Timeline: %s not removed: %s' % (sid, e))
        back, self._skipped = [], {}
        unread = self.ownerComp.par.Showrate.eval() == 'auto' and not self._src_label
        self._load_setlist_sidecar(d)
        for fn in sorted(os.listdir(d)):
            if not fn.endswith('.json') or fn.startswith('_'):
                continue
            try:
                with open(os.path.join(d, fn), encoding='utf-8') as f:
                    raw = json.loads(f.read())
                v = self.tl.validate_scene(raw)
                written = raw.get('writtenAt') if isinstance(raw.get('writtenAt'), str) else ''
                sid = v['scene']['id']
                if sid in others and sid not in mine.get('scenes', []):
                    continue  # another Strukture Timeline's scene
                if sid in removed and written <= removed[sid]:
                    continue  # removed after it was written
                row = self._rows.get(sid)
                if row is None or self._anim(sid) is None:
                    newer = True
                elif written or row['written_at']:
                    newer = written > row['written_at']
                else:
                    newer = v['scene']['bakedAt'] > row['baked_at']
                if newer:
                    # Show Rate auto with no timecode read yet (a restart before it arrives) is no rate to hold a
                    # sidecar to: it comes back at its own rate, and Status says so if timecode then runs at another
                    if not unread and not self.tl.same_rate(v['scene']['rate'], self._srate):
                        raise ValueError('baked at %g fps and Show Rate is %g' % (v['scene']['rate'], self._srate))
                    job = self._add_job(sid, 'bake', lambda j, v=v, w=written: self._bake(j, v, None, False, w))
                    self._run(job, None, raise_errors=True)
                    back.append(sid)
            except Exception as e:  # noqa: BLE001 - a bad file is skipped, never fatal
                self._skipped[fn] = '%s: %s' % (type(e).__name__, e)
                print('Strukture Timeline: sidecar %s skipped: %s' % (fn, self._skipped[fn]))
        if back or not mine:
            self._manifest()
        self._refresh_status()
        return back

    # ---- the sidecar folder's manifest (_index.json): which component a scene is, and what was removed ----

    def _uuid(self):
        p = getattr(self.ownerComp.par, 'Uuid', None)
        return (p.eval() if p is not None else '') or self.ownerComp.path

    def _identity(self):
        """This component's id in the sidecar folder's manifest (Uuid, About page): made once."""
        p = getattr(self.ownerComp.par, 'Uuid', None)
        if p is not None and not p.eval():
            p.val = hashlib.sha1(('%s %r %d' % (self.ownerComp.path, time.time(), id(self))).encode()).hexdigest()[:16]

    def NewIdentity(self):
        """From on_create (this component was made or copied): a copy of a component already in the project gets its
        own id, so the two do not take each other's sidecars."""
        p = getattr(self.ownerComp.par, 'Uuid', None)
        if p is None:
            return
        mine = p.eval()
        twins = [o for o in op('/').findChildren(parName='Uuid') if o != self.ownerComp
                 and getattr(o.par, 'Uuid', None) is not None and o.par.Uuid.eval() == mine]
        if not mine or twins:
            p.val = ''
            self._identity()

    def _manifest_path(self):
        d = self._sidecar_dir()
        return os.path.join(d, '_index.json') if d else None

    def _read_manifest(self):
        path = self._manifest_path()
        try:
            with open(path, encoding='utf-8') as f:
                m = json.load(f)
            return m if isinstance(m, dict) and isinstance(m.get('components'), dict) else {'components': {}}
        except (OSError, TypeError, ValueError):
            return {'components': {}}

    def _manifest(self, add=None, remove=None):
        """Write this component's entry: the scenes it holds, a tombstone per removal. Never raises."""
        path = self._manifest_path()
        if not path:
            return
        try:
            m = self._read_manifest()
            e = m['components'].setdefault(self._uuid(), {})
            e['path'] = self.ownerComp.path
            held = set(self._rows) | ({add} if add else set())
            e['scenes'] = sorted(held - ({remove} if remove else set()))
            dead = e.setdefault('removed', {})
            if remove:
                dead[remove] = _stamp()
            if add:
                dead.pop(add, None)
            os.makedirs(os.path.dirname(path), exist_ok=True)
            tmp = path + '.tmp'
            with open(tmp, 'w', encoding='utf-8', newline='\n') as f:
                json.dump(m, f, indent=1, sort_keys=True)
            os.replace(tmp, path)
        except (OSError, TypeError, ValueError) as e:
            print('Strukture Timeline: the sidecar manifest was not written: %s' % e)

    def Status(self):
        """TdStatus: what StruKture's panel shows."""
        P, t, live = self.ownerComp.par, self._t, self._live
        st = self.SceneTime.peekVal
        thumbs = self._thumb_files()
        nxt, to_next = self.NextId.peekVal, self.ToNext.peekVal
        return {
            'ok': True, 'protocol': self.tl.PROTOCOL, 'component': 'Strukture Timeline ' + VERSION, 'td': app.build,
            'project': project.name, 'projectSaved': self._project_saved(),
            'name': P.Name.eval() or self.ownerComp.name, 'rate': self._srate,
            'showRate': P.Showrate.eval(), 'cookRate': float(project.cookRate),
            'clock': {'source': self._src or P.Clocksource.eval(), 'state': self._state,
                      'held': self._src in self.tl.EXTERNAL and self._hold_established(),
                      'tc': self.TcText.peekVal or None, 'fps': self._sel_label(), 'seconds': t,
                      'dropouts': self._clock.dropouts, 'glitches': self._clock.glitches,
                      'jumps': self._clock.jumps,
                      'latencyMs': round(self._clock.latency * 1000.0, 3),
                      'playing': self._src == 'internal' and self._show.playing,
                      'droppedFrames': self._drops.total,
                      'droppedLastMinute': self._drops.last_minute(absTime.seconds)},
            'active': {'id': live, 'time': st} if live else None,
            'preview': ({'id': self._pv['id'], 'time': self._pv['at'], 'playing': self._pv['play']}
                        if self._pv is not None else None),
            'next': {'id': nxt, 'in': to_next} if nxt else None,
            'scenes': self._summaries(thumbs),
            'overridden': [{'channel': b.cid, 'op': b.path, 'par': b.name} for b in self._binds
                           if b.state == 'overridden'],
            'setlist': self.tl.setlist_status(self._setlist['songs']),
            'sceneOverlaps': [dict(x, contains=list(x['contains'])) for x in self._overlaps],
            'gpu': self._gpu_status(),
            'output': self.OutputFormat(),
            'status': self._status or '',
        }

    def _summaries(self, thumbs):
        """Every held scene, and every bake still being built (as it will be once swapped), in set-list order."""
        out = {sid: self._summary(sid, thumbs) for sid in self._rows}
        for sid, v in self._pending.items():
            sc = v['scene']
            out[sid] = {'id': sid, 'name': sc['name'], 'order': sc['order'], 'startTc': sc['startTc'],
                        'startSec': sc['startSec'], 'length': sc['length'], 'rate': sc['rate'],
                        'sceneComp': sc['sceneComp'], 'target': sc['target'], 'bakeVersion': sc['bakeVersion'],
                        'bakedAt': sc['bakedAt'], 'baker': sc['baker'], 'worstError': sc['worstError'],
                        'channels': len(v['channels']), 'keys': sum(len(c['keys']) for c in v['channels']),
                        'thumb': self._has_thumb(sid, thumbs), 'thumbAt': sc['thumbAt'], 'editedInTd': False,
                        'missing': [],
                        'bindingsOutside': self.tl.outside_paths(sc['sceneComp'], [c['op'] for c in v['channels']])}
        return sorted(out.values(), key=lambda r: (r['order'], r['id']))

    def _summary(self, sid, thumbs=None):
        r = self._rows[sid]
        thumbs = self._thumb_files() if thumbs is None else thumbs
        return {'id': sid, 'name': r['name'], 'order': r['order'], 'startTc': r['start_tc'],
                'startSec': r['start_sec'], 'length': r['length'], 'rate': r['rate'], 'sceneComp': r['scene_comp'],
                'target': r['target'] or None, 'bakeVersion': r['bake_version'], 'bakedAt': r['baked_at'],
                'baker': r['baker'], 'worstError': r['worst_error'], 'channels': r['channels'], 'keys': r['keys'],
                'thumb': self._has_thumb(sid, thumbs), 'thumbAt': r['thumb_at'], 'editedInTd': sid in self._edited,
                'missing': [cid for cid, _ in self._missing.get(sid, [])],
                'bindingsOutside': self.BindingsOutside(sid)}

    # ---- the link: inspect, scene COMPs, preview, thumbnails ----

    def Inspect(self, path, all_pars=False):
        """TdInspect: a COMP's custom parameters, or (all_pars, or not a COMP) every numeric, toggle and menu
        parameter; and its child COMPs."""
        path = self.tl.op_path(path)
        o = op(path)
        if o is None:
            raise self.tl.PayloadError('NOT_FOUND', 'there is no operator %s' % path)
        pars = o.customPars if o.isCOMP and not all_pars else \
            [p for p in o.pars() if p.isNumber or p.isToggle or p.isMenu]
        rows = []
        for p in pars:
            menu = p.isMenu
            rows.append(self.tl.td_par({
                'name': p.name, 'label': p.label, 'style': p.style, 'page': p.page.name if p.page else '',
                'min': p.min, 'max': p.max, 'normMin': p.normMin, 'normMax': p.normMax, 'clampMin': p.clampMin,
                'clampMax': p.clampMax, 'mode': str(p.mode).split('.')[-1].lower(), 'isFloat': p.isFloat,
                'isInt': p.isInt, 'isToggle': p.isToggle, 'isMenu': menu, 'isPulse': p.isPulse,
                'isMomentary': p.isMomentary, 'readOnly': p.readOnly,
                'ownExport': p.mode == ParMode.EXPORT and getattr(p, 'exportOP', None) == self._out1,
                'menuNames': list(p.menuNames or ()) if menu else None,  # a Menu can have none (chanmask)
                'menuLabels': list(p.menuLabels or ()) if menu else None}))
        kids = sorted((c for c in o.children if c.isCOMP), key=lambda c: c.name) if o.isCOMP else []
        return {'ok': True, 'path': o.path, 'name': o.name, 'type': o.type, 'pars': rows,
                'children': [{'path': c.path, 'name': c.name, 'type': c.type} for c in kids]}

    def DefaultTemplate(self):
        """Default Template (SCENES): '2d', '3d' or 'custom'. A component built before it: 'custom' when a Template
        COMP or .tox is set, else '2d'."""
        P = self.ownerComp.par
        custom = P.Templatecomp.eval() is not None or bool((P.Templatetox.eval() or '').strip())
        v = self._opt(P, 'Defaulttemplate', 'custom' if custom else '2d')
        return v if v in self.tl.TEMPLATE_KINDS else '2d'

    def CustomTemplate(self):
        """The Custom template: ('comp', COMP), ('tox', path) or (None, None) when neither is set."""
        P = self.ownerComp.par
        tpl, tox = P.Templatecomp.eval(), (P.Templatetox.eval() or '').strip()
        if tpl is not None:
            return 'comp', tpl
        return ('tox', tox) if tox else (None, None)

    def Templates(self):
        """scene_templates (the built-in 2D and 3D scene templates: KINDS, describe, build), or None when this
        component holds none (built before them)."""
        d = self.ownerComp.op('scene_templates')
        try:
            return d.module if d is not None else None
        except Exception as e:  # noqa: BLE001 - a template module that does not load: 2D / 3D are refused, said
            print('Strukture Timeline: scene_templates did not load: %s: %s' % (type(e).__name__, e))
            return None

    def MakeSceneComp(self, name, template=True):
        """A new scene COMP under Scenes Root, named `name` made legal (op_name), with _2, _3 ... when taken, placed
        below the root's lowest child. template: '2d' / '3d' (built by scene_templates, following the project's
        resolution), 'custom' (a copy of Template COMP, else Template .tox loaded), True (Default Template) or False
        (an empty Base COMP)."""
        tl = self.tl
        root = self._scenes_root()
        kind = tl.template_kind(template, self.DefaultTemplate())
        src, tpl = self.CustomTemplate() if kind == 'custom' else (None, None)
        if src == 'comp' and (tpl == self.ownerComp or (root.path + '/').startswith(tpl.path + '/')):
            raise tl.PayloadError('REFUSED', 'Template COMP %s holds the Scenes Root; pick another template.' % tpl.path)
        if kind == 'custom' and src is None and self.ownerComp.op('scene_template') is None:
            raise tl.PayloadError('REFUSED', 'The Custom template is not set: set Template COMP or Template .tox '
                                             '(SETTINGS › SCENES), or make it 2D or 3D.')
        if src == 'tox' and not os.path.isfile(tpl):
            raise tl.PayloadError('REFUSED', 'Template .tox %s is not there.' % tpl)
        mod = self.Templates() if kind in ('2d', '3d') else None
        if kind in ('2d', '3d') and mod is None:
            raise tl.PayloadError('REFUSED', 'This component holds no scene templates: upgrade it (2D and 3D come '
                                             'with it).')
        n = self._free_name(root, tl.op_name(name))
        others = list(root.children)
        if kind is None:
            c = root.create(baseCOMP, n)
        elif kind in ('2d', '3d'):
            try:
                c = mod.build(kind, root, n, timeline=self.ownerComp)
            except Exception as e:  # noqa: BLE001 - what it made so far goes; the reason is said
                left = root.op(n)
                if left is not None:
                    left.destroy()
                raise tl.PayloadError('REFUSED', 'The %s scene template did not build: %s: %s' % (
                    kind.upper(), type(e).__name__, e))
        elif src == 'comp':
            c = root.copy(tpl, name=n)
        elif src == 'tox':
            c = root.loadTox(tpl)
            c.name = n
        else:  # a component from before the 2D / 3D templates: its built-in scene_template
            c = root.copy(self.ownerComp.op('scene_template'), name=n)
        if getattr(c.par, 'opshortcut', None) is not None and c.par.opshortcut.eval():
            c.par.opshortcut = ''  # a copy must not claim the template's global shortcut
        self._place_new(c, others)
        out = {'ok': True, 'path': c.path, 'template': kind or 'empty'}
        warnings = self._overlap_warnings(c.path)
        if warnings:
            out['warnings'] = warnings
        return out

    def GenerateScene(self, kind, name, sid=None, confirm=True):
        """GENERATE SCENE: a new scene COMP from template `kind` ('2d', '3d', 'custom') named `name` under Scenes Root
        and, with a song `sid`, its scene COMP (given here: StruKture takes it). A running show takes a second call
        within 2 s unless `confirm` is False. Returns {ok, path, template, song?, warnings?}."""
        tl = self.tl
        if kind not in tl.TEMPLATE_KINDS:
            return self._no("%s is not a template: '2d', '3d' or 'custom'." % kind)
        name = (name or '').strip() or 'scene'
        if sid is not None and self.Song(sid) is None and sid not in self._rows:
            return self._no('There is no song %s in the set list.' % sid)
        if confirm and not self._guard(('generate', kind, name, sid), 'GENERATE SCENE builds operators while the '
                                                                      'show runs: click again within 2 s.'):
            return {'ok': False, 'confirm': True}
        try:
            out = self.MakeSceneComp(name, kind)
        except tl.PayloadError as e:
            return self._no(e.message)
        if sid is not None:
            r = self.AssignScene(sid, out['path'])
            if not r.get('ok'):
                return r
            out['song'] = sid
            if sid in self._rows:
                self.SelectScene(sid)
                if not self._show_busy('grab thumbnails') and self._grab is None:
                    try:
                        self.GrabThumb(sid, self._thumb_at(sid))
                    except tl.PayloadError:
                        pass
        self.Note('%s made from the %s template%s.' % (out['path'], kind.upper(), (' for %s' % self._song_name(sid))
                                                         if sid is not None else ''), 5.0)
        return out

    def _scenes_root(self):
        root = self.ownerComp.par.Scenesroot.eval()
        if root is None or not root.isCOMP:
            raise self.tl.PayloadError('REFUSED', 'Set Scenes Root (SETTINGS › SCENES) to a COMP for new scene COMPs.')
        return root

    @staticmethod
    def _free_name(root, base):
        n, k = base, 2
        while root.op(n) is not None:
            n, k = '%s_%d' % (base, k), k + 1
        return n

    @staticmethod
    def _place_new(c, others):
        others = [o for o in others if o.valid and o != c]
        c.nodeX = min(o.nodeX for o in others) if others else 0
        c.nodeY = min(o.nodeY for o in others) - 150 if others else 0
        c.viewer = True

    # ---- the set list: every song, and the scene COMP each has ----

    def _setlist_name(self):
        """This component's set-list sidecar: _setlist_<its id>.json (two components in a project keep their own)."""
        return '_setlist_%s.json' % re.sub(r'[^A-Za-z0-9_-]', '_', self._uuid())[:64]

    def _setlist_path(self):
        d = self._sidecar_dir()
        return os.path.join(d, self._setlist_name()) if d else None

    def _read_setlist(self):
        """The set list the project holds (the setlist DAT): {writtenAt, songs}."""
        d = self.ownerComp.op('setlist')
        try:
            m = json.loads(d.text) if d is not None and d.text.strip() else {}
        except ValueError:
            m = {}
        return self._clean_setlist(m)

    @staticmethod
    def _clean_setlist(m):
        songs = m.get('songs') if isinstance(m, dict) and isinstance(m.get('songs'), list) else []
        songs = [x for x in songs if isinstance(x, dict) and isinstance(x.get('id'), str) and x['id']]
        stamp = m.get('writtenAt') if isinstance(m, dict) and isinstance(m.get('writtenAt'), str) else ''
        away = m.get('away') if isinstance(m, dict) and isinstance(m.get('away'), dict) else {}
        away = {k: x for k, x in away.items() if isinstance(x, dict) and x.get('id') == k}
        return {'writtenAt': stamp, 'songs': songs, 'away': away}

    def _load_setlist_sidecar(self, d):
        """On start: the set list's sidecar, when written after what the project holds."""
        try:
            with open(os.path.join(d, self._setlist_name()), encoding='utf-8') as f:
                m = self._clean_setlist(json.load(f))
        except (OSError, ValueError):
            return
        if m['writtenAt'] > self._setlist['writtenAt']:
            self._store_setlist(m['songs'], m['writtenAt'], write=False, away=m['away'])

    def _store_setlist(self, songs, stamp=None, write=True, away=None):
        """Keep the set list (and `away`: scene COMPs given here to songs of a set list not sent now; None keeps
        what is kept) in the setlist DAT and its sidecar."""
        if away is None:
            away = self._setlist.get('away') or {}
        self._setlist = {'writtenAt': stamp or _stamp(), 'songs': songs, 'away': away}
        text = json.dumps(self._setlist, separators=(',', ':'))
        d = self.ownerComp.op('setlist')
        if d is not None and d.text != text:
            d.text = text
        path = self._setlist_path() if write else None
        if path:
            try:
                os.makedirs(os.path.dirname(path), exist_ok=True)
                with open(path + '.tmp', 'w', encoding='utf-8', newline='\n') as f:
                    f.write(text)
                os.replace(path + '.tmp', path)
            except OSError as e:  # the project keeps it; the sidecar is only for a restart before a save
                print('Strukture Timeline: the set list sidecar was not written: %s' % e)
        if self._refresh_overlaps():
            self._refresh_status()
        self._rev += 1
        self.ScenesRev.val = self._rev
        self._drev += 1

    def SetSetlist(self, songs):
        """From StruKture (POST setlist, validate_setlist): every song of its set list, with its scene COMP. A COMP
        given here stands until StruKture takes it (status.setlist) or gives the song another (tl_core.merge_setlist).
        One given to a song this set list lacks (another StruKture project is open) is kept aside until it comes
        back (tl_core.setlist_away)."""
        held = dict(self._setlist.get('away') or {})
        held.update({x['id']: x for x in self._setlist['songs']})
        self._store_setlist(self.tl.merge_setlist(songs, held, _stamp()), away=self.tl.setlist_away(songs, held))
        return {'ok': True}

    def Song(self, sid):
        return next((x for x in self._setlist['songs'] if x['id'] == sid), None)

    def SongRows(self):
        """What the display lists, in set-list order: every song StruKture sent (with its scene, if baked), then any
        scene held that is not on it. [(id, song entry or None, scene row or None)]."""
        out, seen = [], set()
        for x in sorted(self._setlist['songs'], key=lambda e: (e.get('order', 0), e['id'])):
            out.append((x['id'], x, self._rows.get(x['id'])))
            seen.add(x['id'])
        for sid in sorted(self._rows, key=lambda k: (self._rows[k]['order'], k)):
            if sid not in seen:
                out.append((sid, None, self._rows[sid]))
        return out

    def _guard_comp(self, sid, path, how):
        """A song's baked scene changing its COMP while the show runs takes a second ask within 2 s (it changes what
        cooks and plays on stage). True: go ahead."""
        if sid not in self._rows or self._rows[sid]['scene_comp'] == path:
            return True
        return self._guard(('comp', sid, path), 'The show runs: %s again within 2 s to give %s the scene COMP %s '
                           '(what plays on stage changes).' % (how, self._song_name(sid), path))

    def AssignScene(self, sid, path, by='td', guard=False):
        """Song `sid`'s scene COMP is `path` (given here: StruKture takes it from status.setlist, and its next bake
        uses it). A scene already baked follows at once. guard (the display's picks): while the show runs, a baked
        song's COMP changes on a second ask within 2 s ({'ok': False, 'confirm': True} the first time)."""
        song = self.Song(sid)
        o = op(path) if path else None
        own = self.ownerComp
        if o is None or not o.isCOMP or o == own or (own.path + '/').startswith(o.path + '/') or \
                o.path.startswith(own.path + '/'):
            return self._no('%s cannot be a scene COMP (pick a COMP outside this component).' % (path or 'Nothing'))
        if song is None and sid not in self._rows:
            return self._no('There is no song %s in the set list.' % sid)
        if guard and not self._guard_comp(sid, o.path, 'pick it'):
            return {'ok': False, 'confirm': True}
        if song is not None:
            song.update(sceneComp=o.path, assignedBy=by, assignedAt=_stamp())
            self._store_setlist(self._setlist['songs'])
        if sid in self._rows and self._rows[sid]['scene_comp'] != o.path:
            self.SetSceneComp(sid, o.path)
        name = (song or {}).get('name') or (self._rows.get(sid) or {}).get('name') or sid
        self.Note('%s: scene COMP %s (StruKture takes it on its next look).' % (name, o.path), 4.0)
        return {'ok': True, 'path': o.path}

    def NewScene(self, sid):
        """+ NEW: a copy of the Scene Template in Scenes Root, named after the song, as its scene COMP."""
        song = self.Song(sid)
        name = (song or {}).get('name') or (self._rows.get(sid) or {}).get('name') or sid
        r = self.MakeSceneComp(name)
        return self.AssignScene(sid, r['path'])

    def LoadTox(self, path, sid, mode=None):
        """A .tox becomes song `sid`'s scene COMP: loaded into Scenes Root, named after the song. That name taken:
        mode None asks ({'ok': False, 'ask': name}), 'replace' puts it in place of the COMP there (which goes),
        'keep' names it _2, _3 ..."""
        tl = self.tl
        root = self._scenes_root()
        if not path or not path.lower().endswith('.tox') or not os.path.isfile(path):
            return self._no('%s is not a .tox file.' % path)
        song = self.Song(sid)
        name = (song or {}).get('name') or (self._rows.get(sid) or {}).get('name') or sid
        base = tl.op_name(name)
        old = root.op(base)
        others = list(root.children)
        x = y = None
        if old is not None:
            if mode is None:
                return {'ok': False, 'ask': base}
            if mode == 'replace':
                own = self.ownerComp
                if old == own or (own.path + '/').startswith(old.path + '/'):
                    return self._no('%s holds this component: it cannot be replaced.' % old.path)
                x, y = old.nodeX, old.nodeY
                old.destroy()
        c = root.loadTox(path)
        c.name = self._free_name(root, base) if c.name != base else base
        if x is not None:
            c.nodeX, c.nodeY, c.viewer = x, y, True
        else:
            self._place_new(c, others)
        out = self.AssignScene(sid, c.path)
        if x is not None:  # REPLACE: another operator at the same path; a live scene drives it from now on
            self._resolve_comps()
            for s in [s for s, p in self._comp_paths.items() if p == c.path]:
                self._missing[s] = self._check_missing(s)
            if self._live is not None and (self._comp_paths.get(self._live) == c.path or any(
                    b.path == c.path or b.path.startswith(c.path + '/') for b in self._binds)):
                self._reactivate = True  # its bindings resolve afresh on the next Tick, on the new operators
            self._cooking = None  # the new COMP's cooking set as the old one's was
            self._force = max(self._force, 1)
        return out

    # ---- drops on the display's song rows ----

    @staticmethod
    def _tox_of(item):
        try:
            if isinstance(item, tdu.FileInfo) or isinstance(item, str):
                path = str(item)
                return path if path.lower().endswith('.tox') else None
        except Exception:  # noqa: BLE001
            pass
        return None

    def DropAccept(self, item):
        """A COMP from a network (not this component or inside it) or a .tox file."""
        own = self.ownerComp
        if isinstance(item, OP):
            return item.isCOMP and item != own and not item.path.startswith(own.path + '/') and \
                not (own.path + '/').startswith(item.path + '/')
        return self._tox_of(item) is not None

    def DropOnSong(self, sid, item):
        """A COMP or a .tox dropped on song `sid`'s row. While the show runs: a COMP that changes a baked song's
        scene COMP, or a .tox loaded at once (loading pauses TouchDesigner a moment), takes a second drop within 2 s;
        a .tox whose name is taken asks REPLACE / KEEP BOTH first (that answer is guarded)."""
        if isinstance(item, OP):
            if not self._guard_comp(sid, item.path, 'drop it'):
                return {'ok': False, 'confirm': True}
            return self.AssignScene(sid, item.path)
        path = self._tox_of(item)
        song = self.Song(sid)
        base = self.tl.op_name((song or {}).get('name') or (self._rows.get(sid) or {}).get('name') or sid)
        try:
            taken = self._scenes_root().op(base) is not None
        except Exception:  # noqa: BLE001 - LoadTox says what is wrong with Scenes Root
            taken = False
        if not taken and not self._guard(('drop', sid, path), 'The show runs: drop it again within 2 s to load %s '
                                         'for %s (loading pauses TouchDesigner a moment).' % (
                                             os.path.basename(path or ''), self._song_name(sid))):
            return {'ok': False, 'confirm': True}
        r = self.LoadTox(path, sid)
        if r.get('ask'):
            self._ask = {'id': sid, 'path': path, 'name': r['ask']}
            self._drev += 1
        return r

    def AnswerAsk(self, choice):
        """REPLACE / KEEP BOTH / CANCEL for a dropped .tox whose name was taken. While the show runs, REPLACE and
        KEEP BOTH take a second click within 2 s (the ask stays open meanwhile)."""
        a = self._ask
        if a is None or choice not in ('replace', 'keep'):
            self._ask = None
            self._drev += 1
            return {'ok': True}
        label = 'REPLACE' if choice == 'replace' else 'KEEP BOTH'
        if not self._guard(('ask', choice, a['id'], a['path']),
                           'The show runs: click %s again within 2 s (loading a .tox pauses TouchDesigner a moment%s).'
                           % (label, '; the scene COMP there goes, playing or not' if choice == 'replace' else '')):
            self._drev += 1
            return {'ok': False, 'confirm': True}
        self._ask = None
        self._drev += 1
        return self.LoadTox(a['path'], a['id'], choice)

    # ---- ADD SCENES FROM FOLDER ----

    FOLDER_TITLE = 'Folder of scene .tox files'
    FOLDER_BUSY = 'Stop the show to pick a folder: the folder dialog pauses TouchDesigner while it is open.'

    @staticmethod
    def _choose_folder(title, start):
        """TouchDesigner's folder dialog (a check puts a stand-in here): the folder picked, or None (Cancel)."""
        return ui.chooseFolder(title=title, start=start)

    def _show_moving(self):
        """The show plays (its clock runs, LOCKED to running timecode, or TouchDesigner's timeline as the source):
        a modal dialog now would freeze the output."""
        return self._running() or self._show_busy('it') is not None

    def BrowseScenesFolder(self):
        """ADD SCENES FROM FOLDER (the set list, SETTINGS › SCENES) and BROWSE: pick the folder of scene .tox files in
        a folder dialog (starting at Scenes Folder, else the project's folder), every time, so another can be picked;
        OK sets Scenes Folder and opens the review of which song each file becomes (ScanFolder); Cancel changes
        nothing. While the show plays no dialog opens (it pauses TouchDesigner, freezing the output): a Note says so,
        and a folder typed in SCENES FOLDER still works (reviewed as typed)."""
        cur = (self.ownerComp.par.Scenesfolder.eval() or '').strip()
        if self._show_moving():
            if cur and os.path.isdir(cur):
                r = self.ScanFolder(cur)
                if r.get('ok'):
                    self.Note('The show runs, so no folder dialog (it pauses TouchDesigner): SCENES FOLDER as typed.')
                return dict(r, dialog=False)
            return dict(self._no(self.FOLDER_BUSY), dialog=False)
        start = cur if cur and os.path.isdir(cur) else project.folder
        picked = self._choose_folder(title=self.FOLDER_TITLE, start=start)
        if not picked:
            return {'ok': True, 'cancelled': True}
        picked = str(picked)
        self.ownerComp.par.Scenesfolder = picked
        return self.ScanFolder(picked)

    @staticmethod
    def FolderOf(item):
        """A dropped item's folder path (a folder dragged from Explorer), else None."""
        try:
            if isinstance(item, (tdu.FileInfo, str)):
                path = str(item)
                return path if path and os.path.isdir(path) else None
        except Exception:  # noqa: BLE001
            pass
        return None

    def DropFolder(self, item):
        """A folder dropped on the display: it becomes Scenes Folder, and its .tox files are matched to the songs for
        review (ScanFolder). A .tox dropped on a song's row loads as that song's scene (DropOnSong)."""
        path = self.FolderOf(item)
        if path is None:
            return self._no('Drop a folder of .tox files (or a .tox on a song\'s row).')
        self.ownerComp.par.Scenesfolder = path
        return self.ScanFolder(path)

    def ScanFolder(self, folder=None):
        """Every .tox in `folder` (else Scenes Folder) matched to a song by name (tl_core.match_names), for review
        before APPLY."""
        folder = (folder if folder is not None else self.ownerComp.par.Scenesfolder.eval() or '').strip()
        if not folder or not os.path.isdir(folder):
            return self._no('Pick the folder of .tox files: ADD SCENES FROM FOLDER, or BROWSE in SETTINGS › SCENES.'
                            if not folder else 'There is no folder %s.' % folder)
        songs = [(x['id'], x.get('name') or x['id']) for x in self._setlist['songs']]
        if not songs:
            return self._no('No set list yet: StruKture sends it when it connects.')
        files = sorted((f for f in os.listdir(folder) if f.lower().endswith('.tox')), key=str.lower)
        if not files:
            return self._no('There is no .tox file in %s.' % folder)
        m = self.tl.match_names(files, songs)
        self._review = {'folder': folder, 'files': files, 'pick': {f: sid for f, sid, _ in m['pairs']},
                        'match': {f: sid for f, sid, _ in m['pairs']}, 'score': {f: sc for f, _, sc in m['pairs']},
                        'mode': 'keep'}
        self._drev += 1
        return {'ok': True, 'files': len(files), 'matched': len(m['pairs'])}

    def ReviewPick(self, fn, sid):
        """In the review: file `fn` loads as song `sid`'s scene (None: not loaded); a song takes one file."""
        r = self._review
        if r is None or fn not in r['files']:
            return {'ok': False}
        if sid is None:
            r['pick'].pop(fn, None)
        else:
            for f in [f for f, s in r['pick'].items() if s == sid and f != fn]:
                del r['pick'][f]
            r['pick'][fn] = sid
        self._drev += 1
        return {'ok': True}

    def ReviewMode(self, mode):
        if self._review is not None and mode in ('keep', 'replace'):
            self._review['mode'] = mode
            self._drev += 1

    def CloseReview(self):
        self._review = None
        self._drev += 1

    def ApplyReview(self):
        """APPLY: load each picked file as its song's scene COMP (a running show: a second click within 2 s)."""
        r = self._review
        if not r or not r['pick']:
            return self._no('Nothing to load: pick a song for a file.')
        n = len(r['pick'])
        if not self._guard('review', 'The show clock runs: click APPLY again within 2 s to load %d scene%s.'
                           % (n, '' if n == 1 else 's')):
            return {'ok': False, 'confirm': True}
        done, errs = [], []
        for fn, sid in sorted(r['pick'].items(), key=lambda kv: kv[0].lower()):
            try:
                out = self.LoadTox(os.path.join(r['folder'], fn), sid, r['mode'])
                (done if out.get('ok') else errs).append(fn if out.get('ok') else '%s: %s' % (fn, out.get('error')))
            except Exception as e:  # noqa: BLE001 - one bad file does not stop the others
                errs.append('%s: %s' % (fn, e))
        for e in errs:
            print('Strukture Timeline: ADD SCENES FROM FOLDER: %s' % e)
        self._review = None
        self.Note('%d scene%s loaded from the folder%s.' % (len(done), '' if len(done) == 1 else 's',
                                                           '; %d failed (the textport says why)' % len(errs)
                                                           if errs else ''), 6.0)
        return {'ok': not errs, 'loaded': done, 'errors': errs}

    def _hold_established(self):
        """The clock has been held (a reading that stopped: StruKture stopped under HOLD) for HOLD_TICKS Ticks and
        HOLD_S seconds."""
        return (self._clock.held and self._held_ticks >= HOLD_TICKS
                and self._wall - self._held_since >= HOLD_S)

    def _tc_running(self):
        """Show timecode runs, for thumbnails and previews: Clock Source timecode, Art-Net or CHOP seconds and the
        clock FREEWHEEL, or LOCKED without an established hold, or not read yet since Clock Source was set to it.
        Not running: an established hold, LOST (no timecode), the internal clock, TouchDesigner's timeline."""
        src = self.ownerComp.par.Clocksource.eval()
        if src not in self.tl.EXTERNAL:
            return False
        if self._src != src:
            return True  # set to it, no Tick on it yet: it may well run
        return self._state == 'FREEWHEEL' or (self._state == 'LOCKED' and not self._hold_established())

    def _show_busy(self, what):
        """Why `what` (a preview, a thumbnail) must wait, or None: show timecode runs, or the show clock plays."""
        if self._tc_running():
            return 'Show timecode is running (%s); %s when it stops.' % (self._state, what)
        src = self.ownerComp.par.Clocksource.eval()
        if src == 'internal' and self._show.playing:
            return 'The internal show clock is playing; %s when it stops.' % what
        if src == 'project' and self._test_project_time is None and self.ownerComp.time.play:
            return "TouchDesigner's timeline is playing; %s when it stops." % what
        return None

    def _running(self):
        """The show clock runs: a change of source, port or scenes would be seen (tl_core.show_running)."""
        return self.tl.show_running(self._src, self._state, self._clock.held, self._show.playing)

    def _guard(self, key, sentence):
        """True when a change that would disturb the show may go ahead: the show clock is not running, or this is
        the second ask with the same key within 2 s. The first ask puts `sentence` in Status and returns False."""
        if not self._running() or self._confirm.ask(key, absTime.seconds):
            return True
        self.Note(sentence, 2.5)
        return False

    def Note(self, sentence, seconds=6.0):
        """Show a passing sentence in Status (and on the display's status line) for `seconds`."""
        self._note, self._note_until = sentence, absTime.seconds + float(seconds)
        self._refresh_status()

    def _no(self, sentence):
        """A refused display / script action: said in Status, answered with ok False."""
        self.Note(sentence)
        return {'ok': False, 'error': sentence}

    def Preview(self, sid, at=0.0, play=False):
        """Play scene `sid` on its own time from `at` seconds (running when `play`), apart from the show clock,
        which keeps reading its source; None ends the preview. Refused while show timecode runs (_tc_running) or
        the internal show clock plays. A preview started while timecode, Art-Net or CHOP seconds is held or lost
        ends by itself once the clock follows a reading that moved (_watch_preview)."""
        tl = self.tl
        if self._grab is not None:
            raise tl.PayloadError('BUSY', 'a thumbnail is being made; try again in a moment')
        if sid is None:
            return self.EndPreview()
        why = self._show_busy('preview')
        if why:
            raise tl.PayloadError('REFUSED', why)
        self._flush(sid)
        if sid not in self._rows:
            raise tl.PayloadError('NOT_FOUND', 'TouchDesigner holds no scene %s' % sid)
        watch = self._src in tl.EXTERNAL
        self._pv = {'id': sid, 'at': max(0.0, float(at)), 'play': bool(play), 'watch': watch,
                    'tc': self._clock.reading if watch and self._state == 'LOCKED' else None}
        if self._note == PREVIEW_ENDED:
            self._note = ''
        self._force, self._drev = max(self._force, 1), self._drev + 1
        self._refresh_status()
        return {'ok': True}

    def EndPreview(self):
        """End a preview: the show clock drives again."""
        if self._grab is not None:
            raise self.tl.PayloadError('BUSY', 'a thumbnail is being made; try again in a moment')
        if self._pv is not None:
            self._pv = None
            self._force, self._drev = max(self._force, 1), self._drev + 1
            self._refresh_status()
        return {'ok': True}

    def _watch_preview(self):
        """A preview from held or lost timecode, once a frame: when the clock follows a reading that moved
        (StruKture plays) the preview ends and Status says so. A reading that appears (from none) is where it starts
        from; one that appears and stands still does not end it."""
        pv = self._pv
        reading = self._clock.reading if self._state == 'LOCKED' else None  # none while lost or freewheeling
        if reading is None or reading == pv['tc']:
            return
        if pv['tc'] is None:
            pv['tc'] = reading
            return
        self._pv = None
        self._force, self._drev = max(self._force, 1), self._drev + 1
        self.Note(PREVIEW_ENDED, NOTE_S)

    def GrabThumb(self, sid, at):
        """Preview `sid` at `at` seconds and, THUMB_FRAMES frames later, save its picture (the scene COMP's first
        Out TOP, else Output TOP) at 320x180 to <sidecar>/thumbs/<safe id>.jpg, then put the preview (or none) back.
        Refused while show timecode runs or the internal show clock plays, whatever the scene."""
        tl = self.tl
        self._flush(sid)
        if sid not in self._rows:
            raise tl.PayloadError('NOT_FOUND', 'TouchDesigner holds no scene %s' % sid)
        name = self._rows[sid]['name'] or sid
        if self._grab is not None:
            raise tl.PayloadError('BUSY', 'a thumbnail is being made; try again in a moment')
        why = self._show_busy('grab thumbnails')
        if why:
            raise tl.PayloadError('REFUSED', why)
        if any(b.state == 'overridden' for b in self._binds):
            raise tl.PayloadError('REFUSED', 'Parameters are set by hand (overridden): BACK TO TIMELINE first, so the '
                                             'thumbnail shows the scene as it plays.')
        if self._thumb_fit is None or self._thumb_src is None:
            raise tl.PayloadError('REFUSED', 'This component was built before thumbnails; build it again.')
        if not self._thumbs_dir():
            raise tl.PayloadError('REFUSED', 'Save the project first: thumbnails are kept beside it.')
        src = self._thumb_source(sid)
        if src is None:
            raise tl.PayloadError('REFUSED', '%s has no picture: give its scene COMP an Out TOP, or set Output TOP '
                                             '(Scenes page).' % name)
        self._thumb_errs.pop(sid, None)
        was = self._pv
        self._grab = {'id': sid, 'at': float(at), 'tries': 0, 'was': was}
        try:
            self._thumb_src.par.top = src.path
            self._pv = {'id': sid, 'at': float(at), 'play': False, 'watch': False, 'tc': None}
            self._cooking = None  # its scene COMP cooks (no unload) until the still is saved: _set_cooking
            self._force, self._drev = max(self._force, 1), self._drev + 1
            run('args[0].ext.Timeline._finish_thumb()', self.ownerComp, delayFrames=THUMB_FRAMES,
                fromOP=self.ownerComp)
        except Exception:  # nothing may be left half-grabbing: the preview (or none) comes back
            self._grab, self._pv = None, was
            self._thumb_src.par.top = ''
            raise
        return {'ok': True, 'pending': True}

    def _thumb_at(self, sid):
        """Where a thumbnail of `sid` is taken from the display: its last thumbnail's time, else 25% in."""
        r = self._rows.get(sid) if sid else None
        if r is None:
            return 0.0
        if r['thumb_at'] is not None:
            return r['thumb_at']
        return round(0.25 * (r['length'] or 8.0), 3)

    def _thumb_source(self, sid):
        c = self._comp(sid)
        if c is not None and c.valid:
            for conn in c.outputConnectors:
                o = conn.outOP
                if o is not None and o.isTOP:
                    return o
        o = self.ownerComp.par.Outputtop.eval()
        return o if o is not None and o.valid and o.isTOP else None

    def _finish_thumb(self):
        """THUMB_FRAMES frames after GrabThumb (run()): the scene shows time `at`; save, then put the preview back.
        Should the preview not show yet, it waits a frame more (at most 30)."""
        g = self._grab
        if g is None:
            return
        sid = g['id']
        held = sid in self._rows
        pv = self._pv
        ready = (held and self._live == sid and pv is not None and pv['id'] == sid
                 and self.SceneTime.peekVal == self.tl.scene_frame(g['at'], self._srate))
        if held and not ready and g['tries'] < 30:
            g['tries'] += 1
            run('args[0].ext.Timeline._finish_thumb()', self.ownerComp, delayFrames=1, fromOP=self.ownerComp)
            return
        self._grab = None
        err = None
        try:
            if not held:
                pass  # removed meanwhile: nothing to keep
            elif not ready:
                err = 'its preview did not start'
            else:
                path = self._thumb_path(sid)
                os.makedirs(os.path.dirname(path), exist_ok=True)
                tmp = path[:-len('.jpg')] + '.tmp.jpg'
                self._thumb_fit.save(tmp)  # pulls a fresh cook of the scene at `at`
                os.replace(tmp, path)
        except Exception as e:  # noqa: BLE001 - a failed still must not leave the scene previewing
            err = '%s' % (getattr(e, 'strerror', None) or e)
        finally:
            self._pv = g['was']
            self._cooking = None  # its scene COMP may go off screen (and unload) from now on
            self._force, self._drev = max(self._force, 1), self._drev + 1
            if self._thumb_src is not None:
                self._thumb_src.par.top = ''  # nothing pulls the scene at rest
        if err:
            self._thumb_errs[sid] = 'The thumbnail of %s could not be made (%s); grab it again.' % (
                self._rows[sid]['name'] or sid, err)
        elif held:
            stamp = _stamp()
            self._scenes[sid, 'thumb_at'] = _cell(g['at'])
            self._scenes[sid, 'written_at'] = stamp
            self._patch_sidecar(sid, {'thumbAt': g['at']}, stamp)
            self._reload()
        self._refresh_status()

    # ---- the show clock, the source, the display's controls (every one also a script's) ----

    def SetClockSource(self, src, confirm=True):
        """Clock Source: 'timecode' (LTC / MTC through Timecode OP), 'artnet', 'internal', 'project' or 'chop'.
        Leaving a source that runs (LOCKED and moving, or the internal clock playing) takes a second call within
        2 s (confirm False skips that, for a script that means it)."""
        if src not in self.tl.CLOCK_SOURCES:
            return self._no('Clock Source must be one of %s.' % ', '.join(self.tl.CLOCK_SOURCES))
        cur = self._src or self.ownerComp.par.Clocksource.eval()
        if src == cur:
            return {'ok': True}
        if confirm and not self._guard(('source', src), '%s drives the show: click %s again within 2 s to switch.'
                                       % (SOURCE_LABELS.get(cur, cur), SOURCE_LABELS[src])):
            return {'ok': False, 'confirm': True}
        self.ownerComp.par.Clocksource = src
        return {'ok': True}

    def Play(self):
        """Play the preview, or the internal show clock from where it stands."""
        if self._pv is not None:
            self._pv['play'] = True
        elif self._src != 'internal':
            return self._no('PLAY runs the internal show clock: switch the clock to INTERNAL first.')
        else:
            self._show.play()
            self._write_transport(True)
        self._force, self._drev = max(self._force, 1), self._drev + 1
        return {'ok': True}

    def Pause(self):
        """Pause the preview, or the internal show clock where it is."""
        if self._pv is not None:
            self._pv['play'] = False
        elif self._src == 'internal':
            self._show.pause()
            self._write_transport(True)
        self._force, self._drev = max(self._force, 1), self._drev + 1
        return {'ok': True}

    def Stop(self):
        """Stop: a preview goes back to its scene's start; the internal show clock to where PLAY started it."""
        if self._pv is not None:
            self._pv['play'], self._pv['at'] = False, 0.0
        elif self._src == 'internal':
            self._show.stop()
            self._write_transport(True)
        self._force, self._drev = max(self._force, 1), self._drev + 1
        return {'ok': True}

    def TogglePlay(self):
        """Space on the display: play / pause the preview or the internal show clock."""
        playing = self._pv['play'] if self._pv is not None else (self._src == 'internal' and self._show.playing)
        return self.Pause() if playing else self.Play()

    def Go(self, sid=None, confirm=True):
        """GO FROM SCENE: the internal show clock starts at `sid`'s Start TC (default: the selected scene) and plays
        on through the set list. From another clock source it switches to INTERNAL (a second call within 2 s while
        that source runs). A preview ends."""
        sid = sid or self._selected
        if sid not in self._rows:
            return self._no('Pick a scene in the set list, then GO.')
        if self._src != 'internal':
            if confirm and not self._guard(('go', sid), '%s drives the show: click GO again within 2 s to run the '
                                           'internal clock from %s.' % (SOURCE_LABELS.get(self._src, self._src),
                                                                        self._rows[sid]['name'] or sid)):
                return {'ok': False, 'confirm': True}
            self.ownerComp.par.Clocksource = 'internal'
        if self._pv is not None and self._grab is None:
            self._pv = None
        self._show.go(self._rows[sid]['start_sec'])
        self._write_transport(True)
        self._force, self._drev = max(self._force, 1), self._drev + 1
        return {'ok': True}

    def SetLoop(self, on):
        """LOOP SCENE: the internal show clock plays the scene it is in again from its start at its end."""
        self._show.loop = bool(on)
        if bool(self.ownerComp.par.Loopscene.eval()) != bool(on):
            self.ownerComp.par.Loopscene = bool(on)
        self._drev += 1
        return {'ok': True}

    def Locate(self, t):
        """Put the internal show clock at show second `t` (it keeps playing if it played)."""
        if self._src != 'internal':
            return self._no('Locate moves the internal show clock: switch the clock to INTERNAL first.')
        self._show.locate(t)
        self._write_transport(True)
        self._force, self._drev = max(self._force, 1), self._drev + 1
        return {'ok': True}

    def Scrub(self, t):
        """The show strip: show second `t`. A preview moves inside its scene; the internal show clock goes there;
        refused while timecode (or TouchDesigner's timeline) drives."""
        why = self.tl.scrub_refusal(self._src, self._pv is not None)
        if why:
            return self._no(why)
        pv = self._pv
        if pv is not None:
            r = self._rows.get(pv['id'])
            if r is None:
                return {'ok': False}
            pv['at'] = min(max(0.0, float(t) - r['start_sec']), r['length'] if r['length'] else math.inf)
            self._force, self._drev = max(self._force, 1), self._drev + 1
            return {'ok': True}
        return self.Locate(t)

    def SelectScene(self, sid):
        """The scene the display shows details of, and GO / PREVIEW / GRAB THUMB act on (Scene); None clears it."""
        sid = sid if sid in self._rows else None
        self._selected = sid
        if self.ownerComp.par.Scene.eval() != (sid or ''):
            self.ownerComp.par.Scene = sid or ''
        self._drev += 1
        return {'ok': True, 'id': sid}

    def OverridePar(self, channel, value):
        """Take a live channel by hand: its parameter is set to `value` and is OVERRIDDEN (as when changed in
        TouchDesigner) until Back to Timeline gives it back."""
        if self._mode != 'write':
            return self._no('Write Mode is export: exported parameters are not set by hand.')
        i = next((k for k, b in enumerate(self._binds) if b.cid == channel), None)
        if i is None:
            return self._no('The live scene has no channel %s.' % channel)
        b = self._binds[i]
        if b.state in ('missing', 'refused') or b.par is None:
            return self._no('%s.%s is not driven: it cannot be taken by hand.' % (b.path.rsplit('/', 1)[-1], b.name))
        self._glides.pop(i, None)
        p = b.par
        try:
            if b.kind == 'menu':
                p.menuIndex = max(0, min(b.top, int(round(float(value)))))
            elif b.kind == 'toggle':
                p.val = bool(float(value) >= 0.5)
            elif b.kind == 'int':
                p.val = int(round(float(value)))
            else:
                p.val = float(value)
        except Exception as e:  # noqa: BLE001 - its operator went away
            return self._no('%s could not be set: %s' % (b.name, e))
        if b.state != 'overridden':
            self._override(i)
        else:
            self._chans_modified()
        return {'ok': True}

    def HomeOp(self, path):
        """Select an operator and home the first open network editor on it (nothing when none is open)."""
        o = op(path)
        if o is None:
            return self._no('There is no operator %s.' % path)
        for pane in ui.panes:
            if pane.type == PaneType.NETWORKEDITOR:
                pane.owner = o.parent()
                o.current = True
                o.selected = True
                pane.homeSelected(zoom=False)
                return {'ok': True, 'pane': pane.name}
        return {'ok': False, 'error': 'no network editor is open'}

    def SetLatency(self, ms, measured=False):
        """Latency (ms), 0-500: added to the timecode reading while it runs. `measured`: StruKture's MEASURE set it
        (the display says so). Returns Status()."""
        ms = min(500.0, max(0.0, float(ms)))
        P = self.ownerComp.par
        if float(P.Latency.eval()) != ms:
            P.Latency = ms
        self._clock.latency = ms / 1000.0
        if measured:
            self._latency_set = (ms, time.time())
        self._force, self._drev = max(self._force, 1), self._drev + 1
        return self.Status()

    def SetSetting(self, name, value, confirm=True):
        """Set one of the component's parameters (SETTABLE) the way the display does: menus by name, numbers
        clamped, operators by path ('' clears). A change that would disturb a running show (DISTURB) takes a second
        call within 2 s unless `confirm` is False."""
        P = self.ownerComp.par
        p = getattr(P, name, None) if name in SETTABLE else None
        if p is None:
            return self._no('%s is not a setting this component takes.' % name)
        if name == 'Clocksource':
            return self.SetClockSource(value, confirm)
        if name == 'Latency':
            self.SetLatency(value)
            return {'ok': True}
        try:
            if p.isMenu:
                value = str(value)
                if value not in p.menuNames:
                    return self._no('%s is one of %s.' % (p.label, ', '.join(p.menuNames)))
            elif p.isToggle:
                value = bool(value)
            elif p.isNumber:
                v = float(value)
                if p.clampMin:
                    v = max(v, p.min)
                if p.clampMax:
                    v = min(v, p.max)
                value = int(round(v)) if p.isInt else v
            elif p.isOP:
                value = '' if value in (None, '') else str(getattr(value, 'path', value))
                if value and op(value) is None:
                    return self._no('There is no operator %s.' % value)
            else:
                value = str(value)
        except (TypeError, ValueError):
            return self._no('%s: %r is not a value it takes.' % (p.label, value))
        cur = p.eval()
        if cur == value or (p.isOP and (cur.path if cur is not None else '') == value):
            return {'ok': True}
        if name in OUTPUT_PARS:
            why = ('%s changes the output: every TOP that follows it allocates again (a frame or more). Click again '
                   'within 2 s.' % p.label)
        else:
            why = '%s changes what drives the show: click again within 2 s.' % p.label
        if confirm and name in DISTURB and not self._guard(('set', name, str(value)), why):
            return {'ok': False, 'confirm': True}
        p.val = value
        return {'ok': True}

    def AudioDevices(self):
        """The audio input devices TouchDesigner lists: [(label, device name)]."""
        a = self.ownerComp.op('audio_devices')
        if a is None:
            return []
        return [(lab, n) for n, lab in zip(a.par.device.menuNames, a.par.device.menuLabels) if n != 'default']

    def CreateLtcInput(self, device, confirm=True):
        """+ CREATE LTC INPUT: an Audio Device In on `device` (a label or name from AudioDevices; mono, 0.05 s buffer:
        LTC through a shorter buffer reads garbled) into an LTC In, both inside this component, chosen as Timecode
        OP. Set Latency to match (StruKture's MEASURE does)."""
        devs = self.AudioDevices()
        name = next((n for lab, n in devs if device in (lab, n)), None)
        if name is None:
            return self._no('There is no audio input %s.' % device)
        if confirm and not self._guard(('ltc', name), 'Timecode drives the show: click again within 2 s to build a '
                                       'new LTC input.'):
            return {'ok': False, 'confirm': True}
        c = self.ownerComp
        a = c.op('ltc_audio_in') or c.create(audiodeviceinCHOP, 'ltc_audio_in')
        a.nodeX, a.nodeY, a.comment = 400, -250, 'LTC: the audio input (+ CREATE LTC INPUT)'
        a.par.device = name
        a.par.bufferlength, a.par.bufflenunit = 0.05, 'seconds'
        a.par.format = 'mono'
        a.par.active = True
        lt = c.op('ltc_in') or c.create(ltcinCHOP, 'ltc_in')
        lt.nodeX, lt.nodeY, lt.comment = 600, -250, 'LTC: decoded (+ CREATE LTC INPUT)'
        lt.inputConnectors[0].connect(a)
        c.par.Timecodeop = './ltc_in'
        if c.par.Clocksource.eval() != 'timecode':
            c.par.Clocksource = 'timecode'
        return {'ok': True, 'path': lt.path}

    def Candidates(self, kind, limit=500):
        """What a display picker lists: [(label, value)]. kind: 'timecode' (LTC In, MIDI In, Timecode CHOPs),
        'chop', 'chan' (Seconds CHOP's channels), 'comp', 'scenecomp' (COMPs under Scenes Root), 'top', 'dat',
        'audio', 'rate'."""
        own = self.ownerComp
        if kind == 'audio':
            return self.AudioDevices()
        if kind.startswith('menu:'):  # a menu parameter's entries (Resolution, Aspect)
            p = getattr(own.par, kind[5:], None)
            return list(zip(p.menuLabels, p.menuNames)) if p is not None and p.isMenu else []
        if kind == 'rate':
            p = own.par.Framerate
            return list(zip(p.menuLabels, p.menuNames))
        if kind == 'chan':
            o = own.par.Secondschop.eval()
            return [(c.name, c.name) for c in o.chans()][:limit] if o is not None and o.isCHOP else []
        types = {'timecode': (ltcinCHOP, midiinCHOP, timecodeCHOP), 'chop': (CHOP,), 'comp': (COMP,),
                 'scenecomp': (COMP,), 'top': (TOP,), 'dat': (DAT,)}.get(kind)
        if types is None:
            return []
        roots = [own.par.Scenesroot.eval()] if kind == 'scenecomp' else \
            [o for o in op('/').children if o.name not in ('ui', 'sys', 'local')]
        inside = own.path + '/'
        out = set()
        for r in roots:
            if r is None:
                continue
            for t in types:
                kw = {'maxDepth': 1} if kind == 'scenecomp' else {}
                for o in r.findChildren(type=t, **kw):
                    if o.path.startswith(inside) and o.name not in ('ltc_in', 'ltc_audio_in'):
                        continue
                    if o == own or (kind in ('comp', 'scenecomp') and inside.startswith(o.path + '/')):
                        continue
                    out.add((o.path, o.path))
                    if len(out) >= limit:
                        return sorted(out)
        return sorted(out)

    def SetSceneComp(self, sid, path, guard=False):
        """A scene's COMP (the one that cooks only near its scene, and gives its picture) without a new bake; the
        sidecar follows. The keys and bindings still come from StruKture (Status bindingsOutside names the bound
        operators left outside the new COMP). guard (the display): while the show runs, a second ask within 2 s."""
        self._flush(sid)
        if sid not in self._rows:
            return self._no('TouchDesigner holds no scene %s.' % sid)
        o = op(path) if path else None
        if o is None or not o.isCOMP:
            return self._no('%s is not a COMP.' % path)
        if guard and not self._guard_comp(sid, o.path, 'pick it'):
            return {'ok': False, 'confirm': True}
        stamp = _stamp()
        self._scenes[sid, 'scene_comp'] = o.path
        self._scenes[sid, 'written_at'] = stamp
        self._patch_sidecar(sid, {'sceneComp': o.path}, stamp)
        self._reload()
        self._refresh_status()
        return {'ok': True}

    def OpenFolder(self):
        """Show the sidecar folder (scenes and thumbnails beside the saved project) in the file browser."""
        d = self._sidecar_dir()
        if not d:
            return self._no(SAVE)
        os.makedirs(d, exist_ok=True)
        ui.viewFile(d)
        return {'ok': True, 'path': d}

    def OpenDisplay(self, fill=None):
        """Open the display in its window (Window Size fill: the whole monitor of Monitor; else a window)."""
        w, d = self.ownerComp.op('window'), self.ownerComp.op('display')
        if w is None:
            if d is not None:
                d.openViewer()
            return {'ok': True}
        if fill is not None:
            self.ownerComp.par.Windowsize = 'fill' if fill else 'window'
        self._window_settings()
        w.par.winopen.pulse()
        return {'ok': True}

    def CloseDisplay(self):
        w = self.ownerComp.op('window')
        if w is not None:
            w.par.winclose.pulse()
        return {'ok': True}

    def OpenProgramWindow(self, monitor=None):
        """A second window with just the program picture (the `program` TOP), filling monitor Program Monitor
        (for the projector)."""
        w = self.ownerComp.op('program_window')
        if w is None:
            return self._no('This component was built before the program window; build it again.')
        if monitor is not None:
            self.ownerComp.par.Programmonitor = int(monitor)
        self._window_settings()
        w.par.winopen.pulse()
        return {'ok': True}

    def CloseProgramWindow(self):
        w = self.ownerComp.op('program_window')
        if w is not None:
            w.par.winclose.pulse()
        return {'ok': True}

    def UsePerformWindow(self):
        """Perform mode (F1) opens this display: the project's Perform Window becomes `window`."""
        w = self.ownerComp.op('window')
        if w is None:
            return self._no('This component has no display window; build it again.')
        project.performWindowPath = w.path
        self._drev += 1
        return {'ok': True, 'path': w.path}

    def Perform(self, on=True):
        """Enter (or leave) Perform mode: the Perform Window shows alone, in front of every other window while it is
        this display (Always on Top), and the display's controls all work there."""
        self._window_settings()
        w = self.ownerComp.op('window')
        if w is not None and project.performWindowPath == w.path:
            w.par.alwaysontop = bool(on)
        ui.performMode = bool(on)
        return {'ok': True, 'perform': bool(ui.performMode)}

    @staticmethod
    def _place_window(w, monitor, fill):
        n = max(0, min(int(monitor), len(monitors) - 1)) if len(monitors) else 0
        for name, v in (('justifyoffsetto', 'specifydisplay'), ('display', n),
                        ('size', 'fill' if fill else 'automatic'), ('borders', not fill)):
            p = getattr(w.par, name, None)
            if p is not None and p.eval() != v:
                p.val = v

    def _window_settings(self):
        P = self.ownerComp.par
        w = self.ownerComp.op('window')
        if w is not None:
            self._place_window(w, P.Monitor.eval(), P.Windowsize.eval() == 'fill')
        pw = self.ownerComp.op('program_window')
        if pw is not None:
            self._place_window(pw, P.Programmonitor.eval(), True)

    def ThumbData(self, sid):
        """The saved still of `sid` as base64 JPEG; NOT_FOUND while there is none (or it is being made)."""
        tl = self.tl
        if sid not in self._rows:
            raise tl.PayloadError('NOT_FOUND', 'TouchDesigner holds no scene %s' % sid)
        name = self._rows[sid]['name'] or sid
        if self._grab is not None and self._grab['id'] == sid:
            raise tl.PayloadError('NOT_FOUND', 'the thumbnail of %s is still being made' % name)
        if sid in self._thumb_errs:
            raise tl.PayloadError('NOT_FOUND', self._thumb_errs[sid])
        path = self._thumb_path(sid)
        try:
            with open(path, 'rb') as f:
                data = f.read()
        except (OSError, TypeError):
            raise tl.PayloadError('NOT_FOUND', 'there is no thumbnail of %s yet' % name) from None
        return {'ok': True, 'id': sid, 'at': self._rows[sid]['thumb_at'], 'mime': 'image/jpeg',
                'data': base64.b64encode(data).decode('ascii')}

    def _thumbs_dir(self):
        d = self._sidecar_dir()
        return os.path.join(d, 'thumbs') if d else None

    def _thumb_path(self, sid):
        d = self._thumbs_dir()
        return os.path.join(d, self.tl.safe_id(sid) + '.jpg') if d else None

    def _thumb_files(self):
        d = self._thumbs_dir()
        try:
            return set(os.listdir(d)) if d and os.path.isdir(d) else set()
        except OSError:
            return set()

    def _has_thumb(self, sid, files):
        if sid in self._thumb_errs or (self._grab is not None and self._grab['id'] == sid):
            return False
        return self.tl.safe_id(sid) + '.jpg' in files

    # ---- the display's parameter list and CURVES ----

    def Extra(self, sid):
        """The layout and reference StruKture sent with the bake of `sid` ({} when none, or a scene baked before)."""
        x = self._root.op('extra_' + self.tl.safe_id(sid)) if sid else None
        key = (x.id, len(x.text)) if x is not None else None
        hit = self._extras.get(sid)
        if hit is not None and hit[0] == key:
            return hit[1]
        val = {}
        if x is not None:
            try:
                val = json.loads(x.text) or {}
            except ValueError:
                val = {}
        self._extras[sid] = (key, val)
        return val

    def _shut(self, sid):
        """The groups of `sid` shut now: as KEYFRAMES had them at the bake, then as toggled here (kept per scene in
        the `collapsed` table, so they stay shut across a restart)."""
        if sid in self._collapsed:
            return self._collapsed[sid]
        t = self.ownerComp.op('collapsed')
        row = t.row(sid) if t is not None else None
        if row is not None:
            shut = {g for g in row[1].val.split(' ') if g}
        else:
            lay = self.Extra(sid).get('layout') or {}
            shut = {g['id'] for g in lay.get('groups', []) if g.get('collapsed')}
        self._collapsed[sid] = shut
        return shut

    def ToggleGroup(self, sid, gid):
        """Open or shut group `gid` in the parameter list of scene `sid`."""
        shut = set(self._shut(sid))
        shut.symmetric_difference_update({gid})
        self._collapsed[sid] = shut
        t = self.ownerComp.op('collapsed')
        if t is not None:
            cells = [sid, ' '.join(sorted(shut))]
            if t.row(sid) is None:
                t.appendRow(cells)
            else:
                t.replaceRow(sid, cells)
        self._drev += 1
        return {'ok': True, 'collapsed': gid in shut}

    def ParamRows(self, sid, shut=None):
        """The parameter list of scene `sid` as KEYFRAMES shows it (tl_core.layout_rows): group rows and channel
        rows; a channel row of the live scene carries its bind index ('bind'). shut: the groups to leave shut (None:
        as the display has them)."""
        if not sid:
            return []
        tl, sc = self.tl, self._comp_paths.get(sid)
        if sid == self._live:
            chans = [(b.cid, self._chan_rows[i]['name']) for i, b in enumerate(self._binds)]
        else:
            bt = self._root.op('bind_' + tl.safe_id(sid))
            chans = []
            for k in range(1, bt.numRows if bt is not None else 0):
                cid, path, name, lane = bt[k, 'channel'].val, bt[k, 'op'].val, bt[k, 'par'].val, bt[k, 'lane'].val
                o = op(path) if path else None
                chans.append((cid, tl.lane_label(lane, path, _par_label(getattr(o.par, name, None) if o else None,
                                                                         name), sc)))
        named = dict(chans)  # a layout lane shows as its channel does (scene › parameter), whatever it is called

        def clean(cid, lane):
            return named.get(cid) or tl.lane_label(lane, '', '', sc)
        rows = tl.layout_rows(self.Extra(sid).get('layout'), chans, self._shut(sid) if shut is None else shut, clean)
        if sid == self._live:
            at = {b.cid: i for i, b in enumerate(self._binds)}
            for r in rows:
                if r['kind'] == 'chan':
                    r['bind'] = at.get(r['channel'])
        return rows

    def SetCurvesOpen(self, on):
        """CURVES is open (the live scene's parameters are recorded while it is) or shut (nothing recorded)."""
        self.CurvesOpen = bool(on)
        if not on:
            self._rec = None
        self._row_i = None
        self._drev += 1

    def _record(self, i):
        """Each bound parameter's value as it is now, at scene frame i (only while CURVES is open)."""
        rec = self._rec
        if rec is None or rec['sid'] != self._live:
            return
        arr = rec['v']
        if i >= arr.shape[0]:
            return
        for k, b in enumerate(self._binds):
            p = b.par
            if p is None or b.state == 'missing':
                continue
            try:
                arr[i, k] = float(p.menuIndex if b.kind == 'menu' else p.eval())
            except Exception:  # noqa: BLE001 - its operator went away
                pass
        rec['n'] += 1

    def _recording(self):
        """Start recording the live scene (CURVES opened, or another scene went live while it is open)."""
        sid, tab = self._live, self._tab_live
        if not self.CurvesOpen or sid is None or tab is None:
            self._rec = None
            return None
        if self._rec is None or self._rec['sid'] != sid or self._rec['v'].shape != (tab['n'], len(self._binds)):
            self._rec = {'sid': sid, 'v': np.full((tab['n'], len(self._binds)), np.nan, np.float32), 'n': 0}
        return self._rec

    def CurveData(self, sid, cid):
        """What CURVES draws for channel `cid` of scene `sid`, all per scene frame (frame k at k / rate s):
        keys (TouchDesigner's own values: the table that plays), reference (StruKture's, None when it sent none),
        actual (the parameter's recorded value, NaN where not recorded; None when not live), the range lo..hi, and
        the largest differences (tl_core.max_diff) of reference vs keys and keys vs actual."""
        tl = self.tl
        tab = self._table(sid) if sid in self._rows else None
        if tab is None or cid not in tab['col']:
            return None
        keys = tab['v'][:, tab['col'][cid]].astype(np.float64)
        rate = tab['rate']
        ref = None
        r = self.Extra(sid).get('reference')
        if r and cid in r.get('channels', {}) and tl.same_rate(float(r.get('rate', rate)), rate):
            vals = self._ref_values(sid, cid, r['channels'][cid])
            ref = np.full(len(keys), np.nan)
            frames = int(r.get('start', 0)) + int(r.get('step', 1)) * np.arange(len(vals))
            ok = frames < len(keys)
            ref[frames[ok]] = vals[ok]
            last = int(frames[ok][-1]) if ok.any() else -1
            if 0 <= last < len(keys) - 1 and int(r.get('step', 1)) == 1:
                ref[last + 1:] = ref[last]  # past the song's last frame the value holds, as the closing key does
        act = None
        b = None
        if sid == self._live:
            k = next((i for i, x in enumerate(self._binds) if x.cid == cid), None)
            rec = self._recording()
            if k is not None and rec is not None:
                act = rec['v'][:, k].astype(np.float64)
            b = self._binds[k] if k is not None else None
        lo, hi = self._range(sid, cid, b, keys, ref)
        kind = b.kind if b is not None else self._bind_kind(sid, cid)
        out = {'rate': rate, 'keys': keys, 'reference': ref, 'actual': act, 'lo': lo, 'hi': hi, 'kind': kind}
        # a toggle, integer or menu parameter gets the keys' whole number (its table reads 0.99957 at an edge
        # frame, the parameter 1): those are compared, in the bake's own menu entries as the reference has them;
        # the plot draws the keys as they are
        whole = kind in ('int', 'toggle', 'menu')
        out['refKeys'] = tl.max_diff(ref, np.round(keys) if whole else keys, lo, hi) if ref is not None else \
            (None, None, 0)
        if act is not None and b is not None and b.kind in ('int', 'toggle', 'menu'):
            want = np.round(keys)  # TouchDesigner gets a whole number of these
            if b.kind == 'menu' and b.map is not None:
                m = np.array(b.map, np.float64)
                want = m[np.clip(want, 0, len(m) - 1).astype(int)]
            out['keysActual'] = tl.max_diff(want, act, lo, hi)
        else:
            out['keysActual'] = tl.max_diff(keys, act, lo, hi) if act is not None else (None, None, 0)
        return out

    def _bind_kind(self, sid, cid):
        """The kind (float, int, toggle, menu) of channel `cid` of scene `sid`, from its bindings table."""
        bt = self._root.op('bind_' + self.tl.safe_id(sid))
        row = bt.row(cid) if bt is not None else None
        return row[3].val if row is not None and len(row) > 3 else None

    def _ref_values(self, sid, cid, b64):
        """A reference channel's float32 values (decoded once per bake)."""
        hit = self._refs.get((sid, cid))
        if hit is not None and hit[0] is b64:
            return hit[1]
        try:
            raw = base64.b64decode(b64)
            vals = np.frombuffer(raw[:len(raw) - len(raw) % 4], dtype='<f4').astype(np.float64)
        except (ValueError, TypeError):
            vals = np.zeros(0)
        self._refs[(sid, cid)] = (b64, vals)
        return vals

    def CurveImage(self, script_op):
        """From the display's Script TOP cv_top: CURVES' plot."""
        if self._display is not None:
            self._display.curve_image(script_op)

    def _range(self, sid, cid, b, keys, ref):
        """The span a channel's differences are measured against: its parameter's normal range, else its values'."""
        p = b.par if b is not None else None
        if p is None:
            bt = self._root.op('bind_' + self.tl.safe_id(sid))
            row = bt.row(cid) if bt is not None else None
            o = op(row[1].val) if row is not None else None
            p = getattr(o.par, row[2].val, None) if o is not None else None
        try:
            if p is not None and p.isMenu:
                return 0.0, float(max(1, len(p.menuNames) - 1))
            if p is not None and p.isToggle:
                return 0.0, 1.0
            if p is not None and p.normMax != p.normMin:
                return float(p.normMin), float(p.normMax)
        except Exception:  # noqa: BLE001
            pass
        vals = keys if ref is None else np.concatenate([keys, ref[~np.isnan(ref)]])
        lo, hi = float(np.nanmin(vals)), float(np.nanmax(vals))
        return (lo, hi) if hi > lo else (lo - 0.5, hi + 0.5)

    # ---- rows, sidecars, status ----

    def _reload(self):
        """Re-read the scenes table after it changed: spans, scene COMPs, keys watch, layout."""
        t, tl = self._scenes, self.tl
        rows = {}
        for r in range(1, t.numRows):
            c = {h: t[r, h].val if t[r, h] is not None else '' for h in SCENE_COLS}
            rows[c['id']] = dict(c, order=_num(c['order'], 0.0), start_sec=_num(c['start_sec'], 0.0),
                                 length=_num(c['length']), rate=_num(c['rate'], 0.0),
                                 channels=int(_num(c['channels'], 0)), keys=int(_num(c['keys'], 0)),
                                 worst_error=_num(c['worst_error'], 0.0), thumb_at=_num(c['thumb_at']))
        self._rows = rows
        self._outside = {}  # bindings and scene COMPs may have changed: worked out again when asked
        self._by_safe = {tl.safe_id(sid): sid for sid in rows}
        self._spans = tl.Plan([tl.SceneSpan(sid, r['start_sec'], r['length'], int(r['order']), r['baked_at'])
                               for sid, r in rows.items()])  # ranges worked out once, not every frame
        self._warnings = self._spans.warnings
        self._scene_fps = sorted({r['fps'] for r in rows.values()})
        for sid in list(self._tabs):
            if sid not in rows:
                del self._tabs[sid]
        self._resolve_comps()
        self._cooking = None
        for k, sid in enumerate(sorted(rows, key=lambda x: (rows[x]['order'], x))):
            for j, n in enumerate(('scene_', 'bind_', 'extra_')):
                o = self._root.op(n + tl.safe_id(sid))
                if o is not None:
                    o.nodeX, o.nodeY = 200 * j, -150 * k
        self._rev += 1
        self.ScenesRev.val = self._rev
        self._drev += 1

    def _resolve_comps(self):
        """Each scene's COMP by path (scene_comp); a path that names nothing is said in Status. A COMP made again
        at the same path (REPLACE of a dropped .tox, a delete and undo) is another operator: its id tells, and the
        live scene is activated again on it (its bindings resolved afresh), its cooking set afresh."""
        owner, rows = self.ownerComp, self._rows
        paths, gone, ids = {}, {}, {}
        for sid, r in rows.items():
            o = op(r['scene_comp']) if r['scene_comp'] else None
            if o is not None and o.isCOMP and o != owner and not (owner.path + '/').startswith(o.path + '/'):
                paths[sid] = o.path
                ids[o.path] = o.id
            elif r['scene_comp']:
                gone[sid] = r['scene_comp']
        for path in self._managed - set(paths.values()):  # no longer a scene COMP: cook again
            o = op(path)
            if o is not None and not o.allowCooking:
                o.allowCooking = True
        remade = {p for p, i in ids.items() if p in self._comp_ids and self._comp_ids[p] != i}
        changed = paths != self._comp_paths or gone != self._comp_gone or bool(remade)
        self._comp_paths, self._managed, self._comp_gone = paths, set(paths.values()), gone
        self._comp_ids = ids
        if remade and self._live is not None and self._comp_paths.get(self._live) in remade:
            self._reactivate = True
        overlaps = self._refresh_overlaps()
        if changed or overlaps:
            self._cooking = None
            self._outside = {}
            self._force = max(self._force, 1)
            self._refresh_status()

    def _live_binds_stale(self):
        """The live scene's bindings no longer the parameters there: one written to an operator since destroyed, or
        one missing whose operator and parameter are there again (made again under the same path)."""
        for b in self._binds:
            p = b.par
            if p is not None and not p.valid:
                return True
            if b.state == 'missing' and p is None:  # (missing from the table, its parameter there: not this)
                o = op(b.path)
                if o is not None and getattr(o.par, b.name, None) is not None:
                    return True
        return False

    def _song_comps(self):
        """[(song id, its scene COMP's path)] in set-list order: a baked scene's COMP, else the set list's (when that
        COMP is there)."""
        out = []
        for sid, song, _ in self.SongRows():
            path = self._comp_paths.get(sid)
            if path is None and song and song.get('sceneComp'):
                o = op(song['sceneComp'])
                path = o.path if o is not None and o.isCOMP else None
            if path:
                out.append((sid, path))
        return out

    def _refresh_overlaps(self):
        """Songs whose scene COMP holds another song's (Status sceneOverlaps, the set list, the status line). True
        when that changed."""
        ov = self.tl.scene_overlaps(self._song_comps())
        if ov == self._overlaps:
            return False
        self._overlaps = ov
        self._drev += 1
        return True

    def _song_name(self, sid):
        song = self.Song(sid) or {}
        return song.get('name') or (self._rows.get(sid) or {}).get('name') or sid

    def _overlap_warnings(self, path, sid=None):
        """Sentences for the `warnings` of a bake or scenecomp reply: what scene COMP `path` (song `sid`'s, or a new
        one) holds of other songs' scene COMPs, or what holds it."""
        o = op(path) if path else None
        path = o.path if o is not None else path
        if not path:
            return []
        holds, inside = self.tl.overlaps_of(path, self._song_comps(), sid)
        who = self._song_name(sid) if sid else 'The new scene COMP'
        out = []
        if holds:
            out.append('%s: its scene COMP %s holds the scene COMP of %s; it is accepted, but each song should have '
                       'its own COMP (both cook while either plays).' % (who, path, ', '.join(
                           self._song_name(s) for s in holds)))
        if inside:
            out.append('%s: its scene COMP %s is inside the scene COMP of %s; it is accepted, but each song should '
                       'have its own COMP (both cook while either plays).' % (who, path, ', '.join(
                           self._song_name(s) for s in inside)))
        return out

    def BindingsOutside(self, sid):
        """The operators scene `sid`'s bindings drive outside its scene COMP, each once (Status bindingsOutside, the
        display's warning): a song given another scene COMP after its bake keeps driving the old one until StruKture
        re-points its lanes. [] without a scene COMP. Cached until a bake or a scene COMP changes."""
        hit = self._outside.get(sid)
        if hit is not None:
            return hit
        comp = self._comp_paths.get(sid) or (self._rows.get(sid) or {}).get('scene_comp') or ''
        bt = self._root.op('bind_' + self.tl.safe_id(sid))
        paths = [bt[r, 'op'].val for r in range(1, bt.numRows)] if bt is not None else []
        out = self._outside[sid] = self.tl.outside_paths(comp, paths)
        return out

    def _anim(self, sid):
        return self._root.op('scene_' + self.tl.safe_id(sid))

    def _check_missing(self, sid):
        """[(channel id, sentence)] for every binding of `sid` whose operator or parameter is not there."""
        bt = self._root.op('bind_' + self.tl.safe_id(sid))
        out = []
        for r in range(1, bt.numRows if bt is not None else 0):
            cid, path, name = bt[r, 'channel'].val, bt[r, 'op'].val, bt[r, 'par'].val
            o = op(path)
            if o is None:
                out.append((cid, '%s: there is no operator %s. Add it, or relink the lane in StruKture.'
                            % (name, path)))
            elif getattr(o.par, name, None) is None:
                out.append((cid, '%s: %s has no parameter named %s. Add it, or relink the lane in StruKture.'
                            % (name, path, name)))
        return out

    def _real_saved(self):
        return bool(project.folder) and os.path.isfile(os.path.join(project.folder, project.name))

    def _project_saved(self):
        return self._saved_real if self._test_project_saved is None else bool(self._test_project_saved)

    def _sidecar_dir(self):
        return self.tl.sidecar_dir(self._test_project_folder or project.folder, self._project_saved())

    def _sidecar_path(self, sid):
        d = self._sidecar_dir()
        return os.path.join(d, self.tl.safe_id(sid) + '.json') if d else None

    def _write_sidecar(self, sid, v, raw, written_at):
        """<project folder>/strukture_timeline/<safe id>.json, written to a temp name and then renamed: the bake's
        own JSON text (raw) with writtenAt added, else `v` written compactly (an indented dump of a big scene took a
        quarter of a second). Never raises: returns None, or the sentence saying why it could not be written
        (Status shows it too)."""
        path = self._sidecar_path(sid)
        if not path:
            return None
        tmp = path + '.tmp'
        try:
            text = None
            if raw:
                try:
                    text = self.tl.splice_written_at(raw, written_at)
                except ValueError:
                    text = None
            if text is None:
                text = json.dumps(dict(v, writtenAt=written_at), separators=(',', ':'))
            os.makedirs(os.path.dirname(path), exist_ok=True)
            with open(tmp, 'w', encoding='utf-8', newline='\n') as f:
                f.write(text)
            os.replace(tmp, path)  # on Windows this fails while another program has the file open
        except (OSError, TypeError, ValueError) as e:
            try:
                if os.path.exists(tmp):
                    os.remove(tmp)
            except OSError:
                pass
            return self._sidecar_failed(sid, path, 'write', e)
        if sid in self._sidecar_errs:
            del self._sidecar_errs[sid]
            self._refresh_status()
        return None

    def _sidecar_failed(self, sid, path, what, e):
        cell = self._scenes[sid, 'name']
        sentence = ('%s: could not %s its sidecar %s (%s). Close whatever has it open; the next bake writes it '
                    'again.' % (cell.val if cell is not None and cell.val else sid, what, os.path.basename(path),
                                getattr(e, 'strerror', None) or e))
        self._sidecar_errs[sid] = (sentence, None)
        return sentence

    def _sentence(self):
        """What is wrong now, most urgent first; '' when all is well."""
        rows = self._rows
        if self._error:
            return 'Strukture Timeline failed: %s. The textport has the details.' % self._error
        if self._job_err:
            return self._job_err
        if self._note and absTime.seconds < self._note_until:  # _periodic lets it go
            return self._note
        P = self.ownerComp.par
        if self._src == 'timecode' and self._test_time == 'live':
            o = self._tcop
            if o is None or not o.valid:
                return 'Set Timecode OP (CLOCK settings): an LTC In, MIDI In (MTC) or Timecode CHOP.'
            if not hasattr(o, 'timecode'):
                return '%s has no timecode. Set Timecode OP to an LTC In, MIDI In (MTC) or Timecode CHOP.' % o.path
        if self._src == 'artnet' and self._test_time == 'live' and self._art is None:
            return 'Waiting for Art-Net timecode on UDP port %d (%s).' % (
                int(P.Artnetport.eval()), 'this computer' if P.Artnetaddress.eval() == '127.0.0.1' else 'all adapters')
        if self._src == 'chop' and self._test_time == 'live':
            o = self._secop
            if o is None or not o.valid or not o.isCHOP:
                return 'Set Seconds CHOP (CLOCK settings): a CHOP whose channel gives show seconds.'
            if self._secchan and o.chan(self._secchan) is None:
                return '%s has no channel %s.' % (o.path, self._secchan)
        if self._src in ('timecode', 'artnet') and self._test_time == 'live':
            w = self.tl.rate_warning(self._src_label, self._scene_fps)
            if w:
                return w
        for w in self._warnings:
            ids = w.split(':', 1)[1].split(',')
            names = [rows[i]['name'] if i in rows else i for i in ids]
            return '%s start at the same Start TC; the newest bake drives. Move one in the set list.' % (
                ' and '.join(names))
        for sid in sorted(rows, key=lambda k: rows[k]['order']):
            if self._anim(sid) is None:
                return '%s has no keys in TouchDesigner: bake it again from StruKture.' % (rows[sid]['name'] or sid)
            for _, sentence in self._missing.get(sid, []):
                return sentence
        for sid, path in sorted(self._comp_gone.items()):
            if sid in rows:
                return ('%s: its scene COMP %s is not there. Pick another (SETTINGS › SCENES › CHANGE COMP) '
                        'or bake again.' % (rows[sid]['name'] or sid, path))
        for ov in self._overlaps:
            return ('%s: its scene COMP %s holds the scene of %s, so it cooks while either plays. Give each song its '
                    'own COMP (SETTINGS › SCENES › CHANGE COMP).' % (
                        self._song_name(ov['song']), ov['comp'], ', '.join(self._song_name(s) for s in ov['contains'])))
        live = rows.get(self._live) if self._live else None
        for i, b in enumerate(self._binds):
            if b.state == 'refused':
                return '%s: %s is not driven: %s.' % (live['name'] if live else self._live,
                                                      self._chan_rows[i]['name'], b.why)
        for sid, (sentence, gone) in list(self._sidecar_errs.items()):
            if gone and not os.path.exists(gone):  # the sidecar a removal left was deleted by hand
                del self._sidecar_errs[sid]
                continue
            return sentence
        for sentence in self._thumb_errs.values():
            return sentence
        for fn, why in sorted(self._skipped.items()):
            return 'The sidecar %s was not read (%s): its scene stays as the project holds it.' % (fn, why)
        if P.Server.eval() and P.Network.eval() == 'all' and not P.Pin.eval():
            return 'Network is All Adapters but no PIN is set: the link listens on this computer only until one is.'
        srv = self.ownerComp.op('server')
        if P.Server.eval() and srv is not None and srv.errors():
            return 'The link cannot listen on port %d: %s' % (int(P.Port.eval()), srv.errors().splitlines()[0])
        if not self._project_saved():
            return SAVE
        for sid in sorted(self._edited, key=lambda k: rows[k]['order'] if k in rows else 0):
            if sid in rows:
                return '%s was edited in TouchDesigner; the next bake from StruKture replaces it.' % rows[sid]['name']
        if self._src in self.tl.EXTERNAL and self._clock.held and self._state == 'LOCKED':
            return 'Timecode held at %s' % self.TcText.peekVal
        return self.RateWarning(drops=False)  # the display shows it, dropped frames too, in the clock block

    def RateWarning(self, drops=True):
        """'' when the show runs frame for frame; else what is off: scenes baked at another rate, timecode at
        another rate than Show Rate, TouchDesigner cooking at another rate, frames dropped in the last minute."""
        rate, rows, same = self._srate, self._rows, self.tl.same_rate
        off = sorted({r['rate'] for r in rows.values() if r['rate'] and not same(r['rate'], rate)})
        if off:
            return 'Scenes were baked at %s fps and TouchDesigner plays them at %g: bake them again from StruKture.' % (
                ' / '.join('%g' % x for x in off), rate)
        old = sorted({r['rate'] for r in rows.values() if r['rate'] and abs(r['rate'] - self.tl.frame_rate(r['rate']))
                      > 1e-9})
        if old:  # keyed at 29.97 / 23.976 frames a second, not the timecode's 30000/1001 / 24000/1001: 0.1 % off
            return 'Scenes were keyed at %s fps, not the timecode\'s true rate: bake them again from StruKture.' % (
                ' / '.join('%g' % x for x in old))
        if self._src in ('timecode', 'artnet') and self._src_label:
            tc = self.tl.show_rate('auto', self._src_label)
            if not same(tc, rate):
                return 'Timecode runs at %g fps and Show Rate is %g: set SHOW RATE to %g (SETTINGS › CLOCK).' % (
                    tc, rate, tc)
        cook = float(project.cookRate)
        if not same(cook, rate):
            return 'TouchDesigner cooks at %g fps and Show Rate is %g: press MATCH (SETTINGS › CLOCK).' % (cook, rate)
        n = self._drops.last_minute(absTime.seconds) if drops else 0
        if n:
            return 'TouchDesigner dropped %d frame%s in the last minute (%d since start).' % (
                n, '' if n == 1 else 's', self._drops.total)
        return ''

    def _refresh_status(self):
        s = self._sentence() if self._src is not None else ''
        if s != self._status:
            self._status = s
            self.ownerComp.par.Status = s
            self.StatusText.val = s
            self._drev += 1
