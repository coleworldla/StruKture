/**
 * BEAT GATES [0.42.0] — the edge engine in continuous play: each opening fires once, on the frame it is crossed, and
 * leaves at once (D1) — STREAM streams it, EDGES sends its value and a 0, a MIDI NOTE route a note-on and a note-off, a
 * DMX gate a frame (N7); LENGTH follows the tempo; REPEAT, the ON· sources, the hits and the notes open where they
 * should; a stall fires the newest and counts the rest (machine health), never past its window; and a gate with nothing
 * to open it stays closed.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { advanceGates, gateEngineCounts, gateReport, type GateRouteInput } from './gateEdges';
import { gateViewOf } from './gateState';
import type { Mapping } from './routing';
import { now, play, useTransport } from './clock';
import { E } from './state';
import { logEntries } from '@/log/log';
import { beatSec, bars, beats, deckSnapshot, deckVisuals, edgeAnalysis, edgeRig, edgeRoute, engineRoute, every, frameAt, gateOf, liveRig, openTimes, oscTo, resetDecks, type EdgeRig, type LiveFrame, type LiveRig } from '@/test/gateEdgesKit';
import { dmxChannel, midiBytes, noteInvariant, wire, type WireEvent } from '@/test/gateTestKit';

vi.mock('@/bridge/juce', async (orig) => ({ ...(await orig<typeof import('@/bridge/juce')>()), isNative: () => true, invoke: (await import('@/test/gateTestKit')).fakeInvoke }));
vi.mock('./midi', async (orig) => {
  const m = await orig<typeof import('./midi')>();
  const kit = await import('@/test/gateTestKit');
  const cc = kit.fakeMidiPort('CC Out');
  return { ...m, midiOutput: () => cc };
});

const F60 = 1000 / 60;
const ON_BEAT = { src: 'ON·BEAT', curve: 'on:beat' };
let rig: EdgeRig | null = null;
afterEach(() => { rig?.stop(); rig = null; });

/** a rig with these routes, one frame run while stopped (the clock seen closed), then playing from 0 s */
function playing(routes: Mapping[], opts: Parameters<typeof edgeRig>[0] = {}, over: Partial<GateRouteInput>[] = []): EdgeRig {
  rig = edgeRig(opts);
  rig.routes = routes.map((m, i) => engineRoute(m, over[i]));
  rig.frame();
  play();
  return rig;
}
/** each expected time has exactly one opening, on the first frame at or after it */
function expectOpensAt(r: EdgeRig, id: string, times: number[], from: number, to: number, frameSec = r.frameMs / 1000): void {
  const got = openTimes(r, id).filter((t) => t >= from && t < to);
  expect(got).toHaveLength(times.length);
  got.forEach((t, i) => { expect(t).toBeGreaterThanOrEqual(times[i] - 1e-9); expect(t - times[i]).toBeLessThan(frameSec + 1e-9); });
}

describe('ON·BEAT in continuous play', () => {
  it.each([[F60], [50]])('fires once a beat for 16 bars at %s ms frames, each opening closed before the next', (ms) => {
    const r = playing([edgeRoute('beat', ON_BEAT)], { frameMs: ms });
    r.until(beatSec(65) - 0.05);
    const opens = r.of('beat', 'open');
    expect(opens).toHaveLength(64);
    expectOpensAt(r, 'beat', Array.from({ length: 64 }, (_, i) => beatSec(i + 1)), 0, 99);
    expect(opens.every((e) => e.value === 1 && e.why === 'fire')).toBe(true);
    expect(r.of('beat').map((e) => e.edge).join(' ')).toBe(Array(64).fill('open close').join(' '));
    expect(r.of('beat', 'close').every((e) => e.value === 0 && e.why === 'natural')).toBe(true);
  });

  it('an edge exactly on a frame fires once', () => {
    const r = playing([edgeRoute('beat', ON_BEAT)]);
    const got = r.frame(137);                                     // 0 s + 137 ms = beat 1 (a hair under it, in floating point)
    expect(got.filter((e) => e.edge === 'open')).toHaveLength(1);
    expect(got[0].t).toBeCloseTo(beatSec(1), 12);
    r.run(0.4);
    expect(r.of('beat', 'open')).toHaveLength(1);
  });
});

