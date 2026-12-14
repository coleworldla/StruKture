"""scene_templates: the built-in 2D and 3D scene templates of Strukture Timeline (GENERATE SCENE, a new scene COMP).

    KINDS = ('2d', '3d')
    describe(kind) -> {'kind', 'label', 'blurb', 'controls': [(name, label, lo, hi)]}  (the popup's text)
    build(kind, parent, name, *, timeline=None, follow_project=True) -> the new Base COMP

build() makes a Base COMP `name` under `parent`, fully built with TouchDesigner Python, its network laid out and
annotated, with no errors and no warnings. Every scene has:
- Scene CTRL: Fx1 ... Fx10, floats 0-1, what StruKture's KEYFRAMES lanes drive. FX 1-5 are wired to the look and
  their labels say to what ("FX 1 - Intensity", with a middle dot); FX 6-10 are free for what is added to the scene.
- RESOLUTION: Follow Project (on: the picture is the Strukture Timeline's output frame, Resw x Resh, of the Timeline
  COMP, else of the op.Strukture shortcut), Timeline COMP, Resolution (W, H) and Aspect (w / h, 0 = the
  resolution's own: else the largest frame of that aspect inside it), used when Follow Project is off or no timeline
  is found. Nothing found is not an error: the scene falls back to its own size.
- 3D only, RENDER SETTINGS: Dither, AO, AO Quality (Low / High / Ultra), AO Settings (opens the active SSAO TOP's
  parameters), Pixel Format.
- out1, an Out TOP at that resolution: the picture the component's program and thumbnails take.

Expressions are relative (parent(), op('<sibling>')), so a scene works under any name, anywhere, copied any number of
times; no scene carries a parent shortcut.

Nothing here touches TouchDesigner at import time: describe(), valid_name(), ratio() and frame() are plain Python
(pytest checks them), and build() imports td when it runs.
"""

KINDS = ('2d', '3d')
FX_COUNT = 10
CTRL_PAGE, RES_PAGE, RENDER_PAGE = 'Scene CTRL', 'RESOLUTION', 'RENDER SETTINGS'
DOT = '\u00b7'

# The palette camera comes from the TouchDesigner install at build time, never from the kit: TouchDesigner's own
# loaded copy of its palette cameraViewport (op.TDTox) first, then the palette .tox; a plain Camera COMP when neither
# is there.
CAMERA_TDTOX = 'cameraViewport'
CAMERA_TOX = 'Samples/Palette/Tools/cameraViewport.tox'
PLAIN_CAMERA = 'plain Camera COMP'

TEMPLATES = {
    '2d': {
        'label': '2D',
        'blurb': ('A TOP-only generative look: GPU noise through a colour palette, trailed by a feedback loop. '
                  'Cheap at 1080p, follows the project resolution. FX 1-5 drive Intensity, Hue, Speed, Size and '
                  'Strobe; FX 6-10 are free for your own.'),
        'fx': (('Intensity', 0.85), ('Hue', 0.0), ('Speed', 0.3), ('Size', 0.5), ('Strobe', 0.0)),
    },
    '3d': {
        'label': '3D',
        'blurb': ('A field of instanced boxes rendered with SSAO for depth, seen through an orbiting camera '
                  '(TouchDesigner\'s palette cameraViewport: drag in its viewer to look around), AO quality on '
                  'RENDER SETTINGS. Unlit, so it needs no light; add a Light COMP and the render picks it up. FX 1-5 '
                  'drive rotation speed, scale, hue, spread and camera orbit; FX 6-10 are free for your own.'),
        'fx': (('Rotation speed', 0.3), ('Scale', 0.5), ('Hue', 0.58), ('Spread', 0.5), ('Camera orbit', 0.0)),
    },
}

