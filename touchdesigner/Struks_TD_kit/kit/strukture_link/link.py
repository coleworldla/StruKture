"""StruKture Link: the kit's connection to StruKture (TouchDesigner side).

Runs as the file-synced Text DAT `link` inside the StruKture Link COMP (kit/strukture_link/). The COMP's
custom parameters drive it:
- `lanes` (Script CHOP -> out1): every KEYFRAMES lane of the song at the current song time, evaluated exactly
  like StruKture (kit/stk_core.py), named `<Prefix><lane>`;
- live (out2): the OSC In (or the CHOP you point `Livechop` at), filtered by `Livefilter`, minus the six
  `/strukture/time` clock channels (LiveNames);
- `clock` (Script CHOP -> out3): t_song, beat, bar, phrase, their phases, a one-frame `downbeat`, loop_phase,
  section, playing, and `stream` (1 while StruKture's timestamped stream is arriving).

All StruKture traffic goes through its MCP gateway (%APPDATA%/StruKture/mcp.json), never its files, and runs
on a background thread: a gateway call never stalls TouchDesigner's frame. Worker threads touch no
TouchDesigner object; they queue their results, and Tick() (tick_exec, every frame start) applies them.

Clock modes: `timeline` (TD's timeline loops IN -> OUT), `strukture` (follows StruKture's transport) and
`export` (the song time is `Exporttime`, set per frame by the Recorder). In `strukture` mode the song time is
the audible time `heard` from StruKture's timestamped stream (Settings > OSC & NETWORK: the destination's
timestamp on; every bundle starts `/strukture/time t beat bar playing tick heard`), extrapolated between
bundles. While no bundles arrive (timestamps off, or the transport paused) it falls back to polling the
transport every `Pollrate` s.
"""
import collections
import json
import os
import socket
import threading
import time
import uuid

# inter-cook / inter-call state (module globals: the Script CHOP exception to the extension rule)
_follow = {'t': None, 'wall': 0.0, 'playing': False}
_busy = {'sync': False, 'poll': False, 'asked_t': 0.0, 'asked_song': 0.0}
_clk = {'bar': None}
_stream = {'clock': None, 'names': None, 'seen': None}   # StreamClock, its six channel names, the names they came from


def _host():
    return me.parent()


def _core():
    return _host().op('stk_core').module


# ---------------------------------------------------------------- gateway (safe on any thread: no op() here)
def _sources():
    out = []
    for env in ('APPDATA', 'LOCALAPPDATA'):
        base = os.environ.get(env)
        if not base:
            continue
        try:
            with open(os.path.join(base, 'StruKture', 'mcp.json'), encoding='utf-8') as f:
                d = json.load(f)
            if d.get('port') and d.get('token'):
                out.append((int(d['port']), str(d['token'])))
        except (OSError, ValueError):
            pass
    return out


def Gateway(method, params=None, timeout=8.0):
    last = None
    for port, token in _sources():
        req = {'id': uuid.uuid4().hex, 'token': token, 'method': method, 'params': params or {}}
        try:
            with socket.create_connection(('127.0.0.1', port), timeout=timeout) as s:
                s.settimeout(timeout)
                s.sendall((json.dumps(req) + '\n').encode())
                buf = b''
                while b'\n' not in buf:
                    c = s.recv(65536)
                    if not c:
                        raise RuntimeError('closed')
                    buf += c
            resp = json.loads(buf.split(b'\n', 1)[0].decode('utf-8', 'replace'))
            if 'error' in resp:
                e = resp['error']
                if isinstance(e, dict) and e.get('code') == 401:
                    last = e
                    continue
                raise RuntimeError(json.dumps(e))
            return resp.get('result')
        except OSError as ex:
            last = str(ex)
    raise RuntimeError('no StruKture gateway answered (%s): is StruKture running?' % last)


def Tool(name, args=None):
    r = Gateway('tools/call', {'name': name, 'arguments': args or {}})
    txt = '\n'.join(c['text'] for c in (r or {}).get('content', []) if c.get('type') == 'text')
    if (r or {}).get('isError'):
        raise RuntimeError('%s: %s' % (name, txt))
    try:
        v = json.loads(txt)
    except ValueError:
        return txt
    if isinstance(v, str):
        try:
            v = json.loads(v)
        except ValueError:
            pass
    return v


