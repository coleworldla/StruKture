"""Strukture Timeline's link server: the callbacks of the component's Web Server DAT `server` (protocol
strukture.timeline.1, docs/TOUCHDESIGNER_BRIDGE_PROTOCOL.md).

Thin glue: route, Host, Origin, PIN, body, chunk envelope, call the extension (parent().ext.Timeline), JSON reply.
Every request is answered here, synchronously, on TouchDesigner's main thread (the DAT receives the body off it).
Nothing from a request is evaluated. A fault becomes INTERNAL with one sentence; its traceback goes to the textport
only.

No web page may drive the link: a request whose Host is not this computer (DNS rebinding) or whose Origin is not one
of StruKture's own pages is FORBIDDEN, and CORS headers go only to StruKture's dev page (the desktop app calls through
its native side, which sends no Origin).
"""
import json
import math
import socket
import time
import traceback

CORS = {'Access-Control-Allow-Headers': 'Content-Type, X-Strukture-Pin',
        'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS', 'Vary': 'Origin'}
REASONS = {200: 'OK', 204: 'No Content', 400: 'Bad Request', 403: 'Forbidden', 404: 'Not Found', 409: 'Conflict',
           500: 'Internal Server Error'}


def _header(request, name):
    """A request header, whatever its case (the DAT hands headers over as request keys)."""
    name = name.lower()
    for k, v in request.items():
        if isinstance(k, str) and k.lower() == name:
            return v
    return None


_NAMES = []


def _machine_names():
    """This computer's own name (no DNS lookup: one could stall the show)."""
    if not _NAMES:
        try:
            _NAMES.append(socket.gethostname())
        except OSError:
            _NAMES.append('')
    return _NAMES


def _backoff(ext):
    b = getattr(ext, 'Backoff', None)
    if b is None:
        b = ext.Backoff = ext.tl.Backoff()
    return b


def _route(ext, request, now):
    """(HTTP status, JSON body or None). Raises tl_core.PayloadError for every refusal."""
    tl = ext.tl
    method, uri = str(request.get('method') or '').upper(), str(request.get('uri') or '')
    ep = tl.route(method, uri)
    if ep is None:
        raise tl.PayloadError('NOT_FOUND', 'no %s %s here; the link is under %s' % (method, uri[:200], tl.PREFIX))
    P = ext.ownerComp.par
    local_only, pin = P.Network.eval() == 'local', P.Pin.eval()
    ok, why = tl.host_ok(_header(request, 'Host'), _machine_names(), not local_only and bool(pin))
    if not ok:
        raise tl.PayloadError('FORBIDDEN', why)
    if not tl.origin_ok(_header(request, 'Origin')):
        raise tl.PayloadError('FORBIDDEN', 'requests from web pages are refused (Origin %s)'
                              % str(_header(request, 'Origin'))[:80])
    if ep == 'options':
        return 204, None
    client = str(request.get('clientAddress') or '')
    host = tl.client_host(client)
    wait = _backoff(ext).blocked(host, now)
    if wait:
        raise tl.PayloadError('PIN', 'too many wrong PINs: try again in %d s' % math.ceil(wait))
    allowed, why = tl.pin_ok(client, local_only, pin, _header(request, 'X-Strukture-Pin'))
    if not allowed:
        if why == 'wrong PIN':
            _backoff(ext).failed(host, now)
        raise tl.PayloadError('PIN', why)
    if pin and not local_only:
        _backoff(ext).passed(host)
    ext.LinkSeen = time.time()  # the show display's link stamp
    ext.Uploads.expire(now)
    q = request.get('pars') or {}
    if ep == 'status':
        return 200, ext.Status()
    if ep == 'inspect':
        return 200, ext.Inspect(tl.op_path(tl.query_str(q, 'op'), 'op'), tl.query_flag(q, 'all'))
    if ep == 'delete':
        return 200, ext.RemoveScene(tl.query_str(q, 'id'))
    if ep == 'thumb_get':
        return 200, ext.ThumbData(tl.query_str(q, 'id'))
    raw = tl.body_text(request.get('data'))
    body = tl.parse_body(raw)
    if ep == 'scene':
        if tl.is_chunk(body):
            uid, part, parts, text = tl.validate_chunk(body)
            joined = ext.Uploads.add(now, uid, part, parts, text)
            if joined is None:
                return 200, {'ok': True, 'pending': True, 'received': ext.Uploads.received(uid), 'parts': parts}
            raw, body = joined, tl.parse_body(joined)
        return 200, ext.ApplyScene(body, raw)
    if ep == 'verify':
        return 200, ext.Verify(*tl.validate_verify(body))
    if ep == 'times':
        tl.validate_times(body)
        return 200, ext.SetTimes(body['scenes'])
    if ep == 'scenecomp':
        return 200, ext.MakeSceneComp(*tl.validate_scenecomp(body))
    if ep == 'thumb_post':
        return 200, ext.GrabThumb(*tl.validate_thumb(body))
    if ep == 'preview':
        return 200, ext.Preview(*tl.validate_preview(body))
    if ep == 'latency':
        return 200, ext.SetLatency(tl.validate_latency(body), True)
    if ep == 'setlist':
        return 200, ext.SetSetlist(tl.validate_setlist(body))
    raise tl.PayloadError('NOT_FOUND', 'no endpoint %s' % ep)  # a route without a handler: never reached