# The original 3D template's three SSAO settings, kept as they were: (AO Quality, parameter values).
SSAO = (
    ('low', {'sampledirs': 16, 'samplesteps': 20, 'surfaceavoid': 0, 'ssaopassres': 'full', 'ssaoradius': 0.7,
             'contrast': 2.63, 'edgethresh': 0.542, 'blurradius': 0.75, 'blursharpness': 0}),
    ('high', {'sampledirs': 18, 'samplesteps': 22, 'surfaceavoid': 7.7, 'ssaopassres': 'full', 'ssaoradius': 0.3,
              'contrast': 0.96, 'attenuation': 0.594, 'edgethresh': 0.172, 'blurradius': 0.05,
              'blursharpness': 0.116}),
    ('ultra', {'sampledirs': 64, 'samplesteps': 64, 'surfaceavoid': 23.8, 'ssaopassres': 'full', 'ssaoradius': 0.7,
               'contrast': 0.53, 'edgethresh': 0.086, 'blurradius': 0.05, 'blursharpness': 0.147}),
)
AO_QUALITY = (('low', 'Low'), ('high', 'High'), ('ultra', 'Ultra'))

# The text of each scene's resolution_rule DAT. One copy of the maths: build() writes it into the scene, and this
# module runs it too (ratio, frame), so pytest checks the code the scene runs.
RES_RULE = '''"""resolution_rule: this scene's picture size; the resolution CHOP reads it, every generator follows that.

Follow Project on: the Strukture Timeline's output frame, Resw x Resh (Timeline COMP, else the op.Strukture
shortcut). Off, or no timeline found: this scene's own Resolution, made the largest frame of its Aspect inside it
(0 = the resolution's own). Nothing found is not an error: the scene uses its own size."""

RES_MIN, RES_MAX = 16, 16384


def _num(v):
    try:
        return float(v)
    except (TypeError, ValueError):
        return None


def ratio(aspect):
    """An aspect (width / height) as a float, or None (the resolution's own) for 0, less, or not a number."""
    v = _num(aspect)
    return v if v is not None and v > 0 else None


def whole(v, default):
    """A side in whole pixels, RES_MIN..RES_MAX; `default` when v is not a number."""
    n = _num(v)
    if n is None:
        return default
    return int(min(RES_MAX, max(RES_MIN, round(n))))


def frame(w, h, aspect=None):
    """(W, H) in whole pixels: w x h, or the largest frame of `aspect` (width / height) inside it."""
    W, H = whole(w, 1920), whole(h, 1080)
    if aspect is None or abs(aspect - W / float(H)) < 1e-4:
        return W, H
    if W / float(H) > aspect:
        return max(RES_MIN, int(round(H * aspect))), H
    return W, max(RES_MIN, int(round(W / aspect)))


def timeline_frame(t):
    """(W, H) of a Strukture Timeline's output: its Resw x Resh, the frame itself (its Aspect already applied)."""
    return whole(t.par.Resw.eval(), 1920), whole(t.par.Resh.eval(), 1080)


def timeline(scene):
    """The Strukture Timeline this scene follows (Timeline COMP, else op.Strukture), or None: Follow Project off,
    none found, or one without Resw / Resh."""
    if not scene.par.Followproject.eval():
        return None
    t = scene.par.Timeline.eval()
    if t is None:
        t = getattr(op, 'Strukture', None)
    if t is None or getattr(t.par, 'Resw', None) is None or getattr(t.par, 'Resh', None) is None:
        return None
    return t


def size(scene):
    """(W, H, aspect, following): the picture's size, its w / h, and 1 when it follows a timeline."""
    t = timeline(scene)
    if t is not None:
        W, H = timeline_frame(t)
        return W, H, round(W / float(H), 6), 1
    P = scene.par
    W, H = frame(P.Resolution1.eval(), P.Resolution2.eval(), ratio(P.Aspect.eval()))
    return W, H, round(W / float(H), 6), 0
'''

_RES = {}
exec(RES_RULE, _RES)  # functions only; `op` is looked up when timeline() runs, inside TouchDesigner
ratio, frame, whole, timeline_frame = _RES['ratio'], _RES['frame'], _RES['whole'], _RES['timeline_frame']

