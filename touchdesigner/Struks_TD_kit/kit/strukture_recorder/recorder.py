"""StruKture Recorder: offline export, live bake and realtime capture behind one Record button (TD side).

Runs as the file-synced Text DAT `recorder` inside the StruKture Recorder COMP (kit/strukture_recorder/). It
drives everything through StruKture Link (`Link`, default op.StruKture), so every Lanes / Live / Musical Clock in
the project follows the render automatically.

Modes (`Mode`):
- **offline** (G/A lanes; frame-perfect): Link's clock switches to `export` and its `Exporttime` steps one song
  frame per timeline frame. The timeline runs non-realtime over frames 1 .. Warmup + N; Warmup frames cook
  song time before IN with the writer off (smoothing / trails / holds settle), and the writer arms at the end
  of frame Warmup, so frame Warmup+1 = IN is the first recorded frame. The timeline stays POSITIVE: TD wraps
  negative frames into the range (POPtober, Day 3 bake).
- **baked** (L live routes; frame-perfect): a realtime pass first. StruKture plays IN-Preroll .. OUT+Postroll
  (its transport loop is widened and restored), and every change of Link's live output is stamped:
  - with StruKture's timestamped stream (the destination's timestamp on), by each bundle's own `t`, the
    song time its values describe. That's exact: no calibration shift. A `phase:*` route still measures
    the residual against the beat grid, as a check.
  - otherwise by StruKture's playhead estimate (the play reply + wall clock), self-calibrated on a
    `phase:*` route (live values run 45-60 ms ahead of the reported playhead: findings #20). `phase:bar`
    is measured against the analysis downbeats, which it follows since StruKture's 2026-10-05 update.
  The events are resampled to song frames (kit/stk_core.py) and saved to `Bakefile`. Then an offline render
  with Link's live output switched to `bake_play`.
- **realtime**: StruKture's transport plays IN -> OUT while TD records; Link follows StruKture's transport
  (its timestamped stream when on). Not frame-perfect (start hold, hitches: findings #17); the self-check
  reports it.

Every render ends with a **self-check** (selfcheck.py in a subprocess: frames, A/V length, frozen-frame runs,
the opening low-end hit) into the `check` table and `Lastcheck`.

Threads: StruKture gateway calls run on daemon threads that touch no TouchDesigner object; results queue up and
OnFrameStart (frame_exec) applies them. The self-check is a plain Popen (never a thread + subprocess).
"""
import collections
import json
import math
import os
import subprocess
import sys
import threading
import time

_results = collections.deque()          # (done, result, error) from gateway threads
_rec = {'active': False}                # offline export in progress
_bake = {'active': False}               # bake pass in progress
_rt = {'active': False, 'token': 0}     # realtime capture in progress
PROCS = {}                              # self-check report path -> Popen (module global: never saved)


def _host():
    return me.parent()


def _core():
    return _host().op('stk_core').module


def _link():
    return _host().par.Link.eval()


def _tool():
    return _link().op('link').module.Tool          # Link's gateway call: pure Python, safe on a thread


def _status(msg):
    _host().par.Status = msg
    print('[StruKture Recorder] ' + msg)
    return msg


def _busy():
    return _rec['active'] or _bake['active'] or bool(_bake.get('closing')) or _rt['active']


def _in_thread(work, done, *args):
    def body():
        try:
            res, err = work(*args), None
        except Exception as e:                       # reported on the main thread by done()
            res, err = None, e
        _results.append((done, res, err))
    threading.Thread(target=body, daemon=True).start()


def _later(fn, *args, frames=1, ms=None):
    if ms is None:
        run("args[0](*args[1:])", fn, *args, delayFrames=frames, delayRef=op.TDResources)
    else:
        run("args[0](*args[1:])", fn, *args, delayMilliSeconds=int(ms), delayRef=op.TDResources)


