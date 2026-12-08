/**
 * Test-only: the edge engine's rig [0.42.0] (X22) — what gateEdges*.test.ts share. An analysed song active on the silent
 * clock, a performance.now() the test steps (gateTestKit's perfClock), frames driven the way tick.ts drives them (the
 * song's end, the loop wrap, then the engine on the post-loop playhead), and every edge the engine returned — or its stop
 * hook handed out in the pause's own task — in one ordered log. The reader needs no ROUTING: the shape as given, a source
 * the test writes, and an OSC / MIDI CC / MIDI NOTE / DMX wire by the route's kind. liveRig runs the same frames through
 * ROUTING and gateRuntime, onto gateTestKit's wire log.
 */
import { advanceGates, resetGateEngineForTest, startGateEdges, type GateReader, type GateRouteInput } from '@/engine/gateEdges';
import { compileGate, isMidiNoteAddr, parseMidiNoteAddr, validateRouteGate, type RouteGate } from '@/engine/routeGate';
import type { GateEdge, GateWire } from '@/engine/gateState';
import { gateFrame, startGateEngine } from '@/engine/gateRuntime';
import { routeRateTick, routingTick, setMappings, stopRateTimer, type Mapping, type OscPacket } from '@/engine/routing';
import { resetNotesForTest, setNotePortForTest } from '@/engine/noteOut';
import { routeOverrides } from '@/engine/routeOverride';
import type { Analysis } from '@/engine/analysis';
import { applyTempoMap, type TempoRange } from '@/engine/tempoMap';
import { applyLoop, now, onReachedEnd, pause, seekTo, setRateV, useTransport } from '@/engine/clock';
import { setActiveSong, songDataFor } from '@/engine/state';
import { usePerform } from '@/engine/perform';
import { useApp } from '@/store/app';
import { useSettings, type Settings } from '@/settings/settings';
import { DECK_SYNC_DEFAULTS } from '@/settings/deckSyncConfig';
import { useDeckSync } from '@/engine/deckSync';
import { clearDeckVisuals, rememberVisualForTest, type DeckVisual } from '@/engine/deckVisual';
import { resetHeldDeckForTest, type DeckClockReading } from '@/engine/deckWave';
import type { DjDeck } from '@/engine/deckMatch';
import { fakeMidiPort, gateAnalysis, perfClock, resetWire, wire, type WireEvent } from './gateTestKit';

/** an edge with the song second of the frame it left in, and that frame's number (-1: the stop hook, between frames) */
export interface EdgeRec extends GateEdge { t: number; frame: number }

/** a validated GATE: LENGTH ¼ beat, REPEAT off, EDGES unless said otherwise */
export function gateOf(over: Record<string, unknown> = {}): RouteGate {
  const r = validateRouteGate({ version: 1, enabled: true, length: { n: 0.25, unit: 'beat' }, repeat: null, send: 'edges', ...over });
  if (!r.ok) throw new Error(r.error);
  return r.gate;
}
export const beats = (n: number) => ({ n, unit: 'beat' as const });
export const bars = (n: number) => ({ n, unit: 'bar' as const });
export const every = (n: number, unit: 'beat' | 'bar' = 'beat', offsetBeats = 0) => ({ every: { n, unit }, offsetBeats });

/** a route on, for every song, OSC to /e/<id> */
export function edgeRoute(id: string, over: Partial<Mapping> = {}): Mapping {
  return { id, src: 'AN·ENERGY', curve: 'energy', color: '#fff', target: 'TouchDesigner', addr: `/e/${id}`, kind: 'OSC', on: true, songId: null, ...over };
}

/** the engine's view of a route (gateRuntime builds the same from ROUTING's rows) */
export function engineRoute(m: Mapping, over: Partial<GateRouteInput> = {}): GateRouteInput {
  const cg = compileGate(m);
  if (!cg) throw new Error(`route ${m.id} plays no GATE`);
  return { m, cg, sig: JSON.stringify([m.kind, m.addr, m.target, m.curve, m.songId ?? '', m.argType ?? 'f', m.gate ?? null]), overridden: false, missing: false, ...over };
}

