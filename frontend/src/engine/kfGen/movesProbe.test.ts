/**
 * 0.26.0 — the moves' cut note is measured, not summed (engine/kfGen/moves.ts): REPEAT ONCE, CHASE and STUTTER give each
 * piece a probe — the written copy read against its source over the clip's re-drawn slices and the cuts — so a copy that
 * holds no re-drawn slice says nothing, and a cut stacked on a slice is read as it plays [0.25.2 review: the note summed
 * the phrase's slices with cuts no copy held, and charged a slice a kept edge had cut away]; LOOP keeps its estimate over
 * the effective end. The review's repros (a) and (b) and its control (c) through the editor (the LOG line), valueAt
 * against sampleKeysSorted on seeded sorted lanes over the probe's own grid, and a seeded sweep of the measured kinds
 * where the note appears only over a miss the written copies really hold.
 */
import { describe, expect, it } from 'vitest';
import { chasePlan, cuePlacements, repeatPlan, sectionPlacements, stutterPlan, type MoveLane, type MovePlan, type Placement, type Refusal } from './moves';
import { familySpans, sectionSpans, songEndBeat, type CueBeat } from './anchors';
import { REDRAW_TOL } from './span';
import { r3, valueAt } from './util';
import { cutNote, defaultRepeatChoice, moveContext, planMove } from '../kfMoves';
import { kfUi, setKfRange } from '../drawKf';
import { clearHistory } from '../notes';
import { allSongData, E, setActiveSong, songDataFor, type KfPoint, type KfTrack } from '../state';
import { sampleKeys, sampleKeysSorted } from '../parameterEvaluation';
import { useLightAct } from '../lightactStore';
import { useMoods } from '../moods';
import type { Analysis, Section } from '../analysis';
import { useApp } from '@/store/app';
import { DEFAULT_KF_MOVES, type KfMovesPrefs } from '@/persist/prefs';
import { clearLog } from '@/log/log';

/** A section given in BEATS (120 BPM: a beat is half a second). */
const sec = (name: string, from: number, to: number): Section => ({ name, start: from / 2, end: to / 2, e: 0.5, color: '#fff' });
function analysis(sections: Section[], total = 160): Analysis {
  const f = new Float32Array(10).fill(0.5);
  return {
    dur: total / 2, sr: 44100, bpm: 120, beatDur: 0.5, totalBeats: total, beats: [0], downbeats: [0],
    C: { full: f, low: f, bass: f, mid: f, high: f, pitch: f, energy: f, brightness: f, vocal: f, density: f },
    flux: f, wpk: f, pitchData: f, events: { KICK: [], SNARE: [], HAT: [] }, allEvents: [], bassNotes: [], sections,
  } as Analysis;
}
const lin = (ks: [number, number, string?][]): KfPoint[] => ks.map(([b, v, m], i): KfPoint => (i < ks.length - 1 ? [b, v, m ?? 'linear'] : [b, v]));
const lane = (id: string, keys: KfPoint[]): KfTrack => ({ id, name: id.toUpperCase(), addr: '', color: '#fff', smooth: false, keys });
const prefs = (o: Partial<KfMovesPrefs> = {}): KfMovesPrefs => ({ ...DEFAULT_KF_MOVES, ...o });
function ok<T extends object>(x: T | Refusal): T {
  if ('refused' in x) throw new Error(`refused: ${x.refused}`);
  return x;
}
/** The review's song: CHORUS 2 is 8 beats long, half the 16-beat CHORUS a ONCE copy of it reads. */
const REVIEW = [sec('INTRO', 0, 16), sec('CHORUS', 16, 32), sec('VERSE', 32, 64), sec('CHORUS 2', 64, 72), sec('OUTRO', 72, 160)];
function load(tracks: KfTrack[]) {
  clearHistory();
  clearLog();
  allSongData().clear();
  useApp.setState({ songs: [], activeSong: 0, kfSnap: true });
  useLightAct.setState({ catalog: null, preset: null, reports: {}, sessions: {}, songId: null, rev: 0 });
  useMoods.setState({ moods: [], rev: 0 });
  const i = useApp.getState().addSong({ name: 'Fathom', dur: 80, bpm: 120, nEv: 0, source: '' });
  const d = songDataFor(useApp.getState().songs[i].id);
  d.analysis = analysis(REVIEW);
  d.kfTracks = tracks;
  d.paramGroups = [];
  d.lightactPresets = [];
  setActiveSong(useApp.getState().songs[i].id);
  E.kfSolo = null;
  kfUi.multi = new Set(); kfUi.keySel = null; kfUi.range = null;
}
/** A copy's worst miss against the phrase at every 1e-3 beat inside (at, stop) — the copy reading the phrase from `readFrom`. */
function copyMiss(keys: readonly KfPoint[], orig: readonly KfPoint[], at: number, stop: number, readFrom: number): number {
  let worst = 0;
  for (let x = at + 5e-4; x < stop - 1e-9; x += 1e-3) worst = Math.max(worst, Math.abs(sampleKeys(keys as KfPoint[], x, false) - sampleKeys(orig as KfPoint[], readFrom + x - at, false)));
  return worst;
}
/** REPEAT CHORUS (16–32) onto CHORUS 2 through the editor — the review's move. */
function repeatOnChorus2(keys: KfPoint[], align: 'same' | 'end') {
  load([lane('dim', keys.map((k) => [...k] as KfPoint))]);
  setKfRange({ from: 16, to: 32, label: 'CHORUS', source: 'section' });
  const ctx = ok(moveContext({ kind: 'range' }));
  return ok(planMove('repeat', ctx, prefs({ align, fit: 'once' }), defaultRepeatChoice(ctx)));
}

