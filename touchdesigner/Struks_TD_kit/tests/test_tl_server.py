"""kit/strukture_timeline/tl_server.py: the link server's glue (route, PIN, body, chunk envelope, JSON reply),
against a stand-in for the extension. The real component is checked over HTTP by dev/http_check.py."""
import json
import os
import sys
from types import SimpleNamespace

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, '..', 'kit', 'strukture_timeline'))
import tl_core as tl  # noqa: E402
import tl_server as srv  # noqa: E402

P = tl.PROTOCOL
LOCAL, FAR = '127.0.0.1:50000', '192.0.2.5:50000'


class FakeExt:
    def __init__(self, network='local', pin=''):
        self.tl = tl
        self.Uploads = tl.Assembler()
        self.ownerComp = SimpleNamespace(par=SimpleNamespace(Network=SimpleNamespace(eval=lambda: network),
                                                             Pin=SimpleNamespace(eval=lambda: pin)))
        self.calls = []
        self.expired = []
        real_expire = self.Uploads.expire
        self.Uploads.expire = lambda now: (self.expired.append(now), real_expire(now))[1]

    def Status(self):
        return {'ok': True, 'protocol': P}

    def ApplyScene(self, payload, raw=None):
        self.calls.append(('ApplyScene', payload))
        self.raw = raw
        return {'ok': True, 'id': payload['scene']['id'], 'channels': 0, 'keys': 0}

    def RemoveScene(self, sid):
        raise tl.PayloadError('NOT_FOUND', 'TouchDesigner holds no scene %s' % sid)

    def Verify(self, sid, times):
        raise KeyError('c9')  # a fault inside the component

    def SetTimes(self, items):
        self.calls.append(('SetTimes', items))
        return {'ok': True, 'updated': [], 'unknown': [], 'nan': float('nan')}  # cannot be JSON

    def Inspect(self, path, all_pars):
        self.calls.append(('Inspect', path, all_pars))
        return {'ok': True, 'path': path}

    def MakeSceneComp(self, name, template=True):
        self.calls.append(('MakeSceneComp', name, template))
        return {'ok': True, 'path': '/project1/' + tl.op_name(name)}

    def GrabThumb(self, sid, at):
        self.calls.append(('GrabThumb', sid, at))
        return {'ok': True, 'pending': True}

    def ThumbData(self, sid):
        return {'ok': True, 'id': sid, 'at': None, 'mime': 'image/jpeg', 'data': ''}

    def Preview(self, sid, at, play):
        self.calls.append(('Preview', sid, at, play))
        return {'ok': True}

    def SetLatency(self, ms, measured=False):
        self.calls.append(('SetLatency', ms, measured))
        return {'ok': True, 'protocol': P, 'clock': {'latencyMs': ms}}

    def SetSetlist(self, songs):
        self.calls.append(('SetSetlist', [s['id'] for s in songs]))
        return {'ok': True}


def call(ext, method, path, body=None, raw=None, client=LOCAL, headers=None, now=100.0):
    uri, _, query = path.partition('?')
    pars = dict(kv.split('=', 1) for kv in query.split('&') if kv) if query else {}
    request = {'method': method, 'uri': uri, 'pars': pars, 'clientAddress': client, 'serverAddress': '127.0.0.1:47940',
               'data': raw if raw is not None else (json.dumps(body).encode('utf-8') if body is not None else b'')}
    request.update(headers or {})
    response = {}
    srv.handle(ext, request, response, now)
    data = response.get('data') or ''
    return response['statusCode'], response, json.loads(data) if data else None


DEV = 'http://localhost:5173'


def _no_cors(r):
    return not any(k.startswith('Access-Control-') for k in r)


def _cors(r, origin=DEV):
    return (r['Access-Control-Allow-Origin'], r['Access-Control-Allow-Headers'], r['Access-Control-Allow-Methods'],
            r['Vary']) == (origin, 'Content-Type, X-Strukture-Pin', 'GET, POST, DELETE, OPTIONS', 'Origin')


