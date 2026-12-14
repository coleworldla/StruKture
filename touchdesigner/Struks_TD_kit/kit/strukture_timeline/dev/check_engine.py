"""Engine checks for Strukture Timeline: scenes, clock, output, overrides and sidecars, run inside TouchDesigner.

Run from Python in TouchDesigner, e.g. an MCP execute-Python call (<kit> = the repo's touchdesigner/Struks_TD_kit):
    g = {}
    exec(open(r'<kit>/kit/strukture_timeline/dev/check_engine.py', encoding='utf-8').read(), g)
    g['start'](r'<kit>')
The checks need real frames (the component ticks on frame start), so start() builds a fresh component under
<parent>/__check and returns; the checks then run one after another over the next few hundred frames. Each
prints 'PASS <name>' or 'FAIL <name>: <why>' to the textport and appends it to g['LOG'], which ends with
'RESULT <passed>/<total>'. <parent>/__check and the temporary project folder (the check never writes beside the
real project) are removed at the end. start(kit, tox=r'<kit>/kit/strukture_timeline/strukture_timeline.tox') checks
the saved component instead of a fresh build.
"""
from td import *  # noqa: F401,F403 - code exec'd with its own globals does not see TD's
import copy
import json
import math
import os
import re
import shutil
import struct
import tempfile
import time
import traceback

LOG = []
_S = {}

SAVE = 'Save this project so baked scenes survive a restart.'
NIGHT = 'night-signal'


def _say(line):
    LOG.append(line)
    print(line)


def _f32(v):
    return struct.unpack('<f', struct.pack('<f', v))[0]


def _at(c, st):
    """Where the engine reads a scene at scene time `st`: the start of its frame at the component's rate (float32)."""
    return _f32(c.tl.scene_frame(st, c.ext._srate))


def _internal(c, sid, at, play=False):
    """The internal show clock at `at` seconds into scene `sid` (stopped unless `play`)."""
    P = c.comp.par
    P.Clocksource, P.Play = 'internal', False
    P.Position = c.ext._rows[sid]['start_sec'] + at
    if play:
        P.Play = True


def _nowhere(c):
    """The internal show clock where no scene is (after the last)."""
    P = c.comp.par
    P.Clocksource, P.Play, P.Position = 'internal', False, 80000.0


def _later(fn, frames=1):
    run('args[0]()', fn, delayFrames=max(1, int(frames)))


class _Ctx:
    pass


def start(kit, parent_path='/project1', tox=None, upto=None, keep=False):
    """Build <parent>/__check (or load `tox` into it) and run every check over the coming frames. upto: stop after
    the check of that name; keep: leave <parent>/__check in place at the end (to look at what a check left)."""
    del LOG[:]
    parent = op(parent_path)
    if parent.op('__check') is not None:
        raise RuntimeError(parent.path + '/__check already exists: remove it first')
    c = _Ctx()
    c.kit, c.src = kit, kit + '/kit/strukture_timeline'
    c.root = parent.create(baseCOMP, '__check')
    c.root.nodeX, c.root.nodeY = 50, -400
    c.root.viewer = True
    c.tmp = tempfile.mkdtemp(prefix='strukture_timeline_check_')
    queue = list(CHECKS)
    if upto is not None:
        queue = queue[:[n for n, _ in queue].index(upto) + 1]
    _S.update(ctx=c, passed=0, total=len(queue), queue=queue, keep=keep)
    try:
        if tox:
            c.comp = c.root.loadTox(tox)
            c.comp.par.Port = 47941  # before its server first listens: never the port a component in use has
            c.comp.name = 'strukture_timeline'
        else:
            b = {}
            with open(c.src + '/build_strukture_timeline.py', encoding='utf-8') as f:
                exec(f.read(), b)
            c.comp = b['build'](c.root, c.src, port=47941)  # never the port a Strukture Timeline in use listens on
        c.comp.nodeX, c.comp.nodeY = 0, 0
        c.ext = c.comp.ext.Timeline
        c.ext._test_project_folder = c.tmp
        c.tl = c.comp.op('tl_core').module
        # the checks run at the project's cook rate (Show Rate auto would be 30 here: a warning in Status)
        c.comp.par.Showrate = c.tl.show_rate_name(project.cookRate) or '60'
        c.ext._apply_rate()
        c.comp.par.Artnetport = 16454  # never the Art-Net port a real sender on this computer uses
        c.meta = json.loads(c.comp.op('key_meta').text)
        mk = {}
        with open(c.src + '/dev/measure_keys.py', encoding='utf-8') as f:
            exec(f.read(), mk)
        c.model = mk['_model']
        _rigs(c)
    except Exception as e:  # report the build failure as a check result and stop
        _say('FAIL build: ' + ''.join(traceback.format_exception_only(type(e), e)).strip())
        _finish()
        return
    _later(_next)


def _rigs(c):
    """Three stand-in scene COMPs with the parameters the scenes drive."""
    c.rigs = {}
    for i, name in enumerate(('rig_a', 'rig_b', 'rig_c')):
        r = c.root.create(baseCOMP, name)
        r.nodeX, r.nodeY = 200 * (i + 1), 0
        r.viewer = True
        page = r.appendCustomPage('Look')
        page.appendFloat('Hue')
        page.appendMenu('Mood')
        r.par.Mood.menuNames = ['calm', 'build', 'drop']
        r.par.Mood.menuLabels = ['Calm', 'Build', 'Drop']
        c.rigs[name] = r
    with open(c.kit + '/tests/fixtures/timeline/scene_min.json', encoding='utf-8') as f:
        p = json.load(f)
    a = c.rigs['rig_a'].path
    p['scene'].update(sceneComp=a, target=a, rate=c.ext._srate)
    for ch in p['channels']:
        ch['op'] = a
    c.scene_min = p


def _scene(c, sid, name, order, start, length, rig, keys, baked='2026-12-13T12:41:00Z'):
    r = c.rigs[rig].path
    return {'protocol': 'strukture.timeline.1',
            'scene': {'id': sid, 'name': name, 'order': order, 'startTc': c.tl.seconds_to_tc(start, '30'),
                      'startSec': start, 'fps': '30', 'rate': c.ext._srate, 'length': length,
                      'sceneComp': r, 'target': r, 'bakeVersion': 'v1-check', 'bakedAt': baked,
                      'baker': 'check_engine', 'worstError': 0.0, 'thumbAt': None},
            'channels': [{'id': 'c0', 'op': r, 'par': 'Hue', 'kind': 'float', 'lane': 'Hue', 'keys': keys}]}


def _next():
    if not _S['queue']:
        _finish()
        return
    name, fn = _S['queue'].pop(0)
    _S['current'] = (name, fn(_S['ctx']))
    _step()


def _step():
    name, gen = _S['current']
    try:
        wait = next(gen)
    except StopIteration:
        _S['passed'] += 1
        _say('PASS ' + name)
        _later(_next)
        return
    except Exception as e:  # a failed check is a result, not a crash: report it and go on
        why = str(e) if isinstance(e, AssertionError) else ''.join(
            traceback.format_exception_only(type(e), e)).strip()
        _say('FAIL %s: %s' % (name, why))
        _later(_next)
        return
    _later(_step, wait)


def _finish():
    c = _S.get('ctx')
    if c is not None and not _S.get('keep'):
        if c.root.valid:
            c.root.destroy()
        shutil.rmtree(c.tmp, ignore_errors=True)
    _say('RESULT %d/%d' % (_S.get('passed', 0), _S.get('total', len(CHECKS))))


def _payload_error(fn, *args):
    try:
        fn(*args)
    except ValueError as e:
        if type(e).__name__ != 'PayloadError':
            raise
        return e
    raise AssertionError('no PayloadError')


def _keys_rows(c, sid):
    t = c.comp.op('scenes_root/scene_' + c.tl.safe_id(sid) + '/keys')
    return [[cell.val for cell in t.row(r)] for r in range(1, t.numRows)]


def _frames(seconds):
    return int(math.ceil(seconds * project.cookRate))


# ---- the checks: generators that yield the number of frames to wait ----

def check_apply(c):
    r = c.ext.ApplyScene(c.scene_min)
    assert r == {'ok': True, 'id': NIGHT, 'channels': 2, 'keys': 7}, r
    t = c.comp.op('scenes')
    assert t.numRows == 2 and t[1, 'id'].val == NIGHT, 'scenes table: %r' % t.text
    assert c.comp.op('scenes_root/scene_' + c.tl.safe_id(NIGHT)) is not None, 'no scene COMP'
    meta = dict(c.meta, rate=c.ext._srate)
    want = []
    for i, ch in enumerate(c.scene_min['channels'], 1):
        want += c.tl.key_rows(str(i), ch['keys'], meta)
    assert _keys_rows(c, NIGHT) == want, 'keys table differs from key_rows'
    yield 1


def check_failed_apply(c):
    a0 = c.comp.op('scenes_root/scene_' + c.tl.safe_id(NIGHT))
    keys0, rows0 = a0.op('keys').text, c.comp.op('scenes').text
    bad = copy.deepcopy(c.scene_min)
    bad['channels'][0]['keys'] = list(reversed(bad['channels'][0]['keys']))
    bad['scene']['bakedAt'] = '2026-12-13T14:00:00Z'
    e = _payload_error(c.ext.ApplyScene, bad)
    assert e.code == 'BAD_REQUEST', e.code
    a1 = c.comp.op('scenes_root/scene_' + c.tl.safe_id(NIGHT))
    assert a1 is not None and a1.id == a0.id, 'the scene COMP was replaced'
    assert a1.op('keys').text == keys0 and c.comp.op('scenes').text == rows0, 'the old scene changed'
    assert not c.comp.op('scenes_root').findChildren(name='*__new'), 'a half-built scene was left behind'
    yield 1


def check_rate_refused(c):
    p = copy.deepcopy(c.scene_min)
    p['scene']['rate'] = c.ext._srate / 2
    e = _payload_error(c.ext.ApplyScene, p)
    want = 'TouchDesigner plays scenes at %g fps (Show Rate); bake again' % c.ext._srate
    assert e.code == 'REFUSED' and e.message == want, (e.code, e.message)
    yield 1


def check_internal_clock(c):
    P, rig = c.comp.par, c.rigs['rig_a']
    keys = c.scene_min['channels'][0]['keys']
    _internal(c, NIGHT, 1.0)
    yield 2
    want = c.model(c.meta, keys, _at(c, 1.0))
    assert abs(rig.par.Hue.eval() - want) < 1e-5, 'Hue %r, model %r' % (rig.par.Hue.eval(), want)
    assert rig.par.Mood.eval() == 'calm', rig.par.Mood.eval()
    _internal(c, NIGHT, 5.0)
    yield 2
    assert abs(rig.par.Hue.eval() - c.model(c.meta, keys, _at(c, 5.0))) < 1e-5, rig.par.Hue.eval()
    assert rig.par.Mood.eval() == 'build', rig.par.Mood.eval()
    assert c.ext.ClockState.val == 'INTERNAL' and c.ext.LiveId.val == NIGHT, (c.ext.ClockState.val, c.ext.LiveId.val)


A_KEYS = [[0, 0.1, 'linear'], [50, 0.9, 'linear'], [51, 0.9, 'constant']]
B_KEYS = [[0, 0.7, 'linear'], [10, 0.2, 'linear'], [11, 0.2, 'constant']]


def check_owning_scene(c):
    c.ext.ApplyScene(_scene(c, 'glass-harbor', 'Glass Harbor', 2, 100, 50, 'rig_b', A_KEYS))
    c.ext.ApplyScene(_scene(c, 'low-tide', 'Low Tide', 3, 150, 50, 'rig_c', B_KEYS))
    rb, rc = c.rigs['rig_b'], c.rigs['rig_c']
    rb.par.Hue, rc.par.Hue = 0.5, 0.123
    c.comp.par.Clocksource = 'timecode'
    c.ext._test_time = 149.2
    yield 8  # a reading that stays put runs on for two timecode frames, then is held: exactly the reading
    want = c.model(c.meta, A_KEYS, _at(c, 149.2 - 100))
    assert abs(rb.par.Hue.eval() - want) < 1e-5, 'A Hue %r, model %r' % (rb.par.Hue.eval(), want)
    assert rc.allowCooking, "B's COMP is not cooking in its pre-roll"
    assert rc.par.Hue.eval() == 0.123, 'B wrote %r' % rc.par.Hue.eval()
    ra, st = c.rigs['rig_a'], c.ext.GpuState(c.rigs['rig_a'].path)  # far away: cooking only while its unload waits
    assert st in ('unloading', 'unloaded') and ra.allowCooking == (st == 'unloading'), (st, ra.allowCooking)
    assert c.ext.LiveId.val == 'glass-harbor' and c.ext.NextId.val == 'low-tide', c.ext.LiveId.val


