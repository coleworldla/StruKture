/**
 * 0.24.0 — song time: BAR.BEAT on 0.23.1's counters, the four formats, and the time and value grammars.
 *
 * The maps are the ones 0.23.1 pinned the rulers' counts on (songBarTail, songBeatMeterChange, tempoAnchors,
 * songBarCount), copied, plus markers off the 1/1000 key grid, re-phased slivers and random maps: a label must name
 * the line the ruler draws, with the number the ruler writes, and type back to the position it was shown for — except
 * where the count leaves a bar more positions than labels (songTime.ts's header: a bar the ruler draws two downbeats
 * in, or one longer than four beats), where two positions share a label and the later one is meant.
 */
import { describe, expect, it } from 'vitest';
import type { Analysis } from './analysis';
import { applyTempoMap, secondsToBeat, snapTempoBeat, songBarCounter, tempoGridLines, tempoGridSpans, type TempoRange } from './tempoMap';
import {
  applyValueEntry, barBeatOf, beatOfBarBeat, formatBarBeat, formatSeconds, formatTime, parseSeconds, parseTimeEntry, parseValueEntry,
  TIME_FORMATS, type TimeCtx, type ValueEntry,
} from './songTime';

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
const r3 = (b: number) => Math.round(b * 1000) / 1000;
const ctxOf = (A: Analysis, fps = '30', tcOffset?: string): TimeCtx => ({ A, fps, tcOffset });

// songBarTail.test.ts — a 90 BPM marker 12 ms after the true downbeat at 10 s (beat 20)
const TAIL_LATE: TempoRange[] = [{ start: 0, bpm: 120, anchor: 0 }, { start: 10.012, bpm: 90, anchor: 10.0 }];
const TAIL_ON: TempoRange[] = [{ start: 0, bpm: 120, anchor: 0 }, { start: 10.012, bpm: 90, anchor: 10.012 }];
const TAIL_TRUE: TempoRange[] = [{ start: 0, bpm: 120, anchor: 0 }, { start: 10.0, bpm: 90, anchor: 10.0 }];
// songBeatMeterChange.test.ts — bar 9 (beats 32 … 34) a 2/4 bar, then 4/4 from the marker at 17 s; the same marker 10 ms late
const METER_ON: TempoRange[] = [{ start: 0, bpm: 120, anchor: 0 }, { start: 17.0, bpm: 120, anchor: 17.0 }];
const METER_LATE: TempoRange[] = [{ start: 0, bpm: 120, anchor: 0 }, { start: 17.01, bpm: 120, anchor: 17.01 }];
// songBarCount.test.ts — 120 BPM with Beat 1 at 0.5 s, then 90 BPM from 60 s with Beat 1 at 60.2 s (its first downbeat at 120.3)
const REPORT: TempoRange[] = [{ start: 0, bpm: 120, anchor: 0.5 }, { start: 60, bpm: 90, anchor: 60.2 }];
// [0.24.0 fix] Beat 1 on a marker whose beat is off the 1/1000 key grid and rounds DOWN onto it: a key snapped onto the
// ruler's downbeat lies just before the range's start — 21.33333 (bar 7) keyed at 21.333, 24.6912 (bar 8) at 24.691
const OFF_128: TempoRange[] = [{ start: 0, bpm: 128, anchor: 0 }, { start: 10, bpm: 100, anchor: 10 }];
const OFF_3456: TempoRange[] = [{ start: 0, bpm: 120, anchor: 0 }, { start: 12.3456, bpm: 100, anchor: 12.3456 }];
// [0.24.0 fix] a re-phased range under half a beat with no downbeat (21.8 … 22), which songBarCounter folds into bar 6
const FOLDED: TempoRange[] = [{ start: 0, bpm: 120, anchor: 0 }, { start: 10.9, bpm: 120, anchor: 10.85 }, { start: 11.0, bpm: 120, anchor: 11.0 }];
// [0.24.0 fix] a pickup split by a marker with its own Beat 1: 3 beats at 120 BPM, then 1.5 at 100 — bar 0 is 4.5 beats
const SPLIT_PICKUP: TempoRange[] = [{ start: 0, bpm: 120, anchor: 1.5 }, { start: 1.5, bpm: 100, anchor: 2.4 }];