# ---------------------------------------------------------------- naming, audio
def OutPath():
    host, link, core = _host(), _link(), _core()
    name = host.par.Filename.eval().format(
        song=core.sanitize(link.par.Songname.eval()) or 'song', id=link.par.Song.eval(),
        start=int(link.par.Rangestart.eval()), end=int(math.ceil(link.par.Rangeend.eval())),
        mode=host.par.Mode.eval(), date=time.strftime('%Y%m%d_%H%M%S'))
    return host.par.Outdir.eval().rstrip('/\\') + '/' + name + '.mov'


def AudioPath():
    """The song's audio file, from Link (get_song's audioPath), or '' with a status message."""
    p = _link().op('link').module.AudioPath()
    if not p:
        _status('no song audio: StruKture reports no audioPath for %s; pulse Sync on Link' % _link().par.Song.eval())
    return p


def _prepare_writer(path):
    host = _host()
    w = host.op('writer')
    w.par.record = 0
    w.par.file = path
    w.par.fps = int(host.par.Fps)
    w.par.avgbitrate = float(host.par.Bitrate)
    folder = os.path.dirname(os.path.join(project.folder, path))
    os.makedirs(folder, exist_ok=True)
    host.op('song_audio').par.file = AudioPath()
    return w


# ---------------------------------------------------------------- Record / Stop
def Record():
    if _busy():
        return _status('already recording')
    link = _link()
    if link is None or link.par.Rangeend.eval() <= link.par.Rangestart.eval() or link.par.Bpm.eval() <= 0:
        return _status('Link has no song range: pulse Sync on StruKture Link first')
    if _host().par.Source.eval() is None:
        return _status('set Source (the TOP to record)')
    mode = _host().par.Mode.eval()
    if mode == 'offline':
        return _offline_start(False)
    if mode == 'baked':
        return _bake_start()
    return _realtime_start()


def Stop():
    if _rec['active']:
        _offline_finish(aborted=True)
    if _rt['active']:
        _rt_stop(_rt['token'])
    if _bake['active']:
        sampling = _bake['sampling']
        _bake.update(active=False, sampling=False, closing=True)    # no Record until StruKture is as it was
        if sampling:
            _bake_close(_bake['loop'])
        # else StruKture still owes an answer: _bake_playing or _bake_store closes when it comes
        _status('bake stopped')


# ---------------------------------------------------------------- offline
def _offline_start(use_bake):
    host, link = _host(), _link()
    t = host.time
    a, b = link.par.Rangestart.eval(), link.par.Rangeend.eval()
    fps, W = int(host.par.Fps), max(0, int(host.par.Warmup))
    n = int(math.ceil((b - a) * fps - 1e-9))
    path = OutPath()
    w = _prepare_writer(path)
    aud = host.op('song_audio')
    aud.par.playmode = 'specify'
    aud.par.indexunit = 'seconds'
    aud.par.play = True                                # 'specify' outputs silence unless play is on
    aud.par.index.expr = 'parent.Recorder.par.Link.eval().par.Exporttime'
    ex = link.par.Exporttime
    prev = {'rate': t.rate, 'start': t.start, 'end': t.end, 'rangeStart': t.rangeStart, 'rangeEnd': t.rangeEnd,
            'frame': t.frame, 'play': t.play, 'realTime': project.realTime, 'cookRate': project.cookRate,
            'clock': link.par.Clock.eval(), 'ex_mode': ex.mode, 'ex_expr': ex.expr, 'ex_val': ex.val,
            'livesource': link.par.Livesource.eval(), 'livechop': link.par.Livechop.val}
    link.par.Clock = 'export'
    ex.expr = '%r + (me.time.frame - 1 - %d) / %d' % (a, W, fps)     # frame W+1 = IN
    if use_bake:
        link.par.Livesource = 'chop'
        link.par.Livechop = host.op('bake_play')
    _rec.clear()
    _rec.update(active=True, W=W, n=n, last=W + n, armed=False, t0=time.time(), path=path, prev=prev, fps=fps)
    t.play = 0
    project.cookRate = fps
    t.rate = fps
    t.start, t.end, t.rangeStart, t.rangeEnd = 1, W + n, 1, W + n
    t.frame = 1
    project.realTime = False
    _later(_arm, frames=3)
    return _status('exporting %d frames (%.2f .. %.2f s @ %d fps, %d warm-up) -> %s' % (n, a, b, fps, W, path))


