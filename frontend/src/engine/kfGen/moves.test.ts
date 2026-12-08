/**
 * 0.25.0 — the one-shot moves' kernel (engine/kfGen/moves.ts): REPEAT ON EVERY <SECTION> (SAME PLACE / END, ONCE / LOOP,
 * B halves), EVERY CUE, LOOP (cycle, ping-pong, climb, whole copies, LAST CROP, the bar phase across a Beat-1 anchor),
 * FREEZE, STUTTER ×N and CHASE (units, the three orders), on a FATHOM-like song — with Cole's cuts at both ends of a
 * phrase, a 1/32 strobe and full-digit bends carried exactly, one jump at a seam, a LINKed vector on shared edges, the
 * outside of every write as the kernel promises it, and a plan of 5 × 20k-key lanes in 7 sections under 1.5 s.
 */
import { describe, expect, it } from 'vitest';
import {
  barPhasedStarts, beatFraction, chasePlan, chaseRanks, cuePlacements, defaultTile, freezePlan, loopPlan, MOVE_KEY_CAP, MOVE_KEY_WARN, repeatPlan,
  sectionPlacements, stutterPlan, tileLength, type MoveLane, type MovePlan, type Placement, type Refusal,
} from './moves';
import { downbeatsIn, familyOf, familySpans, sectionSpans, type CueBeat } from './anchors';
import { musicalSpan, readSpan, tileClip, widenedEdges } from './span';
import { r3 } from './util';
import { bendTau, sampleKeys } from '../parameterEvaluation';
import { GEN_KEY_CAP } from '../generator';
import type { KfPoint } from '../state';
import type { Analysis, Section } from '../analysis';
import type { TempoRange } from '../tempoMap';

/** A section given in BEATS (120 BPM: a beat is half a second). */
const sec = (name: string, from: number, to: number): Section => ({ name, start: from / 2, end: to / 2, e: 0.5, color: '#fff' });
function analysis(sections: Section[], o: { beats?: number; tempoMap?: TempoRange[] } = {}): Analysis {
  const total = o.beats ?? 260;
  const f = new Float32Array(10).fill(0.5);
  return {
    dur: total / 2, sr: 44100, bpm: 120, beatDur: 0.5, totalBeats: total, beats: [0], downbeats: [0], tempoMap: o.tempoMap,
    C: { full: f, low: f, bass: f, mid: f, high: f, pitch: f, energy: f, brightness: f, vocal: f, density: f },
    flux: f, wpk: f, pitchData: f, events: { KICK: [], SNARE: [], HAT: [] }, allEvents: [], bassNotes: [], sections,
  } as Analysis;
}
/**
 * FATHOM-like, in beats: CHORUS 16–48 (8 bars), CHORUS 2 64–96 and CHORUS 3 96–120 side by side (CHORUS 3 two bars
 * shorter), CHORUS 5 with its B half 128–160, CHORUS 4 160–244 (84 beats).
 */
const SECTIONS = [
  sec('INTRO', 0, 16), sec('CHORUS', 16, 48), sec('VERSE', 48, 64), sec('CHORUS 2', 64, 96), sec('CHORUS 3', 96, 120), sec('BRIDGE', 120, 128),
  sec('CHORUS 5', 128, 144), sec('CHORUS 5 B', 144, 160), sec('CHORUS 4', 160, 244), sec('OUTRO', 244, 260),
];
const A = analysis(SECTIONS);
const END = 260;
const spans = sectionSpans(A, true);
const byName = (n: string) => spans.find((s) => s.name === n)!;

const lin = (ks: [number, number][]): KfPoint[] => ks.map(([b, v], i): KfPoint => (i < ks.length - 1 ? [b, v, 'linear'] : [b, v]));
const ml = (id: string, keys: KfPoint[], o: { smooth?: boolean; unit?: string; constant?: number } = {}): MoveLane => ({ id, name: id.toUpperCase(), lane: { keys, smooth: o.smooth ?? false, constant: o.constant ?? 0 }, unit: o.unit ?? id });
const play = (keys: readonly KfPoint[], x: number, smooth = false) => sampleKeys(keys as KfPoint[], x, smooth);
function ok(p: MovePlan | Refusal): MovePlan {
  if ('refused' in p) throw new Error(`refused: ${p.refused}`);
  return p;
}
const out = (p: MovePlan, id: string) => p.writes.find((w) => w.id === id)?.keys;

/** DIM: Cole's cut (a thousandth before the bar) at both ends of bars 5–8 of CHORUS (32–48), every mode inside, a full-digit bend. */
const DIM: KfPoint[] = [
  [0, 0.1, 'linear'], [16, 0.2, 'linear'], [31.999, 0.8, 'linear'], [32, 0.3, 'linear'], [36, 0.9, 'smooth'], [40, 0.1, 'easein'], [44, 0.6, 'bend:0.12345678'],
  [47.999, 0.4, 'linear'], [48, 0.7, 'linear'], [64, 0.5, 'linear'], [80, 0.2, 'linear'], [96, 0.9, 'linear'], [128, 0.3, 'linear'], [176, 0.6, 'linear'], [260, 0.4],
];
/** A 1/32 strobe over 32–48, on the 1/1000 grid (r3(i/32): 0.031, 0.063, 0.094 …), STEPPED 0/1. */
const STROBE: KfPoint[] = [[0, 0.5, 'linear'], ...Array.from({ length: 512 }, (_, i): KfPoint => [r3(32 + i / 32), i % 2, 'stepped']), [48.5, 0.5, 'linear'], [260, 0.5]];
/** HUE: a smooth lane with no modes — every edge an eased crossing. */
const HUE: KfPoint[] = [[0, 0.5], [20, 0.1], [34, 0.9], [42, 0.2], [50, 0.8], [70, 0.3], [90, 0.6], [110, 0.1], [150, 0.7], [200, 0.2], [260, 0.5]];
const lanes3 = () => [ml('dim', DIM.map((k) => [...k] as KfPoint)), ml('strobe', STROBE.map((k) => [...k] as KfPoint)), ml('hue', HUE.map((k) => [...k] as KfPoint), { smooth: true })];

/**
 * The kernel's promise outside a write: at every 0.01 beat outside the placements (widened by the lanes' own edges and
 * a short slice), the lane plays within 1e-4 of what it did — bit for bit on straight and stepped lanes — and every key
 * strictly outside is the lane's own, by reference.
 */
