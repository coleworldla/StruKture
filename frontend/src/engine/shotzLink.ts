/**
 * The SHOTZ control link [0.61.0]: SHOTZ's own local MCP server (SHOTZ 0.1.29 and later; its docs/claude-mcp.md). The
 * SHOTZ panel reads the open show, its cameras and a song's cut list through it, and SEND TO SHOTZ writes the cuts the
 * operator accepted - nothing else of SHOTZ is touched from StruKture.
 *
 * Measured against the running SHOTZ (2026-11-19, read-only calls):
 *   - `%APPDATA%\SHOTZ\control-link.json` = { enabled, port (47990), token }: SHOTZ makes the token at its first start
 *     with the link on, and listens on 127.0.0.1 only;
 *   - POST http://127.0.0.1:<port>/mcp, `Authorization: Bearer <token>`, a JSON-RPC `tools/call` - stateless, no
 *     handshake; the answer's result.content[0].text is the tool's JSON (or, with isError, why it refused);
 *   - a request carrying an Origin header (any web page) is refused (403): so the call goes through the native host's
 *     httpRequest, never the page's fetch; a wrong token is 401.
 * Every edit SHOTZ makes through the link is one undo step in its editor ("Claude: …"), and edits are refused while its
 * show is ARMED.
 */
import { hasNativeFunction, invoke, isNative } from '@/bridge/juce';

export const LINK_FILE = 'control-link.json';
export const DEFAULT_PORT = 47990;

export interface LinkConfig { port: number; token: string; path: string }

/** off: the link is not switched on in SHOTZ · missing / bad: no or no usable control-link.json · unreachable: SHOTZ is
 * not running (or not listening) · refused: SHOTZ refused the call · native: not in the app (the dev page) */
export type LinkProblem = 'off' | 'missing' | 'bad' | 'unreachable' | 'refused' | 'native';

export class ShotzLinkError extends Error {
  constructor(readonly kind: LinkProblem, message: string) { super(message); }
}

/** A tool SHOTZ ran and refused (an unknown camera, ARMED, …): the link itself works. */
export class ShotzToolError extends Error {}

export interface HttpAnswer { ok?: boolean; status?: number; body?: string; error?: string }
/** What the link needs from the host: an HTTP call without an Origin, a text file, the user's roaming app-data folder. */
export interface LinkIo {
  http(req: { method: 'POST'; url: string; body: string; headers: Record<string, string>; timeoutMs: number }): Promise<HttpAnswer | null>;
  readText(path: string): Promise<string>;
  appData(): Promise<string | null>;
}

export const nativeIo: LinkIo = {
  http: (req) => invoke<HttpAnswer | null>('httpRequest', [req]),
  readText: async (path) => {
    const r = await invoke<{ ok?: boolean; text?: string; error?: string } | null>('fsReadText', [path]);
    if (!r || r.ok === false || typeof r.text !== 'string') throw new Error(r?.error || 'not readable');
    return r.text;
  },
  // Roaming app data (SHOTZ's userData): the host names it from 0.61.0 (`appData`); an older host only `home`
  appData: async () => {
    const r = await invoke<{ ok?: boolean; appData?: string; home?: string; separator?: string } | null>('fsSpecialPaths', []).catch(() => null);
    if (r?.appData) return r.appData;
    return r?.home ? `${r.home}${r.separator || '\\'}AppData${r.separator || '\\'}Roaming` : null;
  },
};

const join = (a: string, ...rest: string[]) => [a.replace(/[\\/]+$/, ''), ...rest].join(a.includes('/') && !a.includes('\\') ? '/' : '\\');

