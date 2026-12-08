/**
 * 0.25.0 — RANGE ACROSS LANES, the engine side (engine/keyframes.ts): copy a range into a range clip, paste it ONCE
 * or REPEAT TO FILL into another span, CLEAR (LINE / HOLD), CUT, MOVE TO / COPY TO — each ONE undo step through
 * writeLanes, none when nothing plays differently, never a selection. A LINKed vector is never split, even when
 * EXPAND hides a component; a keyless component keeps its constant around a write. And the export: a chorus pasted
 * from another bakes to the same native curve.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import {
  clearRange, clipInfo, copyKeys, copyRange, cutRange, hasClipKeys, hasRangeClip, moveRange, pasteRangeInto, rangeClipInfo, rangeUnits, songEnd, spanLaneOf,
  visibleRangeLanes, writeLanes, type RangeSpan,
} from './keyframes';
import { clearHistory, pushUndo, redo, undo, undoDepth, undoTop } from './notes';
import { allSongData, E, setActiveSong, songDataFor, type KfPoint, type KfTrack, type ParameterGroup } from './state';
import { sampleKeys, EVALUATOR_VERSION, type EvalSnapshot } from './parameterEvaluation';
import { bakeLane, float32 } from './lightactBake';
import { downbeatsIn, sectionSpans } from './kfGen/anchors';
import { laneArriving, laneLeaving } from './kfGen/span';
import { r3 } from './kfGen/util';
import { kfUi } from './drawKf';
import type { Analysis, Section } from './analysis';
import { useApp } from '@/store/app';
import { clearLog, logEntries } from '@/log/log';

const sec = (name: string, start: number, end: number): Section => ({ name, start, end, e: 0.5, color: '#fff' });
/** 120 BPM, 60 s = 120 beats: INTRO 0–16, CHORUS 16–32, VERSE 32–48, CHORUS 3 48–64, OUTRO 64–120. */
function analysis(): Analysis {
  const f = new Float32Array(10).fill(0.5);
  return { dur: 60, sr: 44100, bpm: 120, beatDur: 0.5, totalBeats: 120, beats: [0], downbeats: [0],
    C: { full: f, low: f, bass: f, mid: f, high: f, pitch: f, energy: f, brightness: f, vocal: f, density: f },
    flux: f, wpk: f, pitchData: f, events: { KICK: [], SNARE: [], HAT: [] }, allEvents: [], bassNotes: [],
    sections: [sec('INTRO', 0, 8), sec('CHORUS', 8, 16), sec('VERSE', 16, 24), sec('CHORUS 3', 24, 32), sec('OUTRO', 32, 60)] } as Analysis;
}
const lane = (id: string, keys: KfPoint[], smooth = false): KfTrack => ({ id, name: id.toUpperCase(), addr: '', color: '#fff', smooth, keys });
const CHORUS: RangeSpan = { from: 16, to: 32, label: 'CHORUS', section: true };
const CHORUS3: RangeSpan = { from: 48, to: 64, label: 'CHORUS 3', section: true };
const byId = (id: string) => E.kfTracks.find((t) => t.id === id)!;
const msgs = () => logEntries().filter((e) => e.src === 'keyframes').map((e) => e.msg);

function load(tracks: KfTrack[], groups: ParameterGroup[] = []) {
  clearHistory();
  clearLog();
  allSongData().clear();
  useApp.setState({ songs: [] });
  const d = songDataFor('rc');
  d.analysis = analysis();
  d.kfTracks = tracks;
  d.paramGroups = groups;
  setActiveSong('rc');
  E.kfSolo = null;
  kfUi.multi = new Set(); kfUi.keySel = null;
}

const A0: KfPoint[] = [[0, 0.1, 'linear'], [16, 0.2, 'linear'], [18, 0.9, 'smooth'], [20, 0.3, 'easein'], [22.5, 0.7, 'bend:0.12345678'], [26, 0.2, 'stepped'], [28, 0.6, 'linear'], [32, 0.4, 'linear'], [40, 0.5, 'linear'], [48, 0.8, 'linear'], [56, 0.1, 'linear'], [64, 0.3, 'linear'], [80, 0.6]];
const B0: KfPoint[] = [[0, 0.5, 'linear'], [16, 0.5, 'linear'], [24, 1, 'linear'], [24.001, 0, 'linear'], [32, 0.5, 'linear'], [48, 0.2, 'linear'], [52, 0.9, 'linear'], [64, 0.2, 'linear'], [100, 0.2]];
const C0: KfPoint[] = [[0, 0, 'linear'], [16, 0.3, 'smooth'], [24, 0.8, 'smooth'], [32, 0.3, 'linear'], [48, 0.3, 'linear'], [64, 0.3]];
const copy = (ks: KfPoint[]) => ks.map((k) => [...k] as KfPoint);
/** Straight keys from [beat, value] pairs: every key 'linear' but the last. */
const lin = (ks: [number, number][]): KfPoint[] => ks.map(([b, v], i): KfPoint => (i < ks.length - 1 ? [b, v, 'linear'] : [b, v]));

describe('COPY a range, PASTE it into another section', () => {
  beforeEach(() => load([lane('a', copy(A0)), lane('b', copy(B0)), lane('c', copy(C0), true)]));

  it('CHORUS over 3 lanes into CHORUS 3: the keys inside are the source\'s, shifted; outside by reference; ONE step that undo and redo take back and forth; nothing selected', () => {
    const lanes = visibleRangeLanes();
    expect(lanes.map((t) => t.id)).toEqual(['a', 'b', 'c']);
    const depth = undoDepth();
    expect(copyRange(CHORUS, lanes, true)).toBe(3);
    expect(undoDepth()).toBe(depth);                                 // a copy takes no step
    expect(hasRangeClip() && hasClipKeys()).toBe(true);
    expect(rangeClipInfo()).toMatchObject({ lanes: 3, len: 16, label: 'CHORUS' });
    expect(clipInfo()).toEqual({ keys: rangeClipInfo()!.keys, tracks: 3 });
    const before = E.kfTracks.map((t) => t.keys.slice());
    const r = pasteRangeInto(CHORUS3, 'once', visibleRangeLanes(), undefined, true);
    expect(r.lanes).toBe(3);
    expect(undoDepth()).toBe(depth + 1);
    for (const [i, tr] of E.kfTracks.entries()) {
      // inside: the source's keys, 32 beats on (exact on keys); the lane leaves 48 as the source left 16
      const src = before[i].filter((k) => k[0] > 16 && k[0] < 32);
      const dst = tr.keys.filter((k) => k[0] > 48 && k[0] < 64);
      expect(dst.map((k) => [r3(k[0] - 32), k[1]]), tr.id).toEqual(src.map((k) => [k[0], k[1]]));
      const srcLane = { keys: before[i], smooth: tr.smooth };
      expect(laneLeaving({ keys: tr.keys, smooth: tr.smooth }, 48), tr.id).toBe(laneLeaving(srcLane, 16));
      // outside: the lane's own keys, by reference (the key on 64 is the tail)
      for (const k of before[i]) if (k[0] < 48 || k[0] >= 64) expect(tr.keys, `${tr.id} keeps ${k[0]}`).toContain(k);
      // and arriving at 48 it plays what it did: a cut there when the chorus starts elsewhere
      expect(laneArriving({ keys: tr.keys, smooth: tr.smooth }, 48), tr.id).toBe(laneArriving(srcLane, 48));
    }
    // the full-digit bend travelled as it was written
    expect(byId('a').keys.find((k) => k[0] === 54.5)![2]).toBe('bend:0.12345678');
    expect(kfUi.multi.size).toBe(0);
    expect(kfUi.keySel).toBeNull();
    const pasted = E.kfTracks.map((t) => JSON.stringify(t.keys));
    expect(undo()).toBe(true);
    expect(E.kfTracks.map((t) => t.keys)).toEqual(before);
    expect(redo()).toBe(true);
    expect(E.kfTracks.map((t) => JSON.stringify(t.keys))).toEqual(pasted);
    expect(logEntries().some((e) => e.msg.startsWith('undo · range paste · CHORUS 3'))).toBe(true);
  });

  it('a clip pasted back onto the keys it was read from (both edges on keys) takes no step', () => {
    copyRange(CHORUS, visibleRangeLanes(), true);
    const depth = undoDepth();
    expect(pasteRangeInto(CHORUS, 'once', visibleRangeLanes(), undefined, true)).toEqual({ keys: 0, lanes: 0 });
    expect(undoDepth()).toBe(depth);
    expect(msgs().at(-1)).toBe('nothing changed — CHORUS already plays CHORUS there');
  });

  it('inserted edge keys count as a change: a clip of 17–31 pasted back onto itself takes a step', () => {
    const lin = A0.map((k): KfPoint => (k[2] ? [k[0], k[1], 'linear'] : [k[0], k[1]]));
    load([lane('a', copy(lin))]);
    const span: RangeSpan = { from: 17, to: 31, label: 'bars 5–8', section: false };
    copyRange(span, visibleRangeLanes(), true);
    const depth = undoDepth();
    const r = pasteRangeInto(span, 'once', visibleRangeLanes(), undefined, true);
    expect(r.lanes).toBe(1);
    expect(undoDepth()).toBe(depth + 1);
    for (let x = 0; x <= 80; x += 0.25) expect(Math.abs(sampleKeys(byId('a').keys, x, false) - sampleKeys(lin, x, false))).toBeLessThan(1e-12);
  });

  it('REPEAT fills a longer span: one bar of CHORUS on every bar of CHORUS 3', () => {
    copyRange({ from: 16, to: 20, label: 'bar 5', section: false }, visibleRangeLanes(), true);
    const r = pasteRangeInto(CHORUS3, 'repeat', visibleRangeLanes(), undefined, true);
    expect(r.lanes).toBe(3);
    const a = byId('a').keys;
    for (let x = 48.01; x < 64; x += 0.37) expect(Math.abs(sampleKeys(a, x, false) - sampleKeys(A0, 16 + ((x - 48) % 4), false))).toBeLessThan(1e-9);
    expect(logEntries().some((e) => e.msg.startsWith('undo') === false && /repeated to fill CHORUS 3/.test(e.msg))).toBe(true);
  });

  it('a key clip pastes into a range at its musical span, SAME PLACE in a section', () => {
    load([lane('a', copy(A0))]);
    const tr = byId('a');
    // copy the keys 20, 22.5 and 26 of CHORUS: their span is 20–26, 4 beats into CHORUS
    copyKeys(tr.keys.filter((k) => k[0] >= 20 && k[0] <= 26));
    const r = pasteRangeInto(CHORUS3, 'once', visibleRangeLanes(), tr, true);
    expect(r).toEqual({ keys: 3, lanes: 1 });
    const a = byId('a').keys;
    // (the lane arrives at 52 on its own line, then the copy leaves it: a cut)
    expect(a.filter((k) => k[0] === 52).map((k) => k.slice(0, 3))).toEqual([[52, 0.45, 'linear'], [52, 0.3, 'easein']]);
    expect(a.find((k) => k[0] === 54.5)![2]).toBe('bend:0.123');     // (a key copy spells as 0.24 did)
    expect(a.some((k) => k[0] === 58 && k[1] === 0.2)).toBe(true);
  });
});