/** a 120 BPM song (gateAnalysis: no grid, beats from 0.137 s) — or, given ranges, the same with that BPM / BEAT GRID */
export function edgeAnalysis(dur = 40, ranges?: TempoRange[]): Analysis {
  const A = gateAnalysis(dur);
  if (ranges) applyTempoMap(A, ranges);
  return A;
}

/** beat n of gateAnalysis's song (beat 1 = its first downbeat, 0.137 s) */
export const beatSec = (n: number) => 0.137 + (n - 1) * 0.5;

export interface EdgeRig {
  perf: ReturnType<typeof perfClock>;
  A: Analysis;
  songId: string;
  routes: GateRouteInput[];
  edges: EdgeRec[];
  /** what a level source reads at a song second (the reader's input; `deck`: a deck clock's reading at an opening on its grid) */
  source: (m: Mapping, sec: number, deck?: DeckClockReading) => number;
  /** null: no route has a wire (no destination, MIDI output None) */
  wires: 'on' | 'none';
  port: ReturnType<typeof fakeMidiPort>;
  reader: GateReader;
  frameMs: number;
  frames: number;
  /** one frame `ms` after the last: the end, the wrap, the engine */
  frame(ms?: number): EdgeRec[];
  /** frames until the playhead reaches `sec` (or `maxFrames` ran) */
  until(sec: number, ms?: number): EdgeRec[];
  /** frames for `seconds` of wall time */
  run(seconds: number, ms?: number): EdgeRec[];
  /** the edges of one route (and one kind) */
  of(id: string, edge?: 'open' | 'close'): EdgeRec[];
  stop(): void;
}

/** where the rig's reader sends a route's openings */
function rigWire(m: Mapping, port: ReturnType<typeof fakeMidiPort>): GateWire {
  if (m.kind === 'MIDI') {
    if (isMidiNoteAddr(m.addr)) { const p = parseMidiNoteAddr(m.addr) ?? { note: 0, ch: 0 }; return { kind: 'note', port, ch: p.ch, note: p.note }; }
    return { kind: 'cc', ch: 0, cc: 20 };
  }
  if (m.kind === 'DMX') return { kind: 'dmx', universe: 1, ch: 1 };
  return { kind: 'osc', host: '127.0.0.1', port: 9000, address: m.addr, argType: m.argType ?? 'f', dest: m.target };
}

/**
 * The song a test plays: the engine reset, `A` active as song `songId` (in the set list as "Edge Song"), the transport
 * stopped at 0 s, ×1.00, no loop, no BLACKOUT, and performance.now() at 1000 ms under the test's hand.
 */
export function edgeSong(opts: { A?: Analysis; songId?: string } = {}): { A: Analysis; songId: string; perf: ReturnType<typeof perfClock> } {
  const A = opts.A ?? edgeAnalysis();
  const songId = opts.songId ?? 'edge-song';
  resetGateEngineForTest();
  if (useTransport.getState().playing) pause();
  useTransport.setState({ loopOn: false, loopA: null, loopB: null, dur: A.dur });
  setRateV(100);
  usePerform.setState({ blackout: false });
  useApp.setState({ songs: [], activeSong: 0 });
  useApp.getState().addSong({ id: songId, name: 'Edge Song', dur: A.dur, bpm: A.bpm, nEv: 0, source: '' });
  songDataFor(songId).analysis = A;
  setActiveSong(songId);
  seekTo(0);
  return { A, songId, perf: perfClock(1000) };
}

/**
 * The rig: edgeSong, and the engine started (its journal, its stop hook into the log). stop() gives everything back.
 */
