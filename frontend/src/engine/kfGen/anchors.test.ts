/**
 * 0.25.0 — the anchors (engine/kfGen/anchors.ts): section spans on the bar lines the ruler draws, families and their
 * B halves, SAME PLACE / END placement, and the small lookups every range and move reads. sectionStarts moved here
 * from kfView.ts verbatim — pinned against a frozen copy of efcc896's, and kfView still hands out the same function.
 */
import { describe, expect, it } from 'vitest';
import {
  barBefore, cueBeats, defaultAlign, downbeatsIn, familyOf, familySpans, placeInSection, sectionIndexAtRaw, sectionSpanAt, sectionSpans, sectionStarts,
  snapEdge, songEndBeat, type SectionEdge, type SectionSpan,
} from './anchors';
import { sectionStarts as viewSectionStarts } from '../kfView';
import { nearestDownbeat } from '../kfSnap';
import { secondsToBeat, songBarCounter, type TempoRange } from '../tempoMap';
import type { Analysis, Section } from '../analysis';

const sec = (name: string, start: number, end: number): Section => ({ name, start, end, e: 0.5, color: '#fff' });
function analysis(sections: Section[], o: { bpm?: number; dur?: number; tempoMap?: TempoRange[] } = {}): Analysis {
  const bpm = o.bpm ?? 120, dur = o.dur ?? 30;
  const f = new Float32Array(10).fill(0.5);
  return {
    dur, sr: 44100, bpm, beatDur: 60 / bpm, totalBeats: (dur * bpm) / 60, beats: [0], downbeats: [0], tempoMap: o.tempoMap,
    C: { full: f, low: f, bass: f, mid: f, high: f, pitch: f, energy: f, brightness: f, vocal: f, density: f },
    flux: f, wpk: f, pitchData: f, events: { KICK: [], SNARE: [], HAT: [] }, allEvents: [], bassNotes: [], sections,
  } as Analysis;
}

/** efcc896's kfView.sectionStarts, frozen. */
function sectionStartsEfc(A: Analysis): SectionEdge[] {
  const barOf = songBarCounter(A);
  const edges: (SectionEdge & { t: number })[] = [];
  for (const s of A.sections ?? []) {
    if (!Number.isFinite(s.start)) continue;
    const beat = nearestDownbeat(A, secondsToBeat(A, s.start));
    if (Number.isFinite(beat)) edges.push({ beat, name: s.name || 'section', bar: barOf(beat), t: s.start });
  }
  edges.sort((a, b) => a.beat - b.beat || a.t - b.t);
  const out: SectionEdge[] = [];
  for (const { beat, name, bar } of edges) {
    const last = out[out.length - 1];
    if (last && beat - last.beat < 1e-3) last.name = name;
    else out.push({ beat, name, bar });
  }
  return out;
}

/** FATHOM-like: 180 BPM, Beat 1 at 2.1333 s, a section every 6 s — and a sliver just before DROP that lands on its bar line. */
const fathom = () => analysis(
  [sec('INTRO', 0, 6), sec('VERSE', 6, 11.9), sec('SLIVER', 11.9, 12), sec('DROP', 12, 18), sec('CHORUS 2', 18, 24), sec('CHORUS 2 B', 24, 30)],
  { bpm: 180, dur: 30, tempoMap: [{ start: 0, bpm: 180, anchor: 2.1333 }] },
);

describe('sectionStarts moved verbatim', () => {
  it('equals efcc896\'s on the kfFrameJump fixtures and a FATHOM-like one; kfView re-exports the very function', () => {
    const fixtures = [
      analysis([sec('INTRO', 0, 7.97), sec('VERSE', 7.97, 15.97), sec('CHORUS 2', 15.97, 23.97), sec('OUTRO', 23.97, 30)]),
      analysis([sec('B', 16.02, 20), sec('', 3.98, 8), sec('A', 15.97, 16.02)]),
      fathom(),
      analysis([sec('X', Number.NaN, 4), sec('Y', 4, 30)]),
    ];
    for (const A of fixtures) expect(sectionStarts(A)).toEqual(sectionStartsEfc(A));
    expect(sectionStarts(fixtures[0])).toEqual([{ beat: 0, name: 'INTRO', bar: 1 }, { beat: 16, name: 'VERSE', bar: 5 }, { beat: 32, name: 'CHORUS 2', bar: 9 }, { beat: 48, name: 'OUTRO', bar: 13 }]);
    expect(viewSectionStarts).toBe(sectionStarts);
  });
});