def _arm():
    if not _rec['active']:
        return
    if _rec['W'] <= 0:
        _host().op('writer').par.record = 1
        _rec['armed'] = True
    _host().time.play = 1


def OnFrameEnd(frame):
    if not _rec['active']:
        return
    host = _host()
    f = int(frame)
    if not _rec['armed'] and host.time.play and f >= _rec['W']:
        host.op('writer').par.record = 1                # frame W+1 (= IN) is the first recorded frame
        _rec['armed'] = True
    el = max(1e-6, time.time() - _rec['t0'])
    host.par.Progress = '%d/%d  %.1f fps' % (max(0, f - _rec['W']), _rec['n'], f / el)
    if f >= _rec['last']:
        _offline_finish()


def _offline_finish(aborted=False):
    host, link = _host(), _link()
    t = host.time
    host.op('writer').par.record = 0
    p = _rec['prev']
    _rec['active'] = False
    t.play = 0
    project.realTime = p['realTime']
    t.rate = p['rate']
    project.cookRate = p['cookRate']                    # after t.rate: setting the timeline rate touches it
    t.start, t.end, t.rangeStart, t.rangeEnd = p['start'], p['end'], p['rangeStart'], p['rangeEnd']
    t.frame = p['frame']
    t.play = p['play']
    link.par.Clock = p['clock']
    ex = link.par.Exporttime
    if p['ex_mode'] == ParMode.EXPRESSION:
        ex.expr = p['ex_expr']
    else:
        ex.val = p['ex_val']
    link.par.Livesource = p['livesource']
    link.par.Livechop = p['livechop']
    host.op('song_audio').par.index.expr = ''
    host.op('song_audio').par.play = False
    if aborted:
        return _status('export stopped')
    el = time.time() - _rec['t0']
    _status('exported %d frames in %dm%02ds -> %s (self-check running)' % (_rec['n'], el // 60, el % 60, _rec['path']))
    host.par.Lastfile = _rec['path']
    _selfcheck(_rec['path'], _rec['n'])


# ---------------------------------------------------------------- realtime
def _realtime_start():
    host, link = _host(), _link()
    a, b = link.par.Rangestart.eval(), link.par.Rangeend.eval()
    path = OutPath()
    _prepare_writer(path)
    aud = host.op('song_audio')
    aud.par.index.expr = ''
    aud.par.playmode = 'sequential'
    aud.par.cuepointunit = 'seconds'
    aud.par.cuepoint = a
    aud.par.play = False
    token = _rt['token'] + 1
    _rt.update(active=True, recording=False, token=token, path=path, a=a, b=b, clock=link.par.Clock.eval(),
               n=int(math.ceil((b - a) * int(host.par.Fps) - 1e-9)))
    link.par.Clock = 'strukture'                        # lanes follow StruKture's playhead while it plays
    tool = _tool()
    _in_thread(lambda: tool('transport', {'action': 'seek', 't': a}), lambda r, e: _rt_seeked(r, e, token))
    return _status('realtime: seeking StruKture to IN %.2f s' % a)


def _rt_current(token):
    """False for an answer to a capture that was stopped, or to one before this."""
    return _rt['active'] and token == _rt['token']


def _rt_seeked(res, err, token):
    if not _rt_current(token):
        return
    if err is not None:
        return _rt_fail(err)
    host = _host()
    aud = host.op('song_audio')
    aud.par.cuepulse.pulse()
    aud.par.play = True
    tool = _tool()
    _in_thread(lambda: tool('transport', {'action': 'play'}), lambda r, e: _rt_playing(r, e, token))


def _rt_playing(res, err, token):
    if not _rt_current(token):
        if not (_rt['active'] or _bake['active']):      # the play may have come after Stop's pause
            tool = _tool()
            _in_thread(lambda: tool('transport', {'action': 'pause'}), lambda r, e: None)
        return
    if err is not None:
        return _rt_fail(err)
    _rt['recording'] = True
    _host().op('writer').par.record = 1
    _later(_rt_stop, token, ms=(_rt['b'] - _rt['a']) * 1000.0)
    _status('realtime: recording %.2f s -> %s' % (_rt['b'] - _rt['a'], _rt['path']))


def _rt_stop(token):
    if not _rt_current(token):
        return                                          # a stale stop from an earlier capture
    host = _host()
    host.op('writer').par.record = 0
    host.op('song_audio').par.play = False
    _rt['active'] = False
    _link().par.Clock = _rt['clock']
    tool = _tool()
    _in_thread(lambda: tool('transport', {'action': 'pause'}), lambda r, e: None)
    if not _rt['recording']:
        _status('realtime capture stopped before it started: no movie')
        return
    host.par.Lastfile = _rt['path']
    _status('realtime capture done -> %s (self-check running)' % _rt['path'])
    _selfcheck(_rt['path'], _rt['n'])


def _rt_fail(err):
    _rt['active'] = False
    _host().op('writer').par.record = 0
    _host().op('song_audio').par.play = False
    _link().par.Clock = _rt.get('clock', 'timeline')
    return _status('realtime failed: %s' % err)


# ---------------------------------------------------------------- live bake
def BakePath():
    return project.folder + '/' + _host().par.Bakefile.eval().lstrip('/\\')


def _bake_start():
    host, link, core = _host(), _link(), _core()
    a, b = link.par.Rangestart.eval(), link.par.Rangeend.eval()
    pre, post = max(0.0, float(host.par.Preroll)), max(0.0, float(host.par.Postroll))
    tool = _tool()

    def work():
        kinds = core.phase_kinds(tool('get_routes', {}))
        loop = (tool('get_transport', {}) or {}).get('loop')
        wide = core.loop_extension(loop, b + post)
        if wide:
            tool('transport', {'action': 'loop', 'a': wide['a'], 'b': wide['b']})
        try:
            tool('transport', {'action': 'seek', 't': max(0.0, a - pre)})
            r = tool('transport', {'action': 'play'})
        except Exception:
            _loop_back(tool, loop if wide else None)
            raise
        return {'kinds': kinds, 'loop': loop if wide else None, 'w0': time.perf_counter(),
                'p0': float((r or {}).get('positionSec', max(0.0, a - pre)))}

    _bake.clear()
    _bake.update(active=True, sampling=False, a=a, b=b, pre=pre, post=post)
    _in_thread(work, _bake_playing)
    return _status('bake: StruKture plays %.2f .. %.2f s' % (a - pre, b + post))


def _loop_back(tool, loop):
    """On a gateway thread: the loop StruKture had before the bake widened it (None: it did not)."""
    if loop:
        tool('transport', {'action': 'loop', 'a': float(loop['a']), 'b': float(loop['b'])})


def _bake_close(loop):
    """After Stop: pause StruKture and put its loop back."""
    tool = _tool()

    def work():
        try:
            tool('transport', {'action': 'pause'})
        finally:
            _loop_back(tool, loop)

    def done(res, err):
        _bake['closing'] = False
        if err is not None:
            _status('bake stopped; StruKture did not answer, check its transport and loop: %s' % err)

    _in_thread(work, done)


def _bake_playing(res, err):
    if not _bake['active']:                             # stopped while StruKture was starting
        if err is None:
            return _bake_close(res['loop'])
        _bake['closing'] = False                        # it never started, and work() put the loop back
        return
    if err is not None:
        _bake['active'] = False
        return _status('bake failed to start: %s' % err)
    _bake.update(res)
    _bake.update(events={}, sevents={}, stamps=[], tick=None, frames=0, sampling=True)


def _bake_sample():
    """OnFrameStart: stamp every change of Link's live output.

    `events` get StruKture's playhead estimate (the play reply + wall clock). When a new timestamped bundle
    has arrived, `sevents` also get the bundle's own `t`, read from the same cook as the values."""
    core, link = _core(), _link()
    t = _bake['p0'] + (time.perf_counter() - _bake['w0'])
    bundle = link.op('link').module.ReadBundle()
    vals = {c.name: float(c.eval()) for c in link.op('live').chans()}
    core.stamp(_bake['events'], t, vals)
    if bundle and bundle['tick'] != _bake['tick']:
        _bake['tick'] = bundle['tick']
        _bake['stamps'].append(bundle['t'])
        core.stamp(_bake['sevents'], bundle['t'], vals)
    _bake['frames'] += 1
    if t >= _bake['b'] + _bake['post']:
        _bake['sampling'] = False
        _bake_finish()


def _bake_finish():
    tool, core, fps = _tool(), _core(), int(_host().par.Fps)
    w0, p0, loop = _bake['w0'], _bake['p0'], _bake.get('loop')
    want_beats = any(k in ('bar', 'beat') for k in _bake['kinds'].values())

    def work():
        r = tool('transport', {'action': 'pause'})
        drift = round((float(r['positionSec']) - (p0 + (time.perf_counter() - w0))) * 1000.0, 1)
        _loop_back(tool, loop)
        an = (tool('get_analysis', {'curves': ['energy'], 'fps': 1}) or {}) if want_beats else {}
        return {'drift': drift, 'beats': an.get('beats') or [], 'downbeats': an.get('downbeats') or []}

    _in_thread(work, _bake_store)


def _bake_store(res, err):
    if not _bake['active']:                             # stopped after the pass: StruKture is already paused
        _bake['closing'] = False
        return
    host, core, link = _host(), _core(), _link()
    fps = int(host.par.Fps)
    k0, n = core.frame_range(_bake['a'], _bake['b'], _bake['pre'], _bake['post'], fps)
    stream = core.stream_covers(_bake['stamps'], _bake['a'], _bake['b'])
    ev, wrap = (_bake['sevents'] if stream else _bake['events']), set(_bake['kinds'])
    tf = core.flow_start(ev)
    chans = core.resample(ev, k0, n, fps, t_flow=tf, wrap=wrap)
    cal = None
    beats, downbeats = (res or {}).get('beats') or [], (res or {}).get('downbeats') or []
    for name, kind in sorted(_bake['kinds'].items()):
        if name in chans and kind in ('bar', 'beat') and beats:
            lo, hi = _bake['a'] - _bake['pre'] + 0.25, _bake['b'] + _bake['post']
            w = [x for x in core.phase_wraps(chans[name], k0, fps) if lo <= x <= hi]
            ms = core.calibration_ms(w, beats, kind, downbeats)
            if ms is not None:
                cal = {'channel': name, 'kind': kind, 'measured_ms': round(ms, 1)}
                break
    if stream:
        shift = 0.0                          # stamped with each bundle's own song time: nothing to correct
    else:
        if cal is not None:
            host.par.Shift = round(-cal['measured_ms'], 1)
        shift = float(host.par.Shift)
    if shift:
        ev = core.shift_events(ev, shift)
        tf = None if tf is None else tf + shift / 1000.0
        chans = core.resample(ev, k0, n, fps, t_flow=tf, wrap=wrap)
    info = {'timing': 'stream' if stream else 'wall', 'stream_bundles': len(_bake['stamps']),
            'drift_ms': (res or {}).get('drift'), 'flow_start': tf, 'shift_ms': shift, 'calibration': cal,
            'td_frames': _bake['frames'], 'gateway_error': None if err is None else repr(err)}
    data = core.payload(link.par.Song.eval(), host.par.Filename.eval(), fps, k0, chans, wrap,
                        _bake['a'], _bake['b'], _bake['pre'], _bake['post'], info)
    path = BakePath()
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, 'w', encoding='utf-8') as f:
        json.dump(data, f)
    _bake['data'] = data
    _bake['active'] = False
    host.op('bake_play').cook(force=True)
    if stream:
        how = 'stamped by StruKture\'s stream (%d bundles)%s' % (
            len(_bake['stamps']), '; residual on %s: %+.0f ms' % (cal['channel'], cal['measured_ms']) if cal else '')
    elif cal:
        how = 'calibrated on %s: %+.0f ms, shifted %+.0f ms' % (cal['channel'], cal['measured_ms'], shift)
    else:
        how = 'no phase route: shifted by the last measured %+.0f ms' % shift
    _status('baked %d channels x %d frames (%s) -> offline render' % (len(chans), n, how))
    _offline_start(True)


def BakeCook(scriptOp):
    """bake_play: the baked live channels at Link's current song time."""
    scriptOp.clear()
    scriptOp.isTimeSlice = False
    scriptOp.numSamples = 1
    data = _bake.get('data') or _load_bake()
    if not data or not data.get('channels'):
        return
    core, link = _core(), _link()
    i = int(round(link.op('link').module.SongTime() * data['fps']))
    for name in data['channels']:
        scriptOp.appendChan(name)[0] = core.value_at(data, name, i)


def _load_bake():
    try:
        with open(BakePath(), encoding='utf-8') as f:
            _bake['data'] = json.load(f)
    except (OSError, ValueError):
        _bake['data'] = None
    return _bake['data']


# ---------------------------------------------------------------- self-check (Popen + polling, no thread)
def _selfcheck(path, expected):
    host = _host()
    movie = os.path.join(project.folder, path)
    report = movie + '.check.json'
    if os.path.exists(report):
        os.remove(report)
    script = os.path.join(project.folder, 'kit', 'strukture_recorder', 'selfcheck.py')
    proc = subprocess.Popen([sys.executable, script, movie, str(expected), str(int(host.par.Fps)), report,
                             app.binFolder, os.path.join(project.folder, 'kit'), host.par.Mode.eval()],
                            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    PROCS[report] = proc
    _later(_check_poll, report, time.perf_counter(), frames=30)


def _check_poll(report, t0):
    host = _host()
    if os.path.exists(report):
        PROCS.pop(report, None)
        with open(report, encoding='utf-8') as f:
            r = json.load(f)
        rows = [['check', 'value']] + [[k, json.dumps(v)] for k, v in r.items()]
        host.op('check').text = '\n'.join('\t'.join(row) for row in rows)
        runs = r.get('runs') or []
        still = ('freezes %s' % runs if r.get('mode') == 'realtime'
                 else '%d still runs (info: offline frames are drawn deterministically)' % len(runs))
        summary = ('%s: %s frames (expected %s), video %.3f s / audio %s s (rms %.3f), %s, opens on a hit at %s ms%s'
                   % ('PASS' if r.get('pass') else 'FAIL', r.get('frames'), r.get('expected_frames'), r.get('video_s', 0),
                      r.get('audio_s'), r.get('audio_rms') or 0.0, still, r.get('onset_ms'),
                      '' if r.get('pass') else ' | failed: %s' % r.get('failures')))
        host.par.Lastcheck = summary
        _status('self-check ' + summary)
        tool = _tool()
        _in_thread(lambda: tool('log', {'message': '[kit] StruKture Recorder %s %s' % (os.path.basename(r.get('movie', '')), summary)}),
                   lambda res, e: None)
        return
    proc = PROCS.get(report)
    if proc is not None and proc.poll() is None and time.perf_counter() - t0 < 300:
        _later(_check_poll, report, t0, frames=30)
    else:
        PROCS.pop(report, None)
        _status('self-check died without a report')


# ---------------------------------------------------------------- frame + pulse callbacks
def OnFrameStart(frame):
    while _results:
        done, res, err = _results.popleft()
        done(res, err)
    if _bake.get('active') and _bake.get('sampling'):
        _bake_sample()


def OnPulse(par):
    if par.name == 'Record':
        Record()
    elif par.name == 'Stop':
        Stop()
