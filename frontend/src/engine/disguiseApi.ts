/**
 * DISGUISE BRIDGE [0.50.0] — talking to Designer: its HTTP API (port 80 by default, /api/session/…) and the
 * `strukture_link` module StruKture registers in it (disguisePython.ts). In the desktop app every request goes through
 * the native `httpRequest` (the page itself runs on https://juce.backend, which may not fetch plain http); on the dev
 * page it is a browser fetch (Designer answers CORS with *). Tests swap the whole transport (setDisguiseHttp).
 */
import { hasNativeFunction, invoke, isNative } from '@/bridge/juce';
import { DISGUISE_PY_MODULE_NAME, DISGUISE_PY_SOURCE, DISGUISE_PY_VERSION, pyCallScript } from './disguisePython';

export interface DisguiseEndpoint { host: string; port: number }
export interface HttpReq { method: 'GET' | 'POST'; url: string; body?: string; timeoutMs?: number }
export interface HttpRes { ok: boolean; status: number; body: string; error?: string }
export type DisguiseHttp = (req: HttpReq) => Promise<HttpRes>;

/** why a call failed: nothing answered, Designer refused it (its message), no answer in time, or the call ran past
 *  Designer's own one-second limit for Python (`limit`: Designer rolled it back whole, so it can go again smaller) */
export type DisguiseErrorCode = 'unreachable' | 'designer' | 'timeout' | 'limit' | 'protocol';
export class DisguiseError extends Error {
  constructor(public code: DisguiseErrorCode, message: string) { super(message); this.name = 'DisguiseError'; }
}

let override: DisguiseHttp | null = null;
/** Tests and the dev page's pretend Designer: every request goes here instead (null = the real transport). */
export function setDisguiseHttp(fn: DisguiseHttp | null): void { override = fn; }

async function nativeOrFetch(req: HttpReq): Promise<HttpRes> {
  if (override) return override(req);
  const timeoutMs = Math.max(250, Math.min(30000, req.timeoutMs ?? 4000));
  if (isNative() && hasNativeFunction('httpRequest')) {
    const r = await invoke<{ ok?: boolean; status?: number; body?: string; error?: string } | null>('httpRequest', [{ method: req.method, url: req.url, body: req.body, timeoutMs }]);
    return { ok: !!r?.ok, status: Number(r?.status) || 0, body: typeof r?.body === 'string' ? r.body : '', error: r?.error };
  }
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const res = await fetch(req.url, { method: req.method, body: req.body, headers: req.body ? { 'Content-Type': 'application/json' } : undefined, signal: ctl.signal });
    return { ok: res.ok, status: res.status, body: await res.text() };
  } catch (e) {
    return { ok: false, status: 0, body: '', error: ctl.signal.aborted ? `no answer in ${Math.round(timeoutMs / 1000)} s` : (e as Error).message };
  } finally { clearTimeout(t); }
}

export const d3Url = (ep: DisguiseEndpoint, path: string) => `http://${ep.host}${ep.port && ep.port !== 80 ? `:${ep.port}` : ''}${path}`;

/** One HTTP call to Designer, its JSON body parsed; a status code in the body (Designer's own) is its refusal. */
export async function d3Request(ep: DisguiseEndpoint, method: 'GET' | 'POST', path: string, body?: unknown, timeoutMs?: number): Promise<Record<string, unknown>> {
  const res = await nativeOrFetch({ method, url: d3Url(ep, path), body: body === undefined ? undefined : JSON.stringify(body), timeoutMs });
  if (!res.status) {
    const msg = res.error || 'no answer';
    throw new DisguiseError(/no answer in|timed? ?out/i.test(msg) ? 'timeout' : 'unreachable', `Designer at ${ep.host}${ep.port !== 80 ? `:${ep.port}` : ''} did not answer (${msg}) — is Designer open?`);
  }
  let j: Record<string, unknown>;
  try { j = JSON.parse(res.body || '{}') as Record<string, unknown>; } catch {
    throw new DisguiseError('protocol', `Designer answered ${res.status} with something that is not JSON — is ${ep.host}:${ep.port} Designer's web API?`);
  }
  const st = (j.status ?? {}) as { code?: number; message?: string };
  if (st.code) throw new DisguiseError(/TimeOutError/.test(st.message ?? '') ? 'limit' : 'designer', designerMessage(st.message ?? `error ${st.code}`));
  if (res.status >= 400) throw new DisguiseError('designer', `Designer answered ${res.status} for ${path}`);
  return j;
}