_results = collections.deque()                       # (done, result, error) from worker threads


def _in_thread(work, done, *args):
    """Run work(*args) on a daemon thread; Tick() calls done(result, error) on the main thread.

    The worker touches no TouchDesigner object (not even run() or op.X): it only appends to a deque,
    which Tick() drains at the next frame start.
    """
    def body():
        try:
            res, err = work(*args), None
        except Exception as e:                       # reported on the main thread by done()
            res, err = None, e
        _results.append((done, res, err))
    threading.Thread(target=body, daemon=True).start()


def _drain():
    while _results:
        done, res, err = _results.popleft()
        done(res, err)


def _status(msg):
    _host().par.Status = msg
    print('[StruKture Link] ' + msg)
    return msg


# ---------------------------------------------------------------- sync
def Sync():
    """Pull song, lanes, cues, range, beat grid and grid check from StruKture (background thread)."""
    if _busy['sync']:
        return _status('sync already running')
    host = _host()
    req = {'song': '' if host.par.Followactive.eval() else host.par.Song.eval().strip(),
           'in': host.par.Inpattern.eval(), 'out': host.par.Outpattern.eval()}
    _core_cache['core'] = _core()                    # resolved here: worker threads never call op()
    _busy['sync'] = True
    _status('syncing...')
    _in_thread(_sync_work, _sync_done, req)


def _sync_work(req):
    proj = Tool('get_project') or {}
    song = req['song'] or proj.get('activeSong') or ''
    out = {'song': song, 'active': proj.get('activeSong'),
           'info': Tool('get_song', {'song': song}) or {},
           'keys': Tool('get_keyframes', {'song': song}) or [],
           'cues': Tool('get_cues', {'song': song}) or [],
           'loop': (Tool('get_transport') or {}).get('loop'),
           'grid': Tool('get_analysis', {'song': song, 'curves': ['energy'], 'fps': 1}) or {}}
    # grid check needs the range first: the same pick_range the main thread will use
    core = _core_for_thread()
    rng = core.pick_range(out['cues'], req['in'], req['out'], out['loop'])
    out['range'] = rng
    bpm = float(out['info'].get('currentBpm') or out['info'].get('bpm') or 0)
    out['gridcheck'] = None
    if rng and bpm > 0:
        bd = 60.0 / bpm
        t0 = max(0.0, rng[0] - 2 * bd)
        low = Tool('get_analysis', {'song': song, 'curves': ['low'], 'fps': 30, 'from': t0, 'to': rng[0] + 5 * bd})
        out['gridcheck'] = core.onset_offset(rng[0], low['curves']['low'], int(low.get('fps', 30)),
                                             float(low.get('from', t0)), bd)
    return out


_core_cache = {}


def _core_for_thread():
    """stk_core for worker threads: imported from the module the main thread already compiled."""
    return _core_cache['core']


