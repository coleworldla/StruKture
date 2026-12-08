/**
 * BEAT GATES + LIVE OVERRIDE [0.42.0] — one value per route (C1): routeLive is what the sender (collectOutputs) sends and
 * what the row's meter (the frame loop) shows, through RESPONSE → GATE → INT → OVERRIDE → BLACKOUT (D4). The gate's state
 * is the edge engine's (set by hand here); with the shipped stub engine every gate reads closed. And the frame loop never
 * lets the edge engine stop the routes' sends (X1).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { collectOutputs, frameIndex, routeArgValue, routeLive, setMappings, type Mapping } from './routing';
import { registerDrawer, registerRef, startTick } from './tick';
import { pause, play, seekTo, setBuffer, useTransport } from './clock';
import { allSongData, setActiveSong, songDataFor } from './state';
import { usePerform } from './perform';
import { gateViews, setGateViewForTest } from './gateState';
import { routeOverrides } from './routeOverride';
import { releaseRouteOverride, setRouteOverride, startGateEngine } from './gateRuntime';
import { defaultRouteResponse } from './routeResponse';
import { validateRouteGate, type RouteGate } from './routeGate';
import { useApp } from '@/store/app';
import { useSettings } from '@/settings/settings';
import { logEntries } from '@/log/log';
import { gateAnalysis, gateRoute, oscBatches, resetWire } from '@/test/gateTestKit';

vi.mock('@/bridge/juce', async (orig) => ({ ...(await orig<typeof import('@/bridge/juce')>()), isNative: () => true, invoke: (await import('@/test/gateTestKit')).fakeInvoke }));
const ctl = vi.hoisted(() => ({ throwGates: false }));
vi.mock('./gateEdges', async (orig) => {
  const m = await orig<typeof import('./gateEdges')>();
  return { ...m, advanceGates: (...a: Parameters<typeof m.advanceGates>) => { if (ctl.throwGates) throw new Error('a latch went wrong'); return m.advanceGates(...a); } };
});

const T = 2;                         // frame 60 of the song: AN·ENERGY 0.625
const gate = (over: Record<string, unknown>): RouteGate => {
  const r = validateRouteGate({ version: 1, enabled: true, length: { n: 0.5, unit: 'beat' }, repeat: { every: { n: 1, unit: 'beat' }, offsetBeats: 0 }, send: 'stream', ...over });
  if (!r.ok) throw new Error(r.error);
  return r.gate;
};
const ROUTES: Mapping[] = [
  gateRoute('plain'),
  gateRoute('stream', { gate: gate({}) }),
  gateRoute('edges', { gate: gate({ send: 'edges' }) }),
  gateRoute('note', { src: 'AN·KICK', curve: 'kick', kind: 'MIDI', addr: 'MIDI NOTE 36 · ch 10' }),
  gateRoute('int', { argType: 'i' }),
  gateRoute('inv', { response: { ...defaultRouteResponse(), invert: true, min: 0.1, max: 0.9 }, gate: gate({}) }),
  gateRoute('ovr'),
  gateRoute('miss', { src: 'KEY·gone', curve: 'kf:gone' }),
  gateRoute('missOvr', { src: 'KEY·gone too', curve: 'kf:gone2' }),
  gateRoute('on', { src: 'ON·BEAT', curve: 'on:beat' }),
];

let pending: FrameRequestCallback | null = null;
let stop: (() => void) | null = null;
const els = new Map<string, { el: HTMLElement; io: HTMLElement; g: HTMLElement }>();
/** one frame of the loop: the meters as it left them */
function frame() { const cb = pending; pending = null; cb?.(performance.now()); }
function meter(id: string) {
  const e = els.get(id)!;
  const m = /IN (\S+) → OUT (\S+)/.exec(e.io.textContent ?? '')!;
  return { input: Number(m[1]), out: Number(m[2]), width: e.el.style.width, state: e.g.dataset.state, text: e.g.textContent };
}
/** what the sender sends for a route at T: its OSC value, null = no packet */
function sent(id: string): number | null {
  const r = collectOutputs(T, frameIndex(T), { natOsc: false, blackout: usePerform.getState().blackout });
  const p = r.packets.find((x) => x.address === `/g/${id}`);
  return p ? routeArgValue(p.args[0]) : null;
}
const live = (id: string) => routeLive(ROUTES.find((m) => m.id === id)!, T, frameIndex(T));

