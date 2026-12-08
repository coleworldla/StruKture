"""StruKture Live CHOP: live ROUTING values, conditioned (TouchDesigner side).

Runs as the file-synced Text DAT `live` inside the StruKture Live COMP (kit/strukture_live/); the Script CHOP
`condition` calls Cook() every frame (CookLevel.ALWAYS: the filters are stateful). Input: the live channels of
StruKture Link's out2 matching `Filter`. Each channel gets one conditioner (kit/stk_core.py):
- names matching `Phasechannels` (default `*bar* *beat* *phase*`): PhaseSmoother on the unit circle, so a
  0..1 phase never runs backwards across its wrap; `Phaseoffset` (cycles) re-phases it, e.g. when StruKture's
  grid sits off the music (POPtober findings #19, #22);
- names matching `Kickchannels` (default `*kick*`): KickShaper, i.e. gain, then a soft-knee guard so hits vary
  instead of pinning at 1, then attack/release;
- everything else: a one-euro filter tuned for StruKture's ~14 Hz OSC (findings #16): low lag on fast moves,
  steady when still.
Filter state lives in module globals and resets whenever a tuning parameter changes.
"""
_state = {'key': None, 'filters': {}}


def _host():
    return me.parent()


def _core():
    return _host().op('stk_core').module


def _key(p):
    return tuple(p[n].eval() for n in ('Mincutoff', 'Beta', 'Phasechannels', 'Phaselag', 'Kickchannels',
                                       'Kickgain', 'Kickattack', 'Kickrelease', 'Kickknee'))


def _make(core, p, name):
    if core.match_any(name, p.Phasechannels.eval()):
        return 'phase', core.PhaseSmoother(p.Phaselag.eval())
    if core.match_any(name, p.Kickchannels.eval()):
        return 'kick', core.KickShaper(p.Kickgain.eval(), p.Kickattack.eval(), p.Kickrelease.eval(),
                                       p.Kickknee.eval())
    return 'smooth', core.OneEuro(p.Mincutoff.eval(), p.Beta.eval())


def Cook(scriptOp):
    host, core = _host(), _core()
    p = host.par
    scriptOp.clear()
    scriptOp.isTimeSlice = False                     # one sample per frame, like Link's outputs (the OSC input is time-sliced)
    scriptOp.numSamples = 1
    if not scriptOp.inputs:
        return
    src = scriptOp.inputs[0]
    key = _key(p)
    if key != _state['key']:
        _state['key'], _state['filters'] = key, {}
    n = max(1, src.numSamples)
    dt = n / max(1.0, src.rate)                      # time covered by this cook's slice
    pre, strip, off = p.Prefix.eval(), p.Strip.eval(), p.Phaseoffset.eval()
    for c in src.chans():
        kind, flt = _state['filters'].get(c.name) or _state['filters'].setdefault(c.name, _make(core, p, c.name))
        x = float(c[n - 1])
        if kind == 'phase':
            x = (x + off) % 1.0
        y = flt.step(x, dt)
        name = c.name[len(pre):] if (strip and pre and c.name.startswith(pre)) else c.name
        scriptOp.appendChan(name)[0] = y
