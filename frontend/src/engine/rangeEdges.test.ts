/**
 * 0.25.0 review — the edges of the range operations (engine/keyframes.ts over kfGen/span.ts): a paste, CLEAR, CUT,
 * MOVE or FREEZE never changes a lane OUTSIDE the range beyond the 1e-4 its re-drawn eases keep (a short steep ease cut
 * 0.1 beat or more in was widened onto its key, and the write took the part outside with it — on every LINKed sibling
 * too); a fill starts each LINKed component on its own edge (a sibling's cut unit started it before its own jump, and
 * HOLD held the section before); a component with no key in a REPEAT copy keeps its own jump at the seam; a copied key
 * before beat 0 goes on 0; a tail past a lane's last key says how it leaves; the clip's own re-draw is in the LOG; and a
 * KEY-dialog / footer CUT copies under SNAP as Ctrl-X does.
 */
import { describe, expect, it } from 'vitest';
import { clearRange, copyKeys, copyRange, cutKeys, cutRange, moveRange, pasteRangeInto, visibleRangeLanes, type RangeSpan } from './keyframes';
import { clearHistory, undo, undoDepth } from './notes';
import { allSongData, E, setActiveSong, songDataFor, type KfPoint, type KfTrack, type ParameterGroup } from './state';
import { sampleKeys } from './parameterEvaluation';
import { sectionSpans } from './kfGen/anchors';
import { writeSpan } from './kfGen/span';
import { CUT_UNIT_BEATS } from './kfGen/util';
import { freezePlan, type MoveLane } from './kfGen/moves';
import { kfUi, setKfRange } from './drawKf';
import { freezeNow } from './kfMoves';
import type { Analysis, Section } from './analysis';
import { useApp } from '@/store/app';
import { clearLog, logEntries } from '@/log/log';

/** A section by its beats (120 BPM: a beat is half a second). */
const sec = (name: string, startBeat: number, endBeat: number): Section => ({ name, start: startBeat * 0.5, end: endBeat * 0.5, e: 0.5, color: '#fff' });
function analysis(sections: Section[]): Analysis {
  const f = new Float32Array(10).fill(0.5);
  return { dur: 60, sr: 44100, bpm: 120, beatDur: 0.5, totalBeats: 120, beats: [0], downbeats: [0],
    C: { full: f, low: f, bass: f, mid: f, high: f, pitch: f, energy: f, brightness: f, vocal: f, density: f },
    flux: f, wpk: f, pitchData: f, events: { KICK: [], SNARE: [], HAT: [] }, allEvents: [], bassNotes: [], sections } as Analysis;
}
const ON_BARS = [sec('INTRO', 0, 16), sec('CHORUS', 16, 32), sec('VERSE', 32, 48), sec('CHORUS 3', 48, 64), sec('OUTRO', 64, 120)];
const CHORUS_R: RangeSpan = { from: 16, to: 32, label: 'CHORUS', section: true };
const lane = (id: string, keys: KfPoint[]): KfTrack => ({ id, name: id.toUpperCase(), addr: '', color: '#fff', smooth: false, keys });
const lin = (ks: [number, number][]): KfPoint[] => ks.map(([b, v], i): KfPoint => (i < ks.length - 1 ? [b, v, 'linear'] : [b, v]));
const copy = (ks: readonly KfPoint[]) => ks.map((k) => [...k] as KfPoint);
const group = (ids: string[]): ParameterGroup => ({
  id: 'g', label: 'POS', kind: 'vec2', linkKeyEdits: true,
  components: ids.map((id, i) => ({ id: `c${i}`, label: 'XY'[i], scalarTrackId: id, units: '', authoredRange: [0, 1] as [number, number], constantValue: 0 })),
});
function load(A: Analysis, tracks: KfTrack[], groups: ParameterGroup[] = []) {
  clearHistory(); clearLog(); allSongData().clear(); useApp.setState({ songs: [] });
  const d = songDataFor('re'); d.analysis = A; d.kfTracks = tracks; d.paramGroups = groups;
  setActiveSong('re'); E.kfSolo = null; kfUi.multi = new Set(); kfUi.keySel = null;
}
const byId = (id: string) => E.kfTracks.find((t) => t.id === id)!;
const msgs = () => logEntries().filter((e) => e.src === 'keyframes').map((e) => e.msg);
/** The worst change of a lane at every 1e-3 beat of [0, 120] outside [from, to]. */
function outsideOff(before: readonly KfPoint[], after: readonly KfPoint[], from: number, to: number): { d: number; at: number } {
  let d = 0, at = -1;
  for (let i = 0; i <= 120000; i++) {
    const x = i / 1000;
    if (x >= from && x <= to) continue;
    const e = Math.abs(sampleKeys(after as KfPoint[], x, false) - sampleKeys(before as KfPoint[], x, false));
    if (e > d) { d = e; at = x; }
  }
  return { d, at };
}

