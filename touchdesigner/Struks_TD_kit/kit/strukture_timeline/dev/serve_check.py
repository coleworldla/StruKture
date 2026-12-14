"""Serves a Strukture Timeline for dev/http_check.py (the link server checks, run from system Python).

Run from Python in TouchDesigner, e.g. an MCP execute-Python call (<kit> = the repo's touchdesigner/Struks_TD_kit):
    g = {}
    exec(open(r'<kit>/kit/strukture_timeline/dev/serve_check.py', encoding='utf-8').read(), g)
    info = g['start'](r'<kit>')          # then, from a shell: py -3 <kit>/kit/strukture_timeline/dev/http_check.py
    g['stop']()                          # afterwards
start() builds <parent>/__check: the component (its link server on Port), a Scenes Root COMP holding the scene rig
night_signal, and the template rig it was copied from (custom parameters of every kind, an Out TOP whose red is
Hue). Sidecars and thumbnails go to a temporary project folder, never beside the real project. stop() removes
<parent>/__check and that folder. start(kit, tox=r'<kit>/kit/strukture_timeline/strukture_timeline.tox') serves the
saved component instead of a fresh build. start(network='all', pin='2468') serves other computers too, behind that PIN
(http_check.py --pin 2468 then checks the PIN from this computer's own network address). For http_check.py's
timecode checks, run_tc(seconds) runs show timecode at 30 fps with the wall clock from show time `seconds` (the
extension's test hook; Clock Source Timecode); hold_tc() stops it on the frame it stands on (StruKture stopped under
HOLD) and run_tc() runs it on from there; drop_tc() takes it away and appear_tc(seconds) brings a reading that
stands still. lock(seconds) parks the reading through the same hook; unlock() goes back to the Timecode OP.
"""
from td import *  # noqa: F401,F403 - code exec'd with its own globals does not see TD's
import math
import os
import shutil
import tempfile

_S = {}


def _place(o, x, y):
    o.nodeX, o.nodeY = x, y
    o.viewer = not o.isDAT
    return o


def _rig(parent, name, x, y):
    """A scene COMP with one custom parameter of each kind StruKture meets, and an Out TOP showing Hue as red."""
    r = _place(parent.create(baseCOMP, name), x, y)
    page = r.appendCustomPage('Look')
    page.appendFloat('Hue')
    page.appendMenu('Mood')
    page.appendInt('Level')
    page.appendToggle('Strobe')
    page.appendStr('Label')
    page.appendPulse('Go')
    page.appendFloat('Glow')
    r.par.Mood.menuNames = ['calm', 'build', 'drop']
    r.par.Mood.menuLabels = ['Calm', 'Build', 'Drop']
    r.par.Level.normMax = 10
    r.par.Glow.expr = 'me.par.Hue * 2'  # a parameter another one drives: not drivable
    look = _place(r.create(constantTOP, 'look'), 0, 0)
    look.par.outputresolution = 'custom'
    look.par.resolutionw, look.par.resolutionh = 640, 360
    look.par.colorr.expr = 'parent().par.Hue'
    look.par.colorg = look.par.colorb = 0.0
    out = _place(r.create(outTOP, 'out1'), 200, 0)
    out.inputConnectors[0].connect(look)
    _place(r.create(baseCOMP, 'detail'), 0, -200)
    return r