/** SHOTZ's link settings, as SHOTZ wrote them; why not, as a ShotzLinkError. */
export async function readLinkConfig(io: LinkIo = nativeIo): Promise<LinkConfig> {
  if (io === nativeIo && (!isNative() || !hasNativeFunction('httpRequest'))) throw new ShotzLinkError('native', 'The SHOTZ link works in the StruKture app, not in a browser page.');
  const base = await io.appData();
  if (!base) throw new ShotzLinkError('missing', 'This computer\'s app-data folder is not known, so SHOTZ\'s link settings cannot be found.');
  const path = join(base, 'SHOTZ', LINK_FILE);
  let text: string;
  try { text = await io.readText(path); } catch {
    throw new ShotzLinkError('missing', `SHOTZ's link is not set up on this computer (${path} is missing). In SHOTZ 0.1.29 or later, switch the link on: that file with { "enabled": true }, then restart SHOTZ.`);
  }
  let raw: unknown;
  // a byte-order mark (Notepad, PowerShell) is not JSON: SHOTZ trims it too
  try { raw = JSON.parse(text.replace(/^﻿/, '').trimStart()); } catch { throw new ShotzLinkError('bad', `${path} is not valid JSON.`); }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new ShotzLinkError('bad', `${path} is not a JSON object.`);
  const r = raw as { enabled?: unknown; port?: unknown; token?: unknown };
  if (r.enabled !== true) throw new ShotzLinkError('off', 'SHOTZ\'s link is switched off: set "enabled": true in its control-link.json and restart SHOTZ.');
  if (typeof r.token !== 'string' || !r.token) throw new ShotzLinkError('bad', 'SHOTZ has not made its link token yet: restart SHOTZ with the link on.');
  const port = r.port === undefined ? DEFAULT_PORT : Number(r.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new ShotzLinkError('bad', `${path} names port ${String(r.port)}: not a port.`);
  return { port, token: r.token, path };
}

let rpcId = 0;

/** One SHOTZ tool through the link: its JSON answer, a ShotzToolError when SHOTZ refused it, a ShotzLinkError when the
 * link itself failed. */
export async function callShotz<T = unknown>(cfg: LinkConfig, name: string, args: Record<string, unknown> = {}, o: { io?: LinkIo; timeoutMs?: number } = {}): Promise<T> {
  const io = o.io ?? nativeIo;
  const body = JSON.stringify({ jsonrpc: '2.0', id: ++rpcId, method: 'tools/call', params: { name, arguments: args } });
  let r: HttpAnswer | null;
  try {
    r = await io.http({ method: 'POST', url: `http://127.0.0.1:${cfg.port}/mcp`, body, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${cfg.token}` }, timeoutMs: o.timeoutMs ?? 8000 });
  } catch (e) {
    throw new ShotzLinkError('unreachable', `SHOTZ did not answer: ${(e as Error).message}`);
  }
  const status = Number(r?.status ?? 0);
  if (!r || status === 0) throw new ShotzLinkError('unreachable', `SHOTZ is not answering on port ${cfg.port} - is it running, with its link on?${r?.error ? ` (${r.error})` : ''}`);
  if (status === 401) throw new ShotzLinkError('refused', 'SHOTZ refused the link token: restart SHOTZ, then REFRESH (it reads the token again).');
  if (status === 403) throw new ShotzLinkError('refused', 'SHOTZ refused the call (a web page may not use its link).');
  if (status < 200 || status >= 300) throw new ShotzLinkError('unreachable', `SHOTZ answered ${status}${r.error ? ` (${r.error})` : ''}.`);
  let msg: { result?: { content?: { text?: string }[]; isError?: boolean }; error?: { message?: string } };
  try { msg = JSON.parse(r.body || ''); } catch { throw new ShotzLinkError('unreachable', 'SHOTZ\'s answer was not JSON.'); }
  if (msg.error) throw new ShotzLinkError('refused', `SHOTZ: ${msg.error.message || 'the call failed'}`);
  const text = msg.result?.content?.[0]?.text ?? '';
  if (msg.result?.isError) throw new ShotzToolError(text || `SHOTZ refused ${name}`);
  try { return JSON.parse(text) as T; } catch { return text as unknown as T; }
}