describe('what opens a gate', () => {
  it('LENGTH follows the tempo: ½ beat is 0.25 s at 120 BPM and 0.333 s at 90; a window across the change closes at its beat', () => {
    const A = edgeAnalysis(30, [{ start: 0, bpm: 120, anchor: 0 }, { start: 8, bpm: 90, anchor: 8 }]);
    const r = playing([
      edgeRoute('half', { gate: gateOf({ length: beats(0.5), repeat: every(1) }) }),
      edgeRoute('across', { gate: gateOf({ length: beats(2), repeat: every(2, 'beat', 1) }) }),
    ], { A });
    r.until(10.5);
    const pair = (id: string, openAt: number) => {
      const seq = r.of(id);
      const i = seq.findIndex((e) => e.edge === 'open' && e.t >= openAt - 1e-9 && e.t < openAt + 1 / 60);
      expect(i).toBeGreaterThanOrEqual(0);
      return seq.slice(i + 1).find((e) => e.edge === 'close')!.t;
    };
    expect(pair('half', 1.0)).toBeGreaterThanOrEqual(1.25 - 1e-9);
    expect(pair('half', 1.0)).toBeLessThan(1.25 + 1 / 60);
    expect(pair('half', 8 + 4 / 3)).toBeGreaterThanOrEqual(8 + 4 / 3 + 1 / 3 - 1e-9);   // 9.333 → 9.667
    expect(pair('half', 8 + 4 / 3)).toBeLessThan(8 + 5 / 3 + 1 / 60);
    // beat 16 opens at 7.5 s for 2 beats: the second is at 90 BPM, so it closes at 8.667 s, not 8.5
    expect(pair('across', 7.5)).toBeGreaterThanOrEqual(8 + 2 / 3 - 1e-9);
    expect(pair('across', 7.5)).toBeLessThan(8 + 2 / 3 + 1 / 60);
  });

  it('REPEAT every ½ beat STARTING ON 1¼, every 3 beats, every 2 bars STARTING ON 2', () => {
    const r = playing([
      edgeRoute('eighths', { gate: gateOf({ length: beats(0.25), repeat: every(0.5, 'beat', 0.25) }) }),
      edgeRoute('three', { gate: gateOf({ length: beats(1), repeat: every(3) }) }),
      edgeRoute('twobars', { gate: gateOf({ length: beats(1), repeat: every(2, 'bar', 1) }) }),
    ]);
    r.until(beatSec(20));
    expectOpensAt(r, 'eighths', Array.from({ length: 8 }, (_, k) => beatSec(1) + 0.125 + 0.25 * k), 0.1, beatSec(5));
    expectOpensAt(r, 'three', [1, 4, 7, 10, 13, 16, 19].map(beatSec), 0, beatSec(20));
    expectOpensAt(r, 'twobars', [2, 10, 18].map(beatSec), 0, beatSec(20));
  });

  it('REPEAT on ON·BEAT every 2 beats STARTING ON 2: the 2 and the 4, at 1', () => {
    const r = playing([edgeRoute('two-four', { ...ON_BEAT, gate: gateOf({ length: beats(0.25), repeat: every(2, 'beat', 1) }) })]);
    r.until(beatSec(9));
    expectOpensAt(r, 'two-four', [2, 4, 6, 8].map(beatSec), 0, beatSec(9));
    expect(r.of('two-four', 'open').every((e) => e.value === 1)).toBe(true);
  });

  it('LENGTH at or past the REPEAT: the close goes before the next open, in one batch — a note-off before its note-on', () => {
    const r = playing([edgeRoute('long', { kind: 'MIDI', addr: 'MIDI NOTE 36 · ch 10', gate: gateOf({ length: beats(2), repeat: every(1) }) })]);
    r.until(beatSec(6));
    for (let n = 2; n <= 5; n++) {
      const frame = r.of('long').filter((e) => e.t >= beatSec(n) - 1e-9 && e.t < beatSec(n) + 1 / 60);
      expect(frame.map((e) => [e.edge, e.why])).toEqual([['close', 'natural'], ['open', 'fire']]);
      expect(frame[0].frame).toBe(frame[1].frame);
    }
    expect(r.routes[0].cg.clamped).toBe(true);
  });

  it('AN·KICK with LENGTH 1 beat keeps each kick\'s intensity a beat; a dense kick retriggers', () => {
    const A = edgeAnalysis(20);
    A.events.KICK = [{ t: 1.0, dur: 0.1, intensity: 0.7, curve: [] }, { t: 3.0, dur: 0.1, intensity: 0.4, curve: [] }, { t: 3.2, dur: 0.1, intensity: 0.9, curve: [] }];
    const r = playing([edgeRoute('kick', { src: 'AN·KICK', curve: 'kick', gate: gateOf({ length: beats(1), send: 'stream' }) })], { A });
    r.until(1.2);
    expect(gateViewOf('kick')).toEqual({ open: true, value: 0.7, why: null });
    r.until(4);
    expect(r.of('kick').map((e) => [e.edge, e.value, e.why])).toEqual([
      ['open', 0.7, 'fire'], ['close', 0, 'natural'], ['open', 0.4, 'fire'], ['close', 0, 'retrigger'], ['open', 0.9, 'fire'], ['close', 0, 'natural'],
    ]);
    const closes = r.of('kick', 'close').map((e) => e.t);
    expect(closes[0]).toBeGreaterThanOrEqual(1.5 - 1e-9);
    expect(closes[2]).toBeGreaterThanOrEqual(3.7 - 1e-9);
  });

  it('NOTE· AS DRAWN plays each note for its own length and velocity; edits mid-play fire nothing spurious; a velocity ride never re-arms', () => {
    const r = playing([edgeRoute('notes', { src: 'NOTE·Kick', curve: 'sn:0', kind: 'MIDI', addr: 'MIDI NOTE 36 · ch 10' })]);
    const note = (id: string, start: number, dur: number, velocity: number) => ({ id, lane: 0, start, dur, label: '', velocity, curve: 'flat' });
    E.notes.length = 0;
    E.notes.push(note('n1', 2, 1, 0.6), note('n2', 4, 0.5, 0.9), note('n3', 6, 2, 0.3));      // 1.0–1.5, 2.0–2.25, 3.0–4.0 s
    r.until(2.5);
    expect(r.of('notes').map((e) => [e.edge, e.value])).toEqual([['open', 0.6], ['close', 0], ['open', 0.9], ['close', 0]]);
    expect(r.of('notes', 'close')[0].t).toBeGreaterThanOrEqual(1.5 - 1e-9);
    expect(r.of('notes', 'close')[1].t).toBeGreaterThanOrEqual(2.25 - 1e-9);
    const before = r.edges.length;
    E.notes.push(note('n0', 1, 0.5, 1));                          // added before the playhead
    r.frame();
    E.notes[2].start = 6.5;                                       // n3 dragged in place, still ahead: 3.25 s
    r.frame();
    expect(r.edges.length).toBe(before);
    for (let i = 0; r.frames < 1e6 && now() < 3.2; i++) { E.notes[2].velocity = 0.2 + (i % 5) / 10; r.frame(); }   // a learned fader rides it
    E.notes[2].velocity = 0.55;
    r.until(4.5);
    const late = r.of('notes').slice(4);
    expect(late.map((e) => [e.edge, e.value])).toEqual([['open', 0.55], ['close', 0]]);
    expect(late[0].t).toBeGreaterThanOrEqual(3.25 - 1e-9);
    expect(late[1].t).toBeGreaterThanOrEqual(4.25 - 1e-9);
  });

  it('ON·SECTION fires at the top when play starts at 0 s and at each section start', () => {
    const r = playing([edgeRoute('sec', { src: 'ON·SECTION', curve: 'on:section' })]);
    r.until(21);
    expectOpensAt(r, 'sec', [0, 20], 0, 21);
  });

  it('ON·PHRASE opens at bars 1, 9 and 17 across an anchored marker', () => {
    const A = edgeAnalysis(40, [{ start: 0, bpm: 120, anchor: 0 }, { start: 10.1, bpm: 100, anchor: 10.3 }]);
    const r = playing([edgeRoute('phrase', { src: 'ON·PHRASE', curve: 'on:phrase' })], { A });
    r.until(36);
    expectOpensAt(r, 'phrase', [0, 10.3 + 4.8, 10.3 + 4.8 + 19.2], 0, 36);   // bar 7 at 10.3 s; a bar is 2.4 s at 100 BPM
  });

  it('ON· with LENGTH 2 bars on STREAM or DMX stays at RESPONSE(1) for the whole window', () => {
    const g = gateOf({ length: bars(2), send: 'stream' });
    const r = playing([edgeRoute('ph', { src: 'ON·PHRASE', curve: 'on:phrase', gate: g }), edgeRoute('dmx', { src: 'ON·PHRASE', curve: 'on:phrase', kind: 'DMX', addr: 'Art-Net U1 · Ch 1', gate: g })]);
    r.reader.shape = (_m, x) => 0.25 + 0.5 * x;                   // a RESPONSE: 1 → 0.75
    r.until(beatSec(1));
    while (now() < beatSec(9) - 0.02) {
      r.frame();
      expect(gateViewOf('ph')).toEqual({ open: true, value: 0.75, why: null });
      expect(gateViewOf('dmx')).toEqual({ open: true, value: 0.75, why: null });
    }
    r.until(beatSec(9) + 0.02);
    expect(gateViewOf('ph')!.open).toBe(false);
    expect(r.of('dmx').map((e) => e.edge)).toEqual(['open', 'close']);
  });

  it('a 1/16-beat window on ¼-beat steps at 180 BPM, on 50 ms frames: a window between two frames is its open and close in one batch (EDGES and NOTE)', () => {
    const A = edgeAnalysis(20, [{ start: 0, bpm: 180, anchor: 0 }]);
    const g = gateOf({ length: beats(1 / 16), repeat: every(0.25) });
    const r = playing([edgeRoute('e', { ...ON_BEAT, gate: g }), edgeRoute('n', { ...ON_BEAT, gate: g, kind: 'MIDI', addr: 'MIDI NOTE 42 · ch 10' })], { A, frameMs: 50 });
    r.run(2);
    for (const id of ['e', 'n']) {
      const seq = r.of(id);
      expect(seq.filter((e) => e.edge === 'open').length).toBeGreaterThanOrEqual(23);
      let together = 0;
      for (let i = 0; i + 1 < seq.length; i += 2) {
        expect([seq[i].edge, seq[i + 1]?.edge]).toEqual(['open', 'close']);
        expect(seq[i + 1].frame - seq[i].frame).toBeLessThanOrEqual(1);
        if (seq[i + 1].frame === seq[i].frame) together++;
      }
      expect(together).toBeGreaterThan(5);
    }
  });
});

