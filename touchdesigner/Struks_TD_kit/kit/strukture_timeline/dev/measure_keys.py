"""Measures how a TouchDesigner Animation COMP evaluates its keys and writes the golden table
(tests/fixtures/timeline/td_keys_golden.json) that tl_core.key_rows and StruKture's tdEval are held to.

Run from Python inside TouchDesigner, e.g. an MCP execute-Python call (<kit> = the repo's touchdesigner/Struks_TD_kit):
    g = {}
    exec(open(r'<kit>/kit/strukture_timeline/dev/measure_keys.py', encoding='utf-8').read(), g)
    g['measure'](r'<kit>/tests/fixtures/timeline/td_keys_golden.json')

Everything happens inside <parent>/__measure, which it creates and destroys. Every evaluation gets a fresh
Animation COMP: rewriting the keys of an existing one in place can leave an old segment function behind.
Each finding is measured by a probe, not assumed; then every case is evaluated in TouchDesigner and checked
against a model built from the findings alone (modelMaxErr).
"""
from td import *  # noqa: F401,F403 - code exec'd with its own globals does not see TD's
import json
import math
import struct

CH = 'c0'       # the channel name and id of every case
END = 700.0     # seconds: the custom range end (past it the index is clamped)
TOL = 1e-4      # a probe fits when TD's float32 output is within this of the hypothesis

COMP_PARS = {'playmode': 'input', 'inputindexunit': 'seconds', 'tleft': 'hold', 'tright': 'hold',
             'rangetype': 'custom', 'startunit': 'seconds', 'start': 0.0, 'endunit': 'seconds', 'end': END}

CASES = [
    ('linear-2', [[0, 0, 'linear'], [2, 10, 'linear']]),
    ('constant-3', [[0.5, 1, 'constant'], [1.5, 4, 'constant'], [3, -2, 'constant']]),
    ('cubic-flat', [[0, 0, 'cubic', 0, 0], [1, 5, 'cubic']]),
    ('cubic-tilted', [[0, 0, 'cubic', 2, -1], [0.75, 1, 'cubic', -1, 2], [2.5, 4, 'linear']]),
    ('mixed-5', [[0, 0, 'constant'], [1, 2, 'linear'], [2, 5, 'cubic', 3, -2], [3.5, 1, 'linear'],
                 [4, 1.5, 'constant']]),
    ('fractional', [[1.2345, -3, 'linear'], [7.000001, 2, 'linear']]),
    ('late', [[600.0001, 10, 'cubic', -4, 6], [602.5, 2, 'cubic']]),
]

# How this writer lays contract keys into rows; measure() refuses to write rows if TouchDesigner disagrees.
SLOPE_COLUMNS = {'start': 'inslope', 'end': 'outslope of the next row', 'lastEnd': 'inslope of the last row'}


def _f32(v):
    return struct.unpack('<f', struct.pack('<f', v))[0]


def _num(v):
    return repr(float(v))


