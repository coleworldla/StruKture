/**
 * UNREAL BRIDGE protocol helpers [0.41.0]: the token's normal form (the native rule's cases), the ports the bridge
 * refuses and why, and the status keys — checked both ways against the golden status the native test also reads
 * (scripts/tests/unreal_bridge_status.json).
 */
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  formatUnrealToken, isUnrealToken, maskUnrealToken, normalizeUnrealToken, unrealBridgeAvailable, unrealPortProblem, unrealStatusKeyPaths, unrealTokenHint,
  UNREAL_BEACON_PORT, UNREAL_BRIDGE_DEFAULT_PORT, UNREAL_NATIVE, UNREAL_ROWS, UNREAL_STATUS_KEYS, UNREAL_TOKEN_ALPHABET,
} from './unrealProtocol';

const STATUS_FILE = resolve(process.cwd(), '..', 'scripts', 'tests', 'unreal_bridge_status.json');

describe('the bridge token [0.41.0]', () => {
  it('normalises as the native host does: upper case, no - space _, O is 0, I and L are 1', () => {
    expect(normalizeUnrealToken('7k3q 9xwm_2pda-h4tn-zb8r')).toBe('7K3Q9XWM2PDAH4TNZB8R');
    expect(normalizeUnrealToken('TEST-2345-6789-ABCD-EFGH')).toBe('TEST23456789ABCDEFGH');
    expect(normalizeUnrealToken('o0Oo-iIlL-1111-0000-ZZZZ')).toBe(normalizeUnrealToken('0000-1111-1111-0000-ZZZZ'));
    expect(normalizeUnrealToken('7K3Q9XWM2PDAH4TNZB8R')).toBe('7K3Q9XWM2PDAH4TNZB8R');
  });

  it('is exactly 20 characters of Crockford base 32', () => {
    expect(UNREAL_TOKEN_ALPHABET).toHaveLength(32);
    expect(isUnrealToken('7K3Q9XWM2PDAH4TNZB8R')).toBe(true);
    expect(isUnrealToken(normalizeUnrealToken('test-2345-6789-abcd-efgh'))).toBe(true);
    expect(isUnrealToken('7K3Q9XWM2PDAH4TNZB8')).toBe(false);              // 19
    expect(isUnrealToken('7K3Q9XWM2PDAH4TNZB8RX')).toBe(false);            // 21
    expect(isUnrealToken('7K3Q9XWM2PDAH4TNZB8U')).toBe(false);             // U is not in it
    expect(isUnrealToken('7K3Q-9XWM-2PDA-H4TN-ZB8R')).toBe(false);         // formatted, not normalised
    for (const c of UNREAL_TOKEN_ALPHABET) expect(isUnrealToken(c.repeat(20))).toBe(true);
  });

  it('formats in five groups, masks all but the last, hints with the last four', () => {
    const f = formatUnrealToken('7K3Q9XWM2PDAH4TNZB8R');
    expect(f).toBe('7K3Q-9XWM-2PDA-H4TN-ZB8R');
    expect(f).toMatch(/^[0-9A-HJKMNP-TV-Z]{4}(-[0-9A-HJKMNP-TV-Z]{4}){4}$/);
    expect(maskUnrealToken(f)).toBe('••••-••••-••••-••••-ZB8R');
    expect(unrealTokenHint(f)).toBe('…ZB8R');
    expect(maskUnrealToken('')).toBe('');
    expect(unrealTokenHint('')).toBe('');
    expect(normalizeUnrealToken(formatUnrealToken(normalizeUnrealToken('7k3q-9xwm-2pda-h4tn-zb8r')))).toBe('7K3Q9XWM2PDAH4TNZB8R');
  });
});