describe('a live pulse (X7)', () => {
  it('opens on the frame its value rises through 0.5, carrying that value; again only after it fell below 0.25; closed while the song is stopped', () => {
    const r = playing([edgeRoute('p', { src: 'RT·ONSET', curve: 'rt:onset', gate: gateOf({ length: beats(0.25) }) })]);
    expect(r.routes[0].cg.trigger).toEqual({ kind: 'rise', what: 'onset' });
    for (const x of [0, 0.8, 0.6, 0.3, 0.7, 0.1, 0.9, 0.2, 0.2, 0.55]) { r.source = () => x; r.frame(60); }
    expect(r.of('p', 'open').map((e) => e.value)).toEqual([0.8, 0.9, 0.55]);
    expect(r.of('p').map((e) => e.edge).join(' ')).toMatch(/^open close open close open/);
    useTransport.setState({ playing: false });
    r.frame();
    for (const x of [0, 0.9, 0, 0.9]) { r.source = () => x; r.frame(60); }
    expect(r.of('p', 'open')).toHaveLength(3);
    expect(gateViewOf('p')!.why).toBe('stopped');
  });

  it('a deck\'s Essentia pulse follows its deck\'s clock: no deck playing, closed — even with the song playing', () => {
    const r = playing([edgeRoute('dp', { src: 'DECK 1·ONSET', curve: 'deckess:1:onset', gate: gateOf({ length: beats(0.25) }) })]);
    expect(r.routes[0].cg.clock).toEqual({ kind: 'deck', sel: 1 });
    for (const x of [0, 0.9, 0, 0.9]) { r.source = () => x; r.frame(); }
    expect(r.edges).toEqual([]);
    expect(gateViewOf('dp')!.why).toBe('deck-stopped');
    expect(gateReport('dp')!.clock).toBe('DECK 1\'s grid');
  });
});