describe('REPEAT TO FILL where no copy fits', () => {
  const PAINT: RangeSpan = { from: 20, to: 20.5, label: 'bar 6 (paint)', section: false };
  const REFUSED = 'nothing pasted into bar 6 (paint) — the clip (CHORUS) is 16 beats, longer than the 0.5 beat there, and REPEAT TO FILL leaves a remainder under min(1 beat, a quarter of the clip) as it was (PASTE ONCE pastes its start)';

  it('a 16-beat clip into half a beat is refused with a LOG line: no undo step, the lane as it was (a smooth lane and a straight one)', () => {
    for (const first of ['smooth', 'linear']) {
      load([lane('a', [[0, 0.1, first], [40, 0.9, 'smooth'], [80, 0.2]])]);
      expect(copyRange(CHORUS, visibleRangeLanes(), true)).toBe(1);
      const keys = byId('a').keys;
      const before = JSON.stringify(keys);
      const depth = undoDepth();
      clearLog();
      expect(pasteRangeInto(PAINT, 'repeat', visibleRangeLanes(), undefined, true), first).toEqual({ keys: 0, lanes: 0 });
      expect(undoDepth(), first).toBe(depth);
      expect(byId('a').keys, first).toBe(keys);
      expect(JSON.stringify(byId('a').keys)).toBe(before);
      expect(msgs(), first).toEqual([REFUSED]);
    }
  });

  it('a remainder of at least min(1 beat, a quarter of the clip) is still pasted: the first 2 beats of CHORUS into bar 6', () => {
    load([lane('a', copy(A0))]);
    copyRange(CHORUS, visibleRangeLanes(), true);
    const depth = undoDepth();
    const r = pasteRangeInto({ from: 20, to: 22, label: 'bar 6 (2 beats)', section: false }, 'repeat', visibleRangeLanes(), undefined, true);
    expect(r.lanes).toBe(1);
    expect(r.keys).toBeGreaterThan(0);
    expect(undoDepth()).toBe(depth + 1);
    const a = byId('a').keys;
    for (let x = 20.01; x < 22; x += 0.13) expect(Math.abs(sampleKeys(a, x, false) - sampleKeys(A0, x - 4, false)), `at ${x}`).toBeLessThan(1e-9);
    for (let x = 0; x < 20; x += 0.7) expect(sampleKeys(a, x, false)).toBe(sampleKeys(A0, x, false));
  });

  it('a key clip of one copied key is still refused as a whole: its span is under 0.02 beat', () => {
    load([lane('a', copy(A0))]);
    copyKeys([byId('a').keys[3]]);
    const keys = byId('a').keys;
    const depth = undoDepth();
    clearLog();
    expect(pasteRangeInto(CHORUS3, 'once', visibleRangeLanes(), byId('a'), true)).toEqual({ keys: 0, lanes: 0 });
    expect(undoDepth()).toBe(depth);
    expect(byId('a').keys).toBe(keys);
    expect(msgs()).toEqual(['the copied keys span less than 0.02 beat — nothing to paste into CHORUS 3 (Esc lets go of the range, then Ctrl-V pastes at the playhead)']);
  });
});

