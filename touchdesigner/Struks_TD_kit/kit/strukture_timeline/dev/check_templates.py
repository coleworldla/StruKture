"""Scene template checks for Strukture Timeline: the 2D and 3D templates of scene_templates.py, built and run inside
TouchDesigner.

Run from Python in TouchDesigner, e.g. an MCP execute-Python call (<kit> = the repo's touchdesigner/Struks_TD_kit):
    g = {}
    exec(open(r'<kit>/kit/strukture_timeline/dev/check_templates.py', encoding='utf-8').read(), g)
    g['start'](r'<kit>')
start() builds <parent>/__tpl_check: a stand-in Strukture Timeline (a Base COMP with the output parameters a scene
follows: Resw, Resh, Aspect, Fit), one scene of each kind made by scene_templates.build(..., timeline=<stand-in>),
and a small probe of each scene's out1. The checks then run over the next frames (feedback and motion need real
frames). Each prints 'PASS <name>' or 'FAIL <name>: <why>' to the textport and appends it to g['LOG'], which ends
with 'RESULT <passed>/<total>'; 'INFO' lines (GPU cook times, which fallback was checked) are not counted.
<parent>/__tpl_check is removed at the end unless start(..., keep=True). No Global OP Shortcut is set: the
op.Strukture fallback is checked as this project has it.
"""
from td import *  # noqa: F401,F403 - code exec'd with its own globals does not see TD's
import statistics
import traceback

LOG = []
_S = {}

KINDS = ('2d', '3d')
PROBE = (96, 54)  # each scene's out1, made small to compare frames


def _say(line):
    LOG.append(line)
    print(line)


def _later(fn, frames=1):
    run('args[0]()', fn, delayFrames=max(1, int(frames)))


class _Ctx:
    pass


PULL = '''def onFrameStart(frame):
    # the probes (and so each scene's out1) cook every frame, whether or not a viewer shows them: feedback runs
    for n in ('probe_2d', 'probe_3d'):
        p = parent().op(n)
        if p is not None:
            p.cook(force=True)
    return
'''


def start(kit, parent_path='/project1', keep=False):
    """Build <parent>/__tpl_check and run every check over the coming frames. keep: leave it in place at the end."""
    del LOG[:]
    parent = op(parent_path)
    if parent.op('__tpl_check') is not None:
        raise RuntimeError(parent.path + '/__tpl_check already exists: remove it first')
    c = _Ctx()
    c.src = kit + '/kit/strukture_timeline'
    c.root = parent.create(baseCOMP, '__tpl_check')
    c.root.nodeX, c.root.nodeY = 50, -600
    c.root.viewer = True
    _S.update(ctx=c, passed=0, total=len(CHECKS), queue=list(CHECKS), keep=keep)
    try:
        g = {}
        with open(c.src + '/scene_templates.py', encoding='utf-8') as f:
            exec(f.read(), g)
        c.st = g
        c.timeline = _standin(c.root)
        c.scenes, c.probes = {}, {}
        for i, kind in enumerate(KINDS):
            s = g['build'](kind, c.root, 'tpl_' + kind, timeline=c.timeline)
            s.nodeX, s.nodeY = 200, -200 * i
            c.scenes[kind] = s
            p = c.root.create(selectTOP, 'probe_' + kind)
            p.par.top = p.relativePath(s.op('out1'))
            p.par.outputresolution = 'custom'
            p.par.resolutionw, p.par.resolutionh = PROBE
            p.nodeX, p.nodeY = 400, -200 * i
            p.viewer = True
            c.probes[kind] = p
        pull = c.root.create(executeDAT, 'pull')
        pull.text = PULL
        pull.par.framestart = True
        pull.par.active = True
        pull.nodeX, pull.nodeY = 600, 0
    except Exception as e:  # report the build failure as a check result and stop
        _say('FAIL build: ' + ''.join(traceback.format_exception_only(type(e), e)).strip())
        _finish()
        return
    _later(_next, 2)