def test_status_is_json_without_cors():
    status, r, j = call(FakeExt(), 'GET', '/strukture/v1/status')
    assert status == 200 and r['statusReason'] == 'OK' and r['Content-Type'] == 'application/json'
    assert j == {'ok': True, 'protocol': P} and _no_cors(r)


def test_cors_only_for_strukture_dev_page():
    for origin in (DEV, 'http://127.0.0.1:5173', 'http://[::1]:5173'):
        status, r, _ = call(FakeExt(), 'GET', '/strukture/v1/status', headers={'Origin': origin})
        assert status == 200 and _cors(r, origin), origin
    for origin in ('https://example.com', 'null', 'http://localhost.example.com', 'http://192.0.2.9:5173'):
        status, r, j = call(FakeExt(), 'GET', '/strukture/v1/status', headers={'origin': origin})
        assert (status, j['code']) == (403, 'FORBIDDEN') and _no_cors(r), origin
        status, r, j = call(FakeExt(), 'OPTIONS', '/strukture/v1/scene', headers={'Origin': origin})
        assert status == 403 and _no_cors(r), origin


def test_host_must_be_this_computer():
    # a page that rebinds its own name to 127.0.0.1 still sends that name as Host
    ext = FakeExt()
    for host in ('127.0.0.1:47940', 'localhost:47940', '[::1]:47940', 'LOCALHOST'):
        assert call(ext, 'GET', '/strukture/v1/status', headers={'Host': host})[0] == 200, host
    for host in ('night-signal.example:47940', '192.0.2.5:47940'):
        status, r, j = call(ext, 'GET', '/strukture/v1/status', headers={'host': host})
        assert (status, j['code']) == (403, 'FORBIDDEN') and 'not this computer' in j['message'], host
    # All Adapters with a PIN: any name, the PIN guards
    pinned = FakeExt(network='all', pin='1234')
    assert call(pinned, 'GET', '/strukture/v1/status', client=FAR,
                headers={'Host': '192.0.2.1:47940', 'X-Strukture-Pin': '1234'})[0] == 200


def test_options_is_204_without_body_or_pin():
    status, r, j = call(FakeExt(network='all', pin='1234'), 'OPTIONS', '/strukture/v1/scene', client=FAR,
                        headers={'Origin': DEV})
    assert status == 204 and r['data'] == '' and j is None and _cors(r)


def test_unknown_paths_are_404():
    for method, path in (('GET', '/strukture/v1/nope'), ('GET', '/elsewhere'), ('PUT', '/strukture/v1/scene')):
        status, r, j = call(FakeExt(), method, path)
        assert status == 404 and j['code'] == 'NOT_FOUND' and set(j) == {'ok', 'code', 'message'} and _no_cors(r)


def test_pin():
    ext = FakeExt(network='all', pin='1234')
    assert call(ext, 'GET', '/strukture/v1/status', client=FAR)[2]['message'] == 'PIN needed'
    bad = call(ext, 'GET', '/strukture/v1/status', client=FAR, headers={'X-Strukture-Pin': '9'})
    assert (bad[0], bad[2]['code'], bad[2]['message']) == (403, 'PIN', 'wrong PIN')
    assert call(ext, 'GET', '/strukture/v1/status', client=FAR, headers={'x-strukture-pin': '1234'})[0] == 200
    # on All Adapters with a PIN this computer sends it too
    assert call(ext, 'GET', '/strukture/v1/status', client='::ffff:127.0.0.1')[2]['message'] == 'PIN needed'
    assert call(ext, 'GET', '/strukture/v1/status', client=LOCAL, headers={'X-Strukture-Pin': '1234'})[0] == 200
    assert call(FakeExt(network='local', pin='1234'), 'GET', '/strukture/v1/status',
                client='::ffff:127.0.0.1')[0] == 200
    local = FakeExt(network='local', pin='1234')
    assert call(local, 'GET', '/strukture/v1/status', client=FAR,
                headers={'X-Strukture-Pin': '1234'})[2]['message'] == 'this computer only'


