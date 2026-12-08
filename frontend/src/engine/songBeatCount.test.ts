/**
 * 0.23.1 R4.2 / R4.3 — what the rulers count after a tempo marker.
 *
 * R4.2: songBarCounter counted the partial bar a range starts with whatever its width, so a Beat 1 set a
 * few ms after its marker (BEAT 1 HERE, tempo detection) made a bar of 0.02 beat and every later bar was
 * one too many — while the same downbeat with the anchor exactly on the marker was numbered one lower.
 * A partial bar counts now only when it is at least half a beat long.
 *
 * R4.3: SIGNAL NOTES labelled a bar 4 · (bar − 1) + 1, the number of its first beat if every bar had four;
 * after a partial bar that number matched no beat (113 at beat 113, then 129 at beat 124.3). It labels
 * with the song-wide count of the grid's beat lines now (songBeatCounter), beat 1 on the song's first downbeat.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Analysis } from './analysis';
import { applyTempoMap, songBarCounter, songBeatCounter, tempoGridLines, type TempoRange } from './tempoMap';
import { E, setActiveSong, setNotes, songDataFor } from './state';
import { b2x as snB2x, drawSigNotes, snGeom } from './drawNotes';
import { drawKf, kfB2x, kfGeomFor } from './drawKf';
import { usePrefs } from '@/persist/prefs';
import { useApp } from '@/store/app';

/** A song of `dur` seconds at 120 BPM whose analysis carries this tempo map (none: a legacy analysis). */
function song(dur: number, map?: TempoRange[]): Analysis {
  const f = new Float32Array(Math.ceil(dur * 30)).fill(0.5);
  const A = {
    dur, sr: 44100, bpm: 120, beatDur: 0.5, totalBeats: dur * 2, beats: [0], downbeats: [0],
    C: { full: f, low: f, bass: f, mid: f, high: f, pitch: f, energy: f, brightness: f, vocal: f, density: f },
    flux: f, wpk: f, pitchData: f, events: { KICK: [], SNARE: [], HAT: [] }, allEvents: [], bassNotes: [],
    sections: [{ start: 0, end: dur, name: 'Verse', color: '#abcdef', e: 0.5 }],
  } as unknown as Analysis;
  if (map) applyTempoMap(A, map);
  return A;
}
const downbeats = (A: Analysis) => tempoGridLines(A, 0, A.totalBeats).filter((l) => l.downbeat).map((l) => l.beat);

describe('songBarCounter: a partial bar shorter than half a beat is no bar (R4.2)', () => {
  it('Beat 1 twelve ms after the marker: 0 → 1 … 16 → 5, then 20.018 → 6 (it was 7, bar 6 skipped)', () => {
    // 120 BPM from Beat 1 at 0; at 10 s (beat 20) 90 BPM with Beat 1 at 10.012 s — beat 20.018
    const A = song(20, [{ start: 0, bpm: 120, anchor: 0 }, { start: 10.0, bpm: 90, anchor: 10.012 }]);
    const bar = songBarCounter(A);
    const downs = downbeats(A);
    expect(downs.slice(0, 6).map((b) => Math.round(b * 1000) / 1000)).toEqual([0, 4, 8, 12, 16, 20.018]);
    expect(downs.map(bar)).toEqual(downs.map((_, i) => i + 1));
    // the 0.018 beat before the range's first downbeat is that downbeat's bar: the range starts on it as far as counting goes
    expect(bar(20)).toBe(6);
    expect(bar(20.01)).toBe(6);
    expect(bar(19.99)).toBe(5);
  });

  it('the anchor exactly on the marker numbers the same downbeats the same', () => {
    const late = songBarCounter(song(20, [{ start: 0, bpm: 120, anchor: 0 }, { start: 10.0, bpm: 90, anchor: 10.012 }]));
    const on = song(20, [{ start: 0, bpm: 120, anchor: 0 }, { start: 10.0, bpm: 90, anchor: 10 }]);
    const onBar = songBarCounter(on);
    const downs = downbeats(on);
    expect(downs.map(onBar)).toEqual(downs.map((_, i) => i + 1));
    for (const b of downs) expect(late(b + 0.018)).toBe(onBar(b));
  });

  it('a partial bar of half a beat or more still counts; one just under does not', () => {
    // 120 BPM on both sides, Beat 1 re-anchored 0.25 s (half a beat) after the marker at 10 s: 20 … 20.5 is bar 6
    const half = songBarCounter(song(20, [{ start: 0, bpm: 120, anchor: 0 }, { start: 10, bpm: 120, anchor: 10.25 }]));
    expect([half(19.9), half(20.2), half(20.5), half(24.5)]).toEqual([5, 6, 7, 8]);
    // 0.24 s after it (0.48 beat): no bar — 20.48 is bar 6
    const under = songBarCounter(song(20, [{ start: 0, bpm: 120, anchor: 0 }, { start: 10, bpm: 120, anchor: 10.24 }]));
    expect([under(19.9), under(20.2), under(20.48), under(24.48)]).toEqual([5, 6, 6, 7]);
    // the round-1 report's map: the 90 BPM range starts 0.3 beat before its first downbeat — no bar of its own
    const report = song(90, [{ start: 0, bpm: 120, anchor: 0.5 }, { start: 60, bpm: 90, anchor: 60.2 }]);
    const r = songBarCounter(report);
    expect([r(117), r(119.9), r(120.1), r(120.3), r(124.3)]).toEqual([30, 30, 31, 31, 32]);
  });

  it('a short range with no downbeat of its own adds no bar and starts none', () => {
    // 10 … 10.02 s (beats 20 … 20.04) is a range of its own phase whose first downbeat (20.06) lies past its end,
    // then the grid re-anchored on its marker (20.04)
    const A = song(20, [{ start: 0, bpm: 120, anchor: 0 }, { start: 10, bpm: 120, anchor: 10.03 }, { start: 10.02, bpm: 120, anchor: 10.02 }]);
    const bar = songBarCounter(A);
    const downs = downbeats(A);
    expect(downs[5]).toBeCloseTo(20.04, 9);
    expect(downs.map(bar)).toEqual(downs.map((_, i) => i + 1));
    expect(bar(20.02)).toBe(5);
    expect(bar(20.04)).toBe(6);
  });
});