describe('the bridge port [0.41.0]', () => {
  it('refuses every port StruKture or the show computer uses, and says whose it is', () => {
    const rows: [number, string][] = [
      [80, 'a port is a whole number from 1024 to 65535'], [1023, 'a port is a whole number from 1024 to 65535'],
      [65536, 'a port is a whole number from 1024 to 65535'], [47930.5, 'a port is a whole number from 1024 to 65535'],
      [Number.NaN, 'a port is a whole number from 1024 to 65535'],
      [47410, 'the MCP server uses 47410 to 47419'], [47419, 'the MCP server uses 47410 to 47419'],
      [47420, 'the NETWORK VIEWER uses 47420 to 47429'], [47429, 'the NETWORK VIEWER uses 47420 to 47429'],
      // WEB REMOTE [0.44.0]
      [47440, 'the WEB REMOTE uses 47440 to 47449'], [47449, 'the WEB REMOTE uses 47440 to 47449'], [47439, ''], [47450, ''],
      [47910, 'the NOTCH BRIDGE uses 47910'],
      [47939, "the bridge's beacon uses 47939"],
      [47940, 'the TouchDesigner link uses 47940'],
      [8000, "Unreal Editor's own MCP server uses 8000"],
      [30010, "Unreal's Remote Control uses 30010 and 30020"], [30020, "Unreal's Remote Control uses 30010 and 30020"],
      [41000, 'nDisplay uses 41000 to 41003'], [41003, 'nDisplay uses 41000 to 41003'],
      [6454, 'Art-Net uses 6454'],
      [50000, 'DECK SYNC (Pro DJ Link) uses 50000 to 50002 and 12523'], [50002, 'DECK SYNC (Pro DJ Link) uses 50000 to 50002 and 12523'],
      [12523, 'DECK SYNC (Pro DJ Link) uses 50000 to 50002 and 12523'],
      [51337, 'StageLinQ uses 51337'],
      [8722, "AudioSlice's API uses 8722"],
      // BACKUP STRUKTURE [0.43.0]: its TCP port and the heartbeat's UDP port
      [47950, 'the BACKUP uses 47950 and 47959'], [47959, 'the BACKUP uses 47950 and 47959'],
      // SHOTZ BRIDGE [0.51.0]: its TCP port and the one kept for its beacon
      [47970, 'the SHOTZ BRIDGE uses 47970 (47979 is kept for it)'], [47979, 'the SHOTZ BRIDGE uses 47970 (47979 is kept for it)'],
      [47930, ''], [50010, ''], [1024, ''], [65535, ''], [47409, ''], [47430, ''], [41004, ''], [30011, ''], [47949, ''], [47951, ''], [47960, ''],
    ];
    for (const [port, text] of rows) expect([port, unrealPortProblem(port)]).toEqual([port, text]);
    expect(unrealPortProblem(UNREAL_BRIDGE_DEFAULT_PORT)).toBe('');
    expect(unrealPortProblem(UNREAL_BEACON_PORT)).not.toBe('');
  });
});

describe('the page and the native host [0.41.0]', () => {
  afterEach(() => { delete (window as { __JUCE__?: unknown }).__JUCE__; });

  it('lists the sixteen native functions once each, and the five rows', () => {
    expect(UNREAL_NATIVE).toHaveLength(16);
    expect(new Set(UNREAL_NATIVE).size).toBe(16);
    expect(UNREAL_NATIVE.every((n) => n.startsWith('unrealBridge'))).toBe(true);
    expect([...UNREAL_ROWS]).toEqual(['connection', 'live', 'bindings', 'create', 'bake']);
  });

  it('says why the bridge is out of reach: a browser page, then an older host', () => {
    expect(unrealBridgeAvailable()).toEqual({ ok: false, reason: 'The UNREAL BRIDGE runs in the StruKture desktop app.' });
    (window as { __JUCE__?: unknown }).__JUCE__ = { backend: { emitEvent() {}, addEventListener() {} }, initialisationData: { __juce__functions: ['mcpStatus'] } };
    expect(unrealBridgeAvailable()).toEqual({ ok: false, reason: 'This StruKture host has no UNREAL BRIDGE — it is an older build; update StruKture.' });
    (window as { __JUCE__?: unknown }).__JUCE__ = { backend: { emitEvent() {}, addEventListener() {} }, initialisationData: { __juce__functions: [...UNREAL_NATIVE] } };
    expect(unrealBridgeAvailable()).toEqual({ ok: true, reason: '' });
  });

  it('names every status key once, and reads key paths as it spells them', () => {
    expect(new Set(UNREAL_STATUS_KEYS).size).toBe(UNREAL_STATUS_KEYS.length);
    expect(unrealStatusKeyPaths({ a: 1, b: { c: [1, 2], d: [{ e: 1 }, { e: 2, f: null }] }, g: [] })).toEqual(['a', 'b', 'b.c', 'b.d', 'b.d[].e', 'b.d[].f', 'g']);
  });

  it('has every key of the golden status, and the golden status every key it names', () => {
    expect(existsSync(STATUS_FILE), STATUS_FILE).toBe(true);
    const golden = JSON.parse(readFileSync(STATUS_FILE, 'utf8')) as unknown;
    const paths = unrealStatusKeyPaths(golden);
    const missing = UNREAL_STATUS_KEYS.filter((k) => !paths.includes(k));
    const extra = paths.filter((k) => !UNREAL_STATUS_KEYS.includes(k));
    expect({ missing, extra }).toEqual({ missing: [], extra: [] });
    // the formatted token is for the page alone: the golden status carries one of the right shape
    const st = golden as { token: string; tokenId: string };
    expect(st.token).toMatch(/^[0-9A-HJKMNP-TV-Z]{4}(-[0-9A-HJKMNP-TV-Z]{4}){4}$/);
    expect(st.tokenId).toMatch(/^[0-9a-f]{8}$/);
  });
});
