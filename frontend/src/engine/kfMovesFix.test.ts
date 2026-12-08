/**
 * 0.25.0 final-review fixes in the moves as the editor runs them (engine/kfMoves.ts): REPEAT › EVERY CUE names a cue
 * the phrase holds in the plan, the summary and the LOG (M1); a CLIMB re-drawn where a copy reaches 0 or 1 says so in
 * the LOG with the miss measured (M4); FREEZE from the KEYFRAMES range on a LINKed vec2 keeps each component's own jump
 * into the section and holds its own first value — ONE undo step (M6).
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { applyMove, applyMovePlan, cutNote, defaultRepeatChoice, freezeNow, moveContext, planMove, redrawnNote, type MoveContext } from './kfMoves';
import { setKfRange, kfUi } from './drawKf';
import { clearRange } from './keyframes';
import { clearHistory, undo, undoDepth } from './notes';
import { allSongData, E, setActiveSong, songDataFor, type KfPoint, type KfTrack, type ParameterGroup } from './state';
import { sampleKeys } from './parameterEvaluation';
import { useLightAct } from './lightactStore';
import { useMoods } from './moods';
import { loopPlan, type Refusal } from './kfGen/moves';
import type { CueBeat } from './kfGen/anchors';
import type { Analysis, Section } from './analysis';
import { useApp } from '@/store/app';
import { DEFAULT_KF_MOVES, type KfMovesPrefs } from '@/persist/prefs';
import { clearLog, logEntries } from '@/log/log';

const sec = (name: string, from: number, to: number): Section => ({ name, start: from / 2, end: to / 2, e: 0.5, color: '#fff' });
function analysis(): Analysis {
  const f = new Float32Array(10).fill(0.5);
  return {
    dur: 80, sr: 44100, bpm: 120, beatDur: 0.5, totalBeats: 160, beats: [0], downbeats: [0],
    C: { full: f, low: f, bass: f, mid: f, high: f, pitch: f, energy: f, brightness: f, vocal: f, density: f },
    flux: f, wpk: f, pitchData: f, events: { KICK: [], SNARE: [], HAT: [] }, allEvents: [], bassNotes: [],
    sections: [sec('INTRO', 0, 16), sec('CHORUS', 16, 32), sec('VERSE', 32, 64), sec('CHORUS 2', 64, 80), sec('OUTRO', 80, 160)],
  } as Analysis;
}
const lin = (ks: [number, number, string?][]): KfPoint[] => ks.map(([b, v, m], i): KfPoint => (i < ks.length - 1 ? [b, v, m ?? 'linear'] : [b, v]));
const lane = (id: string, keys: KfPoint[]): KfTrack => ({ id, name: id.toUpperCase(), addr: '', color: '#fff', smooth: false, keys });
const vec2: ParameterGroup = {
  id: 'g', label: 'POS', kind: 'vec2', linkKeyEdits: true,
  components: [{ id: 'cx', label: 'X', scalarTrackId: 'x', units: '', authoredRange: [0, 1], constantValue: 0 }, { id: 'cy', label: 'Y', scalarTrackId: 'y', units: '', authoredRange: [0, 1], constantValue: 0 }],
};
const byId = (id: string) => E.kfTracks.find((t) => t.id === id)!;
const msgs = () => logEntries().filter((e) => e.src === 'keyframes').map((e) => e.msg);
const prefs = (o: Partial<KfMovesPrefs> = {}): KfMovesPrefs => ({ ...DEFAULT_KF_MOVES, ...o });
function ok<T extends object>(x: T | Refusal): T {
  if ('refused' in x) throw new Error(`refused: ${x.refused}`);
  return x;
}
function load(tracks: KfTrack[], groups: ParameterGroup[] = []) {
  clearHistory();
  clearLog();
  allSongData().clear();
  useApp.setState({ songs: [], activeSong: 0, kfSnap: true });
  useLightAct.setState({ catalog: null, preset: null, reports: {}, sessions: {}, songId: null, rev: 0 });
  useMoods.setState({ moods: [], rev: 0 });
  const i = useApp.getState().addSong({ name: 'Fathom', dur: 80, bpm: 120, nEv: 0, source: '' });
  const d = songDataFor(useApp.getState().songs[i].id);
  d.analysis = analysis();
  d.kfTracks = tracks;
  d.paramGroups = groups;
  d.lightactPresets = [];
  setActiveSong(useApp.getState().songs[i].id);
  E.kfSolo = null;
  kfUi.multi = new Set(); kfUi.keySel = null; kfUi.range = null;
}

describe('M1 — REPEAT › EVERY CUE names a cue the phrase holds', () => {
  const DIM = lin([[0, 0.1], [16, 0.2], [18, 0.9], [20, 0.3], [22, 0.7], [24, 0.4], [80, 0.5], [160, 0.2]]);
  const cue = (name: string, beat: number): CueBeat => ({ id: name.toLowerCase(), name, dept: 'lighting', beat });
  beforeEach(() => load([lane('dim', DIM.map((k) => [...k] as KfPoint))]));
  /** The range 16–24 with these cues (the context's own: CUE SHEET is not what this reads). */
  const ctxWith = (cues: CueBeat[]): MoveContext => {
    setKfRange({ from: 16, to: 24, label: '', source: 'section' });
    return { ...ok(moveContext({ kind: 'range' })), cues };
  };
  const onCues = { on: 'cue' as const, family: '', picked: new Set<number>(), dept: 'all' };

  it('HIT inside the phrase is skipped and named — in the plan, the summary\'s list and the LOG', () => {
    const m = ok(planMove('repeat', ctxWith([cue('HIT', 20), cue('DROP', 40), cue('RISE', 60)]), prefs(), onCues));
    expect(m.plan.placements.map((p) => p.label)).toEqual(['DROP', 'RISE']);
    expect(m.plan.skipped).toEqual([{ id: '', name: 'HIT', why: 'HIT is inside the phrase' }]);
    expect(m.label).toBe('repeat on every cue ×2');
    expect(m.log).toMatch(/^repeated bars 5–6 on cues DROP, RISE \(2 placements · 1 lane · \d+ keys\) — skipped: HIT is inside the phrase$/);
  });

  it('every cue inside the phrase: the refusal names them', () => {
    expect(planMove('repeat', ctxWith([cue('HIT', 20), cue('HIT 2', 22)]), prefs(), onCues)).toEqual({ refused: 'no cue outside the phrase to repeat it on — HIT is inside the phrase; HIT 2 is inside the phrase' });
  });
});