def _sync_done(res, err):
    _busy['sync'] = False
    host = _host()
    if err is not None:
        return _status('sync failed: %s' % err)
    info = res['info']
    host.op('song_json').text = json.dumps({k: info.get(k) for k in
                                           ('id', 'name', 'bpm', 'currentBpm', 'durationSec', 'tempoMap', 'beatDur',
                                            'audioPath')},
                                          indent=1)
    host.op('keys_json').text = json.dumps(res['keys'])
    host.op('cues_json').text = json.dumps(res['cues'], indent=1)
    g = res['grid']
    host.op('grid_json').text = json.dumps({'beats': g.get('beats') or [], 'downbeats': g.get('downbeats') or [],
                                            'sections': g.get('sections') or []})
    host.par.Song = info.get('id') or res['song']
    host.par.Songname = info.get('name') or ''
    host.par.Bpm = float(info.get('currentBpm') or info.get('bpm') or 0)
    host.par.Duration = float(info.get('durationSec') or 0)
    rng = res['range']
    if rng:
        host.par.Rangestart, host.par.Rangeend, host.par.Rangesource = rng[0], rng[1], rng[2]
    else:
        host.par.Rangestart, host.par.Rangeend, host.par.Rangesource = 0.0, host.par.Duration.eval(), 'song'
    gc = res['gridcheck']
    host.par.Gridcheck = round(gc, 3) if gc is not None else 0.0
    _busy['song_seen'] = res['active']
    host.op('lanes').cook(force=True)
    used = len([k for k in res['keys'] if k.get('keys')])
    warn = ('; GRID CHECK: the low end rises %+.2f beats from IN, so the beat grid may sit off the music' % gc
            if gc is not None and abs(gc) > 0.25 else '')
    msg = 'synced "%s": %d lanes, %.1f BPM, range %.3f-%.3f s (%s)%s' % (
        host.par.Songname.eval(), used, host.par.Bpm.eval(), host.par.Rangestart.eval(),
        host.par.Rangeend.eval(), host.par.Rangesource.eval(), warn)
    _in_thread(lambda m: Tool('log', {'message': '[kit] StruKture Link ' + m}), lambda r, e: None, msg)
    return _status(msg)


# ---------------------------------------------------------------- per-frame tick (executeDAT frameStart)
def Tick():
    """Reads StruKture's timestamped stream, then starts background polls when due: the transport (Clock =
    strukture, only while the stream is silent) and the active song (Autosync)."""
    host = _host()
    _drain()
    _core_cache['core'] = _core()
    now = time.perf_counter()
    _read_stream(host, now)
    if host.par.Clock.eval() == 'strukture' and not StreamFresh(now) and not _busy['poll'] \
            and now - _busy['asked_t'] >= max(0.1, host.par.Pollrate.eval()):
        _busy['poll'], _busy['asked_t'] = True, now
        _in_thread(lambda: Tool('get_transport'), _poll_done)
    if host.par.Autosync.eval() and host.par.Followactive.eval() and not _busy['sync'] \
            and now - _busy['asked_song'] >= 2.0:
        _busy['asked_song'] = now
        _in_thread(lambda: (Tool('get_project') or {}).get('activeSong'), _song_check_done)


def _poll_done(tr, err):
    _busy['poll'] = False
    if err is not None or not isinstance(tr, dict):
        return
    _follow['t'] = float(tr.get('positionSec', 0.0))
    _follow['wall'] = time.perf_counter()
    _follow['playing'] = bool(tr.get('playing'))


def _song_check_done(active, err):
    if err is None and active and active != _busy.get('song_seen'):
        _busy['song_seen'] = active
        Sync()


# ---------------------------------------------------------------- StruKture's timestamped stream
def _clock_names(src):
    """The six /strukture/time channels in `src` (cached until its channel names change), else None."""
    names = tuple(c.name for c in src.chans())
    if names != _stream['seen']:
        _stream['seen'], _stream['names'] = names, _core().stream_clock_names(names)
    return _stream['names']


def ReadBundle():
    """The /strukture/time values in live_src right now ({role: value}), else None (timestamps off).

    `t` is the song time the bundle's live values describe. Read it in the same breath as the values: the
    Recorder's bake stamps them with it."""
    src = _host().op('live_src')
    roles = _clock_names(src)
    return {r: float(src[n].eval()) for r, n in roles.items()} if roles else None


def _read_stream(host, now):
    if _stream['clock'] is None:
        _stream['clock'] = _core().StreamClock()
    vals = ReadBundle()
    if vals:
        _stream['clock'].update(vals, now)


def StreamFresh(now=None):
    """Is StruKture's timestamped stream arriving (a new bundle within the last few bundle intervals)?"""
    c = _stream['clock']
    return bool(c and c.fresh(time.perf_counter() if now is None else now))


def LiveNames():
    """`live`'s channel names: Livefilter's matches, minus the /strukture/time clock channels."""
    host, core = _host(), _core()
    src = host.op('live_src')
    clock = set((_clock_names(src) or {}).values())
    pats = host.par.Livefilter.eval()
    return ' '.join(c.name for c in src.chans() if c.name not in clock and core.match_any(c.name, pats))