describe('a stall', () => {
  it('a 600 ms stall at 120 BPM: one fire (the newest), late 1, skipped 1; a window that ended inside the stall never opens; 16 ms frames count nothing', () => {
    const r = playing([edgeRoute('beat', ON_BEAT)]);
    r.until(1.13);                                                // 1.133 s: beat 3 (1.137) just ahead
    const c0 = gateEngineCounts();
    const opens0 = r.of('beat', 'open').length;
    const got = r.frame(600);                                     // → 1.733 s: beats 3 and 4 crossed, 4's window (to 1.762) open
    expect(got.map((e) => e.edge)).toEqual(['open']);
    expect(r.of('beat', 'open').length).toBe(opens0 + 1);
    const c1 = gateEngineCounts();
    expect([c1.late - c0.late, c1.skipped - c0.skipped]).toEqual([1, 1]);
    r.until(3.10);                                                // 16 ms frames: nothing counted
    expect(gateEngineCounts()).toMatchObject({ late: c1.late, skipped: c1.skipped });
    const opens1 = r.of('beat', 'open').length;
    r.frame(700);                                                 // ~3.1 → ~3.8 s: beats 7 and 8 crossed, 8's window over by 3.762
    expect(r.of('beat', 'open').length).toBe(opens1);
    const c2 = gateEngineCounts();
    expect([c2.late - c1.late, c2.skipped - c1.skipped]).toEqual([0, 2]);
  });

  it('an opening of 0 that sends nothing (N6) is never counted late or skipped — one that sends is [S3]', () => {
    const gate = gateOf({ length: beats(0.5), repeat: every(1) });
    const r = playing([edgeRoute('one', { gate }), edgeRoute('zero', { gate })]);
    r.source = (m) => (m.id === 'zero' ? 0 : 0.8);
    r.until(1.13);                                                // beat 3 (1.137) just ahead
    const c0 = gateEngineCounts();
    r.frame(150);                                                 // a stall into beat 3's window (to 1.387): opened late
    expect(r.of('one', 'open')).toHaveLength(3);
    expect(r.of('zero')).toEqual([]);
    const c1 = gateEngineCounts();
    expect([c1.late - c0.late, c1.skipped - c0.skipped]).toEqual([1, 0]);
    r.until(1.63);                                                // beat 4 (1.637) just ahead
    const c2 = gateEngineCounts();
    r.frame(300);                                                 // a stall past beat 4's whole window (to 1.887): skipped
    expect(r.of('one', 'open')).toHaveLength(3);
    const c3 = gateEngineCounts();
    expect([c3.late - c2.late, c3.skipped - c2.skipped]).toEqual([0, 1]);
  });

  /** what one frame added to machine health's [late, skipped] */
  const counted = (f: () => void) => { const a = gateEngineCounts(); f(); const b = gateEngineCounts(); return [b.late - a.late, b.skipped - a.skipped]; };

  it.each([[0, [0, 0]], [0.8, [1, 3]]] as const)('openings a stall jumps count as skipped only when they would have sent: REPEAT every ¼ beat at %s [S3]', (level, want) => {
    const r = playing([edgeRoute('q', { gate: gateOf({ length: beats(0.125), repeat: every(0.25) }) })]);
    r.source = () => level;
    r.until(1.0);                                                 // a ⅛-beat window every 125 ms from 0.012 s: 8 fired
    expect(counted(() => r.frame(400))).toEqual(want);            // → 1.4 s: 1.012, 1.137 and 1.262 jumped, 1.387 opens late
    expect(r.of('q', 'open')).toHaveLength(level > 0 ? 9 : 0);
  });

  it.each([[false, [0, 0]], [true, [0, 3]]] as const)('a DECK·HIT stall over three hits, the deck on air: %s — off air its hits open at 0, so none counts [S3]', (onAir, want) => {
    deckVisuals();
    rig = edgeRig();
    const r = rig;
    r.routes = [engineRoute(edgeRoute('h', { src: 'DECK 1·HIT', curve: 'deck:1:hit', gate: gateOf({ length: beats(0.25) }) }))];
    deckSnapshot(r.perf.now(), { positionSec: 2.2, onAir, track: { trackKey: 'hits', waveform: '3band' } as never }, true);
    try {
      r.run(0.1);                                                 // ~2.3 s
      expect(counted(() => r.frame(1600))).toEqual(want);         // → ~3.9 s: hits at 2.5, 3.0 and 3.5 jumped, 3.5's window over
      r.run(0.2);                                                 // 4.0
      expect(r.of('h', 'open')).toHaveLength(onAir ? 1 : 0);
    } finally { resetDecks(); }
  });
});