describe('a key clip over lanes whose copied keys span different beats', () => {
  const DIM = lin([[16, 0.2], [20, 0.8], [24, 0.3], [28, 0.9], [32, 0.1], [48, 0.5], [64, 0.5]]);
  const HUE = lin([[16, 0.1], [24, 0.6], [28, 0.2], [32, 0.7], [48, 0.1], [50, 0.9], [52, 0.1], [54, 0.9], [56, 0.1], [64, 0.4]]);
  const at = (ks: readonly KfPoint[], x: number) => sampleKeys(ks as KfPoint[], x, false);

  it('PASTE ONCE writes each lane over its own musical span: HUE keeps its own 48 to 56 strobe, where no copied HUE key was', () => {
    load([lane('dim', copy(DIM)), lane('hue', copy(HUE))]);
    const dim = byId('dim'), hue = byId('hue');
    const strobe = hue.keys.filter((k) => k[0] >= 48 && k[0] < 56);
    // DIM 16–32 and HUE 24–32: the clip spans 16–32, HUE its own 24–32
    copyKeys([...dim.keys.filter((k) => k[0] >= 16 && k[0] <= 32), ...hue.keys.filter((k) => k[0] >= 24 && k[0] <= 32)]);
    const depth = undoDepth();
    expect(pasteRangeInto(CHORUS3, 'once', visibleRangeLanes(), undefined, false)).toEqual({ keys: 8, lanes: 2 });
    expect(undoDepth()).toBe(depth + 1);
    const h = byId('hue').keys;
    for (const k of strobe) expect(h, `HUE keeps its ${k[0]}`).toContain(k);
    for (let x = 40; x < 56; x += 0.25) expect(at(h, x), `HUE at ${x}`).toBe(at(HUE, x));
    // from 56 the copy, placed by the clip's one offset (32): arriving at 56 as the strobe left it, then leaving on the copy
    expect(h.filter((k) => k[0] >= 56).map((k) => [k[0], k[1]])).toEqual([[56, 0.1], [56, 0.6], [60, 0.2], [64, 0.7], [64, 0.4]]);
    // DIM over its own 16–32, which is the whole clip
    const d = byId('dim').keys;
    for (let x = 48.25; x < 64; x += 0.25) expect(at(d, x), `DIM at ${x}`).toBe(at(DIM, x - 32));
  });

  it('REPEAT TO FILL tiles by the clip, and each copy of HUE writes only its own 8 beats: the strobes between the copies stay', () => {
    const HUE2 = lin([[16, 0.1], [24, 0.6], [28, 0.2], [32, 0.7], [48, 0.1], [50, 0.9], [52, 0.1], [54, 0.9], [56, 0.1], [64, 0.4], [66, 0.9], [68, 0.1], [70, 0.9], [100, 0.5]]);
    load([lane('dim', copy(DIM)), lane('hue', copy(HUE2))]);
    const dim = byId('dim'), hue = byId('hue');
    const own = hue.keys.filter((k) => (k[0] >= 48 && k[0] < 56) || (k[0] > 64 && k[0] < 72));
    copyKeys([...dim.keys.filter((k) => k[0] >= 16 && k[0] <= 32), ...hue.keys.filter((k) => k[0] >= 24 && k[0] <= 32)]);
    const depth = undoDepth();
    const r = pasteRangeInto({ from: 48, to: 80, label: 'bars 13–20', section: false }, 'repeat', visibleRangeLanes(), undefined, false);
    expect(r.lanes).toBe(2);
    expect(undoDepth()).toBe(depth + 1);
    const h = byId('hue').keys, d = byId('dim').keys;
    for (const k of own) expect(h, `HUE keeps its ${k[0]}`).toContain(k);
    for (let x = 48; x < 56; x += 0.25) expect(at(h, x), `HUE at ${x}`).toBe(at(HUE2, x));
    for (let x = 64.25; x < 70; x += 0.25) expect(at(h, x), `HUE at ${x}`).toBe(at(HUE2, x));
    for (let x = 70; x < 72; x += 0.25) expect(Math.abs(at(h, x) - at(HUE2, x)), `HUE at ${x}`).toBeLessThan(1e-12);
    for (const c of [56, 72]) for (let x = c + 0.25; x < c + 8; x += 0.25) expect(at(h, x), `HUE at ${x}`).toBe(at(HUE2, x - c + 24));
    for (const c of [48, 64]) for (let x = c + 0.25; x < c + 16; x += 0.25) expect(at(d, x), `DIM at ${x}`).toBe(at(DIM, x - c + 16));
    for (let x = 80.25; x < 120; x += 0.5) expect(Math.abs(at(h, x) - at(HUE2, x)), `HUE after at ${x}`).toBeLessThan(1e-12);
  });

  it('REPEAT TO FILL with bar-phased copies across a Beat-1 anchor: every lane leaves copy n where the clip does, on the start of copy n+1', () => {
    const DIM2 = lin([[16, 0.2], [20, 0.8], [24, 0.3], [28, 0.9], [32, 0.1], [48, 0.5], [100, 0.5]]);
    const HUE4 = lin([[16, 0.1], [24, 0.6], [28, 0.2], [32, 0.7], [48, 0.1], [50, 0.9], [52, 0.1], [54, 0.9], [56, 0.1], [60, 0.9], [64, 0.4], [100, 0.4]]);
    load([lane('dim', copy(DIM2)), lane('hue', copy(HUE4))]);
    // a Beat-1 anchor at 29 s (beat 58) re-phases the bars: 16-beat copies start 48, 62 and 78, 14 beats apart
    E.A!.tempoMap = [{ start: 0, bpm: 120 }, { start: 29, bpm: 120, anchor: 29 }];
    expect(downbeatsIn(E.A!, 48, 80)).toEqual([48, 52, 56, 58, 62, 66, 70, 74, 78]);
    const dim = byId('dim'), hue = byId('hue');
    copyKeys([...dim.keys.filter((k) => k[0] >= 16 && k[0] <= 32), ...hue.keys.filter((k) => k[0] >= 24 && k[0] <= 32)]);
    const r = pasteRangeInto({ from: 48, to: 80, label: 'bars 13–20', section: false }, 'repeat', visibleRangeLanes(), undefined, true);
    expect(r.lanes).toBe(2);
    const d = byId('dim').keys, h = byId('hue').keys;
    // DIM leaves copy 0 for copy 1 at 62: a cut there
    expect(d.filter((k) => k[0] === 62).map((k) => [k[0], k[1]])).toEqual([[62, 0.5], [62, 0.2]]);
    // HUE's part of copy 0 (its 24–32, from 56) is cut at 62 too, where copy 1 starts — not run on to 64 over it
    const h0 = h.filter((k) => k[0] >= 56 && k[0] <= 64);
    expect(h0.map((k) => k[0])).toEqual([56, 56, 60, 62, 62, 64]);
    expect(h0.map((k) => k[1]).slice(0, 3)).toEqual([0.1, 0.6, 0.2]);
    expect(h0[3][1]).toBeCloseTo(0.45, 12);                          // (copy 0 cut at 62: 28 → 32 of the source, halfway)
    expect(h0[4][1]).toBeCloseTo(0.65, 12);                          // (and HUE leaves 62 on its own 60 → 64 line)
    expect(h).toContain(hue.keys.find((k) => k[0] === 64));
    // from 62 until its part of copy 1 (70) HUE plays its own keys, as DIM plays copy 1: no lane still on copy 0
    for (let x = 62.25; x < 70; x += 0.25) expect(Math.abs(at(h, x) - at(HUE4, x)), `HUE at ${x}`).toBeLessThan(1e-12);
    for (let x = 62.25; x < 78; x += 0.25) expect(at(d, x), `DIM at ${x}`).toBe(at(DIM2, x - 62 + 16));
    for (let x = 70.25; x < 78; x += 0.25) expect(at(h, x), `HUE at ${x}`).toBe(at(HUE4, x - 70 + 24));
  });

  it('a lane whose first copied key is the arriving key of a cut (its leaving key not copied) starts its clip on that key: no copied key is dropped', () => {
    const HUE3 = lin([[16, 0.1], [23.999, 0.9], [24, 0.1], [28, 0.2], [32, 0.7], [48, 0.1], [50, 0.9], [52, 0.1], [54, 0.9], [56, 0.1], [58, 0.9], [60, 0.2], [64, 0.4]]);
    load([lane('dim', copy(DIM)), lane('hue', copy(HUE3))]);
    const dim = byId('dim'), hue = byId('hue');
    const own = hue.keys.filter((k) => k[0] >= 48 && k[0] <= 54);
    // DIM 16–32, and of HUE the cut's arriving key 23.999 (not its leaving 24), 28 and 32
    copyKeys([...dim.keys.filter((k) => k[0] >= 16 && k[0] <= 32), ...hue.keys.filter((k) => k[0] === 23.999 || k[0] === 28 || k[0] === 32)]);
    clearLog();
    expect(pasteRangeInto(CHORUS3, 'once', visibleRangeLanes(), undefined, false)).toEqual({ keys: 8, lanes: 2 });
    expect(msgs().some((m) => m.startsWith('range 8 copied keys pasted into CHORUS 3 · 2 lanes · 8 keys')), msgs().join('\n')).toBe(true);
    const h = byId('hue').keys;
    // before its clip HUE keeps its own strobe, by reference
    for (const k of own) expect(h, `HUE keeps its ${k[0]}`).toContain(k);
    for (let x = 40; x <= 54; x += 0.25) expect(at(h, x), `HUE at ${x}`).toBe(at(HUE3, x));
    // (its 54 → 56 line cut at 55.999: within 1e-12, the edge value the exact lerp)
    for (let x = 54.25; x < 55.999; x += 0.25) expect(Math.abs(at(h, x) - at(HUE3, x)), `HUE at ${x}`).toBeLessThan(1e-12);
    // its clip starts on the copied 23.999, 32 beats on: arriving at 55.999 on its own line (54 → 56), leaving on the copy
    const from = h.filter((k) => k[0] >= 55.999);
    expect(from.map((k) => k[0])).toEqual([55.999, 55.999, 60, 64, 64]);
    expect(from[0][1]).toBeCloseTo(0.9 + (0.1 - 0.9) * (1.999 / 2), 12);
    expect(from.slice(1).map((k) => k[1])).toEqual([0.9, 0.2, 0.7, 0.4]);
    // from there to 64 HUE plays the keys copied (23.999, 28, 32) — no ramp from its own 56 that nobody copied
    const copied = lin([[55.999, 0.9], [60, 0.2], [64, 0.7]]);
    for (let x = 56; x < 64; x += 0.25) expect(Math.abs(at(h, x) - at(copied, x)), `HUE at ${x}`).toBeLessThan(1e-12);
    // the mirror at the end: the leaving key 24.001 of a cut copied without its arriving 24 ends HUE's clip on it
    const HUE5 = lin([[16, 0.1], [20, 0.5], [24, 0.2], [24.001, 0.8], [28, 0.3], [32, 0.6], [48, 0.1], [50, 0.9], [52, 0.1], [54, 0.9], [56, 0.1], [58, 0.9], [60, 0.2], [64, 0.4]]);
    load([lane('dim', copy(DIM)), lane('hue', copy(HUE5))]);
    const after = byId('hue').keys.filter((k) => k[0] > 56.001);
    copyKeys([...byId('dim').keys.filter((k) => k[0] >= 16 && k[0] <= 32), ...byId('hue').keys.filter((k) => k[0] === 16 || k[0] === 20 || k[0] === 24.001)]);
    expect(pasteRangeInto(CHORUS3, 'once', visibleRangeLanes(), undefined, false)).toEqual({ keys: 8, lanes: 2 });
    const h5 = byId('hue').keys;
    const mid = h5.filter((k) => k[0] >= 48 && k[0] <= 56.001);
    expect(mid.map((k) => k[0])).toEqual([48, 52, 56.001, 56.001]);
    expect(mid.slice(0, 3).map((k) => k[1])).toEqual([0.1, 0.5, 0.8]);
    expect(mid[3][1]).toBeCloseTo(0.1 + 0.8 * (0.001 / 2), 12);      // (then leaving on its own 56 → 58 line)
    for (const k of after) expect(h5, `HUE keeps its ${k[0]}`).toContain(k);
  });

  it('with SNAP a grid key before the first copied key still starts the span (it drops none of them): 16.001 to 24 stays two whole bars', () => {
    // a cut drawn 16 / 16.001, of which only the leaving 16.001 is copied: the span reads from the grid key 16
    const S = lin([[0, 0.1], [16, 0.2], [16.001, 0.8], [20, 0.3], [24, 0.9], [32, 0.4], [48, 0.3], [64, 0.5]]);
    load([lane('s', copy(S))]);
    copyKeys(byId('s').keys.filter((k) => k[0] >= 16.001 && k[0] <= 24), undefined, true);
    expect(pasteRangeInto({ from: 48, to: 64, label: 'bars 13–16', section: false }, 'repeat', visibleRangeLanes(), undefined, true).lanes).toBe(1);
    const s = byId('s').keys;
    // two bar-phased copies, 8 beats apart, each keeping the source cut 0.001 after its downbeat
    for (const c of [48, 56]) expect(s.some((k) => k[0] === r3(c + 0.001) && k[1] === 0.8), `a copy leaves ${c + 0.001}`).toBe(true);
    expect(s.some((k) => k[0] === 55.999)).toBe(false);
  });

  it('ONE FRAME, each lane its EXTENT: a copied arriving key whose leaving key was not copied lands a cut unit before the frame, which stays on the musical span — PASTE ONCE into a whole section goes through', () => {
    // the review's PD2: HUE's cut 15.999 / 16 at CHORUS's start, only its arriving 15.999 copied (not its leaving 16)
    const HUE6 = lin([[0, 0.3], [15.999, 0.9], [16, 0.1], [24, 0.6], [28, 0.2], [32, 0.7], [48, 0.1], [64, 0.4]]);
    load([lane('dim', copy(DIM)), lane('hue', copy(HUE6))]);
    copyKeys([...byId('dim').keys.filter((k) => k[0] >= 16 && k[0] <= 32), ...byId('hue').keys.filter((k) => k[0] === 15.999 || (k[0] >= 24 && k[0] <= 32))]);
    clearLog();
    const depth = undoDepth();
    // the frame is 16–32 (the cut read as its leaving key, §1.8): CHORUS at offset 0, so the paste lands on 48
    expect(pasteRangeInto(CHORUS3, 'once', visibleRangeLanes(), undefined, false)).toEqual({ keys: 9, lanes: 2 });
    expect(undoDepth()).toBe(depth + 1);
    expect(msgs().some((m) => m.startsWith('range 9 copied keys pasted into CHORUS 3 · 2 lanes · 9 keys')), msgs().join('\n')).toBe(true);
    const d = byId('dim').keys, h = byId('hue').keys;
    expect(d.filter((k) => k[0] === 48).map((k) => [k[0], k[1]])).toEqual([[48, 0.5], [48, 0.2]]);
    for (let x = 48.25; x < 64; x += 0.25) expect(at(d, x), `DIM at ${x}`).toBe(at(DIM, x - 32));
    // HUE's copied 15.999 lands at 47.999 — a cut unit before the frame's 48 — and nothing of it is dropped
    const hs = h.filter((k) => k[0] >= 47.999 && k[0] <= 64);
    expect(hs.map((k) => k[0])).toEqual([47.999, 47.999, 56, 60, 64, 64]);
    expect(hs[0][1]).toBeCloseTo(0.7 + (0.1 - 0.7) * (15.999 / 16), 12); // (arriving on its own 32 → 48 line)
    expect(hs.slice(1).map((k) => k[1])).toEqual([0.9, 0.6, 0.2, 0.7, 0.4]);
    for (let x = 0; x <= 32; x += 0.25) expect(at(h, x), `HUE at ${x}`).toBe(at(HUE6, x));
    for (let x = 32.25; x < 47.999; x += 0.25) expect(Math.abs(at(h, x) - at(HUE6, x)), `HUE at ${x}`).toBeLessThan(1e-12); // (its 32 → 48 line cut at 47.999)
    // REPEAT TO FILL keeps the whole-bar frame: bar-phased copies on 48 and 64, every copied key on the grid it was on
    expect(undo()).toBe(true);
    expect(pasteRangeInto({ from: 48, to: 80, label: 'bars 13–20', section: false }, 'repeat', visibleRangeLanes(), undefined, true).lanes).toBe(2);
    const d2 = byId('dim').keys, h2 = byId('hue').keys;
    for (const c of [48, 64]) for (let x = c + 0.25; x < c + 16; x += 0.25) expect(at(d2, x), `DIM at ${x}`).toBe(at(DIM, x - c + 16));
    expect(d2.filter((k) => k[0] > 48 && k[0] < 80).map((k) => k[0])).toEqual([52, 56, 60, 64, 64, 68, 72, 76]);
    expect(h2.filter((k) => k[0] >= 47.999 && k[0] <= 80).map((k) => k[0])).toEqual([47.999, 47.999, 56, 60, 63.999, 63.999, 72, 76, 80, 80]);
    expect(h2.filter((k) => k[1] === 0.9 && k[0] > 40).map((k) => k[0])).toEqual([47.999, 63.999]);
  });

  it('one lane, its copied arriving key before the frame: PASTE ONCE into a section writes it 0.001 before the section, and bar-phased REPEAT stays on the grid (no 0.001 drift a copy)', () => {
    // the review's PD and PE: S's cut 15.999 / 16, of which 15.999 and 20–32 are copied (not 16)
    const S = lin([[0, 0.1], [15.999, 0.9], [16, 0.1], [20, 0.5], [24, 0.3], [28, 0.7], [32, 0.2], [48, 0.4], [64, 0.6], [80, 0.3]]);
    load([lane('s', copy(S))]);
    copyKeys(byId('s').keys.filter((k) => k[0] === 15.999 || (k[0] >= 20 && k[0] <= 32)));
    expect(pasteRangeInto(CHORUS3, 'once', visibleRangeLanes(), undefined, false)).toEqual({ keys: 5, lanes: 1 });
    const s1 = byId('s').keys.filter((k) => k[0] >= 47.999 && k[0] <= 64);
    expect(s1.map((k) => [k[0], k[1]]).slice(1)).toEqual([[47.999, 0.9], [52, 0.5], [56, 0.3], [60, 0.7], [64, 0.2], [64, 0.6]]);
    expect(undo()).toBe(true);
    // with SNAP the 16-beat frame is 4 whole bars: copies on 48 and 64, each leaving its downbeat on the copy
    expect(pasteRangeInto({ from: 48, to: 80, label: 'bars 13–20', section: false }, 'repeat', visibleRangeLanes(), undefined, true).lanes).toBe(1);
    const s2 = byId('s').keys.filter((k) => k[0] >= 47.999 && k[0] <= 80);
    expect(s2.map((k) => k[0])).toEqual([47.999, 47.999, 52, 56, 60, 63.999, 63.999, 68, 72, 76, 80, 80]);
    expect(s2.map((k) => k[1]).filter((_, i) => ![0, 5].includes(i))).toEqual([0.9, 0.5, 0.3, 0.7, 0.9, 0.5, 0.3, 0.7, 0.2, 0.3]);
    expect(s2[5][1]).toBeCloseTo(0.7 + (0.2 - 0.7) * (3.999 / 4), 12); // (copy 0 arriving at 63.999 on its own line)
  });

  it('a cut whose two keys were BOTH copied enters by its unit key, as a range edge does: the frame and the lane start on it, the arriving key\'s value (the music before) is not pasted', () => {
    // a marquee over 15.999 … 32 (§1.8): the frame and the lane's extent are 16–32, a key-on-key cut on 48, nothing at 47.999
    const S = lin([[0, 0.1], [15.999, 0.9], [16, 0.1], [20, 0.5], [24, 0.3], [28, 0.7], [32, 0.2], [40, 0.4], [56, 0.6], [80, 0.3]]);
    load([lane('s', copy(S))]);
    copyKeys(byId('s').keys.filter((k) => k[0] >= 15.999 && k[0] <= 32));
    expect(pasteRangeInto(CHORUS3, 'once', visibleRangeLanes(), undefined, false)).toEqual({ keys: 5, lanes: 1 });
    const s = byId('s').keys.filter((k) => k[0] > 40 && k[0] <= 64);
    expect(s.map((k) => [k[0], k[1]])).toEqual([[48, 0.5], [48, 0.1], [52, 0.5], [56, 0.3], [60, 0.7], [64, 0.2], [64, 0.5]]);
  });

  it('a lane whose copied keys span under 0.02 beat (one key) is left out and named; the others are written', () => {
    load([lane('dim', copy(DIM)), lane('hue', copy(HUE))]);
    const dim = byId('dim'), hue = byId('hue');
    const keys = hue.keys;
    copyKeys([...dim.keys.filter((k) => k[0] >= 16 && k[0] <= 32), hue.keys[1]]);
    clearLog();
    expect(pasteRangeInto(CHORUS3, 'once', visibleRangeLanes(), undefined, false)).toEqual({ keys: 5, lanes: 1 });
    expect(byId('hue').keys).toBe(keys);
    expect(msgs().some((m) => /^range 6 copied keys pasted into CHORUS 3 · 1 lane · 5 keys — HUE: its copied keys span less than 0\.02 beat \(one key, or one cut\) — left out/.test(m)), msgs().join('\n')).toBe(true);
  });
});

