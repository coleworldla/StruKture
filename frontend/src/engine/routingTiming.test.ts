import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { E, setActiveSong, songDataFor } from './state';
import { collectOutputs, frameIndex, routeRateTick, routingTick, setDestTiming, setMappings, stampPackets, stopRateTimer, TIME_ADDRESS, type Mapping, type OscPacket } from './routing';
import { secondsToBeat } from './tempoMap';
import { useApp } from '@/store/app';
import { useSettings, destRateHz } from '@/settings/settings';
import { useTransport } from './clock';
import { logEntries } from '@/log/log';
import { handleMcpRequest } from './mcp';
import { machineWindow, resetMachineHealthForTest } from './machineHealth';
import type { Analysis } from './analysis';

/**
 * Timing in the live OSC stream (0.31.0, the POPtober TouchDesigner findings, item 1): a TIME destination gets each send
 * as ONE bundle that starts with /strukture/time (the song time the values are for, beat, bar, playing, tick, heard),
 * and a destination can have its own RATE up to 120 Hz on a timer of its own. Destinations with neither send as before.
 */
const sent = vi.hoisted(() => ({ batches: [] as OscPacket[][] }));
vi.mock('@/bridge/juce', async (importOriginal) => {
  const m = await importOriginal<typeof import('@/bridge/juce')>();
  return { ...m, isNative: () => true, invoke: async (name: string, args: unknown[]) => { if (name === 'oscBatch') sent.batches.push(args[0] as OscPacket[]); return { ok: true }; } };
});

function analysis(): Analysis {
  const c = new Float32Array(600).fill(0.5);
  return { dur: 20, sr: 44100, bpm: 120, beatDur: 0.5, totalBeats: 40, beats: Array.from({ length: 40 }, (_, i) => i / 2), downbeats: Array.from({ length: 10 }, (_, i) => i * 2),
    C: { full: c, low: c, bass: c, mid: c, high: c, pitch: c, energy: c, brightness: c, vocal: c, density: c }, flux: c, wpk: c, pitchData: c,
    events: { KICK: [], SNARE: [], HAT: [] }, allEvents: [], sections: [], bassNotes: [] } as unknown as Analysis;
}
const route = (id: string, target: string, o: Partial<Mapping> = {}): Mapping => ({ id, src: 'AN·ENERGY', curve: 'energy', color: '#fff', target, addr: `/strukture/x/${id}`, kind: 'OSC', on: true, songId: null, ...o });
const call = async (name: string, args: Record<string, unknown> = {}) => {
  const r = (await handleMcpRequest('tools/call', { name, arguments: args })) as { content: { text: string }[]; isError: boolean };
  return { isError: r.isError, value: r.isError ? r.content[0].text : JSON.parse(r.content[0].text) };
};

const settings0 = useSettings.getState().set;
beforeEach(() => {
  sent.batches.length = 0;
  useApp.setState({ songs: [], activeSong: 0 });
  useSettings.setState({ set: { ...settings0, oscMs: 66, natOsc: false, mirrorOn: false, dests: [{ on: true, name: 'TouchDesigner', host: '127.0.0.1', port: '9000' }, { on: true, name: 'Resolume Arena', host: '127.0.0.1', port: '7000' }] } });
  const i = useApp.getState().addSong({ name: 'Song', dur: 20, bpm: 120, nEv: 0, source: '' });
  const song = useApp.getState().songs[i];
  songDataFor(song.id).analysis = analysis();
  setActiveSong(song.id);
  setMappings([route('td1', 'TouchDesigner'), route('td2', 'TouchDesigner', { curve: 'phase:bar', src: 'PHASE·BAR', argType: 'i' }), route('res', 'Resolume Arena')]);
  useTransport.setState({ playing: false });
  routingTick(0, false);                                                                              // the stream is stopped: the next play starts one
  sent.batches.length = 0;
});
afterEach(() => { stopRateTimer(); useTransport.setState({ playing: false }); });

