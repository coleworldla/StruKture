/**
 * BEAT GATES [0.42.0] — the grids the edge engine counts on (D3, N1): beat and bar numbers song-wide as the rulers count
 * them, never restarting at an anchored marker; a song without a BPM / BEAT GRID on its detected beats from its first
 * downbeat; a deck on its own bars; a position on the grid that follows every tempo change; and every trigger's newest
 * opening on it.
 */
import { describe, expect, it } from 'vitest';
import { deckBeatGrid, gridPos, gridPosMemo, gridSec, lineAt, songBeatGrid } from './songGrid';
import { triggerAt } from './gateEdges';
import { applyTempoMap, makeBeatToSeconds, songBarCounter, tempoGridLines } from './tempoMap';
import type { DeckVisual } from './deckVisual';
import type { GateTrigger } from './routeGate';
import { gateAnalysis } from '@/test/gateTestKit';

const mapped = (ranges: Parameters<typeof applyTempoMap>[1], dur = 60) => { const A = gateAnalysis(dur); applyTempoMap(A, ranges); return A; };
const repeat = (every: number, unit: 'beat' | 'bar', offsetBeats: number): GateTrigger => ({ kind: 'repeat', unit, every, offsetBeats, periodBeats: every * (unit === 'bar' ? 4 : 1) });

describe('a song with a BPM / BEAT GRID: numbered song-wide, as the rulers count', () => {
  it('an anchored marker never starts the count again: every drawn downbeat carries songBarCounter\'s number, and phrase 2 starts at bar 9 across the marker', () => {
    const A = mapped([{ start: 0, bpm: 120, anchor: 0 }, { start: 10.1, bpm: 100, anchor: 10.3 }]);
    const g = songBeatGrid(A)!;
    const toSec = makeBeatToSeconds(A), barNo = songBarCounter(A);
    const downs = tempoGridLines(A, 0, A.totalBeats, 1).filter((l) => l.downbeat);
    expect(downs.length).toBeGreaterThan(20);
    let last = 0;
    for (const d of downs) {
      const j = lineAt(g, toSec(d.beat));
      expect(g.bar[j]).toBe(barNo(d.beat));
      expect(g.bar[j]).toBeGreaterThan(last);                     // never restarts at the marker (C10, R13)
      last = g.bar[j];
    }
    // bar 6 starts at 10.0 s; the marker at 10.1 s puts its Beat 1 at 10.3 s — bar 7 there, not bar 1
    expect(g.bar[lineAt(g, 10.0)]).toBe(6);
    expect(g.sec[g.barLine.get(7)!]).toBeCloseTo(10.3, 9);
    const nine = g.sec[g.barLine.get(9)!];
    expect(triggerAt(g, { kind: 'phrase' }, nine + 0.01, 1)).toMatchObject({ index: 2, at: nine });
    expect(triggerAt(g, { kind: 'phrase' }, nine - 0.01, 1)).toMatchObject({ index: 1, at: g.sec[g.barLine.get(1)!] });
    // beat numbers are consecutive song-wide
    for (let i = 1; i < g.num.length; i++) expect(g.num[i] - g.num[i - 1]).toBe(1);
  });

  it('two lines 0.02 beat apart (a marker set a hair late, Beat 1 on it) are one beat, and the later is kept', () => {
    const A = mapped([{ start: 0, bpm: 120, anchor: 0 }, { start: 4.01, bpm: 120, anchor: 4.01 }]);
    const g = songBeatGrid(A)!;
    expect([...g.sec].some((s) => Math.abs(s - 4.0) < 1e-6)).toBe(false);
    const j = lineAt(g, 4.01);
    expect(g.sec[j]).toBeCloseTo(4.01, 9);
    expect(g.num[j]).toBe(9);                                     // beat 9 at 4.0 s, one beat
    expect(g.num[j + 1]).toBe(10);
    expect(g.bar[j]).toBe(3);
  });

  it('a partial bar of half a beat or more counts as a bar; a bar with no line has no edge', () => {
    // the marker at 3.0 s (beat 6) puts its own Beat 1 at 3.5 s: beats 6–7 are a partial bar of one beat — bar 3
    const A = mapped([{ start: 0, bpm: 120, anchor: 0 }, { start: 3.0, bpm: 120, anchor: 3.5 }]);
    const g = songBeatGrid(A)!;
    expect(g.bar[lineAt(g, 2.0)]).toBe(2);
    expect(g.bar[lineAt(g, 3.0)]).toBe(3);
    expect(g.bar[lineAt(g, 3.5)]).toBe(4);
    expect(triggerAt(g, { kind: 'bar' }, 3.2, 1)).toMatchObject({ index: 3, at: 3.0 });
    // a deck whose player sent two bar lines inside one beat: bar 2 has no line, so it never opens
    const v = { beats: [0, 0.5, 1.0, 1.5, 2.0], bars: [0, 0.2, 0.3, 2.0] } as unknown as DeckVisual;
    const d = deckBeatGrid(v)!;
    expect(d.barLine.has(2)).toBe(false);
    expect(d.bar[1]).toBe(3);
    expect(triggerAt(d, repeat(1, 'bar', 0), 0.6, 1)).toMatchObject({ index: 2, at: 0.5 });   // step 1 (bar 2) has no line: the newest is bar 3's
  });
});

