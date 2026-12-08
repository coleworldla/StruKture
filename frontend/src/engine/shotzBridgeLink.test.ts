import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { refreshShotzStatus, resetShotzLinkForTest, startShotzBridge, shotzPortsInUse, useShotzLink } from './shotzBridgeLink';
import { bootShotzBridge, setShotzBridgeNet, setShotzBridgeOn } from './shotzBridgeStore';
import { setShotzBridgePrefs, setUnrealBridgePrefs, usePrefs } from '@/persist/prefs';
import { clearLog, logEntries } from '@/log/log';
import type { ShotzBridgeStatus } from './shotzBridgeProtocol';

/**
 * 0.51.0 the SHOTZ link: the host's events in the LOG once each, the events lost while hidden said once, the page's own
 * warning when SHOTZ sends status while no SHOTZ plugin is on (once a run), a start that can clear by itself tried again
 * every 5 s while the switch is on (the native side never retries), the ports in use handed to the start.
 */
function status(over: Partial<ShotzBridgeStatus> = {}): ShotzBridgeStatus {
  return {
    running: false, port: 47970, interface: '127.0.0.1', interfaceName: '', interfaceKind: '', interfaceCategory: '', adapterDown: false, allowRouted: false,
    listening: [], addresses: [], host: 'FOH-A', error: '', errorCode: '', session: '', tokenTail: 'EFGH', tokenId: 'ac9544bf', tokenFiles: [], tokenError: '',
    computerId: '3f1c9a2e7b5d4c60', project: '',
    role: { role: 'off', from: 'off', epoch: 0, claimsTerm: true, held: false, serves: 'transport', cause: 'start', designation: null },
    transport: { seq: 0, state: 'paused', playing: false, positionSec: 0, song: null, sha256: null, incoming: null, failed: false, pushAgoSec: null, lagMs: null, outputLatencyMs: null, clockSkew: 0, pushesDropped: 0, pushGaps: 0, stale: false },
    show: { rev: 1, bytes: 100, error: '' }, plugin: { present: false, on: false }, connections: [], pending: 0, feeder: null, lastRefused: null,
    statusIn: { lines: 0, msgs: 0, dropped: 0, notFeeder: 0, bad: 0, overCap: 0 }, events: [], eventSeq: 0, eventsDropped: 0, counters: {},
    ...over,
  };
}

let calls: [string, unknown[]][] = [];
let st = status();
let failStart: { code: string; text: string } | null = null;
let eventSeq = 0;
let ring: { seq: number; level: string; text: string }[] = [];
function event(level: string, text: string): void { ring.push({ seq: ++eventSeq, level, text }); }
function host(): void {
  const answer = (since = 0) => ({ ...st, events: ring.filter((e) => e.seq > since), eventSeq });
  window.__JUCE__ = { backend: {
    emitEvent: vi.fn(), addEventListener: vi.fn(),
    invoke: (name: string, args: unknown[]) => {
      calls.push([name, args]);
      if (name === 'shotzBridgeStart') {
        if (failStart) { event('error', failStart.text); st = status({ running: false, error: failStart.text, errorCode: failStart.code }); }
        else { event('info', 'SHOTZ BRIDGE on — this computer only (127.0.0.1:47970)'); st = status({ running: true, session: '5f2c9a1e', listening: ['127.0.0.1:47970'] }); }
        return answer(0);
      }
      if (name === 'shotzBridgeStop') { event('info', 'SHOTZ BRIDGE off'); st = status(); return answer(0); }
      if (name === 'shotzBridgeStatus') return answer(Number(args[0]) || 0);
      if (name === 'unrealBridgeInterfaces') return [];
      return true;
    },
  } } as unknown as typeof window.__JUCE__;
}
const named = (n: string) => calls.filter((c) => c[0] === n);
const shotzLines = () => logEntries().filter((e) => e.src === 'shotz').map((e) => e.msg);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] });
  calls = []; st = status(); failStart = null; eventSeq = 0; ring = [];
  resetShotzLinkForTest();
  setShotzBridgePrefs({ on: false, port: 47970, iface: '127.0.0.1', ifaceName: '', allowRouted: false });
  clearLog();
  host();
});
afterEach(() => {
  resetShotzLinkForTest();
  setShotzBridgePrefs({ on: false, port: 47970, iface: '127.0.0.1', ifaceName: '', allowRouted: false });
  vi.useRealTimers();
  delete window.__JUCE__;
});