def check_project_clock(c):
    """Clock Source TouchDesigner Timeline: the timeline's seconds are show seconds, resolved through Start TC like
    timecode. The test hook stands in for the timeline (Cole's root timeline is only read, never moved)."""
    P, rc = c.comp.par, c.rigs['rig_c']
    c.ext._test_project_time = 160.0
    P.Clocksource = 'project'
    yield 3
    want = c.model(c.meta, B_KEYS, _at(c, 160.0 - 150))
    assert c.ext.LiveId.val == 'low-tide', c.ext.LiveId.val
    assert abs(rc.par.Hue.eval() - want) < 1e-5, 'B Hue %r, model %r' % (rc.par.Hue.eval(), want)
    clock = c.ext.Status()['clock']
    assert clock['source'] == 'project' and clock['state'] == 'INTERNAL' and not clock['held'], clock
    assert c.comp.op('clock')['tl_tc_seconds'].eval() == 160.0 and c.comp.op('clock')['tl_locked'].eval() == 1.0
    c.ext._test_project_time = None  # the real timeline: the seconds of the time COMP this component runs on
    yield 2
    tc = c.comp.parent().time  # it may play (and loop): the Tick read it at this frame's start, at most a frame ago
    span = (tc.end - tc.start + 1) / tc.rate
    d = abs(c.ext._t - float(tc.seconds)) % span
    assert min(d, span - d) <= 2.0 / tc.rate, (c.ext._t, tc.seconds)
    c.ext._test_project_time = 160.0
    c.ext.Preview('glass-harbor', 3.0, False)  # a preview plays its scene; the show clock is not touched
    yield 2
    assert P.Clocksource.eval() == 'project' and c.ext.LiveId.val == 'glass-harbor', c.ext.LiveId.val
    assert c.ext.Status()['preview'] == {'id': 'glass-harbor', 'time': 3.0, 'playing': False}, c.ext.Status()
    c.ext.Preview(None)
    yield 2
    assert P.Clocksource.eval() == 'project' and c.ext.LiveId.val == 'low-tide', (P.Clocksource.eval(),
                                                                                  c.ext.LiveId.val)
    c.ext._test_project_time = None
    P.Clocksource = 'timecode'  # back where check_owning_scene left it, for the checks after this one
    yield 8
    assert c.ext.LiveId.val == 'glass-harbor', c.ext.LiveId.val


def check_override_and_back(c):
    P, rb = c.comp.par, c.rigs['rig_b']
    timeline = rb.par.Hue.eval()
    rb.par.Hue = 0.05
    yield 2
    assert 'Hue' in P.Overridden.eval(), 'Overridden is %r' % P.Overridden.eval()
    assert rb.par.Hue.eval() == 0.05, 'the timeline wrote over a hand change'
    glide = P.Glide.eval()
    P.Backtotimeline.pulse()
    yield _frames(glide / 2)
    mid = rb.par.Hue.eval()
    assert 0.05 < mid < timeline, 'no glide: %r halfway' % mid
    yield _frames(glide / 2) + 2
    assert abs(rb.par.Hue.eval() - timeline) < 1e-6, 'Hue %r, timeline %r' % (rb.par.Hue.eval(), timeline)
    assert P.Overridden.eval() == '', 'Overridden is %r' % P.Overridden.eval()


def check_override_while_playing(c):
    # the hand change lands in the frame the timeline writes the parameter: the write must not erase it
    P, rb = c.comp.par, c.rigs['rig_b']
    _internal(c, 'glass-harbor', 10.0, True)
    yield 4
    a = rb.par.Hue.eval()
    yield 1
    assert rb.par.Hue.eval() != a, 'the timeline is not moving'
    watch = c.comp.op('watch')
    # with the watch DAT reporting the change, then with it off: a change its callback reports only after the
    # Tick has written the parameter (or never) is caught by the Tick's own read-back before it writes
    for told in (True, False):
        watch.par.active = told
        rb.par.Hue = 0.05
        yield 3
        assert 'Hue' in P.Overridden.eval(), 'watch %s: Overridden is %r' % (told, P.Overridden.eval())
        assert rb.par.Hue.eval() == 0.05, 'watch %s: the playing timeline wrote over a hand change: %r' % (
            told, rb.par.Hue.eval())
        c.ext.BackToTimeline()
        yield _frames(P.Glide.eval()) + 3
        want = c.model(c.meta, A_KEYS, _at(c, c.ext.SceneTime.val))
        assert abs(rb.par.Hue.eval() - want) < 1e-5, 'Hue %r, timeline %r' % (rb.par.Hue.eval(), want)
        assert P.Overridden.eval() == '', 'Overridden is %r' % P.Overridden.eval()
    watch.par.active = True
    P.Play, P.Clocksource = False, 'timecode'
    c.ext._test_time = 149.2


def check_rebake_keeps_override(c):
    """A new bake of the live scene (staged over a few frames) keeps a hand change; the old scene plays meanwhile."""
    P, rb = c.comp.par, c.rigs['rig_b']
    c.ext._test_time = 149.2
    yield 3
    assert c.ext.LiveId.val == 'glass-harbor', c.ext.LiveId.val
    rb.par.Hue = 0.05
    yield 3
    assert 'Hue' in P.Overridden.eval(), 'Overridden is %r' % P.Overridden.eval()
    keys2 = [[0, 0.3, 'linear'], [50, 0.6, 'linear'], [51, 0.6, 'constant']]
    t0 = time.perf_counter()
    r = c.ext.ApplyScene(_scene(c, 'glass-harbor', 'Glass Harbor', 2, 100, 50, 'rig_b', keys2,
                                baked='2026-12-13T13:30:00Z'))
    ms = (time.perf_counter() - t0) * 1000.0
    assert r.get('ok'), r
    for _ in range(120):
        yield 1
        if not c.comp.op('scenes_root').findChildren(name='*__new', maxDepth=1):
            break
    yield 3
    _say('  re-bake: %.1f ms in the request, the rest staged' % ms)
    assert 'Hue' in P.Overridden.eval(), 'the re-bake dropped the override: %r' % P.Overridden.eval()
    assert rb.par.Hue.eval() == 0.05, 'the re-bake wrote over a hand change: %r' % rb.par.Hue.eval()
    c.ext.BackToTimeline()
    yield _frames(P.Glide.eval()) + 3
    want = c.model(c.meta, keys2, _at(c, 149.2 - 100))
    assert abs(rb.par.Hue.eval() - want) < 1e-5, 'Hue %r, new bake %r' % (rb.par.Hue.eval(), want)
    c.ext.ApplyScene(_scene(c, 'glass-harbor', 'Glass Harbor', 2, 100, 50, 'rig_b', A_KEYS,
                            baked='2026-12-13T13:40:00Z'))
    for _ in range(120):
        yield 1
        if not c.comp.op('scenes_root').findChildren(name='*__new', maxDepth=1):
            break
    yield 3


def check_freewheel_then_lost(c):
    c.ext._test_time = 149.2
    yield 3
    assert c.ext.ClockState.val == 'LOCKED', c.ext.ClockState.val
    assert c.ext.Dropouts.val == 0, c.ext.Dropouts.val
    c.ext._test_time = None
    seen, t0 = [], absTime.seconds
    while absTime.seconds - t0 < 2.5:
        yield 1
        seen.append((absTime.seconds - t0, c.ext.ClockState.val))
    yield 2
    states = [s for _, s in seen]
    assert 'FREEWHEEL' in states and c.ext.ClockState.val == 'LOST', states
    first_lost = next(t for t, s in seen if s == 'LOST')
    assert first_lost > c.comp.par.Freewheel.eval() - 0.1, 'LOST after only %.2f s' % first_lost
    assert c.ext.Dropouts.val == 1, c.ext.Dropouts.val
    c.ext._test_time = 'live'


def _sidecar(c, sid):
    return os.path.join(c.tmp, 'strukture_timeline', c.tl.safe_id(sid) + '.json')


def check_sidecar_written(c):
    path = _sidecar(c, NIGHT)
    assert os.path.isfile(path), 'no ' + path
    with open(path, encoding='utf-8') as f:
        data = json.load(f)
    written = data.pop('writtenAt', None)
    assert data == c.tl.validate_scene(c.scene_min), 'the sidecar is not the bake'
    row = c.comp.op('scenes')[NIGHT, 'written_at'].val
    assert isinstance(written, str) and written == row, 'writtenAt %r, scenes table %r' % (written, row)
    assert not [n for n in os.listdir(os.path.dirname(path)) if n.endswith('.tmp')], 'a temp file was left'
    yield 1


def check_untitled_project(c):
    P, rig = c.comp.par, c.rigs['rig_a']
    c.ext._test_project_saved = False
    p = copy.deepcopy(c.scene_min)
    p['scene']['bakedAt'] = '2026-12-13T13:00:00Z'
    c.ext.ApplyScene(p)
    _internal(c, NIGHT, 3.0)
    yield 3
    keys = c.scene_min['channels'][0]['keys']
    assert abs(rig.par.Hue.eval() - c.model(c.meta, keys, _at(c, 3.0))) < 1e-5, 'the scene does not play'
    assert P.Status.eval() == SAVE, 'Status is %r' % P.Status.eval()
    with open(_sidecar(c, NIGHT), encoding='utf-8') as f:
        assert json.load(f)['scene']['bakedAt'] == c.scene_min['scene']['bakedAt'], 'an unsaved project wrote'
    c.ext._test_project_saved = None
    yield 12  # the engine re-reads whether the project is saved on its periodic refresh (every 10 frames)
    assert P.Status.eval() == '', 'Status is %r' % P.Status.eval()


def check_reload_from_sidecar(c):
    name = 'scenes_root/scene_' + c.tl.safe_id(NIGHT)
    keys0 = c.comp.op(name).op('keys').text
    c.comp.op(name).destroy()
    yield 2  # the live scene's COMP is gone: the engine must keep running
    back = c.ext.LoadSidecars()
    assert back == [NIGHT], back
    a = c.comp.op(name)
    assert a is not None and a.op('keys').text == keys0, 'not back with the same keys'
    _internal(c, NIGHT, 1.0)
    yield 3
    want = c.model(c.meta, c.scene_min['channels'][0]['keys'], _at(c, 1.0))
    assert abs(c.rigs['rig_a'].par.Hue.eval() - want) < 1e-5, 'the reloaded scene does not play'


def check_verify(c):
    rig = c.rigs['rig_a']
    before = rig.par.Hue.eval()
    times = [_f32(-0.5 + 0.37 * k) for k in range(40)]
    r = c.ext.Verify(NIGHT, times)
    assert r['ok'] and r['id'] == NIGHT and sorted(r['values']) == ['c0', 'c1'], r
    # the model at the rate the scene is keyed at: between frames TouchDesigner blends the two whole frames around a
    # time, so off-frame times differ by rate (the golden's measured 60 against a 30 scene: 8.9e-5 on a cubic)
    meta = dict(c.meta, rate=c.ext._rows[NIGHT]['rate'] or c.ext._srate)
    for ch in c.scene_min['channels']:
        got = r['values'][ch['id']]
        worst = max(abs(c.model(meta, ch['keys'], t) - v) for t, v in zip(times, got))
        assert len(got) == len(times) and worst < 1e-5, '%s worst %g' % (ch['id'], worst)
    assert c.comp.op('__verify') is None, 'the verify rig was left behind'
    yield 2
    assert rig.par.Hue.eval() == before, 'verify disturbed the live output'


def check_edited_in_td(c):
    P = c.comp.par
    keys = c.comp.op('scenes_root/scene_' + c.tl.safe_id(NIGHT) + '/keys')
    keys[2, 'y'] = '0.9'
    yield 3
    want = 'Night Signal was edited in TouchDesigner; the next bake from StruKture replaces it.'
    assert P.Status.eval() == want, 'Status is %r' % P.Status.eval()
    s = {x['id']: x for x in c.ext.Status()['scenes']}
    assert s[NIGHT]['editedInTd'] and not s['glass-harbor']['editedInTd'], s[NIGHT]
    c.ext.ApplyScene(c.scene_min)
    yield 3
    assert P.Status.eval() == '' and not c.ext.Status()['scenes'][0]['editedInTd'], P.Status.eval()


def check_set_times(c):
    r = c.ext.SetTimes([{'id': 'glass-harbor', 'order': 2, 'startTc': '00:01:50:00', 'startSec': 110.0,
                         'fps': '30', 'length': 40.0},
                        {'id': 'paper-moons', 'order': 9, 'startTc': '00:00:00:00', 'startSec': 0.0,
                         'fps': '30', 'length': None}])
    assert r == {'ok': True, 'updated': ['glass-harbor'], 'unknown': ['paper-moons']}, r
    t = c.comp.op('scenes')
    assert float(t['glass-harbor', 'start_sec'].val) == 110.0, t.text
    with open(_sidecar(c, 'glass-harbor'), encoding='utf-8') as f:
        assert json.load(f)['scene']['startSec'] == 110.0, 'the sidecar keeps the old Start TC'
    yield 1


def check_sidecar_newer_than_table(c):
    # new Start TCs, then a crash before the project was saved: it opens with the old table, the sidecar is newer
    t = c.comp.op('scenes')
    t['glass-harbor', 'start_sec'], t['glass-harbor', 'start_tc'] = '100.0', '00:01:40:00'
    t['glass-harbor', 'written_at'] = '2026-01-01T00:00:00.000000Z'
    c.ext._reload()
    back = c.ext.LoadSidecars()
    assert back == ['glass-harbor'], back
    assert float(t['glass-harbor', 'start_sec'].val) == 110.0 and c.ext._rows['glass-harbor']['start_sec'] == 110.0, (
        t['glass-harbor', 'start_sec'].val)
    with open(_sidecar(c, 'glass-harbor'), encoding='utf-8') as f:
        written = json.load(f)['writtenAt']
    assert t['glass-harbor', 'written_at'].val == written, (t['glass-harbor', 'written_at'].val, written)
    assert c.ext.LoadSidecars() == [], 'a sidecar no newer than the table was applied again'
    yield 1