describe('the cut note says what the written copy holds — the review repros through the editor', () => {
  /** (a): a bend cut at the phrase's end, 31.9 → 32.33 — the copy of 16–24 never reaches it. */
  const TAIL_BEND = lin([[0, 0.2], [16, 0.3], [20, 0.8], [24, 0.5], [28, 0.9], [31.9, 1, 'bend:0.8'], [32.33, 0.4], [40, 0.6], [64, 0.2], [72, 0.7], [160, 0.3]]);
  /** (b): an ease-in cut at the phrase's start, 15.9 → 16.33 — an END read of 24–32 never holds it. */
  const HEAD_EASE = lin([[0, 0.2], [15.9, 1, 'easein'], [16.33, 0.4], [20, 0.8], [24, 0.5], [28, 0.9], [32, 0.3], [40, 0.6], [64, 0.2], [72, 0.7], [160, 0.3]]);

  it('(a) align SAME PLACE, the copy cut at 72 before the tail bend: the copy is exact and no cut note is logged', () => {
    const m = repeatOnChorus2(TAIL_BEND, 'same');
    expect(m.plan.placements.map((p) => [p.from, p.to, p.at, p.readFrom])).toEqual([[64, 72, 64, 16]]);
    expect(copyMiss(m.plan.writes[0].keys, TAIL_BEND, 64, 72, 16)).toBeLessThan(1e-12);
    expect(cutNote(m.plan)).toBeNull();
    expect(m.log).toBe('repeated CHORUS · bars 5–8 on CHORUS 2 (1 placement · 1 lane · 3 keys)');
  });

  it('(b) align END, the copy read from 24 past the head ease-in: the copy is exact and no cut note is logged', () => {
    const m = repeatOnChorus2(HEAD_EASE, 'end');
    expect(m.plan.placements.map((p) => [p.from, p.to, p.at, p.readFrom])).toEqual([[64, 72, 64, 24]]);
    expect(copyMiss(m.plan.writes[0].keys, HEAD_EASE, 64, 72, 24)).toBeLessThan(1e-12);
    expect(cutNote(m.plan)).toBeNull();
    expect(m.log).toBe('repeated CHORUS · bars 5–8 on CHORUS 2 (1 placement · 1 lane · 3 keys)');
  });

  it('(c) the control — align END on the tail bend: the copy holds the cut, and the note reads the measured 2.8e-4', () => {
    const m = repeatOnChorus2(TAIL_BEND, 'end');
    expect(m.plan.placements.map((p) => p.readFrom)).toEqual([24]);
    const miss = copyMiss(m.plan.writes[0].keys, TAIL_BEND, 64, 72, 24);
    expect(miss).toBeGreaterThan(2.7e-4);
    expect(miss).toBeLessThan(2.8e-4);
    expect(m.plan.cutError!).toBeGreaterThanOrEqual(miss - 1e-12);
    expect(cutNote(m.plan)).toBe("eases cut at the copies' edges re-drawn within 2.8e-4");
    expect(m.log).toBe("repeated CHORUS · bars 5–8 on CHORUS 2 (1 placement · 1 lane · 7 keys) (eases cut at the copies' edges re-drawn within 2.8e-4)");
  });
});

// ---------- seeded lanes and moves (the kernel alone) ----------