function outsideHolds(before: MoveLane, after: readonly KfPoint[] | undefined, placements: readonly { from: number; to: number }[], exact: boolean): void {
  if (!after) return;
  const zones = placements.map((p) => { const e = widenedEdges(before.lane, p.from, p.to, END); return { from: e.from - 0.1, to: e.to + 0.1 }; });
  const inside = (x: number) => zones.some((z) => x >= z.from && x <= z.to);
  const smooth = before.lane.smooth;
  for (let i = 0; i <= END * 100; i++) {
    const x = i / 100;
    if (inside(x)) continue;
    const d = Math.abs(play(after, x, smooth) - play(before.lane.keys, x, smooth));
    if (exact) expect(d, `${before.id} at ${x}`).toBeLessThanOrEqual(1e-12);
    else expect(d, `${before.id} at ${x}`).toBeLessThanOrEqual(1e-4);
  }
  // (an eased crossing re-drawn outside replaces its segment's start key: by reference only where the lane is straight or stepped)
  if (!exact) return;
  const held = new Set(after);
  for (const k of before.lane.keys) if (!inside(k[0]) && !zones.some((z) => Math.abs(k[0] - z.from) < 0.2 || Math.abs(k[0] - z.to) < 0.2)) expect(held.has(k), `${before.id} keeps its key at ${k[0]}`).toBe(true);
}

