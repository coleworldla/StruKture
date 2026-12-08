/**
 * The StruKture Link node as Notch runs it — notch/StruKture Link.js (the loader saved in the user's project) and
 * notch/link_core.js (the code StruKture serves) — on a simulated Notch: Timers that run while playback is paused,
 * Update() only while it plays, a blocking HTTPGet, SetPausePlayback, JumpGlobalTime. What Cole needs on the night:
 * TEST LIVE switched on before play (Notch opened paused, never played) starts Notch when StruKture plays; TEST LIVE
 * off lets Notch go; and a StruKture that is not there never stalls a paused Notch for more than a few reads.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const NOTCH = resolve(process.cwd(), '..', 'notch');
const LOADER = readFileSync(resolve(NOTCH, 'StruKture Link.js'), 'utf8');
const CORE = readFileSync(resolve(NOTCH, 'link_core.js'), 'utf8');

type G = Record<string, unknown>;
const g = globalThis as unknown as G;
const NAMES = ['Log', 'HTTPGet', 'NFetch', 'Timer', 'CancelTimer', 'SetPausePlayback', 'JumpGlobalTime', 'GetNotchVersion', 'UpdateContext', 'STKLink', '__stk', 'STK_BRIDGE', 'Init', 'Update', '__stkIdle', '__stkLoad', '__stkRun', '__stkNote'];

interface Transport { live?: boolean; playing: boolean; positionSec: number; wallSec?: number }
let transport: Transport;
let serving: 'yes' | 'refused' | 'no-code';
let gets: string[], pauses: boolean[], jumps: number[], logs: string[], envelopes: [string, number][];
let timers: Record<string, () => void>;

function installNotch(): void {
  gets = []; pauses = []; jumps = []; logs = []; envelopes = []; timers = {};
  g.Log = (m: string) => { logs.push(m); };
  g.HTTPGet = (url: string) => {
    gets.push(url.replace('http://127.0.0.1:47910', ''));
    if (serving === 'refused') throw new Error('connection refused');      // two seconds in the real thing
    if (url.endsWith('/notch/link.js')) return serving === 'no-code' ? '{"error":"no code yet"}' : CORE;
    return JSON.stringify({ ...transport, wallSec: Date.now() / 1000 });
  };
  g.NFetch = () => undefined;                                             // answers only on frames: not in these tests
  g.Timer = (_s: number, cb: () => void, name: string) => { timers[name] = cb; };
  g.CancelTimer = (name: string) => { delete timers[name]; };
  g.SetPausePlayback = (p: boolean) => { pauses.push(p); };
  g.JumpGlobalTime = (t: number) => { jumps.push(t); };
  g.GetNotchVersion = () => [1, 0, 2, 24];
  const node = { SetEnvelopeValue: (p: string, v: number) => { envelopes.push([p, v]); }, SetInt: () => undefined };
  g.UpdateContext = { Layer: { FindNode: () => node, GetEndTime: () => 600 * 6000, GetName: () => 'Comp' }, LocalTime: 0 };
  // the loader as Notch loads it: its top level, then Init()
  (0, eval)(LOADER);
  (g.Init as () => void)();
}
/** Advance the wall clock and let the Timers run (every 0.1 s, as the loader asks), Notch paused: no Update(). */
function pausedFor(seconds: number): void {
  for (let t = 0; t < seconds - 1e-9; t += 0.1) {
    vi.setSystemTime(Date.now() + 100);
    for (const cb of Object.values(timers)) cb();
  }
}

/** Notch playing: a frame (Update) every 1/30 s, the Timers every 0.1 s. */
function playingFor(seconds: number): void {
  for (let k = 0; k < Math.round(seconds * 30); k++) {
    vi.setSystemTime(Date.now() + 1000 / 30);
    (g.Update as () => void)();
    if (k % 3 === 0) for (const cb of Object.values(timers)) cb();
  }
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-10-06T23:30:00Z'));
  transport = { live: true, playing: false, positionSec: 42 };
  serving = 'yes';
});
afterEach(() => {
  for (const n of NAMES) delete g[n];
  vi.useRealTimers();
});