def _standin(root):
    """A stand-in Strukture Timeline: the output parameters a scene follows (the component writes them)."""
    t = root.create(baseCOMP, 'timeline')
    t.nodeX, t.nodeY = 0, 0
    t.viewer = True
    pg = t.appendCustomPage('Output')
    pg.appendInt('Resw', label='Output Width')[0].val = 1920
    pg.appendInt('Resh', label='Output Height')[0].val = 1080
    pg.appendFloat('Aspect', label='Output Aspect')[0].val = round(1920 / 1080.0, 6)
    p = pg.appendMenu('Fit', label='Fit')[0]
    p.menuNames, p.menuLabels = ['fit', 'fill', 'stretch', 'native'], ['Fit', 'Fill', 'Stretch', 'Native']
    return t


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
    if c is not None and not _S.get('keep') and c.root.valid:
        c.root.destroy()
    _say('RESULT %d/%d' % (_S.get('passed', 0), _S.get('total', len(CHECKS))))


# ---- helpers ----

def _issues(scene):
    """Every error, warning and failing expression in the scene, after a cook of each of its operators."""
    out = []
    notes = [a.path + '/' for a in scene.findChildren(type=annotateCOMP)]  # TouchDesigner's own annotate UI
    cam = scene.op('camera')
    ops = [o for o in [scene] + scene.findChildren() if not any(o.path.startswith(a) for a in notes)]
    inside = (cam.path + '/') if cam is not None else None
    for o in ops:  # the palette camera's insides cook as it runs them: forced out of turn, its object CHOP loops
        if o.family in ('TOP', 'CHOP', 'SOP', 'DAT', 'MAT') and not (inside and o.path.startswith(inside)):
            o.cook(force=True)
    for o in ops:
        e, w = o.errors(), o.warnings()
        if e or w:
            out.append('%s: %s %s' % (o.path, e, w))
        if inside and o.path.startswith(inside):
            continue  # the palette camera's own expressions: its errors and warnings above are what show
        for p in o.pars():
            if p.mode == ParMode.EXPRESSION:
                try:
                    p.eval()
                except Exception as ex:
                    out.append('%s.par.%s: %s' % (o.path, p.name, ex))
    return out


def _size(scene):
    o = scene.op('out1')
    o.cook(force=True)
    return o.width, o.height


def _grab(probe):
    return probe.numpyArray(delayed=False)[:, :, :3].astype('float64')


def _diff(a, b):
    return float(abs(a - b).mean())


def _freeze(scene, on):
    """Stop (or restart) the scene's clock: its motion, so one control's change is all that moves the picture."""
    p = scene.op('clock_rate').par.const0value
    if on:
        _S.setdefault('rate', {})[scene.path] = p.expr
        p.mode = ParMode.CONSTANT
        p.val = 0.0
    else:
        p.expr = _S['rate'][scene.path]
        p.mode = ParMode.EXPRESSION


def _changes(c, kind, fx, a, b, settle):
    """FX `fx` from a to b moves out1 (clock stopped, the feedback settled)."""
    s, probe = c.scenes[kind], c.probes[kind]
    par = getattr(s.par, fx)
    old = par.eval()
    par.val = a
    yield settle
    img = _grab(probe)
    yield 1
    still = _diff(img, _grab(probe))
    par.val = b
    yield settle
    moved = _diff(img, _grab(probe))
    par.val = old
    yield settle
    assert moved > max(0.01, 5 * still), '%s %s %s -> %s: out1 moved %.4f (still %.4f)' % (
        kind, fx, a, b, moved, still)


def _speeds(c, kind, fx, lo, hi, gap):
    """FX `fx` is a speed: the clock runs faster and out1 moves more over the same frames at hi than at lo."""
    s, probe = c.scenes[kind], c.probes[kind]
    par = getattr(s.par, fx)
    old = par.eval()
    got = []
    for v in (lo, hi):
        par.val = v
        yield 3
        phase, img = s.op('clock')['phase'].eval(), _grab(probe)
        yield gap
        got.append((s.op('clock')['phase'].eval() - phase, _diff(img, _grab(probe))))
    par.val = old
    (slow_p, slow), (fast_p, fast) = got
    assert fast_p > slow_p + 1e-4, '%s %s: clock %.4f at %s, %.4f at %s' % (kind, fx, slow_p, lo, fast_p, hi)
    assert fast > max(0.003, 2 * slow), '%s %s: out1 moved %.4f at %s, %.4f at %s' % (kind, fx, slow, lo, fast, hi)


# ---- the checks: generators that yield the number of frames to wait ----