describe('a range write never changes the lane outside it beyond the 1e-4 of a re-drawn ease', () => {
  it('SNAP off (G): CHORUS pasted into CHORUS 2, whose own start is 0.4 beat into a dimmer hit — the hit before it plays on (it was flattened, 0.388 off at 54.212)', () => {
    const A = analysis([sec('INTRO', 0, 16), sec('CHORUS', 16.4, 32.4), sec('VERSE', 32.4, 54.4), sec('CHORUS 2', 54.4, 70.4), sec('OUTRO', 70.4, 120)]);
    const dim: KfPoint[] = [];
    for (let b = 0; b < 100; b++) dim.push([b, 1, 'easeout'], [b + 0.5, b % 4 === 0 ? 0.2 : 0, 'linear']);
    dim.push([100, 0]);
    load(A, [lane('dim', copy(dim))]);
    useApp.setState({ kfSnap: false });
    const spans = sectionSpans(A, false);
    const ch = spans.find((s) => s.name === 'CHORUS')!, ch2 = spans.find((s) => s.name === 'CHORUS 2')!;
    expect([ch2.from, ch2.to]).toEqual([54.4, 70.4]);
    copyRange({ from: ch.from, to: ch.to, label: 'CHORUS', section: true }, visibleRangeLanes(), false);
    const d0 = undoDepth();
    const r = pasteRangeInto({ from: ch2.from, to: ch2.to, label: 'CHORUS 2', section: true }, 'once', visibleRangeLanes(), undefined, false);
    expect(r.lanes).toBe(1);
    expect(undoDepth()).toBe(d0 + 1);
    const now = byId('dim').keys;
    expect(now.some((k) => k[0] === 54 && k[1] === 1 && k[2] === 'linear'), 'the hit at 54 is no straight line').toBe(false);
    const off = outsideOff(dim, now, ch2.from, ch2.to);
    expect(off.d, `outside CHORUS 2, worst at ${off.at}`).toBeLessThanOrEqual(1e-4);
    // (0.25.0 final review: fitSlice misses 1e-4 on the hit's 54–54.4, and no finer lattice is tried outside a write —
    // the lane keeps the hit whole, bit for bit, and the paste starts on its key, 54.5; the end cuts an ease-out's
    // tail, exact within 1e-12)
    for (let i = 0; i < 54400; i++) expect(Object.is(sampleKeys(now, i / 1000, false), sampleKeys(dim, i / 1000, false)), `at ${i / 1000}`).toBe(true);
    expect(off.d).toBeLessThan(1e-12);
    // (the clip's own end, 32.4, cuts the head of an ease-out: re-drawn inside the copied content, its bound stated)
    expect(msgs().at(-1)).toMatch(/^range CHORUS pasted into CHORUS 2 · 1 lane · \d+ keys \(1 eased edge kept as the lane plays it — too steep to re-draw within 1e-4, the edge moves onto that ease's own key\) · eases cut at the clip's edges re-drawn within \d\.\de-\d$/);
  });

  it('a LINKed XY: Y falls across the paste\'s start on a bend:0.9 — X\'s STEPPED strobe before it keeps every key (they were deleted, X 0 at 59.51 where it played 1)', () => {
    const A = analysis(ON_BARS);
    const X: KfPoint[] = [[0, 0, 'linear'], [59, 0, 'stepped'], [59.063, 1, 'stepped'], [59.125, 0, 'stepped'], [59.5, 1, 'stepped'], [59.563, 0, 'stepped'], [59.625, 1, 'stepped'], [59.688, 0, 'stepped'], [60, 0.5, 'linear'], [80, 0.5]];
    const Y: KfPoint[] = [[0, 0.5, 'linear'], [59.5, 0.9, 'bend:0.9'], [60, 0.1, 'linear'], [80, 0.3]];
    load(A, [lane('x', copy(X)), lane('y', copy(Y))], [group(['x', 'y'])]);
    const x0 = byId('x').keys;
    copyRange({ from: 16, to: 20, label: 'bar 5', section: false }, visibleRangeLanes(), true);
    const span: RangeSpan = { from: 59.817, to: 63.817, label: 'bars 15–16', section: false };
    expect(pasteRangeInto(span, 'once', visibleRangeLanes(), undefined, true).lanes).toBe(2);
    const x = byId('x').keys;
    for (const k of x0) if (k[0] < 59.817) expect(x, `X keeps its ${k[0]}`).toContain(k);
    for (let i = 0; i < 59817; i++) expect(Object.is(sampleKeys(x, i / 1000, false), sampleKeys(X, i / 1000, false)), `X at ${i / 1000}`).toBe(true);
    expect(outsideOff(Y, byId('y').keys, 59.817, 120).d).toBeLessThanOrEqual(1e-4);
  });

  it('a paste whose start cuts a quarter-beat ease too steep to re-draw within 1e-4: the lane keeps the ease whole, the paste starts on its key, and the LOG says so', () => {
    const L: KfPoint[] = [[0, 0.5, 'linear'], [50, 0, 'easeout'], [50.25, 1, 'linear'], [80, 0.4]];
    const src: KfPoint[] = lin([[0, 0.2], [16, 0.3], [32, 0.7], [120, 0.2]]);
    // the edge the kernel keeps (as spanEdges.test finds it)
    const e = [50.1, 50.11, 50.12, 50.13, 50.14, 50.15].find((x) => writeSpan({ keys: L, smooth: false }, [[x, 0.9, 'linear'], [60, 0.9]], x, 60, 120).kept)!;
    expect(e).toBeDefined();
    load(analysis(ON_BARS), [lane('l', copy(L)), lane('s', copy(src))]);
    copyRange(CHORUS_R, [byId('s')], false);
    clearLog();
    expect(pasteRangeInto({ from: e, to: e + 8, label: 'bars 13–14', section: false }, 'once', [byId('l')], byId('l'), false).lanes).toBe(1);
    const l = byId('l').keys;
    for (let i = 0; i < 50250; i++) expect(Object.is(sampleKeys(l, i / 1000, false), sampleKeys(L, i / 1000, false)), `at ${i / 1000}`).toBe(true);
    expect(l.filter((k) => k[0] === 50.25)).toHaveLength(2);
    expect(msgs().at(-1)).toMatch(/\(1 eased edge kept as the lane plays it — too steep to re-draw within 1e-4, the edge moves onto that ease's own key\)/);
    expect(clearRange({ from: e, to: e + 8, label: 'bars 13–14', section: false }, [byId('l')], 'hold')).toBe(1);
    expect(msgs().at(-1)).toMatch(/^range cleared \(HOLD\) · bars 13–14 · 1 lane \(1 eased edge kept as the lane plays it/);
  });

  it('CLEAR HOLD and FREEZE from 0.105 beat into an ease-out hit hold the value leaving 81.105 (0.4295), not the hit\'s peak (0.719); outside within 1e-4', () => {
    const A = analysis(ON_BARS);
    const L: KfPoint[] = [[0, 0.2, 'linear'], [81, 0.719, 'easeout'], [81.5, 0.148, 'linear'], [90, 0.3, 'linear'], [100, 0.2]];
    load(A, [lane('l', copy(L))]);
    const span: RangeSpan = { from: 81.105, to: 87.791, label: 'bars 21–22', section: false };
    expect(clearRange(span, visibleRangeLanes(), 'hold')).toBe(1);
    const held = sampleKeys(L, 81.105, false);
    expect(held).toBeCloseTo(0.4295, 4);
    const l = byId('l').keys;
    expect(sampleKeys(l, 84, false)).toBe(held);
    expect(outsideOff(L, l, 81.105, 87.791).d).toBeLessThanOrEqual(1e-4);
    const plan = freezePlan([{ id: 'l', name: 'L', lane: { keys: L, smooth: false, constant: 0 }, unit: 'l' }], { from: 81.105, to: 87.791 }, 120);
    if ('refused' in plan) throw new Error(plan.refused);
    expect(sampleKeys(plan.writes[0].keys, 84, false)).toBe(held);
    expect(outsideOff(L, plan.writes[0].keys, 81.105, 87.791).d).toBeLessThanOrEqual(1e-4);
  });
});

describe('a fill starts each LINKed component on its own edge', () => {
  // X cuts into CHORUS 3.99 → 4 (15.999 arriving); Y jumps into it its own way — a STEPPED key, a 16 / 16.001 cut, a key-on-key cut
  const A = analysis(ON_BARS);
  const X: KfPoint[] = [[0, 0.1, 'linear'], [8, 0.2, 'linear'], [15.999, 0.2, 'linear'], [16, 0.9, 'linear'], [24, 0.5, 'linear'], [32, 0.3, 'linear'], [40, 0.4]];
  const YS: [string, KfPoint[]][] = [
    ['STEPPED', [[0, 0.3, 'linear'], [8, 0.3, 'stepped'], [16, 0.8, 'linear'], [24, 0.6, 'linear'], [32, 0.2, 'linear'], [40, 0.1]]],
    ['16 / 16.001', [[0, 0.3, 'linear'], [8, 0.3, 'linear'], [16, 0.3, 'linear'], [16.001, 0.8, 'linear'], [24, 0.6, 'linear'], [32, 0.2, 'linear'], [40, 0.1]]],
    ['key-on-key', [[0, 0.3, 'linear'], [8, 0.3, 'linear'], [16, 0.3, 'linear'], [16, 0.8, 'linear'], [24, 0.6, 'linear'], [32, 0.2, 'linear'], [40, 0.1]]],
  ];
  const CH: RangeSpan = { from: 16, to: 32, label: 'CHORUS', section: true };
  const around = (ks: readonly KfPoint[]) => ks.filter((k) => k[0] >= 15 && k[0] <= 17).map((k) => [k[0], k[1]]);

  for (const [name, Y] of YS) {
    it(`Y's ${name} jump into CHORUS: CLEAR HOLD / LINE, Ctrl-X, MOVE's source and FREEZE keep it and hold Y's own 0.8 — LINK on as off`, () => {
      const run = (linked: boolean) => {
        const mk = () => load(A, [lane('x', copy(X)), lane('y', copy(Y))], linked ? [group(['x', 'y'])] : []);
        const out: Record<string, { y20: number; y165: number; around: number[][] }> = {};
        const note = (what: string) => { const y = byId('y').keys; out[what] = { y20: sampleKeys(y, 20, false), y165: sampleKeys(y, 16.5, false), around: around(y) }; };
        mk(); clearRange(CH, visibleRangeLanes(), 'hold'); note('hold');
        mk(); clearRange(CH, visibleRangeLanes(), 'line'); note('line');
        mk(); cutRange(CH, visibleRangeLanes(), true); note('cut');
        mk(); moveRange(CH, visibleRangeLanes(), { at: 80 }, 'move', 'hold', true); note('move');
        mk(); setKfRange({ from: 16, to: 32, label: 'CHORUS', source: 'section' }); expect(freezeNow({ kind: 'range' })).toBe(2); note('freeze');
        const ml = (id: string, keys: KfPoint[]): MoveLane => ({ id, name: id.toUpperCase(), lane: { keys, smooth: false, constant: 0 }, unit: linked ? 'g' : id });
        const plan = freezePlan([ml('x', X), ml('y', Y)], { from: 16, to: 32 }, 120);
        if ('refused' in plan) throw new Error(plan.refused);
        const fy = plan.writes.find((w) => w.id === 'y')!.keys;
        out.freezePlan = { y20: sampleKeys(fy, 20, false), y165: sampleKeys(fy, 16.5, false), around: around(fy) };
        return out;
      };
      const on = run(true), off = run(false);
      expect(on).toEqual(off);
      for (const what of ['hold', 'move', 'freeze', 'freezePlan']) {
        expect(on[what].y20, `${what}: Y holds its own first value`).toBe(0.8);
        expect(on[what].around.some((k) => k[0] === 15.999), `${what}: no key on X's 15.999`).toBe(false);
      }
      // Y's own jump stays: 0.3 arriving, 0.8 leaving, on its own beats
      for (const what of Object.keys(on)) expect(sampleKeys(Y, 15.99, false), what).toBe(0.3);
      expect(on.line.y165).toBeGreaterThan(0.75);
    });
  }
});

describe('the smaller review items', () => {
  it('REPEAT TO FILL: a LINKed component with no key in the last copy keeps its own jump at the seam — HUE plays its own 0.4 from 78, not a ramp from copy 1\'s 0.7', () => {
    const DIM = lin([[16, 0.2], [20, 0.8], [24, 0.3], [28, 0.9], [32, 0.1], [40, 0.5], [100, 0.5]]);
    const HUE = lin([[16, 0.1], [24, 0.6], [28, 0.2], [30, 0.3], [32, 0.7], [40, 0.1], [50, 0.9], [54, 0.1], [58, 0.9], [66, 0.4], [100, 0.4]]);
    load(analysis(ON_BARS), [lane('dim', copy(DIM)), lane('hue', copy(HUE))], [group(['dim', 'hue'])]);
    E.A!.tempoMap = [{ start: 0, bpm: 120 }, { start: 29, bpm: 120, anchor: 29 }];
    copyKeys([...byId('dim').keys.filter((k) => k[0] >= 16 && k[0] <= 32), ...byId('hue').keys.filter((k) => k[0] >= 30 && k[0] <= 32)]);
    expect(pasteRangeInto({ from: 48, to: 80, label: 'bars 13–20', section: false }, 'repeat', visibleRangeLanes(), undefined, true).lanes).toBe(2);
    const h = byId('hue').keys;
    expect(h.filter((k) => k[0] >= 76 && k[0] <= 80).map((k) => [k[0], k[1]])).toEqual([[76, 0.3], [78, 0.7], [78, 0.4], [80, 0.4]]);
    for (const x of [78.5, 79, 79.5]) expect(sampleKeys(h, x, false), `HUE at ${x}`).toBe(0.4);
  });

  it('PASTE ONCE into INTRO at beat 0: a copied arriving key that lands before 0 goes on 0 — the lane starts on 0.9 and ramps to 0.5 — and the LOG names it', () => {
    const S = lin([[0, 0.1], [15.999, 0.9], [16, 0.1], [20, 0.5], [24, 0.3], [28, 0.7], [32, 0.2], [48, 0.4], [64, 0.6], [80, 0.3]]);
    load(analysis(ON_BARS), [lane('s', copy(S))]);
    copyKeys(byId('s').keys.filter((k) => k[0] === 15.999 || (k[0] >= 20 && k[0] <= 32)));
    clearLog();
    expect(pasteRangeInto({ from: 0, to: 16, label: 'INTRO', section: true }, 'once', visibleRangeLanes(), undefined, false)).toEqual({ keys: 5, lanes: 1 });
    const s = byId('s').keys;
    expect(s[0]).toEqual([0, 0.9, 'linear']);
    expect(s.filter((k) => k[0] <= 16).map((k) => [k[0], k[1]])).toEqual([[0, 0.9], [4, 0.5], [8, 0.3], [12, 0.7], [16, 0.2], [16, 0.1]]);
    expect(sampleKeys(s, 2, false)).toBeCloseTo(0.7, 12);
    const line = msgs().at(-1)!;
    expect(line).toMatch(/^range 5 copied keys pasted into INTRO · 1 lane · 5 keys — S: its copied key before beat 0 goes on 0, the lane starting on its value/);
    expect(line).not.toMatch(/left out/);
  });

  it('REPEAT TO FILL past a lane\'s last key: every key the copies write says how it plays (the tails of copy 1 and 3 were mode-less mid-lane)', () => {
    const DIM = lin([[0, 0.5], [16, 0.2], [20, 0.8], [24, 0.3], [28, 0.9], [32, 0.1], [48, 0.5], [120, 0.5]]);
    const HUE = lin([[0, 0.3], [16, 0.1], [24, 0.6], [28, 0.2], [32, 0.7], [48, 0.1], [64, 0.4]]);
    load(analysis(ON_BARS), [lane('dim', copy(DIM)), lane('hue', copy(HUE))]);
    const own = new Set([...byId('dim').keys, ...byId('hue').keys]);
    copyKeys([...byId('dim').keys.filter((k) => k[0] >= 16 && k[0] <= 32), ...byId('hue').keys.filter((k) => k[0] >= 24 && k[0] <= 32)]);
    expect(pasteRangeInto({ from: 48, to: 112, label: 'bars 13–28', section: false }, 'repeat', visibleRangeLanes(), undefined, false).lanes).toBe(2);
    // (a lane's own keys are its own — HUE's last, 64, kept by reference as copy 0's end, keeps its raw mode)
    for (const id of ['dim', 'hue']) {
      const ks = byId(id).keys;
      ks.slice(0, -1).forEach((k, i) => { if (!own.has(k)) expect(typeof k[2], `${id} key ${i} at ${k[0]}`).toBe('string'); });
    }
    expect(byId('hue').keys.filter((k) => k[0] === 80 || k[0] === 96).every((k) => k[2] === 'linear')).toBe(true);
  });

  it('the clip\'s own re-draw is in the LOG where it misses 1e-4: copying a range that cuts a steep ease 0.07 beat from its key says how far its edge was re-drawn, and so does the paste', () => {
    const L: KfPoint[] = [[0, 0.1, 'linear'], [16.25, 0, 'smooth'], [16.5, 1, 'linear'], [30, 0.3, 'linear'], [80, 0.4]];
    load(analysis(ON_BARS), [lane('l', copy(L))]);
    clearLog();
    expect(copyRange({ from: 16.43, to: 32, label: 'bars 5–8', section: false }, visibleRangeLanes(), false)).toBe(1);
    const copied = msgs().at(-1)!;
    const m = /^range copied · bars 5–8 · 1 lane · \d+ keys · eases cut at the clip's edges re-drawn within (\d\.\de-\d)$/.exec(copied);
    expect(m, copied).not.toBeNull();
    expect(Number(m![1])).toBeGreaterThan(1e-4);
    pasteRangeInto({ from: 48.43, to: 64, label: 'bars 13–16', section: false }, 'once', visibleRangeLanes(), undefined, false);
    expect(msgs().at(-1)).toContain(` · eases cut at the clip's edges re-drawn within ${m![1]}`);
    // (a clip whose edges are re-drawn within 1e-4 says nothing more: it plays as its source did)
    load(analysis(ON_BARS), [lane('l', copy(L))]);
    copyRange({ from: 16, to: 32, label: 'CHORUS', section: true }, visibleRangeLanes(), false);
    expect(msgs().at(-1)).toMatch(/^range copied · CHORUS · 1 lane · \d+ keys$/);
  });

  it('CUT with SNAP (the KEY dialog, the footer) copies the phrase as Ctrl-X does: pasted into a section whose raw start is 0.4 beat off its bar, it lands on the bar', () => {
    // every section starts 0.4 beat after its bar line (FATHOM-like); SNAP draws them on the bar
    const A = analysis([sec('INTRO', 0, 16.4), sec('CHORUS', 16.4, 32.4), sec('VERSE', 32.4, 48.4), sec('CHORUS 2', 48.4, 64.4), sec('OUTRO', 64.4, 120)]);
    const P = lin([[0, 0.2], [16, 0.9], [20, 0.1], [24, 0.6], [28, 0.3], [32, 0.8], [40, 0.4], [80, 0.5]]);
    const ch2 = sectionSpans(A, true).find((s) => s.name === 'CHORUS 2')!;
    expect([ch2.from, ch2.to]).toEqual([48, 64]);
    const pasteOf = (how: 'copy' | 'cut') => {
      load(A, [lane('p', copy(P))]);
      const phrase = byId('p').keys.filter((k) => k[0] >= 16 && k[0] <= 28);
      if (how === 'copy') copyKeys(phrase, undefined, true); else cutKeys(phrase, true);
      pasteRangeInto({ from: ch2.from, to: ch2.to, label: 'CHORUS 2', section: true }, 'once', visibleRangeLanes(), undefined, true);
      return byId('p').keys.filter((k) => k[0] > 44 && k[0] < 66).map((k) => [k[0], k[1]]);
    };
    const copied = pasteOf('copy');
    expect(copied.filter((k) => k[1] === 0.9).map((k) => k[0])).toEqual([48]);
    expect(pasteOf('cut')).toEqual(copied);
    undo();
  });
});

describe('0.25.0 final review (L-SPAN): the range operations', () => {
  // the review's case (a): SNAP off, CHORUS 16.4–32.4 pasted into CHORUS 2 54.4–70.4 over a dimmer hit on every beat
  const A_OFF = analysis([sec('INTRO', 0, 16), sec('CHORUS', 16.4, 32.4), sec('VERSE', 32.4, 54.4), sec('CHORUS 2', 54.4, 70.4), sec('OUTRO', 70.4, 120)]);
  const hits = (): KfPoint[] => {
    const dim: KfPoint[] = [];
    for (let b = 0; b < 100; b++) dim.push([b, 1, 'easeout'], [b + 0.5, b % 4 === 0 ? 0.2 : 0, 'linear']);
    dim.push([100, 0]);
    return dim;
  };
  const HOLD_541: RangeSpan = { from: 54.1, to: 60, label: 'beats 54.1–60', section: false };
  // an ease-out a quarter beat long that no re-draw from 50.1 takes within 1e-4 (the lane keeps it whole)
  const L: KfPoint[] = [[0, 0.5, 'linear'], [50, 0, 'easeout'], [50.25, 1, 'linear'], [80, 0.4]];

  it('X1: case (a) leaves no keys under a cut unit apart outside CHORUS 2 (they read as cuts nobody drew), and a CLEAR HOLD from 54.1 then holds the value leaving 54.1 (0.512), as on the lane before the paste', () => {
    load(A_OFF, [lane('dim', hits())]);
    useApp.setState({ kfSnap: false });
    expect(clearRange(HOLD_541, visibleRangeLanes(), 'hold')).toBe(1);
    const before = sampleKeys(byId('dim').keys, 57, false);
    expect(before).toBeCloseTo(0.512, 3);
    load(A_OFF, [lane('dim', hits())]);
    useApp.setState({ kfSnap: false });
    const spans = sectionSpans(A_OFF, false);
    const ch = spans.find((s) => s.name === 'CHORUS')!, ch2 = spans.find((s) => s.name === 'CHORUS 2')!;
    copyRange({ from: ch.from, to: ch.to, label: 'CHORUS', section: true }, visibleRangeLanes(), false);
    expect(pasteRangeInto({ from: ch2.from, to: ch2.to, label: 'CHORUS 2', section: true }, 'once', visibleRangeLanes(), undefined, false).lanes).toBe(1);
    const now = byId('dim').keys;
    const close: string[] = [];
    for (let i = 0; i + 1 < now.length; i++) {
      const a = now[i], b = now[i + 1];
      if (!(b[0] < ch2.from || a[0] > ch2.to)) continue;
      if (b[0] - a[0] > 0 && b[0] - a[0] < CUT_UNIT_BEATS) close.push(`${a[0]} / ${b[0]}`);
    }
    expect(close, 'keys outside CHORUS 2 under a cut unit apart').toEqual([]);
    expect(clearRange(HOLD_541, visibleRangeLanes(), 'hold')).toBe(1);
    const after = sampleKeys(byId('dim').keys, 57, false);
    expect(after).toBeCloseTo(0.512, 3);
    expect(Math.abs(after - before)).toBeLessThanOrEqual(1e-4);
  });

  it('X2: an ease that holds the whole of a range leaves the lane as it was — no step, no sliver of the paste — and the LOG names it; CLEAR the same', () => {
    load(analysis(ON_BARS), [lane('l', copy(L)), lane('s', copy(lin([[0, 0.2], [16, 0.3], [32, 0.7], [120, 0.2]])))]);
    copyRange(CHORUS_R, [byId('s')], false);
    const l0 = byId('l').keys;
    for (const [a, b] of [[50.1, 50.2], [50.1, 50.255]]) {
      clearLog();
      const d0 = undoDepth();
      const span: RangeSpan = { from: a, to: b, label: 'bit', section: false };
      expect(pasteRangeInto(span, 'once', [byId('l')], byId('l'), false), `${a}–${b}`).toEqual({ keys: 0, lanes: 0 });
      expect(undoDepth()).toBe(d0);
      expect(byId('l').keys).toBe(l0);
      expect(msgs()).toEqual(['nothing pasted into bit — an ease holds the whole of bit on L — left as it was']);
    }
    clearLog();
    expect(clearRange({ from: 50.1, to: 50.2, label: 'bit', section: false }, [byId('l')], 'hold')).toBe(0);
    expect(byId('l').keys).toBe(l0);
    expect(msgs()).toEqual(['nothing cleared — an ease holds the whole of bit on L — left as it was']);
  });

  it('X3: a paste whose start is kept on an ease cuts the copied content on that ease\'s key — a steep ease there is re-drawn, and the LOG states the bound', () => {
    const S: KfPoint[] = [[0, 0.2, 'linear'], [16, 0.2, 'linear'], [16.05, 0, 'smooth'], [16.22, 1, 'linear'], [32, 0.5, 'linear'], [120, 0.2]];
    load(analysis(ON_BARS), [lane('l', copy(L)), lane('s', copy(S))]);
    copyRange({ from: 16, to: 32, label: 'CHORUS', section: false }, [byId('s')], false);
    clearLog();
    expect(pasteRangeInto({ from: 50.1, to: 66.1, label: 'bars 13–16', section: false }, 'once', [byId('l')], byId('l'), false).lanes).toBe(1);
    const l = byId('l').keys;
    let miss = 0;
    for (let i = 50251; i <= 50320; i++) miss = Math.max(miss, Math.abs(sampleKeys(l, i / 1000, false) - sampleKeys(S, i / 1000 - 34.1, false)));
    expect(miss).toBeGreaterThan(1e-3);
    const line = msgs().at(-1)!;
    expect(line).toMatch(/\(1 eased edge kept as the lane plays it/);
    const m = / · eases cut at the clip's edges re-drawn within (\d\.\de-\d)/.exec(line);
    expect(m, line).not.toBeNull();
    expect(Number(m![1])).toBeGreaterThanOrEqual(miss);
  });

  it('X4: MOVE whose source fill runs past the lane\'s last key: every key but the lane\'s last has a mode (the fill\'s tail was mode-less mid-lane)', () => {
    load(analysis(ON_BARS), [lane('l', lin([[0, 0.2], [16, 0.5], [36, 0.9], [40, 0.3]]))]);
    const d0 = undoDepth();
    expect(moveRange({ from: 32, to: 48, label: 'VERSE', section: true }, visibleRangeLanes(), { at: 64 }, 'move', 'hold', true)).not.toBeNull();
    expect(undoDepth()).toBe(d0 + 1);
    const ks = byId('l').keys;
    ks.slice(0, -1).forEach((k, i) => expect(typeof k[2], `key ${i} at ${k[0]}`).toBe('string'));
    expect(ks.filter((k) => k[0] === 48).map((k) => k.slice(0, 2))).toEqual([[48, sampleKeys(lin([[0, 0.2], [16, 0.5], [36, 0.9], [40, 0.3]]), 32, false)], [48, 0.3]]);
  });
});
