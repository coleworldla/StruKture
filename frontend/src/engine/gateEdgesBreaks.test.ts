/**
 * BEAT GATES [0.42.0] — breaks (D8, N3, R1, R2): a seek fires none of the openings it jumps over but the one it lands on
 * (within LAND_TOL_SEC); DECK SYNC's and TC FOLLOW's nudges are continuous; a loop folds its wrap in — each bar once a
 * pass, never twice at the wrap; the TEMPO slider is no seek; a pause closes at once in its own task and a resume does
 * not reopen; a scrub, the song's end, a song switch and a paused locate behave; a clock moved by a path nothing records
 * re-arms; and a deck's clock stops, re-arms and corrects as a deck does, plays from its cue however late DECK SYNC
 * says so, resumes a pause without a beat twice, and lands a CUE, a hot cue or a needle search.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { collectOutputs, frameIndex, routingStreaming, setMappings, type Mapping } from './routing';
import { gateFrame, startGateEngine } from './gateRuntime';
import { gateViewOf } from './gateState';
import { gateEngineCounts } from './gateEdges';
import { now, pause, play, restorePosition, scrubEnd, scrubMove, scrubStart, seekTo, setBuffer, setRateLive, setRateV, useTransport, withJumpCause } from './clock';
import { E, setActiveSong, songDataFor } from './state';
import { noteSongSwitch } from './transportReading';
import { applyTempoMap } from './tempoMap';
import { deckPlayhead, deckSourceVal } from './deckWave';
import type { DjDeck } from './deckMatch';
import { useSettings } from '@/settings/settings';
import { LS, writeNumber } from '@/persist/local';
import { beatSec, beats, deckSnapshot, deckVisuals, edgeAnalysis, edgeRig, edgeRoute, edgeSong, engineRoute, every, gateOf, openTimes, resetDecks, type EdgeRig } from '@/test/gateEdgesKit';

/** an AudioContext whose clock the test moves by hand (the clock standing still after play) */
class HandAudioContext {
  static last: HandAudioContext | null = null;
  currentTime = 0;
  outputLatency = 0.02;
  destination = {};
  state = 'running';
  constructor() { HandAudioContext.last = this; }
  resume() { return Promise.resolve(); }
  createBufferSource() { return { buffer: null, playbackRate: { value: 1, setValueAtTime() {} }, onended: null, connect: (n: unknown) => n, start() {}, stop() {} }; }
}
vi.stubGlobal('AudioContext', HandAudioContext);

const F60 = 1000 / 60;
const HALF = gateOf({ length: beats(0.5), repeat: every(1) });          // a ½-beat window on every beat
let rig: EdgeRig | null = null;
afterEach(() => { rig?.stop(); rig = null; setBuffer(null); });

function playing(routes: Mapping[], opts: Parameters<typeof edgeRig>[0] = {}, at = 0): EdgeRig {
  rig = edgeRig(opts);
  rig.routes = routes.map((m) => engineRoute(m));
  if (at) seekTo(at);
  rig.frame();
  play();
  return rig;
}
/** the beat number an edge's frame came after (gateAnalysis: beat n at 0.137 + (n − 1) · 0.5) */
const beatOf = (t: number) => Math.floor((t - 0.137) / 0.5 + 1e-6) + 1;
const openBeats = (r: EdgeRig, id: string) => openTimes(r, id).map(beatOf);
const flush = () => Promise.resolve();

describe('a locate (D8)', () => {
  it('forward: the beats jumped over never fire, an open window closes first; an edge at the landing or 15 ms before it fires, 25 ms before it does not', () => {
    const r = playing([edgeRoute('g', { gate: HALF })]);
    r.until(beatSec(2) + 0.05);
    expect(gateViewOf('g')!.open).toBe(true);
    seekTo(beatSec(10));
    expect(r.frame().map((e) => [e.edge, e.why])).toEqual([['close', 'seek'], ['open', 'fire']]);
    r.until(beatSec(11) + 0.1);
    seekTo(beatSec(20) + 0.015);
    r.frame();
    r.until(beatSec(21) - 0.1);
    seekTo(beatSec(30) + 0.025);
    r.until(beatSec(31) + 0.05);
    expect(openBeats(r, 'g')).toEqual([1, 2, 10, 11, 20, 31]);
  });

  it('backward: the beats played again fire again', () => {
    const r = playing([edgeRoute('g', { gate: HALF })]);
    r.until(beatSec(6) + 0.3);
    seekTo(beatSec(3) - 0.1);
    r.until(beatSec(6) + 0.3);
    expect(openBeats(r, 'g')).toEqual([1, 2, 3, 4, 5, 6, 3, 4, 5, 6]);
  });

  it('onto a section start: ON·SECTION fires there', () => {
    const r = playing([edgeRoute('sec', { src: 'ON·SECTION', curve: 'on:section' })], {}, 5);
    r.run(0.5);
    expect(r.of('sec', 'open')).toHaveLength(0);                   // a play from 5 s resumes inside section A: nothing fires
    seekTo(20);
    const got = r.frame();
    expect(got.filter((e) => e.edge === 'open')).toHaveLength(1);
    expect(r.of('sec', 'open')).toHaveLength(1);
  });

  it('a paused locate onto a bar line, then play: that bar fires', () => {
    const r = playing([edgeRoute('bar', { src: 'ON·BAR', curve: 'on:bar' })], {}, 1);
    r.run(0.2);
    pause();
    r.frame();
    seekTo(beatSec(9));                                            // bar 3's downbeat
    r.frame();
    play();
    r.frame();
    expect(openTimes(r, 'bar').map(beatOf)).toEqual([9]);
  });
});

