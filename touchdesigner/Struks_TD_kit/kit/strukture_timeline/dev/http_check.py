"""Link server checks for Strukture Timeline (protocol strukture.timeline.1, docs/TOUCHDESIGNER_BRIDGE_PROTOCOL.md).

System Python, urllib only, against a component TouchDesigner is serving. First, in TouchDesigner, build one with
dev/serve_check.py (it makes <root>/strukture_timeline, the scene rig <root>/scenes/night_signal and a template),
then from a shell (<kit> = the repo's touchdesigner/Struks_TD_kit):
    py -3 <kit>/kit/strukture_timeline/dev/http_check.py --port 47940 --pin ''
Prints 'PASS <check>' or 'FAIL <check>: <why>' per check and ends with 'RESULT <passed>/<total>'. A check that
cannot run here prints 'SKIP' and is not counted. The checks leave no scene behind, but the scene COMPs the
scenecomp check makes stay (the link cannot delete COMPs): run them against a fresh serve_check start().

    py -3 .../http_check.py --measure [--max-mib 256]
sends growing bodies instead and prints the largest one the Web Server DAT took whole.

The timecode checks need show timecode from serve_check (run_tc), one step at a time (in a plain run they are
skipped); --keep leaves the scenes in place between the steps:
    serve_check run_tc(4230.0)  then  --only tc_running,tc_hitch --keep  (REFUSED while it runs, and right after
                                                                          TouchDesigner was held up)
    serve_check hold_tc()       then  --only tc_held --keep      (allowed; clock put back exactly; a preview left on)
    serve_check run_tc()        then  --only tc_moved --keep     (the preview from held ended)
    serve_check drop_tc()       then  --only tc_absent --keep    (no timecode: a preview, left on)
    serve_check appear_tc(4300.0) then --only tc_appeared --keep (a reading that stands still does not end it)
    serve_check run_tc()        then  --only tc_moved            (it moves: the preview ended)
pin and spoof check what the network address gets: served with serve_check start(network='all', pin='2468') run
them with --pin 2468 (the whole run then sends that PIN); served without a PIN the server listens on 127.0.0.1
alone and the network address must not connect.
"""
import http.client
import argparse
import base64
import copy
import json
import os
import socket
import sys
import threading
import time
import traceback
import urllib.error
import urllib.request

PROTOCOL = 'strukture.timeline.1'
BASE = '/strukture/v1/'
FIXTURE = os.path.normpath(os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..', '..', 'tests',
                                        'fixtures', 'timeline', 'scene_min.json'))
NIGHT = 'night-signal'
GLASS = 'glass-harbor'
STATUS_KEYS = {'ok', 'protocol', 'component', 'td', 'project', 'projectSaved', 'name', 'rate', 'showRate', 'cookRate',
               'clock', 'active', 'preview', 'next', 'scenes', 'setlist', 'overridden', 'sceneOverlaps', 'gpu',
               'output', 'status'}
CLOCK_KEYS = {'source', 'state', 'held', 'tc', 'fps', 'seconds', 'dropouts', 'glitches', 'jumps', 'latencyMs',
              'playing', 'droppedFrames', 'droppedLastMinute'}
SUMMARY_KEYS = {'id', 'name', 'order', 'startTc', 'startSec', 'length', 'rate', 'sceneComp', 'target', 'bakeVersion',
                'bakedAt', 'baker', 'worstError', 'channels', 'keys', 'thumb', 'thumbAt', 'editedInTd', 'missing'}
PAR_KEYS = {'name', 'label', 'style', 'page', 'min', 'max', 'normMin', 'normMax', 'clampMin', 'clampMax', 'mode',
            'kind', 'drivable'}
DEV_ORIGIN = 'http://localhost:5173'  # StruKture's dev page on this computer
CORS = {'access-control-allow-origin': DEV_ORIGIN, 'access-control-allow-headers': 'Content-Type, X-Strukture-Pin',
        'access-control-allow-methods': 'GET, POST, DELETE, OPTIONS', 'vary': 'Origin'}
SETLIST_KEYS = {'id', 'name', 'order', 'startTc', 'sceneComp', 'assignedBy', 'assignedAt'}
PREVIEW_ENDED = 'The preview ended: show timecode is running.'
CODES = {'BAD_REQUEST': 400, 'PROTOCOL': 400, 'NOT_FOUND': 404, 'PIN': 403, 'FORBIDDEN': 403, 'REFUSED': 409,
         'BUSY': 409, 'INTERNAL': 500}


class Skip(Exception):
    pass


class Link:
    def __init__(self, port, pin, host='127.0.0.1', timeout=15.0):
        self.port, self.pin, self.host, self.timeout = port, pin, host, timeout

    def call(self, method, path, body=None, raw=None, pin=None, host=None, headers=None):
        """(HTTP status, lower-cased headers, parsed JSON or None, raw bytes). `path` is under /strukture/v1/
        unless it starts with '/'. `headers`: more request headers (Origin, Host)."""
        url = 'http://%s:%d%s' % (host or self.host, self.port, path if path.startswith('/') else BASE + path)
        data = raw if raw is not None else (json.dumps(body).encode('utf-8') if body is not None else None)
        extra, headers = headers or {}, {'Content-Type': 'application/json'} if data is not None else {}
        headers.update(extra)
        pin = self.pin if pin is None else pin
        if pin:
            headers['X-Strukture-Pin'] = pin
        req = urllib.request.Request(url, data=data, method=method, headers=headers)
        try:
            with urllib.request.urlopen(req, timeout=self.timeout) as r:
                status, hdrs, raw_body = r.status, r.headers, r.read()
        except urllib.error.HTTPError as e:
            status, hdrs, raw_body = e.code, e.headers, e.read()
        hdrs = {k.lower(): v for k, v in hdrs.items()}
        try:
            parsed = json.loads(raw_body) if raw_body else None
        except ValueError:
            parsed = None
        if status >= 400:
            _error_shape(status, parsed, raw_body)
        return status, hdrs, parsed, raw_body

    def ok(self, method, path, body=None, **kw):
        status, _, j, raw = self.call(method, path, body, **kw)
        if status != 200 or not isinstance(j, dict) or j.get('ok') is not True:
            raise AssertionError('%s %s: HTTP %s %s' % (method, path, status, raw[:300]))
        return j

    def error(self, code, method, path, body=None, **kw):
        status, _, j, raw = self.call(method, path, body, **kw)
        if status != CODES[code] or not isinstance(j, dict) or j.get('code') != code:
            raise AssertionError('%s %s: expected %s, got HTTP %s %s' % (method, path, code, status, raw[:300]))
        return j


