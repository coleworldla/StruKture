/**
 * 0.25.0 — the moves wired to the editor (engine/kfMoves.ts): what a RANGE, a key SELECTION and a PARAMETER give a move
 * (its lanes and units, LINK-widened even where EXPAND hides a sibling, the musical span), each move ONE undo step with its
 * label and its log line and none when nothing plays differently, the written keys selected for a selection and nothing
 * selected for a range (the range stays), redo, a plan made stale by an MCP write or an undo (APPLY re-plans; writeLanes
 * skips a lane whose keys changed), FREEZE at once, the LOOP refusal at a section's end, and the native-key cost of a
 * plan on a lane a saved LightAct preset binds.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { applyMove, applyMovePlan, defaultRepeatChoice, freezeNow, moveContext, phraseOf, planCost, planMove, tilesPhrase, type MoveContext, type MovePlanned, type RepeatChoice } from './kfMoves';
import { activeKfRange, kfUi, setKfRange } from './drawKf';
import { writeLanes } from './keyframes';
import { clearHistory, redo, undo, undoDepth } from './notes';
import { allSongData, E, setActiveSong, songDataFor, type KfPoint, type KfTrack, type ParameterGroup } from './state';
import { sampleKeys } from './parameterEvaluation';
import { estimateNativeKeys } from './kfGen/cost';
import { newPreset } from './lightactExport';
import { useLightAct } from './lightactStore';
import { useMoods } from './moods';
import type { Refusal } from './kfGen/moves';
import type { Analysis, Section } from './analysis';
import type { LaBindingRow, LightActExportPreset } from './lightactTypes';
import { useApp } from '@/store/app';
import { DEFAULT_KF_MOVES, type KfMovesPrefs } from '@/persist/prefs';
import { clearLog, logEntries } from '@/log/log';

/** A section given in BEATS (120 BPM). */
const sec = (name: string, from: number, to: number): Section => ({ name, start: from / 2, end: to / 2, e: 0.5, color: '#fff' });
/** INTRO 0–16, CHORUS 16–48 (bars 5–12), VERSE 48–64, CHORUS 2 64–96, CHORUS 3 96–120, OUTRO 120–160. */
function analysis(): Analysis {
  const f = new Float32Array(10).fill(0.5);
  return {
    dur: 80, sr: 44100, bpm: 120, beatDur: 0.5, totalBeats: 160, beats: [0], downbeats: [0],
    C: { full: f, low: f, bass: f, mid: f, high: f, pitch: f, energy: f, brightness: f, vocal: f, density: f },
    flux: f, wpk: f, pitchData: f, events: { KICK: [], SNARE: [], HAT: [] }, allEvents: [], bassNotes: [],
    sections: [sec('INTRO', 0, 16), sec('CHORUS', 16, 48), sec('VERSE', 48, 64), sec('CHORUS 2', 64, 96), sec('CHORUS 3', 96, 120), sec('OUTRO', 120, 160)],
  } as Analysis;
}
const lin = (ks: [number, number][]): KfPoint[] => ks.map(([b, v], i): KfPoint => (i < ks.length - 1 ? [b, v, 'linear'] : [b, v]));
const lane = (id: string, keys: KfPoint[]): KfTrack => ({ id, name: id.toUpperCase(), addr: '', color: '#fff', smooth: false, keys });
const vec2: ParameterGroup = {
  id: 'g', label: 'POS', kind: 'vec2', linkKeyEdits: true,
  components: [{ id: 'cx', label: 'X', scalarTrackId: 'x', units: '', authoredRange: [0, 1], constantValue: 0 }, { id: 'cy', label: 'Y', scalarTrackId: 'y', units: '', authoredRange: [0, 1], constantValue: 0 }],
};
const A0 = lin([[0, 0.1], [16, 0.2], [24, 0.9], [32, 0.3], [40, 0.7], [48, 0.4], [64, 0.5], [80, 0.2], [96, 0.6], [120, 0.3], [160, 0.5]]);
const B0 = lin([[0, 0.5], [16, 0.5], [20, 0.8], [28, 0.2], [36, 0.9], [44, 0.1], [48, 0.6], [70, 0.4], [100, 0.9], [160, 0.2]]);
const C0 = lin([[0, 0.3], [15.999, 0.2], [16, 0.8], [30, 0.1], [48, 0.6], [100, 0.2], [160, 0.3]]);
const X0 = lin([[0, 0.3], [16, 0.4], [32, 0.8], [48, 0.2], [96, 0.5], [160, 0.1]]);
const Y0 = lin([[0, 0.6], [16, 0.1], [40, 0.9], [48, 0.3], [100, 0.4], [160, 0.7]]);
const copy = (ks: KfPoint[]) => ks.map((k) => [...k] as KfPoint);
const byId = (id: string) => E.kfTracks.find((t) => t.id === id)!;
const msgs = () => logEntries().filter((e) => e.src === 'keyframes').map((e) => e.msg);
const prefs = (o: Partial<KfMovesPrefs> = {}): KfMovesPrefs => ({ ...DEFAULT_KF_MOVES, ...o });
function ok<T extends object>(x: T | Refusal): T {
  if ('refused' in x) throw new Error(`refused: ${x.refused}`);
  return x;
}
const selectOn = (id: string, from: number, to: number) => { kfUi.keySel = null; kfUi.multi = new Set(byId(id).keys.filter((k) => k[0] >= from && k[0] <= to)); };
const addOn = (id: string, from: number, to: number) => { for (const k of byId(id).keys.filter((k) => k[0] >= from && k[0] <= to)) kfUi.multi.add(k); };