export function edgeRig(opts: { A?: Analysis; songId?: string; frameMs?: number } = {}): EdgeRig {
  const { A, songId, perf } = edgeSong(opts);
  const port = fakeMidiPort('Edge Notes');
  const rig: EdgeRig = {
    perf, A, songId, routes: [], edges: [], source: () => 0.8, wires: 'on', port, frameMs: opts.frameMs ?? 1000 / 60, frames: 0,
    reader: {
      shape: (_m, x) => x,
      input: (m, sec, deck) => rig.source(m, sec, deck),
      wire: (m) => (rig.wires === 'on' ? rigWire(m, port) : null),
      noWire: (m) => (m.kind === 'MIDI' && isMidiNoteAddr(m.addr) ? 'no-output' : 'between'),
    },
    frame(ms = rig.frameMs) {
      perf.step(ms);
      rig.frames++;
      const s = useTransport.getState();
      if (s.playing && now() >= s.dur - 0.001) onReachedEnd();
      applyLoop();
      const sec = now();
      const got = advanceGates(rig.routes, rig.reader, perf.now(), sec).map((e) => ({ ...e, t: sec, frame: rig.frames }));
      rig.edges.push(...got);
      return got;
    },
    until(sec, ms = rig.frameMs) {
      const from = rig.edges.length;
      for (let i = 0; i < 100000 && now() < sec - 1e-9; i++) rig.frame(ms);
      return rig.edges.slice(from);
    },
    run(seconds, ms = rig.frameMs) {
      const from = rig.edges.length;
      const n = Math.round((seconds * 1000) / ms);
      for (let i = 0; i < n; i++) rig.frame(ms);
      return rig.edges.slice(from);
    },
    of: (id, edge) => rig.edges.filter((e) => e.routeId === id && (!edge || e.edge === edge)),
    stop() { stopEdges(); if (useTransport.getState().playing) pause(); resetGateEngineForTest(); perf.restore(); },
  };
  const stopEdges = startGateEdges((es) => { const t = now(); for (const e of es) rig.edges.push({ ...e, t, frame: -1 }); });
  return rig;
}

/** the opening times (song seconds of their frames) of a route */
export const openTimes = (rig: EdgeRig, id: string): number[] => rig.of(id, 'open').map((e) => e.t);

// ---------- a DJ deck on DECK SYNC ----------

/** a deck's track as DECK VIEWER draws it: a beat every 0.5 s from 0 s, a bar every 2 s, 60 s long — without beats, no grid */
export function gridVisual(key: string, withBeats = true): DeckVisual {
  const n = 60 * 30, h = new Float32Array(n).fill(0.5);
  const b = withBeats ? Array.from({ length: 120 }, (_, i) => i * 0.5) : [];
  return { key, source: 'player', style: '3band', perSecond: 30, n, height: h, low: h, mid: h, high: h, beats: b, bars: b.filter((_, i) => i % 4 === 0), durationSec: 60 };
}
/** gridVisual's track with a hit on every beat from 0.5 s — a spike in its low band, DECK·HIT's weight 1 */
export function hitVisual(key: string): DeckVisual {
  const v = gridVisual(key), low = new Float32Array(v.n).fill(0.1);
  for (let i = 15; i < v.n; i += 15) low[i] = 0.95;
  return { ...v, height: low, low };
}
/** a CDJ-3000 as DECK SYNC reports it: player 1, playing, heard, at 0 s on track "d1", unless said otherwise */
export function djDeck(o: Partial<DjDeck> = {}): DjDeck {
  return {
    name: 'CDJ-3000 1', ip: '', player: 1, playing: true, playState: 3, onAir: true, onAirFromMixer: true, master: false, synced: false, pitchPercent: 0,
    trackBpm: 120, effectiveBpm: 120, beat: 1, beatInBar: 1, positionSec: 0, positionKnown: true, seenAgeMs: 0, precise: true, gridTimed: true,
    trackLengthSec: 60, playingForMs: 0, onAirForMs: 0, statusAgeMs: 0, track: { trackKey: 'd1', waveform: '3band' } as DjDeck['track'], ...o,
  } as DjDeck;
}
/** DECK SYNC's snapshot, taken at `nowMs` (performance.now): that one deck, followed — no mixer, unless a DJM says which deck is on air */
export function deckSnapshot(nowMs: number, o: Partial<DjDeck> = {}, mixerPresent = false): void {
  useDeckSync.setState({ snap: { ok: true, decks: [djDeck(o)], mixerPresent } as never, snapAt: nowMs, following: 1 });
}
/** the visuals "d1", "d2" (grids), "hits" (a grid and a hit every beat) and "flat" (none) remembered, DECK·'s deck forgotten, AHEAD as given */
export function deckVisuals(aheadMs = 0): void {
  clearDeckVisuals();
  resetHeldDeckForTest();
  for (const v of [gridVisual('d1'), gridVisual('d2'), hitVisual('hits'), gridVisual('flat', false)]) rememberVisualForTest(v);
  useSettings.getState().update('deckSync', { ...DECK_SYNC_DEFAULTS, waveAheadMs: aheadMs });
}
/** DECK SYNC and DECK VIEWER back as they were */
export function resetDecks(): void {
  useDeckSync.setState({ snap: null, snapAt: 0, following: 0 });
  clearDeckVisuals();
  useSettings.getState().update('deckSync', { ...DECK_SYNC_DEFAULTS });
}