def _error_shape(status, j, raw):
    """Every error is {ok: false, code, message}: one sentence, never a traceback."""
    if not isinstance(j, dict) or set(j) != {'ok', 'code', 'message'} or j['ok'] is not False:
        raise AssertionError('HTTP %s is not an error reply: %r' % (status, raw[:300]))
    if CODES.get(j['code']) != status:
        raise AssertionError('code %s came with HTTP %s' % (j['code'], status))
    if not isinstance(j['message'], str) or not j['message'] or 'Traceback' in j['message']:
        raise AssertionError('error message %r' % j['message'])


def _near(a, b, tol=1e-6):
    return abs(a - b) <= tol


def _scene(st, sid):
    return next((s for s in st['scenes'] if s['id'] == sid), None)


def _wait(fn, seconds, step=0.05):
    end = time.monotonic() + seconds
    while True:
        v = fn()
        if v or time.monotonic() > end:
            return v
        time.sleep(step)


class Checks:
    def __init__(self, link, root):
        self.L, self.root = link, root.rstrip('/')
        self.rig = self.root + '/scenes/night_signal'
        self.rate = None
        self.thumbs = {}

    def status(self):
        return self.L.ok('GET', 'status')

    # ---- the checks, in order (later ones build on earlier ones) ----

    def check_status(self):
        status, hdrs, j, raw = self.L.call('GET', 'status')
        assert status == 200 and hdrs.get('content-type') == 'application/json', (status, hdrs)
        assert 'access-control-allow-origin' not in hdrs, 'CORS headers without an Origin: %r' % hdrs
        assert set(j) == STATUS_KEYS, sorted(set(j) ^ STATUS_KEYS)
        assert set(j['clock']) == CLOCK_KEYS, sorted(set(j['clock']) ^ CLOCK_KEYS)
        assert j['ok'] is True and j['protocol'] == PROTOCOL, j['protocol']
        assert isinstance(j['rate'], (int, float)) and j['rate'] > 0, j['rate']
        assert j['clock']['state'] in ('LOCKED', 'FREEWHEEL', 'LOST', 'INTERNAL'), j['clock']
        assert j['scenes'] == [], 'the component already holds scenes: %r' % [s['id'] for s in j['scenes']]
        self.rate = j['rate']

    def check_options(self):
        for ep in ('scene', 'status', 'thumb'):
            status, hdrs, _, raw = self.L.call('OPTIONS', ep, pin='', headers={'Origin': DEV_ORIGIN})
            assert status == 204 and raw == b'', (ep, status, raw)
            for k, v in CORS.items():
                assert hdrs.get(k) == v, '%s: %s is %r' % (ep, k, hdrs.get(k))

    def check_web_pages(self):
        """No web page drives the link: a foreign Origin or (no PIN) a Host that is not this computer is FORBIDDEN;
        StruKture's dev page gets its own origin back, never '*'."""
        status, hdrs, j, _ = self.L.call('GET', 'status', headers={'Origin': DEV_ORIGIN})
        assert status == 200 and hdrs.get('access-control-allow-origin') == DEV_ORIGIN, hdrs
        assert self.L.call('GET', 'status', headers={'Origin': 'https://juce.backend'})[0] == 200
        for origin in ('https://example.com', 'null', 'http://localhost.example.com:5173'):
            e = self.L.error('FORBIDDEN', 'GET', 'status', headers={'Origin': origin})
            assert 'web pages' in e['message'], e
            st, hd, _, _ = self.L.call('OPTIONS', 'scene', headers={'Origin': origin})
            assert st == 403 and 'access-control-allow-origin' not in hd, (origin, st, hd)
        e = self.L.error('FORBIDDEN', 'POST', 'setlist', {'protocol': PROTOCOL, 'songs': []},
                         headers={'Origin': 'https://example.com'})
        host = 'rebound.example.com:%d' % self.L.port
        if self.L.pin:  # All Adapters with a PIN: the PIN is the lock, any Host passes
            assert self.L.call('GET', 'status', headers={'Host': host})[0] == 200
        else:
            e = self.L.error('FORBIDDEN', 'GET', 'status', headers={'Host': host})
            assert 'not this computer' in e['message'], e
            for ok_host in ('localhost:%d' % self.L.port, '127.0.0.1:%d' % self.L.port, socket.gethostname()):
                assert self.L.call('GET', 'status', headers={'Host': ok_host})[0] == 200, ok_host

    def check_setlist(self):
        songs = [{'id': 'paper-moons', 'name': 'Paper Moons', 'order': 1, 'startTc': '01:04:00:00',
                  'startSec': 3840.0, 'length': None, 'sceneComp': None},
                 {'id': NIGHT, 'name': 'Night Signal', 'order': 0, 'startTc': '01:00:00:00', 'startSec': 3600.0,
                  'length': 222.0, 'sceneComp': self.rig}]
        r = self.L.ok('POST', 'setlist', {'protocol': PROTOCOL, 'songs': songs})
        assert r == {'ok': True}, r
        sl = self.status()['setlist']
        assert [x['id'] for x in sl] == [NIGHT, 'paper-moons'], sl
        for x in sl:
            assert set(x) == SETLIST_KEYS, sorted(set(x) ^ SETLIST_KEYS)
        assert sl[0]['sceneComp'] == self.rig and sl[0]['assignedBy'] == 'strukture', sl[0]
        assert sl[1]['sceneComp'] is None and sl[1]['assignedAt'] is None, sl[1]
        for bad in ({'protocol': PROTOCOL}, {'protocol': PROTOCOL, 'songs': [songs[0], songs[0]]},
                    {'protocol': PROTOCOL, 'songs': [dict(songs[0], sceneComp='scenes/x')]},
                    {'protocol': PROTOCOL, 'songs': [dict(songs[0], order='1')]}):
            self.L.error('BAD_REQUEST', 'POST', 'setlist', bad)
        self.L.error('PROTOCOL', 'POST', 'setlist', {'songs': []})

    def scene_min(self):
        with open(FIXTURE, encoding='utf-8') as f:
            p = json.load(f)
        if self.rate is None:  # a run of only some checks
            self.rate = self.status()['rate']
        p['scene'].update(sceneComp=self.rig, target=self.rig, rate=self.rate)
        for ch in p['channels']:
            ch['op'] = self.rig
        return p

    def check_scene(self):
        slow = self.scene_min()
        slow['scene']['rate'] = self.rate / 2
        e = self.L.error('REFUSED', 'POST', 'scene', slow)
        assert '%g fps' % self.rate in e['message'], e
        assert _scene(self.status(), NIGHT) is None, 'a refused bake is listed'
        r = self.L.ok('POST', 'scene', self.scene_min())
        assert r == {'ok': True, 'id': NIGHT, 'channels': 2, 'keys': 7}, r
        s = _scene(self.status(), NIGHT)
        assert s is not None, 'status does not list it'
        assert set(s) == SUMMARY_KEYS, sorted(set(s) ^ SUMMARY_KEYS)
        assert (s['channels'], s['keys'], s['rate'], s['missing']) == (2, 7, self.rate, []), s
        assert s['sceneComp'] == self.rig and s['bakeVersion'] == 'v1-3f2a9c', s

    def check_verify(self):
        times = [float(t) for t in range(9)]
        r = self.L.ok('POST', 'verify', {'protocol': PROTOCOL, 'id': NIGHT, 'times': times})
        v = r['values']
        assert r['id'] == NIGHT and sorted(v) == ['c0', 'c1'], r
        assert len(v['c0']) == 9 and len(v['c1']) == 9, {k: len(x) for k, x in v.items()}
        # c0: linear 0.25 -> 0.75 over 0..2 s, flat 0.5 from 4 s; c1: menu index 0 until 4 s, then 1
        want = {('c0', 0): 0.25, ('c0', 1): 0.5, ('c0', 5): 0.5, ('c0', 6): 0.5, ('c0', 7): 0.5,
                ('c1', 1): 0.0, ('c1', 2): 0.0, ('c1', 5): 1.0, ('c1', 6): 1.0}
        bad = {k: v[k[0]][k[1]] for k, w in want.items() if not _near(v[k[0]][k[1]], w)}
        assert not bad, 'values off: %r' % bad
        self.L.error('NOT_FOUND', 'POST', 'verify', {'protocol': PROTOCOL, 'id': 'low-tide', 'times': [0.0]})

    def check_times(self):
        rows = [{'id': NIGHT, 'order': 1, 'startTc': '01:11:00:00', 'startSec': 4260.0, 'fps': '30', 'length': 222.0},
                {'id': 'paper-moons', 'order': 9, 'startTc': '00:00:00:00', 'startSec': 0.0, 'fps': '30',
                 'length': None}]
        r = self.L.ok('POST', 'times', {'protocol': PROTOCOL, 'scenes': rows})
        assert r == {'ok': True, 'updated': [NIGHT], 'unknown': ['paper-moons']}, r
        s = _scene(self.status(), NIGHT)
        assert (s['startSec'], s['startTc']) == (4260.0, '01:11:00:00'), (s['startSec'], s['startTc'])

    def check_inspect(self):
        r = self.L.ok('GET', 'inspect?op=' + self.rig)
        assert (r['path'], r['name'], r['type']) == (self.rig, 'night_signal', 'base'), r
        pars = {p['name']: p for p in r['pars']}
        assert set(pars) == {'Hue', 'Mood', 'Level', 'Strobe', 'Label', 'Go', 'Glow'}, sorted(pars)
        for p in r['pars']:
            assert PAR_KEYS <= set(p), (p['name'], sorted(PAR_KEYS - set(p)))
        kinds = {n: (p['kind'], p['drivable']) for n, p in pars.items()}
        assert kinds == {'Hue': ('float', True), 'Mood': ('menu', True), 'Level': ('int', True),
                         'Strobe': ('toggle', True), 'Label': (None, False), 'Go': (None, False),
                         'Glow': ('float', False)}, kinds
        h = pars['Hue']
        assert (h['page'], h['min'], h['max'], h['mode'], h['style']) == ('Look', 0.0, 1.0, 'constant', 'Float'), h
        assert pars['Mood']['menuNames'] == ['calm', 'build', 'drop'], pars['Mood']
        assert pars['Mood']['menuLabels'] == ['Calm', 'Build', 'Drop'], pars['Mood']
        assert pars['Level']['normMax'] == 10.0, pars['Level']
        assert pars['Glow']['mode'] == 'expression' and 'expression' in pars['Glow']['reason'], pars['Glow']
        assert pars['Label'].get('reason') and pars['Go'].get('reason'), (pars['Label'], pars['Go'])
        assert 'reason' not in h and 'menuNames' not in h, h
        assert {(c['name'], c['type']) for c in r['children']} == {('detail', 'base')}, r['children']
        top = self.L.ok('GET', 'inspect?op=%s/look&all=1' % self.rig)
        names = {p['name'] for p in top['pars']}
        assert top['type'] == 'constant' and {'colorr', 'colorg', 'colorb', 'alpha'} <= names, sorted(names)[:20]
        odd = [p['name'] for p in top['pars'] if p['kind'] is None and p['style'] != 'Menu']
        assert not odd, 'not numeric, toggle or menu: %r' % odd  # a Menu without entries is listed, not drivable
        assert all(not p['drivable'] for p in top['pars'] if p['kind'] is None), 'an undrivable par is drivable'
        assert top['children'] == [], top['children']
        self.L.error('NOT_FOUND', 'GET', 'inspect?op=%s/nothing_here' % self.root)
        self.L.error('BAD_REQUEST', 'GET', 'inspect?op=scenes/night_signal')
        self.L.error('BAD_REQUEST', 'GET', 'inspect')

    def check_scenecomp(self):
        a = self.L.ok('POST', 'scenecomp', {'protocol': PROTOCOL, 'name': 'paper moons'})
        assert a == {'ok': True, 'path': self.root + '/scenes/paper_moons'}, a
        b = self.L.ok('POST', 'scenecomp', {'protocol': PROTOCOL, 'name': 'paper moons'})
        assert b['path'] == self.root + '/scenes/paper_moons_2', b
        i = self.L.ok('GET', 'inspect?op=' + a['path'])
        assert 'Hue' in {p['name'] for p in i['pars']}, 'not a copy of the Template COMP: %r' % i['pars']
        e = self.L.ok('POST', 'scenecomp', {'protocol': PROTOCOL, 'name': 'low tide', 'template': False})
        i = self.L.ok('GET', 'inspect?op=' + e['path'])
        assert i['type'] == 'base' and i['pars'] == [] and i['children'] == [], 'template false: not empty: %r' % i
        self.L.error('BAD_REQUEST', 'POST', 'scenecomp', {'protocol': PROTOCOL, 'name': ''})
        self.L.error('BAD_REQUEST', 'POST', 'scenecomp', {'protocol': PROTOCOL, 'name': 'x', 'template': 'no'})

    def _grab(self, at, sid=NIGHT):
        r = self.L.ok('POST', 'thumb', {'protocol': PROTOCOL, 'id': sid, 'at': at})
        assert r == {'ok': True, 'pending': True}, r
        got = {}

        def ready():
            status, _, j, _ = self.L.call('GET', 'thumb?id=' + sid)
            if status == 200:
                got.update(j)
                return True
            assert status == 404, status
            return False

        t0 = time.monotonic()
        assert _wait(ready, 2.0), 'no thumbnail within 2 s'
        assert got['id'] == sid and got['mime'] == 'image/jpeg' and got['at'] == at, {
            k: v for k, v in got.items() if k != 'data'}
        data = base64.b64decode(got['data'], validate=True)
        assert data[:2] == b'\xff\xd8' and data[-2:] == b'\xff\xd9', 'not a JPEG: %r' % data[:8]
        return data, time.monotonic() - t0

    def check_thumb(self):
        # a known state first (a preview of this scene, 7.5 s, not playing): the grab must leave it exactly so
        self.L.ok('POST', 'preview', {'protocol': PROTOCOL, 'id': NIGHT, 'at': 7.5, 'play': False})
        before = _wait(lambda: (lambda c: c if c['active'] == {'id': NIGHT, 'time': 7.5} else None)(self.status()),
                       1.0)
        assert before, 'the preview did not take: %r' % self.status()['active']
        self.L.error('NOT_FOUND', 'GET', 'thumb?id=' + NIGHT)  # none yet
        a, took = self._grab(2.0)
        print('  thumbnail: %d bytes, ready %.2f s after the POST' % (len(a), took))
        # while a still is being made (two frames; one request takes about a frame) a second grab and a preview
        # are BUSY and the still is not there yet: those three are sent together, just after the grab
        g, again, prev, get = self._together([
            ('POST', 'thumb', {'protocol': PROTOCOL, 'id': NIGHT, 'at': 0.0}, 0.0),
            ('POST', 'thumb', {'protocol': PROTOCOL, 'id': NIGHT, 'at': 1.0}, 0.003),
            ('POST', 'preview', {'protocol': PROTOCOL, 'id': NIGHT, 'at': 7.5, 'play': False}, 0.003),
            ('GET', 'thumb?id=' + NIGHT, None, 0.003)])
        assert g == (200, {'ok': True, 'pending': True}), g
        assert (again[0], again[1]['code']) == (409, 'BUSY'), again
        assert (prev[0], prev[1]['code']) == (409, 'BUSY'), prev
        assert get[0] == 404 and 'being made' in get[1]['message'], get
        b = _wait(lambda: (lambda r: r[3] if r[0] == 200 else None)(self.L.call('GET', 'thumb?id=' + NIGHT)), 2.0)
        assert b, 'the second thumbnail did not come'
        b = base64.b64decode(json.loads(b)['data'])
        c, _ = self._grab(2.0)
        # the still is the scene at `at`: the same time gives the same picture, another time another one
        assert a == c, 'two grabs at 2.0 s differ (%d / %d bytes)' % (len(a), len(c))
        assert a != b, 'the grab at 0.0 s is the same picture as at 2.0 s'
        st = self.status()
        assert st['preview'] == {'id': NIGHT, 'time': 7.5, 'playing': False} and st['active'] == {
            'id': NIGHT, 'time': 7.5}, 'the preview was not put back: %r %r' % (st['preview'], st['active'])
        assert self.L.ok('POST', 'preview', {'protocol': PROTOCOL, 'id': None}) == {'ok': True}
        s = _scene(st, NIGHT)
        assert s['thumb'] is True and s['thumbAt'] == 2.0, (s['thumb'], s['thumbAt'])
        self.L.error('NOT_FOUND', 'GET', 'thumb?id=low-tide')
        self.L.error('NOT_FOUND', 'POST', 'thumb', {'protocol': PROTOCOL, 'id': 'low-tide', 'at': 0.0})
        self.L.error('BAD_REQUEST', 'POST', 'thumb', {'protocol': PROTOCOL, 'id': NIGHT, 'at': 'soon'})

    def _together(self, reqs):
        """Send requests from threads at once (each after its own delay); [(status, json)] in the same order."""
        out = [None] * len(reqs)

        def one(i, method, path, body, delay):
            time.sleep(delay)
            try:
                status, _, j, _ = self.L.call(method, path, body)
                out[i] = (status, j)
            except Exception as e:  # noqa: BLE001 - re-raised below, on the main thread
                out[i] = e

        threads = [threading.Thread(target=one, args=(i,) + r) for i, r in enumerate(reqs)]
        for t in threads:
            t.start()
        for t in threads:
            t.join(30)
        for r in out:
            if isinstance(r, Exception) or r is None:
                raise AssertionError('a request sent together failed: %r' % (r,))
        return out

    def _timecode(self, want):
        """The clock on serve_check's timecode, or Skip: `want` names the serve_check step this check needs."""
        st = self.status()
        c = st['clock']
        if c['source'] == 'timecode' and c['state'] != 'LOCKED':
            raise Skip('timecode is %s; in TouchDesigner run serve_check %s first' % (c['state'], want))
        return st

    def _two_scenes(self):
        for sid, p in ((NIGHT, self.scene_min()), (GLASS, self.big_scene('v1-small', channels=1, keys=4)[0])):
            if not _scene(self.status(), sid):
                self.L.ok('POST', 'scene', p)
        st = _wait(lambda: (lambda x: x if x['active'] and x['active']['id'] == NIGHT else None)(self.status()), 1.0)
        assert st, 'timecode does not drive Night Signal: %r' % (self.status()['active'],)
        return st

    def check_tc_hitch(self):
        """Show timecode runs and TouchDesigner is held up (the last part of a big upload builds the scene, 0.2 to
        0.5 s); serve_check's reading then stands still for 0.15 s, as a source read a frame late does for a frame,
        so the clock calls it held. Thumbnails and previews asked for during the build and right after are all
        REFUSED: the hold is not established."""
        st = self._timecode('run_tc(4230.0)')
        if st['clock']['held']:
            raise Skip('timecode is held; run serve_check run_tc(4230.0) first')
        self._two_scenes()
        p, chans, keys = self.big_scene('hitch-%d' % int(time.time() * 1000))
        parts = self.slices(json.dumps(p), 4)
        env = [{'protocol': PROTOCOL, 'upload': {'id': 'hitch', 'part': i, 'parts': 4}, 'text': parts[i]}
               for i in range(4)]
        for e in env[:3]:
            self.L.ok('POST', 'scene', e)
        asks = [('POST', 'thumb', {'protocol': PROTOCOL, 'id': GLASS, 'at': 1.0}),
                ('POST', 'preview', {'protocol': PROTOCOL, 'id': NIGHT, 'at': 1.0}),
                ('POST', 'thumb', {'protocol': PROTOCOL, 'id': NIGHT, 'at': 2.0})]
        # queued while the scene builds, then one after another for 0.6 s after it
        got = self._together([('POST', 'scene', env[3], 0.0)] + [a + (0.03 + 0.02 * i,) for i, a in
                                                                  enumerate(asks * 3)])
        assert got[0] == (200, {'ok': True, 'id': GLASS, 'channels': chans, 'keys': keys}), got[0]
        replies = got[1:]
        end = time.monotonic() + 0.6
        k = 0
        while time.monotonic() < end:
            status, _, j, _ = self.L.call(*asks[k % 3])
            replies.append((status, j))
            k += 1
        bad = [r for r in replies if (r[0], (r[1] or {}).get('code')) != (409, 'REFUSED')
               or 'timecode is running' not in r[1]['message']]
        assert not bad, '%d of %d went through or failed otherwise: %r' % (len(bad), len(replies), bad[:3])
        st = self.status()
        assert st['clock']['source'] == 'timecode' and st['clock']['state'] == 'LOCKED', st['clock']
        print('  held up for the build: %d thumbnails and previews during and after it, all refused' % len(replies))

    def check_tc_running(self):
        """Show timecode runs (LOCKED, not held): a thumbnail or a preview of any scene is REFUSED; id null is
        always taken."""
        st = self._timecode('run_tc(4230.0)')
        if st['clock']['held']:
            raise Skip('timecode is held; run serve_check run_tc(4230.0) first')
        st = self._two_scenes()
        assert st['clock']['source'] == 'timecode' and st['clock']['state'] == 'LOCKED' and not st['clock']['held'], (
            st['clock'])
        for sid in (NIGHT, GLASS):
            e = self.L.error('REFUSED', 'POST', 'thumb', {'protocol': PROTOCOL, 'id': sid, 'at': 1.0})
            assert 'timecode is running' in e['message'], e
            e = self.L.error('REFUSED', 'POST', 'preview', {'protocol': PROTOCOL, 'id': sid, 'at': 1.0})
            assert 'timecode is running' in e['message'], e
        assert self.L.ok('POST', 'preview', {'protocol': PROTOCOL, 'id': None}) == {'ok': True}
        st = self.status()
        assert st['clock']['source'] == 'timecode' and st['clock']['state'] == 'LOCKED', st['clock']
        assert st['clock']['seconds'] > 4230.0, st['clock']
        print('  timecode running at %s: thumbnails and previews of both scenes refused' % st['clock']['tc'])

    @staticmethod
    def _clock_of(st):
        c = st['clock']
        return (c['source'], c['state'], c['held'], c['tc'], c['seconds'], c['dropouts'], st['active'])

    def check_tc_held(self):
        """Timecode held (StruKture stopped under HOLD): thumbnails of both scenes are made, each giving the clock
        back exactly (source, state, held, time, dropouts, active scene); then a preview from held is started and
        left running for tc_moved."""
        st = self._timecode('hold_tc()')
        held = _wait(lambda: (lambda x: x if x['clock']['held'] else None)(self.status()), 1.0)
        if not held:
            raise Skip('timecode is not held; run serve_check hold_tc() first')
        st = self._two_scenes()
        before = self._clock_of(st)
        assert before[:3] == ('timecode', 'LOCKED', True) and st['status'].startswith('Timecode held at'), (
            before, st['status'])
        for sid, at in ((GLASS, 3.0), (NIGHT, 2.0)):
            data, took = self._grab(at, sid)
            back = _wait(lambda: (lambda x: x if self._clock_of(x) == before else None)(self.status()), 1.0)
            assert back, 'the clock was not put back after the %s thumbnail: %r, was %r' % (
                sid, self._clock_of(self.status()), before)
            print('  held at %s: thumbnail of %s, %d bytes in %.2f s, clock put back' % (before[3], sid, len(data),
                                                                                        took))
        self.L.ok('POST', 'preview', {'protocol': PROTOCOL, 'id': GLASS, 'at': 1.0, 'play': True})
        on = _wait(lambda: (lambda x: x if x['preview'] and x['preview']['id'] == GLASS and x['active']
                            and x['active']['id'] == GLASS else None)(self.status()), 1.0)
        assert on, 'the preview from held did not start: %r' % (self._clock_of(self.status()),)
        assert on['clock']['source'] == 'timecode', on['clock']  # a preview is not a clock source

    def check_tc_moved(self):
        """After tc_held or tc_appeared, the timecode runs: the preview ended by itself, back on timecode, and status
        says so."""
        st = self._timecode('run_tc() after tc_held')
        if not _scene(st, GLASS):
            raise Skip('no preview from held to end; run tc_held first')
        note = PREVIEW_ENDED
        done = _wait(lambda: (lambda x: x if x['clock']['source'] == 'timecode' and x['clock']['state'] == 'LOCKED'
                              and not x['clock']['held'] and x['preview'] is None and x['active']
                              and x['active']['id'] == NIGHT else None)(self.status()), 2.0)
        assert done, 'the preview did not end when the timecode moved: %r' % (self._clock_of(self.status()),)
        assert done['status'] == note, 'status is %r' % done['status']
        later = _wait(lambda: (lambda x: x if x['clock']['seconds'] > done['clock']['seconds'] else None)(
            self.status()), 1.0)
        assert later and later['clock']['source'] == 'timecode', 'the timecode does not drive: %r' % (
            self._clock_of(self.status()),)
        print('  timecode moved on at %s: the preview ended, status: %s' % (done['clock']['tc'], done['status']))

    def _in_sequence(self, st):
        g = _scene(st, GLASS)
        if not (g and str(g['bakeVersion']).startswith('hitch-')):
            raise Skip('run the timecode steps in order (tc_hitch posts the scene they use)')

    def check_tc_absent(self):
        """No timecode (serve_check drop_tc()): FREEWHEEL, then LOST. Once LOST a preview is taken (watched, so it
        ends when timecode comes and moves); it is left on for tc_appeared."""
        st = self.status()
        self._in_sequence(st)
        lost = _wait(lambda: (lambda x: x if x['clock']['state'] == 'LOST' else None)(self.status()), 5.0)
        if not lost or lost['clock']['source'] != 'timecode':
            raise Skip('timecode is %s; run serve_check drop_tc() first' % (self.status()['clock'],))
        self.L.ok('POST', 'preview', {'protocol': PROTOCOL, 'id': NIGHT, 'at': 1.0, 'play': True})
        on = _wait(lambda: (lambda x: x if x['preview'] and x['preview']['id'] == NIGHT and x['active']
                            and x['active']['id'] == NIGHT else None)(self.status()), 1.0)
        assert on, 'the preview with no timecode did not start: %r' % (self._clock_of(self.status()),)
        print('  no timecode (LOST): preview of Night Signal on')

    def check_tc_appeared(self):
        """A reading appears (serve_check appear_tc(4300.0)) and stands still: the preview stays on."""
        st = self.status()
        self._in_sequence(st)
        if st['preview'] is None:
            raise Skip('no preview on; run tc_absent first')
        seen = []
        end = time.monotonic() + 0.8
        while time.monotonic() < end:
            x = self.status()
            seen.append(((x['preview'] or {}).get('id'), (x['active'] or {}).get('id')))
            time.sleep(0.05)
        assert set(seen) == {(NIGHT, NIGHT)}, 'the preview did not stay on: %r' % sorted(set(seen))
        print('  a reading appeared and stood still: the preview stayed on (%d looks over 0.8 s)' % len(seen))

    def check_preview(self):
        self.L.ok('POST', 'preview', {'protocol': PROTOCOL, 'id': NIGHT, 'at': 1.5, 'play': True})
        moved = _wait(lambda: (lambda st: st if st['active'] and st['active']['time'] > 1.6 else None)(
            self.status()), 2.0)
        assert moved, 'the preview is not playing: %r' % self.status()['active']
        # a preview is not a clock source: the show clock stays as it was, the preview says itself in status
        assert moved['clock']['source'] == 'timecode' and moved['active']['id'] == NIGHT, moved['clock']
        assert moved['preview']['id'] == NIGHT and moved['preview']['playing'] is True, moved['preview']
        assert self.L.ok('POST', 'preview', {'protocol': PROTOCOL, 'id': None}) == {'ok': True}
        back = _wait(lambda: (lambda st: st if st['preview'] is None else None)(self.status()), 1.0)
        assert back and back['clock']['source'] == 'timecode', 'the preview did not end: %r' % self.status()['preview']
        self.L.error('NOT_FOUND', 'POST', 'preview', {'protocol': PROTOCOL, 'id': 'low-tide'})
        self.L.error('BAD_REQUEST', 'POST', 'preview', {'protocol': PROTOCOL, 'id': NIGHT, 'play': 'yes'})

    def big_scene(self, version, channels=40, keys=500):
        p = self.scene_min()
        p['scene'].update(id=GLASS, name='Glass Harbor', order=2, startTc='00:10:00:00', startSec=600.0,
                          length=300.0, bakeVersion=version, thumbAt=None)
        chans = []
        for c in range(channels):
            ks = [[k * 0.5, round(((k * 7 + c * 3) % 100) / 100.0, 4), 'linear'] for k in range(keys - 1)]
            ks.append([(keys - 1) * 0.5, ks[-1][1], 'constant'])
            chans.append({'id': 'c%d' % c, 'op': self.rig, 'par': 'Hue', 'kind': 'float', 'lane': 'Hue %d' % c,
                          'keys': ks})
        p['channels'] = chans
        return p, channels, channels * keys

    @staticmethod
    def slices(text, parts):
        n = -(-len(text) // parts)
        return [text[i * n:(i + 1) * n] for i in range(parts)]

    def check_big(self):
        p, chans, keys = self.big_scene('v1-big')
        text = json.dumps(p)
        parts = self.slices(text, 4)
        times = []
        for k, i in enumerate((2, 0, 3, 1)):
            t0 = time.monotonic()
            r = self.L.ok('POST', 'scene', {'protocol': PROTOCOL, 'upload': {'id': 'up-1', 'part': i, 'parts': 4},
                                            'text': parts[i]})
            times.append(time.monotonic() - t0)
            if k < 3:
                assert r == {'ok': True, 'pending': True, 'received': k + 1, 'parts': 4}, r
        assert r == {'ok': True, 'id': GLASS, 'channels': chans, 'keys': keys}, r
        print('  big: %d bytes in 4 parts, %s s per request (the last one builds the scene)'
              % (len(text), ' / '.join('%.3f' % t for t in times)))
        s = _scene(self.status(), GLASS)
        assert s and (s['keys'], s['channels'], s['bakeVersion']) == (keys, chans, 'v1-big'), s

    def check_partial(self):
        p, _, keys = self.big_scene('v2-never-whole')
        parts = self.slices(json.dumps(p), 3)
        for i in (0, 1):  # the last part never comes
            r = self.L.ok('POST', 'scene', {'protocol': PROTOCOL, 'upload': {'id': 'up-2', 'part': i, 'parts': 3},
                                            'text': parts[i]})
            assert r.get('pending') is True, r
        s = _scene(self.status(), GLASS)
        assert s['bakeVersion'] == 'v1-big' and s['keys'] == keys, 'a half upload replaced the scene: %r' % s
        env = {'protocol': PROTOCOL, 'upload': {'id': 'up-3', 'part': 0, 'parts': 2}, 'text': '{'}
        for bad in ({'part': True}, {'parts': 2.0}, {'id': ''}, {'part': 2}):
            e = copy.deepcopy(env)
            e['upload'].update(bad)
            self.L.error('BAD_REQUEST', 'POST', 'scene', e)
        e = copy.deepcopy(env)
        del e['text']
        self.L.error('BAD_REQUEST', 'POST', 'scene', e)
        self.L.error('BAD_REQUEST', 'POST', 'scene', dict(env, upload='up-3'))
        self.L.error('PROTOCOL', 'POST', 'scene', dict(env, protocol='strukture.timeline.0'))
        # a whole upload whose joined text is not JSON
        self.L.ok('POST', 'scene', {'protocol': PROTOCOL, 'upload': {'id': 'up-4', 'part': 0, 'parts': 2},
                                    'text': '{"protocol": '})
        self.L.error('BAD_REQUEST', 'POST', 'scene', {'protocol': PROTOCOL, 'upload': {'id': 'up-4', 'part': 1,
                                                                                       'parts': 2}, 'text': 'x'})

    def check_delete(self):
        r = self.L.ok('DELETE', 'scene?id=' + NIGHT)
        assert r == {'ok': True, 'id': NIGHT}, r
        assert _scene(self.status(), NIGHT) is None, 'still listed'
        self.L.error('NOT_FOUND', 'DELETE', 'scene?id=' + NIGHT)
        self.L.error('NOT_FOUND', 'GET', 'thumb?id=' + NIGHT)
        self.L.error('BAD_REQUEST', 'DELETE', 'scene')

    def check_bad_json(self):
        self.L.error('BAD_REQUEST', 'POST', 'scene', raw=b'{not json')
        self.L.error('BAD_REQUEST', 'POST', 'times', raw=b'')
        self.L.error('BAD_REQUEST', 'POST', 'verify', raw=b'{"protocol": "strukture.timeline.1", "id": "x", '
                                                          b'"times": [NaN]}')
        self.L.error('BAD_REQUEST', 'POST', 'scene', raw=b'\xff\xfe{}')
        self.L.error('BAD_REQUEST', 'POST', 'scene', raw=b'[1, 2]')
        self.L.error('PROTOCOL', 'POST', 'verify', {'protocol': 'nope', 'id': NIGHT, 'times': []})
        self.L.error('PROTOCOL', 'POST', 'times', {'scenes': []})

    def check_latency(self):
        """POST latency sets Latency (ms) and answers with the status; out of range or not a number is refused."""
        st = self.L.ok('POST', 'latency', {'protocol': PROTOCOL, 'latencyMs': 150.0})
        assert set(st) == STATUS_KEYS and st['clock']['latencyMs'] == 150.0, st['clock']
        self.L.error('BAD_REQUEST', 'POST', 'latency', {'protocol': PROTOCOL, 'latencyMs': 501})
        self.L.error('BAD_REQUEST', 'POST', 'latency', {'protocol': PROTOCOL, 'latencyMs': 'x'})
        self.L.error('PROTOCOL', 'POST', 'latency', {'protocol': 'nope', 'latencyMs': 0})
        st = self.L.ok('POST', 'latency', {'protocol': PROTOCOL, 'latencyMs': 0})
        assert st['clock']['latencyMs'] == 0.0, st['clock']

    def check_unknown_path(self):
        self.L.error('NOT_FOUND', 'GET', 'nope')
        self.L.error('NOT_FOUND', 'GET', '/elsewhere')
        self.L.error('NOT_FOUND', 'PUT', 'scene', {'protocol': PROTOCOL})
        self.L.error('NOT_FOUND', 'GET', 'scene')

    def check_pin(self):
        """From this computer's own network address the server sees another computer. On All Adapters with a PIN
        every client sends it, this computer too; otherwise the server listens on 127.0.0.1 alone."""
        host = _lan_address()
        if host is None:
            raise Skip('this computer has no network address')
        if not self.L.pin:  # This Computer Only, or no PIN: the server listens on 127.0.0.1 alone
            self.L.ok('GET', 'status', pin='')
            try:
                status, _, j, _ = self.L.call('GET', 'status', host=host)
            except urllib.error.URLError as e:
                assert isinstance(e.reason, ConnectionRefusedError), 'not refused: %r' % e.reason
                return
            assert status == 403 and j['message'] == 'this computer only', (status, j)
            return
        self.L.ok('GET', 'status', host=host)  # the right PIN
        assert self.L.error('PIN', 'GET', 'status', host=host, pin='')['message'] == 'PIN needed'
        assert self.L.error('PIN', 'GET', 'status', host=host, pin=self.L.pin + '0')['message'] == 'wrong PIN'
        assert self.L.error('PIN', 'GET', 'status', pin='')['message'] == 'PIN needed'  # this computer too
        self.L.ok('GET', 'status')
        assert self.L.call('OPTIONS', 'status', host=host, pin='')[0] == 204

    def check_spoof(self):
        """From this computer's network address, a request whose header claims 127.0.0.1 as its client address
        (the Web Server DAT lets an exact-case clientAddress header replace the address it measured) is still
        refused without the PIN; with no PIN (or This Computer Only) it cannot connect at all."""
        host = _lan_address()
        if host is None:
            raise Skip('this computer has no network address')
        names = ('clientAddress', 'Clientaddress')
        got = []
        for name in names:
            try:
                status, j = _raw_request(host, self.L.port, 'GET', BASE + 'status', {name: '127.0.0.1'})
            except ConnectionRefusedError:
                assert not self.L.pin, 'served with a PIN, yet the network address refused the connection'
                got.append('connection refused')
                continue
            if self.L.pin:
                assert status == 403 and j and (j.get('code'), j.get('message')) == ('PIN', 'PIN needed'), (
                    name, status, j)
            else:
                assert status == 403 and j and j.get('message') == 'this computer only', (name, status, j)
            got.append('%s %s' % (status, j['message']))
        print('  a %s header saying 127.0.0.1, from the network address: %s' % (' / '.join(names), ' / '.join(got)))

    def check_backoff(self):
        """Five wrong PINs within a minute: that client is refused for 30 s, the right PIN too; this computer's
        127.0.0.1 is another client and goes on. (Run after pin and spoof: the network address stays refused 30 s.)"""
        host = _lan_address()
        if host is None or not self.L.pin:
            raise Skip('served without a PIN, or no network address')
        self.L.ok('GET', 'status', host=host)  # a right PIN clears the count
        for _ in range(5):
            assert self.L.error('PIN', 'GET', 'status', host=host, pin=self.L.pin + '0')['message'] == 'wrong PIN'
        assert 'too many' in self.L.error('PIN', 'GET', 'status', host=host)['message']
        self.L.ok('GET', 'status')


def _raw_request(host, port, method, path, headers, timeout=15.0):
    """(HTTP status, parsed JSON) with header names sent exactly as given (urllib capitalizes them)."""
    c = http.client.HTTPConnection(host, port, timeout=timeout)
    try:
        c.putrequest(method, path)
        for k, v in headers.items():
            c.putheader(k, v)
        c.endheaders()
        r = c.getresponse()
        raw = r.read()
        return r.status, (json.loads(raw) if raw else None)
    finally:
        c.close()


def _lan_address():
    """This computer's address on its network (no packet is sent), or None."""
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        s.connect(('192.0.2.1', 1))  # a documentation address (RFC 5737): only the route is looked up
        host = s.getsockname()[0]
    except OSError:
        return None
    finally:
        s.close()
    return None if host.startswith('127.') or host == '0.0.0.0' else host


CHECKS = ['status', 'options', 'web_pages', 'setlist', 'scene', 'verify', 'times', 'inspect', 'scenecomp', 'thumb',
          'preview', 'big',
          'partial', 'delete', 'bad_json', 'latency', 'unknown_path', 'pin', 'spoof', 'backoff', 'tc_running', 'tc_hitch',
          'tc_held',
          'tc_moved', 'tc_absent', 'tc_appeared']


def run(link, root, only=None, keep=False):
    c = Checks(link, root)
    passed = total = 0
    for name in only or CHECKS:
        label = name.replace('_', ' ')
        try:
            getattr(c, 'check_' + name)()
        except Skip as e:
            print('SKIP %s: %s' % (label, e))
            continue
        except AssertionError as e:
            total += 1
            print('FAIL %s: %s' % (label, e))
            continue
        except Exception as e:  # a check that crashes is a failed check, not a stopped run
            total += 1
            print('FAIL %s: %s' % (label, ''.join(traceback.format_exception_only(type(e), e)).strip()))
            continue
        total += 1
        passed += 1
        print('PASS ' + label)
        sys.stdout.flush()
    for sid in () if keep else (NIGHT, GLASS):  # leave no scene behind (--keep: for the next step)
        try:
            link.call('DELETE', 'scene?id=' + sid)
        except OSError:
            pass
    print('RESULT %d/%d' % (passed, total))
    return passed == total


def measure(link, max_mib):
    """POST /times bodies of growing size; ok: true means the JSON arrived whole (it parses to its last brace)."""
    size, best = 64 * 1024, 0
    while size <= max_mib * 1024 * 1024:
        body = json.dumps({'protocol': PROTOCOL, 'scenes': [], 'pad': 'x' * size}).encode('utf-8')
        t0 = time.monotonic()
        try:
            status, _, j, raw = link.call('POST', 'times', raw=body)
            ok = status == 200 and j == {'ok': True, 'updated': [], 'unknown': []}
            print('%11d bytes: HTTP %s %s %.3f s' % (len(body), status, 'whole' if ok else raw[:120],
                                                     time.monotonic() - t0))
        except OSError as e:
            ok = False
            print('%11d bytes: %s %s' % (len(body), type(e).__name__, e))
        if not ok:
            break
        best = len(body)
        size *= 2
    print('LARGEST %d bytes taken whole' % best)


def main():
    a = argparse.ArgumentParser(description=__doc__.split('\n\n')[0])
    a.add_argument('--port', type=int, default=47940)
    a.add_argument('--pin', default='')
    a.add_argument('--root', default='/project1/__check', help='the COMP dev/serve_check.py built')
    a.add_argument('--measure', action='store_true', help='measure the largest body instead')
    a.add_argument('--max-mib', type=int, default=256)
    a.add_argument('--only', help='comma-separated checks to run, e.g. status,tc_running')
    a.add_argument('--keep', action='store_true', help='leave the scenes in place (the timecode steps)')
    args = a.parse_args()
    link = Link(args.port, args.pin)
    if args.measure:
        measure(link, args.max_mib)
        return 0
    only = [n.strip().replace(' ', '_') for n in args.only.split(',')] if args.only else None
    if only and any(n not in CHECKS for n in only):
        a.error('--only takes: ' + ', '.join(CHECKS))
    return 0 if run(link, args.root, only, args.keep) else 1


if __name__ == '__main__':
    sys.exit(main())