describe('a follower\'s nudge is continuous', () => {
  it.each([['deck'], ['chase']] as const)('%s: +0.12 s across a beat fires it once, −0.12 s after a beat never again, +0.45 s is still a nudge, +0.8 s is a locate', (cause) => {
    const r = playing([edgeRoute('g', { gate: HALF })]);
    const nudge = (d: number) => withJumpCause(cause, () => seekTo(now() + d));
    r.until(beatSec(4) - 0.05);
    nudge(0.12);                                                   // across beat 4
    r.until(beatSec(5) + 0.05);
    nudge(-0.12);                                                  // back before beat 5, which fired
    r.until(beatSec(7) - 0.2);
    nudge(0.45);                                                   // across beat 7
    r.until(beatSec(9) - 0.2);
    nudge(0.8);                                                    // to beat 10 + 0.1: a locate — 9 and 10 jumped
    r.until(beatSec(12) + 0.05);
    expect(openBeats(r, 'g')).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 11, 12]);
    expect(r.of('g', 'close').filter((e) => e.why === 'seek')).toHaveLength(0);       // beat 8's window was over by then
  });
});

describe('several openings crossed in one frame (X25)', () => {
  it('a nudge across three ¼-beat steps fires each, oldest first, nothing skipped', () => {
    const r = playing([edgeRoute('s', { gate: gateOf({ length: beats(1 / 16), repeat: every(0.25) }) })]);
    r.until(beatSec(3) + 0.01);
    const c0 = gateEngineCounts(), n0 = r.edges.length;
    withJumpCause('deck', () => seekTo(now() + 0.4));
    r.frame();
    const got = r.edges.slice(n0);
    // beat 3's own window ends, then 1.262, 1.387 and 1.512, each a window between two frames
    expect(got.map((e) => [e.edge, e.why])).toEqual([['close', 'natural'], ...Array(3).fill([['open', 'fire'], ['close', 'natural']]).flat()]);
    expect(gateEngineCounts().skipped).toBe(c0.skipped);
  });

  it('more than four: the oldest three and the newest fire, the ones between count as skipped', () => {
    const A = edgeAnalysis(20, [{ start: 0, bpm: 180, anchor: 0 }]);   // ¼ beat = 1/12 s
    const r = playing([edgeRoute('s', { gate: gateOf({ length: beats(1 / 16), repeat: every(0.25) }) })], { A });
    r.until(1.01);
    const prev = now(), c0 = gateEngineCounts();
    withJumpCause('chase', () => seekTo(prev + 0.45));
    const got = r.frame();
    const crossed = Math.floor(now() * 12 + 1e-9) - Math.floor(prev * 12 + 1e-9);
    expect(crossed).toBeGreaterThan(4);
    expect(got.filter((e) => e.edge === 'open')).toHaveLength(4);
    expect(gateEngineCounts().skipped - c0.skipped).toBe(crossed - 4);
  });
});

