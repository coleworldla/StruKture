import { beforeEach, describe, expect, it } from 'vitest';
import { applyTempoMap, beatToSeconds, makeBeatToSeconds, makeSecondsToBeat, secondsToBeat, tempoGridSpans, type TempoGridSpan, type TempoRange } from './tempoMap';
import { setSongTempoMap } from './tempo';
import { hitEditorTempoMarker } from './editorTempoMarkers';
import { tempoMarkerHitAt } from './tempoMarkerDrawing';
import { E, allSongData, setActiveSong, songDataFor } from './state';
import { undo, undoDepth } from './notes';
import { useApp } from '@/store/app';
import { setFileStore } from '@/persist/fs';
import { MemoryFileStore } from '@/persist/fsMemory';
import type { Analysis } from './analysis';

/*
 * The clocks (makeSecondsToBeat / makeBeatToSeconds), the cached tempoGridSpans and the callers moved onto them
 * (setSongTempoMap, the editors' tempo markers) against the algorithms they replace, kept here verbatim: every
 * number Object.is-identical, on random maps and on hostile ones (unsorted, NaN, zero and negative BPM), at every
 * boundary — and the map read O(R + N log R)-ish times instead of O(N · R).
 */
type Timing = { beatDur: number; tempoMap?: TempoRange[] };
const ref = {
  secondsToBeat(A: Timing, seconds: number): number {
    const map = A.tempoMap;
    if (!map?.length) return seconds / A.beatDur;
    let beat = 0;
    for (let i = 0; i < map.length; i++) {
      const r = map[i];
      const end = map[i + 1]?.start ?? Infinity;
      if (seconds < end) return beat + (seconds - r.start) * r.bpm / 60;
      beat += (end - r.start) * r.bpm / 60;
    }
    return beat;
  },
  beatToSeconds(A: Timing, beat: number): number {
    const map = A.tempoMap;
    if (!map?.length) return beat * A.beatDur;
    let base = 0;
    for (let i = 0; i < map.length; i++) {
      const r = map[i];
      const span = ((map[i + 1]?.start ?? Infinity) - r.start) * r.bpm / 60;
      if (beat < base + span) return r.start + (beat - base) * 60 / r.bpm;
      base += span;
    }
    return 0;
  },
  tempoGridSpans(A: Pick<Analysis, 'beatDur' | 'dur' | 'tempoMap'>): TempoGridSpan[] {
    const map: readonly TempoRange[] = A.tempoMap?.length ? A.tempoMap : [{ start: 0, bpm: 60 / A.beatDur }];
    return map.map((r, i) => {
      const from = ref.secondsToBeat(A, r.start);
      const to = ref.secondsToBeat(A, map[i + 1]?.start ?? A.dur);
      const origin = r.anchor === undefined ? 0 : ref.secondsToBeat(A, r.start) + (r.anchor - r.start) * r.bpm / 60;
      return { from, to, origin };
    });
  },
};

let seed = 1;
const rnd = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
const pick = <T,>(xs: readonly T[]): T => xs[Math.floor(rnd() * xs.length)];

/** A valid map (validateTempoMap's rules): 1–512 ranges, starts ≥ 0.01 s apart from 0, BPM 30–300, anchors or not. */
function randomMap(dur: number, anchors: boolean): TempoRange[] {
  const n = 1 + Math.floor(rnd() ** 2 * 512);
  const starts = new Set<number>([0]);
  while (starts.size < n) starts.add(Math.round(rnd() * (dur - 0.04) * 50) / 50);
  return [...starts].sort((a, b) => a - b).map((start) => ({ start, bpm: rnd() < 0.2 ? pick([30, 60, 120, 300]) : 30 + rnd() * 270, ...(anchors && rnd() < 0.8 ? { anchor: start + (rnd() - 0.5) * 20 } : {}) }));
}

/** Maps no validator would pass — imported or half-edited timing: the clocks fall back to (or match) the walk. */
function hostileMap(): TempoRange[] {
  const n = 1 + Math.floor(rnd() * 12);
  return Array.from({ length: n }, (_, i) => ({
    start: rnd() < 0.15 ? pick([NaN, -5, Infinity, 3, 3]) : i * 2 + (rnd() < 0.3 ? -3 * rnd() : 0),
    bpm: rnd() < 0.3 ? pick([0, -60, NaN, Infinity, 1e-300, 1e300]) : 30 + rnd() * 270,
  }));
}

/** The float next to x, up or down (x itself when it has none). */
function nextFloat(x: number, dir: 1 | -1): number {
  if (!Number.isFinite(x)) return x;
  if (x === 0) return dir * Number.MIN_VALUE;
  const f = new Float64Array([x]), u = new BigInt64Array(f.buffer);
  u[0] += (x > 0) === (dir > 0) ? 1n : -1n;
  return f[0];
}
const nudges = (x: number) => [x, -x, x + 1e-9, x - 1e-9, nextFloat(x, 1), nextFloat(x, -1)];