function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const pick = <T,>(r: () => number, xs: readonly T[]): T => xs[Math.floor(r() * xs.length)];
const MODES = [undefined, 'linear', 'linear', 'smooth', 'easein', 'easeout', 'stepped', 'bend:0.12345678', 'bend:-0.4', 'bend:0.9'] as const;
/** The shapes a hit is drawn in — the cuts a copy's end lands inside. */
const EASED = ['smooth', 'easein', 'easeout', 'bend:0.8', 'bend:-0.6', 'bend:0.35', 'bend:-0.25'] as const;
const NAMES = ['INTRO', 'VERSE', 'CHORUS', 'VERSE 2', 'CHORUS 2', 'BRIDGE', 'CHORUS 3', 'OUTRO'];

/** A song in beats: sections of 2–6 bars, some a little off their bar line; its end. */
function song(r: () => number): { A: Analysis; end: number } {
  const sections: Section[] = [];
  let beat = 0;
  for (const name of NAMES) {
    if (r() < 0.2 && name !== 'CHORUS' && name !== 'CHORUS 2') continue;
    const bars = 2 + Math.floor(r() * 5);
    const start = Math.max(0, beat + (r() < 0.3 ? (r() - 0.5) * 0.6 : 0));
    sections.push(sec(name, start, beat + bars * 4));
    beat += bars * 4;
  }
  const total = beat + 8;
  return { A: analysis(sections, total), end: songEndBeat(total) };
}

/** A lane of what editing leaves — every mode, cuts, stacks, 1/32 strobes and HITS (an ease 0.03–0.5 beat long); sorted, at most two keys a beat. */
function laneOf(r: () => number, id: string, end: number): MoveLane {
  const smooth = r() < 0.4;
  const keys: KfPoint[] = [];
  const value = () => { const x = r(); return x < 0.15 ? 0 : x < 0.3 ? 1 : r3(r()); };
  const put = (b: number, v: number, m: string | undefined = pick(r, MODES)) => keys.push(m ? [b, v, m] : [b, v]);
  let b = r3(r() * 2);
  while (b < end - 0.01) {
    const what = r();
    if (what < 0.1 && b + 0.001 < end) { put(b, value()); b = r3(b + 0.001); put(b, value()); }
    else if (what < 0.16) { for (let n = 2 + Math.floor(r() * 8); n > 0 && b < end; n--) { keys.push([b, n % 2, 'stepped']); b = r3(b + 1 / 32); } b = r3(b - 1 / 32); }
    else if (what < 0.22) { put(b, value()); put(b, value()); }
    else if (what < 0.55) { put(b, value(), pick(r, EASED)); b = r3(b + pick(r, [0.03, 0.05, 0.1, 0.25, 0.5])); if (b < end) put(b, value()); }
    else put(b, value());
    b = r3(b + pick(r, [0.25, 0.5, 1, 1, 2, 2, 4]));
  }
  if (keys.length && r() < 0.5) { const last = keys[keys.length - 1]; keys[keys.length - 1] = [last[0], last[1]]; }
  return { id, name: id.toUpperCase(), lane: { keys, smooth, constant: r3(r()) }, unit: id };
}

/** A phrase over the song: on the bar grid, on a key, just inside a hit's ease, or anywhere. */
function spanOf(r: () => number, lanes: readonly MoveLane[], end: number): { from: number; to: number } {
  const len = pick(r, [1, 2, 4, 8, r3(0.5 + r() * 6)]);
  const keyed = lanes.filter((l) => l.lane.keys.length);
  const what = r();
  let from: number;
  if (what < 0.3 || !keyed.length) from = r3(Math.floor((r() * (end - len)) / 4) * 4);
  else if (what < 0.55) from = pick(r, pick(r, keyed).lane.keys)[0];
  else if (what < 0.8) {
    const ks = pick(r, keyed).lane.keys;
    const eased = ks.filter((k) => k[2] && k[2] !== 'linear' && k[2] !== 'stepped');
    from = r3((eased.length ? pick(r, eased) : pick(r, ks))[0] + pick(r, [0.01, 0.02, 0.05, 0.1]));
  } else from = r3(r() * (end - len));
  from = Math.max(0, Math.min(from, r3(end - len)));
  return { from, to: r3(Math.min(from + len, end)) };
}

