/**
 * 0.24.0 W1-SNAP — KEYFRAMES' one snapper (engine/kfSnap.ts): the keys' own 1/1000-beat grid, the GRID line on the
 * tempo map's own lines, the insert cap and the "key already there" window, the drawn downbeat nearest a point, and
 * the one competition rule — the nearer of the grid line and a SNAP TO target within 8 px wins, the grid line a tie,
 * nothing pulls with SNAP off.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import type { Analysis } from './analysis';
import { denseLane, gridSnapBeat, insertDiv, nearestDownbeat, nearWindow, onKeyGrid, pickSnap, snapToGrid, type SnapCandidate } from './kfSnap';
import { applyTempoMap, tempoGridLines, type TempoRange } from './tempoMap';
import { snapKeyBeat } from './keyframes';
import { totalBeats } from './notes';
import { setActiveSong, songDataFor } from './state';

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
/** A seeded generator: the same "random" beats every run. */
function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => { s = (s + 0x6d2b79f5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const downbeats = (A: Analysis) => tempoGridLines(A, 0, A.totalBeats).filter((l) => l.downbeat).map((l) => l.beat);

// 120 BPM from Beat 1 at 0; a 90 BPM marker at 10.012 s — 12 ms after the true downbeat at 10 s (beat 20), Beat 1 on the
// true downbeat: the second range's grid runs from 20.006, so its downbeats are 24.006, 28.006 … (songBarTail's LATE)
const LATE: TempoRange[] = [{ start: 0, bpm: 120, anchor: 0 }, { start: 10.012, bpm: 90, anchor: 10.0 }];
// …and one whose second range sits a third of a beat off the first's phase, so a plain multiple of the division is no line there
const SHIFTED: TempoRange[] = [{ start: 0, bpm: 120, anchor: 0 }, { start: 10, bpm: 100, anchor: 10.2 }];

afterEach(() => { setActiveSong(null); });

describe('onKeyGrid — the keys\' own grid', () => {
  it('equals keyframes.snapKeyBeat(b, false) on 1000 random beats, with no song (no limit) and with one (its length)', () => {
    const next = rng(24);
    const beats = Array.from({ length: 1000 }, () => (next() * 300 - 20) + (next() < 0.2 ? 0.0005 : 0));
    beats.push(0, -0.0004, -0.0006, 0.0005, 20.5805, 239.9996, 240.0004, 1e-7, 1e9);
    setActiveSong(null);
    for (const b of beats) expect(onKeyGrid(b)).toBe(snapKeyBeat(b, false));
    const d = songDataFor('kf-snap-grid');
    d.analysis = song(120);
    setActiveSong('kf-snap-grid');
    expect(totalBeats()).toBe(240);
    for (const b of beats) expect(onKeyGrid(b, totalBeats())).toBe(snapKeyBeat(b, false));
  });

  it('rounds to 1/1000 beat and keeps inside [0, limit]; a NaN limit is no limit, never a NaN key', () => {
    expect(onKeyGrid(12.34567)).toBe(12.346);
    expect(onKeyGrid(-3)).toBe(0);
    expect(onKeyGrid(250, 240)).toBe(240);
    expect(onKeyGrid(12.34567, NaN)).toBe(12.346);
  });
});

describe('gridSnapBeat / snapToGrid — the GRID line', () => {
  it('on an anchored map lands on the tempo map\'s own lines at ½, ⅓ and 1/12 beat, and on a downbeat at BAR (4)', () => {
    for (const map of [LATE, SHIFTED]) {
      const A = song(40, map);
      const next = rng(7);
      for (const div of [0.5, 1 / 3, 1 / 12, 4]) {
        const lines = tempoGridLines(A, 0, A.totalBeats, div).map((l) => l.beat);
        const downs = downbeats(A);
        for (let n = 0; n < 200; n++) {
          const b = 1 + next() * (A.totalBeats - 2);
          const g = gridSnapBeat(A, b, div);
          // a line the ruler draws at that division …
          expect(lines.some((l) => Math.abs(l - g) < 1e-9), `div ${div}, beat ${b} → ${g}`).toBe(true);
          // … the nearest one to the pointer …
          const nearest = Math.min(...lines.map((l) => Math.abs(l - b)));
          expect(Math.abs(g - b)).toBeCloseTo(nearest, 9);
          // … and at BAR, a downbeat (a bar line of the ruler's own)
          if (div === 4) expect(downs.some((l) => Math.abs(l - g) < 1e-9), `BAR, beat ${b} → ${g}`).toBe(true);
        }
      }
    }
  });

  it('the anchored line is not the plain multiple: past the shifted marker the bar and beat lines sit a third of a beat over it', () => {
    const A = song(40, SHIFTED);
    // the second range starts at beat 20 at 100 BPM, its Beat 1 at 10.2 s: origin 20 + 0.2·100/60 = 20.333…
    expect(gridSnapBeat(A, 30.1, 4)).toBeCloseTo(28 + 1 / 3, 9);
    expect(gridSnapBeat(A, 30.1, 1)).toBeCloseTo(30 + 1 / 3, 9);
    expect(snapToGrid(A, 30.1, 4)).toBe(28.333);
    expect(Math.round(30.1 / 4) * 4).toBe(32);                           // (what a plain multiple would have said)
  });

  it('without a song: the plain multiple of the division; a division that is no positive number snaps nothing', () => {
    expect(gridSnapBeat(null, 10.3, 0.5)).toBe(10.5);
    expect(gridSnapBeat(null, 10.3, 4)).toBe(12);
    expect(snapToGrid(null, 1.2, 1 / 3)).toBe(1.333);
    expect(snapToGrid(null, 1.2, 1 / 12)).toBe(1.167);
    expect(snapToGrid(null, 250, 4, 240)).toBe(240);
    expect(gridSnapBeat(null, 10.3, 0)).toBe(10.3);
    expect(gridSnapBeat(null, 10.3, NaN)).toBe(10.3);
    expect(gridSnapBeat(song(40, LATE), 10.3, -1)).toBe(10.3);
  });
});

describe('insertDiv / nearWindow', () => {
  it('a key put at the playhead snaps no coarser than a beat; "key already there" is a tenth of a beat, at most half the division', () => {
    expect(insertDiv(4)).toBe(1);
    expect(insertDiv(1)).toBe(1);
    expect(insertDiv(0.25)).toBe(0.25);
    expect(insertDiv(1 / 12)).toBe(1 / 12);
    expect(nearWindow(1 / 16)).toBe(0.03125);
    expect(nearWindow(0.25)).toBe(0.1);
    expect(nearWindow(4)).toBe(0.1);
  });
});

describe('nearestDownbeat', () => {
  it('across a late marker it is the drawn downbeat, not the section\'s own time nor the plain bar multiple', () => {
    const A = song(40, LATE);
    expect(downbeats(A).map((b) => Math.round(b * 1000) / 1000)).toEqual(expect.arrayContaining([20, 24.006, 28.006]));
    // a section the analysis started 30 ms before the downbeat at 24.006 (90 BPM: 0.045 beat early)
    const sectionAt = 24.006 - 0.045;
    const b = nearestDownbeat(A, sectionAt);
    expect(b).toBeCloseTo(24.006, 9);
    expect(downbeats(A).some((l) => l === b)).toBe(true);
    expect(nearestDownbeat(A, 27)).toBeCloseTo(28.006, 9);
    expect(nearestDownbeat(A, 21)).toBe(20);
  });

  it('the earlier of two equally near; the beat itself when there is none', () => {
    const A = song(40);
    expect(nearestDownbeat(A, 2)).toBe(0);
    expect(nearestDownbeat(A, 6)).toBe(4);
    expect(nearestDownbeat(A, 6.001)).toBe(8);
    expect(nearestDownbeat(A, 1e6)).toBe(1e6);
  });
});

describe('pickSnap — the one competition rule', () => {
  const key = (beat: number): SnapCandidate => ({ beat, label: 'key · OPACITY', kind: 'keys' });

  it('a key target 7 px away loses to a bar line 1 px under the pointer', () => {
    // 100 px a beat: the pointer 1 px past the bar line at 32, a key 7 px the other way
    const r = pickSnap(32.01, 32, [key(32.08)], 100);
    expect(r).toEqual({ beat: 32, kind: 'grid', label: null });
  });

  it('a target 3 px away beats a grid line 20 px away — and comes back on the keys\' grid with its label', () => {
    const r = pickSnap(32.2, 32, [key(32.23049)], 100);
    expect(r).toEqual({ beat: 32.23, kind: 'keys', label: 'key · OPACITY' });
    const cue: SnapCandidate = { beat: 32.17, label: 'DROP', kind: 'cue' };
    expect(pickSnap(32.2, 32, [key(32.26), cue], 100)).toEqual({ beat: 32.17, kind: 'cue', label: 'DROP' });
  });

  it('a tie goes to the grid (and between two targets equally near, to the first)', () => {
    // 40 px a beat: the grid line and the key both an eighth of a beat (5 px) from the pointer
    expect(pickSnap(32.125, 32, [key(32.25)], 40)).toEqual({ beat: 32, kind: 'grid', label: null });
    const a: SnapCandidate = { beat: 32.375, label: 'A', kind: 'keys' };
    const b: SnapCandidate = { beat: 32.625, label: 'B', kind: 'hit' };
    expect(pickSnap(32.5, 34, [a, b], 40)).toEqual({ beat: 32.375, kind: 'keys', label: 'A' });
  });

  it('gridBeat null is SNAP off: free placement on the 1/1000-beat grid, no magnet however near', () => {
    expect(pickSnap(32.2004, null, [key(32.2004), key(32.21)], 100)).toEqual({ beat: 32.2, kind: 'free', label: null });
    expect(pickSnap(-0.3, null, [], 100)).toEqual({ beat: 0, kind: 'free', label: null });
  });

  it('candidates beyond 8 px are ignored — the reach is tolPx when given', () => {
    // 64 px a beat (exact in binary): the grid line 16 px from the pointer, a key 9 px away — out of reach
    expect(pickSnap(32.25, 32, [key(32.390625)], 64)).toEqual({ beat: 32, kind: 'grid', label: null });
    // exactly 8 px is within reach
    expect(pickSnap(32.25, 32, [key(32.375)], 64)).toEqual({ beat: 32.375, kind: 'keys', label: 'key · OPACITY' });
    expect(pickSnap(32.25, 32, [key(32.390625)], 64, 10).kind).toBe('keys');
    expect(pickSnap(32.25, 32, [key(32.28125)], 64, 2).kind).toBe('keys');
    expect(pickSnap(32.25, 32, [key(32.296875)], 64, 2).kind).toBe('grid');
  });

  it('a scale that measures no pixel reaches nothing; a candidate that is no number never wins', () => {
    expect(pickSnap(32.2, 32, [key(32.21)], 0).kind).toBe('grid');
    expect(pickSnap(32.2, 32, [key(32.21)], NaN).kind).toBe('grid');
    expect(pickSnap(32.2, 32, [key(NaN)], 100).kind).toBe('grid');
  });
});

describe('denseLane', () => {
  it('more than one key per 8 px of the view', () => {
    expect(denseLane(50, 400)).toBe(false);
    expect(denseLane(51, 400)).toBe(true);
    expect(denseLane(200, 400)).toBe(true);
    expect(denseLane(200, 1600)).toBe(false);
    expect(denseLane(0, 0)).toBe(false);
  });
});

describe('kfSnap.ts is pure', () => {
  it('imports the tempo map and types only — no E, no store, no prefs, no app alias', () => {
    const file = join(dirname(fileURLToPath(import.meta.url)), 'kfSnap.ts');
    const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
    const runtime: string[] = [];
    for (const s of source.statements) {
      if (!ts.isImportDeclaration(s) || !ts.isStringLiteral(s.moduleSpecifier)) continue;
      const clause = s.importClause;
      const named = clause?.namedBindings && ts.isNamedImports(clause.namedBindings) ? clause.namedBindings.elements : undefined;
      const erased = !!clause && (clause.isTypeOnly || (!clause.name && !!named && named.length > 0 && named.every((e) => e.isTypeOnly)));
      if (!erased) runtime.push(s.moduleSpecifier.text);
    }
    expect(runtime).toEqual(['./tempoMap']);
  });
});