describe('/strukture/time and bundles [0.31.0]', () => {
  it('a TIME destination\'s packets become one bundle that starts with the stamp; the others stay separate messages', () => {
    const t = 6.25;
    const r = collectOutputs(t, frameIndex(t), { natOsc: false, blackout: false });
    expect(r.dests).toEqual(['TouchDesigner', 'TouchDesigner', 'Resolume Arena']);
    const td = useSettings.getState().set.dests[0];
    const a = stampPackets(r.packets, r.dests, r.provenance, [td], { t, playing: true, heard: t - 0.052 });
    expect(a.packets.map((p) => p.address)).toEqual(['/strukture/x/res', TIME_ADDRESS, '/strukture/x/td1', '/strukture/x/td2']);
    expect(a.packets[0].bundle).toBeUndefined();                                                         // Resolume: as before
    const id = a.packets[1].bundle!;
    expect(id).toBeGreaterThan(0);
    expect(a.packets.slice(1).every((p) => p.bundle === id && p.host === '127.0.0.1' && p.port === 9000)).toBe(true);
    expect(a.provenance).toHaveLength(a.packets.length);
    const [tt, beat, bar, playing, tick, heard] = a.packets[1].args;
    expect(tt).toEqual({ f: t });                                                                        // the time the values were sampled at
    expect(beat).toEqual({ f: secondsToBeat(E.A!, t) });                                                 // the lane beat (12.5 at 120 BPM)
    expect(bar).toEqual({ f: 12.5 / 4 });                                                                // bar 3, an eighth in
    expect(playing).toEqual({ i: 1 }); expect(heard).toEqual({ f: t - 0.052 });
    // the tick counts each bundle to that destination; a new bundle id each time
    const b = stampPackets(r.packets, r.dests, r.provenance, [td], { t, playing: true, heard: t });
    expect((b.packets[1].args[4] as { i: number }).i).toBe((tick as { i: number }).i + 1);
    expect(b.packets[1].bundle).not.toBe(id);
  });

  it('a TIME destination with nothing routed to it still gets its stamp — its clock keeps running', () => {
    setMappings([route('res', 'Resolume Arena')]);
    const r = collectOutputs(1, frameIndex(1), { natOsc: false, blackout: false });
    const out = stampPackets(r.packets, r.dests, r.provenance, [useSettings.getState().set.dests[0]], { t: 1, playing: false, heard: 1 });
    expect(out.packets.map((p) => p.address)).toEqual(['/strukture/x/res', TIME_ADDRESS]);
    expect(out.packets[1].args[3]).toEqual({ i: 0 });
  });

  it('the frame loop sends TIME bundles; with no destination timed it sends exactly what it sent before', async () => {
    useTransport.setState({ playing: true });
    routingTick(4, true);
    expect(sent.batches).toHaveLength(1);
    expect(sent.batches[0].map((p) => p.address)).toEqual(['/strukture/x/td1', '/strukture/x/td2', '/strukture/x/res']);
    expect(sent.batches[0].every((p) => p.bundle === undefined)).toBe(true);
    setDestTiming(0, { timestamp: true });
    expect(logEntries().at(-1)!.msg).toMatch(/TouchDesigner · RATE: the send interval \(66 ms\) · TIME on/);
    await new Promise((r) => setTimeout(r, 80));                                                     // past the 66 ms send interval
    routingTick(4, true);
    const last = sent.batches.at(-1)!;
    expect(last.map((p) => p.address)).toEqual(['/strukture/x/res', TIME_ADDRESS, '/strukture/x/td1', '/strukture/x/td2']);
  });

  it('the first tick of a stream goes at once instead of waiting out the send interval', () => {
    routingTick(0, false);                                                                              // stopped: nothing
    expect(sent.batches).toHaveLength(0);
    useTransport.setState({ playing: true });
    routingTick(0, true);                                                                               // the play: at once
    routingTick(0.001, true);                                                                           // then the interval again
    expect(sent.batches).toHaveLength(1);
  });
});