/** Probe times and beats: every start and range-first beat and their float neighbours, negatives, huge, ±Infinity, NaN, ±0. */
function probes(A: Timing): { seconds: number[]; beats: number[] } {
  const map = A.tempoMap ?? [];
  const seconds = [0, -0, NaN, Infinity, -Infinity, 1e300, -1e300, 1e9, -1e9, ...Array.from({ length: 200 }, () => (rnd() - 0.2) * 3000)];
  const beats = [...seconds];
  for (const r of map) { seconds.push(...nudges(r.start)); if (r.anchor !== undefined) seconds.push(r.anchor); beats.push(...nudges(ref.secondsToBeat(A, r.start))); }
  return { seconds, beats };
}

function expectClocksMatch(A: Timing): void {
  const toBeat = makeSecondsToBeat(A), toSeconds = makeBeatToSeconds(A);
  const { seconds, beats } = probes(A);
  for (const s of seconds) { const want = ref.secondsToBeat(A, s), got = toBeat(s); if (!Object.is(want, got)) expect({ s, got }).toEqual({ s, got: want }); }
  for (const b of beats) { const want = ref.beatToSeconds(A, b), got = toSeconds(b); if (!Object.is(want, got)) expect({ b, got }).toEqual({ b, got: want }); }
  // and the module's own walkers still are the reference
  for (const s of seconds.slice(0, 40)) expect(Object.is(secondsToBeat(A, s), ref.secondsToBeat(A, s))).toBe(true);
  for (const b of beats.slice(0, 40)) expect(Object.is(beatToSeconds(A, b), ref.beatToSeconds(A, b))).toBe(true);
}

/** A tempo map whose element reads are counted: how often a walk touches the map. */
function counted(map: TempoRange[]): { map: TempoRange[]; reads: () => number } {
  let reads = 0;
  const proxy = new Proxy(map, { get(t, k, r) { if (typeof k === 'string' && /^\d+$/.test(k)) reads++; return Reflect.get(t, k, r); } });
  return { map: proxy, reads: () => reads };
}

describe('tempo clocks — secondsToBeat / beatToSeconds, bisected', () => {
  it('match the walk bit for bit on random valid maps (1–512 ranges, anchors or not)', () => {
    seed = 20260926;
    for (let t = 0; t < 60; t++) expectClocksMatch({ beatDur: 0.5, tempoMap: randomMap(100 + rnd() * 900, rnd() < 0.5) });
  });

  it('match the walk on legacy timing (no map, an empty map) and on hostile maps', () => {
    seed = 99;
    expectClocksMatch({ beatDur: 0.5 });
    expectClocksMatch({ beatDur: 0.4137, tempoMap: [] });
    expectClocksMatch({ beatDur: 0, tempoMap: undefined });
    for (let t = 0; t < 400; t++) expectClocksMatch({ beatDur: 0.5, tempoMap: hostileMap() });
  });

  it('read the map O(R) to build and O(1) per call; the walk reads it O(R) per call', () => {
    seed = 5;
    const src = Array.from({ length: 200 }, (_, i) => ({ start: i * 10, bpm: 60 + i }));
    const a = counted(src), b = counted(src);
    const N = 2000, xs = Array.from({ length: N }, () => rnd() * 2000);
    const toBeat = makeSecondsToBeat({ beatDur: 0.5, tempoMap: a.map });
    for (const x of xs) toBeat(x);
    for (const x of xs) ref.secondsToBeat({ beatDur: 0.5, tempoMap: b.map }, x);
    expect(a.reads()).toBeLessThanOrEqual(3 * 200 + N);
    expect(b.reads()).toBeGreaterThan(N * 100);
  });
});

