import { beforeEach, describe, expect, it, vi } from 'vitest';
import { handleMcpRequest, resetFollowReads } from './mcp';
import { resetTcHealthForTest, useTcHealth, type TcOutHealth, type TcOutId } from './tcHealth';
import type { TcDotState } from './showChecks/types';
import { useApp } from '@/store/app';
import { usePrefs } from '@/persist/prefs';
import { useSettings } from '@/settings/settings';
import { clearLog, log, logEntries } from '@/log/log';
import { hasPanel } from '@/dock/tree';

/** 0.40.0 TIMECODE OUT dots over MCP: get_timecode_health reads what the dots show; timecode_out carries them too. */
const call = async (name: string, args: Record<string, unknown> = {}) => {
  const r = (await handleMcpRequest('tools/call', { name, arguments: args })) as { content: { text: string }[]; isError: boolean };
  return { isError: r.isError, value: r.isError ? r.content[0].text : JSON.parse(r.content[0].text) };
};
const mcpLines = () => logEntries().filter((e) => e.src === 'mcp');
const isOpen = (key: Parameters<typeof hasPanel>[1]) => { const d = useApp.getState().dock; return !!d.floats[key] || hasPanel(d.layout, key); };

const NAMES: Record<TcOutId, TcOutHealth['name']> = { ltc: 'LTC', mtc: 'MTC', artnet: 'ART-NET' };
function output(id: TcOutId, sync: [TcDotState, string], speed: [TcDotState, string], over: Partial<TcOutHealth> = {}): TcOutHealth {
  return {
    id, name: NAMES[id], hidden: false, on: sync[0] !== 'off', clock: id === 'ltc' ? 'page' : 'generator',
    sync: { state: sync[0], label: sync[1], help: `${NAMES[id]} reads ${sync[1]}. It sees StruKture's side only.`, errMs: sync[0] === 'ok' ? 12.4 : null, since: performance.now() - 2500, rttMs: 8, measured: 'model' },
    speed: { state: speed[0], label: speed[1], help: `${NAMES[id]} speed ${speed[1]}.`, rate: 1.02 },
    realigns: [performance.now() - 1000], reseeks: [], reason: '', lastRealign: 're-aligned', ...over,
  };
}
/** the dots as a sampler just wrote them */
function fresh(native: boolean, outs: Partial<Record<TcOutId, TcOutHealth>> = {}): void {
  useTcHealth.setState({
    outputs: { ltc: output('ltc', ['ok', 'in step'], ['bad', '×1.02']), mtc: output('mtc', ['steps', 'steps every 2 s'], ['bad', '×1.02']), artnet: output('artnet', ['off', 'off'], ['off', 'off']), ...outs },
    sampledAt: performance.now(), rev: 5, info: { native, playing: true, rate: 1.02, fps: '25', hold: true, gen: 0 },
  });
}

beforeEach(() => {
  resetTcHealthForTest();
  resetFollowReads();
  useApp.setState({ songs: [], activeSong: 0 });
  useApp.getState().choosePreset('STUDIO');
  usePrefs.setState({ mcpDev: false, mcpFollow: false });
});