def check_build(c):
    """Both kinds built with no errors or warnings, the pages and parameters of the contract, out1 at the
    timeline's 1920 x 1080, no parent shortcut, and the popup's controls are the scene's wired FX."""
    yield 3
    for kind, s in c.scenes.items():
        bad = _issues(s)
        assert not bad, '%s: %s' % (kind, '; '.join(bad[:4]))
        assert s.OPType == 'baseCOMP' and s.op('out1').OPType == 'outTOP', kind
        pages = [pg.name for pg in s.customPages]
        want = ['Scene CTRL', 'RESOLUTION'] + (['RENDER SETTINGS'] if kind == '3d' else [])
        assert pages == want, (kind, pages)
        for i in range(1, 11):
            p = getattr(s.par, 'Fx%d' % i, None)
            assert p is not None and p.page.name == 'Scene CTRL' and (p.min, p.max) == (0.0, 1.0), (kind, i)
            assert p.label.startswith('FX %d' % i), (kind, p.label)
        assert getattr(s.par, 'Fx', None) is None, kind
        for n in ('Followproject', 'Timeline', 'Resolution1', 'Resolution2', 'Aspect'):
            assert getattr(s.par, n, None) is not None and getattr(s.par, n).page.name == 'RESOLUTION', (kind, n)
        assert s.par.Timeline.eval() == c.timeline, (kind, s.par.Timeline.val)
        assert not s.par.parentshortcut.eval(), (kind, s.par.parentshortcut.eval())
        assert _size(s) == (1920, 1080), (kind, _size(s))
        d = c.st['describe'](kind)
        assert [(n, getattr(s.par, n).label) for n, _, _, _ in d['controls']] == [
            (n, lb) for n, lb, _, _ in d['controls']], kind
    s3 = c.scenes['3d']
    for n in ('Dither', 'Ao', 'Aoquality', 'Aosettings', 'Format'):
        assert getattr(s3.par, n).page.name == 'RENDER SETTINGS', n
    assert s3.par.Aoquality.menuNames == ['low', 'high', 'ultra']


def check_layout(c):
    """Every tile on the grid without overlaps, every wire left to right, annotated sections."""
    for kind, s in c.scenes.items():
        for net in [s] + [o for o in s.findChildren(depth=1) if o.OPType == 'geometryCOMP']:
            ops = [o for o in net.children if o.OPType != 'annotateCOMP']
            for i, a in enumerate(ops):
                for b in ops[i + 1:]:
                    assert not (a.nodeX < b.nodeX + b.nodeWidth and b.nodeX < a.nodeX + a.nodeWidth and
                                a.nodeY < b.nodeY + b.nodeHeight and b.nodeY < a.nodeY + a.nodeHeight), (
                        kind, a.name, b.name)
                for conn in a.inputConnectors:
                    for src in conn.connections:
                        assert src.owner.nodeX < a.nodeX, (kind, src.owner.name, a.name)
        assert len([o for o in s.children if o.OPType == 'annotateCOMP']) >= 2, kind
    yield 1


def check_gpu(c):
    """GPU cook time of each scene's TOPs at 1920 x 1080 (INFO lines; 2D is meant to stay under 1 ms)."""
    yield 30
    for kind, s in c.scenes.items():
        now = absTime.frame
        tops = [o for o in s.findChildren(type=TOP) if o.cookAbsFrame >= now - 2]
        ms = sum(o.gpuCookTime for o in tops)
        top = sorted(tops, key=lambda o: -o.gpuCookTime)[:3]
        _say('INFO gpu %s %.3f ms at %dx%d (%s)' % (kind, ms, _size(s)[0], _size(s)[1],
                                                    ', '.join('%s %.3f' % (o.name, o.gpuCookTime) for o in top)))
        assert tops, kind + ': no TOP cooked'


def check_follows_the_timeline(c):
    """out1 follows the timeline's Resw x Resh as it changes."""
    P = c.timeline.par
    for w, h in ((1280, 720), (1080, 1920), (1920, 1080)):
        P.Resw, P.Resh, P.Aspect = w, h, round(w / float(h), 6)
        yield 2
        for kind, s in c.scenes.items():
            assert _size(s) == (w, h), (kind, w, h, _size(s))
            assert s.op('resolution')['follow'].eval() == 1, kind
            assert not s.par.Resolution1.enable, kind  # greyed while the timeline sets the size