class _Rig:
    """<parent>/__measure: a times table -> DAT to CHOP index -> one fresh Animation COMP at a time."""

    def __init__(self, parent):
        if parent.op('__measure') is not None:
            raise RuntimeError(parent.path + '/__measure already exists: remove it first')
        self.root = parent.create(baseCOMP, '__measure')
        self.root.nodeX, self.root.nodeY = 50, -200
        self.root.viewer = True
        self.times = self.root.create(tableDAT, 'times')
        self.times.nodeX, self.times.nodeY = -200, 0
        self.index = self.root.create(dattoCHOP, 'times_chop')
        self.index.nodeX, self.index.nodeY = 0, 0
        self.index.viewer = True
        self.index.par.dat = 'times'
        self.index.par.output = 'chanpercol'
        self.index.par.firstrow = 'names'
        self.index.par.firstcolumn = 'values'
        self.keys_header = None
        self.channel_row = None

    def blank(self, end=END):
        old = self.root.op('anim')
        if old is not None:
            old.destroy()
        a = self.root.create(animationCOMP, 'anim')
        a.nodeX, a.nodeY = 200, 0
        a.viewer = True
        for name, val in dict(COMP_PARS, end=end).items():
            setattr(a.par, name, val)
        a.inputConnectors[0].connect(self.index)
        return a

    def anim(self, rows, end=END, attributes=None):
        """A fresh Animation COMP holding `rows` (keys-table rows) for channel c0."""
        a = self.blank(end)
        if attributes is not None:
            a.op('attributes').text = '\n'.join('%s\t%s' % kv for kv in attributes.items())
        a.op('channels').text = _tsv([self.channel_header] + [self.channel_row])
        a.op('keys').text = _tsv([self.keys_header] + rows)
        return a

    def evaluate(self, a, times):
        """(each time as TouchDesigner holds it, the value there): every time from one cook of `out`."""
        self.times.text = 't\n' + '\n'.join(repr(float(t)) for t in times)
        out = a.op('out')
        out.cook(force=True)
        return [float(v) for v in self.index[0].vals], [float(v) for v in out[CH].vals]

    def destroy(self):
        self.root.destroy()


def _tsv(rows):
    return '\n'.join('\t'.join(r) for r in rows)


def _row(header, **cells):
    """A keys row in `header` order; numbers are written with repr, every cell not given is 0."""
    cells = dict({'id': CH}, **cells)
    return [c if isinstance(c, str) else _num(c) for c in (cells.get(h, 0.0) for h in header)]


def _curve(xs, ys, fns, m0, m1, after='segment-end'):
    """The keyed curve in x: segment i from xs[i] by fns[i] (slopes m0/m1 per x unit); before the first key
    the first value, after the last the last segment's end value ('segment-end') or the last key's ('last-key')."""
    def at(x):
        if x <= xs[0]:
            return ys[0]
        if x >= xs[-1]:
            return ys[-2] if after == 'segment-end' and fns and fns[-1] == 'constant' else ys[-1]
        i = 0
        while xs[i + 1] <= x:
            i += 1
        if fns[i] == 'constant':
            return ys[i]
        L = xs[i + 1] - xs[i]
        u = (x - xs[i]) / L
        if fns[i] == 'linear':
            return ys[i] + (ys[i + 1] - ys[i]) * u
        h00, h10 = 2 * u ** 3 - 3 * u ** 2 + 1, u ** 3 - 2 * u ** 2 + u
        h01, h11 = -2 * u ** 3 + 3 * u ** 2, u ** 3 - u ** 2
        return h00 * ys[i] + h10 * L * m0[i] + h01 * ys[i + 1] + h11 * L * m1[i]
    return at


def _sample(at, x, between):
    if between == 'linear':
        k = math.floor(x)
        f = x - k
        return (1 - f) * at(k) + f * at(k + 1)
    return at(x)


def _model(meta, keys, t):
    """TouchDesigner's output for contract keys at time t, from the measured meta alone."""
    R, o = meta['rate'], meta['xOrigin']
    xs = [o + R * k[0] for k in keys]
    if meta['keyXPrecision'] == 'float32':
        xs = [_f32(x) for x in xs]
    seg = keys[:-1]
    m0 = [(k[3] if k[2] == 'cubic' and len(k) > 3 else 0.0) / R for k in seg]
    m1 = [(k[4] if k[2] == 'cubic' and len(k) > 4 else 0.0) / R for k in seg]
    x = min(o + R * max(float(t), 0.0), R * END)
    at = _curve(xs, [float(k[1]) for k in keys], [k[2] for k in seg], m0, m1, meta['afterLastKey'])
    return _sample(at, x, meta['betweenFrames'])