/** Designer's Python errors carry a C++ preamble and a traceback: the last line is what went wrong. */
export function designerMessage(raw: string): string {
  if (/TimeOutError/.test(raw)) return 'Designer took too long to answer (its Python calls time out after about a second)';
  const lines = raw.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && l !== '.');
  const last = [...lines].reverse().find((l) => /^[A-Za-z]+(Error|Exception)\b/.test(l)) ?? lines[lines.length - 1] ?? raw;
  return last.replace(/^ValueError:\s*/, '').replace(/\.$/, '');
}

/** POST /api/session/python/execute; the script's return value, its JSON decoded (Designer encodes it once more). */
export async function d3Execute(ep: DisguiseEndpoint, script: string, moduleName?: string, timeoutMs = 5000): Promise<unknown> {
  const j = await d3Request(ep, 'POST', '/api/session/python/execute', moduleName ? { moduleName, script } : { script }, timeoutMs);
  const rv = j.returnValue;
  if (typeof rv !== 'string' || rv === '') return null;
  let v: unknown = rv;
  for (let i = 0; i < 2 && typeof v === 'string'; i++) { try { v = JSON.parse(v); } catch { break; } }
  return v;
}

const registered = new Map<string, number>();
/** Register strukture_link unless this Designer already runs this VERSION of it (a restarted Designer has an empty module). */
export async function ensureModule(ep: DisguiseEndpoint, force = false): Promise<void> {
  const key = `${ep.host}:${ep.port}`;
  if (!force && registered.get(key) === DISGUISE_PY_VERSION) return;
  const have = force ? 0 : Number(await d3Execute(ep, 'return globals().get("VERSION", 0)', DISGUISE_PY_MODULE_NAME));
  if (have !== DISGUISE_PY_VERSION) await d3Request(ep, 'POST', '/api/session/python/registermodule', { moduleName: DISGUISE_PY_MODULE_NAME, contents: DISGUISE_PY_SOURCE }, 8000);
  registered.set(key, DISGUISE_PY_VERSION);
}
/** forget what was registered (Designer was restarted, or the host changed) */
export function forgetModule(): void { registered.clear(); }

/** One op of strukture_link; a Designer that lost the module (restarted) gets it again and the op is retried once. */
export async function d3Op<T>(ep: DisguiseEndpoint, op: string, args: unknown = {}, timeoutMs = 5000): Promise<T> {
  await ensureModule(ep);
  try {
    return await d3Execute(ep, pyCallScript(op, args), DISGUISE_PY_MODULE_NAME, timeoutMs) as T;
  } catch (e) {
    if (e instanceof DisguiseError && e.code === 'designer' && /name 'call' is not defined|global name 'call'/.test(e.message)) {
      await ensureModule(ep, true);
      return await d3Execute(ep, pyCallScript(op, args), DISGUISE_PY_MODULE_NAME, timeoutMs) as T;
    }
    throw e;
  }
}

export interface D3ProjectStatus { projectPath: string; version: { major: number; minor: number; hotfix: number; revision: number; releaseType: string } }
export async function d3ProjectStatus(ep: DisguiseEndpoint, timeoutMs = 1500): Promise<D3ProjectStatus> {
  const j = await d3Request(ep, 'GET', '/api/session/status/project', undefined, timeoutMs);
  return j.result as D3ProjectStatus;
}

/** "r32.4.22 Starter" */
export function versionLabel(s: D3ProjectStatus | null | undefined): string {
  const v = s?.version;
  return v ? `r${v.major}.${v.minor}.${v.hotfix}${v.releaseType ? ` ${v.releaseType}` : ''}` : '';
}

// ---------- transport (Designer's own HTTP API, no Python) ----------

export type D3PlayMode = 'Play' | 'Stop';
/** Put the transport on a track (by its uid — a name with a non-ASCII letter does not survive Designer's API), stopped or playing. Designer moves a moment later. */
export async function d3GotoTrack(ep: DisguiseEndpoint, track: { uid: string } | { name: string }, playmode: D3PlayMode): Promise<void> {
  await d3Request(ep, 'POST', '/api/session/transport/gototrack', { transports: [{ track, playmode }] }, 2000);
}
/** Seconds into the current track (Designer's own time: beats / its BPM), stopped or playing. */
export async function d3GotoTime(ep: DisguiseEndpoint, seconds: number, playmode: D3PlayMode): Promise<void> {
  await d3Request(ep, 'POST', '/api/session/transport/gototime', { transports: [{ time: Math.max(0, seconds), playmode }] }, 2000);
}