AO_SETTINGS = '''"""ao_settings: AO Settings (RENDER SETTINGS) opens the parameters of the SSAO TOP AO Quality picks."""


def onPulse(par):
    scene = par.owner
    scene.op('ssao_' + scene.par.Aoquality.eval()).openParameters()
    return
'''

# 2D palette: dark -> deep blue -> violet -> pink -> warm white, along the noise's brightness.
PALETTE = (('pos', 'r', 'g', 'b', 'a'), (0.0, 0.01, 0.01, 0.03, 1), (0.35, 0.06, 0.05, 0.24, 1),
           (0.6, 0.62, 0.14, 0.52, 1), (0.8, 1.0, 0.5, 0.42, 1), (1.0, 1.0, 0.95, 0.86, 1))
# 3D face shading: each box face bright in the middle, darker at its edges, so the unlit boxes still read as solid.
FACE = (('pos', 'r', 'g', 'b', 'a'), (0.0, 1.0, 1.0, 1.0, 1), (0.55, 0.86, 0.86, 0.86, 1), (1.0, 0.42, 0.42, 0.42, 1))
GRID = 13  # boxes per side of the 3D field

COL, ROW = 200, 150  # the network's grid
TILE = (130, 90)
CONTROL_ROW = 3  # the control CHOPs and the resolution, above the picture's chain (row 0)


def fx_label(i, what=None):
    """'FX 1 \u00b7 Intensity' for a wired control, 'FX 6' for a free one."""
    return 'FX %d %s %s' % (i, DOT, what) if what else 'FX %d' % i


def describe(kind):
    """{'kind', 'label', 'blurb', 'controls': [(name, label, lo, hi)]} for GENERATE SCENE's popup; controls are the
    wired FX parameters (FX 6-10 exist too, free)."""
    t = _template(kind)
    return {'kind': kind, 'label': t['label'], 'blurb': t['blurb'],
            'controls': [('Fx%d' % i, fx_label(i, what), 0.0, 1.0) for i, (what, _) in enumerate(t['fx'], 1)]}


def valid_name(name):
    """A legal TouchDesigner operator name: letters, digits and _, not empty, not all digits."""
    return (isinstance(name, str) and name != '' and not name.isdigit() and
            all(c == '_' or ('a' <= c <= 'z') or ('A' <= c <= 'Z') or ('0' <= c <= '9') for c in name))


def _template(kind):
    if kind not in TEMPLATES:
        raise ValueError('scene template kind must be one of %s, not %r' % (', '.join(KINDS), kind))
    return TEMPLATES[kind]


def build(kind, parent, name, *, timeline=None, follow_project=True):
    """Make the Base COMP <parent>/<name> from template `kind` ('2d' or '3d') and return it. timeline: the Strukture
    Timeline the scene follows (kept as its Timeline COMP; None: op.Strukture, looked up as the scene cooks).
    follow_project: Follow Project's value. Raises ValueError on a bad kind or name, or a name already taken; a build
    that fails part way removes what it made and raises."""
    t = _template(kind)
    if not valid_name(name):
        raise ValueError('%r is not a legal operator name (letters, digits and _, not all digits)' % (name,))
    import td
    if parent.op(name) is not None:
        raise ValueError('%s/%s already exists' % (parent.path, name))
    scene = parent.create('baseCOMP', name)
    try:
        _pages(scene, kind, t, timeline, follow_project, td)
        _resolution(scene)
        (_look_2d if kind == '2d' else _look_3d)(scene, td)
        scene.par.opviewer = './out1'  # the scene's tile shows its picture
        scene.viewer = True
    except Exception:
        scene.destroy()
        raise
    return scene


# ---- building blocks ----