interface Case { kind: 'repeat' | 'chase' | 'stutter'; plan: MovePlan | Refusal; lanes: MoveLane[]; source?: MoveLane[]; targets?: MoveLane[][] }
/** A seeded move of a measured kind: REPEAT ONCE on a family or on cues, CHASE (every order and step, cut at the song's end sometimes), STUTTER. */
function caseOf(seed: number): Case {
  const r = rng(seed * 7919 + 26);
  const { A, end } = song(r);
  const n = 1 + Math.floor(r() * 3);
  const lanes = ['a', 'b', 'c'].slice(0, n).map((id) => laneOf(r, id, end));
  if (n > 1 && r() < 0.35) for (const l of lanes.slice(0, 2)) l.unit = 'vec';
  const what = r();
  if (what < 0.45) {
    const src = spanOf(r, lanes, end);
    let placements: Placement[];
    if (r() < 0.5) {
      const spans = sectionSpans(A, r() < 0.8);
      const members = familySpans(spans, pick(r, ['CHORUS', 'VERSE']));
      placements = sectionPlacements(spans, new Set(members.map((m) => m.index)), src, { len: r3(src.to - src.from), align: r() < 0.5 ? 'same' : 'end', fit: 'once' }).placements;
    } else {
      const cues: CueBeat[] = Array.from({ length: 1 + Math.floor(r() * 4) }, (_, i) => ({ id: `c${i}`, name: `C${i}`, dept: 'lighting', beat: r3(r() * end) }));
      const snap = r() < 0.5;
      placements = cuePlacements(cues, src, r3(src.to - src.from), end, (b) => (snap ? r3(Math.round(b * 4) / 4) : b));
    }
    return { kind: 'repeat', plan: repeatPlan(lanes, src, placements, { fit: 'once', mode: 'cycle' }, end), lanes };
  }
  const span = spanOf(r, lanes, end);
  if (what < 0.8) {
    const units: MoveLane[][] = [];
    for (const l of lanes) { const u = units.find((x) => x[0].unit === l.unit); if (u) u.push(l); else units.push([l]); }
    const [source, ...targets] = units;
    return { kind: 'chase', plan: chasePlan(source, targets, span, { step: pick(r, [0.001, 0.0625, 0.125, 0.25, 0.5, 1, 2, 0.333]), order: pick(r, ['forward', 'reverse', 'centre'] as const) }, end), lanes, source, targets };
  }
  return { kind: 'stutter', plan: stutterPlan(lanes, span, { slice: pick(r, [0.5, 0.25, 0.125, 0.0625]), times: pick(r, [2, 3, 4, 8]) }, end), lanes };
}

/** The grid's slack at the 1e-4 line: a smooth miss read on a 2.5e-4 grid sits under its true peak by well under this. */
const GRID_SLACK = 1e-7;
/**
 * What the written copies really miss their sources by: every written lane, inside each of its placements and its own
 * written stretches, at every 2.5e-4 beat, against the lane as it was (CHASE: the source component) moved by the
 * placement's offset — the truth the cut note is held to. Only the exact placement edge is skipped: excluding a whole
 * cut unit hid real redraw peaks near an end, including the tail-bend control above. This full audit also sees seam
 * jumps the kernel intentionally moves by one cut unit; those need not carry a redraw note. Every note must still
 * describe a real measured difference, which is the assertion below.
 */
function measured(c: Case, plan: MovePlan): number {
  let worst = 0;
  for (const w of plan.writes) {
    const l = c.lanes.find((x) => x.id === w.id)!;
    let src = l.lane.keys as KfPoint[], srcSmooth = l.lane.smooth, only: string | null = null;
    if (c.kind === 'chase') {
      const u = c.targets!.find((t) => t.includes(l))!;
      const s = c.source![u.indexOf(l)];
      const k = s.lane.constant ?? 0;
      src = s.lane.keys.length ? (s.lane.keys as KfPoint[]) : [[0, k, 'linear'], [1e9, k]];
      srcSmooth = s.lane.smooth;
      only = u.map((x) => x.name).join(' · ');
    }
    for (const p of plan.placements) {
      if (only !== null && p.label !== only) continue;
      const off = p.at - p.readFrom, lo = p.from + 1e-9, hi = p.to - 1e-9;
      for (let k = Math.floor(lo * 4000) + 1; k / 4000 < hi - 1e-9; k++) {
        const x = k / 4000;
        if (!w.spans!.some((s) => x > s.from + 1e-9 && x < s.to - 1e-9)) continue;
        // (the source's beat back on the 1e-3 grid where the subtraction left it an ulp off a key — a jump there is the same jump)
        const xs = x - off, g = r3(xs), at = Math.abs(g - xs) < 1e-9 ? g : xs;
        const d = Math.abs(sampleKeysSorted(w.keys, x, l.lane.smooth) - sampleKeysSorted(src, at, srcSmooth));
        if (process.env.PROBE_DEBUG && d > worst && d > REDRAW_TOL) console.log(`  worst so far: lane ${w.id} x ${x} (${p.label} ${p.from}–${p.to}) now ${sampleKeysSorted(w.keys, x, l.lane.smooth)} src ${sampleKeysSorted(src, at, srcSmooth)} keys near: ${JSON.stringify(w.keys.filter((k) => Math.abs(k[0] - x) < 0.06))}`);
        worst = Math.max(worst, d);
      }
    }
  }
  return worst;
}