def _fault(e):
    print('Strukture Timeline: a link request failed:')
    traceback.print_exc()
    return 500, {'ok': False, 'code': 'INTERNAL', 'message': '%s: %s' % (type(e).__name__, e)}


def _cors(tl, request, response):
    """CORS headers for StruKture's dev page only (an allowed Origin); none for anything else."""
    origin = _header(request, 'Origin')
    if origin is not None and tl is not None and tl.origin_ok(origin):
        response.update(CORS)
        response['Access-Control-Allow-Origin'] = str(origin)


def handle(ext, request, response, now=None):
    """Answer one request into `response` (status, reason, CORS headers for StruKture's dev page, JSON body)."""
    try:
        try:
            status, body = _route(ext, request, time.monotonic() if now is None else now)
        except ext.tl.PayloadError as e:
            status = ext.tl.HTTP_STATUS.get(e.code, 500)
            body = {'ok': False, 'code': e.code, 'message': e.message}
        data = '' if body is None else json.dumps(body, allow_nan=False, separators=(',', ':'))
    except Exception as e:  # noqa: BLE001 - nothing may leave as a traceback
        status, body = _fault(e)
        data = json.dumps(body)
    response['statusCode'] = status
    response['statusReason'] = REASONS.get(status, '')
    _cors(getattr(ext, 'tl', None), request, response)
    if body is not None:
        response['Content-Type'] = 'application/json'
    response['data'] = data
    return response


# ---- the Web Server DAT's callbacks ----

def onHTTPRequest(webServerDAT, request, response):
    ext = getattr(webServerDAT.parent().ext, 'Timeline', None)
    if ext is None:  # the extension failed to start: say so in the protocol's own words
        response['statusCode'], response['statusReason'] = 500, REASONS[500]
        response['Content-Type'] = 'application/json'
        response['data'] = json.dumps({'ok': False, 'code': 'INTERNAL',
                                       'message': 'the Timeline extension is not running: see the textport'})
        return response
    return handle(ext, request, response)


def onWebSocketOpen(webServerDAT, client, uri):
    return


def onWebSocketClose(webServerDAT, client):
    return


def onWebSocketReceiveText(webServerDAT, client, data):
    return


def onWebSocketReceiveBinary(webServerDAT, client, data):
    return


def onWebSocketReceivePing(webServerDAT, client, data):
    webServerDAT.webSocketSendPong(client, pingData=data)
    return


def onWebSocketReceivePong(webServerDAT, client, data):
    return


def onServerStart(webServerDAT):
    return


def onServerStop(webServerDAT):
    return