def _put(o, x, y, size=TILE):
    """o at network position (x, y) (in grid cells), one tile size, its viewer on (a DAT's off)."""
    o.nodeX, o.nodeY = int(x * COL), int(y * ROW)
    o.nodeWidth, o.nodeHeight = size
    o.viewer = o.family != 'DAT'
    return o


def _make(parent, kind, name, x, y, size=TILE):
    return _put(parent.create(kind, name), x, y, size)


def _page(scene, name):
    return next(pg for pg in scene.customPages if pg.name == name)


def _pages(scene, kind, t, timeline, follow, td):
    """The custom pages: Scene CTRL, RESOLUTION and, for 3D, RENDER SETTINGS (Pixel Format joins it with render1)."""
    ctrl = scene.appendCustomPage(CTRL_PAGE)
    fx = dict(enumerate(t['fx'], 1))
    for i in range(1, FX_COUNT + 1):
        what, default = fx.get(i, (None, 0.0))
        p = ctrl.appendFloat('Fx%d' % i, label=fx_label(i, what))[0]
        p.min, p.max, p.normMin, p.normMax, p.clampMin, p.clampMax = 0.0, 1.0, 0.0, 1.0, True, True
        p.default = p.val = default
    pg = scene.appendCustomPage(RES_PAGE)
    p = pg.appendToggle('Followproject', label='Follow Project')[0]
    p.default = p.val = bool(follow)
    p.help = 'On: the picture is the Strukture Timeline\'s output size. Off: Resolution and Aspect below.'
    p = pg.appendCOMP('Timeline', label='Timeline COMP')[0]
    p.help = 'The Strukture Timeline whose output size this scene follows; empty: the op.Strukture shortcut.'
    p.enableExpr = 'me.par.Followproject'
    if timeline is not None:
        p.val = scene.relativePath(timeline)
    src = timeline if timeline is not None else getattr(td.op, 'Strukture', None)
    w, h = 1920, 1080  # Resolution starts at the project's size when there is one, for when Follow Project goes off
    if src is not None and getattr(src.par, 'Resw', None) is not None and getattr(src.par, 'Resh', None) is not None:
        w, h = timeline_frame(src)
    res = pg.appendInt('Resolution', label='Resolution', size=2)
    for p, v in zip(res, (w, h)):
        p.min, p.clampMin, p.normMin, p.normMax = 16, True, 16, 4096
        p.default = p.val = v
    asp = pg.appendFloat('Aspect', label='Aspect (W/H)')[0]
    asp.min, asp.clampMin, asp.normMin, asp.normMax = 0.0, True, 0.0, 3.0
    asp.default = asp.val = 0.0
    asp.help = 'Width / height of the frame inside Resolution; 0: the resolution\'s own.'
    for p in (res[0], asp):  # greyed only while a timeline really sets the size
        p.enableExpr = "me.op('resolution')['follow'] < 0.5"
    if kind == '3d':
        rp = scene.appendCustomPage(RENDER_PAGE)
        p = rp.appendToggle('Dither', label='Dither')[0]
        p.default = p.val = True
        p = rp.appendToggle('Ao', label='AO')[0]
        p.default = p.val = True
        p = rp.appendMenu('Aoquality', label='AO Quality')[0]
        p.menuNames, p.menuLabels = [n for n, _ in AO_QUALITY], [lb for _, lb in AO_QUALITY]
        p.default = p.val = 'low'
        p.enableExpr = 'me.par.Ao'
        p = rp.appendPulse('Aosettings', label='AO Settings')[0]
        p.help = 'Opens the parameters of the SSAO TOP AO Quality picks.'
        p.enableExpr = 'me.par.Ao'


def _resolution(scene):
    """resolution_rule (the maths) and resolution (a Constant CHOP: w, h, aspect, follow) that every generator's
    resolution reads."""
    rule = _make(scene, 'textDAT', 'resolution_rule', 3, CONTROL_ROW)
    rule.par.language = 'python'
    rule.text = RES_RULE
    res = _make(scene, 'constantCHOP', 'resolution', 4, CONTROL_ROW)
    for i, ch in enumerate(('w', 'h', 'aspect', 'follow')):
        getattr(res.par, 'const%dname' % i).val = ch
        getattr(res.par, 'const%dvalue' % i).expr = "op('resolution_rule').module.size(parent())[%d]" % i
    return res