const settings0 = useSettings.getState().set;
beforeEach(() => {
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { pending = cb; return 1; });
  vi.stubGlobal('cancelAnimationFrame', () => { pending = null; });
  useSettings.setState({ set: { ...settings0, oscMs: 66, natOsc: false, mirrorOn: false, midiOut: 'None', dests: [{ on: true, name: 'TouchDesigner', host: '127.0.0.1', port: '9000' }] } });
  allSongData().clear(); useApp.setState({ songs: [], activeSong: 0 });
  useApp.getState().addSong({ id: 'live-song', name: 'Live', dur: 30, bpm: 120, nEv: 0, source: '' });
  const A = gateAnalysis();
  A.C.energy = new Float32Array(900).fill(0.625);
  songDataFor('live-song').analysis = A; setActiveSong('live-song'); setBuffer(null);
  useTransport.setState({ playing: false, dur: 30, loopA: null, loopB: null }); seekTo(T);
  usePerform.setState({ blackout: false });
  setMappings(ROUTES);
  gateViews.clear(); routeOverrides.clear(); resetWire();
  for (const m of ROUTES) {
    const e = { el: document.createElement('div'), io: document.createElement('span'), g: document.createElement('span') };
    els.set(m.id, e);
    registerRef(`map_${m.id}`, e.el); registerRef(`mapio_${m.id}`, e.io); registerRef(`mapg_${m.id}`, e.g);
  }
  stop = startTick();                                   // its first frame runs at once
});
afterEach(() => {
  stop?.(); stop = null; pause(); ctl.throwGates = false;
  for (const m of ROUTES) { registerRef(`map_${m.id}`, null); registerRef(`mapio_${m.id}`, null); registerRef(`mapg_${m.id}`, null); }
  gateViews.clear(); routeOverrides.clear(); usePerform.setState({ blackout: false });
  vi.unstubAllGlobals(); useSettings.setState({ set: settings0 });
});