describe('a song without one (N1): its detected beats', () => {
  it('lines are A.beats at their 0.137 s phase, beat 1 the first detected downbeat — never the rulers\' lines from 0 s', () => {
    const A = gateAnalysis(30);
    A.downbeats = A.beats.filter((_, i) => i % 4 === 1);           // the first downbeat is the second beat: a pickup
    const g = songBeatGrid(A)!;
    expect([...g.sec]).toEqual(A.beats);
    expect(g.sec[0]).toBeCloseTo(0.137, 9);
    expect([...g.sec].some((s) => Math.abs(s % 0.5) < 1e-9)).toBe(false);
    expect([g.num[0], g.num[1], g.num[2]]).toEqual([0, 1, 2]);
    expect([g.bar[0], g.bar[1], g.bar[4], g.bar[5]]).toEqual([0, 1, 1, 2]);
    expect(triggerAt(g, { kind: 'bar' }, 0.2, 1)).toBeNull();      // the pickup is bar 0: no bar opens
    expect(triggerAt(g, { kind: 'bar' }, 0.7, 1)).toMatchObject({ index: 1, at: A.beats[1] });
  });
});

describe('positions on the grid', () => {
  it('gridPos is monotonic and continuous across a tempo change, and gridSec is its inverse', () => {
    const A = mapped([{ start: 0, bpm: 120 }, { start: 10, bpm: 90 }], 30);
    const g = songBeatGrid(A)!;
    let prev = -Infinity;
    for (let x = 0; x < 30; x += 0.01) {
      const P = gridPos(g, x);
      expect(P).toBeGreaterThan(prev);
      if (prev > -Infinity) expect(P - prev).toBeLessThan(0.021);   // ≤ 0.01 s at 120 BPM is 0.02 beat: no step
      prev = P;
      expect(gridSec(g, P)).toBeCloseTo(x, 9);
    }
    expect(gridPos(g, 10)).toBeCloseTo(21, 9);                   // beat 1 at 0 s: 20 beats in 10 s
    expect(gridPos(g, 10 + 2 / 3)).toBeCloseTo(22, 9);           // then 90 BPM
    expect(gridPosMemo(g, 12)).toBe(gridPos(g, 12));
    expect(gridPosMemo(g, 12)).toBe(gridPosMemo(g, 12));
  });
});