def _sized(top):
    """A generator at the scene's resolution."""
    top.par.outputresolution = 'custom'
    top.par.resolutionw.expr = "int(op('resolution')['w'])"
    top.par.resolutionh.expr = "int(op('resolution')['h'])"
    return top


def _ramp(scene, name, x, y, keys, kind, w, h):
    """A Ramp TOP and its keys: the table it makes for itself (<name>_keys, docked), filled with `keys` and placed
    under it. Returns (ramp, keys table)."""
    ramp = _make(scene, 'rampTOP', name, x, y)
    ramp.par.type = kind
    ramp.par.outputresolution = 'custom'
    ramp.par.resolutionw, ramp.par.resolutionh = w, h
    table = ramp.par.dat.eval()
    table.clear()
    table.appendRows([list(r) for r in keys])
    _put(table, x, y - 1)
    return ramp, table


def _clock(scene, rate_expr):
    """clock: a phase running at `rate_expr` per second; a new rate changes how fast, never where (Speed CHOP)."""
    rate = _make(scene, 'constantCHOP', 'clock_rate', 0, CONTROL_ROW)
    rate.par.const0name = 'phase'
    rate.par.const0value.expr = rate_expr
    clock = _make(scene, 'speedCHOP', 'clock', 1, CONTROL_ROW)
    clock.inputConnectors[0].connect(rate)
    return clock


def _hue_expr(fx, k):
    """Channel k (0 r, 1 g, 2 b) of a cosine colour wheel at hue parent().par.<fx> (0-1 goes round once)."""
    return '0.55 + 0.45 * math.cos(6.283185 * (parent().par.%s + %s))' % (fx, ('0.0', '-0.3333', '-0.6667')[k])


def _plate(scene, name, title, body, ops, color, pad=40):
    """An annotate around `ops`: a labelled section of the network."""
    x0 = min(o.nodeX for o in ops) - pad
    y0 = min(o.nodeY for o in ops) - pad
    x1 = max(o.nodeX + o.nodeWidth for o in ops) + pad
    lines = 1 + len(body) // max(20, int((x1 - x0) / 7))
    y1 = max(o.nodeY + o.nodeHeight for o in ops) + pad + 34 + 16 * lines
    a = scene.create('annotateCOMP', name)
    a.name = name  # a new annotate is named annotateN whatever create() was given
    a.par.Titletext, a.par.Bodytext = title, body
    a.par.Backcolorr, a.par.Backcolorg, a.par.Backcolorb = color
    a.par.Backcoloralpha = 0.55
    a.par.Bodyfontsize = 11
    a.nodeX, a.nodeY, a.nodeWidth, a.nodeHeight = x0, y0, x1 - x0, y1 - y0
    return a


def _control_plate(scene, extra=()):
    ops = [scene.op(n) for n in ('clock_rate', 'clock', 'resolution_rule', 'resolution')] + list(extra)
    _plate(scene, 'n_control', 'CONTROL',
           'clock: the motion\'s phase (a Speed CHOP, so a new speed never jumps). resolution: the picture size every '
           'generator reads (resolution_rule: the Strukture Timeline\'s output with Follow Project on, else '
           'RESOLUTION\'s own).', ops, (0.26, 0.26, 0.26))


# ---- 2D: noise -> palette -> hue -> feedback trails -> intensity / strobe -> out1 ----