describe('tempoGridSpans — cached per map, the same numbers', () => {
  it('equals the O(R²) build on random and hostile maps, legacy timing included', () => {
    seed = 424242;
    for (let t = 0; t < 40; t++) {
      const dur = 100 + rnd() * 900, A = { dur, beatDur: 0.5, tempoMap: randomMap(dur, rnd() < 0.7) };
      const got = tempoGridSpans(A), want = ref.tempoGridSpans(A);
      expect(got.length).toBe(want.length);
      got.forEach((s, i) => { for (const k of ['from', 'to', 'origin'] as const) if (!Object.is(s[k], want[i][k])) expect({ i, k, v: s[k] }).toEqual({ i, k, v: want[i][k] }); });
    }
    for (let t = 0; t < 200; t++) {
      const A = { dur: 30, beatDur: 0.5, tempoMap: hostileMap().map((r) => rnd() < 0.5 ? { ...r, anchor: rnd() * 40 - 5 } : r) };
      const got = tempoGridSpans(A), want = ref.tempoGridSpans(A);
      expect(got.length).toBe(want.length);
      got.forEach((s, i) => { for (const k of ['from', 'to', 'origin'] as const) expect(Object.is(s[k], want[i][k])).toBe(true); });
    }
    for (const A of [{ dur: 30, beatDur: 0.5 }, { dur: 30, beatDur: 0.37, tempoMap: [] }]) expect(tempoGridSpans(A)).toEqual(ref.tempoGridSpans(A));
  });

  it('builds once per map array, song length and beatDur — later calls read nothing — and is frozen', () => {
    const c = counted([{ start: 0, bpm: 120 }, { start: 10, bpm: 90, anchor: 10.2 }, { start: 20, bpm: 140 }]);
    const A = { dur: 30, beatDur: 0.5, tempoMap: c.map };
    const first = tempoGridSpans(A);
    const reads = c.reads();
    expect(reads).toBeGreaterThan(0);
    for (let i = 0; i < 100; i++) expect(tempoGridSpans(A)).toBe(first);
    // another object on the same map (TempoOverview's { ...analysis, tempoMap }) shares it too
    expect(tempoGridSpans({ ...A })).toBe(first);
    expect(c.reads()).toBe(reads);
    expect(Object.isFrozen(first) && first.every(Object.isFrozen)).toBe(true);
    // a new song length, a new beatDur or a new map array: built again, the reference's numbers
    const longer = { ...A, dur: 40 };
    expect(tempoGridSpans(longer)).not.toBe(first); expect(tempoGridSpans(longer)).toEqual(ref.tempoGridSpans(longer));
    const slower = { ...A, beatDur: 0.6 };
    expect(tempoGridSpans(slower)).not.toBe(tempoGridSpans(longer)); expect(tempoGridSpans(slower)).toEqual(ref.tempoGridSpans(slower));
    const moved = { ...A, tempoMap: [...c.map] };
    expect(tempoGridSpans(moved)).not.toBe(tempoGridSpans(slower)); expect(tempoGridSpans(moved)).toEqual(ref.tempoGridSpans(moved));
  });

  it('follows applyTempoMap, which puts a new array in place', () => {
    const A = { dur: 30, sr: 44100, bpm: 120, beatDur: 0.5, totalBeats: 60, beats: [], downbeats: [] } as unknown as Analysis;
    applyTempoMap(A, [{ start: 0, bpm: 120 }, { start: 10, bpm: 60 }]);
    const before = tempoGridSpans(A);
    applyTempoMap(A, [{ start: 0, bpm: 120 }, { start: 12, bpm: 90, anchor: 12.1 }]);
    expect(tempoGridSpans(A)).not.toBe(before);
    expect(tempoGridSpans(A)).toEqual(ref.tempoGridSpans(A));
  });
});

function analysis(dur: number): Analysis {
  const f = new Float32Array(900).fill(0.5);
  return { dur, sr: 44100, bpm: 120, beatDur: 0.5, totalBeats: dur * 2, beats: [], downbeats: [],
    C: { full: f, low: f, bass: f, mid: f, high: f, pitch: f, energy: f, brightness: f, vocal: f, density: f },
    flux: f, wpk: f, pitchData: f, events: { KICK: [], SNARE: [], HAT: [] }, allEvents: [], sections: [{ start: 0, end: dur, name: 'Song', e: 0.5, color: '#fff' }], bassNotes: [] };
}