describe('REPEAT on every CHORUS: placements, ONCE and LOOP, ALIGN END, B halves', () => {
  const src = { from: 32, to: 48 };                                        // bars 5–8 of CHORUS (16–48)
  const chorus = new Set(familySpans(spans, 'CHORUS').map((s) => s.index));

  it('SAME PLACE puts bars 5–8 of CHORUS on bars 5–8 of every other member — CHORUS itself holds the phrase and is skipped, named', () => {
    const r = sectionPlacements(spans, chorus, src, { len: 16, align: 'same', fit: 'once' });
    expect(r.placements.map((p) => [p.label, p.from, p.to, p.at, p.readFrom])).toEqual([
      ['CHORUS 2', 80, 96, 80, 32], ['CHORUS 3', 112, 120, 112, 32], ['CHORUS 5 (+B)', 144, 160, 144, 32], ['CHORUS 4', 176, 192, 176, 32],
    ]);
    expect(r.skipped).toEqual([{ name: 'CHORUS', why: 'CHORUS holds the phrase itself' }]);
  });

  it('ONCE: each member gets the phrase exactly (DIM with its cuts and bend, a 1/32 strobe, a smooth lane), cut at a shorter member\'s end; the outside as it was', () => {
    const lanes = lanes3();
    const { placements } = sectionPlacements(spans, chorus, src, { len: 16, align: 'same', fit: 'once' });
    const plan = ok(repeatPlan(lanes, src, placements, { fit: 'once', mode: 'cycle' }, END));
    expect(plan.writes.map((w) => w.id)).toEqual(['dim', 'strobe', 'hue']);
    expect(plan.spans).toEqual(placements.map((p) => ({ from: p.from, to: p.to })));
    const dim = out(plan, 'dim')!, strobe = out(plan, 'strobe')!;
    for (const p of placements) {
      const off = p.at - 32;
      // DIM: every key of the phrase, the offset added on the grid, its mode spelled as it plays — the bend in full digits
      const want = DIM.filter((k) => k[0] >= 32 && k[0] < 48 && k[0] + off < p.to).map((k) => [r3(k[0] + off), k[1], k[2]]);
      expect(dim.filter((k) => k[0] >= p.at && k[0] < p.to - 1e-9 && !(k[0] === p.at && k[1] !== 0.3)).map((k) => [k[0], k[1], k[2]]), p.label).toEqual(want);
      for (let x = p.at + 0.25; x < p.to - 0.01; x += 0.25) expect(play(dim, x), `DIM ${p.label} at ${x}`).toBeCloseTo(play(DIM, x - off), 12);
      // the strobe: 1/32 keys exactly where they were, moved by whole beats
      const s = strobe.filter((k) => k[0] >= p.at && k[0] < p.to && k[2] === 'stepped');
      const w = STROBE.filter((k) => k[0] >= 32 && k[0] < 48 && r3(k[0] + off) < p.to).map((k) => [r3(k[0] + off), k[1]]);
      expect(s.map((k) => [k[0], k[1]]), p.label).toEqual(w);
    }
    expect(dim.find((k) => k[0] === 92)![2]).toBe('bend:0.12345678');
    // CHORUS 3 (96–120) is 8 beats short of the phrase: the copy stops at 120, where the lane goes on as it did
    expect(dim.filter((k) => k[0] === 120).length).toBe(2);
    for (let x = 120.25; x < 128; x += 0.25) expect(play(dim, x)).toBeCloseTo(play(DIM, x), 12);
    const [d, st, h] = lanes;
    outsideHolds(d, dim, placements, true);
    outsideHolds(st, strobe, placements, true);
    outsideHolds(h, out(plan, 'hue'), placements, false);
    expect(plan.keysWritten).toBe(plan.writes.reduce((n, w) => n + w.written.length, 0));
    for (const w of plan.writes) { const held = new Set(w.keys); for (const k of w.written) expect(held.has(k)).toBe(true); }
    // nothing passed in was touched
    expect(lanes[0].lane.keys).toEqual(DIM);
  });

  it('LOOP tiles a longer member: CHORUS 4 (84 beats) takes 4 whole copies and a cropped fifth; a remainder under min(1 beat, P/4) is left as it was', () => {
    const lanes = [ml('dim', DIM.map((k) => [...k] as KfPoint))];
    const { placements } = sectionPlacements(spans, new Set([byName('CHORUS 4').index]), src, { len: 16, align: 'same', fit: 'loop' });
    expect(placements).toEqual([{ from: 176, to: 244, at: 176, readFrom: 32, label: 'CHORUS 4' }]);
    const plan = ok(repeatPlan(lanes, src, placements, { fit: 'loop', mode: 'cycle', minTail: 1 }, END));
    const dim = out(plan, 'dim')!;
    for (let x = 176.25; x < 244; x += 0.25) {
      const c = (x - 176) % 16;
      if (c > 15.99 || c < 0.01) continue;
      expect(play(dim, x), `at ${x}`).toBeCloseTo(play(DIM, 32 + c), 12);
    }
    // each seam is the phrase's own cut: the arriving key a thousandth before the copy's bar, the leaving key on it
    for (const b of [192, 208, 224, 240]) expect(dim.filter((k) => Math.abs(k[0] - b) < 0.01).map((k) => [k[0], k[1]])).toEqual([[r3(b - 0.001), 0.4], [b, 0.3]]);
    expect(plan.left).toBeNull();
    // 64.5 beats from 179.5: four copies, then 0.5 beat — under the 1 beat a remainder needs — left as it was
    const p2: Placement = { from: 179.5, to: 244, at: 179.5, readFrom: 32, label: 'CHORUS 4' };
    const plan2 = ok(repeatPlan(lanes, src, [p2], { fit: 'loop', mode: 'cycle', minTail: 1 }, END));
    expect(plan2.left).toEqual({ from: 243.5, to: 244 });
    const d2 = out(plan2, 'dim')!;
    for (let x = 243.6; x < 260; x += 0.1) expect(Math.abs(play(d2, x) - play(DIM, x)), `at ${x}`).toBeLessThanOrEqual(1e-12);
  });

  it('ALIGN END: the whole CHORUS (32 beats) into CHORUS 3 (24) is read from its tail and never written before CHORUS 3 starts', () => {
    const lanes = lanes3();
    const whole = { from: 16, to: 48 };
    const r = sectionPlacements(spans, new Set([byName('CHORUS 3').index]), whole, { len: 32, align: 'end', fit: 'once' });
    expect(r.placements).toEqual([{ from: 96, to: 120, at: 96, readFrom: 24, label: 'CHORUS 3' }]);
    const plan = ok(repeatPlan(lanes, whole, r.placements, { fit: 'once', mode: 'cycle' }, END));
    const dim = out(plan, 'dim')!;
    for (let x = 96.25; x < 120; x += 0.25) expect(play(dim, x), `at ${x}`).toBeCloseTo(play(DIM, x - 72), 12);
    for (let x = 0; x < 96; x += 0.05) expect(play(dim, x), `at ${x}`).toBe(play(DIM, x));
    for (const k of DIM.filter((k) => k[0] < 96)) expect(dim.includes(lanes[0].lane.keys[DIM.indexOf(k)])).toBe(true);
  });

  it('a member with a B half runs to the B half\'s end (CHORUS 5 (+B)); the B halves are a family of their own', () => {
    const whole = { from: 16, to: 48 };
    const r = sectionPlacements(spans, new Set([byName('CHORUS 5').index]), whole, { len: 32, align: 'same', fit: 'once' });
    expect(r.placements).toEqual([{ from: 128, to: 160, at: 128, readFrom: 16, label: 'CHORUS 5 (+B)' }]);
    expect(familyOf('CHORUS 5 B')).toBe('CHORUS B');
    expect(familySpans(spans, 'CHORUS').map((s) => s.name)).toEqual(['CHORUS', 'CHORUS 2', 'CHORUS 3', 'CHORUS 5', 'CHORUS 4']);
    expect(familySpans(spans, 'CHORUS B').map((s) => s.name)).toEqual(['CHORUS 5 B']);
    // END + LOOP: copies that end on the member's end, the stretch before the first whole one left as it was
    const loopEnd = sectionPlacements(spans, new Set([byName('CHORUS 4').index]), src, { len: 16, align: 'end', fit: 'loop' });
    expect(loopEnd.placements).toEqual([{ from: 164, to: 244, at: 164, readFrom: 32, label: 'CHORUS 4' }]);   // 5 whole copies, 160–164 left
    // a member too short for SAME PLACE's offset is skipped, with the reason
    const tiny = sectionSpans(analysis([sec('CHORUS', 0, 32), sec('CHORUS 2', 32, 40), sec('OUTRO', 40, 260)]), true);
    expect(sectionPlacements(tiny, new Set([1]), { from: 16, to: 24 }, { len: 8, align: 'same', fit: 'once' }).skipped).toEqual([{ name: 'CHORUS 2', why: 'CHORUS 2 is too short for bar 5 of CHORUS' }]);
  });

  it('adjacent CHORUS 2 and CHORUS 3 placements leave ONE jump at their seam — the second swallows the first one\'s tail', () => {
    const whole = { from: 16, to: 48 };
    for (const lane of lanes3()) {
      const { placements } = sectionPlacements(spans, new Set([byName('CHORUS 2').index, byName('CHORUS 3').index]), whole, { len: 32, align: 'same', fit: 'once' });
      expect(placements.map((p) => [p.from, p.to])).toEqual([[64, 96], [96, 120]]);
      const plan = ok(repeatPlan([lane], whole, placements, { fit: 'once', mode: 'cycle' }, END));
      const ks = out(plan, lane.id)!;
      const seam = ks.filter((k) => k[0] > 95.99 && k[0] < 96.01);
      expect(seam.length, lane.id).toBe(2);
      // arriving at the seam: CHORUS 2's copy ending as the phrase does (DIM on its cut's arriving key, a thousandth
      // early); leaving it: CHORUS 3's copy starting as the phrase does — the lane's own tail at 96 is gone
      const clip = readSpan(lane.lane, 16, 48)!;
      expect(seam.map((k) => [k[0], k[1]]), lane.id).toEqual([[r3(clip.keys.at(-1)![0] + 48), clip.keys.at(-1)![1]], [96, clip.keys[0][1]]]);
    }
  });

  it('two placements cutting ONE eased segment: the stretch between them is re-drawn once from the lane as it was — within 1e-4 at every 1e-3 beat, never twice', () => {
    // one smooth segment 100 → 170 holds CHORUS 3's end (120) and CHORUS 5's start (128) — a re-draw of a re-draw missed by up to twice 1e-4
    const hue = ml('hue', [[0, 0.5], [32, 0.2], [40, 0.9], [48, 0.1], [100, 0.1], [170, 0.95], [260, 0.5]], { smooth: true });
    const whole = { from: 32, to: 48 };
    const { placements } = sectionPlacements(spans, new Set([byName('CHORUS 3').index, byName('CHORUS 5').index]), whole, { len: 16, align: 'end', fit: 'once' });
    expect(placements.map((p) => [p.from, p.to])).toEqual([[104, 120], [144, 160]]);
    const plan = ok(repeatPlan([hue], whole, placements, { fit: 'once', mode: 'cycle' }, END));
    const ks = out(plan, 'hue')!;
    let worst = 0;
    // (on 120 itself the copy arrives: the gap is what lies strictly between the writes)
    for (let i = 120_001; i < 144_000; i++) worst = Math.max(worst, Math.abs(play(ks, i / 1000, true) - play(hue.lane.keys, i / 1000, true)));
    expect(worst).toBeGreaterThan(0);
    expect(worst).toBeLessThanOrEqual(1e-4);
    expect(plan.redrawn).toBeGreaterThanOrEqual(2);
  });

  it('a LINKed vec3: the three lanes get the same placements and share their edge beats — a cut on one widens all three', () => {
    const x = ml('x', lin([[0, 0.1], [32, 0.2], [40, 0.9], [48, 0.4], [79.999, 0.5], [80, 0.7], [100, 0.2], [260, 0.3]]), { unit: 'pos' });
    const y = ml('y', lin([[0, 0.5], [32, 0.6], [44, 0.1], [48, 0.5], [90, 0.6], [260, 0.6]]), { unit: 'pos' });
    const z = ml('z', lin([[0, 0.2], [36, 0.8], [260, 0.4]]), { unit: 'pos' });
    const { placements } = sectionPlacements(spans, chorus, src, { len: 16, align: 'same', fit: 'once' });
    const plan = ok(repeatPlan([x, y, z], src, placements, { fit: 'once', mode: 'cycle' }, END));
    expect(plan.writes.map((w) => w.id)).toEqual(['x', 'y', 'z']);
    const beatsNear = (id: string, b: number) => out(plan, id)!.filter((k) => Math.abs(k[0] - b) < 0.01).map((k) => k[0]);
    // X's cut at 80 widens CHORUS 2's start to 79.999 for the whole vector
    for (const id of ['x', 'y', 'z']) {
      expect(beatsNear(id, 80), id).toContain(79.999);
      expect(beatsNear(id, 80), id).toContain(80);
      for (const p of placements) expect(out(plan, id)!.some((k) => k[0] === p.to), `${id} has a key on ${p.to}`).toBe(true);
    }
  });

  it('EVERY CUE: a copy on each cue\'s placed beat, to the next cue or the song\'s end; one on the phrase, or two on one beat, is left out', () => {
    const cues: CueBeat[] = [{ id: 'a', name: 'HIT', dept: 'lighting', beat: 99.7 }, { id: 'b', name: 'DROP', dept: 'video', beat: 106.2 }, { id: 'c', name: 'SAME', dept: 'video', beat: 106.24 },
      { id: 'd', name: 'IN', dept: 'video', beat: 40 }, { id: 'e', name: 'LAST', dept: 'pyro', beat: 255.1 }];
    const place = (b: number) => Math.round(b * 2) / 2;
    const ps = cuePlacements(cues, src, 16, END, place);
    expect(ps.map((p) => [p.label, p.from, p.to])).toEqual([['HIT', 99.5, 106], ['DROP', 106, 122], ['LAST', 255, 260]]);
    const plan = ok(repeatPlan([ml('dim', DIM.map((k) => [...k] as KfPoint))], src, ps, { fit: 'once', mode: 'cycle' }, END));
    const dim = out(plan, 'dim')!;
    for (let x = 106.25; x < 121.9; x += 0.25) expect(play(dim, x), `at ${x}`).toBeCloseTo(play(DIM, x - 74), 12);
  });
});