describe('M4 — a CLIMB re-drawn inside its copies says so in the LOG', () => {
  // the review's steep phrase: its rise is −0.3, copy 1 reaches 0 on a steep ease-out between two thousandths
  const L = lin([[0, 0.5], [16, 0.9], [16.25, 0.137], [20, 0.45, 'easeout'], [24, 0.6], [40, 0.5], [160, 0.5]]);
  beforeEach(() => load([lane('l', L.map((k) => [...k] as KfPoint))]));

  it('LOOP CLIMB 4 times more: the copies on the lane re-drawn, with the miss measured', () => {
    setKfRange({ from: 16, to: 24, label: '', source: 'section' });
    const m = ok(planMove('loop', ok(moveContext({ kind: 'range' })), prefs({ loopMode: 'climb', loopUntil: 'times', loopTimes: 4 })));
    expect(m.plan.edgeError).toBeGreaterThan(0);
    expect(m.log).toMatch(/^looped \(climb\) bars 5–6 4 times more · 4 copies · 1 lane \(the copies on 1 lane re-drawn within (1e-4|\d(\.\d)?e-\d)\)$/);
    expect(m.log).toContain(`(${redrawnNote(m.plan)})`);
    const depth = undoDepth();
    expect(applyMove('loop', { kind: 'range' }, prefs({ loopMode: 'climb', loopUntil: 'times', loopTimes: 4 }))).toEqual({ changed: 1 });
    expect(undoDepth()).toBe(depth + 1);
    expect(msgs().at(-1)).toBe(m.log);
  });

  it('the words: edges alone as before, a miss over 1e-4 rounded UP to two digits, edges and copies together', () => {
    expect(redrawnNote({ redrawn: 0, edgeError: 0 })).toBeNull();
    expect(redrawnNote({ redrawn: 2, edgeError: 3e-5 })).toBe('2 edges re-drawn within 1e-4');
    expect(redrawnNote({ redrawn: 1, insideRedrawn: 1, edgeError: 1.5618e-3 })).toBe('the copies on 1 lane re-drawn within 1.6e-3');
    expect(redrawnNote({ redrawn: 3, insideRedrawn: 2, edgeError: 3.43e-4 })).toBe('1 edge and the copies on 2 lanes re-drawn within 3.5e-4');
  });
});