// ---------- on the wire: ROUTING, gateRuntime and the engine together ----------

/** a frame as tick.ts runs it, with what left during it */
export interface LiveFrame { t: number; events: WireEvent[] }
export interface LiveRig {
  A: Analysis;
  perf: ReturnType<typeof perfClock>;
  /** Settings › MIDI › Output device "Notes" (setNotePortForTest) */
  notes: ReturnType<typeof fakeMidiPort>;
  /** run ROUTING's RATE timer each frame too */
  rated: boolean;
  frame(ms?: number): LiveFrame;
  runTo(sec: number, ms?: number): LiveFrame[];
  stop(): void;
}

/**
 * ROUTING with these routes on the edge song (AN·ENERGY 0.625 everywhere, AN·LOW 0), the engine started through
 * gateRuntime as App.tsx starts it, the MIDI NOTE port "Notes", one OSC destination (TouchDesigner, 127.0.0.1:9000),
 * DMX to 127.0.0.1 universe 1, and the wire log (gateTestKit's — mock the juce bridge with its fakeInvoke) emptied.
 */
export function liveRig(routes: Mapping[], set: Partial<Settings> = {}, setup?: (A: Analysis) => void): LiveRig {
  const A = edgeAnalysis(30);
  A.C = { ...A.C, energy: new Float32Array(900).fill(0.625), low: new Float32Array(900) };
  setup?.(A);
  const { perf } = edgeSong({ A });
  const set0 = useSettings.getState().set;
  useSettings.setState({ set: { ...set0, oscMs: 66, natOsc: false, mirrorOn: false, midiOut: 'Notes', dmxHost: '127.0.0.1', dmxUniverses: 1, dests: [{ on: true, name: 'TouchDesigner', host: '127.0.0.1', port: '9000' }], ...set } });
  const notes = fakeMidiPort('Notes');
  resetNotesForTest();
  setNotePortForTest(notes);
  routeOverrides.clear();
  setMappings(routes);
  const stopEngine = startGateEngine();
  resetWire();
  const L: LiveRig = {
    A, perf, notes, rated: false,
    frame(ms = 1000 / 60) {
      perf.step(ms);
      const s = useTransport.getState();
      const t = now();
      if (s.playing && t >= s.dur - 0.001) onReachedEnd();
      applyLoop();
      const tl = now();
      const from = wire.events.length;
      gateFrame(tl, performance.now());
      routingTick(t, useTransport.getState().playing);
      if (L.rated) routeRateTick(performance.now());
      return { t: tl, events: wire.events.slice(from) };
    },
    runTo(sec, ms) { const out: LiveFrame[] = []; for (let i = 0; i < 100000 && now() < sec - 1e-9; i++) out.push(L.frame(ms)); return out; },
    stop() {
      stopEngine(); stopRateTimer();
      if (useTransport.getState().playing) pause();
      resetNotesForTest(); routeOverrides.clear(); useSettings.setState({ set: set0 }); resetGateEngineForTest(); perf.restore();
    },
  };
  return L;
}

/** the OSC packets to one address among some wire events */
export const oscTo = (events: readonly WireEvent[], address: string): OscPacket[] => events.flatMap((e) => (e.kind === 'osc' ? e.batch.filter((p) => p.address === address) : []));
/** the first frame at or after a song second */
export const frameAt = (frames: readonly LiveFrame[], sec: number): LiveFrame => frames[frames.findIndex((f) => f.t >= sec - 1e-9)];