def start(kit, parent_path='/project1', port=47940, network='local', pin='', tox=None):
    """Build <parent>/__check (the component from a fresh build, or loaded from `tox`) and serve it on `port`.
    Returns the paths http_check.py works with."""
    parent = op(parent_path)
    if parent.op('__check') is not None:
        raise RuntimeError(parent.path + '/__check already exists: remove it first')
    src = kit + '/kit/strukture_timeline'
    root = _place(parent.create(baseCOMP, '__check'), 50, -400)
    _S.update(root=root.path, tmp=tempfile.mkdtemp(prefix='strukture_timeline_http_'),
              comp=root.path + '/strukture_timeline')
    try:
        if tox:
            comp = root.loadTox(tox)
            comp.name = 'strukture_timeline'
        else:
            b = {}
            with open(src + '/build_strukture_timeline.py', encoding='utf-8') as f:
                exec(f.read(), b)
            comp = b['build'](root, src)
        comp.nodeX, comp.nodeY = 0, 0
        tpl = _rig(root, 'look_template', 0, -200)
        scenes = _place(root.create(baseCOMP, 'scenes'), 200, 0)
        rig = scenes.copy(tpl, name='night_signal')
        _place(rig, 0, 0)
        P = comp.par
        P.Port, P.Network, P.Pin = port, network, pin
        P.Scenesroot = comp.relativePath(scenes)
        P.Templatecomp = comp.relativePath(tpl)
        ext = comp.ext.Timeline
        ext._test_project_folder, ext._test_project_saved = _S['tmp'], True
    except Exception:
        stop()
        raise
    return {'root': root.path, 'comp': comp.path, 'scenes': scenes.path, 'rig': rig.path, 'port': port}


class _WallReading:
    """Show seconds running at 30 fps from `start` with the wall clock the engine reads at that Tick (absTime).
    After a frame TouchDesigner held up (more than 60 ms since the last read) it gives the reading from before for
    FROZEN seconds, as a source read a frame late does for one frame, only longer: the clock calls that held, but
    it is not an established hold (3 Ticks and 0.2 s)."""
    FROZEN = 0.15

    def __init__(self, start):
        self.t0, self.start = absTime.seconds, float(start)
        self._last, self._frozen = None, None  # last read (wall); (until, reading) while it stands still

    def _at(self, wall):
        return self.start + math.floor((wall - self.t0) * 30.0 + 1e-6) / 30.0

    def __float__(self):
        now = absTime.seconds
        last, self._last = self._last, now
        if self._frozen is not None:
            if now < self._frozen[0]:
                return self._frozen[1]
            self._frozen = None
        elif last is not None and now - last > 0.06:
            self._frozen = (now + self.FROZEN, self._at(last))
            return self._frozen[1]
        return self._at(now)


def run_tc(seconds=None):
    """Show timecode running at 30 fps with the wall clock from `seconds`, through the extension's test hook, and
    Clock Source Timecode. The hook is read at every Tick, like an LTC or MTC input decoded up to that moment, except
    just after a held-up frame (_WallReading). run_tc() runs on from the frame after the one the reading stands on
    (hold_tc, appear_tc) and touches nothing else (StruKture playing again). Returns the show time it starts from."""
    comp = op(_S['comp'])
    ext = comp.ext.Timeline
    if seconds is None:
        ext._test_time = _WallReading(float(ext._test_time) + 1 / 30.0)
        return ext._test_time.start
    ext._test_time = _WallReading(seconds)
    comp.par.Clocksource = 'timecode'
    return float(seconds)


def hold_tc():
    """The timecode stops on the frame it stands on (StruKture stopped under HOLD); returns that show time."""
    ext = op(_S['comp']).ext.Timeline
    ext._test_time = float(ext._test_time)
    return ext._test_time


def drop_tc():
    """No timecode at all (StruKture sends none): FREEWHEEL, then LOST."""
    op(_S['comp']).ext.Timeline._test_time = None


def appear_tc(seconds):
    """A reading appears and stands still at `seconds`."""
    op(_S['comp']).ext.Timeline._test_time = float(seconds)


def lock(seconds):
    """Show timecode reads `seconds` until unlock() (Clock Source must be Timecode)."""
    op(_S['comp']).ext.Timeline._test_time = float(seconds)


def unlock():
    op(_S['comp']).ext.Timeline._test_time = 'live'


def stop():
    """Remove <parent>/__check and the temporary project folder."""
    root = op(_S.get('root', '')) if _S.get('root') else None
    if root is not None and root.valid:
        root.destroy()
    if _S.get('tmp'):
        shutil.rmtree(_S['tmp'], ignore_errors=True)
    left = _S.get('tmp') and os.path.exists(_S['tmp'])
    _S.clear()
    return not left
