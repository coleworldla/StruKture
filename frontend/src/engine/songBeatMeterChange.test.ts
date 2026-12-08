/**
 * 0.23.1 H3 X1 — SIGNAL NOTES' beat labels one too high after a meter change and a marker a few ms late.
 *
 * songBeatCounter counted a range's first line less than half a beat after the last line before it as the same beat
 * only when songBarCounter put the two in one bar. After a 2/4 bar the range before the marker ends mid-bar: a marker
 * 10 ms late with Beat 1 on it leaves that range a line at beat 34 (the true downbeat, drawn by the old grid) and the
 * new range draws its downbeat at 34.02 — two lines 0.02 beat apart for one beat, in two bars, both counted. Every
 * SIGNAL NOTES label after it read one more than the same song with the marker on time (the bar numbers were right).
 *
 * Two lines less than half a beat apart are one beat, whatever bar each is in; lines half a beat apart or more stay
 * two.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Analysis } from './analysis';
import { applyTempoMap, PARTIAL_BAR_MIN, songBarCounter, songBeatCounter, tempoGridLines, type TempoRange } from './tempoMap';
import { E, setActiveSong, setNotes, songDataFor } from './state';
import { b2x as snB2x, drawSigNotes, snGeom } from './drawNotes';
import { usePrefs } from '@/persist/prefs';
import { useApp } from '@/store/app';

/** A song of `dur` seconds at 120 BPM whose analysis carries this tempo map. */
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
const downbeats = (A: Analysis) => tempoGridLines(A, 0, A.totalBeats).filter((l) => l.downbeat).map((l) => l.beat);

// 120 BPM 4/4 from Beat 1 at 0; bar 9 (beats 32 … 34) is a 2/4 bar, then 4/4 again from the marker at 17 s (beat 34)
const ON: TempoRange[] = [{ start: 0, bpm: 120, anchor: 0 }, { start: 17.0, bpm: 120, anchor: 17.0 }];
// the same marker 10 ms late, Beat 1 on it: the old grid draws its line at 34 as well, 0.02 beat before the new downbeat
const LATE: TempoRange[] = [{ start: 0, bpm: 120, anchor: 0 }, { start: 17.01, bpm: 120, anchor: 17.01 }];