describe('a loop (N3)', () => {
  it('a bar-aligned 4-bar loop, 8 passes: ON·BAR 4 a pass, loopA once a pass, never twice at the wrap; a 1-bar note closes at the wrap and opens again at loopA', () => {
    const r = playing([
      edgeRoute('bar', { src: 'ON·BAR', curve: 'on:bar' }),
      edgeRoute('long', { src: 'ON·BAR', curve: 'on:bar', kind: 'MIDI', addr: 'MIDI NOTE 36 · ch 10', gate: gateOf({ length: { n: 1, unit: 'bar' } }) }),
    ], {}, 1.5);
    useTransport.setState({ loopOn: true, loopA: beatSec(5), loopB: beatSec(21) });   // bars 2–5
    const wraps: number[] = [];
    let last = now();
    while (wraps.length < 8) { r.frame(); if (now() < last) wraps.push(r.frames); last = now(); }
    r.until(beatSec(5) + 0.1);
    const bar = r.of('bar', 'open');
    const passes = [0, ...wraps].map((w, i, all) => bar.filter((e) => e.frame >= w && e.frame < (all[i + 1] ?? Infinity)).length);
    expect(passes).toEqual([4, 4, 4, 4, 4, 4, 4, 4, 1]);           // the first pass from bar 2's line; the ninth only begun
    for (const w of wraps) {
      expect(r.of('bar', 'open').filter((e) => e.frame === w).map((e) => beatOf(e.t))).toEqual([5]);
      expect(r.of('long').filter((e) => e.frame === w).map((e) => [e.edge, e.why])).toEqual([['close', 'loop'], ['open', 'fire']]);
    }
    expect(r.of('bar', 'open').every((e) => beatOf(e.t) !== 21)).toBe(true);
  });

  it('loopB 5 ms after a downbeat: that bar never fires before the wrap; loopA 15 ms after a downbeat: the landing fires it', () => {
    const r = playing([edgeRoute('bar', { src: 'ON·BAR', curve: 'on:bar' })], {}, 1.5);
    useTransport.setState({ loopOn: true, loopA: beatSec(5) + 0.015, loopB: beatSec(13) + 0.005 });
    r.run(20);
    const bars = openTimes(r, 'bar').map(beatOf);
    expect(bars.slice(0, 7)).toEqual([5, 9, 5, 9, 5, 9, 5]);       // bar 2 at each landing, bar 3; bar 4 (beat 13) never
    expect(bars).not.toContain(13);
  });

  it('an edge 30 ms before loopB, crossed between the last frame and the wrap, still fires — then loopA\'s', () => {
    const r = playing([edgeRoute('bar', { src: 'ON·BAR', curve: 'on:bar' })], {}, 1.5);
    useTransport.setState({ loopOn: true, loopA: beatSec(5), loopB: beatSec(13) + 0.03 });
    r.until(beatSec(13) - 0.06);
    r.frame((beatSec(13) - 0.01 - now()) * 1000);                  // the last frame before the wrap: 10 ms before the downbeat
    const wrap = r.frame(45);                                      // 35 ms past it — past loopB: the wrap
    expect(wrap.map((e) => [e.edge, e.why])).toEqual([['open', 'fire'], ['close', 'loop'], ['open', 'fire']]);
  });

  it('paused, a locate past loopB, then play: the wrap on the first frame lands on loopA — none of the beats the locate jumped fire, none skipped', () => {
    const r = playing([edgeRoute('beat', { src: 'ON·BEAT', curve: 'on:beat' })]);
    useTransport.setState({ loopOn: true, loopA: beatSec(2), loopB: beatSec(10) });
    r.until(beatSec(3) + 0.1);
    pause();
    r.run(0.2);
    seekTo(beatSec(12) + 0.1);                                     // a click past the loop's end while paused
    r.run(0.2);
    const c0 = gateEngineCounts();
    play();
    r.frame();                                                     // applyLoop wraps to loopA in this frame
    r.until(beatSec(2) + 0.2);
    expect(openBeats(r, 'beat')).toEqual([1, 2, 3, 2]);
    expect(gateEngineCounts().skipped).toBe(c0.skipped);
  });

  it('paused just before loopB, then play: the pass that ended still fires up to the wrap, then loopA', () => {
    const r = playing([edgeRoute('beat', { src: 'ON·BEAT', curve: 'on:beat' })]);
    useTransport.setState({ loopOn: true, loopA: beatSec(2), loopB: beatSec(10) + 0.03 });
    r.until(beatSec(10) - 0.05);
    while (now() < beatSec(10) - 0.01 - 1e-9) r.frame(1);
    pause();
    r.run(0.2);
    play();
    r.frame(45);                                                   // 35 ms past beat 10, past loopB: the wrap
    r.until(beatSec(2) + 0.2);
    expect(openBeats(r, 'beat')).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 2, 2]);   // beat 10 in the wrap's frame, then loopA's
  });
});

describe('the TEMPO slider is no seek', () => {
  it('mid-window: no close, no fire again — and the window ends at its beat, later at a slower rate; setRateLive is continuous too', () => {
    const r = playing([edgeRoute('g', { gate: HALF })]);
    r.until(beatSec(3) + 0.05);
    const n = r.edges.length;
    setRateV(50);
    r.frame();
    setRateLive(0.6);
    r.frame();
    expect(r.edges.length).toBe(n);
    const wall0 = r.perf.now();
    r.until(beatSec(3) + 0.26);
    const close = r.of('g', 'close').at(-1)!;
    expect(close.why).toBe('natural');
    expect(close.t).toBeGreaterThanOrEqual(beatSec(3) + 0.25 - 1e-9);
    expect(r.perf.now() - wall0).toBeGreaterThan(250);              // 0.21 s of song at ×0.5–×0.6 takes longer
    expect(openBeats(r, 'g')).toEqual([1, 2, 3]);
  });
});

