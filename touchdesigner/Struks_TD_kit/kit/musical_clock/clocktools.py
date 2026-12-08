"""Musical Clock CHOP: the clock patterns POPtober takes kept rebuilding (TouchDesigner side).

Runs as the file-synced Text DAT `clocktools` inside the Musical Clock COMP (kit/musical_clock/); the Script CHOP
`tools` calls Cook() every frame (CookLevel.ALWAYS). Input 0 = StruKture Link's clock (out3), input 1 = an
optional CHOP to hold (`Holdchop`). Outputs one sample per frame:
- `beat_pulse`, `bar_pulse`: 1 on each beat / downbeat, decaying with `Pulsedecay` seconds;
- `loop_phase`: 0 -> 1 over `Loopbars` bars, seamless (Day 3 "Orbitals" climb, Day 4 camera moves);
- `bar_seed`, `phrase_seed`: integers that step per bar / phrase (re-roll randomness on the grid);
- `hold_<name>`: each Holdchop channel sampled at the downbeat and held for the bar (Day 3's energy -> shape);
- `downbeat`, `bar`, `bar_phase` passed through for convenience.
A trail of `Trailchannel` (Day 3's kick wave) comes out of the native Trail CHOP on out2.
"""
_state = {'held': {}, 'primed': False}


def _host():
    return me.parent()


def _core():
    return _host().op('stk_core').module


def Cook(scriptOp):
    host, core = _host(), _core()
    p = host.par
    scriptOp.clear()
    scriptOp.isTimeSlice = False                     # one sample per frame
    scriptOp.numSamples = 1
    if not scriptOp.inputs:
        return
    clk = scriptOp.inputs[0]

    def ch(name, default=0.0):
        c = clk[name]
        return float(c.eval()) if c is not None else default

    bpm_dur = None
    beat, bar, phrase = ch('beat'), ch('bar'), ch('phrase')
    beat_phase, bar_phase = ch('beat_phase'), ch('bar_phase')
    down = ch('downbeat')
    link = p.Link.eval()
    if link is not None and link.par.Bpm.eval() > 0:
        bpm_dur = 60.0 / link.par.Bpm.eval()
    beat_s = bpm_dur or 0.5
    bar_s = beat_s * int(link.par.Beatsperbar) if link is not None else beat_s * 4
    decay = p.Pulsedecay.eval()
    out = {'beat_pulse': core.pulse(beat_phase, beat_s, decay),
           'bar_pulse': core.pulse(bar_phase, bar_s, decay),
           'loop_phase': core.loop_phase(int(bar), bar_phase, max(1, int(p.Loopbars))),
           'bar_seed': float(int(bar)), 'phrase_seed': float(int(phrase)),
           'downbeat': down, 'bar': bar, 'bar_phase': bar_phase, 'beat': beat, 'beat_phase': beat_phase}
    if len(scriptOp.inputs) > 1:
        hold = scriptOp.inputs[1]
        if down >= 0.5 or not _state['primed']:
            _state['held'] = {c.name: float(c.eval()) for c in hold.chans()}
            _state['primed'] = True
        for k, v in _state['held'].items():
            out['hold_' + k] = v
    for k, v in out.items():
        scriptOp.appendChan(k)[0] = v