describe('CLEAR, CUT and MOVE', () => {
  const U0: KfPoint[] = [[0, 0.1, 'linear'], [15.999, 0.2, 'linear'], [16, 0.8, 'smooth'], [24, 0.3, 'easein'], [32, 0.9, 'linear'], [32.001, 0.4, 'linear'], [48, 0.6]];
  beforeEach(() => load([lane('u', copy(U0)), lane('a', copy(A0))]));

  it('clearRange HOLD holds the section\'s first value and keeps its edge cuts; LINE runs straight with no new cut; one step each', () => {
    const lanes = visibleRangeLanes();
    const depth = undoDepth();
    expect(clearRange(CHORUS, lanes, 'hold')).toBe(2);
    expect(undoDepth()).toBe(depth + 1);
    const u = byId('u').keys;
    expect(u.map((k) => [k[0], k[1]])).toEqual([[0, 0.1], [15.999, 0.2], [16, 0.8], [32, 0.8], [32.001, 0.4], [48, 0.6]]);
    expect(undo()).toBe(true);
    expect(clearRange(CHORUS, visibleRangeLanes(), 'line')).toBe(2);
    expect(byId('u').keys.map((k) => [k[0], k[1]])).toEqual([[0, 0.1], [15.999, 0.2], [16, 0.8], [32, 0.9], [32.001, 0.4], [48, 0.6]]);
    expect(logEntries().some((e) => /^range cleared \(LINE\) · CHORUS · 2 lanes/.test(e.msg))).toBe(true);
  });

  it('cutRange copies, then clears LINE, in ONE step', () => {
    const depth = undoDepth();
    expect(cutRange(CHORUS, visibleRangeLanes(), true)).toBe(2);
    expect(undoDepth()).toBe(depth + 1);
    expect(rangeClipInfo()).toMatchObject({ lanes: 2, label: 'CHORUS' });
    expect(byId('a').keys.filter((k) => k[0] > 16 && k[0] < 32)).toEqual([]);
    expect(logEntries().some((e) => e.msg.startsWith('undo') === false && e.msg.startsWith('range cut · CHORUS'))).toBe(true);
    undo();
    expect(byId('a').keys).toEqual(A0);
  });

  it('moveRange with overlapping source and target: every clip read first, the source filled, the clip written whole — SAME PLACE in a section', () => {
    load([lane('a', copy(A0))]);
    // 16–40 moved to VERSE (32): SAME PLACE from its home CHORUS (offset 0) puts it at 32, over its own tail
    const verse = sectionSpans(E.A!, true)[2];
    const r = moveRange({ from: 16, to: 40, label: 'bars 5–10', section: false }, visibleRangeLanes(), { section: verse }, 'move', 'line', true);
    expect(r).toEqual({ from: 32, to: 56 });
    const a = byId('a').keys;
    for (let x = 32.01; x < 56; x += 0.29) expect(Math.abs(sampleKeys(a, x, false) - sampleKeys(A0, x - 16, false)), `at ${x}`).toBeLessThan(1e-9);
    // the source before the target: a straight line from the value leaving 16 (0.2) toward the value arriving at 40 (0.5)
    for (let x = 16.5; x < 32; x += 1.5) expect(sampleKeys(a, x, false)).toBeCloseTo(0.2 + (0.5 - 0.2) * ((x - 16) / 24), 9);
    expect(undoDepth()).toBe(1);
    expect(logEntries().some((e) => e.msg.startsWith('undo') === false && e.msg.startsWith('range moved · bars 5–10 → VERSE'))).toBe(true);
    // bar 2 of CHORUS copied to CHORUS 3 lands on bar 2 of it
    const ch3 = sectionSpans(E.A!, true)[3];
    expect(moveRange({ from: 20, to: 24, label: 'bar 6', section: false }, visibleRangeLanes(), { section: ch3 }, 'copy', 'line', true)).toEqual({ from: 52, to: 56 });
    // the playhead's bar
    expect(moveRange({ from: 20, to: 24, label: 'bar 6', section: false }, visibleRangeLanes(), { at: 100 }, 'copy', 'line', true)).toEqual({ from: 100, to: 104 });
  });
});