describe('Cole\'s cut at both ends of a 2-bar selection: period 8, the copies\' cuts on 64 + 8n', () => {
  // style A: the arriving key a thousandth before the bar (3.99 → 4); style B: the leaving key a thousandth after it (8 / 8.001)
  const styleA = lin([[0, 0.5], [63.999, 0.2], [64, 0.9], [66, 0.5], [68, 0.7], [71.999, 0.3], [72, 0.8], [90, 0.1], [260, 0.6]]);
  const styleB = lin([[0, 0.5], [64, 0.2], [64.001, 0.9], [66, 0.5], [68, 0.7], [72, 0.3], [72.001, 0.8], [90, 0.1], [260, 0.6]]);
  const halfBeat = (b: number) => Number.isInteger(r3(b * 2));

  for (const [name, keys, i0, i1] of [['A', styleA, 1, 6], ['B', styleB, 1, 6]] as const) {
    it(`style ${name}, a marquee over both cuts: the musical span is 64–72 with SNAP, tiles as 8 without; every copy's cut lands on its bar`, () => {
      const onGrid = musicalSpan([{ keys, i0, i1 }], halfBeat)!;
      expect(onGrid).toEqual({ from: 64, to: 72 });
      const free = musicalSpan([{ keys, i0, i1 }])!;
      expect(tileLength(free, defaultTile(free))).toBe(8);
      expect(tileLength(onGrid, 'bar')).toBe(8);
      for (const body of [onGrid, { from: free.from, to: r3(free.from + 8) }]) {
        const plan = ok(loopPlan([ml('l', keys.map((k) => [...k] as KfPoint))], body, 104, { mode: 'cycle', whole: false, minTail: 1 }, END));
        const ks = out(plan, 'l')!;
        for (let n = 1; n <= 4; n++) {
          const bar = 64 + 8 * n;
          const cut = ks.filter((k) => k[0] >= bar - 0.0015 && k[0] <= bar + 0.0015).map((k) => [k[0], k[1]]);
          expect(cut, `style ${name} copy ${n}`).toEqual(name === 'A' ? [[r3(bar - 0.001), 0.3], [bar, 0.9]] : [[bar, 0.3], [r3(bar + 0.001), 0.9]]);
        }
        expect(plan.placements.map((p) => p.at)).toEqual([72, 80, 88, 96].map((b) => (name === 'B' && body.from !== 64 ? r3(b + 0.001) : b)));
        // the body is as it was, bit for bit, and so is everything after 104 (its straight tail within 1e-12)
        for (let x = 60; x < 72; x += 0.125) expect(play(ks, x)).toBe(play(keys, x));
        for (let x = 104.5; x < 260; x += 0.5) expect(Math.abs(play(ks, x) - play(keys, x)), `at ${x}`).toBeLessThanOrEqual(1e-12);
      }
    });
  }
});