class _WallReading:
    """A running show-time reading for the test hook (_test_time): 30 fps from `start`, with the wall clock the engine
    reads at that Tick (absTime). Like an LTC or MTC input decoded up to the moment it is read, it has moved on after
    TouchDesigner held a frame up. A Timecode CHOP cannot stand in for that: one whose Index is an absTime
    expression gives, read at frame start, the value of the frame before (measured: half the reads one frame
    behind, and after a held-up frame a reading as old as that frame), and one the checks' own steps set cannot
    move while the frame is held up. Either way the source itself stalls, which the clock rightly calls a stall."""

    def __init__(self, start, tl=None, sel=None):
        """With `sel` (and tl_core `tl`): `start` is a frame count, and each reading is the label of the frame reached
        since, at the timecode's true rate, decoded as the engine decodes it (hmsf_to_seconds)."""
        self.t0, self.start, self.tl, self.sel = absTime.seconds, float(start), tl, sel

    def __float__(self):
        if self.sel is None:
            return self.start + math.floor((absTime.seconds - self.t0) * 30.0 + 1e-6) / 30.0
        tl = self.tl
        n = int(self.start) + int(math.floor((absTime.seconds - self.t0) * tl.true_fps(self.sel) + 1e-6))
        return tl.hmsf_to_seconds(*(tl.frames_to_hmsf(n, self.sel) + (self.sel,)))


def _ticks(c, n):
    """Wait for `n` more engine Ticks. `yield n` waits n TouchDesigner frames, and a held-up frame skips several
    (the frame count jumps while one Tick runs), so a check that needs the clock to have seen n readings waits so."""
    f0 = c.ext._frame
    while c.ext._frame < f0 + n:
        yield 1


def _hold_tc(tc, frame):
    """The Timecode CHOP stands on `frame` (30 fps frames from 00:00:00:00)."""
    tc.par.index.val = (frame + 0.5) / 30.0  # mid-frame: float rounding never lands on the frame before


