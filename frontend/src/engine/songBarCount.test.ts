/**
 * 0.23.1 C2 — the rulers' bar numbers count the whole song. Every tempo marker the tempo editor adds
 * carries a Beat-1 anchor, and the rulers used to number each anchored range from its own anchor: in
 * a song whose second range is anchored, KEYFRAMES read 1, 5 … 29, then 1 again, and SIGNAL NOTES the
 * same. The bars are counted from the song's first downbeat now; the grid lines stay where they were.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Analysis } from './analysis';
import { songBarCounter, tempoGridLines, applyTempoMap, type TempoRange } from './tempoMap';
import { E, setActiveSong, setNotes, songDataFor } from './state';
import { drawKf, kfB2x, kfGeomFor } from './drawKf';
import { b2x as snB2x, drawSigNotes, snGeom } from './drawNotes';
import { usePrefs } from '@/persist/prefs';
import { useApp } from '@/store/app';

/** A song of `dur` seconds whose analysis carries this tempo map. */
function song(dur: number, map: TempoRange[]): Analysis {
  const f = new Float32Array(Math.ceil(dur * 30)).fill(0.5);
  const A = {
    dur, sr: 44100, bpm: 120, beatDur: 0.5, totalBeats: dur * 2, beats: [0], downbeats: [0],
    C: { full: f, low: f, bass: f, mid: f, high: f, pitch: f, energy: f, brightness: f, vocal: f, density: f },
    flux: f, wpk: f, pitchData: f, events: { KICK: [], SNARE: [], HAT: [] }, allEvents: [], bassNotes: [],
    sections: [{ start: 0, end: dur, name: 'Verse', color: '#abcdef', e: 0.5 }],
  } as unknown as Analysis;
  applyTempoMap(A, map);
  return A;
}

/** The report's map: 120 BPM with Beat 1 at 0.5 s, then 90 BPM from 60 s with Beat 1 at 60.2 s (beat 120 → its first downbeat at 120.3). */
const REPORT: TempoRange[] = [{ start: 0, bpm: 120, anchor: 0.5 }, { start: 60, bpm: 90, anchor: 60.2 }];

describe('songBarCounter', () => {
  it('counts on across an anchored range: nothing starts again at 1, and a partial bar of half a beat or more counts', () => {
    const A = song(90, REPORT);
    const bar = songBarCounter(A);
    const downs = tempoGridLines(A, 0, A.totalBeats).filter((l) => l.downbeat).map((l) => l.beat);
    const numbers = downs.map(bar);
    // bar 1 at the song's first downbeat (beat 1), then one more at every downbeat
    expect(downs[0]).toBeCloseTo(1, 9);
    expect(numbers.slice(0, 30)).toEqual(Array.from({ length: 30 }, (_, i) => i + 1));
    expect(downs[29]).toBeCloseTo(117, 9);
    // (updated for 0.23.1 R4.2: beat 120 … 120.3 was counted as a partial bar, bar 31, and the first downbeat
    // was bar 32. It is 0.3 beat — under half a beat, no bar of its own: the range starts on its downbeat, bar 31)
    expect(bar(119.9)).toBe(30);
    expect(bar(120.1)).toBe(31);
    expect(downs[30]).toBeCloseTo(120.3, 9);
    expect(numbers[30]).toBe(31);
    expect(numbers.slice(30)).toEqual(Array.from({ length: numbers.length - 30 }, (_, i) => i + 31));
    expect(new Set(numbers).size).toBe(numbers.length);                // never the same number twice
    expect(bar(0.5)).toBe(0);                                           // before the first downbeat: the pickup
    // Beat 1 at 60.5 s instead: 120 … 120.75 is three quarters of a beat, a partial bar that counts — bar 31, then 32
    const B = song(90, [REPORT[0], { start: 60, bpm: 90, anchor: 60.5 }]);
    const barB = songBarCounter(B);
    expect([barB(119.9), barB(120.1), barB(120.75), barB(124.75)]).toEqual([30, 31, 32, 33]);
  });

  it('a song with no anchor numbers its bars exactly as the rulers always did (beat / 4 + 1)', () => {
    for (const A of [song(40, [{ start: 0, bpm: 120 }]), song(40, [{ start: 0, bpm: 120 }, { start: 10.75, bpm: 100 }])]) {
      const bar = songBarCounter(A);
      for (const l of tempoGridLines(A, 0, A.totalBeats).filter((x) => x.downbeat)) expect(bar(l.beat)).toBe(l.index / 4 + 1);
    }
  });

  it('a range anchored on the bar lines of the one before carries on the bar it starts in (no extra partial bar)', () => {
    // 120 BPM from Beat 1 at 0; at 10.25 s (beat 20.5, mid-bar) the same tempo re-anchored at 12 s (beat 24): the same phase
    const A = song(20, [{ start: 0, bpm: 120, anchor: 0 }, { start: 10.25, bpm: 120, anchor: 12 }]);
    const bar = songBarCounter(A);
    const downs = tempoGridLines(A, 0, A.totalBeats).filter((l) => l.downbeat);
    expect(downs.map((l) => bar(l.beat))).toEqual(downs.map((_, i) => i + 1));
    expect(bar(21)).toBe(6);                                           // still bar 6 (20 … 24) after the marker
  });

  it('a range that starts on its own downbeat begins a new bar there, and the bar it cut short keeps its number', () => {
    // the tempo editor's usual marker: Beat 1 right at the marker, at 10.3 s (beat 20.6) — bar 6 (20 … 20.6) is cut short
    const A = song(20, [{ start: 0, bpm: 120, anchor: 0 }, { start: 10.3, bpm: 120, anchor: 10.3 }]);
    const bar = songBarCounter(A);
    expect(bar(20.2)).toBe(6);
    expect(bar(20.6)).toBe(7);
    expect(bar(24.6)).toBe(8);
    // (updated for 0.23.1 U1: at 10.2 s (beat 20.4) bar 6 was cut to 0.4 beat and 20.4 was bar 7. No numbered bar starts
    // less than half a beat after the one before it now: 20.4 is bar 6's downbeat moved and has its number, 24.4 is bar 7)
    const B = song(20, [{ start: 0, bpm: 120, anchor: 0 }, { start: 10.2, bpm: 120, anchor: 10.2 }]);
    const barB = songBarCounter(B);
    expect([barB(20), barB(20.2), barB(20.4), barB(24.4)]).toEqual([6, 6, 6, 7]);
  });
});