const FIXTURES: [string, number, TempoRange[] | undefined][] = [
  ['legacy (no tempo map)', 30, undefined],
  ['songBarTail LATE', 20, TAIL_LATE],
  ['songBarTail ON', 20, TAIL_ON],
  ['songBarTail TRUE', 20, TAIL_TRUE],
  ['songBarTail 0.3 s late, Beat 1 on the true downbeat', 20, [{ start: 0, bpm: 120, anchor: 0 }, { start: 10.3, bpm: 90, anchor: 10.0 }]],
  ['songBarTail 0.3 s late, Beat 1 on it', 20, [{ start: 0, bpm: 120, anchor: 0 }, { start: 10.3, bpm: 90, anchor: 10.3 }]],
  ['songBarTail no anchors', 30, [{ start: 0, bpm: 120 }, { start: 10.2, bpm: 120 }, { start: 10.22, bpm: 133 }, { start: 14.9, bpm: 71 }]],
  ['songBeatMeterChange ON', 40, METER_ON],
  ['songBeatMeterChange LATE', 40, METER_LATE],
  ['songBeatMeterChange half a beat late', 40, [{ start: 0, bpm: 120, anchor: 0 }, { start: 17.25, bpm: 120, anchor: 17.25 }]],
  ['songBeatMeterChange first line no downbeat', 40, [{ start: 0, bpm: 120, anchor: 0 }, { start: 17.0, bpm: 120, anchor: 16.5 }]],
  ['songBeatMeterChange first line no downbeat, late', 40, [{ start: 0, bpm: 120, anchor: 0 }, { start: 17.01, bpm: 120, anchor: 16.51 }]],
  ['tempoAnchors phase reset', 30, [{ start: 0, bpm: 120, anchor: 0 }, { start: 10.2, bpm: 90, anchor: 10.2 }]],
  ['tempoAnchors on a downbeat', 30, [{ start: 0, bpm: 120, anchor: 0 }, { start: 10, bpm: 120, anchor: 10 }]],
  ['tempoAnchors same tempo re-phased', 30, [{ start: 0, bpm: 120, anchor: 0 }, { start: 10.2, bpm: 120, anchor: 10.2 }]],
  ['tempoAnchors legacy phase', 30, [{ start: 0, bpm: 120 }, { start: 10.2, bpm: 90 }]],
  ['tempoAnchors outside reference', 30, [{ start: 0, bpm: 120, anchor: 0 }, { start: 10, bpm: 60, anchor: 5.5 }]],
  ['tempoAnchors both anchored', 30, [{ start: 0, bpm: 120, anchor: 0.1 }, { start: 10.2, bpm: 90, anchor: 10.4 }]],
  ['songBarCount REPORT', 90, REPORT],
  ['songBarCount REPORT, Beat 1 at 60.5 s', 90, [REPORT[0], { start: 60, bpm: 90, anchor: 60.5 }]],
  ['songBarCount no anchors', 40, [{ start: 0, bpm: 120 }, { start: 10.75, bpm: 100 }]],
  ['songBarCount same phase', 20, [{ start: 0, bpm: 120, anchor: 0 }, { start: 10.25, bpm: 120, anchor: 12 }]],
  ['songBarCount cut short', 20, [{ start: 0, bpm: 120, anchor: 0 }, { start: 10.3, bpm: 120, anchor: 10.3 }]],
  ['songBarCount cut to 0.4', 20, [{ start: 0, bpm: 120, anchor: 0 }, { start: 10.2, bpm: 120, anchor: 10.2 }]],
  ['songBarCount sliver apart', 20, [{ start: 0, bpm: 120, anchor: 0 }, { start: 8.012, bpm: 90, anchor: 8.012 }]],
  ['off the key grid: 128 BPM, Beat 1 on a marker at 10 s', 60, OFF_128],
  ['off the key grid: Beat 1 on a marker at 12.3456 s', 30, OFF_3456],
  ['off the key grid, rounding up: Beat 1 on a marker at 12.3458 s', 30, [{ start: 0, bpm: 120, anchor: 0 }, { start: 12.3458, bpm: 100, anchor: 12.3458 }]],
  ['off the key grid: Beat 1 on a 133 BPM marker at 7.00001 s, a 97 BPM one at 13.77777 s', 30, [{ start: 0, bpm: 120, anchor: 0 }, { start: 7.00001, bpm: 133, anchor: 7.00001 }, { start: 13.77777, bpm: 97, anchor: 13.77777 }]],
  ['a re-phased range under half a beat with no downbeat', 30, FOLDED],
  ['a pickup split by a marker with its own Beat 1', 30, SPLIT_PICKUP],
  ['a pickup split by a marker on its own downbeat', 30, [{ start: 0, bpm: 120, anchor: 1.2 }, { start: 1.0, bpm: 100, anchor: 1.0 }]],
];
// songBarTail.test.ts's sweep of markers set a little off on both sides (the beat counter's subset)
for (const bpm of [90, 133]) {
  for (const dStart of [-0.3, -0.1, -0.012, 0, 0.012, 0.1, 0.3]) {
    for (const dAnchor of [-0.3, -0.1, -0.012, 0, 0.012, 0.1, 0.3]) {
      FIXTURES.push([`sweep ${bpm} BPM, marker ${dStart} s, Beat 1 ${dAnchor} s`, 20, [{ start: 0, bpm: 120, anchor: 0 }, { start: 10 + dStart, bpm, anchor: 10 + dAnchor }]]);
    }
  }
}

interface BarSpan { first: number; last: number; downbeats: number }

/**
 * Each bar's first and last key (1/1000 position) and the downbeats the ruler draws in it. A bar changes only at a
 * downbeat's key or a range's first key, so the label's bar at each of those keys spans the song.
 */
function barSpans(A: Analysis): Map<number, BarSpan> {
  const downs = tempoGridLines(A, 0, A.totalBeats).filter((l) => l.downbeat);
  const end = r3(A.totalBeats);
  const bounds = [...new Set([0, ...tempoGridSpans(A).map((s) => r3(s.from)), ...downs.map((l) => r3(l.beat)), end, r3(end + 0.001)])]
    .filter((b) => b >= 0 && b <= r3(end + 0.001)).sort((x, y) => x - y);
  const out = new Map<number, BarSpan>();
  for (let j = 0; j + 1 < bounds.length; j++) {
    const n = barBeatOf(A, bounds[j]).bar;
    const s = out.get(n);
    if (s) s.last = r3(bounds[j + 1] - 0.001); else out.set(n, { first: bounds[j], last: r3(bounds[j + 1] - 0.001), downbeats: 0 });
  }
  const bar = songBarCounter(A);
  for (const l of downs) { const s = out.get(bar(l.beat)); if (s) s.downbeats++; }
  return out;
}

/**
 * Whether the key b lies in a bar that has more positions than labels (songTime.ts's header): one the ruler draws two
 * downbeats in (a moved downbeat — the stub before it reads as the positions after it), or one longer than four beats
 * (4000 keys: every label a bar has). Only there may two positions share a label.
 */
function mayShare(A: Analysis, bars: Map<number, BarSpan>, b: number): boolean {
  const s = bars.get(barBeatOf(A, b).bar);
  return !!s && (s.downbeats >= 2 || Math.round((s.last - s.first) * 1000) + 1 > 4000);
}

/** Which tempo range a drawn line is: the last whose start is at or before it (tempoGridLines' own tolerance). */
function spanOf(spans: readonly { from: number }[], beat: number): number {
  let i = 0;
  while (i + 1 < spans.length && spans[i + 1].from - 1e-8 <= beat) i++;
  return i;
}

/**
 * Whether a drawn line lies where a label may read another grid's line (songTime.ts: a range's head that carries on a
 * bar begun before it, and the pickup): before its range's first downbeat, in bar 0 or in a bar begun before the range.
 */
function carriesOn(A: Analysis, beat: number): boolean {
  const spans = tempoGridSpans(A);
  const s = spans[spanOf(spans, beat)];
  const firstDown = s.origin + 4 * Math.ceil((s.from - 1e-8 - s.origin) / 4);
  if (beat >= firstDown - 1e-8) return false;
  const bar = songBarCounter(A);
  return bar(beat) === 0 || bar(s.from) === bar(s.from - 1e-6);
}