def _rows(meta, keys):
    """Contract keys -> keys-table rows, laid out the way the probes found TouchDesigner reads them."""
    if (meta['segmentFnOn'], meta['lastSegmentFnRow'], meta['slopeColumns']) != ('right', 'last', SLOPE_COLUMNS):
        raise NotImplementedError('TouchDesigner reads keys differently from this writer: update _rows')
    R, o, n = meta['rate'], meta['xOrigin'], len(keys)

    def start(i):
        k = keys[i]
        return (k[3] if k[2] == 'cubic' and len(k) > 3 else 0.0) / R

    def end(i):
        k = keys[i]
        return (k[4] if k[2] == 'cubic' and len(k) > 4 else 0.0) / R

    out = []
    for i, k in enumerate(keys):
        last = n > 1 and i == n - 1
        fn = keys[i - 1][2] if last else k[2]
        ins = end(i - 1) if last else (start(i) if i < n - 1 else 0.0)
        outs = end(i - 1) if i > 0 else 0.0
        out.append(_row(meta['keysColumns'], x=o + R * k[0], y=k[1], inslope=ins, expression=meta['fnExpr'][fn],
                        outslope=outs))
    return out


def _times(keys):
    """64 times at uneven fractions of frames around the keys, each key and +-1e-6 s around it, and t < 0."""
    a, b = keys[0][0], keys[-1][0]
    span = (b - a) + 2.0
    ts = [-0.5] + [a - 1.0 + span * (j + 0.37) / 64 for j in range(64)]
    for k in keys:
        ts += [k[0] - 1e-6, k[0], k[0] + 1e-6]
    return sorted(ts)


def _found(rig):
    """Columns and attributes of a fresh Animation COMP, and the columns TouchDesigner's own key writer uses."""
    a = rig.blank()
    found = {
        'channelsColumns': [c.val for c in a.op('channels').row(0)],
        'keysColumnsEmpty': [c.val for c in a.op('keys').row(0)],
        'attributes': {t[r, 0].val: t[r, 1].val for t in [a.op('attributes')] for r in range(t.numRows)},
    }
    wave = rig.root.create(waveCHOP, 'probe_wave')
    wave.nodeX, wave.nodeY = 0, -200
    wave.viewer = True
    wave.par.end = 120
    wave.par.endunit = 'frames'
    conv = wave.convertToKeyframes()
    conv.nodeX, conv.nodeY = 200, -200
    ch = conv.op('channels')
    found['keysColumns'] = [c.val for c in conv.op('keys').row(0)]
    found['channelDefaults'] = {ch[0, c].val: ch[1, c].val for c in range(2, ch.numCols)}
    conv.destroy()
    wave.destroy()
    rig.channel_header = found['channelsColumns']
    rig.channel_row = [{'name': CH, 'id': CH}.get(c, found['channelDefaults'].get(c, ''))
                       for c in found['channelsColumns']]
    rig.keys_header = found['keysColumns']
    return found


def _probe_x(rig):
    """x unit, rate and origin from y = x - 1 keys; whether the attributes table matters; what a negative time
    and a time past the range end do."""
    h = rig.keys_header
    rows = [_row(h, x=1, y=0, expression='linear()'), _row(h, x=100001, y=100000, expression='linear()')]
    a = rig.anim(rows)
    _, v = rig.evaluate(a, [0, 5, -1])
    rate = (v[1] - v[0]) / 5.0
    rate = int(round(rate)) if abs(rate - round(rate)) < 1e-6 else rate
    origin = 1 + v[0]
    origin = int(round(origin)) if abs(origin - round(origin)) < 1e-6 else origin
    found = {'rate': rate, 'xOrigin': origin,
             'xUnit': 'frames' if abs(rate - a.time.rate) < 1e-9 else ('seconds' if rate == 1 else 'unknown'),
             'rateFrom': 'me.time.rate' if abs(rate - a.time.rate) < 1e-9 else 'unknown',
             'negativeTime': 'clamped to 0' if abs(v[2] - v[0]) < TOL else 'extends'}
    a = rig.anim(rows, attributes={'clock': '..', 'editoriginx': '0', 'editratex': '30', 'originx': '0',
                                   'unitsx': 'second', 'export': ''})
    _, w = rig.evaluate(a, [0, 5])
    found['attributesUsed'] = max(abs(w[0] - v[0]), abs(w[1] - v[1])) > TOL
    a = rig.anim(rows, end=10.0)
    _, e = rig.evaluate(a, [10.5])
    found['rangeEndX'] = 'rate*end' if abs((1 + e[0]) - rate * 10.0) < TOL else 'x = %r at end 10 s' % (1 + e[0])
    return found