def _look_2d(scene, td):
    _clock(scene, '0.02 + parent().par.Fx3 * 0.8')  # FX 3 Speed
    strobe = _make(scene, 'lfoCHOP', 'strobe', 2, CONTROL_ROW)
    strobe.par.wavetype = 'square'
    strobe.par.frequency.expr = '1 + parent().par.Fx5 * 15'  # FX 5 Strobe: faster as it rises
    strobe.par.amp, strobe.par.offset = 0.5, 0.5  # 0 / 1

    noise = _sized(_make(scene, 'noiseTOP', 'noise', 0, 0))
    noise.par.type = 'simplex3d'  # a GPU type that moves along tz
    noise.par.mono = True
    noise.par.harmon = 3
    noise.par.rough = 0.5
    noise.par.amp, noise.par.offset = 0.62, 0.42
    noise.par.period.expr = '0.25 + parent().par.Fx4 * 2.0'  # FX 4 Size
    noise.par.tz.expr = "op('clock')['phase']"
    palette, keys = _ramp(scene, 'palette', 1, -1, PALETTE, 'horizontal', 256, 1)
    colour = _make(scene, 'lookupTOP', 'colour', 2, 0)
    colour.inputConnectors[0].connect(noise)
    colour.inputConnectors[1].connect(palette)
    hue = _make(scene, 'hsvadjustTOP', 'hue', 3, 0)
    hue.inputConnectors[0].connect(colour)
    hue.par.hueoffset.expr = 'parent().par.Fx2 * 360'  # FX 2 Hue

    fb = _sized(_make(scene, 'feedbackTOP', 'feedback', 4, -2))  # sized: the loop takes a new resolution at once
    fb.inputConnectors[0].connect(hue)  # the first frame, and a reset
    drift = _make(scene, 'transformTOP', 'drift', 5, -2)
    drift.inputConnectors[0].connect(fb)
    drift.par.sx = drift.par.sy = 1.004
    drift.par.rotate = 0.25
    drift.par.extend = 'hold'
    fade = _make(scene, 'levelTOP', 'fade', 6, -2)
    fade.inputConnectors[0].connect(drift)
    fade.par.brightness1 = 0.82
    trails = _sized(_make(scene, 'compositeTOP', 'trails', 7, 0))
    trails.inputConnectors[0].connect(hue)
    trails.inputConnectors[1].connect(fade)
    trails.par.operand = 'maximum'
    fb.par.top = fb.relativePath(trails)

    level = _make(scene, 'levelTOP', 'intensity', 8, 0)
    level.inputConnectors[0].connect(trails)
    level.par.brightness1.expr = ("parent().par.Fx1 * (op('strobe')['chan1'] if parent().par.Fx5 > 0.001 "
                                  "else 1)")  # FX 1 Intensity, FX 5 Strobe
    out = _make(scene, 'outTOP', 'out1', 9, 0)
    out.inputConnectors[0].connect(level)

    _plate(scene, 'n_look', 'SCENE %s 2D' % DOT,
           'FX 1 Intensity (intensity), FX 2 Hue (hue turns the palette), FX 3 Speed (clock), FX 4 Size (noise '
           'period), FX 5 Strobe (strobe flashes intensity, faster as it rises); FX 6-10 are free. GPU noise -> '
           'palette -> hue, trailed by feedback (drift, fade, trails keeps the brighter); out1 is the picture.',
           [noise, keys, palette, colour, hue, fb, drift, fade, trails, level, out], (0.30, 0.24, 0.36))
    _control_plate(scene, [strobe])


# ---- 3D: instanced boxes, SSAO, the palette camera on an orbit ----

def _camera(scene, td):
    """The palette cameraViewport from the TouchDesigner install, else a plain Camera COMP: (camera, how)."""
    import os
    tdtox = getattr(td.op, 'TDTox', None)
    master = tdtox.op(CAMERA_TDTOX) if tdtox is not None else None
    path = os.path.join(td.app.installFolder, CAMERA_TOX)
    cam, how = None, PLAIN_CAMERA
    if master is not None and master.OPType == 'cameraCOMP':
        cam, how = scene.copy(master, name='camera'), 'palette cameraViewport (op.TDTox)'
    elif os.path.isfile(path):
        cam = scene.loadTox(path)
        if cam.OPType == 'cameraCOMP':
            cam.name, how = 'camera', 'palette cameraViewport (%s)' % CAMERA_TOX
        else:
            cam.destroy()
            cam = None
    if cam is None:
        cam = scene.create('cameraCOMP', 'camera')
    else:
        cam.par.enablecloning = False  # this TouchDesigner's palette camera, copied; not a live clone
    return cam, how