describe('M6 — FREEZE on a LINKed vec2 from the range: each component on its own edges', () => {
  // CHORUS 16–32: X jumps in with Cole's cut a thousandth before the bar, Y with a STEPPED key on its own
  const X = lin([[0, 0.1], [8, 0.2], [15.999, 0.2], [16, 0.9], [24, 0.5], [32, 0.3], [40, 0.4], [160, 0.4]]);
  const Y = lin([[0, 0.3], [8, 0.3, 'stepped'], [16, 0.8], [24, 0.6], [32, 0.2], [40, 0.1], [160, 0.1]]);
  beforeEach(() => load([lane('x', X.map((k) => [...k] as KfPoint)), lane('y', Y.map((k) => [...k] as KfPoint))], [vec2]));

  it('Y holds 0.8 (its own first value) over CHORUS, its STEPPED jump kept; X holds 0.9 — ONE step, the LOG as before', () => {
    setKfRange({ from: 16, to: 32, label: 'CHORUS', source: 'section' });
    expect(ok(moveContext({ kind: 'range' })).units.map((u) => u.map((l) => l.id))).toEqual([['x', 'y']]);
    const depth = undoDepth();
    expect(freezeNow({ kind: 'range' })).toBe(2);
    expect(undoDepth()).toBe(depth + 1);
    expect(msgs().at(-1)).toBe('frozen · 2 lanes · CHORUS · bars 5–8');
    const y = byId('y').keys, x = byId('x').keys;
    // (on 16 itself the STEPPED key still arrives: 0.3 there, before the fill as after)
    expect(sampleKeys(y, 16, false)).toBe(sampleKeys(Y, 16, false));
    for (const b of [16.001, 16.5, 20, 31.9]) {
      expect(sampleKeys(y, b, false), `Y at ${b}`).toBe(0.8);
      expect(sampleKeys(x, b, false), `X at ${b}`).toBe(0.9);
    }
    for (let b = 0; b < 16; b += 0.25) expect(sampleKeys(y, b, false), `Y at ${b}`).toBe(sampleKeys(Y, b, false));
    expect(y.some((k) => k[0] === 15.999)).toBe(false);
    expect(y.find((k) => k[0] === 8)![2]).toBe('stepped');
    undo();
    expect(byId('y').keys).toEqual(Y);
  });
});