def _probe_between(rig, meta):
    """A constant step at a fractional x: does a time between two frames jump, or blend the two frames?"""
    h, o, R = rig.keys_header, meta['xOrigin'], meta['rate']
    rows = [_row(h, x=o, y=0, expression='constant()'), _row(h, x=o + 10.5, y=10, expression='constant()'),
            _row(h, x=o + 30, y=10, expression='constant()')]
    _, v = rig.evaluate(rig.anim(rows), [d / R for d in (10, 10.25, 10.75, 11)])
    blends = abs(v[1] - 2.5) < TOL and abs(v[2] - 7.5) < TOL and abs(v[0]) < TOL and abs(v[3] - 10) < TOL
    return 'linear' if blends else ('exact' if abs(v[1]) < TOL and abs(v[2] - 10) < TOL else 'unknown')


def _probe_fn_rows(rig, meta):
    """Which segment each row's expression governs: 5 keys, all linear() but one constant()."""
    h, o = rig.keys_header, meta['xOrigin']
    X, Y = [o, o + 60, o + 120, o + 180, o + 240], [0, 10, 0, 10, 0]
    mids = [(x + 30 - o) / meta['rate'] for x in X[:-1]]
    governs = []
    for k in range(5):
        rows = [_row(h, x=X[i], y=Y[i], expression='constant()' if i == k else 'linear()') for i in range(5)]
        _, v = rig.evaluate(rig.anim(rows), mids)
        governs.append([s for s in range(4) if abs(v[s] - 5) > TOL])
    if governs == [[0], [1], [2], [], [3]]:
        return 'right', 'last', governs
    if governs == [[0], [1], [2], [3], []]:
        return 'right', 'start', governs
    if governs == [[], [0], [1], [2], [3]]:
        return 'left', 'last', governs
    return 'unknown', 'unknown', governs


def _probe_slopes(rig, meta):
    """Which columns give a cubic() segment's start and end slopes, in what unit, and is it a clean Hermite."""
    h, o, R, between = rig.keys_header, meta['xOrigin'], meta['rate'], meta['betweenFrames']
    X, Y = [o, o + 60, o + 120, o + 180, o + 240], [0.0, 10.0, 0.0, 10.0, 0.0]
    A = [0.3, -0.25, 0.15, 0.05, -0.1]    # inslope column
    B = [0.1, 0.4, -0.35, 0.2, 0.25]      # outslope column
    rows = [_row(h, x=X[i], y=Y[i], inslope=A[i], outslope=B[i], expression='cubic()') for i in range(5)]
    xs = list(range(o, o + 241, 3))
    ts, v = rig.evaluate(rig.anim(rows), [(x - o) / R for x in xs])
    xt = [o + R * max(t, 0.0) for t in ts]
    cols = {'inslope': A, 'outslope': B}
    found, worst = {}, 0.0
    for s in range(4):
        fits = []
        for unit, scale in (('per-frame', 1.0), ('per-second', 1.0 / R)):
            for c0 in cols:
                for c1 in cols:
                    m0, m1 = [cols[c0][s] * scale], [cols[c1][s + 1] * scale]
                    at = _curve([X[s], X[s + 1]], [Y[s], Y[s + 1]], ['cubic'], m0, m1)
                    err = max(abs(_sample(at, x, between) - vv) for x, vv in zip(xt, v)
                              if X[s] + 1 <= x <= X[s + 1] - 1)
                    fits.append((err, unit, c0, c1))
        err, unit, c0, c1 = min(fits)
        worst = max(worst, err)
        found[s] = (unit, c0, c1)
    units = {u for u, _, _ in found.values()}
    inner = {(c0, c1) for s, (_, c0, c1) in found.items() if s < 3}
    slope_cols = {'start': 'unknown', 'end': 'unknown', 'lastEnd': 'unknown'}
    if inner == {('inslope', 'outslope')} and found[3][1] == 'inslope':
        slope_cols = {'start': 'inslope', 'end': 'outslope of the next row',
                      'lastEnd': found[3][2] + ' of the last row'}
    return (units.pop() if len(units) == 1 else 'unknown'), slope_cols, worst < TOL, worst


