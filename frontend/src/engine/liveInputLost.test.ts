/**
 * LIVE ANALYSIS in the desktop app reads the capture's last snapshot [0.64.0]: with the input gone (the interface pulled,
 * the capture stopped, nothing for a second) its bands read 0 — they held the last sound, and ROUTING streamed it — one
 * LOG warning says so, and it goes on by itself when the input is back.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { liveBandLevel01, livePushFrame, liveStatus, startLive, stopLive, useLive } from './live';
import { useRealtime } from './realtime';
import { routeVal, routingStreaming } from './routing';
import { E } from './state';
import { clearLog, logEntries } from '@/log/log';
import { perfClock } from '@/test/gateTestKit';

const snap = (level: number, active = true) => ({ active, deviceName: 'Stage Input', captureBackend: 'wasapi', values: {}, spectrum: new Array(64).fill(level) });
vi.mock('@/bridge/juce', async (orig) => ({ ...(await orig<typeof import('@/bridge/juce')>()), isNative: () => true, onNativeEvent: () => () => undefined,
  invoke: async (name: string) => (name === 'startRealtimeAudio' ? { ok: true, snapshot: { active: true, deviceName: 'Stage Input', captureBackend: 'wasapi', values: {}, spectrum: new Array(64).fill(0.9) } } : { ok: true }) }));

let perf: ReturnType<typeof perfClock>;
const band = () => E.bands[0];
const warnings = () => logEntries().filter((e) => e.src === 'live' && e.level === 'warn').map((e) => e.msg);
/** a second of frames; `feed`: a snapshot every other one, as the host sends them */
function run(sec: number, feed?: () => unknown): void {
  for (let i = 0; i < sec * 60; i++) { perf.step(1000 / 60); if (feed && i % 2 === 0) useRealtime.setState({ snapshot: feed() as never }); livePushFrame(performance.now()); }
}
beforeEach(async () => { perf = perfClock(1000); clearLog(); await startLive(); run(0.5, () => snap(0.9)); });
afterEach(async () => { await stopLive(); useRealtime.setState({ snapshot: null, capturing: false }); perf.restore(); });

describe('LIVE ANALYSIS without its input', () => {
  it.each([
    ['the capture stops', () => useRealtime.setState({ snapshot: snap(0.9, false) as never })],
    ['the capture is gone', () => useRealtime.setState({ snapshot: null })],
    ['no snapshot comes any more', () => undefined],
  ])('%s: the bands go to 0, one warning — and the input back brings them back', (_, lose) => {
    expect(liveBandLevel01(band())).toBeCloseTo(0.9, 5);
    expect(routeVal(`an:${band().id}`, 0, 0)).toBeGreaterThan(0.5);
    lose();
    run(5);
    expect(useLive.getState().running).toBe(true);
    expect(routingStreaming(false)).toBe(true);                    // its routes get the 0, not nothing
    expect(liveBandLevel01(band())).toBeCloseTo(0, 5);
    expect(routeVal(`an:${band().id}`, 0, 0)).toBe(0);
    expect(warnings()).toHaveLength(1);
    expect(warnings()[0]).toMatch(/^no input/);
    expect(liveStatus().text).toMatch(/^NO INPUT/);
    run(0.5, () => snap(0.8));
    expect(liveBandLevel01(band())).toBeCloseTo(0.8, 5);
    expect(liveStatus().text).toMatch(/^LIVE/);
    expect(warnings()).toHaveLength(1);
  });

  it('a change of input (no capture for a moment) is no warning', () => {
    useRealtime.setState({ snapshot: snap(0.9, false) as never });
    run(0.4);
    run(1, () => snap(0.7));
    expect(warnings()).toEqual([]);
  });
});