describe('the StruKture Link node on a paused Notch', () => {
  it('a project opened paused links, holds at StruKture’s playhead, and plays when StruKture plays', () => {
    installNotch();
    expect(Object.keys(timers)).toEqual(['StruKtureLinkIdle']);             // started in Init, before any frame
    pausedFor(0.3);
    expect(gets[0]).toBe('/notch/link.js');                                // the code, read without a frame
    expect((g.STKLink as { cfg: { external: boolean } }).cfg.external).toBe(true);
    expect(pauses).toEqual([true]);                                        // StruKture is paused: Notch holds ...
    expect(jumps[0]).toBeCloseTo(42, 6);                                   // ... at its playhead
    transport = { live: true, playing: false, positionSec: 30 };           // a seek while paused
    pausedFor(0.5);
    expect(jumps[jumps.length - 1]).toBeCloseTo(30, 6);
    transport = { live: true, playing: true, positionSec: 30.2 };          // play in StruKture
    pausedFor(0.3);
    expect(pauses).toEqual([true, false]);                                 // Notch plays ...
    expect(jumps[jumps.length - 1]).toBeGreaterThanOrEqual(30.2);
    playingFor(2);                                                         // ... and its frames run: no more nudges
    expect(pauses).toEqual([true, false]);
    expect(Object.keys(timers)).toEqual(['StruKtureLinkIdle']);            // the link's own Timer is not doubled
  });

  it('StruKture plays but Notch was paused in Builder: StruKture leads, pressing play at most once a second', () => {
    installNotch();
    transport = { live: true, playing: true, positionSec: 10 };
    pausedFor(0.3);
    expect(pauses).toEqual([false]);
    pausedFor(3);                                                          // Notch stays paused (its frames do not come)
    expect(pauses.length).toBeGreaterThanOrEqual(3);
    expect(pauses.length).toBeLessThanOrEqual(5);
    expect(pauses.every((p) => p === false)).toBe(true);
  });

  it('reads the playhead a few times a second while paused, not every Timer tick', () => {
    installNotch();
    pausedFor(5);
    const reads = gets.filter((u) => u === '/notch/transport').length;
    expect(reads).toBeGreaterThanOrEqual(15);
    expect(reads).toBeLessThanOrEqual(22);                                 // every 0.25 s
  });

  it('TEST LIVE off lets Notch go: no hold, no jumps, no lane applied, and slower reads', () => {
    installNotch();
    pausedFor(0.3);
    expect(pauses).toEqual([true]);
    transport = { live: false, playing: false, positionSec: 50 };
    const before = jumps.length;
    pausedFor(0.5);
    expect(jumps.length).toBe(before);
    expect(logs.some((l) => l.includes('TEST LIVE is off'))).toBe(true);
    const r0 = gets.length;
    pausedFor(5);
    expect(gets.length - r0).toBeLessThanOrEqual(6);                       // once a second while off
    // Notch plays on its own: a frame applies nothing
    (g.UpdateContext as { LocalTime: number }).LocalTime = 3;
    (g.Update as () => void)();
    expect(envelopes).toEqual([]);
    expect((g.STKLink as { state: { applied: number } }).state.applied).toBe(0);
    // TEST LIVE back on: the next reading takes Notch again
    transport = { live: true, playing: false, positionSec: 12 };
    vi.setSystemTime(Date.now() + 600);                                    // Notch's frames stopped again
    pausedFor(1.2);
    expect(pauses[pauses.length - 1]).toBe(true);
    expect(jumps[jumps.length - 1]).toBeCloseTo(12, 6);
  });
});

describe('StruKture not there', () => {
  it('the loader tries five times, waiting longer each time, then waits for Notch to play', () => {
    serving = 'refused';
    installNotch();
    pausedFor(120);
    expect(gets.length).toBe(5);                                           // 0, 2, 4, 8, 16 s apart: about 10 s blocked in all
    expect(logs).toContain('StruKture Link: waiting for StruKture (NOTCH BRIDGE) at http://127.0.0.1:47910');
  });

  it('a StruKture without the code yet is waited for the same way', () => {
    serving = 'no-code';
    installNotch();
    pausedFor(3);
    expect(gets.length).toBe(2);
    serving = 'yes';
    pausedFor(5);
    expect(g.STKLink).toBeDefined();
  });

  it('StruKture gone while Notch is held paused: a few reads, then quiet', () => {
    installNotch();
    pausedFor(0.3);
    serving = 'refused';
    const r0 = gets.length;
    pausedFor(120);
    expect(gets.length - r0).toBe(5);
    expect(logs.some((l) => l.includes('press play in Notch'))).toBe(true);
  });
});