describe('a pause, a stop, a scrub (R1)', () => {
  it('a pause mid-window closes it once, in the pause\'s own task; a resume at the same place does not reopen, and the next beat fires', async () => {
    const r = playing([edgeRoute('g', { gate: HALF })]);
    r.until(beatSec(3) + 0.1);
    pause();
    await flush();
    expect(r.edges.at(-1)).toMatchObject({ edge: 'close', why: 'stopped', frame: -1, value: 0 });
    expect(gateViewOf('g')).toEqual({ open: false, value: null, why: 'stopped' });
    r.run(0.5);
    play();
    r.until(beatSec(4) + 0.05);
    expect(openBeats(r, 'g')).toEqual([1, 2, 3, 4]);
    expect(r.of('g', 'close').filter((e) => e.why === 'stopped')).toHaveLength(1);
  });

  it('a pause right after a beat fired, then play: it never fires again', () => {
    const r = playing([edgeRoute('beat', { src: 'ON·BEAT', curve: 'on:beat' })]);
    r.until(beatSec(3));
    pause();
    r.frame();
    play();
    r.until(beatSec(4) - 0.05);
    expect(openBeats(r, 'beat')).toEqual([1, 2, 3]);
  });

  it.each([[16], [50]])('a pause 10 ms before a beat, then play with the first frame %s ms later: that beat fires', (firstMs) => {
    const r = playing([edgeRoute('g', { gate: HALF })]);
    r.until(beatSec(5) - 0.03);
    while (now() < beatSec(5) - 0.01 - 1e-9) r.frame(1);
    pause();
    r.run(0.3);
    play();
    r.frame(firstMs);
    r.until(beatSec(6) + 0.05);
    expect(openBeats(r, 'g')).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it('the session\'s first play, from a locate onto a beat while stopped, with the first frame 40 ms later: that beat fires', () => {
    rig = edgeRig();
    const r = rig;
    r.routes = [engineRoute(edgeRoute('g', { gate: HALF }))];
    r.frame();
    seekTo(beatSec(5));
    r.frame();
    play();
    r.frame(40);
    r.until(beatSec(6) + 0.05);
    expect(openBeats(r, 'g')).toEqual([5, 6]);
  });

  it('the first play from 0 of a fresh song fires bar 1 and the first section', () => {
    const r = playing([edgeRoute('bar', { src: 'ON·BAR', curve: 'on:bar' }), edgeRoute('sec', { src: 'ON·SECTION', curve: 'on:section' })]);
    r.until(0.3);
    expect(openTimes(r, 'bar').map(beatOf)).toEqual([1]);
    expect(openTimes(r, 'sec')).toEqual([expect.closeTo(1 / 60, 9)]);
  });

  it('a scrub while playing: closed at its start; its release is a landing', async () => {
    const r = playing([edgeRoute('g', { gate: HALF })]);
    r.until(beatSec(2) + 0.1);
    const el = document.createElement('div');
    const at = (x: number) => ({ currentTarget: el, clientX: x, pointerId: 1 }) as unknown as PointerEvent;
    scrubStart(at(10), (px) => px / 10);
    await flush();
    expect(r.edges.at(-1)).toMatchObject({ edge: 'close', why: 'stopped' });
    r.run(0.2);
    scrubMove(at(beatSec(20) * 10));
    r.run(0.2);
    scrubEnd();
    r.frame();
    expect(openBeats(r, 'g')).toEqual([1, 2, 20]);
  });

  it('the song\'s end closes an open window', () => {
    const r = playing([edgeRoute('g', { gate: gateOf({ length: beats(1), repeat: every(1) }) })], { A: edgeAnalysis(10) }, 9.5);
    r.run(1);
    expect(useTransport.getState().playing).toBe(false);
    expect(r.of('g').map((e) => [e.edge, e.why])).toEqual([['open', 'fire'], ['close', 'stopped']]);
  });

  it('a clock moved by a path nothing records re-arms where it lands, firing none it jumped', () => {
    const r = playing([edgeRoute('g', { gate: HALF })]);
    r.until(2.05);
    writeNumber(LS.pos, 10);
    restorePosition();                                             // offset 0 → 10 while playing: now() jumps 10 s
    r.frame();
    r.until(13);
    expect(openBeats(r, 'g')).toEqual([1, 2, 3, 4, 25, 26]);     // landed at 12.07 s: beat 24 (11.637) counts as fired
  });

  it('the audio clock standing still for 300 ms after play: no re-arm, no beat twice', () => {
    rig = edgeRig();
    const r = rig;
    r.routes = [engineRoute(edgeRoute('beat', { src: 'ON·BEAT', curve: 'on:beat' }))];
    setBuffer({ duration: 40, numberOfChannels: 1, length: 40 * 44100, sampleRate: 44100 } as unknown as AudioBuffer);
    seekTo(beatSec(2) - 0.1);
    r.frame();
    play();
    const ctx = HandAudioContext.last!;
    r.run(0.3);                                                    // the context has not started yet
    for (let i = 0; i < 90; i++) { ctx.currentTime += F60 / 1000; r.frame(); }
    expect(openBeats(r, 'beat')).toEqual([2, 3, 4]);
    expect(r.of('beat', 'close').map((e) => e.why)).toEqual(['natural', 'natural', 'natural']);
  });
});

describe('the song\'s grid and sections change, the song switches', () => {
  it('applyTempoMap while playing: re-armed — the open window closes, nothing fires that frame, the new grid\'s beats fire on', () => {
    const r = playing([edgeRoute('g', { gate: HALF })]);
    r.until(beatSec(3) + 0.05);
    applyTempoMap(E.A!, [{ start: 0, bpm: 120, anchor: 0.2 }]);    // lines at 0.2 + 0.5k
    expect(r.frame().map((e) => [e.edge, e.why])).toEqual([['close', 'rearm']]);
    r.until(2.3);
    expect(openTimes(r, 'g').at(-1)).toBeGreaterThanOrEqual(2.2 - 1e-9);
    expect(openTimes(r, 'g')).toHaveLength(5);                     // beats 1–3, then the new lines at 1.7 and 2.2 s
  });

  it('a section inserted before the playhead: ON·SECTION does not fire for it; the next start does', () => {
    const A = edgeAnalysis(40);
    A.sections = [{ start: 0, end: 10, name: 'A', e: 0, color: '' }, { start: 10, end: 30, name: 'B', e: 0, color: '' }, { start: 30, end: 40, name: 'C', e: 0, color: '' }];
    const r = playing([edgeRoute('sec', { src: 'ON·SECTION', curve: 'on:section' })], { A }, 12);
    r.run(0.5);
    const n = r.of('sec', 'open').length;
    A.sections.splice(0, 1, { start: 0, end: 5, name: 'A', e: 0, color: '' }, { start: 5, end: 10, name: 'A2', e: 0, color: '' });
    r.run(0.5);
    expect(r.of('sec', 'open').length).toBe(n);
    seekTo(29.5);
    r.until(30.2);
    expect(openTimes(r, 'sec').at(-1)).toBeGreaterThanOrEqual(30);
  });

  it('a song switch: closed from noteSongSwitch until the engine takes the song, then a landing', () => {
    const r = playing([edgeRoute('g', { gate: HALF })]);
    r.until(beatSec(3) + 0.05);
    noteSongSwitch('next-song');
    expect(r.frame().map((e) => [e.edge, e.why])).toEqual([['close', 'switching']]);
    r.run(0.6);
    expect(gateViewOf('g')!.why).toBe('switching');
    const B = edgeAnalysis(40);
    songDataFor('next-song').analysis = B;
    seekTo(beatSec(8));
    setActiveSong('next-song');
    const got = r.frame();
    expect(got.map((e) => [e.edge, e.why])).toEqual([['open', 'fire']]);   // landed on beat 8 of the new song
    expect(openBeats(r, 'g')).toEqual([1, 2, 3, 8]);
  });

  it('DECK SYNC FOLLOW paused the transport on an unknown track while a deck plays: song gates closed, a STREAM gated route streams 0 (R2, G1)', () => {
    const { perf } = edgeSong();
    const set0 = useSettings.getState().set;
    useSettings.setState({ set: { ...set0, dests: [{ on: true, name: 'TouchDesigner', host: '127.0.0.1', port: '9000' }] } });
    deckSnapshot(perf.now(), { positionSec: 30, track: { trackKey: 'unknown' } as DjDeck['track'] });
    setMappings([edgeRoute('s', { gate: gateOf({ length: beats(0.5), repeat: every(1), send: 'stream' }) })]);
    const stop = startGateEngine();
    try {
      play(); for (let i = 0; i < 20; i++) { perf.step(F60); gateFrame(now(), perf.now()); }
      pause();                                                     // FOLLOW pauses: the deck's track is not in the set list
      for (let i = 0; i < 5; i++) { perf.step(F60); gateFrame(now(), perf.now()); }
      expect(routingStreaming(false)).toBe(true);                  // the deck still makes ROUTING stream
      expect(gateViewOf('s')).toMatchObject({ open: false, why: 'stopped' });
      const t = now();
      const out = collectOutputs(t, frameIndex(t), { natOsc: false, blackout: false });
      expect(out.packets.find((p) => p.address === '/e/s')!.args).toEqual([{ f: 0 }]);
    } finally { stop(); perf.restore(); resetDecks(); useSettings.setState({ set: set0 }); }
  });
});

// ---------- a deck's clock ----------

describe('a DECK· route on its deck\'s grid', () => {
  /** the deck as the next snapshot says it is, now */
  const snapshot = (r: EdgeRig, o: Partial<DjDeck>) => deckSnapshot(r.perf.now(), o);
  /** where the deck clock has the deck (DECK·'s own playhead but for a CDJ-3000 that says whether its packets move on) */
  const pos = (r: EdgeRig) => deckPlayhead(1, r.perf.now())!.clock.pos;
  const ROUTE = edgeRoute('d', { src: 'DECK 1·LEVEL', curve: 'deck:1:level', gate: gateOf({ length: beats(0.25), repeat: every(1) }) });
  /** a rig with the deck route, the song stopped (the deck clock alone), the deck at `at` and playing */
  function deckRig(at: number, o: Partial<DjDeck> = {}, ahead = 0): EdgeRig {
    deckVisuals(ahead);
    rig = edgeRig();
    rig.routes = [engineRoute(ROUTE)];
    snapshot(rig, { positionSec: at, ...o });
    rig.frame();
    return rig;
  }
  /** frames until the deck's playhead reaches `p` */
  const deckUntil = (r: EdgeRig, p: number) => { for (let i = 0; i < 10000 && pos(r) < p; i++) r.frame(); };
  const deckOpens = (r: EdgeRig) => r.of('d', 'open').length;
  afterEach(resetDecks);

  it('its stop, a deck not heard for a second, and an unknown position each close it', () => {
    for (const o of [{ playing: false }, { seenAgeMs: 1200 }, { positionKnown: false }] as Partial<DjDeck>[]) {
      const r = deckRig(1.9);
      deckUntil(r, 2.05);
      expect(gateViewOf('d')!.open).toBe(true);
      snapshot(r, { positionSec: pos(r), ...o });
      expect(r.frame().map((e) => [e.edge, e.why])).toEqual([['close', 'deck-stopped']]);
      expect(gateViewOf('d')!.why).toBe('deck-stopped');
      r.stop(); rig = null;
    }
  });

  it('a play from a cue on a beat fires that beat; a hot cue lands (none jumped fire); a track change re-arms', () => {
    const r = deckRig(4.0, { playing: false });
    r.run(0.2);
    snapshot(r, { positionSec: 4.0 });                             // PLAY from the cue at 4.0 s, a beat
    expect(r.frame().map((e) => e.edge)).toEqual(['open']);
    deckUntil(r, 5.3);
    const n = deckOpens(r);
    snapshot(r, { positionSec: 12.0 });                            // hot cue to 12.0 s
    expect(r.frame().map((e) => e.edge)).toEqual(['open']);       // 12.0 itself, nothing from 5.5 to 11.5
    expect(deckOpens(r)).toBe(n + 1);
    deckUntil(r, 12.3);
    snapshot(r, { positionSec: pos(r), track: { trackKey: 'd2', waveform: '3band' } as DjDeck['track'] });
    expect(r.frame()).toEqual([]);                                 // another track: re-armed where it is
    deckUntil(r, 13.05);
    expect(deckOpens(r)).toBe(n + 3);                              // 12.5 and 13.0 on the new track
  });

  it.each([[20], [60], [100]])('the first snapshot saying PLAYING comes %s ms after the start: a play from a cue on a beat still fires it, and so does a resume just before one', (lagMs) => {
    const r = deckRig(4.0, { playing: false });
    r.run(0.3);
    snapshot(r, { positionSec: 4.0 + lagMs / 1000 });              // the player left the cue lagMs before DECK SYNC asked
    r.frame();
    deckUntil(r, 5.45);
    expect(deckOpens(r)).toBe(3);                                  // 4.0, 4.5 and 5.0
    const at = pos(r);
    snapshot(r, { positionSec: at, playing: false });              // paused just before 5.5
    r.run(0.3);
    snapshot(r, { positionSec: at + lagMs / 1000 });
    r.frame();
    deckUntil(r, 6.05);
    expect(deckOpens(r)).toBe(5);                                  // 5.5 and 6.0
  });

  it('a hot cue from a pause lands where it plays: none of the beats between fire', () => {
    const r = deckRig(4.0, { playing: false });
    r.run(0.3);
    snapshot(r, { positionSec: 12.0 });                            // hot cue to 12.0 s, playing
    r.frame();
    deckUntil(r, 12.3);
    expect(deckOpens(r)).toBe(1);                                  // 12.0 only
  });

  /** the deck paused at `at` as DECK SYNC says so, asked again after `wait` s (every 100 ms while paused), then `poll` s on */
  const pauseAt = (r: EdgeRig, at: number, wait = 0.3, poll = 0.1) => {
    snapshot(r, { positionSec: at, playing: false });
    r.run(wait);
    snapshot(r, { positionSec: at, playing: false });
    r.run(poll);
  };

  it.each([[5], [10], [19]])('paused %s ms after a beat that fired, the clock run on past it until DECK SYNC said so, then played at the same spot 60 ms late: that beat never fires again; a resume just before a beat fires it [S1]', (ms) => {
    const r = deckRig(4.2);
    const stop = 5.0 + ms / 1000;                                  // the player stopped here, just after 5.0
    deckUntil(r, stop + 0.03);
    snapshot(r, { positionSec: pos(r) });                          // its last PLAYING word, a packet past the stop
    deckUntil(r, 5.15);                                            // the clock runs on until the pause is heard
    expect(deckOpens(r)).toBe(2);                                  // 4.5 and 5.0
    pauseAt(r, stop);
    snapshot(r, { positionSec: stop + 0.06 });                     // PLAY where it stood, the word 60 ms late
    r.frame();
    deckUntil(r, 5.45);
    expect(deckOpens(r)).toBe(2);                                  // 5.0 not again
    snapshot(r, { positionSec: pos(r) });
    deckUntil(r, 5.47);                                            // paused at 5.44, the clock 30 ms on — not past 5.5
    pauseAt(r, 5.44);
    snapshot(r, { positionSec: 5.44 + 0.06 });
    r.frame();
    deckUntil(r, 5.55);
    expect(deckOpens(r)).toBe(3);                                  // 5.5, once
  });

  it('CUE back to a beat while playing, then PLAY 60 ms late: the cue\'s beat fires again, and every beat after it', () => {
    const r = deckRig(4.2);
    deckUntil(r, 6.1);
    const n = deckOpens(r);                                        // 4.5 … 6.0
    snapshot(r, { positionSec: pos(r) });
    r.frame();
    pauseAt(r, 4.0);                                               // CUE: back to the cue at 4.0 s, paused
    snapshot(r, { positionSec: 4.06 });
    r.frame();
    expect(deckOpens(r)).toBe(n + 1);                              // 4.0
    deckUntil(r, 5.05);
    expect(deckOpens(r)).toBe(n + 3);                              // 4.5 and 5.0
  });

  describe('a CDJ-3000 that says whether its position packets move on [0.42.0]', () => {
    /** its jump count, where from, where to, and how old its packet is (the last packet is just now) */
    const jump = (seq: number, fromSec = 0, toSec = 0, ageMs = 0) => ({ seq, fromSec, toSec, ageMs: seq ? ageMs : null });
    const cdj = (o: Partial<DjDeck>): Partial<DjDeck> => ({ jump: jump(0), positionAgeMs: 0, moving: true, motionAgeMs: 1000, playChangeAgeMs: 5000, ...o });

    it('a CUE its status has not told closes the gate without sending the cue\'s beat; the PLAY after it — its status not told either — fires it once', () => {
      const r = deckRig(4.2, cdj({}));
      deckUntil(r, 6.05);
      const n = deckOpens(r);                                      // 4.5 … 6.0
      snapshot(r, cdj({ positionSec: 4.0, jump: jump(1, pos(r), 4.0) }));   // CUE: back to 4.0 — its own packet keeps the motion, the status still PLAYING
      expect(r.frame().map((e) => [e.edge, e.why])).toEqual([['close', 'deck-stopped']]);
      r.run(0.1);
      snapshot(r, cdj({ positionSec: 4.0, jump: jump(1, 6.05, 4.0, 100), moving: false, motionAgeMs: 70 }));   // the packets after it stand
      r.run(0.3);
      expect(deckOpens(r)).toBe(n);                                // nothing while it stands
      // PLAY: the packets move on after the status said PAUSED
      snapshot(r, cdj({ positionSec: 4.0, playing: false, playChangeAgeMs: 200, jump: jump(1, 6.05, 4.0, 400), moving: true, motionAgeMs: 0 }));
      expect(r.frame().map((e) => e.edge)).toEqual(['open']);     // 4.0
      deckUntil(r, 5.05);
      expect(deckOpens(r)).toBe(n + 3);                            // 4.0, 4.5 and 5.0
    });

    it('a PAUSE its status tells before the packets stand closes the gate at once; packets that stand after a PLAYING status close it too', () => {
      const r = deckRig(4.2, cdj({}));
      deckUntil(r, 5.3);
      expect(deckOpens(r)).toBe(2);                                // 4.5 and 5.0
      snapshot(r, cdj({ positionSec: 5.3, playing: false, playChangeAgeMs: 0 }));   // PAUSED, the packets still moving on
      expect(r.frame().map((e) => e.why)).toEqual([]);             // closed (its window had closed already)
      r.run(0.4);
      expect(deckOpens(r)).toBe(2);                                // 5.5 never sent while it stands
      snapshot(r, cdj({ positionSec: 5.3, playChangeAgeMs: 0 }));   // PLAY told at once
      r.frame();
      deckUntil(r, 5.55);
      expect(deckOpens(r)).toBe(3);                                // 5.5
      snapshot(r, cdj({ positionSec: pos(r), playChangeAgeMs: 300, moving: false, motionAgeMs: 0 }));   // the packets stand: a PAUSE not told yet
      r.run(0.6);
      expect(deckOpens(r)).toBe(3);                                // 6.0 never sent while it stands
    });

    it('a PLAY whose first packet moved less than three quarters of the run reads as a stand a few ms on: its run still starts where the deck stood, so the cue\'s beat fires', () => {
      const r = deckRig(4.0, cdj({ playing: false, moving: false }));
      r.run(0.3);
      snapshot(r, cdj({ positionSec: 4.0, playing: false, moving: false }));
      r.run(0.1);
      snapshot(r, cdj({ positionSec: 4.022, playing: false, moving: false }));   // PLAY: its first packet moved 22 ms of the 30
      r.run(0.04);
      snapshot(r, cdj({ positionSec: 4.052, playing: false, moving: true, motionAgeMs: 0 }));   // the next one moved on
      r.frame();
      deckUntil(r, 4.1);
      expect(deckOpens(r)).toBe(1);                                // 4.0
    });

    it('a jog back while paused, too slow to be told a jump, then PLAY: the beats it plays again fire [F2]', () => {
      const r = deckRig(4.2, cdj({}));
      deckUntil(r, 5.2);
      expect(deckOpens(r)).toBe(2);                                // 4.5 and 5.0
      snapshot(r, cdj({ positionSec: 5.2, moving: false, motionAgeMs: 0 }));
      r.run(0.2);
      snapshot(r, cdj({ positionSec: 4.9, moving: false, motionAgeMs: 0 }));   // the jog wheel took it back over 5.0
      r.run(0.2);
      snapshot(r, cdj({ positionSec: 4.75, moving: false, motionAgeMs: 100 }));
      r.run(0.2);
      snapshot(r, cdj({ positionSec: 4.75, moving: true, motionAgeMs: 0 }));   // PLAY
      r.frame();
      deckUntil(r, 5.3);
      expect(deckOpens(r)).toBe(3);                                // 5.0 again
    });

    it('a word off its run with no jump told lands where it says: none of the beats it jumped over fire, the one it lands on does', () => {
      const r = deckRig(4.2, cdj({}));
      deckUntil(r, 5.3);
      const n = deckOpens(r);
      snapshot(r, cdj({ positionSec: 12.0 }));                     // no jump told
      expect(r.frame().map((e) => e.edge)).toEqual(['open']);     // 12.0, nothing from 5.5 to 11.5
      deckUntil(r, 12.3);
      expect(deckOpens(r)).toBe(n + 1);
    });
  });

  it('a hot cue on a paused deck less than half a second ahead lands where it plays: the beat it jumps over never fires, one it lands on does [S2]', () => {
    const r = deckRig(4.2);
    deckUntil(r, 5.3);
    pauseAt(r, pos(r));                                            // paused at 5.3, after 5.0
    snapshot(r, { positionSec: 5.75 });                            // hot cue 0.45 s ahead, playing: over 5.5
    r.frame();
    deckUntil(r, 5.95);
    expect(deckOpens(r)).toBe(2);                                  // 4.5 and 5.0, never 5.5
    deckUntil(r, 6.1);
    expect(deckOpens(r)).toBe(3);                                  // 6.0
    pauseAt(r, pos(r));                                            // paused at 6.1
    snapshot(r, { positionSec: 6.5 });                             // hot cue onto the 6.5 s beat
    r.frame();
    expect(deckOpens(r)).toBe(4);
  });

  it.each([['forward over a beat', 5.3, 5.6, 2], ['back over a beat that fired', 5.08, 4.99, 4]] as const)('moved while paused (%s), then played 100 ms late: a landing where it played — none jumped fire, the ones it plays again do [S2]', (_, at, to, opens) => {
    const r = deckRig(4.2);
    deckUntil(r, at);
    expect(deckOpens(r)).toBe(2);                                  // 4.5 and 5.0
    pauseAt(r, at);
    pauseAt(r, to);                                                // a needle search / the jog wheel while paused
    snapshot(r, { positionSec: to + 0.1 });
    r.frame();
    deckUntil(r, 5.95);
    expect(deckOpens(r)).toBe(opens);                              // forward: 5.5 never; back: 5.0 played again, then 5.5
  });

  it('a deck playing off air (a DJM, its fader down): its hits open at 0 — EDGES and a MIDI NOTE send nothing, STREAM 0 — and on air at their weight, as DECK·HIT reads', () => {
    deckVisuals();
    rig = edgeRig();
    const r = rig;
    const hit = { src: 'DECK 1·HIT', curve: 'deck:1:hit' };
    r.routes = [
      edgeRoute('e', { ...hit, gate: gateOf({ length: beats(1) }) }),
      edgeRoute('n', { ...hit, kind: 'MIDI', addr: 'MIDI NOTE 36 · ch 10' }),
      edgeRoute('s', { ...hit, gate: gateOf({ length: beats(0.25), send: 'stream' }) }),
    ].map((m) => engineRoute(m));
    const track = { trackKey: 'hits', waveform: '3band' } as DjDeck['track'];
    deckSnapshot(r.perf.now(), { positionSec: 2.2, onAir: false, track }, true);
    r.frame();
    deckUntil(r, 4.3);                                             // hits at 2.5, 3.0, 3.5 and 4.0
    expect(deckSourceVal('deck:1:hit', r.perf.now())).toBe(0);
    expect(r.of('e')).toEqual([]);
    expect(r.of('n')).toEqual([]);
    expect(r.of('s', 'open').map((e) => e.value)).toEqual([0, 0, 0, 0]);
    deckSnapshot(r.perf.now(), { positionSec: pos(r), onAir: true, track }, true);
    deckUntil(r, 5.3);                                             // 4.5 and 5.0
    expect(r.of('e', 'open').map((e) => e.value)).toEqual([1, 1]);
    expect(r.of('n', 'open')).toHaveLength(2);
    expect(r.of('s', 'open').slice(4).map((e) => e.value)).toEqual([1, 1]);
  });

  it('a track with no grid: closed, deck-no-grid', () => {
    const r = deckRig(2, { track: { trackKey: 'flat', waveform: '3band' } as DjDeck['track'] });
    r.run(1);
    expect(r.edges).toEqual([]);
    expect(gateViewOf('d')!.why).toBe('deck-no-grid');
  });

  it('AHEAD 120 ms moves its edges 120 ms earlier', () => {
    const wallAt = (ahead: number) => {
      const r = deckRig(1.0, {}, ahead);
      const t0 = r.perf.now();
      for (let i = 0; i < 2000 && !r.of('d', 'open').some((e) => e.frame > 1); i++) r.frame(1);
      const ms = r.perf.now() - t0;
      r.stop(); rig = null;
      return ms;
    };
    expect(wallAt(0) - wallAt(120)).toBeCloseTo(120, -1);          // beat 1.5 s: 500 ms after 1.0 s, or 380 ms
  });

  it('snapshot corrections are continuous: +60 ms across a beat fires it once, −0.1 s after a beat never again', () => {
    const r = deckRig(1.0);
    deckUntil(r, 1.47);
    const n = deckOpens(r);
    snapshot(r, { positionSec: pos(r) + 0.06 });                   // across 1.5
    r.frame();
    expect(deckOpens(r)).toBe(n + 1);
    deckUntil(r, 1.56);
    snapshot(r, { positionSec: pos(r) - 0.1 });                    // back before 1.5, which fired
    deckUntil(r, 1.9);
    expect(deckOpens(r)).toBe(n + 1);
    deckUntil(r, 2.05);
    expect(deckOpens(r)).toBe(n + 2);
    expect(r.of('d', 'close').every((e) => e.why === 'natural')).toBe(true);
  });
});