let songId = '';
function load(tracks: KfTrack[] = [lane('a', copy(A0)), lane('b', copy(B0)), lane('x', copy(X0)), lane('y', copy(Y0))], groups: ParameterGroup[] = [vec2]) {
  clearHistory();
  clearLog();
  allSongData().clear();
  useApp.setState({ songs: [], activeSong: 0, kfSnap: true });
  useLightAct.setState({ catalog: null, preset: null, reports: {}, sessions: {}, songId: null, rev: 0 });
  useMoods.setState({ moods: [], rev: 0 });
  const i = useApp.getState().addSong({ name: 'Fathom', dur: 80, bpm: 120, nEv: 0, source: '' });
  songId = useApp.getState().songs[i].id;
  const d = songDataFor(songId);
  d.analysis = analysis();
  d.kfTracks = tracks;
  d.paramGroups = groups;
  d.lightactPresets = [];
  setActiveSong(songId);
  E.kfSolo = null;
  kfUi.multi = new Set(); kfUi.keySel = null; kfUi.range = null;
}
const chorusRange = () => setKfRange({ from: 16, to: 48, label: 'CHORUS', source: 'section' });

describe('moveContext: what a source gives a move', () => {
  beforeEach(() => load());

  it('a RANGE: the lanes shown (a LINKed vector one unit), the range\'s beats and label, its home section — and nothing selected afterwards', () => {
    expect(chorusRange()).toBe(true);
    const ctx = ok(moveContext({ kind: 'range' }));
    expect(ctx.lanes.map((l) => l.id)).toEqual(['a', 'b', 'x', 'y']);
    expect(ctx.units.map((u) => u.map((l) => l.id))).toEqual([['a'], ['b'], ['x', 'y']]);
    expect(ctx.tracks.map((t) => t.id)).toEqual(['a', 'b', 'x', 'y']);
    expect([ctx.span, ctx.label, ctx.home?.name, ctx.songEnd, ctx.selectResult]).toEqual([{ from: 16, to: 48 }, 'CHORUS · bars 5–12', 'CHORUS', 160, false]);
    expect(tilesPhrase(ctx)).toBe(false);
    expect(ctx.downbeats.slice(0, 4)).toEqual([0, 4, 8, 12]);
    kfUi.range = null;
    expect(moveContext({ kind: 'range' })).toEqual({ refused: 'no range in KEYFRAMES — double-click a section in the band' });
  });

  it('a SELECTION: its lanes widened by LINK — a sibling EXPAND hides too — over the musical span (a cut at an edge on its bar with SNAP)', () => {
    E.kfSolo = 'x';
    selectOn('x', 16, 48);
    const ctx = ok(moveContext({ kind: 'selection' }));
    expect(ctx.lanes.map((l) => l.id)).toEqual(['x', 'y']);
    expect(ctx.units.map((u) => u.map((l) => l.id))).toEqual([['x', 'y']]);
    expect([ctx.span, ctx.label, ctx.selectResult]).toEqual([{ from: 16, to: 48 }, 'bars 5–12', true]);
    expect(tilesPhrase(ctx)).toBe(true);
    // Cole's cut a thousandth before bar 5 (15.999 → 16): selected with the phrase, it stands for its key on the bar
    load([lane('c', copy(C0))], []);
    selectOn('c', 15, 30);
    expect(ok(moveContext({ kind: 'selection' })).span).toEqual({ from: 16, to: 30 });
    // TILE: 14 beats as BAR is 16 (AUTO), 14 as EXACT
    const c2 = ok(moveContext({ kind: 'selection' }));
    expect(phraseOf(c2, 'auto')).toEqual({ from: 16, to: 32 });
    expect(phraseOf(c2, 'exact')).toEqual({ from: 16, to: 30 });
    kfUi.multi = new Set([byId('c').keys[3]]);
    expect(moveContext({ kind: 'selection' })).toEqual({ refused: 'the selected keys span less than 0.02 beat — select a phrase: keys from its start to its end' });
    kfUi.multi = new Set();
    expect(moveContext({ kind: 'selection' })).toEqual({ refused: 'select keys first — Shift-drag over the phrase, or a range' });
  });

  it('a SELECTION on several lanes: its units in the rows\' order of their first selected lane — CHASE\'s source is the first', () => {
    selectOn('b', 16, 48);
    addOn('x', 16, 48);
    addOn('a', 16, 48);
    const ctx = ok(moveContext({ kind: 'selection' }));
    expect(ctx.units.map((u) => u.map((l) => l.id))).toEqual([['a'], ['b'], ['x', 'y']]);
  });

  it('a PARAMETER: its components, each a unit of its own, over component 1\'s keys — or over the range when there is one (then nothing is selected)', () => {
    const ctx = ok(moveContext({ kind: 'parameter', groupId: 'g' }));
    expect(ctx.units.map((u) => u.map((l) => l.id))).toEqual([['x'], ['y']]);
    expect(ctx.lanes.map((l) => l.unit)).toEqual(['x', 'y']);
    expect([ctx.span, ctx.selectResult]).toEqual([{ from: 0, to: 160 }, true]);
    chorusRange();
    const r = ok(moveContext({ kind: 'parameter', groupId: 'g' }));
    expect([r.span, r.selectResult, tilesPhrase(r)]).toEqual([{ from: 16, to: 48 }, false, false]);
    expect(moveContext({ kind: 'parameter', groupId: 'nope' })).toEqual({ refused: 'that parameter is gone' });
  });
});