describe('setSongTempoMap on the clocks', () => {
  beforeEach(() => {
    setFileStore(new MemoryFileStore());
    allSongData().clear(); useApp.setState({ songs: [], activeSong: 0 });
    const i = useApp.getState().addSong({ id: 'clock-test', name: 'Clock test', dur: 600, bpm: 120, nEv: 0, source: '' });
    songDataFor(useApp.getState().songs[i].id).analysis = analysis(600); setActiveSong('clock-test');
  });

  /** The old loop, on copies: every note endpoint and key through the walkers. */
  function expected(old: Timing, next: Timing) {
    const notes = E.notes.map((n) => { const start = ref.secondsToBeat(next, ref.beatToSeconds(old, n.start)); const end = ref.secondsToBeat(next, ref.beatToSeconds(old, n.start + n.dur)); return [start, end - start]; });
    const keys = E.kfTracks.map((tr) => tr.keys.map((k) => ref.secondsToBeat(next, ref.beatToSeconds(old, k[0]))));
    return { notes, keys };
  }
  function seedContent(nKeys: number, span: number) {
    E.notes = Array.from({ length: 300 }, (_, i) => ({ id: `n${i}`, lane: 0, start: rnd() * span - 5, dur: rnd() * 8, label: '', velocity: 1, curve: 'hold' as const }));
    E.kfTracks[0].keys = Array.from({ length: nKeys }, (_, j) => [j === 0 ? -3 : j * span / nKeys + (rnd() < 0.1 ? 0 : rnd() * 1e-3), rnd()]);
    E.kfTracks[1].keys = [[0, 0], [span * 2, 1], [1e9, 0.5]];
  }

  it('gives every note endpoint and key the old loop\'s value exactly — legacy → map, map → map', () => {
    seed = 31337;
    for (let t = 0; t < 12; t++) {
      if (t % 4 === 0) { delete E.A!.tempoMap; songDataFor('clock-test').tempoMap = undefined; }
      seedContent(5000, E.A!.totalBeats);
      // key on every range's first beat too, the `<` boundary
      if (E.A!.tempoMap) for (const r of E.A!.tempoMap) E.kfTracks[0].keys.push([secondsToBeat(E.A!, r.start), 0]);
      const old = { beatDur: E.A!.beatDur, tempoMap: E.A!.tempoMap };
      const next = randomMap(600, rnd() < 0.5);
      const want = expected(old, { beatDur: E.A!.beatDur, tempoMap: next });
      const depth = undoDepth();
      setSongTempoMap(next);
      expect(undoDepth()).toBe(depth + 1);
      E.notes.forEach((n, i) => { expect(Object.is(n.start, want.notes[i][0])).toBe(true); expect(Object.is(n.dur, want.notes[i][1])).toBe(true); });
      E.kfTracks.forEach((tr, i) => tr.keys.forEach((k, j) => { if (!Object.is(k[0], want.keys[i][j])) expect([i, j, k[0]]).toEqual([i, j, want.keys[i][j]]); }));
    }
    expect(undo()).toBe(true);
  });

  it('reads the old map O(R + keys), not O(keys · R)', () => {
    seed = 8;
    setSongTempoMap(Array.from({ length: 200 }, (_, i) => ({ start: i * 3, bpm: 60 + (i % 50) * 3 })));
    const N = 20000;
    E.kfTracks[0].keys = Array.from({ length: N }, (_, j) => [j * E.A!.totalBeats / N, 0]);
    const c = counted(E.A!.tempoMap!);
    E.A!.tempoMap = c.map;
    setSongTempoMap(Array.from({ length: 200 }, (_, i) => ({ start: i * 3, bpm: 90 + (i % 40) * 4 })));
    // the build (a few reads a range), the undo snapshot's copy, and one read per key and note endpoint
    expect(c.reads()).toBeLessThan(20 * 200 + 2 * N);
    // the old loop: a walk of the map for every key — here ~R/2 reads each
    const d = counted([...c.map]);
    for (const k of E.kfTracks[0].keys.filter((_, j) => j % 10 === 0)) ref.beatToSeconds({ beatDur: 0.5, tempoMap: d.map }, k[0]);
    expect(d.reads()).toBeGreaterThan(2000 * 50);
  });
});

describe('editor tempo markers on the clock', () => {
  it('hit the very marker the per-marker secondsToBeat projection hits, reading the map O(R) per call', () => {
    seed = 77;
    for (let t = 0; t < 25; t++) {
      const dur = 200 + rnd() * 400;
      const A = { ...analysis(dur), tempoMap: randomMap(dur, rnd() < 0.6) } as Analysis;
      const ranges = A.tempoMap!;
      const old = ranges.map((r) => ({ start: ref.secondsToBeat(A, r.start), bpm: r.bpm, ...(r.anchor === undefined ? {} : { anchor: ref.secondsToBeat(A, r.anchor) }) }));
      const total = ref.secondsToBeat(A, dur);
      const from = rnd() * total * 0.8, g = { left: 7, width: 900, top: 3, height: 40, fromBeat: from, toBeat: from + 4 + rnd() * total * 0.3 };
      for (let px = 0; px < 920; px += 3) for (const py of [4, 12]) {
        const hit = tempoMarkerHitAt(old, px - g.left, py - g.top, g.width, g.fromBeat, g.toBeat - g.fromBeat);
        expect(hitEditorTempoMarker(A, px, py, g)).toBe(hit ? ranges[old.indexOf(hit)] : null);
      }
    }
    const src = Array.from({ length: 512 }, (_, i) => ({ start: i, bpm: 120 }));
    const c = counted(src);
    hitEditorTempoMarker({ ...analysis(600), tempoMap: c.map } as Analysis, 50, 5, { left: 0, width: 900, top: 0, height: 30, fromBeat: 0, toBeat: 200 });
    // the old projection walked the map for each marker: ~R²/2 = 131k reads
    expect(c.reads()).toBeLessThan(10 * 512);
  });
});