describe('the probe reads what the moves read', () => {
  it('valueAt is sampleKeysSorted, Object.is, on 500 seeded sorted lanes over the probe grid', () => {
    let samples = 0, off = 0;
    for (let seed = 1; seed <= 500; seed++) {
      const r = rng(seed * 104729 + 11);
      const end = 8 + Math.floor(r() * 24);
      const { keys, smooth } = laneOf(r, 'a', end).lane;
      const lo = r3(r() * 2), hi = r3(end - r() * 2);
      const step = Math.max(2.5e-4, (hi - lo) / 8000);
      for (let k = Math.floor(lo / step) + 1; k * step < hi - 1e-9; k++) {
        const x = k * step;
        samples++;
        if (!Object.is(valueAt(keys, x, smooth), sampleKeysSorted(keys as KfPoint[], x, smooth))) off++;
      }
    }
    expect(samples).toBeGreaterThan(1_000_000);
    expect(off).toBe(0);
  });

  it('2,000 seeded REPEAT ONCE / CHASE / STUTTER plans: a cut note only where the written copies miss their source by more than 1e-4', async () => {
    const CASES = 2000;
    const seen: Record<string, number> = {};
    const said: string[] = [];
    let plans = 0, notes = 0, over = 0, unsaid = 0, worstUnsaid = 0;
    for (let seed = 1; seed <= CASES; seed++) {
      // a turn of the event loop every 50 plans, so the worker can answer vitest: run unbroken, the 2,000 held it for
      // 97 s on GitHub's Windows runner, past vitest's 60 s wait for a reply ("Timeout calling onTaskUpdate")
      if (seed % 50 === 0) await new Promise((r) => setTimeout(r));
      const c = caseOf(seed);
      if ('refused' in c.plan) { seen[`${c.kind} refused`] = (seen[`${c.kind} refused`] ?? 0) + 1; continue; }
      seen[c.kind] = (seen[c.kind] ?? 0) + 1;
      plans++;
      const miss = measured(c, c.plan);
      const note = cutNote(c.plan);
      if (miss > REDRAW_TOL) over++;
      if (note) {
        notes++;
        if (miss <= REDRAW_TOL - GRID_SLACK) said.push(`seed ${seed} ${c.kind}: "${note}" on copies that miss their source by ${miss.toExponential(2)}`);
      } else if (miss > REDRAW_TOL + GRID_SLACK) {
        unsaid++; worstUnsaid = Math.max(worstUnsaid, miss);
        if (process.env.PROBE_DEBUG) console.log(`UNSAID seed ${seed} ${c.kind} miss ${miss.toExponential(3)} dropped ${c.plan.dropped} kept ${c.plan.kept} keptIdle ${c.plan.keptIdle} held ${c.plan.held?.length} redrawn ${c.plan.redrawn} edgeError ${c.plan.edgeError.toExponential(2)} placements ${JSON.stringify(c.plan.placements.map((p) => [p.from, p.to, p.at, p.readFrom, p.label]))} writes ${JSON.stringify(c.plan.writes.map((w) => [w.id, w.spans, w.keys.length]))} units ${JSON.stringify(c.lanes.map((l) => [l.id, l.unit, l.lane.keys.length, l.lane.smooth]))}`);
      }
    }
    console.log(`[moves probe] ${JSON.stringify(seen)} · ${plans} plans · ${notes} cut notes · ${over} with a measured miss over 1e-4 · ${unsaid} over 1e-4 with no note (worst ${worstUnsaid.toExponential(2)})`);
    expect(said.slice(0, 12)).toEqual([]);
    expect([seen.repeat > 200, seen.chase > 200, seen.stutter > 100, notes > 20]).toEqual([true, true, true, true]);
  }, 120_000);
});