describe('LINK: a vector is never split', () => {
  const group = (ids: string[], constants: number[] = ids.map(() => 0)): ParameterGroup => ({
    id: 'g', label: 'POS', kind: ids.length === 3 ? 'vec3' : 'vec2', linkKeyEdits: true,
    components: ids.map((id, i) => ({ id: `c${i}`, label: 'XYZ'[i], scalarTrackId: id, units: '', authoredRange: [0, 1] as [number, number], constantValue: constants[i] })),
  });

  it('LINKed vec3 components, one shown alone by EXPAND: all copied and written, the edge keys on shared beats', () => {
    const x = lane('x', [[0, 0.1, 'linear'], [16, 0.2, 'linear'], [24, 0.9, 'linear'], [32, 0.4, 'linear'], [47.999, 0.3, 'linear'], [48, 0.7, 'linear'], [80, 0.2]]);
    const y = lane('y', [[0, 0.5, 'linear'], [16, 0.5, 'linear'], [24, 0.1, 'linear'], [32, 0.5, 'linear'], [80, 0.6]]);
    const z = lane('z', [[0, 0.2, 'linear'], [20, 0.8, 'linear'], [80, 0.4]]);
    load([x, y, z], [group(['x', 'y', 'z'])]);
    E.kfSolo = 'y';
    const lanes = visibleRangeLanes();
    expect(lanes.map((t) => t.id)).toEqual(['x', 'y', 'z']);
    expect(rangeUnits(lanes).map((u) => u.map((t) => t.id))).toEqual([['x', 'y', 'z']]);
    expect(copyRange(CHORUS, lanes, true)).toBe(3);
    const r = pasteRangeInto(CHORUS3, 'once', visibleRangeLanes(), byId('y'), true);
    expect(r.lanes).toBe(3);
    for (const id of ['x', 'y', 'z']) expect(byId(id).keys.some((k) => k[0] === 47.999), `${id} has a key on the shared start`).toBe(true);
    expect(msgs().some((m) => /also written, hidden: X, Z/.test(m))).toBe(true);
  });

  it('a key clip over LINKed lanes: they share the union of their own spans, so the vector is written whole with its edge keys on shared beats', () => {
    const x = lane('x', lin([[0, 0.1], [16, 0.2], [24, 0.9], [32, 0.4], [48, 0.3], [64, 0.7], [80, 0.2]]));
    const y = lane('y', lin([[0, 0.5], [24, 0.1], [32, 0.5], [40, 0.6], [52, 0.2], [64, 0.6], [80, 0.6]]));
    load([x, y], [group(['x', 'y'])]);
    // X 16–32 and Y 24–32: alone, Y would be written over 56–64 only; LINKed, over the 48–64 X needs too
    copyKeys([...byId('x').keys.filter((k) => k[0] >= 16 && k[0] <= 32), ...byId('y').keys.filter((k) => k[0] >= 24 && k[0] <= 32)]);
    expect(pasteRangeInto(CHORUS3, 'once', visibleRangeLanes(), undefined, false).lanes).toBe(2);
    const ys = byId('y').keys;
    expect(ys.some((k) => k[0] === 48)).toBe(true);
    expect(ys.some((k) => k[0] === 52)).toBe(false);
    // Y's copied keys where they were, 32 beats on; arriving at 64 on the copy, leaving on its own key there
    expect(ys.filter((k) => k[0] >= 56 && k[0] <= 64).map((k) => [k[0], k[1]])).toEqual([[56, 0.1], [64, 0.5], [64, 0.6]]);
  });

  it('a LINKed component with one copied key is written with its sibling over their shared edges: the vector is not split', () => {
    const X = lin([[0, 0.1], [16, 0.2], [20, 0.6], [24, 0.9], [28, 0.3], [32, 0.4], [48, 0.3], [56, 0.9], [64, 0.7], [80, 0.2]]);
    const Y = lin([[0, 0.5], [24, 0.1], [40, 0.6], [50, 0.2], [58, 0.8], [66, 0.3], [80, 0.6]]);
    load([lane('x', copy(X)), lane('y', copy(Y))], [group(['x', 'y'])]);
    const y0 = byId('y').keys;
    // X 16–32 and Y only its key at 24: alone Y would be short (one key) and left out
    copyKeys([...byId('x').keys.filter((k) => k[0] >= 16 && k[0] <= 32), y0[1]]);
    clearLog();
    expect(pasteRangeInto(CHORUS3, 'once', visibleRangeLanes(), undefined, false)).toEqual({ keys: 6, lanes: 2 });
    expect(msgs().some((m) => /left out/.test(m)), msgs().join('\n')).toBe(false);
    // both components have their edge keys on 48 and 64
    const xs = byId('x').keys.filter((k) => k[0] >= 48 && k[0] <= 64);
    expect(xs.map((k) => [k[0], k[1]])).toEqual([[48, 0.3], [48, 0.2], [52, 0.6], [56, 0.9], [60, 0.3], [64, 0.4], [64, 0.7]]);
    const ys = byId('y').keys;
    const inside = ys.filter((k) => k[0] >= 48 && k[0] <= 64);
    expect(inside.map((k) => k[0])).toEqual([48, 56, 64]);
    // Y arrives at 48 on its own line (40 → 50), plays its copied key 32 beats on, and leaves 64 on its own line (58 → 66)
    expect(inside[0][1]).toBeCloseTo(0.28, 12);
    expect(inside[1][1]).toBe(0.1);
    expect(inside[2][1]).toBeCloseTo(0.425, 12);
    for (const k of y0) if (k[0] < 48 || k[0] > 64) expect(ys, `Y keeps its ${k[0]}`).toContain(k);
    // REPEAT TO FILL copy by copy: Y goes in beside X in each copy, on the edges X has (48, the seam at 64, 80)
    expect(undo()).toBe(true);
    expect(pasteRangeInto({ from: 48, to: 80, label: 'bars 13–20', section: false }, 'repeat', visibleRangeLanes(), undefined, false).lanes).toBe(2);
    const yr = byId('y').keys.filter((k) => k[0] >= 48 && k[0] <= 80);
    expect(yr.map((k) => k[0])).toEqual([48, 56, 64, 72, 80]);
    expect(yr.filter((k) => k[0] === 56 || k[0] === 72).map((k) => k[1])).toEqual([0.1, 0.1]);
    for (const b of [48, 64, 80]) expect(byId('x').keys.some((k) => k[0] === b), `X has a key on ${b}`).toBe(true);
    // with no written sibling, short components are left out and named: X and Y one key each
    load([lane('x', copy(X)), lane('y', copy(Y))], [group(['x', 'y'])]);
    const xk = byId('x').keys, yk = byId('y').keys;
    copyKeys([xk[1], yk[1]]);
    clearLog();
    expect(pasteRangeInto(CHORUS3, 'once', visibleRangeLanes(), undefined, false)).toEqual({ keys: 0, lanes: 0 });
    expect(byId('x').keys).toBe(xk);
    expect(byId('y').keys).toBe(yk);
    expect(msgs()).toEqual(['nothing pasted into CHORUS 3 — X, Y: their copied keys span less than 0.02 beat (one key, or one cut) — left out, a span write needs more (Esc lets go of the range, then Ctrl-V pastes at the playhead)']);
  });

  it('a LINKed one-key component whose key is a cut\'s arriving key a cut unit before the frame is kept, and the vector shares its edges from there', () => {
    const X = lin([[0, 0.1], [16, 0.2], [20, 0.6], [24, 0.9], [28, 0.3], [32, 0.4], [48, 0.3], [56, 0.9], [64, 0.7], [80, 0.2]]);
    const Y = lin([[0, 0.5], [15.999, 0.9], [16, 0.1], [40, 0.6], [50, 0.2], [58, 0.8], [66, 0.3], [80, 0.6]]);
    load([lane('x', copy(X)), lane('y', copy(Y))], [group(['x', 'y'])]);
    // X 16–32 and of Y only its arriving 15.999 (not its leaving 16): the frame is X's 16–32, Y's extent its one key
    copyKeys([...byId('x').keys.filter((k) => k[0] >= 16 && k[0] <= 32), byId('y').keys[1]]);
    clearLog();
    expect(pasteRangeInto(CHORUS3, 'once', visibleRangeLanes(), undefined, false)).toEqual({ keys: 6, lanes: 2 });
    expect(msgs().some((m) => /left out/.test(m)), msgs().join('\n')).toBe(false);
    const ys = byId('y').keys.filter((k) => k[0] > 40 && k[0] <= 64);
    expect(ys.map((k) => k[0])).toEqual([47.999, 47.999, 64]);
    expect(ys[1][1]).toBe(0.9);
    // X from the same 47.999 (arriving on its own line there), then the copy from the frame's 48
    const xs = byId('x').keys.filter((k) => k[0] > 40 && k[0] <= 52);
    expect(xs.map((k) => k[0])).toEqual([47.999, 48, 52]);
    expect(xs.slice(1).map((k) => k[1])).toEqual([0.2, 0.6]);
  });

  it('REPEAT TO FILL writes a LINKed vector together in every copy: a component whose part of a copy starts at the next copy still takes the shared edges', () => {
    // the review's anchored vec2 repro: HUE copied only over 30–32, so its part of copy 0 starts where copy 1 does
    const DIM = lin([[16, 0.2], [20, 0.8], [24, 0.3], [28, 0.9], [32, 0.1], [40, 0.5], [100, 0.5]]);
    const HUE = lin([[16, 0.1], [24, 0.6], [28, 0.2], [30, 0.3], [32, 0.7], [40, 0.1], [50, 0.9], [54, 0.1], [58, 0.9], [66, 0.4], [100, 0.4]]);
    load([lane('dim', copy(DIM)), lane('hue', copy(HUE))], [group(['dim', 'hue'])]);
    E.A!.tempoMap = [{ start: 0, bpm: 120 }, { start: 29, bpm: 120, anchor: 29 }];
    copyKeys([...byId('dim').keys.filter((k) => k[0] >= 16 && k[0] <= 32), ...byId('hue').keys.filter((k) => k[0] >= 30 && k[0] <= 32)]);
    expect(pasteRangeInto({ from: 48, to: 80, label: 'bars 13–20', section: false }, 'repeat', visibleRangeLanes(), undefined, true).lanes).toBe(2);
    const d = byId('dim').keys, h = byId('hue').keys;
    const at = (ks: readonly KfPoint[], x: number) => sampleKeys(ks as KfPoint[], x, false);
    // copies on 48, 62 and 78 (the anchor's bars), and the range ends on 80: both components carry a key on each
    for (const b of [48, 62, 78, 80]) for (const [id, ks] of [['DIM', d], ['HUE', h]] as const) expect(ks.some((k) => k[0] === b), `${id} has a key on ${b}`).toBe(true);
    expect(d.filter((k) => k[0] === 48).map((k) => [k[0], k[1]])).toEqual([[48, 0.5], [48, 0.2]]);
    // HUE in copy 0 is its one key at 62 (source 30), over the shared 48–62: arriving at 48 on its own line, its strobe
    // gone; in copy 1 its 30–32 from 76, over the shared 62–78; in copy 2 (78–80) it has no key, and goes in bare: copy
    // 1's 0.7 arriving on 78, its own 0.4 leaving it [0.25.0 review — the bare head took the arriving 0.7 and ramped
    // to 80, so HUE played copy 1's value on across copy 2]
    const hs = h.filter((k) => k[0] >= 40 && k[0] <= 78);
    expect(hs.map((k) => k[0])).toEqual([40, 48, 62, 76, 78, 78]);
    expect(hs[1][1]).toBeCloseTo(0.74, 12);
    expect([hs[0][1], ...hs.slice(2).map((k) => k[1])]).toEqual([0.1, 0.3, 0.3, 0.7, 0.4]);
    expect(at(h, 79)).toBe(0.4);
    for (let x = 62.25; x < 78; x += 0.25) expect(at(d, x), `DIM at ${x}`).toBe(at(DIM, x - 62 + 16));
  });

  it('a LINKed component whose copied keys all fall past the range end still takes the shared edges, and the LOG names it (short or not, ONCE or REPEAT)', () => {
    // the review's PA (Y one key, at 30) and PB (Y over 29–30): X 16–24 pasted into 48–60, Y's keys land past 60
    const X = lin([[0, 0.1], [16, 0.2], [20, 0.6], [24, 0.9], [28, 0.3], [32, 0.4], [48, 0.3], [56, 0.9], [64, 0.7], [80, 0.2]]);
    const Y = lin([[0, 0.5], [24, 0.1], [29, 0.2], [30, 0.3], [40, 0.6], [50, 0.2], [58, 0.8], [66, 0.3], [80, 0.6]]);
    const SPAN: RangeSpan = { from: 48, to: 60, label: 'bars 13–15', section: false };
    for (const [how, ys, fit] of [['PA', [30], 'once'], ['PB', [29, 30], 'once'], ['PA', [30], 'repeat']] as const) {
      const tag = `${how} ${fit}`;
      load([lane('x', copy(X)), lane('y', copy(Y))], [group(['x', 'y'])]);
      const y0 = byId('y').keys;
      copyKeys([...byId('x').keys.filter((k) => k[0] >= 16 && k[0] <= 24), ...y0.filter((k) => (ys as readonly number[]).includes(k[0]))]);
      clearLog();
      expect(pasteRangeInto(SPAN, fit, visibleRangeLanes(), undefined, false), tag).toEqual({ keys: 2, lanes: 2 });
      expect(byId('x').keys.filter((k) => k[0] >= 48 && k[0] <= 60).map((k) => [k[0], k[1]]), tag).toEqual([[48, 0.3], [48, 0.2], [52, 0.6], [56, 0.9]]);
      // Y on X's edges 48 and 56, at its own values there (arriving on 40 → 50, leaving on 50 → 58)
      const ys2 = byId('y').keys.filter((k) => k[0] >= 40 && k[0] <= 60);
      expect(ys2.map((k) => k[0]), tag).toEqual([40, 48, 56, 58]);
      expect(ys2[1][1], tag).toBeCloseTo(0.28, 12);
      expect(ys2[2][1], tag).toBeCloseTo(0.65, 12);
      for (const k of y0) if (k[0] < 48 || k[0] > 56) expect(byId('y').keys, `${tag}: Y keeps its ${k[0]}`).toContain(k);
      const line = msgs().find((m) => m.startsWith(`range ${3 + ys.length} copied keys`)) ?? '';
      expect(line, `${tag}\n${msgs().join('\n')}`).toMatch(/· 2 lanes · 2 keys/);
      expect(line, tag).toMatch(/ — Y: its copied keys fall past bars 13–15's end — it takes only the vector's shared edges, at its own values there \(LINK keeps a vector whole\)/);
      if (fit === 'once') expect(line, tag).toMatch(new RegExp(`· ${ys.length} keys? past bars 13–15's end left out`));
    }
  });

  it('a keyless component keeps its constant around a write', () => {
    const p = lane('p', [[0, 0.1, 'linear'], [16, 0.2, 'linear'], [24, 0.9, 'linear'], [32, 0.4]]);
    const q = lane('q', []);
    load([p, q], [group(['p', 'q'], [0.1, 0.3])]);
    copyRange(CHORUS, [p], true);
    const r = pasteRangeInto(CHORUS3, 'once', [byId('q')], byId('q'), true);
    expect(r.lanes).toBe(1);
    const k = byId('q').keys;
    for (const b of [0, 30, 47.9, 64.1, 100]) expect(sampleKeys(k, b, false)).toBe(0.3);
    expect(sampleKeys(k, 56, false)).toBeCloseTo(0.9, 12);
    expect(spanLaneOf(byId('q')).constant).toBe(0.3);
  });

  it('a 5-lane clip pasted with one lane EXPANDed writes only the range\'s lanes and names the rest', () => {
    const ls = ['l1', 'l2', 'l3', 'l4', 'l5'].map((id, i) => lane(id, [[0, 0.1, 'linear'], [16, 0.1 * i, 'linear'], [24, 0.9, 'linear'], [32, 0.4, 'linear'], [80, 0.5]]));
    load(ls);
    expect(copyRange(CHORUS, visibleRangeLanes(), true)).toBe(5);
    const before = E.kfTracks.map((t) => t.keys);
    E.kfSolo = 'l3';
    expect(visibleRangeLanes().map((t) => t.id)).toEqual(['l3']);
    const r = pasteRangeInto(CHORUS3, 'once', visibleRangeLanes(), undefined, true);
    expect(r.lanes).toBe(1);
    E.kfTracks.forEach((t, i) => { if (t.id !== 'l3') expect(t.keys).toBe(before[i]); });
    expect(msgs().some((m) => /4 lanes of the clip found no lane to go to here: L1, L2, L4, L5/.test(m))).toBe(true);
  });
});