def _probe_blank_and_accel(rig, meta):
    """A blank outslope cell, and non-zero accel cells, against the same keys written out in full."""
    h, o, R = rig.keys_header, meta['xOrigin'], meta['rate']
    X, Y = [o, o + 60, o + 120], [0.0, 10.0, 0.0]
    ts = [d / R for d in range(0, 121, 3)]

    def run(outs1, acc):
        rows = [_row(h, x=X[0], y=Y[0], inslope=0.3, outslope=0.0, inaccel=acc, outaccel=acc, expression='cubic()'),
                _row(h, x=X[1], y=Y[1], inslope=0.2, outslope=outs1, inaccel=acc, outaccel=acc, expression='cubic()'),
                _row(h, x=X[2], y=Y[2], inslope=-0.1, outslope=-0.1, inaccel=acc, outaccel=acc, expression='cubic()')]
        return rig.evaluate(rig.anim(rows), ts)[1]
    blank, zero, tied = run('', 0.0), run(0.0, 0.0), run(0.2, 0.0)
    near = lambda p, q: max(abs(a - b) for a, b in zip(p, q)) < TOL
    blank_is = '0' if near(blank, zero) else ('tied to inslope' if near(blank, tied) else 'unknown')
    accel = 'ignored by cubic()' if near(run(0.0, 5.0), zero) else 'changes cubic()'
    return blank_is, accel


def _probe_outside(rig, meta):
    """Before the first key and after the last: after a linear() and after a constant() last segment."""
    h, o = rig.keys_header, meta['xOrigin']

    def run(expr):
        rows = [_row(h, x=o + 60, y=3, expression=expr), _row(h, x=o + 120, y=7, expression=expr)]
        return rig.evaluate(rig.anim(rows), [-1, 0, 0.5, 2.5, 100])[1]
    lin, const = run('linear()'), run('constant()')
    hold = all(abs(x - 3) < TOL for x in lin[:3]) and all(abs(x - 7) < TOL for x in lin[3:])
    after = ('segment-end' if all(abs(x - 3) < TOL for x in const[3:]) else
             'last-key' if all(abs(x - 7) < TOL for x in const[3:]) else 'unknown')
    return ('hold' if hold else 'unknown'), after


def _probe_key_x(rig, meta):
    """A steep segment at 600 s: is a key's x held as float32 or float64?"""
    keys = [[600.0001, 0, 'linear'], [602.5, 100, 'linear']]
    m64 = dict(meta, keyXPrecision='float64')
    ts, v = rig.evaluate(rig.anim(_rows(m64, keys)), [600.0001 + k * 0.0123 for k in range(40)])
    e32 = max(abs(_model(dict(meta, keyXPrecision='float32'), keys, t) - x) for t, x in zip(ts, v))
    e64 = max(abs(_model(m64, keys, t) - x) for t, x in zip(ts, v))
    return 'float32' if e32 < TOL < e64 else ('float64' if e64 < TOL < e32 else 'unknown'), ts[0] != 600.0001