describe('the triggers\' newest opening', () => {
  const g = songBeatGrid(gateAnalysis(30))!;                      // beat n at 0.137 + (n − 1) · 0.5, a bar every 4
  const b = (n: number) => 0.137 + (n - 1) * 0.5;

  it('beat, bar, phrase', () => {
    expect(triggerAt(g, { kind: 'beat' }, 0.1, 0.25)).toBeNull();
    expect(triggerAt(g, { kind: 'beat' }, b(3) + 0.2, 0.25)).toEqual({ index: 3, at: b(3), closeP: 3.25, level: 1 });
    expect(triggerAt(g, { kind: 'beat' }, b(3), 0.25)?.index).toBe(3);   // exactly on the line
    expect(triggerAt(g, { kind: 'bar' }, b(7), 1)).toMatchObject({ index: 2, at: b(5), closeP: 6 });
    expect(triggerAt(g, { kind: 'phrase' }, b(40), 1)).toMatchObject({ index: 2, at: b(33) });
  });

  it('section: the one holding the playhead — none in a gap, never section 0 for it (G15)', () => {
    const sections = [{ start: 0, end: 10, name: 'A', e: 0, color: '' }, { start: 12, end: 20, name: 'B', e: 0, color: '' }];
    expect(triggerAt(g, { kind: 'section' }, 5, 1, { sections })).toMatchObject({ index: 1, at: 0 });
    expect(triggerAt(g, { kind: 'section' }, 11, 1, { sections })).toBeNull();
    expect(triggerAt(g, { kind: 'section' }, 12, 1, { sections })).toMatchObject({ index: 2, at: 12 });
  });

  it('REPEAT every ½ beat STARTING ON 1¼, every 3 beats, every 2 bars STARTING ON 2', () => {
    const half = repeat(0.5, 'beat', 0.25);
    // P 1.2: before 1¼ — the newest is the step before beat 1, at ¾ (0.012 s, a pickup step)
    expect(triggerAt(g, half, b(1) + 0.1, 0.25)).toMatchObject({ index: -1, at: expect.closeTo(0.012, 9) });
    expect(triggerAt(g, half, b(1) + 0.13, 0.25)).toMatchObject({ index: 0, at: b(1) + 0.125, closeP: 1.5 });
    expect(triggerAt(g, half, b(2) + 0.2, 0.25)).toMatchObject({ index: 2, at: b(2) + 0.125 });   // P 2¼
    const three = repeat(3, 'beat', 0);
    expect([b(1), b(4), b(7)].map((s) => triggerAt(g, three, s + 0.01, 1)?.at)).toEqual([b(1), b(4), b(7)]);
    expect(triggerAt(g, three, b(6), 1)?.at).toBe(b(4));
    const twoBars = repeat(2, 'bar', 1);
    expect(triggerAt(g, twoBars, b(1) + 0.1, 1)).toBeNull();      // bar 1 before its beat 2
    expect(triggerAt(g, twoBars, b(2), 1)).toMatchObject({ index: 0, at: b(2) });
    expect(triggerAt(g, twoBars, b(9), 1)).toMatchObject({ index: 0, at: b(2) });   // bar 3's downbeat: before its beat 2
    expect(triggerAt(g, twoBars, b(10), 1)).toMatchObject({ index: 1, at: b(10) });
    expect(triggerAt(g, twoBars, b(17), 1)).toMatchObject({ index: 1 });            // bar 5 starts the third step at its beat 2
    expect(triggerAt(g, twoBars, b(18), 1)).toMatchObject({ index: 2, at: b(18) });
  });
});

describe('the cache (G14)', () => {
  it('the same grid while nothing changes; another after applyTempoMap and after its undo', () => {
    const A = gateAnalysis(30);
    const g1 = songBeatGrid(A);
    expect(songBeatGrid(A)).toBe(g1);
    const before = { beats: A.beats, downbeats: A.downbeats, totalBeats: A.totalBeats };
    applyTempoMap(A, [{ start: 0, bpm: 128, anchor: 0.137 }]);
    const g2 = songBeatGrid(A);
    expect(g2).not.toBe(g1);
    expect(g2!.sec[1] - g2!.sec[0]).toBeCloseTo(60 / 128, 9);
    expect(songBeatGrid(A)).toBe(g2);
    // the undo (notes.ts): the map deleted, the detected grid put back
    delete A.tempoMap;
    A.beats = before.beats; A.downbeats = before.downbeats; A.totalBeats = before.totalBeats;
    const g3 = songBeatGrid(A)!;
    expect(g3).not.toBe(g2);
    expect([...g3.sec]).toEqual(before.beats);
  });

  it('a deck\'s grid: beat 1 on its first bar line (within 1 ms, X30), its own bars — a 3-beat bar honoured', () => {
    const v = { beats: [0.2, 0.7, 1.2, 1.7, 2.2, 2.7, 3.2], bars: [0.7004, 2.2] } as unknown as DeckVisual;
    const g = deckBeatGrid(v)!;
    expect([...g.num]).toEqual([0, 1, 2, 3, 4, 5, 6]);
    expect([...g.bar]).toEqual([0, 1, 1, 1, 2, 2, 2]);
    expect(deckBeatGrid(v)).toBe(g);
    expect(deckBeatGrid({ beats: [1], bars: [] } as unknown as DeckVisual)).toBeNull();
  });
});
