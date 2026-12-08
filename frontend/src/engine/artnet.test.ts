import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ARTNET_MAX_UNIVERSES, artnetFrames, artnetPortAddress, artnetPortLabel, artnetRangeText, artnetStats, artnetStatusLine, artnetTarget, artnetUniverseCount, artnetUniverseText, DMX_MIN_INTERVAL_MS, dmxLevel, sendDmxFrames } from './artnet';
import { autoAddressFor, collectOutputs, duplicatePlan, duplicateRoute, mappings, setMappings, type Mapping } from './routing';
import { E } from './state';
import { useSettings, defaultSettings } from '@/settings/settings';
import type { Analysis } from './analysis';

const native = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock('@/bridge/juce', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/bridge/juce')>(),
  isNative: () => true,
  invoke: native.invoke,
}));

function fakeAnalysis(): Analysis {
  const n = 300;
  const C = {} as Analysis['C'];
  for (const k of ['full', 'low', 'bass', 'mid', 'high', 'pitch', 'energy', 'brightness', 'vocal', 'density'] as const) C[k] = new Float32Array(n).fill(0.5);
  C.bass.fill(0.2);
  return {
    dur: 10, sr: 44100, C, pitchData: new Float32Array(0), wpk: new Float32Array(0), flux: new Float32Array(n), bpm: 120, beatDur: 0.5,
    beats: [0, 0.5, 1], downbeats: [0], events: { KICK: [], SNARE: [], HAT: [] }, allEvents: [], sections: [], bassNotes: [], totalBeats: 20,
  } as Analysis;
}

const dmx = (id: string, curve: string, addr: string, on = true): Mapping => ({ id, src: `AN·${curve.toUpperCase()}`, curve, color: '#fff', target: 'Lighting rig', addr, kind: 'DMX', on, addrAuto: false });
const cur = () => useSettings.getState().set;
const universes = (n: number) => useSettings.getState().replace({ ...cur(), dmxUniverses: n });
const frames = (blackout = false) => collectOutputs(1, 30, { natOsc: false, blackout }).dmx;

beforeEach(() => {
  E.A = fakeAnalysis();
  E.kfTracks = [];
  useSettings.getState().replace(defaultSettings());
  native.invoke.mockReset();
  native.invoke.mockResolvedValue({ ok: true, sent: 1 });
});

describe('Art-Net universes', () => {
  it('count from 1 like a console: U1 is Port-Address 0 (net 0 · subnet 0 · universe 0)', () => {
    expect(artnetPortAddress(1)).toBe(0);
    expect(artnetPortAddress(2)).toBe(1);
    expect(artnetPortAddress(0)).toBe(0);                         // U0 reads as U1
    expect(artnetPortLabel(artnetPortAddress(1))).toBe('0:0:0');   // what TouchDesigner's DMX In receives at its defaults
    expect(artnetPortLabel(artnetPortAddress(17))).toBe('0:1:0');  // the 17th universe is subnet 1, universe 0
    expect(artnetPortLabel(artnetPortAddress(258))).toBe('1:0:1');
    expect(artnetPortLabel(artnetPortAddress(99999))).toBe('127:15:15');
    expect(artnetUniverseText(2)).toBe('U2 = Art-Net 0:0:1');
    expect([dmxLevel(0), dmxLevel(0.5), dmxLevel(1), dmxLevel(1.4), dmxLevel(-1)]).toEqual([0, 128, 255, 255, 0]);
  });

  it('go to 255.255.255.255:6454 unless Settings says otherwise; a half-typed host is not tried', () => {
    expect(artnetTarget(cur())).toEqual({ host: '255.255.255.255', port: 6454, problem: '' });
    const set = useSettings.getState().set;
    useSettings.getState().replace({ ...set, dmxHost: '127.0.0.1', dmxPort: '6455' });
    expect(artnetTarget(cur())).toEqual({ host: '127.0.0.1', port: 6455, problem: '' });
    useSettings.getState().replace({ ...set, dmxHost: '192.168.1', dmxPort: 'x' });
    expect(artnetTarget(cur()).problem).not.toBe('');
    expect(artnetTarget(cur()).port).toBe(6454);
    const { dmxHost: _h, dmxPort: _p, ...older } = set;                // a project saved before Art-Net output
    useSettings.getState().replace(older as typeof set);
    expect(artnetTarget(cur())).toEqual({ host: '255.255.255.255', port: 6454, problem: '' });
  });
});