describe('writing a move: one undo step, its label and log line, the selection', () => {
  beforeEach(() => load());

  it('REPEAT from a RANGE: ONE step \'repeat on CHORUS ×2\', its log line, nothing selected, the range stays; undo and redo take it back and forth', () => {
    chorusRange();
    const ctx = ok(moveContext({ kind: 'range' }));
    const choice = defaultRepeatChoice(ctx);
    expect([choice.on, choice.family, [...choice.picked]]).toEqual(['family', 'CHORUS', [3, 4]]);
    const m = ok(planMove('repeat', ctx, prefs(), choice));
    expect(m.label).toBe('repeat on CHORUS ×2');
    expect(m.log).toBe(`repeated CHORUS · bars 5–12 on CHORUS 2, CHORUS 3 (2 placements · 4 lanes · ${m.plan.keysWritten} keys)`);
    const before = E.kfTracks.map((t) => t.keys);
    const depth = undoDepth();
    expect(applyMovePlan(m.label, m.plan, m.log, ctx.selectResult)).toBe(4);
    expect(undoDepth()).toBe(depth + 1);
    expect(msgs().at(-1)).toBe(m.log);
    expect(kfUi.multi.size).toBe(0);
    expect(activeKfRange()).not.toBeNull();
    // CHORUS 2 plays CHORUS
    for (let x = 64.25; x < 96; x += 0.25) expect(sampleKeys(byId('a').keys, x, false)).toBeCloseTo(sampleKeys(A0, x - 48, false), 12);
    const after = E.kfTracks.map((t) => JSON.stringify(t.keys));
    expect(undo()).toBe(true);
    expect(E.kfTracks.map((t) => t.keys)).toEqual(before);
    expect(logEntries().some((e) => e.msg.startsWith('undo · repeat on CHORUS ×2'))).toBe(true);
    expect(redo()).toBe(true);
    expect(E.kfTracks.map((t) => JSON.stringify(t.keys))).toEqual(after);
  });

  it('from a SELECTION the keys written are selected — only on lanes that are shown (EXPAND hides Y, which is written too)', () => {
    E.kfSolo = 'x';
    selectOn('x', 16, 48);
    const r = applyMove('repeat', { kind: 'selection' }, prefs({ align: 'same' }));
    expect(r).toEqual({ changed: 2 });
    const x = byId('x').keys, y = byId('y').keys;
    expect(kfUi.multi.size).toBeGreaterThan(0);
    for (const k of kfUi.multi) { expect(x.includes(k)).toBe(true); expect(y.includes(k)).toBe(false); }
    expect([...kfUi.multi].every((k) => k[0] >= 64 && k[0] <= 120)).toBe(true);
    // (Y is written while EXPAND hides it: the log line names it, as the range operations do — fix V3)
    expect(msgs().at(-1)).toMatch(/^repeated bars 5–12 on CHORUS 2, CHORUS 3 \(2 placements · 2 lanes · \d+ keys\) — also written, hidden: Y \(LINK keeps a vector whole\)$/);
  });

  it('a plan that plays the same takes no step, and says so', () => {
    const a = byId('a');
    const plan = { writes: [{ id: 'a', base: a.keys, keys: copy(a.keys), written: [] }], placements: [], spans: [], keysWritten: 0, redrawn: 0, edgeError: 0, dropped: 0, left: null, skipped: [] };
    const depth = undoDepth();
    expect(applyMovePlan('test', plan, 'test log', true)).toBe(0);
    expect(undoDepth()).toBe(depth);
    expect(msgs().at(-1)).toBe('nothing changed — test: the lanes already play that there');
  });

  it('an MCP write, or an undo, between the plan and APPLY: the stale plan skips what changed; APPLY re-plans on the live lanes', () => {
    chorusRange();
    const ctx = ok(moveContext({ kind: 'range' }));
    const stale = ok(planMove('repeat', ctx, prefs(), defaultRepeatChoice(ctx)));
    // an MCP set_keyframes: lane A gets a new keys array, with a key of its own at 140
    const a = byId('a');
    a.keys = [...a.keys.slice(0, -1), [140, 0.9, 'linear'], a.keys.at(-1)!];
    expect(applyMovePlan(stale.label, stale.plan, stale.log, false)).toBe(3);
    expect(msgs().some((m) => m === '1 lane changed since the plan — nothing written there: A')).toBe(true);
    expect(byId('a').keys.some((k) => k[0] === 140)).toBe(true);
    expect(sampleKeys(byId('a').keys, 70, false)).toBe(sampleKeys(A0, 70, false));
    // the body's APPLY plans again from what the lanes hold now: A is written, its own key at 140 kept
    expect(ok(applyMove('repeat', { kind: 'range' }, prefs(), defaultRepeatChoice(ctx)))).toEqual({ changed: 1 });
    expect(sampleKeys(byId('a').keys, 70, false)).toBeCloseTo(sampleKeys(A0, 22, false), 12);
    expect(byId('a').keys.some((k) => k[0] === 140)).toBe(true);
    // an unrelated edit undone between plan and APPLY: undo swaps in copies of every lane — the whole plan is stale
    load();
    chorusRange();
    const c2 = ok(moveContext({ kind: 'range' }));
    const p2 = ok(planMove('repeat', c2, prefs(), defaultRepeatChoice(c2)));
    writeLanes('an edit', [{ id: 'b', base: byId('b').keys, keys: lin([[0, 0.5], [160, 0.5]]) }]);
    undo();
    const depth = undoDepth();
    expect(applyMovePlan(p2.label, p2.plan, p2.log, false)).toBe(0);
    expect(undoDepth()).toBe(depth);
    expect(ok(applyMove('repeat', { kind: 'range' }, prefs(), defaultRepeatChoice(c2))).changed).toBe(4);
    expect(undoDepth()).toBe(depth + 1);
  });

  it('a move waits for a gesture the pointer holds (a key drag): nothing written, no step, the edit keys\' line', () => {
    chorusRange();
    const a = byId('a');
    kfUi.drag = { tr: a, key: a.keys[1] } as unknown as typeof kfUi.drag;
    const depth = undoDepth();
    const keys = E.kfTracks.map((t) => t.keys);
    try {
      expect(applyMove('repeat', { kind: 'range' }, prefs())).toEqual({ refused: 'repeat: not while the pointer holds a gesture — let go first' });
      expect(freezeNow({ kind: 'range' })).toBe(0);
      expect(msgs().at(-1)).toBe('freeze: not while the pointer holds a gesture — let go first');
      expect(undoDepth()).toBe(depth);
      expect(E.kfTracks.map((t) => t.keys)).toEqual(keys);
    } finally { kfUi.drag = null; }
    expect(freezeNow({ kind: 'range' })).toBe(4);
  });

  it('FREEZE acts at once: ONE step \'freeze\', each lane holding its own first value over the range, the range kept', () => {
    chorusRange();
    const depth = undoDepth();
    expect(freezeNow({ kind: 'range' })).toBe(4);
    expect(undoDepth()).toBe(depth + 1);
    expect(msgs().at(-1)).toBe('frozen · 4 lanes · CHORUS · bars 5–12');
    for (let x = 16.5; x < 48; x += 1.5) expect(sampleKeys(byId('a').keys, x, false)).toBe(0.2);
    expect(activeKfRange()).not.toBeNull();
    undo();
    expect(logEntries().some((e) => e.msg.startsWith('undo · freeze'))).toBe(true);
    kfUi.range = null;
    expect(freezeNow({ kind: 'range' })).toBe(0);
    expect(msgs().at(-1)).toBe('freeze — no range in KEYFRAMES — double-click a section in the band');
  });

  it('every move names in its log line the lanes it wrote that EXPAND hides, as the range operations do (fix V3)', () => {
    const HIDDEN = ' — also written, hidden: Y (LINK keeps a vector whole)';
    E.kfSolo = 'x';
    chorusRange();
    expect(ok(moveContext({ kind: 'range' })).lanes.map((l) => l.id)).toEqual(['x', 'y']);
    expect(freezeNow({ kind: 'range' })).toBe(2);
    expect(msgs().at(-1)).toBe(`frozen · 2 lanes · CHORUS · bars 5–12${HIDDEN}`);
    undo();
    chorusRange();
    expect(ok(applyMove('repeat', { kind: 'range' }, prefs()))).toEqual({ changed: 2 });
    expect(msgs().at(-1)).toMatch(/^repeated CHORUS · bars 5–12 on CHORUS 2, CHORUS 3 \(2 placements · 2 lanes · \d+ keys\) — also written, hidden: Y \(LINK keeps a vector whole\)$/);
    undo();
    chorusRange();
    const ctx = ok(moveContext({ kind: 'range' }));
    expect(ok(planMove('loop', ctx, prefs({ loopUntil: 'times', loopTimes: 1 }))).log).toBe(`looped (cycle) CHORUS · bars 5–12 once more · 1 copy · 2 lanes${HIDDEN}`);
    expect(ok(planMove('stutter', ctx, prefs())).log).toBe(`stutter · the last 1/8 ×4 · 2 lanes${HIDDEN}`);
    // a CHASE across the components of POS with X expanded writes Y, which is hidden for another reason
    kfUi.range = null;
    expect(ok(planMove('chase', ok(moveContext({ kind: 'parameter', groupId: 'g' })), prefs())).log).toBe('chase · X → 1 lane · step 1/4 beat (delay 0.25 beat) — also written, hidden: Y (a CHASE across the components of POS)');
    // with every lane shown there is nothing to name
    E.kfSolo = null;
    chorusRange();
    expect(ok(planMove('stutter', ok(moveContext({ kind: 'range' })), prefs())).log).toBe('stutter · the last 1/8 ×4 · 4 lanes');
  });
});