describe('writeLanes: one step, by identity', () => {
  beforeEach(() => load([lane('a', copy(A0)), lane('b', copy(B0))]));

  it('when pushUndo can take no step (the song cannot be copied), no other step is popped', () => {
    pushUndo({ label: 'earlier' });
    const earlier = undoTop();
    (E.cues as unknown[]).push({ id: 'x', t: 1, name: 'X', dept: 'video', notes: '', bad: 10n });
    const r = writeLanes('test', [{ id: 'a', base: byId('a').keys, keys: [[0, 0.5, 'linear'], [80, 0.5]] }]);
    expect(r.changed).toBe(1);
    expect(undoTop()).toBe(earlier);
    // and a throw with no step of its own takes nothing back — least of all the step under it
    const b = byId('b');
    const keysB = b.keys;
    Object.defineProperty(b, 'keys', { get: () => keysB, set: () => { throw new Error('boom'); }, enumerable: true, configurable: true });
    expect(writeLanes('test 2', [{ id: 'b', base: keysB, keys: [[0, 0.1]] }]).changed).toBe(0);
    expect(undoTop()).toBe(earlier);
    E.cues.pop();
  });

  it('a throw rolls back its own step only: the lanes it had written come back, the step under it stays', () => {
    pushUndo({ label: 'earlier' });
    const earlier = undoTop();
    const depth = undoDepth();
    const a = byId('a'), b = byId('b');
    const keysB = b.keys;
    Object.defineProperty(b, 'keys', { get: () => keysB, set: () => { throw new Error('boom'); }, enumerable: true, configurable: true });
    const r = writeLanes('two lanes', [{ id: 'a', base: a.keys, keys: [[0, 0.5, 'linear'], [80, 0.5]] }, { id: 'b', base: keysB, keys: [[0, 0.1]] }]);
    expect(r.changed).toBe(0);
    expect(undoDepth()).toBe(depth);
    expect(undoTop()).toBe(earlier);
    expect(byId('a').keys).toEqual(A0);
    expect(logEntries().some((e) => e.level === 'error' && /two lanes failed — boom/.test(e.msg))).toBe(true);
  });

  it('a lane changed since the plan is skipped and named; a write that plays the same takes no step', () => {
    const a = byId('a');
    const depth = undoDepth();
    const plannedOn = a.keys;
    a.keys = a.keys.slice();
    expect(writeLanes('stale', [{ id: 'a', base: plannedOn, keys: [[0, 1]] }])).toEqual({ changed: 0, skipped: ['A'] });
    expect(msgs().some((m) => /1 lane changed since the plan — nothing written there: A/.test(m))).toBe(true);
    const same = a.keys.map((k) => [...k] as KfPoint);
    expect(writeLanes('same', [{ id: 'a', base: a.keys, keys: same }]).changed).toBe(0);
    expect(undoDepth()).toBe(depth);
  });
});