def test_wrong_pins_back_off():
    ext = FakeExt(network='all', pin='1234')
    for i in range(5):
        assert call(ext, 'GET', '/strukture/v1/status', client=FAR, headers={'X-Strukture-Pin': '9'},
                    now=10.0 + i)[2]['message'] == 'wrong PIN'
    j = call(ext, 'GET', '/strukture/v1/status', client=FAR, headers={'X-Strukture-Pin': '1234'}, now=15.0)[2]
    assert j['code'] == 'PIN' and j['message'].startswith('too many wrong PINs')
    other = call(ext, 'GET', '/strukture/v1/status', client='192.0.2.6:50000', headers={'X-Strukture-Pin': '1234'},
                 now=15.0)
    assert other[0] == 200  # another client is not held
    assert call(ext, 'GET', '/strukture/v1/status', client=FAR, headers={'X-Strukture-Pin': '1234'},
                now=45.0)[0] == 200


def test_a_header_naming_the_client_address_does_not_skip_the_pin():
    # the DAT hands headers over in the request dict, names as sent: a 'clientAddress: 127.0.0.1' header replaces
    # the client address it measured (measured, 2025.33230), so on All Adapters with a PIN set the address
    # decides nothing (http_check spoof sends these to the real DAT)
    for name in ('clientAddress', 'Clientaddress', 'CLIENTADDRESS'):
        request_client = '127.0.0.1' if name == 'clientAddress' else FAR  # what the DAT then hands over
        j = call(FakeExt(network='all', pin='1234'), 'GET', '/strukture/v1/status', client=request_client,
                 headers={name: '127.0.0.1'} if name != 'clientAddress' else None)[2]
        assert (j['code'], j['message']) == ('PIN', 'PIN needed'), name


def test_bad_bodies_are_400():
    ext = FakeExt()
    for raw in (b'{not json', b'', b'\xff{}', b'[1]', b'{"a": NaN}'):
        status, _, j = call(ext, 'POST', '/strukture/v1/scene', raw=raw)
        assert (status, j['code']) == (400, 'BAD_REQUEST'), raw
    assert call(ext, 'POST', '/strukture/v1/times', {'scenes': []})[2]['code'] == 'PROTOCOL'
    assert call(ext, 'GET', '/strukture/v1/inspect?op=project1')[2]['code'] == 'BAD_REQUEST'
    assert call(ext, 'DELETE', '/strukture/v1/scene')[2]['code'] == 'BAD_REQUEST'


def test_extension_errors_keep_their_code():
    status, _, j = call(FakeExt(), 'DELETE', '/strukture/v1/scene?id=low-tide')
    assert (status, j) == (404, {'ok': False, 'code': 'NOT_FOUND', 'message': 'TouchDesigner holds no scene low-tide'})


def test_a_fault_is_internal_without_traceback(capsys):
    status, r, j = call(FakeExt(), 'POST', '/strukture/v1/verify', {'protocol': P, 'id': 'x', 'times': [0.0]},
                        headers={'Origin': DEV})
    assert (status, j['code'], j['message']) == (500, 'INTERNAL', "KeyError: 'c9'") and _cors(r)
    out = capsys.readouterr()
    assert 'Traceback' in out.out + out.err  # the textport gets the details, the client does not
    status, _, j = call(FakeExt(), 'POST', '/strukture/v1/times', {'protocol': P, 'scenes': []})
    assert (status, j['code']) == (500, 'INTERNAL') and 'JSON' in j['message']