describe('songBeatCounter: the song-wide count of the grid\'s beat lines (R4.3)', () => {
  it('a song without anchors counts every line as its index + 1, as SIGNAL NOTES always labelled it', () => {
    for (const A of [song(40), song(40, [{ start: 0, bpm: 120 }]), song(40, [{ start: 0, bpm: 120 }, { start: 10.75, bpm: 100 }, { start: 23.3, bpm: 141 }])]) {
      const beat = songBeatCounter(A);
      const lines = tempoGridLines(A, 0, A.totalBeats);
      expect(lines.length).toBeGreaterThan(40);
      for (const l of lines) expect(beat(l.beat)).toBe(l.index + 1);
    }
  });

  it('across anchored ranges every line is one more beat, 1 on the song\'s first downbeat, the pickup before it 0', () => {
    const A = song(90, [{ start: 0, bpm: 120, anchor: 0.5 }, { start: 60, bpm: 90, anchor: 60.2 }, { start: 71.3, bpm: 133, anchor: 72 }]);
    const beat = songBeatCounter(A);
    const lines = tempoGridLines(A, 0, A.totalBeats);
    const first = lines.findIndex((l) => l.downbeat);
    expect(lines[first].beat).toBeCloseTo(1, 9);
    lines.forEach((l, i) => expect(beat(l.beat), `line ${i} at ${l.beat}`).toBe(i - first + 1));
    expect(beat(0)).toBe(0);                                             // the pickup line at the song's start
    // between two lines: the count of the last one at or before
    expect(beat(113.5)).toBe(113);
    expect(beat(119.99)).toBe(119);
    expect(beat(120.1)).toBe(119);                                       // 120 … 120.3 has no line: still the 119th
    expect(beat(120.3)).toBe(120);
    // the grid's in-between lines (½ beats) are no beats of their own
    for (const l of tempoGridLines(A, 0, A.totalBeats, 0.5)) {
      const whole = Math.abs(l.index - Math.round(l.index)) < 1e-9;
      if (!whole) expect(beat(l.beat)).toBe(beat(l.beat - 0.25));
    }
  });

  it('a tempo map that cannot be drawn adds no beat and never throws', () => {
    const A = song(40, [{ start: 0, bpm: 120 }]);
    A.tempoMap = [{ start: 0, bpm: 120 }, { start: 5, bpm: 120, anchor: Number.NaN }, { start: 10, bpm: 120 }];
    const beat = songBeatCounter(A);
    expect(beat(9)).toBe(10);
    expect(beat(Number.NaN)).toBe(0);
    expect(Number.isFinite(beat(30))).toBe(true);
  });
});

// ---------------------------------------------------------------------------------------------
// the rulers, drawn
// ---------------------------------------------------------------------------------------------
type Call = { fn: string; args: unknown[]; font?: string };
function recordingContext(calls: Call[]) {
  const store: Record<string | symbol, unknown> = {};
  return new Proxy(store, {
    get: (t, p) => {
      if (p === 'measureText') return () => ({ width: 10 });
      if (p === 'createLinearGradient' || p === 'createRadialGradient') return () => ({ addColorStop: () => undefined });
      if (p in t) return t[p];
      return (...args: unknown[]) => { calls.push({ fn: String(p), args, font: store.font as string | undefined }); };
    },
    set: (t, p, v) => { t[p] = v; return true; },
  });
}

