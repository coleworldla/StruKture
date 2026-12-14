/**
 * TOUCHDESIGNER BRIDGE — the HTTP client of the Strukture Timeline component (protocol strukture.timeline.1,
 * docs/TOUCHDESIGNER_BRIDGE_PROTOCOL.md). One function per endpoint; every request carries the PIN header when a PIN
 * is set (on All Adapters TouchDesigner wants it from every client, this computer included), every refusal becomes a
 * TdApiError with TouchDesigner's own code and sentence, and nothing answering is UNREACHABLE.
 *
 * A scene bigger than TD_MAX_BODY goes as a chunked upload: the JSON text in slices, each slice in an envelope that
 * stays under TD_MAX_BODY bytes, all under one random upload id. TouchDesigner swaps the scene in only when the last
 * part has arrived and the whole validates, so an upload that stops half way leaves the old scene playing.
 */
import { makeBridgeHttp, type HttpFn, type HttpMethod } from './bridgeHttp';
import {
  TD_PIN_HEADER, TD_PROTOCOL, isTdSceneTemplate,
  type TdChunkEnvelope, type TdDeleteResponse, type TdErrorCode, type TdInspect, type TdLatencyRequest, type TdSceneCompRequest, type TdSceneCompResponse, type TdSceneTemplate, type TdScenePayload, type TdSceneResponse,
  type TdSetlistRequest, type TdSetlistResponse, type TdSetlistSong, type TdStatus, type TdThumbResponse, type TdTimesRequest, type TdTimesResponse, type TdVerifyResponse,
} from './tdProtocol';

export interface TdEndpoint { host: string; port: number; pin: string }

/**
 * The most one request carries (bytes). TouchDesigner 2025.33230 took every body whole up to 256 MiB (measured), but
 * the component parses a body on TouchDesigner's main thread, so a big one holds a frame: half the measured limit,
 * capped at 1 MiB (protocol section 1).
 */
export const TD_MAX_BODY = 1024 * 1024;
/** each request of a scene upload may take this long (TouchDesigner builds the scene before it answers the last part) */
export const TD_SCENE_TIMEOUT_MS = 30000;
/** the most times one verify request carries (the protocol's limit) */
export const TD_VERIFY_MAX = 20000;
/** the most parts one upload may have (the protocol's limit) */
export const TD_UPLOAD_MAX_PARTS = 4096;

const http = makeBridgeHttp();
/** Tests and the dev page's pretend TouchDesigner: every request goes here instead (null = the real transport). */
export function setTdHttp(fn: HttpFn | null): void { http.setOverride(fn); }

export type TdApiErrorCode = TdErrorCode | 'UNREACHABLE' | 'HTTP';
export class TdApiError extends Error {
  constructor(public code: TdApiErrorCode, message: string, public status = 0) { super(message); this.name = 'TdApiError'; }
}

const TD_CODES: readonly TdErrorCode[] = ['BAD_REQUEST', 'PROTOCOL', 'NOT_FOUND', 'PIN', 'FORBIDDEN', 'REFUSED', 'BUSY', 'INTERNAL'];
const isTdCode = (v: unknown): v is TdErrorCode => typeof v === 'string' && (TD_CODES as readonly string[]).includes(v);
const codeOfStatus = (status: number): TdApiErrorCode =>
  status === 400 ? 'BAD_REQUEST' : status === 403 ? 'PIN' : status === 404 ? 'NOT_FOUND' : status === 409 ? 'REFUSED' : status >= 500 ? 'INTERNAL' : 'HTTP';

/** 127.0.0.0/8, ::1 and localhost: TouchDesigner on this computer */
export function isLoopbackHost(host: string): boolean {
  const h = host.trim().toLowerCase().replace(/^\[|\]$/g, '');
  return h === 'localhost' || h === '::1' || /^127(\.\d{1,3}){3}$/.test(h) || h === '::ffff:127.0.0.1';
}