describe('a gate with nothing to open it', () => {
  it('a gated route whose source is missing never opens; a gate with no trigger stays closed', () => {
    const r = playing([
      edgeRoute('miss', { gate: gateOf({ length: beats(0.5), repeat: every(1) }) }),
      edgeRoute('none', { gate: gateOf({ length: beats(0.5), repeat: null }) }),
    ], {}, [{ missing: true }]);
    expect(r.routes[1].cg.trigger).toBeNull();
    r.until(3);
    expect(r.edges).toEqual([]);
    expect(gateViewOf('miss')).toEqual({ open: false, value: null, why: 'missing' });
    expect(gateViewOf('none')).toEqual({ open: false, value: null, why: 'no-trigger' });
  });

  it('a song with no beat grid: closed (no-grid), and one LOG line naming the song', () => {
    const A = edgeAnalysis(20);
    A.beats = []; A.downbeats = [];
    const mark = logEntries().length;
    const r = playing([edgeRoute('beat', ON_BEAT), edgeRoute('bar', { src: 'ON·BAR', curve: 'on:bar' })], { A });
    r.run(1);
    expect(r.edges).toEqual([]);
    expect(gateViewOf('beat')!.why).toBe('no-grid');
    expect(logEntries().slice(mark).filter((e) => e.msg === 'GATE · "Edge Song" has no beat grid — its gated routes stay closed until it is analysed' && e.level === 'warn')).toHaveLength(1);
  });

  it('an idle engine reads no clock beyond its journal', () => {
    rig = edgeRig();
    const spy = vi.spyOn(useTransport, 'getState');
    for (let i = 0; i < 5; i++) advanceGates([], rig.reader, 2000 + i * 16, 1);
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });

  it('gateReport: open or why not, the clock, and the time to the next opening while it runs', () => {
    const r = playing([edgeRoute('beat', ON_BEAT)]);
    r.until(beatSec(2) + 0.2);
    expect(gateReport('beat')).toEqual({ open: false, why: 'between', clock: 'the song\'s grid', nextOpenInSec: expect.closeTo(beatSec(3) - now(), 6) });
    r.until(beatSec(3) + 0.01);
    expect(gateReport('beat')!.open).toBe(true);
    expect(gateReport('nope')).toBeNull();
  });
});