def measure(out_path: str, *, parent_path: str = '/project1') -> dict:
    """Measure, write the golden table to out_path and return it (the dict that was written)."""
    rig = _Rig(op(parent_path))
    try:
        found = _found(rig)
        meta = {'td': app.build, 'keysColumns': found['keysColumns'], 'keysColumnsEmpty': found['keysColumnsEmpty'],
                'channelsColumns': found['channelsColumns'], 'channelDefaults': found['channelDefaults'],
                'attributes': found['attributes']}
        meta.update(_probe_x(rig))
        meta['compPars'] = COMP_PARS
        meta['betweenFrames'] = _probe_between(rig, meta)
        meta['segmentFnOn'], meta['lastSegmentFnRow'], governs = _probe_fn_rows(rig, meta)
        meta['slopeUnit'], meta['slopeColumns'], hermite, herm_err = _probe_slopes(rig, meta)
        meta['blankSlope'], meta['accel'] = _probe_blank_and_accel(rig, meta)
        meta['fnExpr'] = {'constant': 'constant()', 'linear': 'linear()', 'cubic': 'cubic()'}
        meta['outside'], meta['afterLastKey'] = _probe_outside(rig, meta)
        meta['keyXPrecision'], f32_times = _probe_key_x(rig, meta)
        meta['timePrecision'] = 'float32' if f32_times else 'float64'
        meta['cubicIsHermite'] = hermite
        meta['evalPath'] = ('Animation COMP in playmode input, inputindexunit seconds: a DAT to CHOP (one column of '
                            'times, one sample per row) feeds its first input, and one cook of its out CHOP gives the '
                            'curve at every time, one sample each.')
        meta['slopes'] = ('A cubic key\'s inSlope and outSlope belong to the segment that starts at it: inSlope at '
                          'its start, outSlope at its end, value units per second. key_rows writes inSlope/rate in '
                          'that row\'s inslope and outSlope/rate in the next row\'s outslope (in the last row, its '
                          'inslope too).')
        meta['notes'] = [
            'x = xOrigin + rate * t; rate is the Animation COMP\'s own time rate (me.time.rate), not the attributes '
            'table (attributesUsed: false); a scene COMP must be keyed at its time\'s rate.',
            'Between frames TouchDesigner blends the curve sampled at the two whole x values around the index '
            '(betweenFrames: linear): a key between frames is not snapped, but a step spreads over one frame.',
            'The last segment takes its function from the last row (row governs %s); key_rows writes the last '
            'segment\'s function on both of its rows.' % json.dumps(governs),
            'After the last key the value holds the last segment\'s end (afterLastKey: segment-end): a constant() '
            'last segment keeps the previous key\'s value and the last key\'s own value is never reached.',
            'Time indices pass through a float32 CHOP and key x values are held as float32 (keyXPrecision), so '
            'near 600 s a time resolves to about 6e-5 s.',
            'Rewriting an existing Animation COMP\'s keys table in place left a stale segment function in this '
            'build; build a fresh COMP for every bake.',
            'The range end clamps the index at x = rate*end (rangeEndX): set compPars end past the scene\'s last key.',
        ]
        if not hermite:
            meta['notes'].append('cubic() did not fit a Hermite on the measured slope columns: worst %.3g.' % herm_err)
        cases = []
        for name, keys in CASES:
            rows = _rows(meta, keys)
            ts, vs = rig.evaluate(rig.anim(rows), _times(keys))
            err = max(abs(_model(meta, keys, t) - v) for t, v in zip(ts, vs))
            cases.append({'name': name, 'keys': keys, 'rows': rows, 'channelRow': rig.channel_row,
                          'samples': [[t, v] for t, v in zip(ts, vs)], 'modelMaxErr': err})
        unexplained = [c['name'] for c in cases if not c['modelMaxErr'] < TOL]
        if unexplained:
            raise RuntimeError('the findings do not explain TouchDesigner\'s output for: ' + ', '.join(unexplained))
        meta['keyTimesSnapped'] = False   # 'fractional' fits the model with its keys between frames
        golden = dict(meta, cases=cases)
    finally:
        rig.destroy()
    with open(out_path, 'w', encoding='utf-8', newline='') as f:
        json.dump(golden, f, indent=1)
        f.write('\n')
    return golden