/**
 * The ruler check on one song: every drawn line's key reads the ruler's bar, the line's phase on its own grid and .000
 * — a downbeat always `bar.1.000` — and types back to itself unless its bar gives two positions one label. Two drawn
 * lines whose key is one position (a line of the range before a marker, under half a thousandth before it) read the
 * later range's; a line in a head that carries on a bar reads the ruler's bar and a label no other position has.
 */
function rulerCheck(name: string, A: Analysis, bad: string[]): number {
  const bar = songBarCounter(A);
  const spans = tempoGridSpans(A);
  const bars = barSpans(A);
  const ctx = ctxOf(A);
  let n = 0;
  for (const l of tempoGridLines(A, 0, A.totalBeats)) {
    const b = r3(l.beat);
    const si = spanOf(spans, l.beat);
    const got = barBeatOf(A, b);
    n++;
    const e = parseTimeEntry(formatBarBeat(A, b), 'barbeat', ctx);
    if (!e.ok || e.kind !== 'abs' || (e.beat !== b && !(e.beat > b && mayShare(A, bars, b)))) bad.push(`${name} at ${l.beat}: ${formatBarBeat(A, b)} → ${JSON.stringify(e)}`);
    if (si + 1 < spans.length && b >= r3(spans[si + 1].from)) continue;          // its key is the next range's first
    const want = { bar: bar(l.beat), beat: (((l.index % 4) + 4) % 4) + 1, thou: 0 };
    if (got.bar !== want.bar) bad.push(`${name} at ${l.beat}: bar ${got.bar} ≠ the ruler's ${want.bar}`);
    if (carriesOn(A, l.beat)) continue;
    if (got.beat !== want.beat || got.thou !== 0) bad.push(`${name} at ${l.beat}: ${JSON.stringify(got)} ≠ ${JSON.stringify(want)}`);
    if (l.downbeat && formatBarBeat(A, b) !== `${want.bar}.1.000`) bad.push(`${name} at ${l.beat}: ${formatBarBeat(A, b)}`);
  }
  return n;
}