describe('LOOP: the modes, WHOLE copies, LAST CROP and the bar phase', () => {
  const body = { from: 64, to: 72 };

  it('CYCLE repeats the body exactly; PING-PONG plays every other copy backwards with continuous seams, a bend\'s digits mirrored exactly', () => {
    const keys = lin([[0, 0.5], [64, 0.2], [66, 0.8], [70, 0.5], [72, 0.9], [100, 0.1], [260, 0.3]]);
    keys[2][2] = 'bend:0.12345678'; keys[3][2] = 'easein';
    const cyc = out(ok(loopPlan([ml('l', keys)], body, 96, { mode: 'cycle', whole: false, minTail: 1 }, END)), 'l')!;
    // (on a seam the cut arrives on the copy before: read between them)
    for (let x = 72.125; x < 96; x += 0.125) if ((x - 64) % 8) expect(play(cyc, x), `cycle at ${x}`).toBeCloseTo(play(keys, 64 + ((x - 64) % 8)), 12);
    const pp = out(ok(loopPlan([ml('l', keys)], body, 96, { mode: 'pingpong', whole: false, minTail: 1 }, END)), 'l')!;
    // copy 1 (72–80) backwards, copy 2 (80–88) forwards, copy 3 (88–96) backwards
    for (let x = 72.125; x < 96; x += 0.125) {
      const n = Math.floor((x - 64) / 8), u = x - 64 - 8 * n;
      expect(play(pp, x), `ping-pong at ${x}`).toBeCloseTo(play(keys, n % 2 ? 72 - u : 64 + u), 12);
    }
    // continuous: one key at each seam
    for (const b of [72, 80, 88]) expect(pp.filter((k) => k[0] === b).length, `seam ${b}`).toBe(1);
    const mirrored = pp.find((k) => k[0] === 74)!;
    expect(mirrored[2]).toBe('bend:-0.12345678');
    expect(bendTau(mirrored[2])).toBe(-bendTau('bend:0.12345678'));
    expect(pp.find((k) => k[0] === 72)![2]).toBe('easeout');
  });

  it('CLIMB raises each copy by the body\'s rise: on the grid, exact until a copy reaches 1, where it is re-drawn within 1e-4', () => {
    const keys = lin([[0, 0.5], [64, 0.1], [68, 0.3], [72, 0.2], [200, 0.2], [260, 0.3]]);
    const plan = ok(loopPlan([ml('l', keys)], body, 136, { mode: 'climb', whole: false, minTail: 1 }, END));
    const cl = out(plan, 'l')!;
    for (const k of cl) expect(r3(k[0])).toBe(k[0]);
    for (const k of cl) expect(k[1] >= 0 && k[1] <= 1).toBe(true);
    // copies 1–6 (72–120) exact: the body plus n · 0.1
    for (let x = 72.125; x < 120; x += 0.125) {
      const n = Math.floor((x - 64) / 8);
      expect(play(cl, x), `at ${x}`).toBeCloseTo(play(keys, x - 8 * n) + n * (0.2 - 0.1), 12);
    }
    // copy 8 (128–136) reaches 1 (0.9 → 1.1 → 1.0): clamped, within 1e-4
    for (let x = 128.001; x < 136; x += 0.037) expect(Math.abs(play(cl, x) - Math.min(1, play(keys, x - 64) + 0.8)), `at ${x}`).toBeLessThanOrEqual(1e-4);
    // the climb's own re-draw is inside a copy, no edge of the write — reported all the same (fix M4): tileClip's miss
    // is the plan's, the lane counted in redrawn when it missed at all
    const t = tileClip(readSpan({ keys, smooth: false }, 64, 72)!, 64, 136, 'climb', { minTail: 1 });
    expect(plan.edgeError).toBe(t.edgeError);
    expect(plan.edgeError).toBeLessThanOrEqual(1e-4);
    expect(plan.insideRedrawn).toBe(t.edgeError > 0 ? 1 : 0);
  });

  it('WHOLE copies stop after the last one that fits; LAST CROP leaves a 0.5-beat remainder unwritten when P is 4', () => {
    const keys = lin([[0, 0.5], [64, 0.2], [66, 0.8], [68, 0.3], [72, 0.6], [100, 0.1], [260, 0.3]]);
    const whole = ok(loopPlan([ml('l', keys)], body, 100, { mode: 'cycle', whole: true, minTail: 2 }, END));
    expect(whole.placements.map((p) => p.at)).toEqual([72, 80, 88]);
    expect(whole.left).toEqual({ from: 96, to: 100 });
    const four = { from: 64, to: 68 };
    const crop = ok(loopPlan([ml('l', keys)], four, 84.5, { mode: 'cycle', whole: false, minTail: 1 }, END));
    expect(crop.placements.map((p) => p.at)).toEqual([68, 72, 76, 80]);
    expect(crop.left).toEqual({ from: 84, to: 84.5 });
    const ks = out(crop, 'l')!;
    for (let x = 84.01; x < 260; x += 0.13) expect(Math.abs(play(ks, x) - play(keys, x)), `at ${x}`).toBeLessThanOrEqual(1e-12);
    // (a crop of at least the remainder is written: 84.5 → 86 leaves 2 beats, cut from the next copy)
    const cut = ok(loopPlan([ml('l', keys)], four, 86, { mode: 'cycle', whole: false, minTail: 1 }, END));
    expect(cut.left).toBeNull();
    expect(cut.placements.map((p) => [p.at, p.to])).toEqual([[68, 72], [72, 76], [76, 80], [80, 84], [84, 86]]);
  });

  it('the bar phase: copies on the drawn downbeats, across a Beat-1 anchor in the middle of the loop (the copy before it cut there)', () => {
    // a Beat-1 anchor at 45 s = beat 90: bars restart there (…, 84, 88, 90, 94, 98 …)
    const An = analysis(SECTIONS, { tempoMap: [{ start: 0, bpm: 120 }, { start: 45, bpm: 120, anchor: 45 }] });
    const db = downbeatsIn(An, 0, END);
    expect(db.filter((b) => b >= 80 && b <= 102)).toEqual([80, 84, 88, 90, 94, 98, 102]);
    const starts = barPhasedStarts(db, 64, 8)!;
    expect(starts.slice(0, 6)).toEqual([64, 72, 80, 88, 94, 102]);
    const keys = lin([[0, 0.5], [64, 0.2], [66, 0.8], [68, 0.3], [72, 0.6], [150, 0.1], [260, 0.3]]);
    const plan = ok(loopPlan([ml('l', keys)], body, 110, { mode: 'cycle', whole: false, starts, minTail: 1 }, END));
    expect(plan.placements.map((p) => [p.at, p.to])).toEqual([[72, 80], [80, 88], [88, 94], [94, 102], [102, 110]]);
    const ks = out(plan, 'l')!;
    // each copy leaves its downbeat on the body's first value; the copy at 88 is cut at 94 (the body 6 beats in)
    for (const b of [72, 80, 88, 94, 102]) expect(ks.filter((k) => k[0] === b).at(-1)![1]).toBe(0.2);
    expect(ks.filter((k) => k[0] === 94)[0][1]).toBeCloseTo(play(keys, 70), 12);
    // no bar phase for a body that is not whole bars, or does not start on a downbeat
    expect(barPhasedStarts(db, 64, 6)).toBeUndefined();
    expect(barPhasedStarts(db, 65, 8)).toBeUndefined();
  });

  it('refusals: a loop that would stop where the phrase ends, a phrase under 0.02 beat, no keys', () => {
    const keys = lin([[0, 0.5], [260, 0.3]]);
    expect(loopPlan([ml('l', keys)], body, 72, { mode: 'cycle', whole: false }, END)).toEqual({ refused: 'the loop would stop where the phrase ends (8 beats from its start) — nothing to fill' });
    expect(loopPlan([ml('l', keys)], { from: 64, to: 64.01 }, 80, { mode: 'cycle', whole: false }, END)).toEqual({ refused: 'the phrase is shorter than 0.02 beat — select keys that span more, or a longer range' });
    expect(loopPlan([ml('l', [])], body, 80, { mode: 'cycle', whole: false }, END)).toEqual({ refused: 'no lane has keys in the phrase' });
  });
});