describe('the SHOTZ link [0.51.0]', () => {
  it('the switch starts the bridge with the prefs and the ports in use; every host event is one LOG line, once', async () => {
    await setShotzBridgeOn(true);
    expect(usePrefs.getState().shotzBridge.on).toBe(true);
    const cfg = named('shotzBridgeStart')[0][1][0] as { port: number; interface: string; allowRouted: boolean; inUse: { port: number; owner: string }[] };
    expect(cfg).toMatchObject({ port: 47970, interface: '127.0.0.1', allowRouted: false });
    expect(cfg.inUse.map((u) => u.owner)).toEqual(expect.arrayContaining([expect.stringMatching(/^the UNREAL BRIDGE is set to /), expect.stringMatching(/^OSC INCOMING is set to /), expect.stringMatching(/^the MCP server is set to /), expect.stringMatching(/^the NETWORK VIEWER is set to /)]));
    event('info', 'SHOTZ BRIDGE — "FOH-SHOTZ" (127.0.0.1) paired · SHOTZ 0.11.0 · feeds the SHOTZ plugin');
    await vi.advanceTimersByTimeAsync(600);
    await vi.advanceTimersByTimeAsync(600);
    expect(shotzLines()).toEqual(['SHOTZ BRIDGE on — this computer only (127.0.0.1:47970)', 'SHOTZ BRIDGE — "FOH-SHOTZ" (127.0.0.1) paired · SHOTZ 0.11.0 · feeds the SHOTZ plugin']);
    expect(useShotzLink.getState().status?.running).toBe(true);
    await setShotzBridgeOn(false);
    expect(shotzLines().at(-1)).toBe('SHOTZ BRIDGE off');
    expect(usePrefs.getState().shotzBridge.on).toBe(false);
  });

  it('events lost while the window was hidden are said once', async () => {
    await setShotzBridgeOn(true);
    st = { ...st, eventsDropped: 3 };
    await refreshShotzStatus();
    await refreshShotzStatus();
    expect(shotzLines().filter((l) => l.includes('were not kept'))).toEqual(['3 SHOTZ BRIDGE events happened while the window was hidden and were not kept — Settings › SHOTZ BRIDGE shows the state now']);
  });

  it('SHOTZ sends status while no SHOTZ plugin is on: the page warns once a run', async () => {
    await setShotzBridgeOn(true);
    st = { ...st, statusIn: { ...st.statusIn, lines: 4, msgs: 12 } };
    await refreshShotzStatus();
    st = { ...st, statusIn: { ...st.statusIn, lines: 40, msgs: 120 } };
    await refreshShotzStatus();
    expect(shotzLines().filter((l) => l.includes('no SHOTZ plugin is on'))).toEqual(['SHOTZ BRIDGE — SHOTZ sends status but no SHOTZ plugin is on: its cuts reach no lane']);
  });

  it('[0.52.1] lines counted earlier, no SHOTZ sending now: no warning when the plugin goes off; the next line that arrives warns', async () => {
    st = { ...st, statusIn: { ...st.statusIn, lines: 177, msgs: 1122 }, plugin: { present: true, on: true } };
    await setShotzBridgeOn(true);                                         // a page that reloads mid-run sees old counts
    await refreshShotzStatus();
    st = { ...st, plugin: { present: true, on: false } };                 // the plugin switched off after SHOTZ left
    await refreshShotzStatus();
    await refreshShotzStatus();
    expect(shotzLines().filter((l) => l.includes('no SHOTZ plugin is on'))).toEqual([]);
    st = { ...st, statusIn: { ...st.statusIn, lines: 179, msgs: 1134 } };  // a SHOTZ sends again
    await refreshShotzStatus();
    expect(shotzLines().filter((l) => l.includes('no SHOTZ plugin is on'))).toEqual(['SHOTZ BRIDGE — SHOTZ sends status but no SHOTZ plugin is on: its cuts reach no lane']);
  });

  it('a start the port blocks is tried again every 5 s while the switch is on, its failure one LOG line ×N; off stops the tries', async () => {
    failStart = { code: 'port-in-use', text: 'SHOTZ BRIDGE could not start — port 47970 is already in use on this computer (another StruKture, or another program). Choose another port in Settings › SHOTZ BRIDGE and type the same one in SHOTZ.' };
    await setShotzBridgeOn(true);
    expect(named('shotzBridgeStart')).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(5100);
    expect(named('shotzBridgeStart')).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(5100);
    expect(named('shotzBridgeStart')).toHaveLength(3);
    expect(logEntries().filter((e) => e.src === 'shotz' && e.msg.startsWith('SHOTZ BRIDGE could not start'))).toHaveLength(1);
    failStart = null;
    await vi.advanceTimersByTimeAsync(5100);
    expect(useShotzLink.getState().status?.running).toBe(true);
    const n = named('shotzBridgeStart').length;
    await vi.advanceTimersByTimeAsync(11000);
    expect(named('shotzBridgeStart')).toHaveLength(n);                    // listening: no more tries
    failStart = { code: 'port-in-use', text: 'x' };
    await setShotzBridgeOn(false);
    await vi.advanceTimersByTimeAsync(11000);
    expect(named('shotzBridgeStart')).toHaveLength(n);
  });

  it('a port the rest of StruKture is set to is refused before anything is saved', async () => {
    setUnrealBridgePrefs({ port: 47931 });
    expect(shotzPortsInUse().some((u) => u.port === 47931)).toBe(true);
    await setShotzBridgeNet({ port: 47931 });
    expect(usePrefs.getState().shotzBridge.port).toBe(47970);
    expect(shotzLines().at(-1)).toBe('Settings › SHOTZ BRIDGE — port 47931 not taken: the UNREAL BRIDGE is set to 47931');
    await setShotzBridgeNet({ port: 47930 });
    expect(shotzLines().at(-1)).toBe('Settings › SHOTZ BRIDGE — port 47930 not taken: the UNREAL BRIDGE uses 47930 and 47939');
    await setShotzBridgeNet({ port: 47972 });
    expect(usePrefs.getState().shotzBridge.port).toBe(47972);
    setUnrealBridgePrefs({ port: 47930 });
  });

  it('boot: the status read, the bridge started only when the switch is on', async () => {
    bootShotzBridge();
    await vi.advanceTimersByTimeAsync(0);
    expect(named('shotzBridgeStart')).toHaveLength(0);
    setShotzBridgePrefs({ on: true });
    bootShotzBridge();
    await vi.advanceTimersByTimeAsync(0);
    expect(named('shotzBridgeStart')).toHaveLength(1);
    await startShotzBridge();
    expect(named('shotzBridgeStart')).toHaveLength(2);
  });
});