describe('songBeatCounter across a meter change and a late marker (0.23.1 H3 X1)', () => {
  it('the downbeats from bar 10 on count 35, 39 … 79 whether the marker is on time or 10 ms late (it read 36, 40 … 80)', () => {
    const want = Array.from({ length: 12 }, (_, i) => 35 + 4 * i);
    for (const [map, first] of [[ON, 34], [LATE, 34.02]] as const) {
      const A = song(40, [...map]);
      const bar = songBarCounter(A), beat = songBeatCounter(A);
      const downs = downbeats(A).filter((b) => bar(b) >= 10);
      expect(downs[0], JSON.stringify(map)).toBeCloseTo(first, 9);
      expect(downs.map(bar), JSON.stringify(map)).toEqual(Array.from({ length: 12 }, (_, i) => 10 + i));
      expect(downs.map(beat), JSON.stringify(map)).toEqual(want);
    }
  });

  it('the late marker\'s two lines, 0.02 beat apart in two bars, are one beat; the lines before and after them one each', () => {
    const A = song(40, LATE);
    const bar = songBarCounter(A), beat = songBeatCounter(A);
    expect([bar(33), bar(34), bar(34.02)]).toEqual([9, 9, 10]);
    expect([beat(32), beat(33), beat(34), beat(34.02), beat(35.02), beat(38.02)]).toEqual([33, 34, 35, 35, 36, 39]);
  });

  it('lines half a beat apart or more stay two beats, a downbeat after them too', () => {
    // the marker 0.25 s (half a beat) late, Beat 1 on it: the line at 34 and the downbeat at 34.5 are two beats
    const A = song(40, [{ start: 0, bpm: 120, anchor: 0 }, { start: 17.25, bpm: 120, anchor: 17.25 }]);
    const beat = songBeatCounter(A);
    expect(34.5 - 34).toBeGreaterThanOrEqual(PARTIAL_BAR_MIN);
    expect([beat(34), beat(34.5), beat(35.5)]).toEqual([35, 36, 37]);
  });

  it('a first line that is no downbeat, in a partial bar of its own, is the line before it moved as well', () => {
    // Beat 1 a beat before the marker at 17 s: the new range starts on its beat 2 at 34 (a partial bar, bar 10), its downbeat at 37;
    // 10 ms late (34.02 … 37.02) the old grid draws 34 as well — the downbeat at 37.02 is still the 38th beat
    const on = song(40, [{ start: 0, bpm: 120, anchor: 0 }, { start: 17.0, bpm: 120, anchor: 16.5 }]);
    const late = song(40, [{ start: 0, bpm: 120, anchor: 0 }, { start: 17.01, bpm: 120, anchor: 16.51 }]);
    const [barOn, barLate] = [songBarCounter(on), songBarCounter(late)];
    expect([barOn(34), barOn(37)]).toEqual([10, 11]);
    expect([barLate(34), barLate(34.02), barLate(37.02)]).toEqual([9, 10, 11]);
    expect(songBeatCounter(on)(37)).toBe(38);
    expect(songBeatCounter(late)(37.02)).toBe(38);
  });

  it('a song without anchors is counted as before: the line\'s index + 1', () => {
    for (const map of [[{ start: 0, bpm: 120 }], [{ start: 0, bpm: 120 }, { start: 17.01, bpm: 120 }], [{ start: 0, bpm: 120 }, { start: 16.99, bpm: 97 }, { start: 17.2, bpm: 133 }]]) {
      const A = song(40, map);
      const beat = songBeatCounter(A);
      const lines = tempoGridLines(A, 0, A.totalBeats);
      expect(lines.length).toBeGreaterThan(40);
      for (const l of lines) expect(beat(l.beat), JSON.stringify(map)).toBe(l.index + 1);
    }
  });
});

// ---------------------------------------------------------------------------------------------
// SIGNAL NOTES' ruler, drawn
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

describe('SIGNAL NOTES after a 2/4 bar and a late marker (0.23.1 H3 X1)', () => {
  let calls: Call[];
  let canvas: HTMLCanvasElement;
  beforeEach(() => {
    calls = [];
    canvas = document.createElement('canvas');
    vi.spyOn(canvas, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 800, 216));
    vi.spyOn(canvas, 'getContext').mockReturnValue(recordingContext(calls) as unknown as CanvasRenderingContext2D);
    E.snZoom = 1; E.snOff = 0; E.snScrollY = 0; E.snSolo = null;
    E.lanes = [{ name: 'Low', color: '#f00' }];
    setNotes([]);
    useApp.setState({ kfSnap: false });
    usePrefs.setState((s) => ({
      editorVisibility: { ...s.editorVisibility, notes: { ...s.editorVisibility.notes, grid: true, tempo: false, sections: false } },
      rev: s.rev + 1,
    }));
  });
  afterEach(() => { vi.restoreAllMocks(); });

  it('labels bar 11 on 39 and every other bar after it four beats on per bar, whether the marker is on time or 10 ms late (late read 40, 48 …)', () => {
    for (const [map, eleventh] of [[ON, 38], [LATE, 38.02]] as const) {
      calls.length = 0;
      songDataFor('song-meter').analysis = song(40, [...map]);
      songDataFor('song-meter').kfTracks = [];
      songDataFor('song-meter').paramGroups = [];
      setActiveSong('song-meter');
      drawSigNotes(canvas, null);
      const got = calls.filter((c) => c.fn === 'fillText' && c.font === '9px "Red Hat Mono",monospace' && /^\d+$/.test(String(c.args[0])))
        .map((c) => ({ text: String(c.args[0]), x: c.args[1] as number }));
      expect(got.map((l) => l.text), JSON.stringify(map)).toEqual(['1', '9', '17', '25', '33', '39', '47', '55', '63', '71', '79']);
      expect(got[5].x).toBeCloseTo(snB2x(eleventh, snGeom(canvas)!) + 3, 6);
    }
  });
});