def check_own_resolution(c):
    """Follow Project off: the scene's own Resolution, made the largest frame of its Aspect; back on: the timeline."""
    for kind, s in c.scenes.items():
        P = s.par
        old = (P.Resolution1.eval(), P.Resolution2.eval())
        P.Followproject = False
        P.Resolution1, P.Resolution2, P.Aspect = 800, 600, 0.0
        yield 2
        assert _size(s) == (800, 600), (kind, _size(s))
        assert s.op('resolution')['follow'].eval() == 0 and P.Resolution1.enable, kind
        P.Aspect = 1.0
        yield 2
        assert _size(s) == (600, 600), (kind, _size(s))
        P.Aspect = 0.0
        P.Resolution1, P.Resolution2 = old
        P.Followproject = True
        yield 2
        assert _size(s) == (1920, 1080), (kind, _size(s))


def check_shortcut_or_fallback(c):
    """No Timeline COMP: op.Strukture's output when this project has it, else the scene's own size; a Timeline COMP
    without the output parameters: the scene's own size. No error either way."""
    sc = getattr(op, 'Strukture', None)
    if sc is not None and (getattr(sc.par, 'Resw', None) is None or getattr(sc.par, 'Resh', None) is None):
        sc = None
    _say('INFO op.Strukture %s' % (('is ' + sc.path + ': followed') if sc is not None else
                                   'is not in this project: the fallback to the scene\'s own size is checked'))
    for kind, s in c.scenes.items():
        P = s.par
        P.Resolution1, P.Resolution2 = 1024, 768
        P.Timeline = ''
        yield 2
        want = (int(sc.par.Resw.eval()), int(sc.par.Resh.eval())) if sc is not None else (1024, 768)
        assert _size(s) == want, (kind, want, _size(s))
        assert s.op('resolution')['follow'].eval() == (1 if sc is not None else 0), kind
        bad = _issues(s)
        assert not bad, '%s: %s' % (kind, '; '.join(bad[:4]))
        P.Timeline = s.relativePath(c.timeline)
        P.Resolution1, P.Resolution2 = 1920, 1080
        yield 2
        assert _size(s) == (1920, 1080), (kind, _size(s))
    # a Timeline COMP without the output parameters: not followed, the scene's own size, no error
    other = c.root.create(baseCOMP, 'not_a_timeline')
    other.nodeX, other.nodeY = 0, 200
    try:
        for kind, s in c.scenes.items():
            P = s.par
            P.Timeline = s.relativePath(other)
            P.Resolution1, P.Resolution2 = 640, 480
            yield 2
            assert _size(s) == (640, 480) and s.op('resolution')['follow'].eval() == 0, (kind, _size(s))
            bad = _issues(s)
            assert not bad, '%s: %s' % (kind, '; '.join(bad[:4]))
            P.Timeline = s.relativePath(c.timeline)
            P.Resolution1, P.Resolution2 = 1920, 1080
            yield 2
            assert _size(s) == (1920, 1080), (kind, _size(s))
    finally:
        other.destroy()


def check_fx_2d(c):
    """2D: FX 1 Intensity, FX 2 Hue and FX 4 Size change the picture, FX 3 Speed its motion, FX 5 Strobe flashes it;
    FX 6-10 are free (they exist, nothing reads them)."""
    s, probe = c.scenes['2d'], c.probes['2d']
    yield from _speeds(c, '2d', 'Fx3', 0.0, 1.0, 10)
    _freeze(s, True)
    try:
        yield from _changes(c, '2d', 'Fx1', 0.85, 0.2, 40)
        yield from _changes(c, '2d', 'Fx2', 0.0, 0.5, 40)
        yield from _changes(c, '2d', 'Fx4', 0.5, 0.0, 40)
        flashes = []
        for v in (0.0, 1.0):
            s.par.Fx5 = v
            yield 4
            m = []
            for _ in range(12):
                m.append(float(_grab(probe).mean()))
                yield 1
            flashes.append(statistics.pstdev(m))
        s.par.Fx5 = 0.0
        assert flashes[1] > max(0.01, 5 * flashes[0]), 'Fx5 strobe: brightness spread %.4f off, %.4f on' % tuple(
            flashes)
    finally:
        _freeze(s, False)
    _free(s)