describe('the sender and the meter read one value', () => {
  it('ungated, INT, and a gate the stub engine never opened: closed, 0 — the ON· and MIDI NOTE routes send nothing', () => {
    frame();
    expect(meter('plain')).toMatchObject({ input: 0.625, out: 0.625, width: '62.5%' }); expect(sent('plain')).toBe(0.625);
    expect(meter('int').out).toBe(1); expect(sent('int')).toBe(1);
    expect(meter('stream')).toMatchObject({ input: 0.625, out: 0, state: 'closed', text: '○ next step' }); expect(sent('stream')).toBe(0);
    expect(meter('edges')).toMatchObject({ out: 0, state: 'closed' }); expect(sent('edges')).toBeNull();
    expect(meter('on')).toMatchObject({ input: 0, out: 0, text: '○ next beat' }); expect(sent('on')).toBeNull();
    expect(meter('note')).toMatchObject({ out: 0, text: '○ next hit' });
    expect(collectOutputs(T, frameIndex(T), { natOsc: false, blackout: false }).midi).toEqual([]);
    expect(live('note').inStream).toBe(false);
  });

  it('STREAM: open carries the live value, closed exactly 0', () => {
    setGateViewForTest('stream', { open: true, value: 0.9, why: null });
    frame();
    expect(meter('stream')).toMatchObject({ out: 0.625, state: 'open', text: '● OPEN' }); expect(sent('stream')).toBe(0.625);
    setGateViewForTest('stream', { open: false, value: null, why: 'stopped' });
    frame();
    expect(meter('stream')).toMatchObject({ out: 0, state: 'closed', text: '○ stopped' }); expect(sent('stream')).toBe(0);
  });

  it('EDGES: the meter shows the opening\'s latched value, the stream never sends it (the edge engine does)', () => {
    setGateViewForTest('edges', { open: true, value: 0.8, why: null });
    frame();
    expect(meter('edges').out).toBe(0.8); expect(sent('edges')).toBeNull();
    expect(live('edges')).toMatchObject({ value: 0.8, inStream: false, gate: { open: true, carries: 'edges', implicit: false } });
  });

  it('MIDI NOTE: the opening\'s value on the meter, no CC in the stream', () => {
    setGateViewForTest('note', { open: true, value: 0.7, why: null });
    frame();
    expect(meter('note').out).toBe(0.7);
    expect(collectOutputs(T, frameIndex(T), { natOsc: false, blackout: false }).midi).toEqual([]);
  });

  it('a closed gate is exactly 0 — never RESPONSE\'s MIN or an INVERT\'s MAX (R6)', () => {
    frame();
    expect(live('inv').shaped).toBeGreaterThan(0.1);
    expect(meter('inv').out).toBe(0); expect(sent('inv')).toBe(0);
  });

  it('an ON· route reads IN 1 while its gate is open, 0 while closed', () => {
    setGateViewForTest('on', { open: true, value: 1, why: null });
    frame();
    expect(meter('on')).toMatchObject({ input: 1, out: 1, state: 'open' });
    setGateViewForTest('on', null);
    frame();
    expect(meter('on')).toMatchObject({ input: 0, out: 0 });
  });

  it('an OVERRIDE replaces the value — with the source MISSING too; a missing source without one sends nothing', () => {
    routeOverrides.set('ovr', { value: 0.25, by: 'ui', at: 0, wire: null });
    routeOverrides.set('missOvr', { value: 0.4, by: 'ui', at: 0, wire: null });
    frame();
    expect(meter('ovr').out).toBe(0.25); expect(sent('ovr')).toBe(0.25);
    expect(meter('miss')).toMatchObject({ input: 0, out: 0 }); expect(sent('miss')).toBeNull();
    expect(live('miss').value).toBeNull();
    expect(meter('missOvr')).toMatchObject({ input: 0, out: 0.4 }); expect(sent('missOvr')).toBe(0.4);
  });

  it('BLACKOUT wins over an OVERRIDE; what a double-click takes is the OUT before BLACKOUT (N8)', () => {
    routeOverrides.set('ovr', { value: 0.25, by: 'ui', at: 0, wire: null });
    setGateViewForTest('stream', { open: true, value: 0.625, why: null });
    usePerform.setState({ blackout: true });
    frame();
    for (const id of ['plain', 'ovr', 'stream', 'int']) { expect(meter(id).out, id).toBe(0); expect(sent(id), id).toBe(0); }
    expect(live('ovr')).toMatchObject({ override: 0.25, beforeOverride: 0.625, blackout: true, value: 0 });
    expect(live('stream').beforeOverride).toBe(0.625);
    expect(live('int').beforeOverride).toBe(1);
  });

  it('an INT route rounds an OVERRIDE on the wire', () => {
    routeOverrides.set('int', { value: 0.4, by: 'ui', at: 0, wire: null });
    frame();
    expect(meter('int').out).toBe(0); expect(sent('int')).toBe(0);
  });

  it('a route switched off reads nothing', () => {
    setMappings(ROUTES.map((m) => (m.id === 'plain' ? { ...m, on: false } : m)));
    frame();
    expect(meter('plain')).toMatchObject({ input: 0, out: 0 }); expect(sent('plain')).toBeNull();
  });
});

describe('the frame loop and the edge engine (X1)', () => {
  it('a throwing edge engine is one LOG line — the routes still send, every frame', () => {
    const stopGates = startGateEngine();
    try {
      ctl.throwGates = true;
      play();
      resetWire();
      frame();
      expect(oscBatches().length).toBeGreaterThan(0);             // routingTick ran after the throw
      expect(logEntries().filter((e) => e.src === 'routing' && e.level === 'warn' && /BEAT GATES: the edge engine failed this frame — a latch went wrong/.test(e.msg))).toHaveLength(1);
      expect(meter('plain').out).toBe(0.625);                     // and the meters after it
    } finally { stopGates(); }
  });

  it('an OVERRIDE set, dragged and released repaints no canvas — its meter follows it on the frames anyway', () => {
    const stopGates = startGateEngine();
    let drawn = 0;
    registerDrawer('kf', () => { drawn++; });
    try {
      frame();                                                    // the drawer's own first frame
      drawn = 0;
      setRouteOverride('ovr', 0.5);
      frame();
      for (let k = 1; k <= 10; k++) { setRouteOverride('ovr', 0.5 + k / 100); frame(); }
      expect(meter('ovr').out).toBe(0.6);
      releaseRouteOverride('ovr', 'by hand');
      frame();
      expect(meter('ovr').out).toBe(0.625);
      expect(drawn).toBe(0);
    } finally { registerDrawer('kf', null); stopGates(); }
  });

  it('gateFrame does nothing until the engine is started (X11)', () => {
    ctl.throwGates = true;
    const before = logEntries().filter((e) => /BEAT GATES: the edge engine failed/.test(e.msg)).length;
    frame();
    expect(logEntries().filter((e) => /BEAT GATES: the edge engine failed/.test(e.msg)).length).toBe(before);
  });
});