def test_calls_reach_the_extension():
    ext = FakeExt()
    assert call(ext, 'GET', '/strukture/v1/inspect?op=/project1/x&all=1')[2] == {'ok': True, 'path': '/project1/x'}
    assert call(ext, 'POST', '/strukture/v1/thumb', {'protocol': P, 'id': 'a', 'at': 2})[2]['pending'] is True
    assert call(ext, 'POST', '/strukture/v1/preview', {'protocol': P, 'id': None})[2] == {'ok': True}
    assert call(ext, 'POST', '/strukture/v1/scenecomp', {'protocol': P, 'name': 'paper moons'})[2]['path'] == \
        '/project1/paper_moons'
    assert call(ext, 'POST', '/strukture/v1/scenecomp', {'protocol': P, 'name': 'x', 'template': False})[0] == 200
    assert call(ext, 'POST', '/strukture/v1/scenecomp', {'protocol': P, 'name': 'low tide', 'template': '3d'})[0] == 200
    assert call(ext, 'POST', '/strukture/v1/scenecomp', {'protocol': P, 'name': 'x', 'template': '4d'})[0] == 400
    assert ext.calls == [('Inspect', '/project1/x', True), ('GrabThumb', 'a', 2.0), ('Preview', None, 0.0, False),
                         ('MakeSceneComp', 'paper moons', True), ('MakeSceneComp', 'x', False),
                         ('MakeSceneComp', 'low tide', '3d')]


def test_chunked_upload_and_expiry():
    ext = FakeExt()
    text = json.dumps({'protocol': P, 'scene': {'id': 'glass-harbor'}, 'channels': []})
    half = len(text) // 2
    env = lambda part, t: {'protocol': P, 'upload': {'id': 'up-1', 'part': part, 'parts': 2}, 'text': t}  # noqa: E731
    assert call(ext, 'POST', '/strukture/v1/scene', env(1, text[half:]), now=1.0)[2] == \
        {'ok': True, 'pending': True, 'received': 1, 'parts': 2}
    status, _, j = call(ext, 'POST', '/strukture/v1/scene', env(0, text[:half]), now=2.0)
    assert (status, j['id']) == (200, 'glass-harbor') and ext.calls[-1][1]['scene']['id'] == 'glass-harbor'
    assert ext.raw == text  # the joined text goes to the extension too (its sidecar is that text)
    assert ext.expired == [1.0, 2.0]  # every request drops stale uploads
    bad = call(ext, 'POST', '/strukture/v1/scene', {'protocol': P, 'upload': {'id': 'u', 'part': True, 'parts': 2},
                                                   'text': ''})
    assert bad[2]['code'] == 'BAD_REQUEST'


def test_latency_sets_and_answers_status():
    ext = FakeExt()
    code, _, body = call(ext, 'POST', '/strukture/v1/latency', {'protocol': P, 'latencyMs': 150})
    assert code == 200 and body['clock']['latencyMs'] == 150.0
    assert ext.calls == [('SetLatency', 150.0, True)]
    assert call(ext, 'POST', '/strukture/v1/latency', {'protocol': P, 'latencyMs': 900})[0] == 400
    assert call(ext, 'GET', '/strukture/v1/latency')[0] == 404


def test_setlist_reaches_the_extension():
    ext = FakeExt()
    songs = [{'id': 'b', 'name': 'Low Tide', 'order': 2, 'startTc': '01:00:10:00', 'startSec': 3610, 'length': None,
              'sceneComp': None},
             {'id': 'a', 'name': 'Glass Harbor', 'order': 1, 'startTc': '01:00:00:00', 'startSec': 3600, 'length': 9,
              'sceneComp': '/project1/glass_harbor'}]
    code, _, body = call(ext, 'POST', '/strukture/v1/setlist', {'protocol': P, 'songs': songs})
    assert (code, body) == (200, {'ok': True}) and ext.calls == [('SetSetlist', ['a', 'b'])]
    assert call(ext, 'POST', '/strukture/v1/setlist', {'protocol': P, 'songs': {}})[0] == 400
    assert call(ext, 'GET', '/strukture/v1/setlist')[0] == 404