describe('the log lines and refusals of LOOP, STUTTER and CHASE', () => {
  beforeEach(() => load([lane('a', copy(A0)), lane('b', copy(B0)), lane('c', copy(C0))], []));

  it('LOOP (ping-pong) of bars 7–8 to the end of CHORUS; a phrase past its section\'s end is refused, with the way out', () => {
    selectOn('a', 24, 32);
    const r = applyMove('loop', { kind: 'selection' }, prefs({ loopMode: 'pingpong', loopUntil: 'section' }));
    expect(r).toEqual({ changed: 1 });
    expect(msgs().at(-1)).toBe('looped (ping-pong) bars 7–8 to the end of CHORUS · 2 copies · 1 lane');
    expect(msgs().some((m) => m.startsWith('undo')) || undoDepth() > 0).toBe(true);
    for (let x = 32.25; x < 40; x += 0.25) expect(sampleKeys(byId('a').keys, x, false)).toBeCloseTo(sampleKeys(A0, 64 - x, false), 12);
    selectOn('a', 40, 64);
    const ctx = ok(moveContext({ kind: 'selection' }));
    expect(planMove('loop', ctx, prefs({ loopUntil: 'section' }))).toEqual({ refused: 'the phrase runs past the end of CHORUS — pick SONG END or N TIMES' });
    expect(ok(planMove('loop', ctx, prefs({ loopUntil: 'times', loopTimes: 2 }))).log).toMatch(/^looped \(cycle\) bars 11–16 2 times more · 2 copies · 1 lane/);
    expect(ok(planMove('loop', ctx, prefs({ loopUntil: 'song' }))).label).toBe('loop · cycle');
    selectOn('a', 40, 48);
    expect(planMove('loop', ok(moveContext({ kind: 'selection' })), prefs({ loopUntil: 'section' }))).toEqual({ refused: 'the phrase ends where CHORUS does — nothing to loop into: pick SONG END or N TIMES' });
  });

  it('STUTTER: \'stutter ×4\', its log line; too long a stutter is refused', () => {
    selectOn('a', 24, 32);
    const depth = undoDepth();
    expect(applyMove('stutter', { kind: 'selection' }, prefs())).toEqual({ changed: 1 });
    expect(undoDepth()).toBe(depth + 1);
    expect(msgs().at(-1)).toBe('stutter · the last 1/8 ×4 · 1 lane');
    undo();
    expect(logEntries().some((e) => e.msg.startsWith('undo · stutter ×4'))).toBe(true);
    selectOn('a', 24, 24.5);
    // (two keys half a beat apart would be no key selection: a lane with one there)
    byId('a').keys.splice(3, 0, [24.5, 0.8, 'linear']);
    selectOn('a', 24, 24.5);
    expect(planMove('stutter', ok(moveContext({ kind: 'selection' })), prefs({ stutterSlice: 0.25, stutterTimes: 8 }))).toEqual({ refused: 'the stutter (8 × 1/4 beat = 2 beats) is longer than the 0.5 beat phrase — fewer times or a shorter slice' });
  });

  it('CHASE: the first selected lane is the source, the others delayed a step each — \'chase ×2\', its log line; one unit is refused', () => {
    selectOn('a', 16, 48);
    addOn('b', 16, 48);
    addOn('c', 16, 48);
    const ctx = ok(moveContext({ kind: 'selection' }));
    const m = ok(planMove('chase', ctx, prefs({ chaseStep: 0.25 })));
    expect(m.label).toBe('chase ×2');
    expect(m.log).toBe('chase · A → 2 lanes · step 1/4 beat (delays 0.25–0.5 beat)');
    expect(applyMovePlan(m.label, m.plan, m.log, ctx.selectResult)).toBe(2);
    for (let x = 16.5; x < 48; x += 0.5) {
      expect(sampleKeys(byId('b').keys, x + 0.25, false)).toBeCloseTo(sampleKeys(A0, x, false), 12);
      expect(sampleKeys(byId('c').keys, x + 0.5, false)).toBeCloseTo(sampleKeys(A0, x, false), 12);
    }
    expect(byId('a').keys).toEqual(A0);
    selectOn('a', 16, 48);
    expect(planMove('chase', ok(moveContext({ kind: 'selection' })), prefs())).toEqual({ refused: 'CHASE needs keys on two lanes or more (a LINKed parameter is one) — select keys on the lanes to chase' });
  });

  it('CHASE from a selection chases the span of the source unit alone — a target selected further keeps its own keys past it (fix V1)', () => {
    selectOn('a', 16, 32);
    addOn('b', 16, 48);
    const ctx = ok(moveContext({ kind: 'selection' }));
    expect(ctx.span).toEqual({ from: 16, to: 48 });                              // (the whole selection: what REPEAT and LOOP take)
    const m = ok(planMove('chase', ctx, prefs({ chaseStep: 0.25 })));
    expect(m.plan.placements.map((p) => [p.from, p.to])).toEqual([[16.25, 32.25]]);
    expect(m.plan.spans).toEqual([{ from: 16.25, to: 32.25 }]);
    expect(m.log).toBe('chase · A → 1 lane · step 1/4 beat (delay 0.25 beat)');
    expect(applyMovePlan(m.label, m.plan, m.log, ctx.selectResult)).toBe(1);
    const b = byId('b').keys;
    for (let x = 16.5; x < 32; x += 0.5) expect(sampleKeys(b, x + 0.25, false)).toBeCloseTo(sampleKeys(A0, x, false), 12);
    // A past 32 was never selected: B there plays its own keys (0.9 on 36, 0.1 on 44), not A a quarter beat before
    expect(sampleKeys(b, 36, false)).toBeCloseTo(0.9, 12);
    expect(sampleKeys(b, 44, false)).toBeCloseTo(0.1, 12);
    for (let x = 32.5; x <= 160; x += 0.5) expect(Math.abs(sampleKeys(b, x, false) - sampleKeys(B0, x, false)), `B at ${x}`).toBeLessThanOrEqual(1e-12);
    // the source is the unit of the first selected lane in the rows: B selected first, A still leads — its phrase 16–32
    load([lane('a', copy(A0)), lane('b', copy(B0)), lane('c', copy(C0))], []);
    selectOn('b', 16, 48);
    addOn('a', 16, 32);
    expect(ok(planMove('chase', ok(moveContext({ kind: 'selection' })), prefs({ chaseStep: 0.25 }))).plan.spans).toEqual([{ from: 16.25, to: 32.25 }]);
  });

  it('CHASE says its step as the log says beats: 1/4 beat, 1 beat, 2 beats, 0.333 beat (fix V4)', () => {
    selectOn('a', 16, 48);
    addOn('b', 16, 48);
    const ctx = ok(moveContext({ kind: 'selection' }));
    const log = (chaseStep: number) => ok(planMove('chase', ctx, prefs({ chaseStep }))).log;
    expect(log(0.25)).toBe('chase · A → 1 lane · step 1/4 beat (delay 0.25 beat)');
    expect(log(1)).toBe('chase · A → 1 lane · step 1 beat (delay 1 beat)');
    expect(log(2)).toBe('chase · A → 1 lane · step 2 beats (delay 2 beats)');
    expect(log(0.333)).toBe('chase · A → 1 lane · step 0.333 beat (delay 0.333 beat)');
  });
});