describe('the export: a chorus pasted from another bakes to the same native curve', () => {
  it('bakeLane of a lane with CHORUS 3 pasted from CHORUS: the two native polylines agree within twice the error target', () => {
    load([lane('a', copy(A0))]);
    copyRange(CHORUS, visibleRangeLanes(), true);
    expect(pasteRangeInto(CHORUS3, 'once', visibleRangeLanes(), undefined, true).lanes).toBe(1);
    const tr = byId('a');
    const D = float32(60);
    const snap: EvalSnapshot = { evaluatorVersion: EVALUATOR_VERSION, songId: 'rc', songTitle: 'RC', durationSeconds: D, timing: { beatDur: 0.5 }, tracks: [{ id: tr.id, name: tr.name, smooth: tr.smooth, keys: tr.keys }], groups: [], moods: [], capturedAt: '' };
    const target = 1e-3;
    const baked = bakeLane(snap, tr.id, { durationSeconds: D, errorTarget: target });
    const nk = baked.nativeKeys;
    const at = (t: number) => {
      const x = t / D;
      let i = 0;
      while (i + 2 < nk.length && nk[i + 1][0] < x) i++;
      const [x0, y0] = nk[i], [x1, y1] = nk[i + 1];
      return y0 + (y1 - y0) * Math.max(0, Math.min(1, (x - x0) / (x1 - x0)));
    };
    // CHORUS is 8–16 s, CHORUS 3 24–32 s: 2,000 points across each interior
    let worst = 0;
    for (let s = 1; s <= 2000; s++) { const t = 8 + (8 * s) / 2001; worst = Math.max(worst, Math.abs(at(t) - at(t + 16))); }
    expect(worst).toBeLessThanOrEqual(2 * target);
    expect(songEnd()).toBe(120);
  });
});

