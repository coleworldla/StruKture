/**
 * DISGUISE BRIDGE [0.50.0] — `strukture_link`, the Python module StruKture registers inside Designer through its HTTP API
 * (POST /api/session/python/registermodule). Designer runs Python 2.7; every /python/execute call is one Designer undo
 * operation and is rolled back whole when it fails (measured, r32.4.22). A call times out after about a second, so a
 * big bake goes in chunks (disguiseStore BAKE_CHUNK).
 *
 * StruKture calls `call('<json>')` with {op, args}; the answer is JSON. The StruKture Link plugin (a web page in
 * Designer's own window) shares STATE and QUEUE: StruKture pushes what it shows with `poll`, the plugin reads it with
 * `plugin_state` and asks for an action with `plugin_action`, which StruKture picks up on its next poll.
 *
 * Measured facts this relies on (docs/USER_GUIDE.md › DISGUISE BRIDGE has them for users):
 *   - keys are TRACK BEATS; KeySequence.insert(index, t, mode) does not sort; key(i).v / .interpolation are writable;
 *     remove(index, count); a key inserted at a time equal to an existing key's is nudged by 1/1024 beat
 *   - an OSC device takes OSC only while it is in d3.state.devices.devices and started
 *   - a field's range lives in the SockPuppet personality of its module (min / max / default / step)
 *   - d3.Path(unicode) keeps a non-ASCII name; Designer lower-cases a resource's description
 *   - an execute that changes nothing is still an operation (whether it makes an undo step could not be read from
 *     Python), so StruKture polls every 2 s, and every 0.5 s only while the plugin is open
 *   - a registered module's own code runs restricted (its `import d3` is a cut-down facade, `import sys` is refused);
 *     the calling script is not, so it imports d3 and passes it in
 */

/** bumped whenever the module below changes: StruKture re-registers a module whose VERSION differs */
export const DISGUISE_PY_VERSION = 6;
export const DISGUISE_PY_MODULE_NAME = 'strukture_link';