describe('planCost: the native keys LightAct would get, on bound lanes only', () => {
  const row = (id: string, sourceTrackId: string): LaBindingRow => ({ id, sourceTrackId, variableId: 1001, curveId: 1002, variableName: 'Opacity', layerId: 100 });
  const preset = (rows: LaBindingRow[]): LightActExportPreset => ({ ...newPreset('C:/Show/Show.la', 'lp1'), destination: { groupId: 1, timelineId: 10, trackId: 12, layerId: 100 }, errorTarget: 2e-4, rows });

  function planned(): { ctx: MoveContext; m: MovePlanned; choice: RepeatChoice } {
    chorusRange();
    const ctx = ok(moveContext({ kind: 'range' }));
    const choice = defaultRepeatChoice(ctx);
    return { ctx, m: ok(planMove('repeat', ctx, prefs(), choice)), choice };
  }

  it('no lane bound: no estimate', () => {
    load();
    expect(planCost(planned().m.plan)).toBeNull();
  });

  it('a lane a saved preset binds: its estimate after the move, at the row\'s error target — the densest bound lane, and the most keys any lane holds', () => {
    load();
    songDataFor(songId).lightactPresets = [preset([row('r1', 'a')])];
    const { m } = planned();
    const cost = planCost(m.plan)!;
    const a = m.plan.writes.find((w) => w.id === 'a')!;
    const want = estimateNativeKeys({ ...byId('a'), keys: a.keys }, E.A!, [], { errorTarget: 2e-4 });
    expect(cost).toEqual({ lane: 'A', native: want, level: 'ok', sourceKeys: Math.max(...m.plan.writes.map((w) => w.keys.length)) });
  });
});