describe('M7 — a move that keeps an ease whole says so in the LOG and the summary, as CLEAR and paste do', () => {
  it('FREEZE starting inside a quarter-beat hit: the kept edge is named, the hit plays on as it was', () => {
    // the review's DIM: a hit on every beat (1 → 0 in half a beat, eased out), the downbeats 0.2
    const dim: KfPoint[] = [];
    for (let b = 0; b < 100; b++) dim.push([b, 1, 'easeout'], [b + 0.5, b % 4 === 0 ? 0.2 : 0, 'linear']);
    dim.push([100, 0]);
    load([lane('dim', dim.map((k) => [...k] as KfPoint))]);
    useApp.setState({ kfSnap: false });
    setKfRange({ from: 54.4, to: 70.4, label: 'CHORUS 2', source: 'section' });
    expect(freezeNow({ kind: 'range' })).toBe(1);
    expect(msgs().at(-1)).toBe("frozen · 1 lane · CHORUS 2 · bars 14–18 (1 eased edge kept as the lane plays it — too steep to re-draw within 1e-4, the edge moves onto that ease's own key)");
    // the hit at 54 plays on to its own key, as the LOG says; from there the lane holds that key's 0.008
    expect(sampleKeys(byId('dim').keys, 54.45, false)).toBe(sampleKeys(dim, 54.45, false));
    // (on 54.5 itself the ease arrives on its own key, 0, and cuts to the hold)
    expect(sampleKeys(byId('dim').keys, 54.5, false)).toBe(0);
    for (const b of [54.501, 60, 70.3]) expect(sampleKeys(byId('dim').keys, b, false), `at ${b}`).toBeCloseTo(0.008, 12);
  });

  it('FREEZE inside one ease: nothing written, and the LOG names the lane the ease holds — not "already plays"', () => {
    const L = lin([[0, 0.5], [50, 0, 'easeout'], [50.25, 1], [80, 0.4]]);
    load([lane('l', L.map((k) => [...k] as KfPoint))]);
    useApp.setState({ kfSnap: false });
    setKfRange({ from: 50.1, to: 50.2, label: '', source: 'section' });
    const depth = undoDepth();
    expect(freezeNow({ kind: 'range' })).toBe(0);
    expect(undoDepth()).toBe(depth);
    expect(msgs().at(-1)).toBe('nothing changed — freeze: an ease holds the whole of bar 13 on L — left as it was');
    expect(byId('l').keys).toEqual(L);
  });

  it('LOOP whose end is kept on an ease: the kept edge counted, the copy cut there measured and said', () => {
    const L2 = lin([[0, 0.5], [16, 0.2, 'smooth'], [16.2, 1], [20, 0.4], [32.05, 0, 'easein'], [32.5, 1], [60, 0.4]]);
    const plan = loopPlan([{ id: 'l', name: 'L', lane: { keys: L2, smooth: false, constant: 0 }, unit: 'l' }], { from: 16, to: 20 }, 32.3, { mode: 'cycle', whole: false, minTail: 0 }, 120);
    if ('refused' in plan) throw new Error(plan.refused);
    expect(plan.kept).toBe(1);
    expect(plan.held).toEqual([]);
    // copy 4's smooth rise cut at 32.05, where the write now ends: 5.1e-3 off the body, rounded up — a cut of the copy, said
    // as keyframes says a clip's (not a re-draw of the copies inside: tileClip drew them exactly)
    expect(plan.insideRedrawn).toBe(0);
    expect(redrawnNote(plan)).toBeNull();
    expect(plan.cutError).toBeGreaterThan(5e-3);
    expect(cutNote(plan)).toBe("eases cut at the copies' edges re-drawn within 5.2e-3");
  });
});

