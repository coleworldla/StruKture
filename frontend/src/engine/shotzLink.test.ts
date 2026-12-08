import { describe, expect, it } from 'vitest';
import { callShotz, readLinkConfig, ShotzLinkError, ShotzToolError, type HttpAnswer, type LinkIo } from './shotzLink';

const io = (o: { file?: string | null; http?: (req: Parameters<LinkIo['http']>[0]) => HttpAnswer | null; appData?: string | null }, seen: Parameters<LinkIo['http']>[0][] = []): LinkIo => ({
  appData: async () => (o.appData === undefined ? 'C:\\Users\\fx\\AppData\\Roaming' : o.appData),
  readText: async (path) => { if (o.file === null || o.file === undefined) throw new Error(`no ${path}`); return o.file; },
  http: async (req) => { seen.push(req); return o.http ? o.http(req) : null; },
});
const answer = (result: unknown, isError = false): HttpAnswer => ({ ok: true, status: 200, body: JSON.stringify({ jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text: typeof result === 'string' ? result : JSON.stringify(result) }], ...(isError ? { isError: true } : {}) } }) });

describe('SHOTZ control link — its settings', () => {
  it('reads port and token from %APPDATA%\\SHOTZ\\control-link.json, a byte-order mark and all', async () => {
    await expect(readLinkConfig(io({ file: '\uFEFF{ "enabled": true, "port": 47991, "token": "abc" }' }))).resolves.toEqual({ port: 47991, token: 'abc', path: 'C:\\Users\\fx\\AppData\\Roaming\\SHOTZ\\control-link.json' });
    await expect(readLinkConfig(io({ file: '{ "enabled": true, "token": "abc" }' }))).resolves.toMatchObject({ port: 47990 });
  });

  it('says what to do when the link is off, missing, unfinished or broken', async () => {
    const kind = async (file: string | null) => readLinkConfig(io({ file })).then(() => 'ok', (e: ShotzLinkError) => `${e.kind}: ${e.message}`);
    expect(await kind(null)).toMatch(/^missing: SHOTZ's link is not set up on this computer .*"enabled": true/);
    expect(await kind('{ "enabled": false, "token": "abc" }')).toMatch(/^off: /);
    expect(await kind('{ "enabled": true }')).toMatch(/^bad: SHOTZ has not made its link token yet/);
    expect(await kind('{ "enabled": true, "token": "x", "port": 70000 }')).toMatch(/^bad: .*not a port/);
    expect(await kind('{ enabled: true')).toMatch(/^bad: .*not valid JSON/);
  });
});

describe('SHOTZ control link — a tool call', () => {
  const cfg = { port: 47990, token: 'tok', path: '' };

  it('POSTs a JSON-RPC tools/call to 127.0.0.1 with the token, and returns the tool\'s JSON', async () => {
    const seen: Parameters<LinkIo['http']>[0][] = [];
    const out = await callShotz(cfg, 'song_get', { song: 'sng_a' }, { io: io({ http: () => answer({ id: 'sng_a', cuts: [] }) }, seen) });
    expect(out).toEqual({ id: 'sng_a', cuts: [] });
    expect(seen[0]).toMatchObject({ method: 'POST', url: 'http://127.0.0.1:47990/mcp', headers: { Authorization: 'Bearer tok', 'Content-Type': 'application/json' } });
    expect(JSON.parse(seen[0].body)).toMatchObject({ jsonrpc: '2.0', method: 'tools/call', params: { name: 'song_get', arguments: { song: 'sng_a' } } });
  });

  it('a tool SHOTZ refused is a ShotzToolError; a link that fails is a ShotzLinkError that says so', async () => {
    await expect(callShotz(cfg, 'cuts_add', {}, { io: io({ http: () => answer('the show is ARMED', true) }) })).rejects.toThrow(ShotzToolError);
    await expect(callShotz(cfg, 'x', {}, { io: io({ http: () => ({ ok: false, status: 401, body: '' }) }) })).rejects.toThrow(/refused the link token: restart SHOTZ/);
    await expect(callShotz(cfg, 'x', {}, { io: io({ http: () => ({ ok: false, status: 0, error: 'Request failed' }) }) })).rejects.toMatchObject({ kind: 'unreachable' });
    await expect(callShotz(cfg, 'x', {}, { io: io({ http: () => null }) })).rejects.toMatchObject({ kind: 'unreachable' });
    await expect(callShotz(cfg, 'x', {}, { io: io({ http: () => ({ ok: true, status: 200, body: JSON.stringify({ jsonrpc: '2.0', id: 1, error: { code: -32601, message: 'method not found' } }) }) }) })).rejects.toMatchObject({ kind: 'refused' });
  });
});