describe('a destination\'s own RATE [0.31.0]', () => {
  it('sends at its rate on its own timer, OSC only, and the frame loop leaves it out', () => {
    setDestTiming(0, { rateHz: 60, timestamp: true });
    expect(destRateHz(useSettings.getState().set.dests[0])).toBe(60);
    useTransport.setState({ playing: true });
    routingTick(2, true);
    expect(sent.batches.at(-1)!.map((p) => p.address)).toEqual(['/strukture/x/res']);                  // TD is the timer's
    sent.batches.length = 0;
    // one second of a 4 ms timer: 60 sends, each a bundle with a stamp whose tick rises by one
    for (let ms = 0; ms <= 1000; ms += 4) routeRateTick(10_000 + ms);
    const bundles = sent.batches.filter((b) => b[0]?.address === TIME_ADDRESS);
    expect(bundles.length).toBeGreaterThanOrEqual(60); expect(bundles.length).toBeLessThanOrEqual(61);
    expect(bundles.every((b) => b.length === 3 && b.every((p) => p.port === 9000))).toBe(true);    // TD only, no Resolume
    const ticks = bundles.map((b) => (b[0].args[4] as { i: number }).i);
    expect(ticks.every((v, i) => i === 0 || v === ticks[i - 1] + 1)).toBe(true);
  });

  it('a destination that fell a period or more behind (the page paused) starts again from now — and machine health counts the sends it skipped [0.40.0]', () => {
    resetMachineHealthForTest();
    setDestTiming(0, { rateHz: 60 });
    useTransport.setState({ playing: true });
    routingTick(2, true);
    sent.batches.length = 0;
    routeRateTick(10_000);                  // the stream's first tick sends at once: next due at 10 016.7
    routeRateTick(10_016);                  // not due yet
    routeRateTick(10_600);                  // due at 10 016.7, 10 033.3 … 10 583.3 went by: 35 skipped, this one sends
    expect(sent.batches).toHaveLength(2);
    expect(machineWindow(10_600).rateSkips).toEqual([{ dest: 'TouchDesigner', hz: 60, skipped: 35, longestMs: expect.closeTo(583.3, 1) }]);
    // on schedule again from now: the next send is due a period after it, nothing more skipped
    routeRateTick(10_617);
    expect(sent.batches).toHaveLength(3);
    expect(machineWindow(10_700).rateSkips[0].skipped).toBe(35);
    resetMachineHealthForTest();
  });

  it('a destination switched off, set to RATE 0 or with its host being typed keeps no schedule: back, it sends at once and nothing counts as skipped [0.40.0]', () => {
    resetMachineHealthForTest();
    setDestTiming(0, { rateHz: 60 });
    setDestTiming(1, { rateHz: 30 });                    // Resolume keeps the RATE timer running meanwhile
    useTransport.setState({ playing: true });
    routingTick(2, true);
    const { updateDest } = useSettings.getState();
    const td = () => sent.batches.filter((b) => b.some((p) => p.port === 9000)).length;
    let ms = 10_000;
    const run = (until: number) => { for (; ms <= until; ms += 5) routeRateTick(ms); };
    run(11_000);
    const away: [string, () => void, () => void][] = [
      ['switched off', () => updateDest(0, { on: false }), () => updateDest(0, { on: true })],
      ['its host half-typed', () => updateDest(0, { host: '192.168.' }), () => updateDest(0, { host: '127.0.0.1' })],
      ['RATE 0', () => setDestTiming(0, { rateHz: 0 }), () => setDestTiming(0, { rateHz: 60 })],
    ];
    for (const [why, leave, back] of away) {
      leave();
      run(ms + 10_000);                                  // 10 s away while the show streams
      const before = td();
      back();
      routeRateTick(ms);                                 // its first tick back sends at once
      expect(td(), why).toBe(before + 1);
      ms += 5;
      run(ms + 1000);
      expect(machineWindow(ms).rateSkips, why).toEqual([]);
    }
    resetMachineHealthForTest();
  });

  it('stops when no destination has a rate, and refuses a rate out of range', () => {
    setDestTiming(0, { rateHz: 120 });
    setDestTiming(0, { rateHz: 0 });
    expect(destRateHz(useSettings.getState().set.dests[0])).toBe(0);
    expect(() => setDestTiming(0, { rateHz: 500 })).toThrow(/1–120/);
    expect(() => setDestTiming(0, { rateHz: -1 })).toThrow();
  });

  it('set_destination takes rateHz and timestamp, and get_settings reports them', async () => {
    const r = await call('set_destination', { destination: 'TouchDesigner', rateHz: 90, timestamp: true });
    expect(r.isError, String(r.value)).toBe(false);
    expect(r.value.destination).toMatchObject({ rateHz: 90, effectiveRateHz: 90, timestamp: true });
    const s = (await call('get_settings')).value.osc.destinations;
    expect(s[0]).toMatchObject({ rateHz: 90, timestamp: true });
    expect(s[1]).toMatchObject({ rateHz: 0, effectiveRateHz: 15.2, timestamp: false });                // the send interval: 66 ms
    expect((await call('set_destination', { destination: 'TouchDesigner', rateHz: 240 })).value).toMatch(/1–120/);
    expect((await call('set_destination', { destination: 'TouchDesigner', timestamp: 'yes' })).isError).toBe(true);
    expect(logEntries().some((e) => e.src === 'routing' && /TouchDesigner · RATE 90 Hz, its own timer · TIME on.*\(mcp\)/.test(e.msg))).toBe(true);
  });
});