export const DISGUISE_PY_SOURCE = String.raw`# -*- coding: utf-8 -*-
# strukture_link - StruKture's helper inside Designer, registered by StruKture's DISGUISE BRIDGE.
# Every call StruKture makes is one Designer undo operation, rolled back whole if it fails.
# A registered module runs in Designer's restricted scope (its own 'import d3' is a cut-down facade, 'import sys' is
# refused), so the calling script imports d3 and hands it over: call(d3, js).
import json, time

d3 = None

VERSION = ${DISGUISE_PY_VERSION}
STATE = {}
QUEUE = []
SEEN = [0.0]
PLUGIN_SEEN = [0.0]
# a plugin request older than this is dropped: StruKture was not there to act on it
QUEUE_MAX_AGE = 10.0
COPY_SUFFIX = u' - StruKture'


def _u(s):
    if isinstance(s, unicode):
        return s
    try:
        return str(s).decode('utf-8')
    except Exception:
        return unicode(repr(s))


def _tracks():
    return [t for t in d3.resourceManager.allResources(d3.Track) if not _u(t.path).startswith(u'trash/')]


def _track(path):
    for t in _tracks():
        if _u(t.path) == path:
            return t
    raise ValueError('no Designer track at ' + path.encode('utf-8'))


def _find_track(path):
    for t in _tracks():
        if _u(t.path) == path:
            return t
    return None


def _find_layer(track, name):
    for l in track.layers:
        if _u(l.name) == name:
            return l
    return None


def _layer(track, name):
    l = _find_layer(track, name)
    if l is None:
        raise ValueError('no layer called ' + name.encode('utf-8') + ' on ' + _u(track.description).encode('utf-8'))
    return l


def _field(layer, name):
    fs = layer.findSequence(name)
    if not fs:
        raise ValueError('no field ' + name.encode('utf-8') + ' on layer ' + _u(layer.name).encode('utf-8'))
    return fs


def _registry():
    try:
        return d3.subsystems.getSystem(d3.SockPuppetSystem).registry
    except Exception:
        return None


def _personality(reg, module):
    if not reg or not module:
        return None
    return reg.getPersonality(type(module).__name__)


def _range(pers, name):
    if not pers:
        return None
    p = pers.findProperty(name)
    if not p:
        return None
    return {'min': p.min, 'max': p.max, 'default': p.default, 'step': p.step}


def _bpm(track):
    bpm = track.bpm
    steady = all(abs(track.bpmAt(b) - bpm) < 1e-6 for b in (0.0, track.lengthInBeats * 0.25, track.lengthInBeats * 0.5, track.lengthInBeats * 0.75, track.lengthInBeats))
    return bpm, steady


def _track_summary(t):
    bpm, steady = _bpm(t)
    return {'path': _u(t.path), 'name': _u(t.description), 'uid': str(t.uid), 'bpm': bpm, 'steadyBpm': steady,
            'lengthBeats': t.lengthInBeats, 'lengthSec': t.lengthInSec, 'layers': t.nLayers()}


def _resources_of(type_name):
    cls = getattr(d3, type_name.replace('::RP', ''), None)
    if cls is None:
        return []
    out = []
    for r in d3.resourceManager.allResources(cls):
        p = _u(r.path)
        if p.startswith(u'trash/') or p.startswith(u'internal/'):
            continue
        out.append({'path': p, 'name': _u(r.description)})
        if len(out) >= 256:
            break
    return out


def _field_info(layer, fs, pers, with_options):
    seq = fs.sequence
    kind = type(seq).__name__
    info = {'name': _u(fs.name), 'label': _u(fs.userName) or _u(fs.name), 'type': _u(fs.typeName), 'keys': seq.nKeys() if seq else 0,
            'expression': _u(fs.expression.expressionString) if fs.expression else u'', 'range': _range(pers, fs.name)}
    if kind == 'FloatSequence':
        opts = list(fs.options())
        info['kind'] = 'enum' if opts else 'float'
        if opts:
            info['options'] = [_u(o) for o in opts]
        info['value'] = seq.key(0).v if seq.nKeys() else None
    elif kind == 'ResourceSequence':
        info['kind'] = 'resource'
        info['resourceType'] = _u(fs.typeName).replace(u'::RP', u'')
        r0 = seq.key(0).r if seq.nKeys() else None
        info['value'] = _u(r0.path) if r0 else None
        if with_options:
            info['options'] = _resources_of(fs.typeName)
    else:
        info['kind'] = 'other'
    return info


def op_hello(a):
    devs = [d for d in d3.resourceManager.allResources(d3.OscDevice) if not _u(d.path).startswith(u'internal/')]
    active = set(_u(d.path) for d in d3.state.devices.devices)
    return {'version': VERSION, 'project': _u(d3.state.projectName), 'tracks': [_track_summary(t) for t in _tracks()],
            'osc': [{'path': _u(d.path), 'name': _u(d.description), 'receivePort': d.receivePort, 'active': _u(d.path) in active,
                     'started': bool(d.started), 'receiving': bool(d.receiving)} for d in devs]}


def op_track(a):
    t = _track(a['path'])
    reg = _registry()
    layers = []
    for l in t.layers:
        try:
            module = l.module
        except Exception:
            module = None
        pers = _personality(reg, module)
        fields = []
        for fs in l.fields:
            if fs.notSequencable:
                continue
            fields.append(_field_info(l, fs, pers, a.get('options', True)))
        layers.append({'name': _u(l.name), 'uid': str(l.uid), 'module': type(module).__name__ if module else _u(l.moduleType),
                       'tStart': l.tStart, 'tEnd': l.tEnd, 'fields': fields})
    out = _track_summary(t)
    out['layers'] = layers
    return out


def op_copy_track(a):
    src = _track(a['path'])
    folder = a['path'].rsplit(u'/', 1)[0]
    dst = folder + u'/' + _u(src.path).rsplit(u'/', 1)[1].rsplit(u'.', 1)[0] + COPY_SUFFIX + u'.apx'
    for t in d3.resourceManager.allResources(d3.Track):
        if _u(t.path) == dst or _u(t.path) == u'trash/' + dst:
            d3.resourceManager.remove(t.path)
    copy = src.duplicate(d3.Path(dst))
    return {'path': _u(copy.path), 'uid': str(copy.uid)}


def _put_first(seq, t, mode):
    if seq.nKeys() == 0:
        seq.insert(0, t, mode)
        return
    if seq.t(0) != t:
        before = t < seq.t(0)
        seq.insert(0 if before else 1, t, mode)
        seq.remove(1 if before else 0, 1)


def op_bake(a):
    t = _track(a['path'])
    fs = _field(_layer(t, a['layer']), a['field'])
    seq = fs.sequence
    keys = a['keys']
    if a.get('first'):
        if a.get('clearExpression') and fs.expression and fs.expression.expressionString:
            fs.setExpression('')
        if seq.nKeys() > 1:
            seq.remove(1, seq.nKeys() - 1)
        k0 = keys[0]
        _put_first(seq, k0[0], int(k0[2]))
        seq.key(0).v = k0[1]
        seq.key(0).interpolation = int(k0[2])
        keys = keys[1:]
    for k in keys:
        n = seq.nKeys()
        if k[0] <= seq.t(n - 1):
            raise ValueError('keys out of order at beat %r' % k[0])
        seq.insert(n, k[0], int(k[2]))
        seq.key(n).v = k[1]
        seq.key(n).interpolation = int(k[2])
    return {'keys': seq.nKeys()}


def op_bake_resource(a):
    t = _track(a['path'])
    fs = _field(_layer(t, a['layer']), a['field'])
    seq = fs.sequence
    if a.get('clearExpression') and fs.expression and fs.expression.expressionString:
        fs.setExpression('')
    cls = getattr(d3, _u(fs.typeName).replace(u'::RP', u''))
    found = {}
    for beat, path in a['switches']:
        if path not in found:
            found[path] = d3.resourceManager.load(d3.Path(path), cls)
    if seq.nKeys() > 1:
        seq.remove(1, seq.nKeys() - 1)
    first = True
    for beat, path in a['switches']:
        if first:
            _put_first(seq, beat, 0)
            seq.key(0).r = found[path]
            seq.key(0).interpolation = 0
            first = False
            continue
        n = seq.nKeys()
        seq.insert(n, beat, 0)
        seq.key(n).r = found[path]
        seq.key(n).interpolation = 0
    return {'keys': seq.nKeys()}


def op_verify(a):
    t = _track(a['path'])
    fs = _field(_layer(t, a['layer']), a['field'])
    seq = fs.sequence
    if type(seq).__name__ == 'ResourceSequence':
        vals = []
        for b in a['beats']:
            r = seq.evalResource(b)
            vals.append(_u(r.path) if r else None)
        return {'values': vals, 'keys': seq.nKeys()}
    return {'values': [fs.eval(b, 0) for b in a['beats']], 'keys': seq.nKeys(),
            'expression': _u(fs.expression.expressionString) if fs.expression else u''}


def op_set_expr(a):
    # one call is one undo operation and is rolled back whole when it fails: a layer or field that is gone is skipped
    # and said, never an error
    prev = []
    missing = []
    for i, it in enumerate(a['items']):
        t = _find_track(it['path'])
        l = _find_layer(t, it['layer']) if t is not None else None
        fs = l.findSequence(it['field']) if l is not None else None
        if not fs:
            prev.append(None)
            missing.append(i)
            continue
        prev.append(_u(fs.expression.expressionString) if fs.expression else u'')
        fs.setExpression(it['expr'])
    return {'previous': prev, 'missing': missing}


def _osc_devices():
    return [d for d in d3.resourceManager.allResources(d3.OscDevice) if not _u(d.path).startswith(u'internal/') and not _u(d.path).startswith(u'trash/')]


def _is_active(dev):
    return any(_u(x.path) == _u(dev.path) for x in d3.state.devices.devices)


def _osc_status(port):
    for d in _osc_devices():
        if d.receivePort == port:
            return {'found': True, 'created': False, 'path': _u(d.path), 'name': _u(d.description), 'port': port,
                    'active': _is_active(d), 'started': bool(d.started), 'receiving': bool(d.receiving)}
    return {'found': False, 'port': port}


def op_osc(a):
    port = int(a['port'])
    if not a.get('create'):
        return _osc_status(port)
    dev = None
    for d in _osc_devices():
        if d.receivePort == port:
            dev = d
            break
    created = False
    if dev is None:
        dev = d3.resourceManager.loadOrCreate(d3.Path('objects/oscdevice/strukture.apx'), d3.OscDevice)
        if dev.receivePort != port:
            if dev.started:
                dev.stop()
            dev.receivePort = port
        created = True
    if not _is_active(dev):
        d3.state.devices.devices.append(dev)
    if not dev.started:
        dev.start()
    active = _is_active(dev)
    return {'found': True, 'created': created, 'path': _u(dev.path), 'name': _u(dev.description), 'port': dev.receivePort,
            'active': active, 'started': bool(dev.started), 'receiving': bool(dev.receiving)}


def _transport():
    tm = d3.resourceManager.allResources(d3.TransportManager)[0]
    p = tm.player
    tr = tm.track
    out = {'transport': _u(tm.description), 'beat': p.tCurrent, 'playing': bool(p.playing)}
    if tr:
        # the uid too: a re-bake replaces the copy at the same path, and the transport keeps the old one until moved
        out['track'] = {'path': _u(tr.path), 'uid': str(tr.uid), 'name': _u(tr.description), 'bpm': tr.bpm}
    return out


def op_transport(a):
    return _transport()


def op_poll(a):
    global STATE
    now = time.time()
    plugin_ago = (now - PLUGIN_SEEN[0]) if PLUGIN_SEEN[0] else None
    if a.get('standby'):
        # a STANDBY StruKture reads Designer only: what the plugin shows and asks for is the LIVE computer's
        out = {'queue': [], 'transport': _transport(), 'version': VERSION, 'pluginAgo': plugin_ago}
    else:
        STATE = a.get('state') or {}
        SEEN[0] = now
        q = [x for x in QUEUE if now - x.get('at', now) <= QUEUE_MAX_AGE]
        del QUEUE[:]
        out = {'queue': q, 'transport': _transport(), 'version': VERSION, 'pluginAgo': plugin_ago}
    if a.get('oscPort'):
        out['osc'] = _osc_status(int(a['oscPort']))
    return out


OPS = {'hello': op_hello, 'track': op_track, 'copy_track': op_copy_track, 'bake': op_bake, 'bake_resource': op_bake_resource,
       'verify': op_verify, 'set_expr': op_set_expr, 'osc': op_osc, 'transport': op_transport, 'poll': op_poll}


def call(d3mod, js):
    global d3
    d3 = d3mod
    req = json.loads(js)
    fn = OPS.get(req.get('op'))
    if fn is None:
        raise ValueError('strukture_link has no op ' + str(req.get('op')))
    return json.dumps(fn(req.get('args') or {}))


# ---- the StruKture Link plugin (a web page in Designer's own window) ----

def plugin_state():
    PLUGIN_SEEN[0] = time.time()
    seen = SEEN[0]
    return json.dumps({'version': VERSION, 'state': STATE, 'seenAgo': (time.time() - seen) if seen else None})


def plugin_action(js):
    act = json.loads(js)
    if len(QUEUE) < 32:
        act['at'] = time.time()
        QUEUE.append(act)
    return json.dumps({'queued': len(QUEUE)})
`;

/** JSON with every non-ASCII character escaped, so it survives a Python 2 byte-string literal. */
export function asciiJson(value: unknown): string {
  return JSON.stringify(value).replace(/[\u007f-\uffff]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
}

/** The script that runs one op of the module (execute with moduleName = strukture_link). */
export function pyCallScript(op: string, args: unknown): string {
  return `import d3
return call(d3, ${JSON.stringify(asciiJson({ op, args }))})`;
}