// ---------- on the wire: gateRuntime sends what the engine returns, at once ----------

describe('on the wire', () => {
  let L: LiveRig | null = null;
  afterEach(() => { L?.stop(); L = null; });
  /** liveRig with these routes, one frame while stopped, then playing from 0 s */
  const live = (routes: Mapping[], set: Parameters<typeof liveRig>[1] = {}): LiveRig => { L = liveRig(routes, set); L.frame(); play(); return L; };
  const dmxOf = (f: LiveFrame) => f.events.filter((e): e is Extract<WireEvent, { kind: 'dmx' }> => e.kind === 'dmx');

  it('D1: with a 500 ms Send interval the edge is in the batch of the frame it is crossed', () => {
    const frames = live([edgeRoute('beat', ON_BEAT)], { oscMs: 500 }).runTo(3);
    for (let n = 1; n <= 5; n++) {
      expect(oscTo(frameAt(frames, beatSec(n)).events, '/e/beat').map((p) => p.args)).toEqual([[{ f: 1 }]]);
      expect(oscTo(frameAt(frames, beatSec(n) + 0.125).events, '/e/beat').map((p) => p.args)).toEqual([[{ f: 0 }]]);
    }
    expect(oscTo(frames.flatMap((f) => f.events), '/e/beat')).toHaveLength(12);       // beats 1–6, nothing else: EDGES never streams
  });

  it('STREAM: the value while open and 0 while closed — and the opening and the closing leave at once', () => {
    const r = live([edgeRoute('s', { gate: gateOf({ length: beats(0.5), repeat: every(1), send: 'stream' }) })], { oscMs: 200 });
    const frames: (LiveFrame & { open: boolean })[] = [];
    while (now() < 4) { const f = r.frame(); frames.push({ ...f, open: !!gateViewOf('s')?.open }); }
    for (const f of frames) for (const p of oscTo(f.events, '/e/s')) expect(p.args).toEqual([{ f: f.open ? 0.625 : 0 }]);
    for (let n = 2; n <= 7; n++) {
      expect(oscTo(frameAt(frames, beatSec(n)).events, '/e/s').map((p) => p.args)).toContainEqual([{ f: 0.625 }]);
      expect(oscTo(frameAt(frames, beatSec(n) + 0.25).events, '/e/s').map((p) => p.args)).toContainEqual([{ f: 0 }]);
    }
  });

  it.each([['a 16 ms Send interval', false], ['a destination RATE of 120 Hz', true]])('EDGES: one value at the opening and one 0 at the closing, nothing between — at %s (R3, G8)', (_, rated) => {
    const dests = [{ on: true, name: 'TouchDesigner', host: '127.0.0.1', port: '9000', ...(rated ? { rateHz: 120 } : {}) }];
    L = liveRig([edgeRoute('edges', { gate: gateOf({ length: beats(0.5), repeat: every(1) }) }), edgeRoute('plain')], { oscMs: 16, dests });
    L.rated = rated;
    L.frame(); play();
    const all = L.runTo(4).flatMap((f) => f.events);
    expect(oscTo(all, '/e/plain').length).toBeGreaterThan(100);                     // the stream runs
    expect(oscTo(all, '/e/edges').map((p) => (p.args[0] as { f: number }).f)).toEqual(Array(8).fill([0.625, 0]).flat());   // beats 1–8
  });

  it('EDGES with an opening of 0 sends nothing — at the open or at the close (N6)', () => {
    live([edgeRoute('zero', { curve: 'low', src: 'AN·LOW', gate: gateOf({ length: beats(0.5), repeat: every(1) }) })]).runTo(3);
    expect(oscTo(wire.events, '/e/zero')).toEqual([]);
  });

  it('MIDI NOTE: one note-on / note-off pair an opening, velocity from the value; a value of 0 plays no note', () => {
    live([
      edgeRoute('kick', { ...ON_BEAT, kind: 'MIDI', addr: 'MIDI NOTE 36 · ch 10' }),
      edgeRoute('half', { kind: 'MIDI', addr: 'MIDI NOTE 38 · ch 10', gate: gateOf({ length: beats(0.5), repeat: every(2) }) }),
      edgeRoute('mute', { kind: 'MIDI', curve: 'low', src: 'AN·LOW', addr: 'MIDI NOTE 40 · ch 10', gate: gateOf({ length: beats(0.5), repeat: every(1) }) }),
    ]).runTo(beatSec(5) - 0.01);
    const bytes = midiBytes('Notes');
    expect(bytes.filter((b) => b[1] === 36)).toEqual(Array(4).fill([[0x99, 36, 127], [0x89, 36, 0]]).flat());
    expect(bytes.filter((b) => b[1] === 38)).toEqual([[0x99, 38, 79], [0x89, 38, 0], [0x99, 38, 79], [0x89, 38, 0]]);   // round(0.625 · 127)
    expect(bytes.filter((b) => b[1] === 40)).toEqual([]);
    expect(noteInvariant()).toBe('');
  });

  it('DMX: a frame an edge while ROUTING streams — best effort, never retried (N7)', () => {
    const frames = live([edgeRoute('dmx', { ...ON_BEAT, kind: 'DMX', addr: 'Art-Net U1 · Ch 1' })], { oscMs: 1000 }).runTo(beatSec(4));
    for (let n = 1; n <= 3; n++) {
      const open = dmxOf(frameAt(frames, beatSec(n)));
      expect(open.map((e) => dmxChannel(e.frames, 1, 1))).toEqual([255]);
      expect(dmxOf(frameAt(frames, beatSec(n) + 0.125)).map((e) => dmxChannel(e.frames, 1, 1))).toEqual([0]);
    }
  });

  it('DMX at a 16 ms Send interval: an edge\'s frame inside the 25 ms floor is dropped, never sent later — the stream shows the level', () => {
    L = liveRig([edgeRoute('dmx', { ...ON_BEAT, kind: 'DMX', addr: 'Art-Net U1 · Ch 1' })], { oscMs: 16 });
    L.perf.at(60_000);                                            // past any DMX frame an earlier test sent (the 25 ms floor)
    L.frame(); play();
    const frames = L.runTo(beatSec(3));
    expect(frames.every((f) => dmxOf(f).length <= 1)).toBe(true);
    expect(frames.some((f) => dmxOf(f).some((e) => dmxChannel(e.frames, 1, 1) === 255))).toBe(true);
  });
});