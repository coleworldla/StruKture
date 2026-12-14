/**
 * The HTTP every bridge to another program on the network uses (DISGUISE BRIDGE, TOUCHDESIGNER BRIDGE). In the desktop
 * app a request goes through the native `httpRequest` (the page runs on https://juce.backend, which may not fetch plain
 * http, and a STANDBY computer's native side refuses everything but GET there); on the dev page it is a browser fetch.
 * Each bridge keeps its own instance, so tests swap one bridge's transport without touching another's.
 */
import { hasNativeFunction, invoke, isNative } from '@/bridge/juce';

export type HttpMethod = 'GET' | 'POST' | 'DELETE';
export interface HttpReq { method: HttpMethod; url: string; body?: string; headers?: Record<string, string>; timeoutMs?: number }
/** `held: 'standby'` — the native side refused the request because this computer is the STANDBY one (BACKUP) */
export interface HttpRes { ok: boolean; status: number; body: string; error?: string; held?: string }
export type HttpFn = (req: HttpReq) => Promise<HttpRes>;

export interface BridgeHttp {
  request: HttpFn;
  /** tests and the dev page's pretend programs: every request goes here instead (null = the real transport) */
  setOverride(fn: HttpFn | null): void;
}

export function makeBridgeHttp(): BridgeHttp {
  let override: HttpFn | null = null;
  async function request(req: HttpReq): Promise<HttpRes> {
    if (override) return override(req);
    const timeoutMs = Math.max(250, Math.min(30000, req.timeoutMs ?? 4000));
    if (isNative() && hasNativeFunction('httpRequest')) {
      const r = await invoke<{ ok?: boolean; status?: number; body?: string; error?: string; held?: string } | null>('httpRequest', [{ method: req.method, url: req.url, body: req.body, ...(req.headers ? { headers: req.headers } : {}), timeoutMs }]);
      return { ok: !!r?.ok, status: Number(r?.status) || 0, body: typeof r?.body === 'string' ? r.body : '', error: r?.error, ...(typeof r?.held === 'string' ? { held: r.held } : {}) };
    }
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), timeoutMs);
    try {
      const headers: Record<string, string> = { ...(req.body ? { 'Content-Type': 'application/json' } : {}), ...(req.headers ?? {}) };
      const res = await fetch(req.url, { method: req.method, body: req.body, headers: Object.keys(headers).length ? headers : undefined, signal: ctl.signal });
      return { ok: res.ok, status: res.status, body: await res.text() };
    } catch (e) {
      return { ok: false, status: 0, body: '', error: ctl.signal.aborted ? `no answer in ${Math.round(timeoutMs / 1000)} s` : (e as Error).message };
    } finally { clearTimeout(t); }
  }
  return { request, setOverride: (fn) => { override = fn; } };
}
