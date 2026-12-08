/**
 * WEB REMOTE phone page [0.44.0] — talking to the show computer: pair with the PIN, read the state, press a button.
 * The token lives in this browser's storage; a 401 forgets it (FORGET PHONES on the show computer) and the page asks
 * for the PIN again. Same origin only: the page is served by the server it calls.
 */
import { headerName, type RemoteSnapshot } from './model';

const TOKEN_KEY = 'strukture-remote-token';
const NAME_KEY = 'strukture-remote-name';

export function storedToken(): string {
  try { return localStorage.getItem(TOKEN_KEY) || ''; } catch { return ''; }
}
export function storeToken(token: string): void {
  try { if (token) localStorage.setItem(TOKEN_KEY, token); else localStorage.removeItem(TOKEN_KEY); } catch { /* private mode: pair each visit */ }
}
export function storedName(): string {
  try { return localStorage.getItem(NAME_KEY) || ''; } catch { return ''; }
}
export function storeName(name: string): void {
  try { localStorage.setItem(NAME_KEY, name); } catch { /* ignore */ }
}

export interface StateAnswer { access: 'view' | 'control'; device: string; state: RemoteSnapshot | null }
export type Answer<T> = { ok: true; value: T } | { ok: false; status: number; code: string; retryAfterSec?: number };

async function request<T>(path: string, init: RequestInit = {}, timeoutMs = 6000): Promise<Answer<T>> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const token = storedToken();
    const headers: Record<string, string> = { ...(init.headers as Record<string, string> | undefined) };
    if (token) headers.Authorization = `Bearer ${token}`;
    const name = headerName(storedName());
    if (name) headers['X-StruKture-Name'] = name;
    const r = await fetch(path, { ...init, headers, signal: ctl.signal, cache: 'no-store', credentials: 'omit' });
    const body = await r.json().catch(() => null) as Record<string, unknown> | null;
    if (!r.ok) return { ok: false, status: r.status, code: String(body?.error ?? ''), retryAfterSec: typeof body?.retryAfterSec === 'number' ? body.retryAfterSec : undefined };
    return { ok: true, value: body as T };
  } catch {
    return { ok: false, status: 0, code: '' };
  } finally {
    clearTimeout(timer);
  }
}

export async function pair(pin: string, name: string): Promise<Answer<{ token: string; device: string; access: 'view' | 'control' }>> {
  storeName(name);
  const r = await request<{ token: string; device: string; access: 'view' | 'control' }>('api/pair', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pin, name }),
  });
  if (r.ok) storeToken(r.value.token);
  return r;
}

export async function readState(): Promise<Answer<StateAnswer>> {
  const r = await request<StateAnswer>('api/state', {}, 4000);
  if (!r.ok && r.status === 401) storeToken('');
  return r;
}

export async function press(tool: string, args: Record<string, unknown>): Promise<Answer<{ ok: boolean; result?: { text?: string }; error?: string }>> {
  const r = await request<{ ok: boolean; result?: { text?: string }; error?: string }>('api/call', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ tool, args }),
  }, 10000);
  if (!r.ok && r.status === 401) storeToken('');
  return r;
}