/** A seeded generator (mulberry32) for the random maps. */
function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => { s = (s + 0x6d2b79f5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

/** 2–4 markers 3–11 s apart at 70–170 BPM, each with Beat 1 on it, the starts to 1/100000 s: most beats are off the key grid. */
function markerMap(R: () => number): { map: TempoRange[]; dur: number } {
  const map: TempoRange[] = [{ start: 0, bpm: 120, anchor: 0 }];
  let s = 0;
  for (let i = 1, n = 2 + Math.floor(R() * 3); i < n; i++) {
    s += 3 + R() * 8;
    const at = Math.round(s * 1e5) / 1e5;
    map.push({ start: at, bpm: 70 + Math.round(R() * 100), anchor: at });
  }
  return { map, dur: s + 10 };
}

/** 1–5 ranges anywhere in 12 s, any tempo, Beat 1 absent, on the marker, near it or anywhere — every kind of bar. */
function anyMap(R: () => number): TempoRange[] {
  const starts = [0];
  for (let i = 1, n = 1 + Math.floor(R() * 5); i < n; i++) starts.push(Math.round(R() * 11.5 * 10000) / 10000 + 0.1);
  starts.sort((a, b) => a - b);
  const out: TempoRange[] = [];
  for (const s of starts) {
    if (out.length && s - out[out.length - 1].start < 0.02) continue;
    const bpm = R() < 0.5 ? Math.round(60 + R() * 140) : 60 + R() * 140;
    const k = R();
    const anchor = k < 0.25 ? undefined : k < 0.5 ? s : k < 0.8 ? s + (R() - 0.5) * 0.6 : s + (R() - 0.5) * 8;
    out.push(anchor === undefined ? { start: s, bpm } : { start: s, bpm, anchor });
  }
  return out;
}

/** The positions a round trip is checked at: every drawn whole line, and every 1/1000 beat within 2 beats of each marker. */
function positions(A: Analysis): number[] {
  const out = new Set<number>();
  for (const l of tempoGridLines(A, 0, A.totalBeats)) out.add(r3(l.beat));
  for (const s of tempoGridSpans(A).slice(1)) {
    for (let j = -2000; j <= 2000; j++) { const b = r3(r3(s.from) + j / 1000); if (b >= 0 && b <= A.totalBeats) out.add(b); }
  }
  return [...out].sort((x, y) => x - y);
}

describe('BAR.BEAT round trip on 0.23.1\'s fixtures', () => {
  it('parse(format(b)) is b at every drawn line and every 1/1000 beat around each marker — but in a bar with more positions than labels, where it is the later position with the same label', () => {
    let checked = 0, shared = 0;
    const bad: string[] = [];
    for (const [name, dur, map] of FIXTURES) {
      const A = song(dur, map);
      const ctx = ctxOf(A);
      const bars = barSpans(A);
      for (const b of positions(A)) {
        const label = formatBarBeat(A, b);
        const e = parseTimeEntry(label, 'barbeat', ctx);
        checked++;
        if (!e.ok || e.kind !== 'abs') { bad.push(`${name}: ${b} → ${label} → ${JSON.stringify(e)}`); continue; }
        if (e.beat === b) continue;
        // a bar with two downbeats or over four beats: the label is shared with a later position, and means it
        if (!mayShare(A, bars, b) || !(e.beat > b) || formatBarBeat(A, e.beat) !== label) bad.push(`${name}: ${b} → ${label} → ${e.beat}`);
        shared++;
      }
    }
    expect(bad.slice(0, 20)).toEqual([]);
    expect(checked).toBeGreaterThan(400_000);
    expect(shared).toBeGreaterThan(0);
  }, 60_000);

  it('a song without anchors round-trips everywhere — every 1/1000 beat of it', () => {
    for (const map of [undefined, [{ start: 0, bpm: 120 }, { start: 10.2, bpm: 90 }], [{ start: 0, bpm: 120 }, { start: 10.75, bpm: 100 }]] as (TempoRange[] | undefined)[]) {
      const A = song(30, map);
      const ctx = ctxOf(A);
      const bad: unknown[] = [];
      for (let n = 0; n <= Math.floor(A.totalBeats * 1000); n++) {
        const b = n / 1000;
        const e = parseTimeEntry(formatBarBeat(A, b), 'barbeat', ctx);
        if (!e.ok || e.kind !== 'abs' || e.beat !== b) bad.push({ map, b, e });
      }
      expect(bad.slice(0, 20)).toEqual([]);
    }
  }, 60_000);

  it('every label names a line the ruler draws, with the number the ruler writes: the bar is songBarCounter\'s, the beat the line\'s phase on its range\'s grid', () => {
    const bad: string[] = [];
    let lines = 0;
    for (const [name, dur, map] of FIXTURES) lines += rulerCheck(name, song(dur, map), bad);
    expect(bad.slice(0, 20)).toEqual([]);
    expect(lines).toBeGreaterThan(5000);
  }, 30_000);
});

describe('BAR.BEAT on markers off the 1/1000 key grid', () => {
  it('Beat 1 on a marker at 10 s in a 128 BPM song: the key snapped onto the ruler\'s bar 7 downbeat (21.33333) is 21.333 — it reads 7.1.000, and 7.1, 7.1.000 and 7|1 type back to it', () => {
    const A = song(60, OFF_128);
    const from = secondsToBeat(A, 10);
    expect(from).toBeCloseTo(21.33333, 5);
    expect(songBarCounter(A)(from)).toBe(7);
    const key = r3(snapTempoBeat(A, from + 0.1, 1));
    expect(key).toBe(21.333);
    expect([formatBarBeat(A, 21.332), formatBarBeat(A, key), formatBarBeat(A, 21.334), formatBarBeat(A, 22.333)]).toEqual(['6.2.332', '7.1.000', '7.1.001', '7.2.000']);
    for (const t of ['7.1', '7.1.000']) expect(parseTimeEntry(t, 'barbeat', ctxOf(A)), t).toEqual({ ok: true, kind: 'abs', beat: 21.333 });
    expect(parseTimeEntry('7|1', 'beats', ctxOf(A))).toEqual({ ok: true, kind: 'abs', beat: 21.333 });
    expect(parseTimeEntry('6.2.332', 'barbeat', ctxOf(A))).toEqual({ ok: true, kind: 'abs', beat: 21.332 });
  });

  it('Beat 1 on a marker at 12.3456 s: the key 24.691 is the ruler\'s bar 8 downbeat (24.6912) — 8.1.000, and 8.1.000 types back to it', () => {
    const A = song(30, OFF_3456);
    expect(songBarCounter(A)(secondsToBeat(A, 12.3456))).toBe(8);
    expect([formatBarBeat(A, 24.69), formatBarBeat(A, 24.691), formatBarBeat(A, 24.692)]).toEqual(['7.1.690', '8.1.000', '8.1.001']);
    expect(parseTimeEntry('8.1.000', 'barbeat', ctxOf(A))).toEqual({ ok: true, kind: 'abs', beat: 24.691 });
    expect(parseTimeEntry('8|1', 'beats', ctxOf(A))).toEqual({ ok: true, kind: 'abs', beat: 24.691 });
    expect(parseTimeEntry('7.1.690', 'barbeat', ctxOf(A))).toEqual({ ok: true, kind: 'abs', beat: 24.69 });
  });

  it('a random sweep, 2000 maps with Beat 1 on every marker (starts to 1/100000 s): each marker\'s key reads the ruler\'s bar .1.000 and types back, and every drawn line reads its bar and phase .000 and types back', () => {
    const R = rng(777);
    const bad: string[] = [];
    let markers = 0, roundedDown = 0, lines = 0;
    for (let m = 0; m < 2000; m++) {
      const { map, dur } = markerMap(R);
      const A = song(dur, map);
      const bar = songBarCounter(A);
      for (const s of tempoGridSpans(A).slice(1)) {
        markers++;
        if (r3(s.from) < s.from) roundedDown++;
        const label = formatBarBeat(A, r3(s.from));
        if (label !== `${bar(s.from)}.1.000`) bad.push(`#${m} ${JSON.stringify(map)} marker ${s.from}: ${label} ≠ ${bar(s.from)}.1.000`);
        const e = parseTimeEntry(label, 'barbeat', ctxOf(A));
        if (!e.ok || e.kind !== 'abs' || e.beat !== r3(s.from)) bad.push(`#${m} ${JSON.stringify(map)} marker ${s.from}: ${label} → ${JSON.stringify(e)}`);
      }
      lines += rulerCheck(`#${m} ${JSON.stringify(map)}`, A, bad);
    }
    expect(bad.slice(0, 20)).toEqual([]);
    expect(markers).toBeGreaterThan(3500);
    expect(roundedDown).toBeGreaterThan(1500);                         // about half of them round down onto the key grid
    expect(lines).toBeGreaterThan(80_000);
  }, 120_000);
});

describe('BAR.BEAT: a label no other position has', () => {
  const abs = (beat: number) => ({ ok: true, kind: 'abs', beat });
  /** Labels in position order within one bar must only go up: beat, then thousandths. */
  const upward = (labels: string[]) => labels.every((l, j) => {
    if (j === 0) return true;
    const [, b0, t0] = labels[j - 1].split('.').map(Number), [, b1, t1] = l.split('.').map(Number);
    return b1 > b0 || (b1 === b0 && t1 > t0);
  });

  it('a re-phased range under half a beat with no downbeat of its own reads on the line before it: 21.8 … 21.999 are 6.2.800 … 6.2.999, not bar 6\'s 6.1 again', () => {
    const A = song(30, FOLDED);
    expect([20.2, 21.799, 21.8, 21.9, 21.999, 22].map((b) => formatBarBeat(A, b))).toEqual(['6.1.200', '6.2.799', '6.2.800', '6.2.900', '6.2.999', '7.1.000']);
    expect(parseTimeEntry('6.1.200', 'barbeat', ctxOf(A))).toEqual(abs(20.2));
    expect(parseTimeEntry('6|1.2', 'beats', ctxOf(A))).toEqual(abs(20.2));
    expect(parseTimeEntry('6.2.900', 'barbeat', ctxOf(A))).toEqual(abs(21.9));
    const labels: string[] = [];
    for (let n = 20000; n < 22000; n++) {
      const b = n / 1000;
      labels.push(formatBarBeat(A, b));
      expect(parseTimeEntry(labels[labels.length - 1], 'barbeat', ctxOf(A))).toEqual(abs(b));
    }
    expect(upward(labels)).toBe(true);
  });

  it('a pickup split by a marker with its own Beat 1 counts back from bar 1\'s downbeat on its grid — the labels go up, and only the half beat a 4.5-beat pickup has too many shares them', () => {
    const A = song(30, SPLIT_PICKUP);
    expect([0.5, 1, 2, 2.5, 3, 3.5, 4, 4.5].map((b) => formatBarBeat(A, b))).toEqual(['0.1.000', '0.1.500', '0.2.500', '0.3.000', '0.3.500', '0.4.000', '0.4.500', '1.1.000']);
    const labels: string[] = [];
    for (let n = 500; n < 4500; n++) {
      const b = n / 1000;
      labels.push(formatBarBeat(A, b));
      expect(parseTimeEntry(labels[labels.length - 1], 'barbeat', ctxOf(A))).toEqual(abs(b));
    }
    expect(upward(labels)).toBe(true);
    // the pickup's first half beat (0 … 0.499) reads as 4 … 4.499 do, and types back to those — bar 0 has 4500 keys
    for (let n = 0; n < 500; n++) {
      expect(formatBarBeat(A, n / 1000)).toBe(formatBarBeat(A, r3(4 + n / 1000)));
      expect(parseTimeEntry(formatBarBeat(A, n / 1000), 'barbeat', ctxOf(A))).toEqual(abs(r3(4 + n / 1000)));
    }
    expect(barSpans(A).get(0)).toEqual({ first: 0, last: 4.499, downbeats: 0 });
  });

  it('a pickup that ends on a marker\'s own downbeat keeps its own grid while its labels are its own: 0.4 is 0.3.000, 1.4 is 0.4.000', () => {
    const A = song(30, [{ start: 0, bpm: 120, anchor: 1.2 }, { start: 1.0, bpm: 100, anchor: 1.0 }]);
    expect([0, 0.4, 1.4, 1.999, 2].map((b) => formatBarBeat(A, b))).toEqual(['0.2.600', '0.3.000', '0.4.000', '0.4.599', '1.1.000']);
  });

  it('random maps — any tempo, Beat 1 anywhere or nowhere, every key of 12 s: a label two positions share lies in a bar with two downbeats or over four beats, and means the later', () => {
    const R = rng(12345);
    const bad: string[] = [];
    let checked = 0, shared = 0, lines = 0;
    for (let m = 0; m < 60; m++) {
      const map = anyMap(R);
      const A = song(12, map);
      const ctx = ctxOf(A);
      const bars = barSpans(A);
      lines += rulerCheck(`#${m} ${JSON.stringify(map)}`, A, bad);
      for (let n = 0; n <= Math.floor(A.totalBeats * 1000); n++) {
        const b = n / 1000;
        const label = formatBarBeat(A, b);
        const e = parseTimeEntry(label, 'barbeat', ctx);
        checked++;
        if (!e.ok || e.kind !== 'abs') { bad.push(`#${m} ${JSON.stringify(map)}: ${b} → ${label} → ${JSON.stringify(e)}`); continue; }
        if (e.beat === b) continue;
        shared++;
        if (!mayShare(A, bars, b) || !(e.beat > b) || formatBarBeat(A, e.beat) !== label) bad.push(`#${m} ${JSON.stringify(map)}: ${b} → ${label} → ${e.beat}`);
      }
    }
    expect(bad.slice(0, 20)).toEqual([]);
    expect(checked).toBeGreaterThan(1_000_000);
    expect(shared).toBeGreaterThan(0);
    expect(lines).toBeGreaterThan(1000);
  }, 120_000);
});

describe('the documented non-round-trip regions, pinned', () => {
  it('(a) Beat 1 on a late marker: the two downbeats 0.024 beat apart both read 6.1.000, and 6.1.000 types back as the later one', () => {
    const A = song(20, TAIL_ON);
    expect([formatBarBeat(A, 20), formatBarBeat(A, 20.024)]).toEqual(['6.1.000', '6.1.000']);
    expect(parseTimeEntry('6.1.000', 'barbeat', ctxOf(A))).toEqual({ ok: true, kind: 'abs', beat: 20.024 });
    expect(parseTimeEntry('6|1', 'beats', ctxOf(A))).toEqual({ ok: true, kind: 'abs', beat: 20.024 });
    expect(barSpans(A).get(6)?.downbeats).toBe(2);
    // the whole stub 20 … 20.023 reads as the positions 0.024 later — and nothing outside it moves
    for (let n = 20000; n < 20024; n++) {
      const b = n / 1000;
      expect(parseTimeEntry(formatBarBeat(A, b), 'barbeat', ctxOf(A))).toEqual({ ok: true, kind: 'abs', beat: r3(b + 0.024) });
    }
    for (const b of [19.999, 20.024, 20.047, 21.024]) expect(parseTimeEntry(formatBarBeat(A, b), 'barbeat', ctxOf(A))).toEqual({ ok: true, kind: 'abs', beat: b });
  });

  it('(b) a head under half a beat that is its first downbeat\'s bar: 120 … 120.299 reads 31.4.700 … 31.4.999, which is also bar 31\'s own beat 4 — typed back, the later', () => {
    const A = song(90, REPORT);
    expect(formatBarBeat(A, 120)).toBe('31.4.700');
    expect(formatBarBeat(A, 120.299)).toBe('31.4.999');
    expect(formatBarBeat(A, 120.3)).toBe('31.1.000');
    expect(formatBarBeat(A, 124)).toBe('31.4.700');
    expect(barSpans(A).get(31)).toEqual({ first: 120, last: 124.299, downbeats: 1 });   // 4.3 beats: 4300 keys, 4000 labels
    for (let n = 120000; n < 120300; n++) {
      const b = n / 1000;
      expect(parseTimeEntry(formatBarBeat(A, b), 'barbeat', ctxOf(A))).toEqual({ ok: true, kind: 'abs', beat: r3(b + 4) });
    }
    expect(parseTimeEntry('31.4.699', 'barbeat', ctxOf(A))).toEqual({ ok: true, kind: 'abs', beat: 123.999 });
  });

  it('the same head before a last bar the song\'s end cuts short keeps its label: 31.4.700 at 124 is past the end, so 31.4.700 is 120 — and a label only past the end is returned as it is, for the caller to clamp', () => {
    const A = song(62 + 1 / 3, REPORT);                                // the song ends at beat 123.5: bar 31 is 120 … 123.5, its beat 4 at 123.3
    expect(barSpans(A).get(31)).toEqual({ first: 120, last: 123.5, downbeats: 1 });
    expect([formatBarBeat(A, 120), formatBarBeat(A, 123.3), formatBarBeat(A, 123.5)]).toEqual(['31.4.700', '31.4.000', '31.4.200']);
    for (let n = 120000; n <= 123500; n++) expect(parseTimeEntry(formatBarBeat(A, n / 1000), 'barbeat', ctxOf(A))).toEqual({ ok: true, kind: 'abs', beat: n / 1000 });
    expect(parseTimeEntry('31.4.700', 'barbeat', ctxOf(A))).toEqual({ ok: true, kind: 'abs', beat: 120 });
    expect(parseTimeEntry('31.4.500', 'barbeat', ctxOf(A))).toEqual({ ok: true, kind: 'abs', beat: 123.8 });
  });

  it('(b) a stub under half a beat and the partial bar after it, one bar of 4.006 beats: the stub\'s last 6 keys read as the marker\'s first 6 — typed back, the later', () => {
    const A = song(20, TAIL_LATE);                                     // bar 6: 20 … 24.006, the marker at 20.024 on the 90 BPM grid's line 20.006
    expect(barSpans(A).get(6)).toEqual({ first: 20, last: 24.005, downbeats: 1 });
    expect([20.017, 20.018, 20.023, 20.024, 20.029, 21.006].map((b) => formatBarBeat(A, b))).toEqual(['6.1.017', '6.1.018', '6.1.023', '6.1.018', '6.1.023', '6.2.000']);
    for (let n = 20018; n < 20024; n++) expect(parseTimeEntry(formatBarBeat(A, n / 1000), 'barbeat', ctxOf(A))).toEqual({ ok: true, kind: 'abs', beat: r3(n / 1000 + 0.006) });
    for (const b of [20, 20.017, 20.024, 21.006, 24.005]) expect(parseTimeEntry(formatBarBeat(A, b), 'barbeat', ctxOf(A))).toEqual({ ok: true, kind: 'abs', beat: b });
  });
});

describe('BAR.BEAT labels and refusals', () => {
  it('the 2/4 bar: bar 9 has beats 1–2, and 10.1 is the marker', () => {
    const A = song(40, METER_ON);
    expect([formatBarBeat(A, 32), formatBarBeat(A, 33), formatBarBeat(A, 33.999), formatBarBeat(A, 34)]).toEqual(['9.1.000', '9.2.000', '9.2.999', '10.1.000']);
    expect(parseTimeEntry('9.3', 'barbeat', ctxOf(A))).toEqual({ ok: false, reason: 'bar 9 has beats 1–2' });
    expect(parseTimeEntry('9|4', 'seconds', ctxOf(A))).toEqual({ ok: false, reason: 'bar 9 has beats 1–2' });
    expect(parseTimeEntry('9.2.999', 'barbeat', ctxOf(A))).toEqual({ ok: true, kind: 'abs', beat: 33.999 });
  });

  it('a beat cut short by a late marker is only as long as it is: 9.3 is 0.020 beat', () => {
    const A = song(40, METER_LATE);
    expect([formatBarBeat(A, 34), formatBarBeat(A, 34.019), formatBarBeat(A, 34.02)]).toEqual(['9.3.000', '9.3.019', '10.1.000']);
    expect(parseTimeEntry('9.3.019', 'barbeat', ctxOf(A))).toEqual({ ok: true, kind: 'abs', beat: 34.019 });
    expect(parseTimeEntry('9.3.500', 'barbeat', ctxOf(A))).toEqual({ ok: false, reason: 'beat 3 of bar 9 is only 0.020 beat long' });
  });

  it('a partial bar that starts on beat 3 is refused before it: bar 31 starts on beat 3', () => {
    // REPORT with the 90 BPM range's Beat 1 at 61 s: its first downbeat at 121.5, the 1.5 beats before it a bar of their own
    const A = song(90, [REPORT[0], { start: 60, bpm: 90, anchor: 61.0 }]);
    expect([songBarCounter(A)(120), songBarCounter(A)(121.5)]).toEqual([31, 32]);
    expect([formatBarBeat(A, 120), formatBarBeat(A, 120.5), formatBarBeat(A, 121.5)]).toEqual(['31.3.500', '31.4.000', '32.1.000']);
    expect(parseTimeEntry('31.1', 'barbeat', ctxOf(A))).toEqual({ ok: false, reason: 'bar 31 starts on beat 3' });
    expect(parseTimeEntry('31.2.500', 'barbeat', ctxOf(A))).toEqual({ ok: false, reason: 'bar 31 starts on beat 3' });
    expect(parseTimeEntry('31.3.000', 'barbeat', ctxOf(A))).toEqual({ ok: false, reason: 'bar 31 begins at 31.3.500' });
    expect(parseTimeEntry('31.3.500', 'barbeat', ctxOf(A))).toEqual({ ok: true, kind: 'abs', beat: 120 });
  });

  it('bar 0 is the pickup; a song that starts on its downbeat has none', () => {
    const A = song(90, REPORT);                                        // Beat 1 at 0.5 s: beat 1 is the first downbeat
    expect([formatBarBeat(A, 0), formatBarBeat(A, 0.5), formatBarBeat(A, 1)]).toEqual(['0.4.000', '0.4.500', '1.1.000']);
    expect(parseTimeEntry('0.4.500', 'barbeat', ctxOf(A))).toEqual({ ok: true, kind: 'abs', beat: 0.5 });
    expect(parseTimeEntry('0.3', 'barbeat', ctxOf(A))).toEqual({ ok: false, reason: 'bar 0 starts on beat 4' });
    expect(parseTimeEntry('0.1', 'barbeat', ctxOf(song(30)))).toEqual({ ok: false, reason: 'the song has no bar 0 — it starts on its first downbeat' });
  });

  it('a key rounded down onto a line (1/1000 below it) reads .000 of that line, with its bar', () => {
    // Beat 1 on a marker at 10.0002 s: the new range's lines lie at 20.0004 + k, and a key at 21 is r3 of the line 21.0004
    const A = song(20, [{ start: 0, bpm: 120, anchor: 0 }, { start: 10.0002, bpm: 120, anchor: 10.0002 }]);
    expect(barBeatOf(A, 21)).toEqual({ bar: songBarCounter(A)(21.0004), beat: 2, thou: 0 });
    expect(formatBarBeat(A, 21)).toBe('6.2.000');
    expect(formatBarBeat(A, 20.001)).toBe('6.1.001');
    expect(parseTimeEntry('6.2.000', 'barbeat', ctxOf(A))).toEqual({ ok: true, kind: 'abs', beat: 21 });
  });

  it('a legacy song (no tempo map) counts from beat 0: 1.1.000 at 0, 2.1.000 at 4', () => {
    const A = song(30);
    expect([formatBarBeat(A, 0), formatBarBeat(A, 4), formatBarBeat(A, 5.25)]).toEqual(['1.1.000', '2.1.000', '2.2.250']);
    // its end on a downbeat (beat 60) is the next bar's first beat, not bar 15's again
    expect([formatBarBeat(A, 56), formatBarBeat(A, 60)]).toEqual(['15.1.000', '16.1.000']);
    expect(parseTimeEntry('15.1', 'barbeat', ctxOf(A))).toEqual({ ok: true, kind: 'abs', beat: 56 });
    expect(parseTimeEntry('16.1', 'barbeat', ctxOf(A))).toEqual({ ok: true, kind: 'abs', beat: 60 });
  });

  it('refusals carry their reason', () => {
    const A = song(30);
    expect(parseTimeEntry('3.5', 'barbeat', ctxOf(A))).toEqual({ ok: false, reason: 'a bar has beats 1–4' });
    expect(parseTimeEntry('33|7', 'beats', ctxOf(A))).toEqual({ ok: false, reason: 'a bar has beats 1–4' });
    expect(parseTimeEntry('3|0', 'beats', ctxOf(A))).toEqual({ ok: false, reason: 'a bar has beats 1–4' });
    expect(parseTimeEntry('40|1', 'beats', ctxOf(A))).toEqual({ ok: false, reason: 'the song has 15 bars' });
    expect(parseTimeEntry('16.2', 'barbeat', ctxOf(A))).toEqual({ ok: false, reason: 'the song has 15 bars' });
    expect(beatOfBarBeat(A, { bar: 3, beat: 2, thou: 1000 })).toEqual({ ok: false, reason: 'the third field is thousandths of a beat, 0–999' });
    expect(parseTimeEntry('3.2.5000', 'barbeat', ctxOf(A))).toMatchObject({ ok: false });
  });
});

describe('the formats', () => {
  it('TIME_FORMATS: menu order, labels and field labels', () => {
    expect(TIME_FORMATS.map((f) => [f.fmt, f.label, f.field])).toEqual([
      ['beats', 'BEATS', 'BEAT'], ['barbeat', 'BAR.BEAT', 'BAR.BEAT'], ['seconds', 'SECONDS', 'TIME'], ['tc', 'TC', 'TC'],
    ]);
  });

  it('formatTime: the stored beat, bar.beat, m:ss.mmm and the transport\'s own SMPTE', () => {
    const A = song(120);                                               // 120 BPM: beat 124.7 is 62.35 s
    const ctx = ctxOf(A, '25', '01:00:00:00');
    expect(formatTime(130.5, 'beats', ctx)).toBe('130.5');
    expect(formatTime(130.1234, 'beats', ctx)).toBe('130.123');
    expect(formatTime(129.5, 'barbeat', ctx)).toBe('33.2.500');
    expect(formatTime(124.7, 'seconds', ctx)).toBe('1:02.350');
    expect(formatTime(124.7, 'tc', ctx)).toBe('01:01:02:09');
  });

  it('formatSeconds: m:ss.mmm', () => {
    expect([formatSeconds(0), formatSeconds(62.35), formatSeconds(59.9996), formatSeconds(3600), formatSeconds(-1), formatSeconds(NaN)])
      .toEqual(['0:00.000', '1:02.350', '1:00.000', '60:00.000', '0:00.000', '0:00.000']);
  });

  it('parseSeconds reads m:ss and plain seconds as SECTIONS\' own parser does', () => {
    expect([parseSeconds('1:02.35'), parseSeconds('62.35'), parseSeconds(' 2:00 ')]).toEqual([62.35, 62.35, 120]);
    expect(parseSeconds('abc')).toBeNaN();
  });
});

describe('the time grammar', () => {
  const A = song(120);                                                 // 120 BPM, no tempo map: 240 beats, 60 bars
  const ctx = ctxOf(A, '30');
  const abs = (beat: number) => ({ ok: true, kind: 'abs', beat });

  it('a plain number is read in the format on screen', () => {
    expect(parseTimeEntry('130.5', 'beats', ctx)).toEqual(abs(130.5));
    expect(parseTimeEntry('33', 'barbeat', ctx)).toEqual(abs(128));
    expect(parseTimeEntry('33.2', 'barbeat', ctx)).toEqual(abs(129));
    expect(parseTimeEntry('33.2.500', 'barbeat', ctx)).toEqual(abs(129.5));
    expect(parseTimeEntry('33.2.5', 'barbeat', ctx)).toEqual(abs(129.5));
    expect(parseTimeEntry('33.2.05', 'barbeat', ctx)).toEqual(abs(129.05));
    expect(parseTimeEntry('62.35', 'seconds', ctx)).toEqual(abs(124.7));
    expect(parseTimeEntry('62.35', 'tc', ctx)).toEqual(abs(124.7));
    // 33.2 is a beat in BEATS, bar 33 beat 2 in BAR.BEAT
    expect(parseTimeEntry('33.2', 'beats', ctx)).toEqual(abs(33.2));
    expect(parseTimeEntry('130.5', 'barbeat', ctx)).toEqual({ ok: false, reason: 'a bar has beats 1–4' });
    expect(parseTimeEntry('33.25', 'barbeat', ctx)).toMatchObject({ ok: false, reason: expect.stringMatching(/^BAR\.BEAT reads 33, 33\.2 or 33\.2\.500/) });
  });

  it('bar|beat and bar|beat.frac are BAR.BEAT in every format', () => {
    for (const f of TIME_FORMATS) {
      expect(parseTimeEntry('33|2', f.fmt, ctx), f.fmt).toEqual(abs(129));
      expect(parseTimeEntry('33|2.5', f.fmt, ctx), f.fmt).toEqual(abs(129.5));
      expect(parseTimeEntry(' 33 | 2.25 ', f.fmt, ctx), f.fmt).toEqual(abs(129.25));
    }
  });

  it('+x and −x are beats to move by, in every format', () => {
    for (const f of TIME_FORMATS) {
      expect(parseTimeEntry('+0.25', f.fmt, ctx)).toEqual({ ok: true, kind: 'rel', delta: 0.25 });
      expect(parseTimeEntry('−1', f.fmt, ctx)).toEqual({ ok: true, kind: 'rel', delta: -1 });
      expect(parseTimeEntry('-1', f.fmt, ctx)).toEqual({ ok: true, kind: 'rel', delta: -1 });
      expect(parseTimeEntry('+ .5', f.fmt, ctx)).toEqual({ ok: true, kind: 'rel', delta: 0.5 });
    }
  });

  it('m:ss is song seconds and hh:mm:ss:ff a timecode, in every format', () => {
    for (const f of TIME_FORMATS) {
      const s = parseTimeEntry('1:02.35', f.fmt, ctx);
      expect(s.ok && s.kind === 'abs' ? s.beat : NaN).toBeCloseTo(124.7, 9);
      expect(parseTimeEntry('1:02', f.fmt, ctx)).toEqual(abs(124));
      expect(parseTimeEntry('00:01:02:15', f.fmt, ctx)).toEqual(abs(125));
    }
    // the timecode is read at Settings' rate, less the song's TC offset — the transport's readout typed back
    const tc = parseTimeEntry('01:01:02:09', 'tc', ctxOf(A, '25', '01:00:00:00'));
    expect(tc.ok && tc.kind === 'abs' ? tc.beat : NaN).toBeCloseTo(124.72, 9);
    expect(parseTimeEntry('00:59:00:00', 'tc', ctxOf(A, '25', '01:00:00:00'))).toMatchObject({ ok: false, reason: expect.stringMatching(/before the song's start/) });
  });

  it('anything else is refused with the grammar', () => {
    const reason = 'time takes a number, + or − beats, bar|beat, m:ss or a timecode';
    for (const t of ['*2', '/2', 'abc', '', '1e3', '1:2:3', '33|', '++1']) expect(parseTimeEntry(t, 'beats', ctx), t).toEqual({ ok: false, reason });
  });

  it('an absolute entry is raw: not rounded, not clamped (the caller does both, and says so)', () => {
    expect(parseTimeEntry('130.12345', 'beats', ctx)).toEqual(abs(130.12345));
    expect(parseTimeEntry('900', 'beats', ctx)).toEqual(abs(900));
  });
});

describe('the value grammar', () => {
  const ok = (op: string, x: number, relative: boolean) => ({ ok: true, op, x, relative });

  it('n, =n, +x, −x, *x, /x, i and inv; a trailing % is hundredths', () => {
    expect(parseValueEntry('0.5')).toEqual(ok('set', 0.5, false));
    expect(parseValueEntry('=0.5')).toEqual(ok('set', 0.5, false));
    expect(parseValueEntry('= .5')).toEqual(ok('set', 0.5, false));
    expect(parseValueEntry('+0.1')).toEqual(ok('add', 0.1, true));
    expect(parseValueEntry('-0.25')).toEqual(ok('add', -0.25, true));
    expect(parseValueEntry('−0.25')).toEqual(ok('add', -0.25, true));
    expect(parseValueEntry('*2')).toEqual(ok('mul', 2, true));
    expect(parseValueEntry('/2')).toEqual(ok('div', 2, true));
    expect(parseValueEntry('50%')).toEqual(ok('set', 0.5, false));
    expect(parseValueEntry('+10%')).toEqual(ok('add', 0.1, true));
    expect(parseValueEntry('*50%')).toEqual(ok('mul', 0.5, true));
    for (const t of ['i', 'inv', 'INV', ' i ']) expect(parseValueEntry(t), t).toEqual(ok('invert', 0, true));
  });

  it('dividing by 0, a negative multiplier or divisor and anything that is no number are refused, with a reason', () => {
    for (const t of ['/0', '/0%', '*-2', '*−2', '/-2', 'abc', '', '++1', '=-0.5', '0.5.1', 'in']) {
      const e = parseValueEntry(t);
      expect(e.ok, t).toBe(false);
      expect(!e.ok && e.reason.length > 10, t).toBe(true);
    }
    expect(parseValueEntry('/0')).toEqual({ ok: false, reason: '/0 divides by zero — /x takes a number above 0' });
  });

  it('applyValueEntry clamps to 0–1 and lands on the 1/1000 grid; * and / scale about 0', () => {
    const e = (t: string) => { const v = parseValueEntry(t); if (!v.ok) throw new Error(t); return v as Extract<ValueEntry, { ok: true }>; };
    expect(applyValueEntry(0.5, e('1.5'))).toBe(1);
    expect(applyValueEntry(0.5, e('+0.7'))).toBe(1);
    expect(applyValueEntry(0.5, e('-0.7'))).toBe(0);
    expect(applyValueEntry(0.3, e('*2'))).toBe(0.6);
    expect(applyValueEntry(0.3, e('/2'))).toBe(0.15);
    expect(applyValueEntry(0.25, e('i'))).toBe(0.75);
    expect(applyValueEntry(0.5, e('0.12345'))).toBe(0.123);
    expect(applyValueEntry(0.2, e('+10%'))).toBe(0.3);
    expect(applyValueEntry(0.8, e('*0'))).toBe(0);
  });
});