describe('the rulers after a partial bar', () => {
  let calls: Call[];
  let canvas: HTMLCanvasElement;
  const load = (A: Analysis) => {
    songDataFor('song-beats').analysis = A;
    songDataFor('song-beats').kfTracks = [{ id: 'dim', name: 'Dimmer', addr: '', color: '#ff4d8f', smooth: false, keys: [] }];
    songDataFor('song-beats').paramGroups = [];
    setActiveSong('song-beats');
  };
  beforeEach(() => {
    calls = [];
    canvas = document.createElement('canvas');
    vi.spyOn(canvas, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 800, 216));
    vi.spyOn(canvas, 'getContext').mockReturnValue(recordingContext(calls) as unknown as CanvasRenderingContext2D);
    E.kfZoom = 1; E.kfOff = 0; E.kfScrollY = 0; E.kfSolo = null;
    E.snZoom = 1; E.snOff = 0; E.snScrollY = 0; E.snSolo = null;
    E.lanes = [{ name: 'Low', color: '#f00' }];
    setNotes([]);
    useApp.setState({ kfSnap: false });
    usePrefs.setState((s) => ({
      editorVisibility: { ...s.editorVisibility, keyframes: { ...s.editorVisibility.keyframes, grid: true, tempo: false, sections: false }, notes: { ...s.editorVisibility.notes, grid: true, tempo: false, sections: false } },
      rev: s.rev + 1,
    }));
  });
  afterEach(() => { vi.restoreAllMocks(); });

  const labels = (font: string) => calls.filter((c) => c.fn === 'fillText' && c.font === font && /^\d+$/.test(String(c.args[0]))).map((c) => ({ text: String(c.args[0]), x: c.args[1] as number }));

  it('SIGNAL NOTES: each bar label is the count of the beat lines up to it — 113 at beat 113, then 120 at 120.3 (it read 129 at 124.3)', () => {
    const A = song(90, [{ start: 0, bpm: 120, anchor: 0.5 }, { start: 60, bpm: 90, anchor: 60.2 }]);
    load(A);
    drawSigNotes(canvas, null);
    const got = labels('9px "Red Hat Mono",monospace');
    const g = snGeom(canvas)!;
    expect(got.map((l) => l.text)).toEqual(['1', '9', '17', '25', '33', '41', '49', '57', '65', '73', '81', '89', '97', '105', '113', '120', '128', '136', '144', '152', '160']);
    expect(got[14].x).toBeCloseTo(snB2x(113, g) + 3, 6);
    expect(got[15].x).toBeCloseTo(snB2x(120.3, g) + 3, 6);
    // the defining property: from one label to the next, the number grows by the beat lines between them
    const lines = tempoGridLines(A, 0, A.totalBeats);
    const at = got.map((l) => lines.findIndex((x) => Math.abs(snB2x(x.beat, g) + 3 - l.x) < 1e-6));
    expect(at.every((i) => i >= 0)).toBe(true);
    for (let i = 1; i < got.length; i++) expect(Number(got[i].text) - Number(got[i - 1].text)).toBe(at[i] - at[i - 1]);
  });

  it('SIGNAL NOTES: a song without anchors is labelled exactly as before — the line\'s index + 1 on every other bar', () => {
    for (const map of [undefined, [{ start: 0, bpm: 120 }, { start: 10.75, bpm: 100 }]]) {
      calls.length = 0;
      const A = song(40, map);
      load(A);
      drawSigNotes(canvas, null);
      const g = snGeom(canvas)!;
      const want = tempoGridLines(A, 0, A.totalBeats).filter((l) => l.downbeat && l.index % 8 === 0).map((l) => ({ text: String(l.index + 1), x: snB2x(l.beat, g) + 3 }));
      const got = labels('9px "Red Hat Mono",monospace');
      expect(got.map((l) => l.text)).toEqual(want.map((l) => l.text));
      got.forEach((l, i) => expect(l.x).toBeCloseTo(want[i].x, 6));
    }
  });

  it('KEYFRAMES: Beat 1 twelve ms after the marker numbers the bars on without a gap', () => {
    // 120 BPM from Beat 1 at 0; at 10 s 90 BPM with Beat 1 at 10.012 s, a 60 s song: bars 1 … 5 (0 … 16), then 6 at 20.018
    const A = song(60, [{ start: 0, bpm: 120, anchor: 0 }, { start: 10.0, bpm: 90, anchor: 10.012 }]);
    load(A);
    drawKf(canvas, null);
    const got = labels('8px "Red Hat Mono",monospace');
    const g = kfGeomFor(800, 216, 16);
    // every fourth bar: 1 (0), 5 (16), 9 (20.018 + 12), 13, 17, 21 — bar 9 fell on 28.018 before, one bar early, and a 25 followed
    expect(got.map((l) => l.text)).toEqual(['1', '5', '9', '13', '17', '21']);
    expect(got[2].x).toBeCloseTo(kfB2x(32.018, g) + 3, 6);
  });
});