describe('FREEZE and STUTTER', () => {
  it('FREEZE holds the span\'s own first value, both edge cuts kept verbatim', () => {
    const U0: KfPoint[] = [[0, 0.1, 'linear'], [15.999, 0.2, 'linear'], [16, 0.8, 'smooth'], [24, 0.3, 'easein'], [32, 0.9, 'linear'], [32.001, 0.4, 'linear'], [48, 0.6]];
    const lane = ml('u', U0.map((k) => [...k] as KfPoint));
    const plan = ok(freezePlan([lane], { from: 16, to: 32 }, END));
    const ks = out(plan, 'u')!;
    expect(ks.map((k) => [k[0], k[1]])).toEqual([[0, 0.1], [15.999, 0.2], [16, 0.8], [32, 0.8], [32.001, 0.4], [48, 0.6]]);
    expect(ks[1]).toBe(lane.lane.keys[1]);
    expect(ks[4]).toBe(lane.lane.keys[5]);
    expect(plan.spans).toEqual([{ from: 16, to: 32 }]);
    expect(freezePlan([ml('e', [])], { from: 16, to: 32 }, END)).toEqual({ refused: 'no lane has keys to freeze' });
  });

  it('STUTTER ×4 of a 1/8 slice repeats the phrase\'s last slice exactly, ending on its end; too long is refused', () => {
    const keys = lin([[0, 0.5], [64, 0.1], [71.5, 0.2], [72, 0.9], [80, 0.3], [260, 0.3]]);
    const plan = ok(stutterPlan([ml('l', keys)], { from: 64, to: 72 }, { slice: 0.125, times: 4 }, END));
    const ks = out(plan, 'l')!;
    expect(plan.placements.map((p) => p.from)).toEqual([71.5, 71.625, 71.75, 71.875]);
    for (const s of [71.5, 71.625, 71.75, 71.875]) for (let u = 0.005; u < 0.125; u += 0.01) expect(play(ks, s + u), `slice ${s} + ${u}`).toBeCloseTo(play(keys, 71.875 + u), 12);
    for (let x = 0; x < 71.5; x += 0.25) expect(play(ks, x)).toBe(play(keys, x));
    expect(play(ks, 72)).toBeCloseTo(play(keys, 72), 12);                  // (its key: reached from the last slice instead)
    for (let x = 72.25; x < 260; x += 0.25) expect(play(ks, x)).toBe(play(keys, x));
    expect(beatFraction(0.125)).toBe('1/8');
    expect(stutterPlan([ml('l', keys)], { from: 71, to: 72 }, { slice: 0.25, times: 8 }, END)).toEqual({ refused: 'the stutter (8 × 1/4 beat = 2 beats) is longer than the 1 beat phrase — fewer times or a shorter slice' });
  });
});

describe('CHASE: units delayed step by step', () => {
  const span = { from: 32, to: 48 };
  const X1 = lin([[0, 0.1], [32, 0.2], [36, 0.9], [40, 0.3], [44, 0.8], [48, 0.1], [260, 0.5]]);
  const Y1 = lin([[0, 0.5], [32, 0.7], [38, 0.1], [42, 0.6], [48, 0.4], [260, 0.5]]);
  const X2 = lin([[0, 0.4], [30, 0.4], [60, 0.4], [260, 0.4]]);
  const Y2 = lin([[0, 0.6], [30, 0.6], [60, 0.6], [260, 0.6]]);

  it('two vec2 Positions: the second takes X1\'s phrase on X2 and Y1\'s on Y2, one step later — no component phased against its sibling; the source untouched', () => {
    const src = [ml('x1', X1, { unit: 'p1' }), ml('y1', Y1, { unit: 'p1' })];
    const tgt = [ml('x2', X2.map((k) => [...k] as KfPoint), { unit: 'p2' }), ml('y2', Y2.map((k) => [...k] as KfPoint), { unit: 'p2' })];
    const plan = ok(chasePlan(src, [tgt], span, { step: 0.25, order: 'forward' }, END));
    expect(plan.writes.map((w) => w.id)).toEqual(['x2', 'y2']);
    expect(plan.placements.map((p) => [p.from, p.to])).toEqual([[32.25, 48.25]]);
    for (let x = 32.375; x < 48.25; x += 0.125) {
      expect(play(out(plan, 'x2')!, x), `X2 at ${x}`).toBeCloseTo(play(X1, x - 0.25), 12);
      expect(play(out(plan, 'y2')!, x), `Y2 at ${x}`).toBeCloseTo(play(Y1, x - 0.25), 12);
    }
    // the vector's edge keys on common beats
    for (const b of [32.25, 48.25]) for (const id of ['x2', 'y2']) expect(out(plan, id)!.some((k) => k[0] === b), `${id} on ${b}`).toBe(true);
    outsideHolds(tgt[0], out(plan, 'x2'), plan.placements, true);
  });

  it('FORWARD, REVERSE and CENTRE OUT: 4 targets delayed 1, 2, 3, 4 / 4, 3, 2, 1 / 2, 1, 1, 2 steps', () => {
    expect(chaseRanks('forward', 4)).toEqual([1, 2, 3, 4]);
    expect(chaseRanks('reverse', 4)).toEqual([4, 3, 2, 1]);
    expect(chaseRanks('centre', 4)).toEqual([2, 1, 1, 2]);
    expect(chaseRanks('centre', 5)).toEqual([3, 2, 1, 2, 3]);
    const src = [ml('s', X1)];
    const tg = [0, 1, 2, 3].map((i) => [ml(`t${i}`, X2.map((k) => [...k] as KfPoint))]);
    for (const [order, want] of [['forward', [1, 2, 3, 4]], ['reverse', [4, 3, 2, 1]], ['centre', [2, 1, 1, 2]]] as const) {
      const plan = ok(chasePlan(src, tg, span, { step: 0.5, order }, END));
      expect(plan.placements.map((p) => p.at), order).toEqual(want.map((r) => 32 + r * 0.5));
    }
  });

  it('cut at the song\'s end; a keyless target keeps its constant outside the span; a unit of another component count is skipped and named', () => {
    const late = { from: 250, to: 258 };
    const src = [ml('s', lin([[0, 0.1], [250, 0.2], [254, 0.9], [258, 0.3], [260, 0.3]]))];
    const tg = [1, 2, 3, 4].map((i) => [ml(`t${i}`, lin([[0, 0.5], [260, 0.5]]))]);
    const plan = ok(chasePlan(src, tg, late, { step: 1, order: 'forward' }, END));
    expect(plan.placements.map((p) => [p.from, p.to])).toEqual([[251, 259], [252, 260], [253, 260], [254, 260]]);
    for (const w of plan.writes) for (const k of w.keys) expect(k[0]).toBeLessThanOrEqual(END);
    const keyless = ml('q', [], { constant: 0.3 });
    const other = [ml('a', X2.map((k) => [...k] as KfPoint), { unit: 'v' }), ml('b', Y2.map((k) => [...k] as KfPoint), { unit: 'v' })];
    const p2 = ok(chasePlan([ml('s', X1)], [[keyless], other], span, { step: 1, order: 'forward' }, END));
    const q = out(p2, 'q')!;
    for (const b of [0, 20, 32.9, 49.1, 100, 260]) expect(play(q, b)).toBe(0.3);
    expect(play(q, 41)).toBeCloseTo(play(X1, 40), 12);
    expect(p2.skipped).toEqual([{ id: 'a', name: 'A · B', why: 'A · B: 2 components, the source 1 — left as it was' }]);
    expect(p2.writes.map((w) => w.id)).toEqual(['q']);
    expect(chasePlan([ml('s', X1)], [], span, { step: 1, order: 'forward' }, END)).toEqual({ refused: 'CHASE needs two units or more — the source and at least one lane (or LINKed parameter) to delay' });
  });
});