describe('0.25.0 final review (L-SPAN X5): REPEAT TO FILL across a Beat-1 anchor that makes a bar longer than the clip', () => {
  // a Beat-1 anchor at 36.25 s: the drawn downbeats run 64, 68, 72.5, 76.5, 80.5 — the bar 68–72.5 is 4.5 beats
  const DIM = lin([[0, 0.1], [60, 0.2], [61, 0.9], [62, 0.3], [63, 0.7], [64, 0.1], [80, 0.5], [120, 0.5]]).map((k): KfPoint => (k[0] === 62 ? [62, 0.3, 'smooth'] : k));
  const BARS: RangeSpan = { from: 64, to: 80.5, label: 'bars 17–20', section: false };
  const setup = (more: KfTrack[] = []) => {
    load([lane('dim', copy(DIM)), ...more]);
    E.A!.tempoMap = [{ start: 0, bpm: 120 }, { start: 35, bpm: 120, anchor: 36.25 }];
    expect(downbeatsIn(E.A!, 56, 84)).toEqual([56, 60, 64, 68, 72.5, 76.5, 80.5]);
  };
  const check = (how: string) => {
    const ks = byId('dim').keys;
    // copy 1 holds its last value (0.1) flat to the long bar's downbeat, and copy 2 cuts in there, as LOOP does
    expect(ks.filter((k) => k[0] === 72.5).map((k) => k[1]), how).toEqual([0.1, 0.2]);
    expect(ks.filter((k) => k[0] > 72 && k[0] < 72.5), how).toEqual([]);
    for (const x of [72.001, 72.25, 72.499]) expect(sampleKeys(ks, x, false), `${how} held at ${x}`).toBe(0.1);
    for (const [s, to] of [[64, 68], [68, 72], [72.5, 76.5], [76.5, 80.5]]) for (let x = s + 0.125; x < to; x += 0.125) expect(sampleKeys(ks, x, false), `${how} copy at ${x}`).toBeCloseTo(sampleKeys(DIM, 60 + x - s, false), 12);
    ks.slice(0, -1).forEach((k, i) => expect(typeof k[2], `${how} key ${i} at ${k[0]}`).toBe('string'));
  };

  it('a range clip: the gap is held, not faded across (0.15 at 72.25)', () => {
    setup();
    copyRange({ from: 60, to: 64, label: 'bar 16', section: false }, visibleRangeLanes(), true);
    const d0 = undoDepth();
    expect(pasteRangeInto(BARS, 'repeat', visibleRangeLanes(), undefined, true).lanes).toBe(1);
    expect(undoDepth()).toBe(d0 + 1);
    check('range clip');
  });

  it('a key clip: the same', () => {
    setup();
    copyKeys(byId('dim').keys.filter((k) => k[0] >= 60 && k[0] <= 64), undefined, true);
    const d0 = undoDepth();
    expect(pasteRangeInto(BARS, 'repeat', visibleRangeLanes(), undefined, true).lanes).toBe(1);
    expect(undoDepth()).toBe(d0 + 1);
    check('key clip');
  });

  // 0.26.0 (W1-PLANCOPIES): a key clip of TWO lanes whose copied keys span less than the clip takes the planCopies
  // path, not tileClip's — and there nothing was written between a copy's whole end and the next start, so DIM played
  // its OLD value across the long bar's gap (0.3000 / 0.3063 / 0.3125 at 72.001 / 72.25 / 72.499) while the one-lane
  // cases above held 0.1. HUE, whose extent (61–63) ends before the clip's end, keeps its own keys between its copies
  // by design — its copy 2 is 69–71, its copy 3 73.5–75.5, and between them its old segment 64 → 80 stands
  const HUE = lin([[0, 0.5], [61, 0.9], [62, 0.2], [63, 0.8], [64, 0.5], [80, 0.55], [120, 0.55]]);
  it('a key clip of two lanes (DIM + HUE): DIM holds its last value flat to the next start, HUE keeps its own keys between its copies', () => {
    setup([lane('hue', copy(HUE))]);
    copyKeys([...byId('dim').keys.filter((k) => k[0] >= 60 && k[0] <= 64), ...byId('hue').keys.filter((k) => k[0] >= 61 && k[0] <= 63)], undefined, true);
    const d0 = undoDepth();
    expect(pasteRangeInto(BARS, 'repeat', visibleRangeLanes(), undefined, true).lanes).toBe(2);
    expect(undoDepth()).toBe(d0 + 1);
    check('key clip of two lanes');
    const hue = byId('hue').keys;
    // copy 2 leaves 71 on HUE's old value there, copy 3 arrives at 73.5 on it: the old segment between, untouched
    expect(hue.filter((k) => k[0] >= 71 && k[0] <= 73.5).map((k) => [k[0], k[1]])).toEqual([[71, 0.8], [71, 0.521875], [73.5, 0.5296875], [73.5, 0.9]]);
    for (const x of [72.001, 72.25, 72.499]) expect(sampleKeys(hue, x, false), `HUE its own at ${x}`).toBeCloseTo(sampleKeys(HUE, x, false), 12);
    for (const s of [64, 68, 72.5, 76.5]) for (let x = s + 1.125; x < s + 3; x += 0.125) expect(sampleKeys(hue, x, false), `HUE copy at ${x}`).toBeCloseTo(sampleKeys(HUE, 60 + x - s, false), 12);
    hue.slice(0, -1).forEach((k, i) => expect(typeof k[2], `HUE key ${i} at ${k[0]}`).toBe('string'));
  });
});