describe('get_timecode_health', () => {
  it('returns the dots as the store has them, with the 40 ms threshold', async () => {
    fresh(true);
    const r = await call('get_timecode_health');
    expect(r.isError).toBe(false);
    expect(r.value).toMatchObject({ playing: true, rate: 1.02, fps: '25', hold: true, generatorEngine: 'ENG 1', thresholdMs: 40 });
    expect(r.value.outputs.map((o: { output: string }) => o.output)).toEqual(['LTC', 'MTC', 'ART-NET']);
    expect(r.value.outputs[0]).toMatchObject({ on: true, clock: 'page', measured: 'model', inSync: { state: 'ok', label: 'in step', detail: 'LTC reads in step. It sees StruKture\'s side only.', errMs: 12 }, speed: { state: 'bad', label: '×1.02', rate: 1.02 }, realignsLastMinute: 1, reseeksLastMinute: 0 });
    expect(r.value.outputs[0].inSync.forSec).toBeGreaterThanOrEqual(2.5);
    expect(r.value.outputs[1].inSync).toMatchObject({ state: 'steps', label: 'steps every 2 s' });
    expect(r.value).not.toHaveProperty('note');
    expect(r.value.hint).toContain('timecode_out');
  });

  it('is a read: polled three times it is one LOG line, even with a line logged between', async () => {
    fresh(true);
    clearLog();                                                         // (the earlier test's read counts on its own line)
    await call('get_timecode_health');
    log('info', 'test', 'a line between');
    for (let k = 0; k < 2; k++) await call('get_timecode_health');
    expect(mcpLines()).toHaveLength(1);
    expect(mcpLines()[0].msg).toMatch(/^get_timecode_health · \d+ ms ×3$/);
  });

  it('FOLLOW THE MODEL: the first read opens TIMECODE (never the LOG), a later one leaves the workspace as it is', async () => {
    fresh(true);
    usePrefs.setState({ mcpFollow: true });
    expect(isOpen('timecode')).toBe(false);
    await call('get_timecode_health');
    await vi.waitFor(() => expect(isOpen('timecode')).toBe(true));
    expect(isOpen('log')).toBe(false);
    const dock = useApp.getState().dock;
    await call('get_timecode_health');
    await new Promise((r) => setTimeout(r, 20));
    expect(useApp.getState().dock).toBe(dock);
  });

  it('refuses any argument', async () => {
    const r = await call('get_timecode_health', { x: 1 });
    expect(r).toMatchObject({ isError: true });
    expect(r.value).toContain('unknown argument: x');
  });

  it('in the browser: MTC and ART-NET are left out, and a note says why', async () => {
    fresh(false, { mtc: output('mtc', ['off', 'off'], ['off', 'off'], { hidden: true }), artnet: output('artnet', ['off', 'off'], ['off', 'off'], { hidden: true }) });
    const r = await call('get_timecode_health');
    expect(r.value.outputs.map((o: { output: string }) => o.output)).toEqual(['LTC']);
    expect(r.value.note).toBe('MTC and Art-Net timecode go out from the StruKture desktop app only');
  });
});

describe('timecode_out', () => {
  it('carries each output\'s dots as health', async () => {
    fresh(true);
    const r = await call('timecode_out');
    expect(r.isError).toBe(false);
    expect(Array.isArray(r.value.health)).toBe(true);
    expect(r.value.health.map((o: { output: string; inSync: { state: string } }) => `${o.output}:${o.inSync.state}`)).toEqual(['LTC:ok', 'MTC:steps', 'ART-NET:off']);
  });

  it('with no arguments it is a read [0.41.0]: one ×N line, TIMECODE opened by the first only; with arguments a write that opens it', async () => {
    fresh(true);
    clearLog();
    usePrefs.setState({ mcpFollow: true });
    for (let k = 0; k < 3; k++) await call('timecode_out');
    await vi.waitFor(() => expect(isOpen('timecode')).toBe(true));
    expect(mcpLines()).toHaveLength(1);
    expect(mcpLines()[0].msg).toMatch(/^timecode_out · \d+ ms ×3$/);
    expect(isOpen('log')).toBe(false);
    // closed by the operator: polling it leaves it closed
    useApp.getState().closePanel('timecode');
    for (let k = 0; k < 3; k++) await call('timecode_out', { quiet: false });
    await new Promise((r) => setTimeout(r, 20));
    expect(isOpen('timecode')).toBe(false);
    // a change is a write: its own line, TIMECODE and the LOG brought into view
    const hold = useSettings.getState().set.tcHold !== false;
    await call('timecode_out', { hold: !hold });
    await vi.waitFor(() => expect(isOpen('timecode')).toBe(true));
    expect(isOpen('log')).toBe(true);
    expect(mcpLines()).toHaveLength(2);
    await call('timecode_out', { hold });
  });

  it('says the frame rate as an exact fraction and whether it drops frames [0.41.0]', async () => {
    fresh(true);
    const was = useSettings.getState().set.fps;
    const table: [string, [number, number], boolean][] = [['23.976', [24000, 1001], false], ['24', [24, 1], false], ['25', [25, 1], false], ['29.97 NDF', [30000, 1001], false], ['29.97 DF', [30000, 1001], true], ['30', [30, 1], false]];
    try {
      for (const [fps, fpsRational, df] of table) expect((await call('timecode_out', { fps })).value).toMatchObject({ fps, fpsRational, df });
    } finally { await call('timecode_out', { fps: was }); }
  });
});