describe('lengths, caps and cost', () => {
  it('tileLength rounds the phrase less a cut unit up; defaultTile is BAR from 2 beats, BEAT from ¼, else EXACT', () => {
    expect(tileLength({ from: 64, to: 71.999 }, 'bar')).toBe(8);
    expect(tileLength({ from: 64, to: 72.03 }, 'bar')).toBe(12);
    expect(tileLength({ from: 64, to: 66.5 }, 'beat')).toBe(3);
    expect(tileLength({ from: 64, to: 64.3 }, 'beat')).toBe(1);
    expect(tileLength({ from: 64, to: 64.3 }, 'exact')).toBe(0.3);
    expect([defaultTile({ from: 0, to: 2 }), defaultTile({ from: 0, to: 0.25 }), defaultTile({ from: 0, to: 0.2 })]).toEqual(['bar', 'beat', 'exact']);
  });

  it('MOVE_KEY_CAP is the GENERATOR\'s cap; a lane that would pass it refuses the plan, in plain words', () => {
    expect(MOVE_KEY_CAP).toBe(GEN_KEY_CAP);
    expect(MOVE_KEY_WARN).toBe(10_000);
    // a 1/64 strobe over 16 beats (1,024 keys) looped over 3,200 beats: 200k keys and more
    const strobe: KfPoint[] = [[0, 0.5, 'linear'], ...Array.from({ length: 1024 }, (_, i): KfPoint => [r3(16 + i / 64), i % 2, 'stepped']), [32, 0.5]];
    const r = loopPlan([ml('strobe', strobe)], { from: 16, to: 32 }, 3300, { mode: 'cycle', whole: false }, 3300);
    expect('refused' in r && r.refused).toMatch(/^too many keys on STROBE \(2\d\d,\d{3}, the most is 200,000\) — fewer copies or a shorter phrase$/);
  });

  it('a REPEAT plan over 5 lanes × 20k keys × 7 placements takes under 1.5 s', () => {
    const big = analysis(Array.from({ length: 8 }, (_, i) => sec(`CHORUS ${i + 1}`, i * 125, (i + 1) * 125)), { beats: 1000 });
    const bigSpans = sectionSpans(big, false);
    const lanes = [0, 1, 2, 3, 4].map((l) => ml(`l${l}`, Array.from({ length: 20_000 }, (_, i): KfPoint => [r3(i * 0.05), r3(0.5 + 0.4 * Math.sin(i / (7 + l))), i % 3 ? 'linear' : 'smooth']), { smooth: l % 2 === 0 }));
    const src = { from: 0, to: 125 };
    const t0 = performance.now();
    const { placements } = sectionPlacements(bigSpans, new Set([1, 2, 3, 4, 5, 6, 7]), src, { len: 125, align: 'same', fit: 'once' });
    const plan = ok(repeatPlan(lanes, src, placements, { fit: 'once', mode: 'cycle' }, 999.95));
    const ms = performance.now() - t0;
    expect(placements.length).toBe(7);
    expect(plan.writes.length).toBe(5);
    expect(ms).toBeLessThan(1500);
  });
});