describe('DMX routes in a send tick', () => {
  it('fill each routed universe whole from channel 1, the higher level when two share a channel', () => {
    universes(2);
    setMappings([
      dmx('a', 'energy', 'Art-Net U1 · Ch 1'),                      // 0.5 → 128
      dmx('b', 'bass', 'Art-Net U1 · Ch 3'),                        // 0.2 → 51
      dmx('c', 'bass', 'Art-Net U1 · Ch 1'),                        // shares Ch 1 with a lower level: 128 stays
      dmx('d', 'energy', 'Art-Net U2 · Ch 512'),
      dmx('e', 'energy', 'Art-Net U1 · Ch 600'),                    // no such channel: nothing
      dmx('f', 'energy', 'Art-Net U3 · Ch 1', false),               // switched off
    ]);
    const out = frames();
    expect(out.map((f) => f.universe)).toEqual([1, 2]);
    expect(out[0].data).toEqual([128, 0, 51]);
    expect(out[1].data).toHaveLength(512);
    expect(out[1].data[511]).toBe(128);
    expect(out[1].data.slice(0, 511).every((v) => v === 0)).toBe(true);
    expect(frames(true).map((f) => f.data)).toEqual([[0, 0, 0], new Array(512).fill(0)]);   // BLACKOUT sends the universes at 0
  });

  it('go to the native Art-Net sender as Port-Addresses, at most 40 frames a second', async () => {
    universes(2);
    setMappings([dmx('a', 'energy', 'Art-Net U1 · Ch 1'), dmx('b', 'energy', 'Art-Net U2 · Ch 2')]);
    expect(sendDmxFrames(frames(), 10_000, artnetTarget(cur()))).toBe(true);
    expect(native.invoke).toHaveBeenCalledWith('artnetDmx', [[
      { host: '255.255.255.255', port: 6454, universe: 0, data: [128] },
      { host: '255.255.255.255', port: 6454, universe: 1, data: [0, 128] },
    ]]);
    expect(sendDmxFrames(frames(), 10_000 + DMX_MIN_INTERVAL_MS - 1, artnetTarget(cur()))).toBe(false);   // too soon
    expect(sendDmxFrames(frames(), 10_000 + DMX_MIN_INTERVAL_MS - 1, artnetTarget(cur()), true)).toBe(true); // PANIC does not wait
    expect(sendDmxFrames([], 20_000, artnetTarget(cur()))).toBe(false);
    await Promise.resolve();
    expect(artnetStats.error).toBe('');
    expect(artnetStats.frames).toBeGreaterThan(0);
    expect(artnetStatusLine(cur()).text).toContain('2 universes (U1 = Art-Net 0:0:0 · U2 = Art-Net 0:0:1) · 2 routes → 255.255.255.255:6454');
  });

  it('a host the sender cannot use sends nothing and says so', () => {
    setMappings([dmx('a', 'energy', 'Art-Net U1 · Ch 1')]);
    useSettings.getState().replace({ ...useSettings.getState().set, dmxHost: '10.0.0' });
    expect(sendDmxFrames(frames(), 50_000, artnetTarget(cur()))).toBe(false);
    expect(native.invoke).not.toHaveBeenCalled();
    expect(artnetStatusLine(cur()).text).toMatch(/^⚠ host:/);
    setMappings([]);
    expect(artnetStatusLine(cur()).text).toMatch(/^no DMX routes/);
  });
});

describe('Settings › ART-NET DMX OUT › Universes', () => {
  it('every universe U1 … U<n> goes out while the song has a DMX route — the unrouted ones at 0', () => {
    universes(4);
    setMappings([dmx('a', 'energy', 'Art-Net U2 · Ch 3')]);
    expect(frames()).toEqual([{ universe: 1, data: [] }, { universe: 2, data: [0, 0, 128] }, { universe: 3, data: [] }, { universe: 4, data: [] }]);
    expect(artnetFrames(new Map([[2, [9]]]), 3).map((f) => f.data)).toEqual([[], [9], []]);
    expect(artnetRangeText(4)).toBe('U1 = Art-Net 0:0:0 … U4 = Art-Net 0:0:3');
    expect(artnetRangeText(1)).toBe('U1 = Art-Net 0:0:0');
  });

  it('nothing goes out with no DMX route, or with the DMX routes switched off — no zeros on someone else\'s rig', () => {
    universes(4);
    setMappings([]);
    expect(frames()).toEqual([]);
    setMappings([dmx('a', 'energy', 'Art-Net U1 · Ch 1', false)]);
    expect(frames()).toEqual([]);
  });

  it('a route on a universe above the count is not sent, and the status line says which', () => {
    universes(2);
    setMappings([dmx('a', 'energy', 'Art-Net U1 · Ch 1'), dmx('b', 'energy', 'Art-Net U5 · Ch 1')]);
    expect(frames()).toEqual([{ universe: 1, data: [128] }, { universe: 2, data: [] }]);
    expect(artnetStatusLine(cur())).toMatchObject({ fg: '#ffc94d' });
    expect(artnetStatusLine(cur()).text).toContain('routes on U5 are not sent — raise Universes to 5');
  });

  it('counts 1–64; a project saved without it sends one', () => {
    expect(artnetUniverseCount({})).toBe(1);
    expect(artnetUniverseCount({ dmxUniverses: 8 })).toBe(8);
    expect(artnetUniverseCount({ dmxUniverses: 0 })).toBe(1);
    expect(artnetUniverseCount({ dmxUniverses: 500 })).toBe(ARTNET_MAX_UNIVERSES);
    expect(artnetUniverseCount({ dmxUniverses: 2.5 })).toBe(1);
    const { dmxUniverses: _u, ...older } = cur();
    useSettings.getState().replace(older as ReturnType<typeof cur>);
    expect(cur().dmxUniverses).toBe(1);
  });

  it('a new DMX route takes the next free channel on U1, then U2 … within the count', () => {
    universes(2);
    const taken = Array.from({ length: 512 }, (_, i) => ({ kind: 'DMX' as const, addr: `Art-Net U1 · Ch ${i + 1}` }));
    const m = { curve: 'energy', src: 'AN·ENERGY', target: 'Lighting rig', kind: 'DMX' as const };
    expect(autoAddressFor(m, taken.slice(0, 3))).toBe('Art-Net U1 · Ch 4');
    expect(autoAddressFor(m, taken)).toBe('Art-Net U2 · Ch 1');
    expect(autoAddressFor(m, taken, 1)).toBe('Art-Net U1 · Ch 512');   // every channel of every universe taken
  });
});