# ---------------------------------------------------------------- song time
def SongTime():
    host = _host()
    mode = host.par.Clock.eval()
    a, b = host.par.Rangestart.eval(), host.par.Rangeend.eval()
    if mode == 'export':
        return host.par.Exporttime.eval()
    if mode == 'strukture':
        now = time.perf_counter()
        if StreamFresh(now):
            return _stream['clock'].song_time(now, which='heard')
        if _follow['t'] is None:
            return a
        return _follow['t'] + ((now - _follow['wall']) if _follow['playing'] else 0.0)
    span = b - a
    return a + (host.time.seconds % span) if span > 0 else a


def AudioPath():
    """The synced song's audio file (get_song's audioPath; the song-folder read on older StruKture), or ''."""
    host = _host()
    info = json.loads(host.op('song_json').text or '{}')
    return _core().audio_path(info, host.par.Song.eval() or info.get('id'))


def Playing():
    host = _host()
    if host.par.Clock.eval() == 'strukture':
        if StreamFresh():
            return 1.0 if _stream['clock'].playing else 0.0
        return 1.0 if _follow['playing'] else 0.0
    return 1.0 if host.time.play else 0.0


# ---------------------------------------------------------------- Script CHOP callbacks
def LanesCook(scriptOp):
    """`lanes`: one sample per lane at the current song time."""
    host, core = _host(), _core()
    scriptOp.clear()
    tracks = json.loads(host.op('keys_json').text or '[]')
    info = json.loads(host.op('song_json').text or '{}')
    bpm = float(info.get('currentBpm') or info.get('bpm') or 0)
    scriptOp.numSamples = 1
    if bpm <= 0:
        return
    b = core.beats([SongTime()], bpm, info.get('tempoMap'))
    pre = host.par.Prefix.eval()
    for i, tr in enumerate(tracks):
        keys = tr.get('keys') or []
        if keys:
            name = core.lane_channel(pre, tr.get('name') or ('track_%d' % i))
            scriptOp.appendChan(name)[0] = float(core.eval_track(keys, b, tr.get('smooth', True))[0])


def ClockCook(scriptOp):
    """`clock`: musical position at the current song time, anchored per `Anchor`."""
    host, core = _host(), _core()
    scriptOp.clear()
    scriptOp.numSamples = 1
    t = SongTime()
    bpm = host.par.Bpm.eval()
    scriptOp.appendChan('t_song')[0] = t
    if bpm <= 0:
        return
    a, b = host.par.Rangestart.eval(), host.par.Rangeend.eval()
    c = core.clock(t, bpm, _anchor(a), offset=host.par.Gridoffset.eval(),
                   beats_per_bar=int(host.par.Beatsperbar), bars_per_phrase=int(host.par.Barsperphrase),
                   loop=(a, b))
    down = 1.0 if (_clk['bar'] is not None and c['bar'] != _clk['bar']) else 0.0
    _clk['bar'] = c['bar']
    for n in ('beat', 'bar', 'phrase', 'beat_phase', 'bar_phase', 'phrase_phase', 'loop_phase'):
        scriptOp.appendChan(n)[0] = float(c[n])
    scriptOp.appendChan('downbeat')[0] = down
    scriptOp.appendChan('section')[0] = float(_section_index(t))
    scriptOp.appendChan('playing')[0] = Playing()
    scriptOp.appendChan('stream')[0] = 1.0 if StreamFresh() else 0.0


def _anchor(range_start):
    host = _host()
    mode = host.par.Anchor.eval()
    if mode == 'zero':
        return 0.0
    if mode == 'downbeats':
        dbs = json.loads(host.op('grid_json').text or '{}').get('downbeats') or []
        if dbs:
            return min(dbs, key=lambda d: abs(d - range_start))
    return range_start


def _section_index(t):
    secs = json.loads(_host().op('grid_json').text or '{}').get('sections') or []
    for i, s in enumerate(secs):
        if s.get('start', 0) <= t < s.get('end', 0):
            return i
    return -1


def OnPulse(par):
    if par.name == 'Sync':
        Sync()