describe('LOOP writes over [body.to, to] and leaves the body as it was, its keys by reference (fix V2)', () => {
  const body = { from: 64, to: 72 };
  /** The keys a lane holds before the phrase end: the very objects it held before the loop, none added, none re-spelled. */
  const bodyKept = (before: readonly KfPoint[], after: readonly KfPoint[], T: number) => {
    const was = before.filter((k) => k[0] < T), now = after.filter((k) => k[0] < T);
    expect(now.length, 'keys before the phrase end').toBe(was.length);
    now.forEach((k, i) => expect(k, `key ${i} at ${k[0]}`).toBe(was[i]));
  };
  /** The review case: a smooth segment 71.95 → 72.2 crosses the phrase end with 0.05 beat of it inside the phrase. */
  const SMOOTH_OVER: KfPoint[] = [[0, 0.5, 'linear'], [64, 0.1, 'linear'], [71.95, 0.1, 'smooth'], [72.2, 0.9, 'linear'], [100, 0.5, 'linear'], [260, 0.5]];
  const fresh = (ks: readonly KfPoint[]) => ks.map((k) => [...k] as KfPoint);

  it('a curve that runs on past the phrase end is never re-drawn inside the phrase: alone it refuses, and says how to loop it', () => {
    expect(loopPlan([ml('l', fresh(SMOOTH_OVER))], body, 96, { mode: 'cycle', whole: false, minTail: 1 }, END)).toEqual({ refused: 'LOOP leaves the phrase as it is: L\'s curve runs on past the phrase\'s end (71.95 → 72.2) — key it on 72 to loop it' });
    // a crossing 2 beats inside the phrase (the old write re-drew it within 1e-4): the phrase would still change, so the same
    const long: KfPoint[] = [[0, 0.5, 'linear'], [64, 0.1, 'linear'], [70, 0.2, 'smooth'], [74, 0.9, 'linear'], [260, 0.5]];
    expect(loopPlan([ml('h', long)], body, 96, { mode: 'pingpong', whole: false, minTail: 1 }, END)).toEqual({ refused: 'LOOP leaves the phrase as it is: H\'s curve runs on past the phrase\'s end (70 → 74) — key it on 72 to loop it' });
  });

  it('beside a lane that can loop, that lane is skipped and named; the other keeps its body keys by reference, its cut at the phrase end included', () => {
    const cut = lin([[0, 0.5], [64, 0.2], [66, 0.8], [68, 0.3], [71.999, 0.6], [72, 0.9], [100, 0.1], [260, 0.3]]);
    const plan = ok(loopPlan([ml('k', cut), ml('l', fresh(SMOOTH_OVER))], body, 96, { mode: 'cycle', whole: false, minTail: 1 }, END));
    expect(plan.writes.map((w) => w.id)).toEqual(['k']);
    expect(plan.skipped).toEqual([{ id: 'l', name: 'L', why: 'L\'s curve runs on past the phrase\'s end (71.95 → 72.2) — key it on 72 to loop it' }]);
    const ks = out(plan, 'k')!;
    bodyKept(cut, ks, 72);
    // the cut's arriving key is the phrase's own, not written — a selection of what was written leaves it out
    expect(plan.writes[0].written.includes(cut[4])).toBe(false);
    for (let x = 0; x < 71.999; x += 0.125) expect(play(ks, x)).toBe(play(cut, x));
    for (let x = 72.125; x < 96; x += 0.125) if ((x - 64) % 8) expect(play(ks, x), `copy at ${x}`).toBeCloseTo(play(cut, 64 + ((x - 64) % 8)), 12);
  });

  it('a LINKed pair: a cut at the phrase end on X does not widen Y into its phrase — Y gets no key before 72, its keys by reference', () => {
    const X = lin([[0, 0.3], [64, 0.2], [68, 0.9], [71.999, 0.4], [72, 0.7], [100, 0.2], [260, 0.5]]);
    const Y = lin([[0, 0.6], [64, 0.1], [70, 0.8], [74, 0.3], [100, 0.9], [260, 0.4]]);
    const plan = ok(loopPlan([ml('x', X, { unit: 'pos' }), ml('y', Y, { unit: 'pos' })], body, 88, { mode: 'cycle', whole: false, minTail: 1 }, END));
    expect(plan.writes.map((w) => w.id)).toEqual(['x', 'y']);
    expect(plan.skipped).toEqual([]);
    bodyKept(X, out(plan, 'x')!, 72);
    bodyKept(Y, out(plan, 'y')!, 72);
    // Y's straight segment 70 → 74 is cut exactly on 72: its phrase plays as it did (the lerp within 1e-12)
    for (let x = 64; x <= 72; x += 0.01) expect(Math.abs(play(out(plan, 'y')!, x) - play(Y, x)), `Y at ${x}`).toBeLessThanOrEqual(1e-12);
  });

  it('a LINKed pair with a curve over the end on one component is skipped whole — a vector is never split', () => {
    const X = lin([[0, 0.3], [64, 0.2], [68, 0.9], [72, 0.7], [100, 0.2], [260, 0.5]]);
    const Z = lin([[0, 0.2], [64, 0.4], [69, 0.1], [72, 0.8], [260, 0.4]]);
    const plan = ok(loopPlan([ml('x', X, { unit: 'pos' }), ml('y', fresh(SMOOTH_OVER), { unit: 'pos' }), ml('z', Z)], body, 88, { mode: 'climb', whole: false, minTail: 1 }, END));
    expect(plan.writes.map((w) => w.id)).toEqual(['z']);
    expect(plan.skipped).toEqual([{ id: 'x', name: 'X · Y', why: 'Y\'s curve runs on past the phrase\'s end (71.95 → 72.2) — key it on 72 to loop X · Y' }]);
    bodyKept(Z, out(plan, 'z')!, 72);
  });

  it('what a loop cuts on the phrase end with its keys as they are: a key or a cut on it, a straight, STEPPED, flat or ease-in segment across it', () => {
    // each lane, and the beat its phrase plays as it did up to — the end, or a cut's last key before it (the cut's own
    // ramp into the seam then goes to the copy's first value, as a cut on a seam does)
    const cases: [string, KfPoint[], number][] = [
      ['a key on the end', lin([[0, 0.5], [64, 0.2], [68, 0.9], [72, 0.3], [90, 0.8], [260, 0.1]]), 72],
      ['a key on a key on the end', lin([[0, 0.5], [64, 0.2], [68, 0.9], [72, 0.3], [72, 0.6], [90, 0.8], [260, 0.1]]), 72],
      ['straight', lin([[0, 0.5], [64, 0.2], [70, 0.9], [75, 0.3], [260, 0.1]]), 72],
      ['stepped', [[0, 0.5, 'linear'], [64, 0.2, 'linear'], [70, 0.9, 'stepped'], [75, 0.3, 'linear'], [260, 0.1]], 72],
      ['flat smooth', [[0, 0.5, 'linear'], [64, 0.2, 'linear'], [70, 0.9, 'smooth'], [75, 0.9, 'linear'], [260, 0.1]], 72],
      ['ease-in', [[0, 0.5, 'linear'], [64, 0.2, 'linear'], [70, 0.9, 'easein'], [75, 0.3, 'linear'], [260, 0.1]], 72],
      ['a STEPPED hold into a cut on the end', [[0, 0.5, 'linear'], [64, 0.2, 'linear'], [70, 0.9, 'stepped'], [71.999, 0.4, 'linear'], [72, 0.7, 'linear'], [90, 0.1, 'linear'], [260, 0.1]], 71.999],
      ['a cut of three keys over the end', [[0, 0.5, 'linear'], [64, 0.2, 'linear'], [68, 0.9, 'linear'], [71.99, 0.4, 'linear'], [71.995, 0.6, 'linear'], [72, 0.7, 'linear'], [90, 0.1, 'linear'], [260, 0.1]], 71.995],
    ];
    for (const [name, keys, upTo] of cases) {
      const plan = ok(loopPlan([ml('l', keys)], body, 96, { mode: 'cycle', whole: false, minTail: 1 }, END));
      expect(plan.skipped, name).toEqual([]);
      const ks = out(plan, 'l')!;
      bodyKept(keys, ks, 72);
      for (let i = 6400; i <= upTo * 100; i++) expect(Math.abs(play(ks, i / 100) - play(keys, i / 100)), `${name} at ${i / 100}`).toBeLessThanOrEqual(1e-12);
      expect(Math.abs(play(ks, upTo) - play(keys, upTo)), `${name} at ${upTo}`).toBeLessThanOrEqual(1e-12);
      // and the copies play the phrase from 72 on
      for (let x = 72.125; x < 80; x += 0.125) expect(play(ks, x), `${name} copy 1 at ${x}`).toBeCloseTo(play(keys, x - 8), 12);
    }
  });
});