// ---------------------------------------------------------------------------------------------
// the rulers, drawn: the numbers they write where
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

describe('the rulers number the bars song-wide', () => {
  let calls: Call[];
  let canvas: HTMLCanvasElement;
  beforeEach(() => {
    calls = [];
    canvas = document.createElement('canvas');
    vi.spyOn(canvas, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 800, 216));
    vi.spyOn(canvas, 'getContext').mockReturnValue(recordingContext(calls) as unknown as CanvasRenderingContext2D);
    songDataFor('song-bars').analysis = song(90, REPORT);
    songDataFor('song-bars').kfTracks = [{ id: 'dim', name: 'Dimmer', addr: '', color: '#ff4d8f', smooth: false, keys: [] }];
    songDataFor('song-bars').paramGroups = [];
    setActiveSong('song-bars');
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

  it('KEYFRAMES: 1, 5 … 29, then 33, 37, 41 — never 1 again at the anchored range — and every line where the grid has it', () => {
    drawKf(canvas, null);
    const got = labels('8px "Red Hat Mono",monospace');
    expect(got.map((l) => l.text)).toEqual(['1', '5', '9', '13', '17', '21', '25', '29', '33', '37', '41']);
    const g = kfGeomFor(800, 216, 16);
    // (updated for 0.23.1 R4.2: bar 33 was the 90 BPM range's second downbeat, 124.3 — the 0.3 beat before its
    // first was counted as a bar. It is no bar now: 120.3 is bar 31, and bar 33 the third downbeat)
    expect(got[8].x).toBeCloseTo(kfB2x(128.3, g) + 3, 6);
    // the grid lines themselves are exactly the grid's
    const A = E.A!;
    const xs = calls.filter((c) => c.fn === 'moveTo' && c.args[1] === 16).map((c) => c.args[0] as number);
    const want = tempoGridLines(A, 0, Math.ceil(A.totalBeats), 1).filter((l) => l.downbeat || (800 / A.totalBeats) >= 7).map((l) => kfB2x(l.beat, g));
    expect(xs).toEqual(want);
  });

  it('SIGNAL NOTES: its bar labels (the song-wide count of the bar\'s first beat) run on across the anchored range', () => {
    drawSigNotes(canvas, null);
    const got = labels('9px "Red Hat Mono",monospace');
    const g = snGeom(canvas)!;
    // (updated for 0.23.1 R4.2 / R4.3: bars 33, 35 … 43 were labelled 4 · (bar − 1) + 1 — 129 at beat 124.3, a
    // number no beat had. Every other bar is labelled with the count of the grid's beat lines up to it now:
    // bars 1, 3 … 29 at beats 1 … 113, then bars 31, 33 … 41 at 120.3, 128.3 … 160.3 — the 120th, 128th … beats)
    expect(got.map((l) => l.text)).toEqual(['1', '9', '17', '25', '33', '41', '49', '57', '65', '73', '81', '89', '97', '105', '113', '120', '128', '136', '144', '152', '160']);
    expect(got[15].x).toBeCloseTo(snB2x(120.3, g) + 3, 6);
    expect(got.filter((l) => l.text === '1')).toHaveLength(1);
  });

  it('two downbeats a sliver apart share one number, and it is written once (Beat 1 on a marker 12 ms after the old grid\'s downbeat)', () => {
    songDataFor('song-bars-2').analysis = song(20, [{ start: 0, bpm: 120, anchor: 0 }, { start: 8.012, bpm: 90, anchor: 8.012 }]);
    songDataFor('song-bars-2').kfTracks = [{ id: 'dim', name: 'Dimmer', addr: '', color: '#ff4d8f', smooth: false, keys: [] }];
    songDataFor('song-bars-2').paramGroups = [];
    setActiveSong('song-bars-2');
    drawKf(canvas, null);
    const kf = labels('8px "Red Hat Mono",monospace').map((l) => l.text);
    expect(kf.filter((n) => n === '5')).toHaveLength(1);
    expect(new Set(kf).size).toBe(kf.length);
    calls.length = 0;
    E.snZoom = 3;                                                         // every bar labelled
    drawSigNotes(canvas, null);
    const sn = labels('9px "Red Hat Mono",monospace').map((l) => l.text);
    expect(new Set(sn).size).toBe(sn.length);
  });
});