def _look_3d(scene, td):
    _clock(scene, 'parent().par.Fx1 * 0.5')  # FX 1 Rotation speed: how fast the boxes tumble

    # the field: a grid of points (spread), a noise of rotations (tumble), a box (scale) instanced on them
    geo = _make(scene, 'geometryCOMP', 'field', 2, 0)
    for c in list(geo.children):
        c.destroy()  # its default torus
    grid = _make(geo, 'gridSOP', 'grid', 0, 0)
    grid.par.orient = 'zx'
    grid.par.rows = grid.par.cols = GRID
    side = '(%d - 1) * (0.35 + parent(2).par.Fx4 * 1.0)' % GRID  # FX 4 Spread
    grid.par.sizex.expr = side
    grid.par.sizey.expr = side
    tumble = _make(geo, 'noiseSOP', 'tumble', 1, 0)
    tumble.inputConnectors[0].connect(grid)
    tumble.par.attribute = 'uv'  # two noises per point, read as rotations (uv(0), uv(1))
    tumble.par.amp = 180  # degrees
    tumble.par.period = 2.2
    tumble.par.tz.expr = "parent(2).op('clock')['phase']"
    box = _make(geo, 'boxSOP', 'box', 0, -1)
    box.par.texture = 'faceoutside'
    shape = _make(geo, 'transformSOP', 'shape', 1, -1)
    shape.inputConnectors[0].connect(box)
    shape.par.scale.expr = '0.12 + parent(2).par.Fx2 * 0.6'  # FX 2 Scale
    for o in (grid, tumble, box):
        o.render = o.display = False
    shape.render = shape.display = True
    geo.par.instancing = True
    geo.par.instancecountmode = 'oplength'
    geo.par.instanceop = './grid'
    geo.par.instancetx, geo.par.instancety, geo.par.instancetz = 'P(0)', 'P(1)', 'P(2)'
    geo.par.instancerop = './tumble'
    geo.par.instancerx, geo.par.instancery, geo.par.instancerz = 'uv(0)', 'uv(1)', 'uv(0)'

    mat = _make(scene, 'constantMAT', 'material', 2, -1)
    face, keys = _ramp(scene, 'face', 2, -2, FACE, 'radial', 128, 128)
    for k, ch in enumerate(('colorr', 'colorg', 'colorb')):
        getattr(mat.par, ch).expr = _hue_expr('Fx3', k)  # FX 3 Hue
    mat.par.colormap = mat.relativePath(face)
    geo.par.material = geo.relativePath(mat)

    # the camera on an orbit: FX 5 Camera orbit turns it round the field
    orbit = _make(scene, 'nullCOMP', 'orbit', 0, 0)
    orbit.par.ry.expr = 'parent().par.Fx5 * 360'
    cam, how = _camera(scene, td)
    _put(cam, 0, 0, size=(2 * TILE[0], 2 * TILE[1]))  # a camera tile is a window: double size
    cam.nodeY = -240
    orbit.outputCOMPConnectors[0].connect(cam)

    render = _sized(_make(scene, 'renderTOP', 'render1', 4, 0))
    render.par.camera = render.relativePath(cam)
    render.par.geometry = '*'
    render.par.lights = '*'  # a Light COMP added here is picked up
    light = cam.op('renderView/light1')  # the palette camera's own light (TouchDesigner's): '*' does not reach it
    if light is not None and light.OPType == 'lightCOMP':
        render.par.lights = '* ' + render.relativePath(light)  # lights a Phong / PBR MAT; the Constant MAT ignores it
    render.par.antialias = 'aa16'
    render.par.numcolorbufs = 2
    render.par.bgcolorr, render.par.bgcolorg, render.par.bgcolorb, render.par.bgcolora = 0.02, 0.02, 0.03, 1.0
    render.par.dither.expr = 'parent().par.Dither'
    menu = render.par.format
    p = _page(scene, RENDER_PAGE).appendMenu('Format', label='Pixel Format')[0]
    p.menuNames = [n for n in menu.menuNames if n != 'useinput']
    p.menuLabels = [lb for n, lb in zip(menu.menuNames, menu.menuLabels) if n != 'useinput']
    p.default = p.val = 'rgba8fixed'
    render.par.format.expr = 'parent().par.Format.eval()'  # by name (a menu Par would pass its index)

    if how == PLAIN_CAMERA:
        cam.par.tx, cam.par.ty, cam.par.tz, cam.par.rx = 0.0, 9.0, 15.5, -32.0
    else:
        cam.par.Refrender = cam.relativePath(render)  # its viewer shows (and navigates) this render
        cam.SetPosAndAngle((0.0, 9.0, 15.5), (-32.0, 0.0, 0.0))
    cam.comment = 'camera: ' + how

    ssaos = []
    for k, (q, pars) in enumerate(SSAO):
        s = _make(scene, 'ssaoTOP', 'ssao_' + q, 5, -1 - k)
        s.inputConnectors[0].connect(render)
        for n, v in pars.items():
            getattr(s.par, n).val = v
        ssaos.append(s)
    quality = _make(scene, 'switchTOP', 'ssao_quality', 6, -2)
    for s in ssaos:
        s.outputConnectors[0].connect(quality)  # appends: input k is AO Quality k
    quality.par.index.expr = 'parent().par.Aoquality.menuIndex'
    ao = _make(scene, 'switchTOP', 'ao', 7, 0)
    render.outputConnectors[0].connect(ao)
    quality.outputConnectors[0].connect(ao)
    ao.par.index.expr = 'int(parent().par.Ao)'
    out = _make(scene, 'outTOP', 'out1', 8, 0)
    out.inputConnectors[0].connect(ao)

    pe = _make(scene, 'parameterexecuteDAT', 'ao_settings', 5, -4)
    pe.text = AO_SETTINGS
    pe.par.op = '..'
    pe.par.pars = 'Aosettings'
    pe.par.custom, pe.par.builtin = True, False
    for n in ('valuechange', 'valueschanged', 'expressionchange', 'exportchange', 'enablechange', 'modechange'):
        if pe.par[n] is not None:
            pe.par[n] = False
    pe.par.onpulse = True

    _plate(scene, 'n_scene', 'SCENE %s 3D' % DOT,
           'FX 1 Rotation speed (clock -> tumble), FX 2 Scale (field/shape), FX 3 Hue (material), FX 4 Spread '
           '(field/grid), FX 5 Camera orbit (orbit turns the camera); FX 6-10 are free. The material is unlit '
           '(Constant MAT, each face shaded by face) and SSAO gives the depth: no light needed. render1\'s Lights '
           'take the palette camera\'s own light (camera/renderView/light1, TouchDesigner\'s) and any Light COMP '
           'added here (*); the Constant MAT ignores them: give the field a Phong or PBR MAT to use them.',
           [orbit, cam, geo, mat, face, keys], (0.22, 0.30, 0.36))
    _plate(scene, 'n_render', 'RENDER',
           'render1 (16x AA, 2 colour buffers, Dither and Pixel Format from RENDER SETTINGS) -> ssao_low / high / '
           'ultra -> ssao_quality (AO Quality) -> ao (AO on or off) -> out1, the picture. AO Settings opens the '
           'active SSAO TOP (ao_settings).', [render] + ssaos + [quality, ao, out, pe], (0.30, 0.24, 0.32))
    _control_plate(scene)