const hostPart = (host: string) => { const h = host.trim(); return h.includes(':') && !h.startsWith('[') ? `[${h}]` : h; };
/** `http://127.0.0.1:47940/strukture/v1/<endpoint>` */
export const tdUrl = (ep: TdEndpoint, endpoint: string, query?: Record<string, string>): string =>
  `http://${hostPart(ep.host)}:${ep.port}/strukture/v1/${endpoint}${query && Object.keys(query).length ? `?${new URLSearchParams(query).toString()}` : ''}`;
const where = (ep: TdEndpoint) => `${ep.host}:${ep.port}`;

interface Call { query?: Record<string, string>; body?: unknown; timeoutMs?: number }

/** One request to the component, its JSON answer returned when it says ok. */
async function tdRequest<T>(ep: TdEndpoint, method: HttpMethod, endpoint: string, c: Call = {}): Promise<T> {
  const headers = ep.pin ? { [TD_PIN_HEADER]: ep.pin } : undefined;
  const res = await http.request({ method, url: tdUrl(ep, endpoint, c.query), body: c.body === undefined ? undefined : JSON.stringify(c.body), headers, timeoutMs: c.timeoutMs });
  if (res.held) throw new TdApiError('REFUSED', res.error || 'this computer is STANDBY — the LIVE computer talks to TouchDesigner');
  if (!res.status) throw new TdApiError('UNREACHABLE', `TouchDesigner at ${where(ep)} did not answer (${res.error || 'no answer'}) — is the Strukture Timeline's Server on?`);
  let j: Record<string, unknown> | null = null;
  try { const v = JSON.parse(res.body || 'null') as unknown; j = v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : null; } catch { j = null; }
  if (j?.ok === false || (res.status >= 400 && j)) {
    const code: TdApiErrorCode = isTdCode(j?.code) ? j.code : codeOfStatus(res.status);
    const said = typeof j?.message === 'string' && j.message ? j.message : `TouchDesigner answered ${res.status}`;
    throw new TdApiError(code, code === 'PIN' ? pinMessage(ep, said) : said, res.status);
  }
  if (!j) {
    if (res.status >= 400) {
      const code = codeOfStatus(res.status);
      throw new TdApiError(code, code === 'PIN' ? pinMessage(ep, 'PIN needed') : `TouchDesigner answered ${res.status} for ${endpoint}`, res.status);
    }
    throw new TdApiError('HTTP', `${where(ep)} answered ${res.status} with something that is not JSON — is it the Strukture Timeline's link?`, res.status);
  }
  if (j.ok !== true) throw new TdApiError('HTTP', `${where(ep)} answered ${endpoint} without "ok" — is it the Strukture Timeline's link?`, res.status);
  return j as T;
}

/** A PIN refusal said so a person can act on it: TouchDesigner on this computer listens on all adapters once its PIN is set. */
function pinMessage(ep: TdEndpoint, said: string): string {
  if (isLoopbackHost(ep.host)) return ep.pin ? `TouchDesigner listens on all adapters and refused the PIN (${said}): enter its PIN` : 'TouchDesigner listens on all adapters: enter its PIN';
  return ep.pin ? `TouchDesigner refused the PIN (${said}): enter the PIN set on its Link page` : `TouchDesigner wants its PIN (${said}): enter the PIN set on its Link page`;
}

// ---------- endpoints ----------

export async function tdStatus(ep: TdEndpoint, timeoutMs = 1500): Promise<TdStatus> {
  const s = await tdRequest<TdStatus>(ep, 'GET', 'status', { timeoutMs });
  if (s.protocol !== TD_PROTOCOL) throw new TdApiError('PROTOCOL', `the component at ${where(ep)} speaks ${String(s.protocol)}, StruKture ${TD_PROTOCOL} — update the Strukture Timeline component`);
  return s;
}