describe('sectionSpans: the sections on the bar lines, index-aligned', () => {
  it('FATHOM-like: snapped starts 2.4, 18.4, 34.4, 54.4, 70.4 (r3); a merged sliver is empty and the later name holds its bar', () => {
    const A = fathom();
    const spans = sectionSpans(A, true);
    expect(spans.map((s) => s.index)).toEqual([0, 1, 2, 3, 4, 5]);
    expect(spans.map((s) => s.from)).toEqual([2.4, 18.4, 34.4, 34.4, 54.4, 70.4]);
    expect(spans.map((s) => s.to)).toEqual([18.4, 34.4, 34.4, 54.4, 70.4, 90]);
    expect(spans.map((s) => s.empty)).toEqual([false, false, true, false, false, false]);
    expect(spans[3].name).toBe('DROP');
    expect(sectionSpanAt(spans, 35)!.name).toBe('DROP');
    // the raw starts stay on the grid at the sections' own times; the pickup before 2.4 is no section's
    expect(spans.map((s) => s.rawFrom)).toEqual([0, 18, 35.7, 36, 54, 72]);
    expect(sectionSpanAt(spans, 1)).toBeNull();
    // SNAP off: the sections' own times
    expect(sectionSpans(A, false).map((s) => s.from)).toEqual([0, 18, 35.7, 36, 54, 72]);
    // the bar each starts on, as the ruler numbers it
    const barOf = songBarCounter(A);
    expect(spans[4].bar).toBe(barOf(nearestDownbeat(A, 54)));
  });

  it('B halves: CHORUS 2 B right after CHORUS 2 belongs to its occurrence; a renamed or moved half does not', () => {
    const spans = sectionSpans(fathom(), true);
    expect(spans[4].bHalves).toEqual([5]);
    expect(spans[4].occTo).toBe(90);
    expect(spans[4].family).toBe('CHORUS');
    expect(spans[5].family).toBe('CHORUS B');
    const other = sectionSpans(analysis([sec('CHORUS 2', 0, 8), sec('BRIDGE', 8, 16), sec('CHORUS 2 B', 16, 30)]), true);
    expect(other[0].bHalves).toEqual([]);
    expect(other[0].occTo).toBe(other[0].to);
    const two = sectionSpans(analysis([sec('chorus', 0, 8), sec(' Chorus  B ', 8, 16), sec('CHORUS B B', 16, 24), sec('OUTRO', 24, 30)]), true);
    expect(two[0].bHalves).toEqual([1, 2]);
    expect(two[0].occTo).toBe(48);
  });

  it('families: the members of a family in song order, none for an unnamed section', () => {
    const spans = sectionSpans(analysis([sec('CHORUS', 0, 8), sec('VERSE 2', 8, 12), sec('Chorus 2', 12, 20), sec('', 20, 24), sec('CHORUS 3', 24, 30)]), true);
    expect(familySpans(spans, 'CHORUS').map((s) => s.index)).toEqual([0, 2, 4]);
    expect(familySpans(spans, '')).toEqual([]);
    expect(spans[3].name).toBe('section');
    expect(spans[3].family).toBe('');
  });
});

describe('familyOf', () => {
  it('CHORUS 2 → CHORUS; CHORUS 2 B → CHORUS B; BREAKDOWN → BREAKDOWN; \'\' → \'\'', () => {
    expect(familyOf('CHORUS 2')).toBe('CHORUS');
    expect(familyOf('CHORUS 2 B')).toBe('CHORUS B');
    expect(familyOf('CHORUS B')).toBe('CHORUS B');
    expect(familyOf('BREAKDOWN')).toBe('BREAKDOWN');
    expect(familyOf('  chorus 12 ')).toBe('CHORUS');
    expect(familyOf('CHORUS 2 B B')).toBe('CHORUS B B');
    expect(familyOf('')).toBe('');
  });
});