describe('M8 — what a move says it kept is what the plan still holds, named where it is', () => {
  const cue = (name: string, beat: number): CueBeat => ({ id: name.toLowerCase(), name, dept: 'lighting', beat });
  const onCues = { on: 'cue' as const, family: '', picked: new Set<number>(), dept: 'all' };
  /** The range [from, to] with these cues, SNAP off. */
  const ctxOn = (from: number, to: number, cues: CueBeat[]): MoveContext => {
    useApp.setState({ kfSnap: false });
    setKfRange({ from, to, label: '', source: 'section' });
    return { ...ok(moveContext({ kind: 'range' })), cues };
  };
  const hits = () => {
    const dim: KfPoint[] = [];
    for (let b = 0; b < 100; b++) dim.push([b, 1, 'easeout'], [b + 0.5, 0, 'linear']);
    dim.push([100, 0]);
    return dim;
  };

  it('REPEAT: copy A holds a stretch an ease keeps whole, copy B then writes over it — neither held nor kept is said', () => {
    const L = lin([[0, 0.5], [0.05, 0.9], [0.1, 0.3], [2, 0.6], [50, 0, 'smooth'], [50.5, 1], [80, 0.4]]);
    load([lane('dim', L.map((k) => [...k] as KfPoint))]);
    const m = ok(planMove('repeat', ctxOn(0, 2, [cue('A', 50.03), cue('B', 50.06)]), prefs(), onCues));
    expect(m.plan.writes.map((w) => w.id)).toEqual(['dim']);
    expect(m.plan.held).toEqual([]);
    expect(m.plan.kept).toBe(0);
    expect(m.log).not.toMatch(/kept|an ease holds/);
  });

  it('REPEAT: copy A keeps its tail on an ease that copy B widens onto — the kept edge is gone, and not said', () => {
    const L = lin([[0, 0.2], [4, 0.8], [8, 0.1], [12, 0.9], [16, 0.3], [31.95, 0, 'smooth'], [32.5, 1], [60, 0.4]]);
    load([lane('dim', L.map((k) => [...k] as KfPoint))]);
    const m = ok(planMove('repeat', ctxOn(0, 16, [cue('A', 16), cue('B', 32)]), prefs(), onCues));
    expect(m.plan.kept).toBe(0);
    expect(m.log).not.toMatch(/kept/);
    // (B starting on the seam re-draws the ease it cuts back to A's kept key, within 1e-4: that ease no longer plays as it
    // was — the edge re-drawn is said, not a kept one)
    const L2 = lin([[0, 0.2], [4, 0.8], [8, 0.1], [12, 0.9], [16, 0.3], [31.75, 0, 'smooth'], [32.5, 1], [60, 0.4]]);
    load([lane('dim', L2.map((k) => [...k] as KfPoint))]);
    const m2 = ok(planMove('repeat', ctxOn(0, 16, [cue('A', 16), cue('B', 32)]), prefs(), onCues));
    expect(m2.plan.kept).toBe(0);
    expect(m2.log).toMatch(/\(1 edge re-drawn within 1e-4\)$/);
  });

  it('REPEAT: a placement an ease holds is named by its beats, its kept edges not counted again, the lane written elsewhere', () => {
    const L = lin([[0, 0.5], [50, 0, 'easeout'], [50.25, 1], [80, 0.4]]);
    load([lane('l', L.map((k) => [...k] as KfPoint))]);
    const m = ok(planMove('repeat', ctxOn(16.1, 16.2, [cue('HIT', 50.1), cue('DROP', 50.6)]), prefs(), onCues));
    expect(m.plan.writes.map((w) => w.id)).toEqual(['l']);
    expect(m.plan.kept).toBe(0);
    expect(m.log).toBe(`repeated bar 5 on cues HIT, DROP (2 placements · 1 lane · ${m.plan.keysWritten} keys) — an ease holds the whole of beats 50.1–50.2 on L — left as it was`);
  });

  it('FREEZE: one lane an ease holds, another already playing the hold — both reasons said', () => {
    const A = lin([[0, 0.5], [50, 0, 'easeout'], [50.25, 1], [80, 0.4]]);
    const B = lin([[0, 0.2], [50.1, 0.6], [50.2, 0.6], [80, 0.4]]);
    load([lane('a', A.map((k) => [...k] as KfPoint)), lane('b', B.map((k) => [...k] as KfPoint))]);
    useApp.setState({ kfSnap: false });
    setKfRange({ from: 50.1, to: 50.2, label: '', source: 'section' });
    expect(freezeNow({ kind: 'range' })).toBe(0);
    expect(msgs().at(-1)).toBe('nothing changed — freeze: an ease holds the whole of bar 13 on A — left as it was; the other lanes already play that there');
  });

  it('STUTTER whose kept edge takes all it would change: the kept edge is the reason, not "already plays"', () => {
    const L = lin([[0, 0.5], [51.4, 1, 'easeout'], [51.8, 0], [52, 0.6], [80, 0.4]]);
    load([lane('l', L.map((k) => [...k] as KfPoint))]);
    useApp.setState({ kfSnap: false });
    setKfRange({ from: 48, to: 52, label: '', source: 'section' });
    expect(applyMove('stutter', { kind: 'range' }, prefs({ stutterSlice: 0.25, stutterTimes: 2 }))).toEqual({ changed: 0 });
    expect(msgs().at(-1)).toMatch(/^nothing changed — stutter[^:]*: 1 eased edge kept as the lane plays it — too steep to re-draw within 1e-4, the edge moves onto that ease's own key — past it the lane already plays that$/);
  });

  it('CHASE with nothing changed: the skipped unit is still named', () => {
    const A = lin([[0, 0], [50.1, 0.3], [50.2, 0.8], [80, 0.3]]);
    const B = lin([[0, 0.5], [50.25, 0, 'easeout'], [50.5, 1], [80, 0.4]]);
    const X = lin([[0, 0.3], [80, 0.3]]), Y = lin([[0, 0.6], [80, 0.6]]);
    load([lane('a', A), lane('b', B), lane('x', X), lane('y', Y)], [vec2]);
    useApp.setState({ kfSnap: false });
    setKfRange({ from: 50.1, to: 50.2, label: '', source: 'section' });
    expect(applyMove('chase', { kind: 'range' }, prefs({ chaseStep: 0.25, chaseOrder: 'forward' }))).toEqual({ changed: 0 });
    const line = msgs().at(-1)!;
    expect(line).toMatch(/^nothing changed — chase[^:]*: an ease holds the whole of beats 50\.35–50\.45 on B — left as it was/);
    expect(line).toContain(' — skipped: X · Y: 2 components, the source 1 — left as it was');
  });

  it('CHASE: a delayed copy cut at a kept edge is said as a cut of the copies, beside the kept edge', () => {
    const A = lin([[0, 0], [48.1, 0, 'easein'], [48.4, 1], [52, 0.2], [80, 0.3]]);
    load([lane('a', A), lane('b', hits())]);
    useApp.setState({ kfSnap: false });
    setKfRange({ from: 48, to: 52, label: '', source: 'section' });
    const m = ok(planMove('chase', ok(moveContext({ kind: 'range' })), prefs({ chaseStep: 0.25, chaseOrder: 'forward' })));
    expect(m.log).toMatch(/\(1 eased edge kept as the lane plays it — too steep to re-draw within 1e-4, the edge moves onto that ease's own key · eases cut at the copies' edges re-drawn within \d\.\de-4\)$/);
    expect(m.log).not.toContain('the copies on');
  });

  it('REPEAT ONCE cut at the next cue inside an ease: the cut of the copy is said', () => {
    load([lane('dim', hits())]);
    const m = ok(planMove('repeat', ctxOn(0, 16, [cue('A', 20), cue('B', 23.05)]), prefs(), onCues));
    expect(m.plan.cutError).toBeGreaterThan(9e-4);
    expect(m.log).toBe("repeated bars 1–4 on cues A, B (2 placements · 1 lane · 40 keys) (eases cut at the copies' edges re-drawn within 9.3e-4)");
  });
});

describe('M9 — FREEZE and CLEAR HOLD over the same range count the same kept edges', () => {
  // A keeps its head on an ease-out that ends inside the range; an ease holds the whole of the range on B
  const A = lin([[0, 0.5], [49.9, 1, 'easeout'], [50.15, 0], [51, 0.8], [80, 0.2]]);
  const B = lin([[0, 0.5], [50, 0, 'easeout'], [50.25, 1], [80, 0.4]]);
  const KEPT1 = "(1 eased edge kept as the lane plays it — too steep to re-draw within 1e-4, the edge moves onto that ease's own key) — an ease holds the whole of bar 13 on B — left as it was";
  beforeEach(() => {
    load([lane('a', A.map((k) => [...k] as KfPoint)), lane('b', B.map((k) => [...k] as KfPoint))]);
    useApp.setState({ kfSnap: false });
  });

  it('FREEZE: A\'s kept edge, B held — the held ease\'s own edges are not counted as kept', () => {
    setKfRange({ from: 50.1, to: 50.2, label: '', source: 'section' });
    expect(freezeNow({ kind: 'range' })).toBe(1);
    expect(msgs().at(-1)).toBe(`frozen · 1 lane · bar 13 ${KEPT1}`);
  });

  it('CLEAR HOLD: the same count', () => {
    expect(clearRange({ from: 50.1, to: 50.2, label: 'bar 13', section: false }, [byId('a'), byId('b')], 'hold')).toBe(1);
    expect(msgs().at(-1)).toBe(`range cleared (HOLD) · bar 13 · 1 lane ${KEPT1}`);
  });
});

describe('M10 — the copies\' cuts are charged only where a copy holds them; kept and held only where the lane plays as it was', () => {
  const cue = (name: string, beat: number): CueBeat => ({ id: name.toLowerCase(), name, dept: 'lighting', beat });
  const onCues = { on: 'cue' as const, family: '', picked: new Set<number>(), dept: 'all' };
  const ctxOn = (from: number, to: number, cues: CueBeat[]): MoveContext => {
    useApp.setState({ kfSnap: false });
    setKfRange({ from, to, label: '', source: 'section' });
    return { ...ok(moveContext({ kind: 'range' })), cues };
  };
  const hits = () => {
    const dim: KfPoint[] = [];
    for (let b = 0; b < 100; b++) dim.push([b, 1, 'easeout'], [b + 0.5, 0, 'linear']);
    dim.push([100, 0]);
    return dim;
  };
  /** CHORUS 2 only 8 beats long: a ONCE copy of CHORUS (16) onto it stops halfway. */
  const shortChorus2 = () => {
    E.A!.sections = [sec('INTRO', 0, 16), sec('CHORUS', 16, 32), sec('VERSE', 32, 64), sec('CHORUS 2', 64, 72), sec('OUTRO', 72, 160)];
  };
  /** A copy's worst miss against the phrase, every 1e-3 beat inside (at, stop) (on `at` the lane still arrives) — the copy reading the phrase from `readFrom`. */
  const copyMiss = (keys: readonly KfPoint[], orig: readonly KfPoint[], at: number, stop: number, readFrom: number) => {
    let worst = 0;
    for (let x = at + 5e-4; x < stop - 1e-9; x += 1e-3) worst = Math.max(worst, Math.abs(sampleKeys(keys as KfPoint[], x, false) - sampleKeys(orig as KfPoint[], readFrom + x - at, false)));
    return worst;
  };

  it('REPEAT ONCE onto a shorter section stops before the phrase\'s re-drawn tail: no cut said, the copy exact', () => {
    const L = lin([[0, 0.2], [16, 0.2], [24, 0.8], [31.9, 0.3, 'easeout'], [32.4, 1], [100, 0.4], [160, 0.2]]);
    load([lane('dim', L.map((k) => [...k] as KfPoint))]);
    shortChorus2();
    setKfRange({ from: 16, to: 32, label: 'CHORUS', source: 'section' });
    const ctx = ok(moveContext({ kind: 'range' }));
    const m = ok(planMove('repeat', ctx, prefs(), defaultRepeatChoice(ctx)));
    expect(m.plan.placements.map((p) => [p.from, p.to, p.readFrom])).toEqual([[64, 72, 16]]);
    expect(m.plan.cutError ?? 0).toBeLessThanOrEqual(1e-4);
    expect(m.log).toBe('repeated CHORUS · bars 5–8 on CHORUS 2 (1 placement · 1 lane · 2 keys)');
    expect(copyMiss(m.plan.writes[0].keys, L, 64, 72, 16)).toBeLessThan(1e-12);
  });

  it('REPEAT ONCE aligned to the END reads the phrase\'s tail: its re-drawn tail is said, its re-drawn head is not', () => {
    const tail = lin([[0, 0.2], [16, 0.2], [24, 0.8], [31.9, 0.3, 'easeout'], [32.4, 1], [100, 0.4], [160, 0.2]]);
    load([lane('dim', tail.map((k) => [...k] as KfPoint))]);
    shortChorus2();
    setKfRange({ from: 16, to: 32, label: 'CHORUS', source: 'section' });
    let ctx = ok(moveContext({ kind: 'range' }));
    const m = ok(planMove('repeat', ctx, prefs({ align: 'end' }), defaultRepeatChoice(ctx)));
    expect(m.plan.placements.map((p) => p.readFrom)).toEqual([24]);
    const miss = copyMiss(m.plan.writes[0].keys, tail, 64, 72, 24);
    expect(miss).toBeGreaterThan(1e-4);
    expect(m.plan.cutError!).toBeGreaterThanOrEqual(miss - 1e-12);
    // the head eased instead: an END read never holds it
    const head = lin([[0, 0.2], [15.9, 1, 'easein'], [16.33, 0.4], [20, 0.8], [24, 0.5], [28, 0.9], [32, 0.3], [40, 0.6], [64, 0.2], [72, 0.7], [160, 0.3]]);
    load([lane('dim', head.map((k) => [...k] as KfPoint))]);
    shortChorus2();
    setKfRange({ from: 16, to: 32, label: 'CHORUS', source: 'section' });
    ctx = ok(moveContext({ kind: 'range' }));
    const m2 = ok(planMove('repeat', ctx, prefs({ align: 'end' }), defaultRepeatChoice(ctx)));
    expect(m2.plan.cutError ?? 0).toBeLessThanOrEqual(1e-4);
    expect(m2.log).not.toContain('eases cut');
  });

  it('REPEAT on cues, every copy cut before the phrase\'s re-drawn tail: no cut said', () => {
    const L = lin([[0, 0.2], [8, 0.8], [15.9, 0.3, 'easeout'], [16.4, 1], [100, 0.4], [160, 0.2]]);
    load([lane('dim', L.map((k) => [...k] as KfPoint))]);
    const m = ok(planMove('repeat', ctxOn(0, 16, [cue('A', 140), cue('B', 150)]), prefs(), onCues));
    expect(m.log).toBe(`repeated bars 1–4 on cues A, B (2 placements · 1 lane · ${m.plan.keysWritten} keys)`);
  });

  it('a copy cut inside the phrase\'s own re-drawn tail: the bound holds both cuts', () => {
    const H = hits();
    load([lane('dim', H.map((k) => [...k] as KfPoint))]);
    const m = ok(planMove('repeat', ctxOn(0, 16.05, [cue('A', 32), cue('B', 48.04)]), prefs(), onCues));
    const miss = copyMiss(m.plan.writes[0].keys, H, 32, 48.04, 0);
    expect(miss).toBeGreaterThan(1e-3);
    expect(m.plan.cutError!).toBeGreaterThanOrEqual(miss - 1e-12);
  });

  it('REPEAT: the next copy re-draws back into a held ease — the ease no longer plays as it was, so it is not said as held', () => {
    const L = lin([[0, 0.5], [0.05, 0.9], [0.1, 0.3], [2, 0.6], [50, 0, 'smooth'], [50.75, 1], [80, 0.4]]);
    load([lane('dim', L.map((k) => [...k] as KfPoint))]);
    const m = ok(planMove('repeat', ctxOn(0, 2, [cue('A', 50.1), cue('B', 50.2)]), prefs(), onCues));
    expect(m.plan.held).toEqual([]);
    expect(m.log).not.toContain('an ease holds');
  });

  it('nothing changed on a lane held in one copy and already playing the other: both said', () => {
    const L = lin([[0, 0.5], [50, 0, 'easeout'], [50.25, 1], [80, 0.4]]);
    load([lane('l', L.map((k) => [...k] as KfPoint))]);
    const run = () => {
      const ctx = ctxOn(16.1, 16.2, [cue('HIT', 50.1), cue('DROP', 50.6)]);
      const m = ok(planMove('repeat', ctx, prefs(), onCues));
      return applyMovePlan(m.label, m.plan, m.log, ctx.selectResult, ctx);
    };
    expect(run()).toBe(1);
    expect(run()).toBe(0);
    expect(msgs().at(-1)).toBe('nothing changed — repeat on every cue ×2: an ease holds the whole of beats 50.1–50.2 on L — left as it was; the rest already plays that there');
  });
});

