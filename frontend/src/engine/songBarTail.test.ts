/**
 * 0.23.1 U1 — the stub of a bar a range's end leaves.
 *
 * R4.2 made a partial bar shorter than half a beat no bar — but only at a range's HEAD. The range before a marker
 * still counted its TRAILING stub at any width: ADD MARKER 12 ms late, then BEAT 1 on the true downbeat (a hair
 * before the marker), and the 120 BPM range drew its last downbeat at beat 20, 0.024 beat before the marker; that
 * stub was bar 6, the new range's leading partial bar 7, and its first drawn downbeat bar 8 — bar 7 had no line,
 * and SIGNAL NOTES, which labels every other bar, labelled the other half of the song from there on.
 *
 * The rule holds across the marker now: no numbered bar starts less than half a beat after the one before it. The
 * stub and the leading partial are one bar; with Beat 1 on the late marker itself (two downbeats drawn 0.024 beat
 * apart) the later downbeat is the earlier one moved and takes its number — both drawn, both one number.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Analysis } from './analysis';
import { applyTempoMap, PARTIAL_BAR_MIN, songBarCounter, songBeatCounter, tempoGridLines, type TempoRange } from './tempoMap';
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
const round3 = (b: number) => Math.round(b * 1000) / 1000;

// 120 BPM from Beat 1 at 0; a 90 BPM marker at 10.012 s — 12 ms after the true downbeat at 10 s (beat 20)
const LATE: TempoRange[] = [{ start: 0, bpm: 120, anchor: 0 }, { start: 10.012, bpm: 90, anchor: 10.0 }];   // Beat 1 on the true downbeat
const ON: TempoRange[] = [{ start: 0, bpm: 120, anchor: 0 }, { start: 10.012, bpm: 90, anchor: 10.012 }];    // Beat 1 on the late marker
const TRUE: TempoRange[] = [{ start: 0, bpm: 120, anchor: 0 }, { start: 10.0, bpm: 90, anchor: 10.0 }];      // the marker on time

describe('songBarCounter: the stub a range\'s end leaves is no bar either (0.23.1 U1)', () => {
  it('Beat 1 on the true downbeat, the marker 12 ms late: 0 → 1 … 20 → 6, then 24.006 → 7 (it was 8, bar 7 skipped)', () => {
    const A = song(20, LATE);
    const bar = songBarCounter(A);
    const downs = downbeats(A);
    expect(downs.map(round3)).toEqual([0, 4, 8, 12, 16, 20, 24.006, 28.006, 32.006]);
    expect(downs.map(bar)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    // the 0.024 beat stub after beat 20 and the 3.982 beats the new range starts with are one bar: bar 6
    expect([bar(19.99), bar(20.01), bar(20.03), bar(22), bar(24)]).toEqual([5, 6, 6, 6, 6]);
    expect(bar(24.01)).toBe(7);
  });

  it('Beat 1 on the late marker itself: the downbeat drawn twice, 0.024 beat apart, reads one number — both 6, then 24.024 → 7', () => {
    const A = song(20, ON);
    const bar = songBarCounter(A);
    const downs = downbeats(A);
    expect(downs.map(round3)).toEqual([0, 4, 8, 12, 16, 20, 20.024, 24.024, 28.024, 32.024]);
    const numbers = downs.map(bar);
    expect(numbers).toEqual([1, 2, 3, 4, 5, 6, 6, 7, 8, 9]);
    // no gap: every number from 1 to the last is drawn, and one repeats only on two downbeats under half a beat apart
    expect([...new Set(numbers)]).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    for (let i = 1; i < downs.length; i++) if (numbers[i] === numbers[i - 1]) expect(downs[i] - downs[i - 1]).toBeLessThan(PARTIAL_BAR_MIN);
    expect([bar(20.01), bar(20.024), bar(24.02), bar(24.024)]).toEqual([6, 6, 6, 7]);
  });

  it('the three ways of setting that marker number the same music the same: bar k starts within 12 ms of where the on-time marker puts it', () => {
    const first = (map: TempoRange[]) => {
      const A = song(20, map);
      const bar = songBarCounter(A);
      const at = new Map<number, number>();
      for (const b of downbeats(A)) if (!at.has(bar(b))) at.set(bar(b), b);
      return at;
    };
    const truth = first(TRUE);
    expect([...truth.keys()]).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    for (const map of [LATE, ON]) {
      const got = first(map);
      expect([...got.keys()]).toEqual([...truth.keys()]);
      for (const [k, b] of truth) expect(Math.abs(got.get(k)! - b), `bar ${k}`).toBeLessThan(0.025);
    }
  });

  it('a stub of half a beat or more is still a bar of its own, and so is a partial bar after it', () => {
    // the marker 0.3 s late (beat 20.6): the stub 20 … 20.6 is bar 6; Beat 1 on the true downbeat puts the new range's
    // first downbeat at 20.6 + (3.55 beats …) — its leading partial is bar 7, its first downbeat bar 8
    const A = song(20, [{ start: 0, bpm: 120, anchor: 0 }, { start: 10.3, bpm: 90, anchor: 10.0 }]);
    const bar = songBarCounter(A);
    const downs = downbeats(A);
    expect(round3(downs[5])).toBe(20);
    expect(round3(downs[6])).toBe(24.15);                                  // 20.6 + (4 − 0.45) beats
    expect([bar(20.3), bar(20.7), bar(24.15)]).toEqual([6, 7, 8]);
    // Beat 1 on that marker: the downbeat after the 0.6 beat stub is a new bar
    const B = song(20, [{ start: 0, bpm: 120, anchor: 0 }, { start: 10.3, bpm: 90, anchor: 10.3 }]);
    const barB = songBarCounter(B);
    expect([barB(20.3), barB(20.6), barB(24.6)]).toEqual([6, 7, 8]);
  });

  it('a sweep of markers set a little off on both sides: the count never skips, and no numbered bar is shorter than half a beat', () => {
    const offsets = [-0.3, -0.2, -0.1, -0.05, -0.012, 0, 0.012, 0.05, 0.1, 0.2, 0.3];
    const h = 0.004;
    let maps = 0;
    for (const bpm of [90, 120, 133]) {
      for (const dStart of offsets) {
        for (const dAnchor of offsets) {
          const map: TempoRange[] = [{ start: 0, bpm: 120, anchor: 0 }, { start: 10 + dStart, bpm, anchor: 10 + dAnchor }];
          const A = song(20, map);
          const bar = songBarCounter(A);
          const label = JSON.stringify(map);
          // sampled along the song: steps of 0 or 1, and each bar (not the pickup, not the one the song ends in) runs half a beat
          let n = bar(0), since = 0;
          for (let b = h; b < A.totalBeats; b += h) {
            const m = bar(b);
            if (m === n) continue;
            expect(m - n, `${label} at ${b}`).toBe(1);
            if (n >= 1) expect(b - since, `${label}: bar ${n}`).toBeGreaterThanOrEqual(PARTIAL_BAR_MIN - h - 1e-6);
            n = m; since = b;
          }
          // drawn: never lower than the one before, one number twice only under half a beat apart
          const downs = downbeats(A);
          for (let i = 1; i < downs.length; i++) {
            const [a, c] = [bar(downs[i - 1]), bar(downs[i])];
            expect(c, `${label} at ${downs[i]}`).toBeGreaterThanOrEqual(a);
            if (c === a) expect(downs[i] - downs[i - 1], `${label} at ${downs[i]}`).toBeLessThan(PARTIAL_BAR_MIN);
          }
          expect(bar(downs[0])).toBe(1);
          maps++;
        }
      }
    }
    expect(maps).toBe(363);
  });

  it('a song without anchors is numbered exactly as before (beat / 4 + 1), its beats as the line\'s index + 1', () => {
    const maps: (TempoRange[] | undefined)[] = [
      undefined,
      [{ start: 0, bpm: 120 }, { start: 10.012, bpm: 90 }],
      [{ start: 0, bpm: 120 }, { start: 10.2, bpm: 120 }, { start: 10.22, bpm: 133 }, { start: 14.9, bpm: 71 }],
    ];
    for (const map of maps) {
      const A = song(30, map);
      const bar = songBarCounter(A), beat = songBeatCounter(A);
      const lines = tempoGridLines(A, 0, A.totalBeats);
      expect(lines.length).toBeGreaterThan(40);
      for (const l of lines) {
        expect(beat(l.beat)).toBe(l.index + 1);
        if (l.downbeat) expect(bar(l.beat)).toBe(l.index / 4 + 1);
      }
    }
  });
});

describe('songBeatCounter stays in step with the bars (0.23.1 U1)', () => {
  it('beat 1 is still the song\'s first downbeat, and bar 7 starts on beat 25 whichever way the marker was set', () => {
    for (const map of [TRUE, LATE, ON]) {
      const A = song(20, map);
      const bar = songBarCounter(A), beat = songBeatCounter(A);
      const downs = downbeats(A);
      expect(beat(downs[0])).toBe(1);
      const seventh = downs.find((b) => bar(b) === 7)!;
      expect(beat(seventh), JSON.stringify(map)).toBe(25);
    }
    // the late marker's two downbeats are one beat, the 21st; the lines after them run on from there
    const beat = songBeatCounter(song(20, ON));
    expect([beat(20), beat(20.024), beat(21.024), beat(24.024)]).toEqual([21, 21, 22, 25]);
  });

  // [0.23.1 H3 X1] two lines under half a beat apart are one beat even when they lie in two bars — the range before an
  // early marker draws its last line mid-bar, the new range's downbeat follows a few tenths of a beat later (see
  // songBeatMeterChange.test.ts); one bar a line, as this said before, counted that pair as two beats
  it('across the sweep: each line is the same beat as the one before or the next, the same exactly when the two are under half a beat apart', () => {
    const offsets = [-0.3, -0.1, -0.012, 0, 0.012, 0.1, 0.3];
    for (const bpm of [90, 133]) {
      for (const dStart of offsets) {
        for (const dAnchor of offsets) {
          const map: TempoRange[] = [{ start: 0, bpm: 120, anchor: 0 }, { start: 10 + dStart, bpm, anchor: 10 + dAnchor }];
          const A = song(20, map);
          const bar = songBarCounter(A), beat = songBeatCounter(A);
          const lines = tempoGridLines(A, 0, A.totalBeats).map((l) => l.beat);
          const label = JSON.stringify(map);
          for (let i = 1; i < lines.length; i++) {
            const [a, c] = [lines[i - 1], lines[i]];
            const step = beat(c) - beat(a);
            expect([0, 1], `${label} at ${c}`).toContain(step);
            expect(step, `${label} at ${c}`).toBe(c - a < PARTIAL_BAR_MIN ? 0 : 1);
            expect(bar(c) - bar(a), `${label} at ${c}`).toBeGreaterThanOrEqual(0);
          }
        }
      }
    }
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

describe('the rulers after a late marker (0.23.1 U1)', () => {
  let calls: Call[];
  let canvas: HTMLCanvasElement;
  const load = (A: Analysis) => {
    songDataFor('song-tail').analysis = A;
    songDataFor('song-tail').kfTracks = [{ id: 'dim', name: 'Dimmer', addr: '', color: '#ff4d8f', smooth: false, keys: [] }];
    songDataFor('song-tail').paramGroups = [];
    setActiveSong('song-tail');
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

  it('SIGNAL NOTES labels every other bar again — 1, 9, 17, 25, 33 — whichever way the marker was set (after the late one it read 1, 9, 17, 29)', () => {
    for (const [map, seventh, ninth] of [[TRUE, 24, 32], [LATE, 24.006, 32.006], [ON, 24.024, 32.024]] as const) {
      calls.length = 0;
      load(song(20, [...map]));
      drawSigNotes(canvas, null);
      const got = labels('9px "Red Hat Mono",monospace');
      const g = snGeom(canvas)!;
      expect(got.map((l) => l.text), JSON.stringify(map)).toEqual(['1', '9', '17', '25', '33']);
      expect(got[3].x).toBeCloseTo(snB2x(seventh, g) + 3, 6);
      expect(got[4].x).toBeCloseTo(snB2x(ninth, g) + 3, 6);
    }
  });

  it('KEYFRAMES: bar 9 is the fourth bar after bar 5 — 32.006, not 28.006', () => {
    load(song(20, LATE));
    drawKf(canvas, null);
    const got = labels('8px "Red Hat Mono",monospace');
    const g = kfGeomFor(800, 216, 16);
    expect(got.map((l) => l.text)).toEqual(['1', '5', '9']);
    expect(got[2].x).toBeCloseTo(kfB2x(32.006, g) + 3, 6);
  });
});