describe('placeInSection and the default ALIGN', () => {
  // CHORUS 16–48 (8 bars), VERSE 48–64, CHORUS 3 64–96, SHORT 96–100, OUTRO 100–120 (120 BPM, 60 s)
  const A = analysis([sec('INTRO', 0, 8), sec('CHORUS', 8, 24), sec('VERSE', 24, 32), sec('CHORUS 3', 32, 48), sec('SHORT', 48, 50), sec('OUTRO', 50, 60)], { dur: 60 });
  const spans = sectionSpans(A, true);
  const [, chorus, , chorus3, short] = spans;

  it('SAME PLACE puts bars 5–8 of CHORUS on bars 5–8 of CHORUS 3, and skips a member too short, with the reason', () => {
    const src = { from: 32, to: 48 };                                // bars 5–8 of CHORUS (16–48)
    expect(placeInSection(src, chorus, chorus3, 'same')).toEqual({ at: 80, from: 80, to: 96, readFrom: 32, label: 'CHORUS 3' });
    expect(placeInSection(src, chorus, short, 'same')).toEqual({ skipped: 'SHORT is too short for bar 5 of CHORUS' });
    // cut at the member's end when it runs past
    expect(placeInSection({ from: 16, to: 40 }, chorus, short, 'same')).toEqual({ at: 96, from: 96, to: 100, readFrom: 16, label: 'SHORT' });
  });

  it('END ends on the member\'s end; a longer source is read from its tail and never starts before the member', () => {
    expect(placeInSection({ from: 44, to: 48 }, chorus, chorus3, 'end')).toEqual({ at: 92, from: 92, to: 96, readFrom: 44, label: 'CHORUS 3' });
    expect(placeInSection({ from: 32, to: 48 }, chorus, short, 'end')).toEqual({ at: 96, from: 96, to: 100, readFrom: 44, label: 'SHORT' });
  });

  it('defaultAlign: END for a build ending at its home\'s end, SAME PLACE for a whole section or anything else', () => {
    expect(defaultAlign({ from: 44, to: 48 }, chorus)).toBe('end');
    expect(defaultAlign({ from: 16, to: 48 }, chorus)).toBe('same');
    expect(defaultAlign({ from: 20, to: 28 }, chorus)).toBe('same');
    expect(defaultAlign({ from: 44, to: 48 }, null)).toBe('same');
  });
});

describe('the small lookups', () => {
  it('songEndBeat of a fractional total; snapEdge with SNAP off is r3, with it the nearest drawn bar line, inside the song', () => {
    expect(songEndBeat(90.4567)).toBe(90.456);
    expect(songEndBeat(64)).toBe(64);
    expect(songEndBeat(-1)).toBe(0);
    const A = fathom();
    expect(snapEdge(A, 35.12345, false)).toBe(35.123);
    expect(snapEdge(A, 35.7, true)).toBe(34.4);
    expect(snapEdge(A, 1000, false)).toBe(90);
    expect(barBefore(A, 37, true)).toBe(34.4);
    expect(barBefore(A, 34.4, true)).toBe(34.4);
    expect(barBefore(A, 1, true)).toBe(1);                         // the pickup: no bar line before it
    expect(barBefore(A, 37.1234, false)).toBe(37.123);
    expect(downbeatsIn(A, 30, 50)).toEqual([30.4, 34.4, 38.4, 42.4, 46.4]);
  });

  it('sectionIndexAtRaw reads the sections\' own times; cueBeats sorted and inside the song', () => {
    const A = fathom();
    expect(sectionIndexAtRaw(A, 35)).toBe(1);                        // raw: VERSE until 35.7, where the snapped span is DROP's
    expect(sectionIndexAtRaw(A, 35.8)).toBe(2);
    expect(sectionIndexAtRaw(A, -1)).toBe(-1);
    const cues = cueBeats(A, [{ id: 'b', t: 10, name: 'B', dept: 'video' }, { id: 'a', t: 2, name: 'A', dept: 'lighting' }, { id: 'x', t: 99, name: 'X', dept: 'audio' }]);
    expect(cues.map((c) => [c.id, c.beat])).toEqual([['a', 6], ['b', 30]]);
  });

  it('a span holding a beat is the non-empty one; SectionSpan carries what the dialogs name', () => {
    const spans: SectionSpan[] = sectionSpans(fathom(), true);
    expect(sectionSpanAt(spans, 34.4)!.index).toBe(3);
    expect(sectionSpanAt(spans, 90)).toBeNull();
  });
});