describe('⧉ DUPLICATE — one route to many fixtures', () => {
  it('DMX copies land a channel step apart (the fixture footprint), rolling into the next universe past 512', () => {
    universes(2);
    setMappings([dmx('a', 'energy', 'Art-Net U1 · Ch 1'), dmx('z', 'bass', 'Art-Net U1 · Ch 9')]);
    const made = duplicateRoute('a', 11, 4);
    expect(made.map((m) => m.addr)).toEqual([5, 9, 13, 17, 21, 25, 29, 33, 37, 41, 45].map((ch) => `Art-Net U1 · Ch ${ch}`));
    expect(made.every((m) => m.curve === 'energy' && m.kind === 'DMX' && m.on && m.addrAuto === false)).toBe(true);
    expect(mappings().map((m) => m.id).slice(0, 13)).toEqual(['a', ...made.map((m) => m.id), 'z']);   // right after the original
    expect(new Set(mappings().map((m) => m.id)).size).toBe(mappings().length);                        // every copy its own id
    expect(frames()[0].data.filter((v) => v === 128)).toHaveLength(12);                                // twelve fixtures at the energy level
    expect(duplicatePlan(mappings()[0], 1, 8).clashes).toBe(1);                                      // Ch 9 belongs to another route
    const rolled = duplicatePlan(dmx('r', 'energy', 'Art-Net U1 · Ch 505'), 3, 4);
    expect(rolled.addrs).toEqual(['Art-Net U1 · Ch 509', 'Art-Net U2 · Ch 1', 'Art-Net U2 · Ch 5']);
    expect(duplicatePlan(dmx('r', 'energy', 'Art-Net U2 · Ch 505'), 2, 4)).toMatchObject({ addrs: ['Art-Net U2 · Ch 509', 'Art-Net U3 · Ch 1'], beyond: 1 });   // U3 is above Universes = 2
  });

  it('MIDI copies take the next free CCs, OSC copies the same address; a response is copied, not shared', () => {
    setMappings([{ id: 'm', src: 'AN·ENERGY', curve: 'energy', color: '#fff', target: 'Notch', addr: 'MIDI CC 1 · ch 1', kind: 'MIDI', on: true, addrAuto: false }]);
    expect(duplicateRoute('m', 2).map((m) => m.addr)).toEqual(['MIDI CC 2 · ch 1', 'MIDI CC 3 · ch 1']);
    const response = { version: 1, enabled: true, shape: { kind: 'ease', mode: 'linear' }, min: 0, max: 1, invert: true, deadband: 0 } as unknown as Mapping['response'];
    setMappings([{ id: 'o', src: 'AN·ENERGY', curve: 'energy', color: '#fff', target: 'TouchDesigner', addr: '/strukture/TD/an_energy', kind: 'OSC', on: true, addrAuto: true, response }]);
    const [copy] = duplicateRoute('o', 1);
    expect(copy).toMatchObject({ addr: '/strukture/TD/an_energy', addrAuto: true, kind: 'OSC' });
    expect(copy.response).toEqual(mappings()[0].response);
    expect(copy.response).not.toBe(mappings()[0].response);
    expect(duplicateRoute('gone', 3)).toEqual([]);
  });
});