def check_fx_3d(c):
    """3D: FX 1 Rotation speed turns the boxes faster; FX 2 Scale, FX 3 Hue, FX 4 Spread and FX 5 Camera orbit change
    the picture; FX 6-10 are free."""
    s = c.scenes['3d']
    yield from _speeds(c, '3d', 'Fx1', 0.0, 1.0, 10)
    _freeze(s, True)
    try:
        yield from _changes(c, '3d', 'Fx2', 0.5, 0.1, 4)
        yield from _changes(c, '3d', 'Fx3', 0.58, 0.08, 4)
        yield from _changes(c, '3d', 'Fx4', 0.5, 0.0, 4)
        yield from _changes(c, '3d', 'Fx5', 0.0, 0.25, 4)
    finally:
        _freeze(s, False)
    _free(s)


def _free(s):
    """Nothing in the scene reads FX 6-10: they are left for what is added to it."""
    for o in s.findChildren():
        for p in o.pars():
            if p.mode == ParMode.EXPRESSION:
                for i in range(6, 11):
                    assert 'Fx%d' % i not in p.expr, (o.path, p.name, p.expr)


def check_render_settings(c):
    """3D RENDER SETTINGS: AO off shows render1, AO Quality picks the SSAO TOP, Dither and Pixel Format reach
    render1, AO Settings is wired to open the active SSAO TOP; the camera is what render1 looks through."""
    s = c.scenes['3d']
    P = s.par
    yield 1
    assert s.op('ao').par.index.eval() == 1 and s.op('ssao_quality').par.index.eval() == 0
    P.Ao = False
    P.Aoquality = 'ultra'
    yield 2
    assert s.op('ao').par.index.eval() == 0 and s.op('ssao_quality').par.index.eval() == 2
    assert not P.Aoquality.enable
    P.Ao, P.Aoquality = True, 'low'
    P.Format = 'rgba16float'
    P.Dither = False
    yield 2
    r = s.op('render1')
    assert r.par.format.eval() == 'rgba16float' and not r.par.dither.eval(), (r.par.format.eval(), r.par.dither.eval())
    P.Format, P.Dither = 'rgba8fixed', True
    pe = s.op('ao_settings')
    assert pe.par.op.eval() == s and pe.par.pars.eval() == 'Aosettings' and pe.par.onpulse.eval()
    assert 'def onPulse' in pe.text
    cam = s.op('camera')
    assert cam.OPType == 'cameraCOMP' and r.par.camera.eval() == cam, r.par.camera.val
    _say('INFO camera: ' + cam.comment)
    # no Light COMP made by the template; the palette camera's own light (TouchDesigner's) is allowed, and render1
    # takes it (a Phong or PBR MAT would be lit by it; the Constant MAT ignores it)
    lights = [o.path for o in s.findChildren(type=COMP) if o.OPType in ('lightCOMP', 'environmentlightCOMP')
              and not o.path.startswith(cam.path + '/')]
    assert not lights, lights
    own = cam.op('renderView/light1')
    if own is not None and own.OPType == 'lightCOMP':
        found = r.par.lights.evalOPs()
        assert own in found, ('render1 does not take the camera light', r.par.lights.val, found)
        _say('INFO render1 lights: ' + r.par.lights.val)
    for k, (q, pars) in enumerate(c.st['SSAO']):
        so = s.op('ssao_' + q)
        for n, v in pars.items():
            got = getattr(so.par, n).eval()
            assert (abs(got - v) < 1e-6) if isinstance(v, (int, float)) else got == v, (q, n, got, v)
    bad = _issues(s)
    assert not bad, '; '.join(bad[:4])


def check_refusals(c):
    """build() refuses a bad kind, a bad name and a name already taken, and leaves nothing behind."""
    build, root = c.st['build'], c.root
    before = sorted(o.name for o in root.children)
    for args in (('4d', root, 'x1'), ('2d', root, 'a-b'), ('2d', root, '0'), ('3d', root, 'tpl_2d')):
        try:
            build(*args)
        except ValueError:
            pass
        else:
            raise AssertionError('build%r did not refuse' % (args[:1] + args[2:],))
    assert sorted(o.name for o in root.children) == before
    yield 1


CHECKS = [(fn.__name__[6:], fn) for fn in (
    check_build, check_layout, check_gpu, check_follows_the_timeline, check_own_resolution,
    check_shortcut_or_fallback, check_fx_2d, check_fx_3d, check_render_settings, check_refusals)]