def check_timecode_op(c):
    P, rb = c.comp.par, c.rigs['rig_b']
    tc = c.root.create(timecodeCHOP, 'tc')
    tc.nodeX, tc.nodeY, tc.viewer = 800, 0, True
    tc.par.mode, tc.par.rate, tc.par.dropframe, tc.par.indexunit = 'specifyindex', 30, False, 'seconds'
    _hold_tc(tc, 3600)  # 00:02:00:00
    P.Clocksource, P.Timecodeop, P.Offset = 'timecode', tc, 15  # + 15 frames at 30 fps = + 0.5 s
    run = _WallReading(120.5)  # 00:02:00:00 + Offset, running
    c.ext._test_time = run
    drops = c.ext.Dropouts.val
    yield from _ticks(c, 2)
    # a 30 fps timecode that runs with the wall clock, read at 60 fps: every reading comes on two Ticks (one when
    # TouchDesigner drops a frame)
    seen = []
    for k in range(62):
        seen.append((c.ext._wall, c.ext._t, c.ext.ClockState.val, c.ext.Dropouts.val))
        yield 1
    seen = seen[2:]
    # what the clock promises, whatever the frame pacing: LOCKED, no dropouts, the time never steps back and no
    # step is longer than the wall time between the two cooks plus one timecode frame (a reading that comes a cook
    # early is taken at once)
    assert all(s == 'LOCKED' for _, _, s, _ in seen), [s for _, _, s, _ in seen]
    assert all(d == drops for _, _, _, d in seen), 'dropouts while the timecode ran: %r' % [d for *_, d in seen]
    steps = [(t1 - t0, w1 - w0) for (w0, t0, _, _), (w1, t1, _, _) in zip(seen, seen[1:])]
    bad = [(round(dt, 5), round(dw, 5)) for dt, dw in steps if not -1e-9 <= dt <= dw + 1 / 30.0 + 1e-6]
    assert not bad, 'the time stepped back or jumped: %r' % bad[:8]
    smooth = sum(1 for dt, dw in steps if abs(dt - dw) < 1e-6)  # how often a step was its cook's length (shown)
    ticks = {}  # Ticks that showed each timecode frame (the time runs on within a frame)
    for _, t, _, _ in seen:
        r = math.floor((t - 0.5 - 120.0) * 30 + 1e-6)
        ticks[r] = ticks.get(r, 0) + 1
    hist = {v: list(ticks.values()).count(v) for v in sorted(set(ticks.values()))}
    _say('  timecode ran: %d Ticks over %d frames, frames by Ticks each %r, %d of %d steps one cook, largest %.5f s'
         % (len(seen), len(ticks), hist, smooth, len(steps), max(dt for dt, _ in steps)))
    assert P.Status.eval() == '', 'Status is %r' % P.Status.eval()
    # it stops: the Timecode CHOP holds the frame the reading stands on (StruKture stopped under HOLD)
    n = round((float(run) - 0.5) * 30)
    _hold_tc(tc, n)
    c.ext._test_time = 'live'
    yield from _ticks(c, 8)
    last = (c.tl.hmsf_to_seconds(n // 108000, n // 1800 % 60, n // 30 % 60, n % 30, '30')
            + c.tl.hmsf_to_seconds(0, 0, 0, 15, '30'))  # the reading as the engine makes it
    assert c.ext.ClockState.val == 'LOCKED' and c.ext.Dropouts.val == drops, (c.ext.ClockState.val,
                                                                             c.ext.Dropouts.val)
    assert c.ext._t == last and c.ext.LiveId.val == 'glass-harbor', (c.ext._t, last, c.ext.LiveId.val)
    want = c.model(c.meta, A_KEYS, _at(c, last - 110.0))  # SetTimes moved it to 110 s
    assert abs(rb.par.Hue.eval() - want) < 1e-4, 'Hue %r, model %r' % (rb.par.Hue.eval(), want)
    held = 'Timecode held at ' + c.tl.seconds_to_tc(last, '30')
    assert P.Status.eval() == held, 'Status is %r, not %r' % (P.Status.eval(), held)
    # Stalled TC freewheel: a reading that stops changing is a loss (a source that freezes when its signal goes);
    # one that runs is LOCKED without a dropout, dropped frames or not
    run = _WallReading(last + 1 / 30.0)
    c.ext._test_time = run
    yield from _ticks(c, 3)
    P.Stalledtc = 'freewheel'
    for k in range(10):
        yield 1
        assert c.ext.ClockState.val == 'LOCKED' and c.ext.Dropouts.val == drops, (c.ext.ClockState.val,
                                                                                 c.ext.Dropouts.val)
    c.ext._test_time = float(run)  # it freezes
    yield from _ticks(c, 8)
    assert c.ext.ClockState.val == 'FREEWHEEL' and c.ext.Dropouts.val == drops + 1, (
        c.ext.ClockState.val, c.ext.Dropouts.val)
    yield _frames(P.Freewheel.eval()) + 2
    yield from _ticks(c, 2)  # a Tick after Freewheel seconds
    assert c.ext.ClockState.val == 'LOST' and c.ext.Dropouts.val == drops + 1, (c.ext.ClockState.val,
                                                                               c.ext.Dropouts.val)
    c.ext._test_time = 'live'  # the Timecode CHOP again, for its rate
    P.Stalledtc = 'hold'
    P.Framerate = '25'
    yield from _ticks(c, 12)
    assert P.Status.eval() == 'Timecode is 25 fps but the set list is 30 fps.', 'Status is %r' % P.Status.eval()
    P.Framerate, P.Timecodeop, P.Offset = 'source', '', 0
    tc.destroy()
    yield 12
    assert P.Status.eval().startswith('Set Timecode OP'), 'Status is %r' % P.Status.eval()


def check_grab_gate(c):
    """Thumbnails and previews wait while show timecode runs (R18, R19): REFUSED the frame Clock Source is set to
    Timecode, while it runs, and in the first Ticks of a hold, which one held-up frame fakes for a source read a
    frame late. Allowed once the hold is established (3 Ticks and 0.2 s) and while timecode is lost; a preview from
    lost timecode stays on while a reading appears and stands still, and ends once it moves."""
    P, ext = c.comp.par, c.ext

    def ask(fn, *a):
        """'taken', 'REFUSED' (show timecode runs) or the code and message of another answer."""
        try:
            fn(*a)
            return 'taken'
        except c.tl.PayloadError as e:
            if e.code == 'REFUSED' and 'timecode is running' in e.message:
                return 'REFUSED'
            return '%s: %s' % (e.code, e.message)

    def asks():
        return [ask(ext.GrabThumb, NIGHT, 1.0), ask(ext.Preview, NIGHT, 1.0)]

    was = float(P.Position.eval())
    P.Clocksource, P.Stalledtc = 'internal', 'hold'
    yield from _ticks(c, 2)
    ext._test_time = _WallReading(4230.0)
    P.Clocksource = 'timecode'
    assert asks() == ['REFUSED', 'REFUSED'], 'set to Timecode, before a Tick on it: %r' % asks()
    yield from _ticks(c, 4)
    assert ext.ClockState.val == 'LOCKED' and not ext._clock.held, (ext.ClockState.val, ext._clock.held)
    assert asks() == ['REFUSED', 'REFUSED'], 'while it runs: %r' % asks()
    # TouchDesigner holds a frame up and the reading has not moved meanwhile (a source read a frame late): the first
    # Tick of the next frame calls it held (a step runs before the Tick of its frame, so that is the second Tick)
    ext._test_time = ext._clock.reading
    time.sleep(0.1)  # the held-up frame
    yield from _ticks(c, 2)
    assert ext._clock.held and ext._held_ticks < 3 and not ext._hold_established(), (
        ext._clock.held, ext._held_ticks)
    assert asks() == ['REFUSED', 'REFUSED'], 'one Tick into a hold: %r' % asks()
    assert ext.Status()['clock']['held'] is False
    # the hold is established: 3 Ticks and 0.2 s
    for k in range(60):
        if ext._hold_established():
            break
        yield 1
    assert ext._hold_established() and ext._held_ticks >= 3 and ext._wall - ext._held_since >= 0.2, (
        ext._held_ticks, ext._wall - ext._held_since)
    assert ext.Status()['clock']['held'] is True
    grab = ask(ext.GrabThumb, NIGHT, 1.0)  # past the gate: this scene has no picture here, or it is taken
    assert grab != 'REFUSED', 'an established hold refused a thumbnail'
    if grab == 'taken':
        yield from _ticks(c, 8)
    ext.Preview(NIGHT, 1.0)
    yield from _ticks(c, 2)
    assert ext._src == 'timecode' and ext._pv is not None and ext._pv['watch'], (ext._src, ext._pv)
    assert ext.LiveId.val == NIGHT, ext.LiveId.val
    ext.Preview(None)
    yield from _ticks(c, 2)
    assert ext._src == 'timecode' and ext.ClockState.val == 'LOCKED' and ext._hold_established(), (
        ext._src, ext.ClockState.val)  # given back as it was
    # no timecode: FREEWHEEL (it may still run: refused), then LOST (allowed)
    ext._test_time = None
    yield from _ticks(c, 2)
    assert ext.ClockState.val == 'FREEWHEEL' and asks() == ['REFUSED', 'REFUSED'], ext.ClockState.val
    yield _frames(P.Freewheel.eval()) + 2
    yield from _ticks(c, 2)
    assert ext.ClockState.val == 'LOST', ext.ClockState.val
    ext.Preview(NIGHT, 1.0, True)
    yield from _ticks(c, 2)
    assert ext._pv is not None and ext._pv['watch'] and ext._pv['tc'] is None, ext._pv
    ext._test_time = 4300.0  # a reading appears and stands still: the preview stays
    yield from _ticks(c, 4)
    assert ext._pv is not None and ext._pv['tc'] == 4300.0, ext._pv
    ext._test_time = _WallReading(4300.0 + 1 / 30.0)  # it moves: the preview ends
    yield from _ticks(c, 3)
    assert ext._pv is None and ext.ClockState.val == 'LOCKED', (ext._pv, ext.ClockState.val)
    assert P.Status.eval() == 'The preview ended: show timecode is running.', 'Status is %r' % P.Status.eval()
    ext._note_until = 0.0
    ext._test_time = 'live'
    P.Position, P.Play = was, False
    ext._refresh_status()
    yield from _ticks(c, 3)


CB = '''LOG = []
def onSceneStart(comp, scene):
\tLOG.append(('start', scene['id'], comp.name if comp else None))
def onSceneEnd(comp, scene):
\tLOG.append(('end', scene['id'], comp.name if comp else None))
'''


def check_callbacks_and_clock(c):
    P = c.comp.par
    cb = c.root.create(textDAT, 'callbacks')
    cb.nodeX, cb.nodeY, cb.viewer = 800, -200, False
    cb.text = CB
    _internal(c, NIGHT, 3.0)
    P.Callbacks = cb
    yield 3
    del cb.module.LOG[:]
    _internal(c, 'glass-harbor', 3.0)
    yield 3
    log = cb.module.LOG
    assert log == [('end', NIGHT, 'rig_a'), ('start', 'glass-harbor', 'rig_b')], log
    out = c.comp.op('out1')
    names = [ch.name for ch in out.chans()]
    assert names == ['c0', 'tl_scene', 'tl_scene_time', 'tl_tc_seconds', 'tl_locked'], names
    assert out['tl_scene'][0] == 2 and abs(out['tl_scene_time'][0] - 3.0) < 1e-6 and out['tl_locked'][0] == 1, (
        out['tl_scene'][0], out['tl_scene_time'][0], out['tl_locked'][0])
    P.Callbacks = ''
    _internal(c, NIGHT, 3.0)
    cb.destroy()
    yield 2


def check_export_mode(c):
    P, rig = c.comp.par, c.rigs['rig_a']
    _internal(c, NIGHT, 3.0)
    P.Writemode = 'export'
    yield 3
    assert rig.par.Hue.mode == ParMode.EXPORT and rig.par.Mood.mode == ParMode.EXPORT, rig.par.Hue.mode
    want = c.model(c.meta, c.scene_min['channels'][0]['keys'], _at(c, 3.0))
    assert abs(rig.par.Hue.eval() - want) < 1e-5, rig.par.Hue.eval()
    P.Writemode = 'write'
    yield 3
    assert rig.par.Hue.mode == ParMode.CONSTANT, rig.par.Hue.mode
    assert abs(rig.par.Hue.eval() - want) < 1e-5, 'write mode did not take over: %r' % rig.par.Hue.eval()


def check_between_scenes_defaults(c):
    P, rig = c.comp.par, c.rigs['rig_a']
    P.Betweenscenes = 'defaults'
    rig.par.Hue.default = 0.25
    _nowhere(c)
    yield 3
    assert rig.par.Hue.eval() == 0.25 and rig.par.Mood.eval() == 'calm', (rig.par.Hue.eval(), rig.par.Mood.eval())
    assert c.ext.LiveId.val == '', c.ext.LiveId.val
    P.Betweenscenes = 'hold'
    _internal(c, NIGHT, 3.0)


def check_status_shape(c):
    yield 2
    s = c.ext.Status()
    json.dumps(s)
    top = {'ok', 'protocol', 'component', 'td', 'project', 'projectSaved', 'name', 'rate', 'showRate', 'cookRate',
           'clock', 'active', 'preview', 'next', 'scenes', 'setlist', 'overridden', 'sceneOverlaps', 'gpu', 'output',
           'status'}
    assert set(s) == top, sorted(set(s) ^ top)
    assert s['setlist'] == [], 'a set list before StruKture sent one: %r' % s['setlist']
    assert s['sceneOverlaps'] == [], s['sceneOverlaps']
    assert s['output'] == {'w': 1920, 'h': 1080, 'aspect': round(16 / 9.0, 6), 'fit': 'fit'}, s['output']
    g = s['gpu']
    assert set(g) == {'controlCook', 'unload', 'method', 'budgetMs', 'prerollSec', 'delayFrames', 'scenes',
                      'card'}, sorted(g)
    assert all(set(x) == {'comp', 'state', 'mem_mb'} for x in g['scenes']), g['scenes']
    assert s['protocol'] == 'strukture.timeline.1' and s['rate'] == c.ext._srate, s['rate']
    assert set(s['clock']) == {'source', 'state', 'held', 'tc', 'fps', 'seconds', 'dropouts', 'glitches', 'jumps',
                               'latencyMs', 'playing', 'droppedFrames', 'droppedLastMinute'}, s['clock']
    assert s['clock']['source'] == 'internal' and s['active'] == {'id': NIGHT, 'time': 3.0}, s['active']
    keys = {'id', 'name', 'order', 'startTc', 'startSec', 'length', 'rate', 'sceneComp', 'target', 'bakeVersion',
            'bakedAt', 'baker', 'worstError', 'channels', 'keys', 'thumb', 'thumbAt', 'editedInTd', 'missing',
            'bindingsOutside'}
    assert [x['id'] for x in s['scenes']] == [NIGHT, 'glass-harbor', 'low-tide'], s['scenes']
    for x in s['scenes']:
        assert set(x) == keys, sorted(set(x) ^ keys)
        assert x['bindingsOutside'] == [], (x['id'], x['bindingsOutside'])  # each drives its own scene COMP
    assert s['scenes'][0]['rate'] == c.ext._srate and s['scenes'][0]['keys'] == 7, s['scenes'][0]


def check_bad_binding_refused(c):
    # a bindings table edited by hand: the bad binding is refused and said, the others still play
    P, rig = c.comp.par, c.rigs['rig_a']
    c.comp.op('scenes_root/bind_' + c.tl.safe_id(NIGHT))['c1', 'menu'] = '[calm'
    _nowhere(c)
    yield 2
    rig.par.Mood = 'drop'
    _internal(c, NIGHT, 5.0)
    yield 3
    assert c.ext._error == '', 'Tick failed: ' + c.ext._error
    keys = c.scene_min['channels'][0]['keys']
    assert abs(rig.par.Hue.eval() - c.model(c.meta, keys, _at(c, 5.0))) < 1e-5, 'the good binding does not play'
    assert rig.par.Mood.eval() == 'drop', 'the refused binding was written: %r' % rig.par.Mood.eval()
    want = 'Night Signal: rig_a › Mood is not driven: its menu cell in the bindings table is not a list of names.'
    assert P.Status.eval() == want, 'Status is %r' % P.Status.eval()
    c.ext.ApplyScene(c.scene_min)
    yield 3
    assert rig.par.Mood.eval() == 'build' and P.Status.eval() == '', (rig.par.Mood.eval(), P.Status.eval())


def check_empty_menu_refused(c):
    # a binding to a Menu parameter without entries (a TOP's Channel Mask) is refused when the scene binds, and
    # said; the scene's other channels still play and the Tick never fails on it
    P, rig = c.comp.par, c.rigs['rig_a']
    look = rig.create(constantTOP, 'look')
    look.nodeX, look.nodeY, look.viewer = 0, -200, True
    p = copy.deepcopy(c.scene_min)
    p['channels'][1] = {'id': 'c1', 'op': look.path, 'par': 'chanmask', 'kind': 'menu', 'menu': ['r', 'g'],
                        'lane': 'Mask', 'keys': [[0.0, 0.0, 'constant'], [4.0, 1.0, 'constant']]}
    _nowhere(c)
    yield 2
    c.ext.ApplyScene(p)
    _internal(c, NIGHT, 5.0)
    yield 3
    try:
        assert c.ext._error == '', 'Tick failed: ' + c.ext._error
        states = {b.cid: b.state for b in c.ext._binds}
        assert states == {'c0': 'driven', 'c1': 'refused'}, states
        keys = p['channels'][0]['keys']
        assert abs(rig.par.Hue.eval() - c.model(c.meta, keys, _at(c, 5.0))) < 1e-5, 'the good binding does not play'
        want = 'Night Signal: rig_a › look › Channel Mask is not driven: a Menu parameter without entries cannot be keyed.'
        assert P.Status.eval() == want, 'Status is %r' % P.Status.eval()
    finally:
        c.ext.ApplyScene(c.scene_min)
        look.destroy()
    yield 3
    assert P.Status.eval() == '' and c.ext._error == '', (P.Status.eval(), c.ext._error)


def check_tick_error_shown(c):
    P = c.comp.par

    def boom(*args):
        raise RuntimeError('check fault')

    c.ext._advance = boom  # the instance's own attribute: the next Tick fails in it (the textport shows it)
    c.ext._force = 1
    try:
        yield 3
        shown, status = P.Status.eval(), c.ext.Status()['status']
    finally:
        del c.ext._advance
    want = 'Strukture Timeline failed: RuntimeError: check fault. The textport has the details.'
    assert shown == want and status == want, (shown, status)
    yield 3
    assert P.Status.eval() == want, 'gone before it could be read: %r' % P.Status.eval()
    yield _frames(c.comp.op('ext').module.ERROR_S) + 3  # it stays long enough to read, then clears
    assert P.Status.eval() == '' and c.ext._error == '', 'not cleared: %r' % P.Status.eval()


def check_sidecar_cannot_be_written(c):
    # another program has the sidecar open (Windows refuses to replace or delete it): the bake still plays
    P, rb = c.comp.par, c.rigs['rig_b']
    _internal(c, 'glass-harbor', 5.0)
    yield 3
    assert abs(rb.par.Hue.eval() - c.model(c.meta, A_KEYS, _at(c, 5.0))) < 1e-5, rb.par.Hue.eval()
    path = _sidecar(c, 'glass-harbor')
    held = open(path, encoding='utf-8')
    try:
        r = c.ext.ApplyScene(_scene(c, 'glass-harbor', 'Glass Harbor', 2, 110, 40, 'rig_b', B_KEYS,
                                    baked='2026-12-13T15:00:00Z'))
        assert r['ok'] and r['keys'] == 3 and r.get('sidecar', '').startswith(
            'Glass Harbor: could not write its sidecar ' + os.path.basename(path)), r
        assert not [n for n in os.listdir(os.path.dirname(path)) if n.endswith('.tmp')], 'a temp file was left'
        held.seek(0)
        assert json.load(held)['channels'][0]['keys'] == A_KEYS, 'the old sidecar was damaged'
        s = c.ext.SetTimes([{'id': 'glass-harbor', 'order': 2, 'startTc': '00:01:50:00', 'startSec': 110.0,
                             'fps': '30', 'length': 30.0}])
        assert s['updated'] == ['glass-harbor'] and set(s.get('sidecar', {})) == {'glass-harbor'}, s
        assert c.ext._rows['glass-harbor']['length'] == 30.0, 'the engine did not re-read the scenes table'
        yield 3
        assert abs(rb.par.Hue.eval() - c.model(c.meta, B_KEYS, _at(c, 5.0))) < 1e-5, (
            'the new bake does not play: %r' % rb.par.Hue.eval())
        assert P.Status.eval().startswith('Glass Harbor: could not write its sidecar'), P.Status.eval()
    finally:
        held.close()
    r = c.ext.ApplyScene(_scene(c, 'glass-harbor', 'Glass Harbor', 2, 110, 40, 'rig_b', A_KEYS,
                                baked='2026-12-13T16:00:00Z'))
    assert 'sidecar' not in r, r
    yield 3
    assert P.Status.eval() == '', 'Status is %r' % P.Status.eval()
    assert abs(rb.par.Hue.eval() - c.model(c.meta, A_KEYS, _at(c, 5.0))) < 1e-5, rb.par.Hue.eval()
    # a sidecar that cannot be deleted would bring a removed scene back on the next start: said
    c.ext.ApplyScene(_scene(c, 'paper-moons', 'Paper Moons', 9, 300, 10, 'rig_c', B_KEYS))
    pm = _sidecar(c, 'paper-moons')
    held = open(pm, encoding='utf-8')
    try:
        r = c.ext.RemoveScene('paper-moons')
    finally:
        held.close()
    assert r['ok'] and r.get('sidecar', '').startswith('Paper Moons was removed, but its sidecar'), r
    sid = c.tl.safe_id('paper-moons')
    assert c.comp.op('scenes').row('paper-moons') is None and c.comp.op('scenes_root/scene_' + sid) is None, (
        'the scene was not removed')
    yield 2
    assert P.Status.eval() == r['sidecar'], 'Status is %r' % P.Status.eval()
    os.remove(pm)
    yield 12
    assert P.Status.eval() == '', 'Status is %r' % P.Status.eval()


def check_missing_par(c):
    P = c.comp.par
    p = _scene(c, 'low-tide', 'Low Tide', 3, 150, 50, 'rig_c', B_KEYS)
    p['channels'][0]['par'] = 'Glow'
    c.ext.ApplyScene(p)
    yield 2
    want = 'Glow: %s has no parameter named Glow. Add it, or relink the lane in StruKture.' % c.rigs['rig_c'].path
    assert P.Status.eval() == want, 'Status is %r' % P.Status.eval()


def check_remove_scene(c):
    sid = c.tl.safe_id('low-tide')
    r = c.ext.RemoveScene('low-tide')
    assert r == {'ok': True, 'id': 'low-tide'}, r
    root = c.comp.op('scenes_root')
    assert not [n for n in ('scene_', 'bind_', 'index_') if root.op(n + sid)], 'scene ops left behind'
    assert c.comp.op('scenes').row('low-tide') is None, 'scenes row left behind'
    assert not os.path.exists(_sidecar(c, 'low-tide')), 'the sidecar would bring it back'
    assert c.rigs['rig_c'].allowCooking, 'its COMP was left switched off'
    assert _payload_error(c.ext.RemoveScene, 'low-tide').code == 'NOT_FOUND'
    yield 2
    assert c.comp.par.Status.eval() == '', 'Status is %r' % c.comp.par.Status.eval()


def check_show_clock(c):
    """The internal show clock: GO FROM SCENE, LOOP SCENE, through a gap into the next scene, PAUSE, STOP back to where
    it started; leaving it while it plays takes a second click; the strip only scrubs it (or a preview)."""
    P, ext = c.comp.par, c.ext
    P.Clocksource, P.Play = 'internal', False
    yield from _ticks(c, 2)
    ext.SelectScene('glass-harbor')
    assert P.Scene.eval() == 'glass-harbor', P.Scene.eval()
    assert ext.Go() == {'ok': True}
    yield from _ticks(c, 6)
    assert ext._show.playing and P.Play.eval() and ext.LiveId.val == 'glass-harbor', (ext._show.playing,
                                                                                      ext.LiveId.val)
    assert 110.0 < ext._t < 111.0, ext._t
    ext.SetLoop(True)
    ext.Locate(149.9)
    yield _frames(0.3)
    assert 110.0 <= ext._t < 110.5 and ext.LiveId.val == 'glass-harbor', ('LOOP SCENE', ext._t)
    ext.SetLoop(False)
    ext.Locate(199.9)  # the last scene before the gap ends at 200
    yield _frames(0.3)
    assert ext._t > 200.0 and ext.LiveId.val == '', ('into the gap', ext._t, ext.LiveId.val)
    ext.Locate(4199.8)  # it plays on through the gap into Night Signal
    yield _frames(0.4)
    assert ext._t > 4200.0 and ext.LiveId.val == NIGHT, ('out of the gap', ext._t, ext.LiveId.val)
    ext.Pause()
    yield 2
    t = ext._t
    yield 3
    assert not ext._show.playing and ext._t == t, 'PAUSE'
    ext.Play()  # PLAY from here: STOP comes back here
    yield 6
    assert ext._t > t
    ext.Stop()
    yield 2
    assert not ext._show.playing and P.Position.eval() == t and ext.LiveId.val == NIGHT, ('STOP', P.Position.eval(), t)
    ext.Play()
    yield 2
    r = ext.SetClockSource('timecode')
    assert r == {'ok': False, 'confirm': True} and 'again within 2 s' in P.Status.eval(), (r, P.Status.eval())
    assert ext.SetClockSource('timecode') == {'ok': True}
    ext._test_time = 149.2
    yield from _ticks(c, 3)
    assert P.Clocksource.eval() == 'timecode' and ext._src == 'timecode', P.Clocksource.eval()
    r = ext.Scrub(120.0)
    assert r['ok'] is False and r['error'].startswith('Timecode drives the show'), r
    ext._note_until = 0.0
    P.Play = False
    ext.SelectScene(None)
    yield from _ticks(c, 8)


def check_glitches_and_latency(c):
    """Garbled LTC: an impossible frame and one reading far away are refused (counted), the time runs on; a real jump
    lands once its readings continue each other; Latency (ms) runs the reading ahead while it runs."""
    P, ext = c.comp.par, c.ext
    P.Clocksource = 'timecode'
    run = _WallReading(120.5)
    ext._test_time = run
    yield from _ticks(c, 8)
    g0, d0 = ext._clock.glitches, ext._clock.dropouts
    ext._test_time = ('bad', 0, 2, 0, 31)  # frame 31 at 30 fps
    yield from _ticks(c, 1)
    ext._test_time = float(run) + 3600.0  # a plausible reading an hour away, once
    yield from _ticks(c, 1)
    far = ext._t
    ext._test_time = run
    yield from _ticks(c, 16)  # a candidate nothing goes on from is a glitch once Clock.GRACE frames passed
    assert ext._clock.glitches == g0 + 2 and ext._clock.dropouts == d0, (ext._clock.glitches - g0,
                                                                         ext._clock.dropouts - d0)
    assert far < 1000.0 and ext.ClockState.val == 'LOCKED' and abs(ext._t - float(run)) < 3 / 30.0, (far, ext._t)
    assert ext.Status()['clock']['glitches'] == ext._clock.glitches
    jump = _WallReading(4210.0)  # a real jump (a song change): readings that continue each other
    ext._test_time = jump
    yield from _ticks(c, 10)
    assert abs(ext._t - float(jump)) < 2 / 30.0 and ext.LiveId.val == NIGHT, (ext._t, float(jump))
    r = ext.SetLatency(150.0)
    assert r['clock']['latencyMs'] == 150.0 and P.Latency.eval() == 150.0, r['clock']
    yield from _ticks(c, 3)
    d = ext._t - float(jump)
    assert 0.15 - 2 / 30.0 < d < 0.15 + 2 / 30.0, 'latency: ahead by %.4f s' % d
    ext.SetLatency(0.0)
    ext._test_time = 149.2
    yield from _ticks(c, 8)


def check_artnet(c):
    """Art-Net: ArtTimeCode over real UDP (the UDP In DAT, on Art-Net Port) and from OnArtnet drives the clock like
    LTC; the port is open only while Art-Net is the source; an ArtDmx packet is not timecode; silence is a dropout."""
    import socket
    P, ext, tl = c.comp.par, c.ext, c.tl
    u = c.comp.op('artnet')
    assert not u.par.active.eval(), 'the Art-Net port is open while another source drives'
    ext._test_time = 'live'
    P.Clocksource = 'artnet'
    yield from _ticks(c, 2)
    assert u.par.active.eval() and int(u.par.port.eval()) == 16454, (u.par.active.eval(), u.par.port.eval())
    assert P.Status.eval().startswith('Waiting for Art-Net timecode on UDP port 16454'), P.Status.eval()
    n0 = ext._art_packets
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        for _ in range(30):  # ArtDmx until the port is open (a UDP In DAT binds a frame or two after it is turned on)
            s.sendto(b'Art-Net\x00\x00\x50' + bytes(10), ('127.0.0.1', 16454))
            yield 1
            if u.numRows > 0:
                break
        assert u.numRows > 0, 'nothing arrived on UDP port 16454'
        yield 2
        assert ext._art_packets == n0, 'an ArtDmx packet was taken for timecode'
        s.sendto(tl.art_timecode_packet(0, 1, 50, 0, 3), ('127.0.0.1', 16454))
        for _ in range(20):
            yield 1
            if ext._art_packets > n0:
                break
    finally:
        s.close()
    assert ext._art_packets == n0 + 1, 'ArtTimeCode packets taken: %d' % (ext._art_packets - n0)
    f0, last = absTime.seconds, None
    for k in range(40):  # a 30 fps sender from 00:01:50:15 (Glass Harbor)
        fr = int((absTime.seconds - f0) * 30.0) + 15
        ext.OnArtnet(tl.art_timecode_packet(0, 1, 50 + fr // 30, fr % 30, 3))
        last = 110.0 + fr / 30.0
        yield 1
    assert ext.ClockState.val == 'LOCKED' and ext.LiveId.val == 'glass-harbor', (ext.ClockState.val,
                                                                                ext.LiveId.val)
    assert -1 / 30.0 <= ext._t - last <= 3 / 30.0, (ext._t, last)
    st = ext.Status()['clock']
    assert st['source'] == 'artnet' and st['fps'] == '30', st
    d0 = ext._clock.dropouts
    yield _frames(0.6)  # silence: no packet for longer than ARTNET_STALE
    assert ext.ClockState.val in ('FREEWHEEL', 'LOST') and ext._clock.dropouts == d0 + 1, (ext.ClockState.val,
                                                                                          ext._clock.dropouts)
    P.Clocksource = 'timecode'
    ext._test_time = 149.2
    yield from _ticks(c, 3)
    assert not u.par.active.eval(), 'the Art-Net port stayed open'
    yield from _ticks(c, 6)


def _song(sid, name, order, comp=None):
    return {'id': sid, 'name': name, 'order': order, 'startTc': '00:0%d:00:00' % order, 'startSec': 60.0 * order,
            'length': 50.0, 'sceneComp': comp}


def check_setlist(c):
    """POST setlist and status.setlist: a COMP given in TouchDesigner stands until StruKture adopts it."""
    e, tl = c.ext, c.tl
    b, rc = c.rigs['rig_b'].path, c.rigs['rig_c'].path
    songs = [_song('glass-harbor', 'Glass Harbor', 0, b), _song('paper-moons', 'Paper Moons', 1),
             _song('low-tide', 'Low Tide', 2, rc)]
    assert e.SetSetlist(tl.validate_setlist({'protocol': tl.PROTOCOL, 'songs': songs})) == {'ok': True}
    st = {x['id']: x for x in e.Status()['setlist']}
    assert list(st) == ['glass-harbor', 'paper-moons', 'low-tide'], list(st)
    assert st['paper-moons']['sceneComp'] is None and st['paper-moons']['assignedAt'] is None, st['paper-moons']
    assert st['glass-harbor']['sceneComp'] == b and st['glass-harbor']['assignedBy'] == 'strukture'
    rows = e.SongRows()
    assert [r[0] for r in rows][:3] == ['glass-harbor', 'paper-moons', 'low-tide'], [r[0] for r in rows]
    assert rows[1][2] is None and rows[0][2] is not None, 'baked / not baked rows'
    r = e.AssignScene('paper-moons', c.comp.path)
    assert r.get('ok') is False, 'its own component taken as a scene COMP'
    r = e.AssignScene('paper-moons', c.rigs['rig_a'].path)
    assert r.get('ok'), r
    st = {x['id']: x for x in e.Status()['setlist']}
    assert st['paper-moons']['sceneComp'] == c.rigs['rig_a'].path and st['paper-moons']['assignedBy'] == 'td'
    e.SetSetlist(tl.validate_setlist({'protocol': tl.PROTOCOL, 'songs': songs}))  # StruKture has not looked yet
    assert e.Song('paper-moons')['assignedBy'] == 'td', e.Song('paper-moons')
    adopted = [dict(x, sceneComp=c.rigs['rig_a'].path) if x['id'] == 'paper-moons' else x for x in songs]
    e.SetSetlist(tl.validate_setlist({'protocol': tl.PROTOCOL, 'songs': adopted}))
    assert e.Song('paper-moons')['assignedBy'] == 'strukture', e.Song('paper-moons')
    assert json.loads(c.comp.op('setlist').text)['songs'][1]['sceneComp'] == c.rigs['rig_a'].path
    yield 1


def check_scene_template(c):
    """+ NEW / scenecomp / GENERATE SCENE: the 2D and 3D scene templates (scene_templates: out1 at the output size,
    no errors, no Light COMP but the palette camera's own, which render1 takes), Custom (a Template COMP), template
    False, Default Template."""
    e, P = c.ext, c.comp.par
    P.Scenesroot = c.root
    made, issues = [], []
    try:
        mod = e.Templates()
        if mod is None:  # the kit has no scene_templates.py yet: 2D / 3D are refused, said
            err = _payload_error(e.MakeSceneComp, 'Paper Moons', '2d')
            assert err.code == 'REFUSED' and 'scene templates' in err.message, (err.code, err.message)
            _say('  no scene_templates in this kit: 2D / 3D refused, as they should be')
        else:
            for kind in mod.KINDS:
                t0 = time.perf_counter()
                r = e.MakeSceneComp('Paper Moons', kind)
                ms = (time.perf_counter() - t0) * 1000.0
                made.append(op(r['path']))
                n = made[-1]
                assert r['template'] == kind and n.parent() == c.root, r
                yield 3
                o = n.op('out1')
                assert o is not None and o.isTOP, '%s: no out1 TOP' % kind
                assert (o.width, o.height) == (P.Resw.eval(), P.Resh.eval()), (kind, o.width, o.height)
                # no Light COMP made from code; the palette camera's own light (TouchDesigner's) is allowed
                cam = n.op('camera')
                lights = [x.path for x in n.findChildren(type=COMP)
                          if x.OPType in ('lightCOMP', 'environmentlightCOMP')
                          and not (cam is not None and cam.OPType == 'cameraCOMP' and x.path.startswith(cam.path + '/'))]
                if lights:  # said at the end: the rest still runs
                    issues.append('%s: a Light COMP in the template: %s' % (kind, ', '.join(lights)))
                own = cam.op('renderView/light1') if cam is not None else None
                if own is not None and own not in (n.op('render1').par.lights.evalOPs() if n.op('render1') else []):
                    issues.append('%s: render1 does not take the camera light %s' % (kind, own.path))
                errs = [x for x in n.findChildren() if x.errors()]
                assert not errs, '%s: errors in %r' % (kind, [(x.path, x.errors()) for x in errs[:3]])
                fx = [p.name for p in n.customPars if p.page.name == 'Scene CTRL']
                assert fx[:10] == ['Fx%d' % k for k in range(1, 11)], (kind, fx)
                _say('  %s template: built in %.0f ms, out1 %dx%d, no errors' % (kind, ms, o.width, o.height))
        r = e.MakeSceneComp('Paper Moons', False)
        made.append(op(r['path']))
        assert made[-1].name.startswith('Paper_Moons') and not made[-1].children, 'template False: not empty'
        P.Defaulttemplate = 'custom'
        err = _payload_error(e.MakeSceneComp, 'x')  # Custom with nothing set
        assert err.code == 'REFUSED' and 'Custom template' in err.message, (err.code, err.message)
        P.Templatecomp = c.rigs['rig_a']
        r = e.MakeSceneComp('Low Tide')
        made.append(op(r['path']))
        assert r['template'] == 'custom' and [p.name for p in made[-1].customPars] == ['Hue', 'Mood'], \
            'not a copy of the Template COMP'
        P.Templatecomp = c.root  # holds Scenes Root: refused
        err = _payload_error(e.MakeSceneComp, 'x')
        assert err.code == 'REFUSED', err.code
        P.Templatecomp = c.rigs['rig_a']
        r = e.GenerateScene('custom', 'Paper Moons', 'paper-moons', confirm=False)
        assert r.get('ok') and r['song'] == 'paper-moons', r
        made.append(op(r['path']))
        assert e.Song('paper-moons')['sceneComp'] == made[-1].path and e.Song('paper-moons')['assignedBy'] == 'td'
        assert e.GenerateScene('4d', 'x').get('ok') is False
        assert e.GenerateScene('custom', 'x', 'no-such-song').get('ok') is False
        assert not issues, '; '.join(issues)
    finally:
        P.Templatecomp = ''
        P.Defaulttemplate = '2d'
        for m in made:
            if m is not None and m.valid:
                m.destroy()
        P.Scenesroot = '..'
    yield 1


def _tops(rig, n, size=128, lock_last=False):
    """n Noise TOPs into an Out TOP inside `rig` (a stand-in scene's picture); the last locked when asked."""
    made = []
    for k in range(n):
        t = rig.create(noiseTOP, 'gpu_noise%d' % k)
        t.par.outputresolution = 'custom'
        t.par.resolutionw = t.par.resolutionh = size
        t.nodeX, t.nodeY = 150 * k, -300
        made.append(t)
    o = rig.create(outTOP, 'out1')
    o.nodeX, o.nodeY = 150 * n, -300
    o.inputConnectors[0].connect(made[-1])
    made.append(o)
    for t in made:
        t.cook(force=True)
    if lock_last:
        made[0].lock = True
    return made


def check_gpu_unload(c):
    """Control Cook + Unload GPU: a scene COMP off screen releases its TOPs Unload Delay frames later (a locked one
    keeps its data); one that comes back first cancels it; Immediate in one frame, Progressive over several within
    its budget; the live scene's COMP is never touched."""
    e, P = c.ext, c.comp.par
    ra, rb = c.rigs['rig_a'], c.rigs['rig_b']
    made = _tops(ra, 6, lock_last=True) + _tops(rb, 2)
    a, b = ra.path, rb.path
    try:
        P.Controlcook, P.Unloadgpu, P.Unloaddelay, P.Unloadmethod = True, True, 6, 'immediate'
        _internal(c, NIGHT, 1.0)  # rig_a live
        yield 4
        assert e.GpuState(a) == 'live', e.GpuState(a)
        mem0 = e.GpuMemory(True).get(a)
        was = e._unloader.info.get(a)  # an unload of rig_a in an earlier check
        _internal(c, 'glass-harbor', 5.0)  # rig_b live, rig_a off screen: its delay runs
        yield 3
        assert e.GpuState(a) == 'unloading' and e._unloader.pending(a, e._frame) > 0, e.GpuState(a)
        assert ra.allowCooking and e.GpuMemory(True).get(a) == mem0, 'its delay runs: it must keep cooking, and its memory'
        _internal(c, NIGHT, 2.0)  # back within the delay: cancelled
        yield 3
        assert e.GpuState(a) == 'live' and e._unloader.pending(a, e._frame) is None, 'a jump back did not cancel'
        assert e._unloader.info.get(a) is was, 'it unloaded before its delay ran out'
        _internal(c, 'glass-harbor', 5.0)
        yield 12
        info = e._unloader.info.get(a)
        assert e.GpuState(a) == 'unloaded' and info and info['frames'] == 1, (e.GpuState(a), info)
        assert info['items'] == 6, 'the locked TOP was released too: %r' % info  # 6 noise + out1, one locked
        assert made[0].lock and e.GpuState(b) == 'live' and not ra.allowCooking, (e.GpuState(b), ra.allowCooking)
        mem1 = e.GpuMemory(True).get(a)
        _say('  immediate: %d TOPs in %d frame, worst %.3f ms; rig_a %s MB -> %s MB (locked TOP kept)' % (
            info['items'], info['frames'], info['worst'], mem0, mem1))
        P.Unloadmethod, P.Unloadbudget = 'progressive', 0.05
        _internal(c, NIGHT, 1.0)
        yield 4
        assert e.GpuState(a) == 'live' and e._unloader.method == 'progressive'
        real = e._release

        def slow(o):  # a 128 px TOP releases in microseconds: each made to take 0.1 ms, past the 0.05 ms budget
            t = time.perf_counter() + 0.0001
            real(o)
            while time.perf_counter() < t:
                pass
        e._release = slow
        _internal(c, 'glass-harbor', 5.0)
        yield 20
        del e._release
        info = e._unloader.info.get(a)
        assert e.GpuState(a) == 'unloaded' and info['frames'] == info['items'] == 6, info
        _say('  progressive (0.05 ms budget, 0.1 ms a TOP): %d TOPs over %d frames, worst %.3f ms a frame' % (
            info['items'], info['frames'], info['worst']))
        st = e.Status()['gpu']
        assert st['method'] == 'progressive' and st['delayFrames'] == 6, st
        assert {s['comp']: s['state'] for s in st['scenes']}.get(a) == 'unloaded', st['scenes']
        P.Unloadgpu = False
        yield 2
        assert not e._unloader.active and not e._unloader.busy
    finally:
        e.__dict__.pop('_release', None)
        made[0].lock = False
        for t in made:
            if t.valid:
                t.destroy()
        P.Unloadgpu, P.Unloaddelay, P.Unloadmethod, P.Unloadbudget = True, 30, 'progressive', 1.0
    yield 1


def check_nested_scene_comps(c):
    """A song whose scene COMP holds another song's: both cook while either plays (the live scene never blacks out),
    sceneOverlaps says it, the bake reply warns, the outer one is never unloaded."""
    e, P = c.ext, c.comp.par
    outer = c.root.create(baseCOMP, 'nest')
    inner = outer.create(baseCOMP, 'inner')
    for r in (outer, inner):
        pg = r.appendCustomPage('Look')
        pg.appendFloat('Hue')
    c.rigs['nest'], c.rigs['inner'] = outer, inner
    try:
        r1 = e.ApplyScene(_scene(c, 'mara-vell', 'Mara Vell', 5, 300, 20, 'nest', A_KEYS))
        r2 = e.ApplyScene(_scene(c, 'juno-hale', 'Juno Hale', 6, 330, 20, 'inner', B_KEYS))
        assert r1.get('ok') and r2.get('ok'), (r1, r2)
        assert r2.get('warnings') and 'inside the scene COMP of Mara Vell' in r2['warnings'][0], r2
        ov = e.Status()['sceneOverlaps']
        assert ov == [{'song': 'mara-vell', 'comp': outer.path, 'contains': ['juno-hale']}], ov
        _internal(c, 'juno-hale', 5.0)  # the inner one live: the outer (off screen) must cook
        yield 4
        assert outer.allowCooking and inner.allowCooking, 'the COMP holding the live scene stopped cooking'
        assert e.GpuState(outer.path) == 'live', e.GpuState(outer.path)
        P.Unloaddelay = 2
        yield 8
        assert outer.path not in e._unloader.info, 'the COMP holding the live scene was unloaded'
        _internal(c, NIGHT, 1.0)
        yield 12  # their delay (2 frames) and release, then cooking off
        assert not outer.allowCooking and not inner.allowCooking, 'both off screen, still cooking'
    finally:
        P.Unloaddelay = 30
        for sid in ('mara-vell', 'juno-hale'):
            if sid in e._rows:
                e.RemoveScene(sid)
        c.rigs.pop('nest', None)
        c.rigs.pop('inner', None)
        outer.destroy()
    yield 2
    assert e.Status()['sceneOverlaps'] == [], e.Status()['sceneOverlaps']


def check_output_format(c):
    """Resolution, Aspect, Fit: Resw / Resh / Aspect follow (op.Strukture), the program renders at it, thumbnails
    and the live picture take its aspect; status output."""
    e, P = c.ext, c.comp.par
    pf, tf, lf = c.comp.op('program_fit'), c.comp.op('thumb_fit'), c.comp.op('display/live_fit')
    try:
        assert e.Status()['output'] == {'w': 1920, 'h': 1080, 'aspect': round(16 / 9.0, 6), 'fit': 'fit'}
        assert e.SetSetting('Resolution', '1080x1920').get('ok')
        yield 2
        assert (P.Resw.eval(), P.Resh.eval()) == (1080, 1920), (P.Resw.eval(), P.Resh.eval())
        assert (pf.par.resolutionw.eval(), pf.par.resolutionh.eval()) == (1080, 1920)
        assert (tf.par.resolutionw.eval(), tf.par.resolutionh.eval()) == (180, 320)
        assert (lf.par.resolutionw.eval(), lf.par.resolutionh.eval()) == (405, 720)
        e.SetSetting('Resolution', '1920x1080')
        e.SetSetting('Aspectmode', '4x3')
        e.SetSetting('Fit', 'fill')
        yield 2
        assert (P.Resw.eval(), P.Resh.eval(), P.Aspect.eval()) == (1440, 1080, round(4 / 3.0, 6))
        assert pf.par.fit.eval() == 'fitoutside' and tf.par.fit.eval() == 'fitoutside', pf.par.fit.eval()
        assert e.Status()['output'] == {'w': 1440, 'h': 1080, 'aspect': round(4 / 3.0, 6), 'fit': 'fill'}
        e.SetSetting('Resolution', 'custom')
        e.SetSetting('Aspectmode', 'auto')
        e.SetSetting('Customw', 1000)
        e.SetSetting('Customh', 800)
        yield 2
        assert (P.Resw.eval(), P.Resh.eval()) == (1000, 800) and P.Customw.enable, (P.Resw.eval(), P.Resh.eval())
        assert c.comp.par.opshortcut.eval() in ('Strukture', ''), c.comp.par.opshortcut.eval()
    finally:
        for n, v in (('Resolution', '1920x1080'), ('Aspectmode', 'auto'), ('Fit', 'fit'), ('Customw', 1920),
                     ('Customh', 1080)):
            getattr(P, n).val = v
    yield 2
    assert (P.Resw.eval(), P.Resh.eval()) == (1920, 1080)


def check_gpu_strip(c):
    """The GPU strip: the card's figures (nvml, else the Perform CHOP), only changed cells written, DROPS reset by a
    click; idle cost per frame with the display open."""
    e, P = c.ext, c.comp.par
    d = e._display
    mon = e.Gpu
    assert mon is not None, 'no GPU monitor (tl_gpu)'
    d._is_open = lambda: True
    d._n = 0
    try:
        P.Clocksource, P.Play = 'internal', False
        yield 40
        assert mon.card is not None and mon.source in ('nvml', 'td'), (mon.source, mon.card)
        o = d.o
        assert o['g_fps_v'].par.text.eval() != 'n/a' and o['gpu_strip'].par.display.eval(), o['g_fps_v'].par.text.eval()
        mon.drops = 7
        mon._last = None
        yield 3
        assert o['g_drops_v'].par.text.eval() == '7', o['g_drops_v'].par.text.eval()
        e.OnHud('g_drops', o['g_drops'])
        yield 3
        assert mon.drops == 0 and o['g_drops_v'].par.text.eval() == '0', o['g_drops_v'].par.text.eval()
        ticks = []
        for _ in range(120):
            yield 1
            ticks.append(e.TickMs)
        avg = sum(ticks) / len(ticks)
        P.Gpustrip = False
        yield 3
        assert not o['gpu_strip'].par.display.eval()
        ticks = []
        for _ in range(120):
            yield 1
            ticks.append(e.TickMs)
        base = sum(ticks) / len(ticks)
        _say('  GPU strip (%s, %s): idle tick with the display open %.4f ms a frame with the strip, %.4f without '
             '(the strip %.4f ms)' % (mon.source, mon.card.get('name'), avg, base, avg - base))
        assert avg - base < 0.05, 'the strip costs %.4f ms a frame' % (avg - base)
        e.OnHud('set_btn')
        e.OnHud('tab_gpu')
        yield 2
        assert o['set_gpu'].par.display.eval() and 'SCENE COMP' in o['s_gpu_readout'].par.text.eval()
        e.OnHud('set_gen')
        yield 2
        assert d._gen is not None and o['gen'].par.display.eval(), 'GENERATE SCENE did not open'
        e.OnHud('gen_k_3d')
        yield 1
        assert d._gen['kind'] == '3d'
        e.OnHud('esc')
        yield 1
        assert d._gen is None and not o['gen'].par.display.eval()
        e.OnHud('set_close')
        yield 1
    finally:
        P.Gpustrip = True
        del d._is_open
        d._open = False
    yield 1


def check_tox_load(c):
    """A dropped .tox (REPLACE / KEEP BOTH) and ADD SCENES FROM FOLDER: matched by name, reviewed, applied."""
    e, P = c.ext, c.comp.par
    P.Scenesroot = c.root
    folder = os.path.join(c.tmp, 'tox')
    os.makedirs(folder, exist_ok=True)
    c.rigs['rig_a'].save(os.path.join(folder, 'Paper Moons v2.tox'))
    c.rigs['rig_b'].save(os.path.join(folder, 'glass_harbor.tox'))
    c.rigs['rig_c'].save(os.path.join(folder, 'unrelated.tox'))
    rb = c.rigs['rig_b'].path
    before = set(o.name for o in c.root.children)
    try:
        assert e.DropAccept(c.rigs['rig_a']) and not e.DropAccept(c.comp) and not e.DropAccept(c.comp.op('display'))
        assert e.DropAccept(os.path.join(folder, 'glass_harbor.tox')) and not e.DropAccept(os.path.join(folder, 'x.toe'))
        r = e.ScanFolder(folder)
        assert r == {'ok': True, 'files': 3, 'matched': 2}, r
        pick = e._review['pick']
        assert pick == {'Paper Moons v2.tox': 'paper-moons', 'glass_harbor.tox': 'glass-harbor'}, pick
        r = e.ApplyReview()
        assert r.get('ok') and len(r['loaded']) == 2, r
        pm = c.root.op('Paper_Moons')
        assert pm is not None and e.Song('paper-moons')['sceneComp'] == pm.path, e.Song('paper-moons')
        assert [p.name for p in pm.customPars] == ['Hue', 'Mood'], 'not the .tox'
        gh = c.root.op('Glass_Harbor')
        assert gh is not None and e._rows['glass-harbor']['scene_comp'] == gh.path, 'the baked scene did not follow'
        r = e.DropOnSong('paper-moons', os.path.join(folder, 'Paper Moons v2.tox'))
        assert r == {'ok': False, 'ask': 'Paper_Moons'} and e._ask is not None, r
        r = e.AnswerAsk('keep')
        assert r.get('ok') and r['path'].endswith('/Paper_Moons_2') and e._ask is None, r
        x = pm.nodeX
        e.DropOnSong('paper-moons', os.path.join(folder, 'Paper Moons v2.tox'))
        r = e.AnswerAsk('replace')
        assert r.get('ok') and r['path'].endswith('/Paper_Moons') and c.root.op('Paper_Moons').nodeX == x, r
        # glass-harbor's scene COMP is Glass_Harbor now, its bindings still drive rig_b: Status says so
        st = {x['id']: x for x in e.Status()['scenes']}
        assert st['glass-harbor']['bindingsOutside'] == [rb], st['glass-harbor']['bindingsOutside']
        r = e.DropOnSong('glass-harbor', c.rigs['rig_b'])
        assert r.get('ok') and e.Song('glass-harbor')['sceneComp'] == rb and \
            e._rows['glass-harbor']['scene_comp'] == rb, r
        st = {x['id']: x for x in e.Status()['scenes']}
        assert st['glass-harbor']['bindingsOutside'] == [], st['glass-harbor']['bindingsOutside']
        yield from _folder_browse(c, e, P, folder)
        yield from _replace_live(c, e, P, folder)
    finally:
        e.__dict__.pop('_choose_folder', None)
        P.Play, P.Scenesfolder = False, ''
        e.CloseReview()
        if e._rows.get('glass-harbor', {}).get('scene_comp') != rb:
            e.SetSceneComp('glass-harbor', rb)
        if 'mara-vell' in e._rows:
            e.RemoveScene('mara-vell')
        for o in list(c.root.children):
            if o.name not in before:
                o.destroy()
        P.Scenesroot = '..'
    yield 1


def _folder_browse(c, e, P, folder):
    """ADD SCENES FROM FOLDER through its buttons, the folder dialog answered by a stand-in: an empty Scenes Folder
    opens it at the project's folder, OK sets the folder and opens the review, Cancel changes nothing, a folder with
    no song's name says so, a running show opens no dialog (a typed folder still works), a dropped folder scans."""
    asked = []

    def chooser(answer):
        def ask(title, start):
            asked.append((title, start))
            return answer
        return ask

    d = e._display
    assert d is not None, 'no display'
    e.CloseReview()
    P.Scenesfolder = ''
    e._choose_folder = chooser(folder)
    e.OnHud('sl_folder')
    assert asked == [('Folder of scene .tox files', project.folder)], asked
    assert P.Scenesfolder.eval() == folder and e._review is not None and len(e._review['files']) == 3, (
        P.Scenesfolder.eval(), e._review)
    e.CloseReview()
    e._choose_folder = chooser(None)  # Cancel: from the folder set, nothing changes
    e.OnHud('s_scan_0')
    assert asked[-1] == ('Folder of scene .tox files', folder) and P.Scenesfolder.eval() == folder, asked[-1]
    assert e._review is None, 'Cancel opened the review'
    other = os.path.join(c.tmp, 'tox_none')
    os.makedirs(other, exist_ok=True)
    c.rigs['rig_c'].save(os.path.join(other, 'zzz.tox'))
    e._choose_folder = chooser(other)
    e.OnHud('s_scbrowse')  # BROWSE beside SCENES FOLDER: the same
    assert P.Scenesfolder.eval() == other and e._review is not None and not e._review['match'], e._review
    d._review_view(e._review)
    hint = d.o['rv_hint'].par.text.eval()
    assert hint.startswith('No file name matched a song: pick a song for each file'), hint
    e.CloseReview()
    # the show runs: no dialog (it would pause TouchDesigner), the Note says why; a typed folder is still reviewed
    _internal(c, 'glass-harbor', 0.5, play=True)
    yield from _ticks(c, 3)
    assert e._running(), 'the internal clock does not run'
    n = len(asked)
    P.Scenesfolder = ''
    e._choose_folder = chooser(folder)
    r = e.BrowseScenesFolder()
    assert len(asked) == n and r == {'ok': False, 'error': e.FOLDER_BUSY, 'dialog': False}, (asked[n:], r)
    assert e._note == e.FOLDER_BUSY, e._note
    P.Scenesfolder = folder
    r = e.BrowseScenesFolder()
    assert len(asked) == n and r.get('ok') and r['files'] == 3 and e._review is not None, r
    e.CloseReview()
    P.Play = False
    yield from _ticks(c, 2)
    # a folder dropped on the display (a .tox is not a folder)
    P.Scenesfolder = ''
    assert e.FolderOf(folder) == folder and e.FolderOf(os.path.join(folder, 'glass_harbor.tox')) is None
    assert d.drop(c.comp.op('display'), [folder], False), 'the display refuses a folder'
    assert not d.drop(c.comp.op('display'), [os.path.join(folder, 'glass_harbor.tox')], False), \
        'a .tox off a song row was taken'
    d.drop(c.comp.op('display'), [folder], True)
    assert P.Scenesfolder.eval() == folder and e._review is not None and len(e._review['files']) == 3, e._review
    e.CloseReview()
    e.__dict__.pop('_choose_folder', None)
    P.Scenesfolder = ''


def _replace_live(c, e, P, folder):
    """REPLACE of the live scene's COMP while the show runs: the drop's answer takes a second click within 2 s; the
    .tox loaded under the same path is another operator, and the scene drives it at once. A scene COMP picked from
    the display while the show runs takes a second pick too."""
    mv = c.root.copy(c.rigs['rig_c'], name='Mara_Vell')
    mv.nodeX, mv.nodeY = 900, 200
    mv.par.Hue = 0.9  # what the .tox brings: the scene's keys replace it once it drives the new COMP
    mv.save(os.path.join(folder, 'Mara Vell.tox'))
    c.rigs['mara'] = mv
    keys = [[0.0, 0.25, 'constant'], [1.5, 0.75, 'constant']]
    try:
        p = _scene(c, 'mara-vell', 'Mara Vell', 20, 900.0, 4.0, 'mara', keys)
    finally:
        del c.rigs['mara']
    e.ApplyScene(p)
    _internal(c, 'mara-vell', 0.5, play=True)
    yield from _ticks(c, 3)
    assert e.LiveId.val == 'mara-vell' and abs(mv.par.Hue.eval() - 0.25) < 1e-6, (e.LiveId.val, mv.par.Hue.eval())
    old_id = mv.id
    r = e.DropOnSong('mara-vell', os.path.join(folder, 'Mara Vell.tox'))
    assert r == {'ok': False, 'ask': 'Mara_Vell'}, r
    r = e.AnswerAsk('replace')
    assert r == {'ok': False, 'confirm': True} and e._ask is not None and c.root.op('Mara_Vell').id == old_id, r
    r = e.AnswerAsk('replace')
    new = c.root.op('Mara_Vell')
    assert r.get('ok') and new is not None and new.id != old_id and (new.nodeX, new.nodeY) == (900, 200), r
    assert abs(new.par.Hue.eval() - 0.9) < 1e-6, new.par.Hue.eval()
    yield from _ticks(c, 2)
    assert e.LiveId.val == 'mara-vell' and all(b.par is not None and b.par.valid and b.par.owner.id == new.id
                                               for b in e._binds), [(b.path, b.state) for b in e._binds]
    assert e._binds[0].state == 'driven', e._binds[0].state
    yield from _ticks(c, 2)
    want = 0.75 if e.SceneTime.val >= 1.5 else 0.25
    assert abs(new.par.Hue.eval() - want) < 1e-6, 'the new COMP is not driven: %r' % new.par.Hue.eval()
    # a scene COMP picked from the display (or a COMP dropped) while the show runs: a second ask within 2 s
    rb = c.rigs['rig_b'].path
    r = e.SetSceneComp('mara-vell', rb, guard=True)
    assert r == {'ok': False, 'confirm': True} and e._rows['mara-vell']['scene_comp'] == new.path, r
    r = e.DropOnSong('mara-vell', c.rigs['rig_a'])  # (rig_b again within 2 s would be the second ask)
    assert r == {'ok': False, 'confirm': True} and e._rows['mara-vell']['scene_comp'] == new.path, r
    r = e.AssignScene('mara-vell', new.path, guard=True)  # the COMP it has: nothing to ask
    assert r.get('ok'), r
    P.Play = False
    yield from _ticks(c, 2)


def check_display(c):
    """The display: SETTINGS, tabs, pickers, fields, nudges, HELP, set-list rows, live parameter rows: each goes
    through the extension's methods; a simulated click on a panel reaches them through the clicks DAT."""
    P, ext = c.comp.par, c.ext
    d = ext._display
    assert d is not None, 'the display did not start: %s' % ext._display_err
    d._is_open = lambda: True
    d._n = 0
    try:
        yield from _display_steps(c, P, ext, d)
    finally:
        del d._is_open
        d._open = False
    P.Clocksource = 'timecode'
    ext._test_time = 149.2
    yield from _ticks(c, 8)


def _display_steps(c, P, ext, d):
    _internal(c, 'glass-harbor', 5.0)
    yield 4
    o = d.o
    assert o['live_name'].par.text.eval().endswith('Glass Harbor'), o['live_name'].par.text.eval()
    assert o['clk_tc'].par.text.eval() == ext.TcText.val, (o['clk_tc'].par.text.eval(), ext.TcText.val)
    ext.OnHud('set_btn')
    yield 2
    assert d._view == 'settings' and o['settings'].par.display.eval()
    for tab in ('link', 'scenes', 'output', 'clock'):
        ext.OnHud('tab_' + tab)
        yield 1
        assert o['set_' + tab].par.display.eval(), tab
    ext.OnHud('s_secop_pick')
    yield 1
    assert d._picker is not None and o['picker'].par.display.eval(), 'no picker'
    ext.OnHud('search', o['pk_q'], 'rig_b')
    assert all('rig_b' in str(i[0]) for i in d._filtered()), d._filtered()[:3]
    ext.OnHud('esc')
    yield 1
    assert d._picker is None and not o['picker'].par.display.eval()
    ext.OnHud('commit', o['s_latency_f'], '42.5')
    yield 2
    assert P.Latency.eval() == 42.5, P.Latency.eval()
    ext.OnHud('s_latency_dn2')
    yield 1
    assert P.Latency.eval() == 32.5, P.Latency.eval()
    ext.SetLatency(0.0)
    ext.OnHud('s_showrate_5')  # 30: the source runs (internal clock stopped: no second click)
    yield from _ticks(c, 2)
    assert P.Showrate.eval() == '30' and ext._srate == 30.0, (P.Showrate.eval(), ext._srate)
    P.Showrate = c.tl.show_rate_name(project.cookRate) or '60'
    yield from _ticks(c, 2)
    # a real (simulated) click on CLOSE: the clicks DAT
    # a click on CLOSE through the clicks DAT (a real mouse click needs the display on screen: checked live)
    cl = c.comp.op('display/clicks')
    assert any(x.endswith('set_close') for x in cl.par.panels.val.split()), 'the clicks DAT does not watch CLOSE'
    for n in ('clicks', 'drags', 'hovers'):  # every path it watches resolves (a real mouse reaches it)
        w = c.comp.op('display/' + n)
        assert len(w.par.panels.evalOPs()) == len(w.par.panels.val.split()) > 0, (
            '%s watches %d of %d panels' % (n, len(w.par.panels.evalOPs()), len(w.par.panels.val.split())))

    class _PV:
        owner = o['set_close']
    cl.module.onOffToOn(_PV())
    yield 2
    assert d._view == 'show' and not o['settings'].par.display.eval(), 'a click on CLOSE did not reach it'
    ext.OnHud('help_btn')
    yield 1
    ext.OnHud('hover', o['tp_play'], 1)
    assert o['help_text'].par.text.eval().startswith('PLAY'), o['help_text'].par.text.eval()
    ext.OnHud('help_btn')
    yield 1
    # set list: click selects (the card shows), a second click within DOUBLE previews
    k = d._ids.index('glass-harbor')
    row = d._rows[k]
    ext.OnHud(row.name, row)
    yield 2
    assert ext._selected == 'glass-harbor' and o['card'].par.display.eval(), ext._selected
    ext.OnHud(row.name, row)
    yield 2
    assert ext._pv is not None and ext._pv['id'] == 'glass-harbor', ext._pv
    assert o['live_chip'].par.text.eval() == 'PREVIEW' and o['end_pv'].par.display.eval()
    ext.OnHud('end_pv')
    yield 2
    assert ext._pv is None and o['live_chip'].par.text.eval() == 'LIVE'
    ext.OnHud('sel_close')
    yield 2
    # a live parameter row: drag the bar (by hand), then give it back
    assert d._chs, 'no parameter rows'
    row0 = d._lp_pool[0]
    ext.OnHud('c_bar', row0.op('c_bar'), 0.25)
    yield 2
    assert ext._binds[0].state == 'overridden' and abs(c.rigs['rig_b'].par.Hue.eval() - 0.25) < 1e-6, (
        ext._binds[0].state, c.rigs['rig_b'].par.Hue.eval())
    assert row0.op('c_name').par.text.eval() == 'rig_b › Hue', row0.op('c_name').par.text.eval()
    assert row0.op('c_state').par.text.eval() == 'BY HAND', row0.op('c_state').par.text.eval()
    ext.OnHud('c_back', row0.op('c_back'))
    yield _frames(P.Glide.eval()) + 3
    assert ext._binds[0].state == 'driven', ext._binds[0].state
    # CURVES: the live scene's parameters over the scene (reference, keys, what TouchDesigner played)
    ext.OnHud('cv_btn')
    yield 6
    assert d._view == 'curves' and o['curves'].par.display.eval() and ext.CurvesOpen, d._view
    assert ext._rec is not None and ext._rec['sid'] == 'glass-harbor', 'ACTUAL is not recorded while CURVES is open'
    cv = ext.CurveData('glass-harbor', 'c0')
    assert cv is not None and len(cv['keys']) > 1 and cv['actual'] is not None, cv
    top = o['cv_top']
    assert top.width > 100 and top.height > 50 and not top.errors(), (top.width, top.height, top.errors())
    ext.OnHud('cv_btn')
    yield 2
    assert d._view == 'show' and not ext.CurvesOpen and ext._rec is None, d._view
    # every label in a font that has its characters (Open Sans: no dots, arrows or boxes)
    mod = c.comp.op('tl_display').module
    bad = []
    for t in c.comp.op('display').findChildren(type=textCOMP):
        mono = t.par.font.eval() == 'PT Mono'
        no = '▣▶◀✕★▾◆◉⚙✓□' if mono else mod.NO_GLYPH
        if any(ch in no for ch in t.par.text.eval()):
            bad.append((t.path.rsplit('/', 2)[-2:], t.par.text.eval()))
    assert not bad, 'labels with characters their font lacks: %r' % bad[:6]
    ext.OnHud('space')  # Space: play / pause the internal clock
    yield 2
    assert ext._show.playing
    ext.OnHud('space')
    yield 2
    assert not ext._show.playing


# (Show Rate, timecode rate, the song's Start TC): a frames field not zero, a whole second, drop-frame
FRAME_LOCKED = (('30', '30', '00:10:00:00'), ('2997', '29.97 NDF', '01:02:03:15'), ('2997', '29.97 DF', '00:03:10;14'),
                ('23976', '23.976', '00:10:00:00'))


def _strukture_start(c, tc, sel):
    """StruKture's startSec for Start TC `tc` (tdStartSec): its tcOffsetSec (the label read as seconds at 29.97 /
    23.976, x 1.001 at 29.97 NDF and 23.976) on the frame TIMECODE OUT sends there, floor(offset x R + 1e-6) / R."""
    h, m, s, f = (int(x) for x in re.split(r'[:;.]', tc))
    fps = {'23.976': 23.976, '29.97 NDF': 29.97, '29.97 DF': 29.97}.get(sel) or float(sel)
    offset = (h * 3600 + m * 60 + s + f / fps) * c.tl.real_scale(sel)
    r = c.tl.true_fps(sel)
    return math.floor(offset * r + 1e-6) / r


def _tc_frames(text):
    return int(re.split(r'[:;]', text)[-1])


def check_show_rate_frame_locked(c):
    """At each rate StruKture's timecode runs at (FRAME_LOCKED: 30 at the project's cook rate; 29.97 NDF from a Start
    TC whose frames field is not zero, 29.97 DF and 23.976 with TouchDesigner matched to the Show Rate): a scene baked
    at the Show Rate, starting where StruKture puts its Start TC, plays the key of timecode frame N - its first frame
    while timecode reads N (the label decoded as the engine decodes it), whole frames only, none late or doubled,
    past frame 100 (where a nominal 29.97 / 23.976 count fell a frame behind), and the clock shows the frame played.
    The range end of the scene is a whole number of timeline frames. The project's cook rate comes back."""
    P, ext = c.comp.par, c.ext
    was, was_rate, cook = P.Showrate.eval(), P.Framerate.eval(), project.cookRate
    try:
        for show, sel, tc in FRAME_LOCKED:
            yield from _frame_locked(c, show, sel, tc)
    finally:
        project.cookRate = cook
        ext._test_time = 149.2
        if 'juno-hale' in ext._rows:
            ext.RemoveScene('juno-hale')
        P.Showrate, P.Framerate = was, was_rate
    yield from _ticks(c, 8)
    assert ext._srate == c.comp.time.rate and project.cookRate == cook, (ext._srate, project.cookRate)


def _frame_locked(c, show, sel, tc):
    P, ext, rig, tl = c.comp.par, c.ext, c.rigs['rig_c'], c.tl
    P.Showrate = show
    P.Framerate = ''.join(ch for ch in sel.lower() if ch.isalnum())
    yield from _ticks(c, 2)
    rate = tl.true_fps(sel)
    assert ext._srate == rate and ext.Status()['rate'] == rate, (show, ext._srate)
    if show != '30':
        ext.MatchCookRate()  # one cook a show frame, as SETTINGS › CLOCK › MATCH does
        yield from _ticks(c, 2)
        assert tl.same_rate(project.cookRate, rate), project.cookRate
    assert c.comp.op('local') is None, 'a time COMP was made'
    start = _strukture_start(c, tc, sel)
    first = int(round(start * rate))
    assert tl.seconds_to_tc(start, sel) == tc, (tc, tl.seconds_to_tc(start, sel))
    keys = [[k / rate, round(k * 0.01, 2), 'constant'] for k in range(int(6 * rate) + 2)]
    p = _scene(c, 'juno-hale', 'Juno Hale', 8, start, 6.0, 'rig_c', keys)
    p['scene'].update(startTc=tc, fps=sel)
    assert p['scene']['rate'] == rate, p['scene']['rate']
    ext.ApplyScene(p)
    end = c.comp.op('scenes_root/scene_' + tl.safe_id('juno-hale')).par.end.eval()
    tr = c.comp.time.rate
    assert end * tr == int(end * tr), 'range end %r is not a whole number of frames' % end
    P.Clocksource = 'timecode'
    for n in (0, 1, 2, 29, 30, 45, 99, 100, 101, 120, int(5.5 * rate)):  # (the scene lasts 6 s)
        lab = tl.frames_to_hmsf(first + n, sel)
        ext._test_time = tl.hmsf_to_seconds(*(lab + (sel,)))
        yield from _ticks(c, 2)
        for _ in range(40):  # a jump is confirmed, runs on for two timecode frames, then is held: exactly the reading
            if ext._clock.held and abs(ext._t - ext._test_time) < 1e-6:
                break
            yield from _ticks(c, 1)
        yield from _ticks(c, 2)
        assert ext.LiveId.val == 'juno-hale', ext.LiveId.val
        assert abs(rig.par.Hue.eval() - n * 0.01) < 1e-6, '%s: timecode %s (frame %d) played %r' % (
            sel, '%02d:%02d:%02d:%02d' % lab, n, rig.par.Hue.eval())
        assert _tc_frames(ext.TcText.val) == lab[3], (sel, n, ext.TcText.val, lab)
    run = _WallReading(first + 95, tl, sel)  # running labels from frame 95 on: a jump the clock confirms first
    ext._test_time = run
    for k in range(40):
        yield 1
        if ext._t is not None and ext._t < start + 120.0 / rate:  # the jump back (from a later frame) followed
            break
    yield from _ticks(c, 2)
    seen = []
    for k in range(int(3 * project.cookRate) + 30):
        yield 1
        t = ext._t
        if t is None or t >= start + 5.8:
            break
        want = tl.frame_index(t - start, rate)
        lab = tl.frames_to_hmsf(first + want, sel)
        seen.append((want, round(rig.par.Hue.eval() / 0.01, 3), _tc_frames(ext.TcText.val), lab[3]))
    bad = [x for x in seen if abs(x[1] - x[0]) > 1e-3 or x[2] != x[3]]
    assert len(seen) > 20 and not bad, '%s: cooks that played another frame than timecode: %r' % (sel, bad[:6])
    assert seen[-1][0] > 101, '%s: timecode only reached frame %d' % (sel, seen[-1][0])
    st = ext.SceneTime.val
    assert abs(st * rate - round(st * rate)) < 1e-6, 'scene time %r is not on a frame' % st
    _say('  show rate %s (%s from %s): %d cooks over timecode frames %d..%d, each the frame timecode was on'
         % (show, sel, tc, len(seen), seen[0][0], seen[-1][0]))
    ext._test_time = 149.2
    ext.RemoveScene('juno-hale')
    yield from _ticks(c, 4)


def check_rest_cost(c):
    P = c.comp.par
    P.Clocksource, P.Play = 'internal', False
    yield 10
    costs, drev0, key0 = [], c.ext._drev, c.ext._key
    for _ in range(60):
        yield 1
        now = absTime.frame
        cook = c.comp.cookTime if c.comp.cookAbsFrame >= now - 1 else 0.0
        kids = c.comp.childrenCookTime if c.comp.childrenCookAbsFrame >= now - 1 else 0.0
        costs.append((cook + kids, c.ext.TickMs))
    cook = sum(x for x, _ in costs) / len(costs)
    tick = sum(t for _, t in costs) / len(costs)
    _say('  at rest: cook %.4f ms, tick %.4f ms per frame (display redraws %d, glides %d, key %r -> %r)' % (
        cook, tick, c.ext._drev - drev0, len(c.ext._glides), key0, c.ext._key))
    assert cook < 0.05 and tick < 0.05, 'cook %.4f ms, tick %.4f ms' % (cook, tick)


CHECKS = [
    ('apply scene_min', check_apply),
    ('failed apply keeps old scene', check_failed_apply),
    ('rate refused', check_rate_refused),
    ('internal clock drives', check_internal_clock),
    ('only owning scene drives', check_owning_scene),
    ('TouchDesigner timeline as the clock', check_project_clock),
    ('override and back', check_override_and_back),
    ('override while the clock runs', check_override_while_playing),
    ('a re-bake keeps a hand change', check_rebake_keeps_override),
    ('freewheel then lost', check_freewheel_then_lost),
    ('sidecar written', check_sidecar_written),
    ('untitled project', check_untitled_project),
    ('reload from sidecar', check_reload_from_sidecar),
    ('verify samples what TouchDesigner plays', check_verify),
    ('edited in TouchDesigner', check_edited_in_td),
    ('set times', check_set_times),
    ('sidecar newer than the table', check_sidecar_newer_than_table),
    ('timecode runs, holds, stalls, rate warning', check_timecode_op),
    ('thumbnails and previews wait for an established hold', check_grab_gate),
    ('scene callbacks and clock channels', check_callbacks_and_clock),
    ('export mode', check_export_mode),
    ('between scenes: defaults', check_between_scenes_defaults),
    ('status shape', check_status_shape),
    ('bad binding refused, others play', check_bad_binding_refused),
    ('menu without entries refused', check_empty_menu_refused),
    ('tick error shown, then cleared', check_tick_error_shown),
    ('sidecar cannot be written', check_sidecar_cannot_be_written),
    ('missing parameter', check_missing_par),
    ('remove scene', check_remove_scene),
    ('internal show clock: GO, loop, gap, stop, two clicks', check_show_clock),
    ('LTC glitches refused, latency', check_glitches_and_latency),
    ('Art-Net timecode', check_artnet),
    ('set list: status, given here, adopted', check_setlist),
    ('scene templates: 2D, 3D, Custom, empty, GENERATE SCENE', check_scene_template),
    ('.tox: drop, REPLACE / KEEP BOTH (the live COMP too), ADD SCENES FROM FOLDER and its folder dialog',
     check_tox_load),
    ('display controls', check_display),
    ('GPU unload: delay, cancel, locked, immediate, progressive', check_gpu_unload),
    ('nested scene COMPs keep cooking, said, warned', check_nested_scene_comps),
    ('output resolution, aspect, fit', check_output_format),
    ('GPU strip, GPU tab, GENERATE SCENE popup', check_gpu_strip),
    ('show rates 30, 29.97 NDF / DF, 23.976: frame-locked', check_show_rate_frame_locked),
    ('no per-frame cost at rest', check_rest_cost),
]