export async function tdInspect(ep: TdEndpoint, op: string, all = false): Promise<TdInspect> {
  return tdRequest<TdInspect>(ep, 'GET', 'inspect', { query: all ? { op, all: '1' } : { op }, timeoutMs: 4000 });
}

/** `warnings`: what the component noticed about the scene it took (only when it said any) */
export interface TdSceneResult { id: string; channels: number; keys: number; sidecar?: string; warnings?: string[] }

/** A reply's `warnings`, its non-empty strings (an older component sends none). */
export function tdWarnings(r: { warnings?: unknown }): string[] {
  return Array.isArray(r.warnings) ? r.warnings.filter((w): w is string => typeof w === 'string' && !!w.trim()) : [];
}

const utf8 = new TextEncoder();
const byteLength = (s: string) => utf8.encode(s).length;

/** A random upload id (TouchDesigner keys the parts of one upload by it). */
function uploadId(): string {
  const c = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  return c?.randomUUID ? c.randomUUID() : `up-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

/**
 * The JSON text of a payload cut into chunk envelopes, each at most `maxBody` bytes as sent. A slice never splits a
 * surrogate pair (TouchDesigner joins the texts as they are). Throws when one part could not hold a single character
 * or the upload would need more than TD_UPLOAD_MAX_PARTS parts.
 */
export function chunkSceneText(text: string, maxBody: number, id: string = uploadId()): TdChunkEnvelope[] {
  const overhead = byteLength(JSON.stringify({ protocol: TD_PROTOCOL, upload: { id, part: 99999, parts: 99999 }, text: '' }));
  const budget = maxBody - overhead;
  if (budget < 16) throw new TdApiError('BAD_REQUEST', `a request of ${maxBody} bytes cannot carry a part of a scene`);
  const slices: string[] = [];
  let start = 0, cost = 0;
  for (let i = 0; i < text.length;) {
    const c = text.charCodeAt(i);
    let n = 1, b: number;
    if (c >= 0xd800 && c <= 0xdbff && i + 1 < text.length && text.charCodeAt(i + 1) >= 0xdc00 && text.charCodeAt(i + 1) <= 0xdfff) { n = 2; b = 4; }
    else if (c >= 0xd800 && c <= 0xdfff) b = 6;                       // a lone surrogate: JSON.stringify escapes it
    else if (c === 0x22 || c === 0x5c) b = 2;                          // " and \ are escaped
    else if (c < 0x20) b = 6;
    else b = c < 0x80 ? 1 : c < 0x800 ? 2 : 3;
    if (cost + b > budget && i > start) { slices.push(text.slice(start, i)); start = i; cost = 0; }
    cost += b;
    i += n;
  }
  if (start < text.length || !slices.length) slices.push(text.slice(start));
  if (slices.length > TD_UPLOAD_MAX_PARTS) throw new TdApiError('BAD_REQUEST', `the scene is ${Math.round(byteLength(text) / 1048576)} MiB — more than one upload carries (${TD_UPLOAD_MAX_PARTS} parts)`);
  return slices.map((s, part) => ({ protocol: TD_PROTOCOL, upload: { id, part, parts: slices.length }, text: s }));
}

/**
 * BAKE's upload: one POST when the payload's JSON fits in `maxBody` bytes, else chunk envelopes, in order. The old scene
 * plays until the last part is in and the whole validates; a failed part throws (TouchDesigner drops the rest after 60 s).
 */
export async function tdPostScene(ep: TdEndpoint, p: TdScenePayload, maxBody = TD_MAX_BODY): Promise<TdSceneResult> {
  const text = JSON.stringify(p);
  const done = (r: TdSceneResponse): TdSceneResult => {
    const warnings = tdWarnings(r);
    return { id: r.id, channels: r.channels, keys: r.keys, ...(typeof r.sidecar === 'string' && r.sidecar ? { sidecar: r.sidecar } : {}), ...(warnings.length ? { warnings } : {}) };
  };
  if (byteLength(text) <= maxBody) return done(await tdRequest<TdSceneResponse>(ep, 'POST', 'scene', { body: p, timeoutMs: TD_SCENE_TIMEOUT_MS }));
  const parts = chunkSceneText(text, maxBody);
  let last: TdSceneResponse | null = null;
  for (const env of parts) {
    const r = await tdRequest<TdSceneResponse | { ok: true; pending: true }>(ep, 'POST', 'scene', { body: env, timeoutMs: TD_SCENE_TIMEOUT_MS });
    if (!('pending' in r && r.pending)) last = r as TdSceneResponse;
  }
  if (!last) throw new TdApiError('HTTP', `TouchDesigner held all ${parts.length} parts of the scene but did not take it`);
  return done(last);
}

/** TouchDesigner's own values of every channel of scene `id` at `times` (seconds from the scene start, sent as given). */
export async function tdVerify(ep: TdEndpoint, id: string, times: readonly number[]): Promise<Record<string, number[]>> {
  const out: Record<string, number[]> = {};
  for (let i = 0; i < times.length || i === 0; i += TD_VERIFY_MAX) {
    const part = times.slice(i, i + TD_VERIFY_MAX);
    const r = await tdRequest<TdVerifyResponse>(ep, 'POST', 'verify', { body: { protocol: TD_PROTOCOL, id, times: part }, timeoutMs: TD_SCENE_TIMEOUT_MS });
    for (const [ch, vs] of Object.entries(r.values ?? {})) (out[ch] ??= []).push(...vs);
    if (!times.length) break;
  }
  return out;
}

/** SEND TIMES: order and Start TCs only. `sidecar`: scene id → why its backup file was not updated. */
export async function tdSendTimes(ep: TdEndpoint, scenes: TdTimesRequest['scenes']): Promise<{ updated: string[]; unknown: string[]; sidecar?: Record<string, string> }> {
  const r = await tdRequest<TdTimesResponse>(ep, 'POST', 'times', { body: { protocol: TD_PROTOCOL, scenes }, timeoutMs: 8000 });
  return { updated: r.updated ?? [], unknown: r.unknown ?? [], ...(r.sidecar && Object.keys(r.sidecar).length ? { sidecar: r.sidecar } : {}) };
}

/** REMOVE a scene. `sidecar`: removed, but its backup file could not be deleted. */
export async function tdDeleteScene(ep: TdEndpoint, id: string): Promise<TdDeleteResponse> {
  return tdRequest<TdDeleteResponse>(ep, 'DELETE', 'scene', { query: { id }, timeoutMs: 8000 });
}

/** what NEW SCENE COMP made: its path, the template the component says it used, what it noticed (its words), and
 *  `note` — StruKture's: the component took no 2D / 3D / CUSTOM template, so it was asked for its own */
export interface TdMadeSceneComp { path: string; template?: TdSceneTemplate; warnings?: string[]; note?: string }

/** NEW SCENE COMP: TouchDesigner makes it under its Scenes root. `template` — '2d', '3d', 'custom', true (the Default
 *  Template) or false (an empty COMP) — is sent only when given (TdSceneTemplate). An older component answers the path
 *  alone; one that refuses a string kind (1.2.0: true or false only) is asked again with true, and `note` says so. */
export async function tdMakeSceneComp(ep: TdEndpoint, name: string, o: { template?: TdSceneTemplate } = {}): Promise<TdMadeSceneComp> {
  const body: TdSceneCompRequest = { protocol: TD_PROTOCOL, name, ...(o.template !== undefined ? { template: o.template } : {}) };
  let r: TdSceneCompResponse;
  let note: string | undefined;
  try {
    r = await tdRequest<TdSceneCompResponse>(ep, 'POST', 'scenecomp', { body, timeoutMs: 8000 });
  } catch (e) {
    if (!(typeof o.template === 'string' && e instanceof TdApiError && e.code === 'BAD_REQUEST' && /template/i.test(e.message))) throw e;
    r = await tdRequest<TdSceneCompResponse>(ep, 'POST', 'scenecomp', { body: { ...body, template: true }, timeoutMs: 8000 });
    note = `this Strukture Timeline takes no ${o.template.toUpperCase()} template ("${e.message}"), so it made the COMP from its Template COMP — GET COMPONENT (⚙ CONNECTION) for the 2D, 3D and CUSTOM templates`;
  }
  const warnings = tdWarnings(r);
  return { path: r.path, ...(isTdSceneTemplate(r.template) ? { template: r.template } : {}), ...(warnings.length ? { warnings } : {}), ...(note ? { note } : {}) };
}

/** SET LIST: the whole set list (FILLER slots aside) with each song's scene COMP. NOT_FOUND from a component too old
 *  to take it. */
export async function tdSendSetlist(ep: TdEndpoint, songs: TdSetlistSong[]): Promise<void> {
  const body: TdSetlistRequest = { protocol: TD_PROTOCOL, songs };
  await tdRequest<TdSetlistResponse>(ep, 'POST', 'setlist', { body, timeoutMs: 4000 });
}

/** SET THUMBNAIL: TouchDesigner grabs the scene's picture at `at` s (answers at once; the still is there 30–90 ms later). */
export async function tdGrabThumb(ep: TdEndpoint, id: string, at: number): Promise<void> {
  await tdRequest(ep, 'POST', 'thumb', { body: { protocol: TD_PROTOCOL, id, at }, timeoutMs: 4000 });
}

/** The saved still, or why there is none (still being made, a grab that failed, never grabbed). */
export async function tdThumbOrMiss(ep: TdEndpoint, id: string): Promise<{ at: number; dataUrl: string } | { miss: string }> {
  try {
    const r = await tdRequest<TdThumbResponse>(ep, 'GET', 'thumb', { query: { id }, timeoutMs: 4000 });
    return { at: r.at, dataUrl: `data:${r.mime || 'image/jpeg'};base64,${r.data}` };
  } catch (e) {
    if (e instanceof TdApiError && e.code === 'NOT_FOUND') return { miss: e.message };
    throw e;
  }
}

/** The saved still of scene `id`, or null while there is none. */
export async function tdThumb(ep: TdEndpoint, id: string): Promise<{ at: number; dataUrl: string } | null> {
  const r = await tdThumbOrMiss(ep, id);
  return 'miss' in r ? null : r;
}

/**
 * PREVIEW IN TD: scene `id` on TouchDesigner's internal clock at `at` s (running with `play`). REFUSED while show
 * timecode runs (a preview never disturbs a running show). `id: null` ends a preview — the Clock Source it started from
 * comes back; never refused, but BUSY while a thumbnail is being made. A preview started while timecode was held or
 * absent ends by itself once timecode moves.
 */
export async function tdPreview(ep: TdEndpoint, id: string | null, at?: number, play?: boolean): Promise<void> {
  await tdRequest(ep, 'POST', 'preview', { body: { protocol: TD_PROTOCOL, id, ...(at !== undefined ? { at } : {}), ...(play !== undefined ? { play } : {}) }, timeoutMs: 4000 });
}

/** LATENCY: sets the component's Latency (ms), 0 to 500 — what it adds to a timecode reading while it runs; answers its status. */
export async function tdSetLatency(ep: TdEndpoint, latencyMs: number): Promise<TdStatus> {
  const body: TdLatencyRequest = { protocol: TD_PROTOCOL, latencyMs };
  const s = await tdRequest<TdStatus>(ep, 'POST', 'latency', { body, timeoutMs: 2500 });
  if (s.protocol !== TD_PROTOCOL) throw new TdApiError('PROTOCOL', `the component at ${where(ep)} speaks ${String(s.protocol)}, StruKture ${TD_PROTOCOL} — update the Strukture Timeline component`);
  return s;
}
