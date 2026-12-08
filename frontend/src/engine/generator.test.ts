import { beforeEach, describe, expect, it } from 'vitest';
import { analysisKeys, applyKeys, behaviorConfig, behaviorKeys, compress, currentRange, DEFAULT_BEHAVIOR, DEFAULT_DRUMS, DEFAULT_SHAPE, drumKeys, noise, previewKeys, shapeKeys, useGenerator, waveValue } from './generator';
import { cfg } from './curves';
import { sampleKeys } from './keyframes';
import { undo } from './notes';
import { E, setActiveSong, songDataFor, type KfTrack } from './state';
import { useApp } from '@/store/app';
import { seekTo, useTransport } from './clock';
import type { Analysis } from './analysis';

function fakeAnalysis(): Analysis {
  const n = 600; // 20 s at 30 fps, 120 BPM → 40 beats
  const energy = new Float32Array(n).map((_, i) => i / n);
  const C = { full: energy, low: energy, bass: energy, mid: energy, high: energy, pitch: energy, energy, brightness: energy, vocal: energy, density: energy };
  const beats = Array.from({ length: 40 }, (_, i) => i * 0.5);
  return {
    dur: 20, sr: 44100, C, pitchData: new Float32Array(0), wpk: new Float32Array(0), flux: new Float32Array(n), bpm: 120, beatDur: 0.5, beats, downbeats: beats.filter((_, i) => i % 4 === 0),
    events: { KICK: [{ t: 1, dur: 0.1, intensity: 1, curve: [] }, { t: 3, dur: 0.1, intensity: 0.5, curve: [] }], SNARE: [{ t: 2, dur: 0.1, intensity: 0.8, curve: [] }], HAT: [] }, allEvents: [],
    sections: [{ start: 0, end: 8, e: 0.2, name: 'A', color: '#7dd8ff' }, { start: 8, end: 20, e: 0.8, name: 'B', color: '#ff4d8f' }], bassNotes: [], totalBeats: 40,
  } as Analysis;
}

let tr: KfTrack;

beforeEach(() => {
  const i = useApp.getState().addSong({ name: 'G', dur: 20, bpm: 120, nEv: 0, source: '' });
  const song = useApp.getState().songs[i];
  const d = songDataFor(song.id);
  d.analysis = fakeAnalysis();
  d.kfTracks = [{ id: 'kt1', name: 'Beam', addr: '', color: '#fff', smooth: true, keys: [[0, 0.2], [40, 0.2]] }];
  setActiveSong(song.id);
  tr = E.kfTracks[0];
  useApp.setState({ kfSel: 'kt1', secIdx: 0 });
  useTransport.setState({ loopA: null, loopB: null });
  useGenerator.setState({ source: 'shape', shape: DEFAULT_SHAPE(), drums: DEFAULT_DRUMS(), analysis: { lane: 'ENERGY', everyBeats: 2 }, behavior: DEFAULT_BEHAVIOR(), rangeMode: 'section', custom: { from: 0, to: 16 }, blend: 'replace' });
  useApp.setState({ selLane: 'ENERGY', blendLane: 'none' });
  delete E.laneCfg.ENERGY;
  delete E.laneCfg.KICK;
});

describe('shapes', () => {
  it('wave values stay in 0–1 and hit the expected corners', () => {
    const s = DEFAULT_SHAPE();
    expect(waveValue({ ...s, wave: 'sine' }, 0)).toBeCloseTo(0);
    expect(waveValue({ ...s, wave: 'sine' }, 0.5)).toBeCloseTo(1);
    expect(waveValue({ ...s, wave: 'square' }, 0.25)).toBe(1);
    expect(waveValue({ ...s, wave: 'square' }, 0.75)).toBe(0);
    expect(waveValue({ ...s, wave: 'saw' }, 0.3)).toBeCloseTo(0.3);
    expect(waveValue({ ...s, wave: 'triangle' }, 0.25)).toBeCloseTo(0.5);
    expect(waveValue({ ...s, wave: 'pulse', pulseWidth: 0.25 }, 0.1)).toBe(1);
    expect(waveValue({ ...s, wave: 'pulse', pulseWidth: 0.25 }, 0.4)).toBe(0);
    expect(waveValue({ ...s, wave: 'step', steps: 4 }, 0.9)).toBe(1);
    for (let i = 0; i < 50; i++) { const v = noise(7, i); expect(v).toBeGreaterThanOrEqual(0); expect(v).toBeLessThan(1); }
    expect(noise(7, 3)).toBe(noise(7, 3));
    expect(noise(7, 3)).not.toBe(noise(8, 3));
  });

  it('a sine over 8 beats at 4 beats/cycle peaks mid-cycle within min/max, closing at the range end', () => {
    const keys = shapeKeys({ ...DEFAULT_SHAPE(), min: 0.2, max: 0.8 }, { from: 0, to: 8 });
    expect(keys[0][0]).toBe(0);
    expect(keys[keys.length - 1][0]).toBe(8);
    expect(Math.max(...keys.map((k) => k[1]))).toBeCloseTo(0.8, 2);
    expect(Math.min(...keys.map((k) => k[1]))).toBeCloseTo(0.2, 2);
    expect(sampleKeys(keys, 2)).toBeCloseTo(0.8, 1);   // half a cycle in
    expect(keys.every((k) => k[2] === 'smooth')).toBe(true);
  });

  it('square and step shapes are stepped keys; saw resets each cycle', () => {
    const sq = shapeKeys({ ...DEFAULT_SHAPE(), wave: 'square', cycleBeats: 2 }, { from: 0, to: 4 });
    expect(sq.every((k) => k[2] === 'stepped')).toBe(true);
    expect(sampleKeys(sq, 0.5)).toBe(1);
    expect(sampleKeys(sq, 1.5)).toBe(0);
    expect(sampleKeys(sq, 2.5)).toBe(1);
    const saw = shapeKeys({ ...DEFAULT_SHAPE(), wave: 'saw', cycleBeats: 4 }, { from: 0, to: 8 });
    expect(sampleKeys(saw, 2)).toBeCloseTo(0.5, 1);
    expect(sampleKeys(saw, 3.999)).toBeGreaterThan(0.9);
    expect(sampleKeys(saw, 4.05)).toBeLessThan(0.1);
  });
});

describe('drums and analysis', () => {
  it('builds an envelope per hit that peaks at the hit and decays over the release', () => {
    const keys = drumKeys(E.A!, { ...DEFAULT_DRUMS(), source: 'KICK', hold: 0, release: 1, byIntensity: true }, { from: 0, to: 40 });
    // kicks at 1 s and 3 s → beats 2 and 6
    expect(sampleKeys(keys, 2, false)).toBeCloseTo(1, 1);
    expect(sampleKeys(keys, 2.5, false)).toBeCloseTo(0.5, 1);
    expect(sampleKeys(keys, 3.2, false)).toBeCloseTo(0, 1);
    expect(sampleKeys(keys, 6, false)).toBeCloseTo(0.5, 1);        // half-strength hit
    expect(drumKeys(E.A!, { ...DEFAULT_DRUMS(), source: 'HAT' }, { from: 0, to: 40 })).toEqual([]);
    expect(drumKeys(E.A!, { ...DEFAULT_DRUMS(), source: 'ALL' }, { from: 0, to: 40 }).length).toBeGreaterThan(3);
    expect(compress([[0, 0], [1, 0.5], [2, 1], [3, 1], [4, 1]] as never)).toEqual([[0, 0], [2, 1], [4, 1]]);
  });

  it('bakes a CURVE LAB behaviour: envelope follow with the lane easing, or an override', () => {
    // ENERGY ramps 0 → 1 over the song; the lane's default easing is easeOutCubic
    const spec = { ...DEFAULT_BEHAVIOR(), lane: 'ENERGY' };
    expect(behaviorConfig(spec).behavior).toBe('Envelope Follow');
    expect(behaviorConfig(spec).easing).toBe('easeOutCubic');
    const eased = behaviorKeys(E.A!, spec, { from: 0, to: 16 });
    expect(eased[0][0]).toBe(0);
    expect(eased[eased.length - 1][0]).toBe(16);
    expect(sampleKeys(eased, 8, false)).toBeGreaterThan(0.2);           // eased above the raw 0.2
    // linear override → the ramp compresses to its two corners
    const lin = behaviorKeys(E.A!, { ...spec, easing: 'linear' }, { from: 0, to: 16 });
    expect(lin.length).toBeLessThanOrEqual(3);
    expect(sampleKeys(lin, 16, false)).toBeCloseTo(0.4, 1);
    // min / max mapping
    const mapped = behaviorKeys(E.A!, { ...spec, easing: 'linear', min: 0.5, max: 1 }, { from: 0, to: 16 });
    expect(mapped[0][1]).toBeCloseTo(0.5, 2);
    // the override never touches the lane's CURVE LAB config
    expect(cfg('ENERGY').easing).toBe('easeOutCubic');
  });

  it('bakes beat pulses with their peaks, step sequences as stepped keys, and follows CURVE LAB edits', () => {
    const pulses = behaviorKeys(E.A!, { ...DEFAULT_BEHAVIOR(), lane: 'KICK', behavior: 'Beat Pulse', easing: 'linear' }, { from: 0, to: 8 });
    expect(pulses.length).toBeGreaterThan(8);                               // a peak + decay per beat
    expect(sampleKeys(pulses, 4, false)).toBeCloseTo(0.9, 1);               // events lane pulses at 0.9
    expect(sampleKeys(pulses, 4.8, false)).toBeLessThan(0.3);
    const steps = behaviorKeys(E.A!, { ...DEFAULT_BEHAVIOR(), lane: 'ENERGY', behavior: 'Step Sequence', easing: 'linear' }, { from: 0, to: 8 });
    expect(steps.every((k) => k[2] === 'stepped')).toBe(true);
    // editing the lane in CURVE LAB changes what 'AS IN CURVE LAB' bakes
    cfg('KICK').behavior = 'Section Ramp';
    cfg('KICK').easing = 'linear';
    const ramp = behaviorKeys(E.A!, { ...DEFAULT_BEHAVIOR(), lane: 'KICK' }, { from: 0, to: 16 });
    expect(sampleKeys(ramp, 0, false)).toBeCloseTo(0, 1);
    expect(sampleKeys(ramp, 15.9, false)).toBeGreaterThan(0.9);            // section A spans beats 0–16
    useGenerator.setState({ source: 'behavior', behavior: { ...DEFAULT_BEHAVIOR(), lane: 'KICK' } });
    expect(previewKeys().length).toBe(ramp.length);
  });

  it('samples an analysis lane every N beats inside the range', () => {
    const keys = analysisKeys(E.A!, { lane: 'ENERGY', everyBeats: 4 }, { from: 8, to: 24 });
    expect(keys.map((k) => k[0])).toEqual([8, 12, 16, 20, 24]);
    expect(keys[0][1]).toBeLessThan(keys[4][1]);                  // the fake energy ramps up
  });
});

describe('range and apply', () => {
  it('range follows the playhead section, the loop or a custom span', () => {
    expect(currentRange()).toEqual({ from: 0, to: 16 });          // section A = 0–8 s = beats 0–16
    // (updated for 0.25.0: SECTION is the section the PLAYHEAD is in as KEYFRAMES draws it — on its bar with SNAP —
    // with secIdx only standing in outside every section; this moved secIdx alone)
    useApp.setState({ secIdx: 1 });
    seekTo(9);
    expect(currentRange()).toEqual({ from: 16, to: 40 });
    seekTo(0);
    useGenerator.setState({ rangeMode: 'loop' });
    expect(currentRange()).toEqual({ from: 0, to: 40 });          // no loop points → whole song
    useTransport.setState({ loopA: 2, loopB: 4 });
    expect(currentRange()).toEqual({ from: 4, to: 8 });
    useGenerator.setState({ rangeMode: 'custom', custom: { from: 30, to: 10 } });
    expect(currentRange()).toEqual({ from: 10, to: 30 });
  });

  it('APPLY replaces keys inside the range, keeps the rest, and Ctrl-Z brings the old keys back', () => {
    useGenerator.setState({ rangeMode: 'custom', custom: { from: 8, to: 16 } });
    const keys = previewKeys();
    const n = applyKeys(tr, keys, { from: 8, to: 16 });
    expect(n).toBe(keys.length);
    expect(tr.keys[0]).toEqual([0, 0.2]);
    expect(tr.keys[tr.keys.length - 1]).toEqual([40, 0.2]);
    expect(tr.keys.filter((k) => k[0] > 8 && k[0] < 16).length).toBeGreaterThan(4);
    expect(undo()).toBe(true);
    expect(E.kfTracks[0].keys).toEqual([[0, 0.2], [40, 0.2]]);
  });

  it('ADD blends the shape on top of the existing curve', () => {
    const shape = { ...DEFAULT_SHAPE(), wave: 'square' as const, cycleBeats: 4, min: 0, max: 0.5 };
    const keys = shapeKeys(shape, { from: 0, to: 4 });
    applyKeys(tr, keys, { from: 0, to: 4 }, 'add');
    expect(sampleKeys(tr.keys, 1)).toBeCloseTo(0.7, 2);           // 0.2 existing + 0.5 high half
    expect(sampleKeys(tr.keys, 3)).toBeCloseTo(0.2, 2);           // low half adds nothing
  });
});

// ---------- the gallery (engine/kfGen) inside the GENERATOR ----------

import { applyGenerator, paramsFor, pickGenerator, rangeFallback, setCurveParam, setGenParam, setModifier } from './generator';
import { selectKeys } from './drawKf';

describe('the gallery, with the original sources untouched', () => {
  beforeEach(() => {
    useGenerator.setState({ gen: null, params: {}, mods: [], modsBy: {} });
    selectKeys([]);
    E.kfZoom = 1;
    E.kfOff = 0;
  });

  it('with no gallery generator and no modifier, previewKeys is exactly what the source always made', () => {
    const st = useGenerator.getState();
    expect(st.gen).toBeNull();
    // (0.25.0: currentRange is null only for RANGE with no KEYFRAMES range — SECTION always has one)
    expect(previewKeys()).toEqual(shapeKeys(st.shape, currentRange()!));
    useGenerator.setState({ source: 'drums' });
    expect(previewKeys()).toEqual(drumKeys(E.A!, DEFAULT_DRUMS(), currentRange()!));
    useGenerator.setState({ source: 'analysis' });
    // (updated for generator-7: the analysis source's keys used to go out without a mode — they now carry
    // the one this smooth lane always played them with, every key but the last)
    const a = analysisKeys(E.A!, { lane: 'ENERGY', everyBeats: 2 }, currentRange()!);
    expect(previewKeys()).toEqual(a.map((k, i) => (i < a.length - 1 ? [k[0], k[1], 'smooth'] : k)));
  });

  it('picking an original wave sets gen null and the wave; a gallery generator sets gen; each keeps its own modifiers', () => {
    expect(pickGenerator('square')).toBe(true);
    expect(useGenerator.getState()).toMatchObject({ gen: null, source: 'shape', shape: { wave: 'square' } });
    setModifier('invert', { on: true });
    expect(pickGenerator('euclidean')).toBe(true);
    expect(useGenerator.getState().gen).toBe('euclidean');
    expect(useGenerator.getState().mods).toEqual([]);             // the euclidean's own (none yet)
    setModifier('quantize', { on: true, p: { levels: 3 } });
    pickGenerator('square');
    expect(useGenerator.getState().mods.map((m) => m.kind)).toEqual(['invert']);
    pickGenerator('euclidean');
    expect(useGenerator.getState().mods).toEqual([{ kind: 'quantize', on: true, p: { levels: 3 } }]);
    expect(pickGenerator('no-such-thing')).toBe(false);
    // an original source's settings live in its spec: LYRICS › KEYS reads the same drums spec it always did
    pickGenerator('lyrics');
    setGenParam('lyrics', 'release', 2.5);
    expect(useGenerator.getState().drums.release).toBe(2.5);
    expect(paramsFor('lyrics').release).toBe(2.5);
    // a gallery generator's settings are kept by id
    setGenParam('euclidean', 'pulses', 7);
    expect(useGenerator.getState().params.euclidean).toEqual({ pulses: 7 });
    expect(paramsFor('euclidean').pulses).toBe(7);
  });

  it('a CURVE LAB shape dropped on the GENERATOR selects WAVES › CURVE with it; a behaviour selects BEHAVIOR on its lane', () => {
    setCurveParam({ kind: 'easing', name: 'easeOutBounce' });
    expect(useGenerator.getState().gen).toBe('curve');
    expect(paramsFor('curve').shape).toEqual({ kind: 'easing', name: 'easeOutBounce' });
    useGenerator.setState({ rangeMode: 'custom', custom: { from: 0, to: 8 } });
    const keys = previewKeys();
    expect(keys[0][0]).toBe(0);
    expect(keys[keys.length - 1][0]).toBe(8);
    setCurveParam({ kind: 'behavior', lane: 'KICK' });
    expect(useGenerator.getState()).toMatchObject({ gen: null, source: 'behavior', behavior: { lane: 'KICK' } });
  });

  it('RANGE › SELECTION is the span of the selected keys, VIEW the beats KEYFRAMES shows', () => {
    useGenerator.setState({ rangeMode: 'selection' });
    expect(currentRange()).toEqual({ from: 0, to: 40 });          // nothing selected: the whole song
    expect(rangeFallback()).toMatch(/select two keys/);
    tr.keys = [[0, 0.2], [6, 0.5], [22.5, 0.9], [40, 0.2]];
    selectKeys([tr.keys[1], tr.keys[2]]);
    expect(currentRange()).toEqual({ from: 6, to: 22.5 });
    expect(rangeFallback()).toBeNull();
    useGenerator.setState({ rangeMode: 'view' });
    E.kfZoom = 4;
    E.kfOff = 10;
    expect(currentRange()).toEqual({ from: 10, to: 20 });
  });

  it('APPLY of a gallery generator writes its normalised keys in one undo step; MAX and MIN keep the higher / lower curve', () => {
    pickGenerator('constant');
    setGenParam('constant', 'value', 0.7);
    useGenerator.setState({ rangeMode: 'custom', custom: { from: 8, to: 16 } });
    const want = previewKeys();
    expect(want).toEqual([[8, 0.7, 'linear'], [16, 0.7]]);
    expect(applyGenerator(tr)).toBe(true);
    // (updated for generator-1: this pinned [[0,0.2],[8,0.7,'linear'],[16,0.7],[40,0.2]] — the lane then ramped
    // 0.2 → 0.7 over 0–8 and eased 0.7 → 0.2 over 16–40, OUTSIDE the range. Now it arrives at 8 and leaves 16
    // exactly as it did: a cut in, the constant, a cut back, the lane's own smooth segment on to 40.)
    expect(tr.keys).toEqual([[0, 0.2], [8, 0.2, 'linear'], [8, 0.7, 'linear'], [16, 0.7, 'linear'], [16, 0.2, 'smooth'], [40, 0.2]]);
    expect(undo()).toBe(true);
    expect(E.kfTracks[0].keys).toEqual([[0, 0.2], [40, 0.2]]);
    tr = E.kfTracks[0];
    // MAX: the lane (0.2) is lower than 0.7 everywhere in the range; MIN keeps the lane
    useGenerator.setState({ blend: 'max' });
    applyGenerator(tr);
    expect(sampleKeys(tr.keys, 12, tr.smooth)).toBeCloseTo(0.7, 3);
    undo();
    tr = E.kfTracks[0];
    useGenerator.setState({ blend: 'min' });
    applyGenerator(tr);
    expect(sampleKeys(tr.keys, 12, tr.smooth)).toBeCloseTo(0.2, 3);
    expect(tr.keys.every((k, i) => i === 0 || k[0] >= tr.keys[i - 1][0])).toBe(true);
  });

  it('modifiers run on the original sources too, their keys given the target lane\'s own ease first', () => {
    useGenerator.setState({ source: 'analysis', rangeMode: 'custom', custom: { from: 0, to: 8 } });
    const plain = previewKeys();
    // (updated for generator-7: this pinned mode-less keys — they now carry the smooth this lane played them with)
    expect(plain.slice(0, -1).every((k) => k[2] === 'smooth')).toBe(true);
    setModifier('invert', { on: true });
    const inv = previewKeys();
    expect(inv.slice(0, -1).every((k) => k[2] === 'smooth')).toBe(true);   // the lane plays them smooth: so do the modifiers
    for (let b = 0; b <= 8; b += 0.25) expect(sampleKeys(inv, b, true)).toBeCloseTo(1 - sampleKeys(plain, b, true), 6);
  });
});

describe('choosing an original source the old way', () => {
  it('updateGenerator({ source }) takes over from a gallery generator, and each keeps its own modifiers', () => {
    useGenerator.setState({ gen: null, params: {}, mods: [], modsBy: {} });
    pickGenerator('euclidean');
    setModifier('invert', { on: true });
    updateGenerator({ source: 'behavior' });
    expect(useGenerator.getState()).toMatchObject({ gen: null, source: 'behavior', mods: [] });
    updateGenerator({ rangeMode: 'song' });                        // a patch without a source leaves the choice alone
    expect(useGenerator.getState().source).toBe('behavior');
    pickGenerator('euclidean');
    expect(useGenerator.getState().mods.map((m) => m.kind)).toEqual(['invert']);
  });
});

import { updateGenerator } from './generator';

// ---------- found in review ----------

import { emptyReason, pickBehaviorLane } from './generator';
import { selectedKeys } from './drawKf';
import { logEntries } from '@/log/log';

describe('the GENERATOR, found in review', () => {
  beforeEach(() => {
    useGenerator.setState({ gen: null, params: {}, mods: [], modsBy: {} });
    selectKeys([]);
    E.kfZoom = 1;
    E.kfOff = 0;
  });
  const onGrid = (b: number) => Math.round(b * 1000) / 1000 === b;

  it('every RANGE is on the 1e-3 grid and inside the song, even when the song ends between two grid lines (generator-2)', () => {
    E.A!.totalBeats = 39.9876;                                       // a tempo-mapped song ends where it ends
    const tb = E.A!.totalBeats;
    tr.keys = [[0, 0.2, 'linear'], [39, 0.2]];
    const modes = ['song', 'loop', 'section', 'custom', 'selection', 'view'] as const;
    // section B runs to the song's end (0.25.0: SECTION is the playhead's section — the playhead goes into B too)
    useApp.setState({ secIdx: 1 });
    seekTo(9);
    useGenerator.setState({ custom: { from: 10.12345, to: 39.99 } });
    for (const m of modes) {
      useGenerator.setState({ rangeMode: m });
      const r = currentRange()!;
      expect(onGrid(r.from) && onGrid(r.to), `${m}: ${r.from}–${r.to}`).toBe(true);
      expect(r.from >= 0 && r.to <= tb && r.from <= r.to, `${m}: ${r.from}–${r.to} inside the song`).toBe(true);
    }
    seekTo(0);
    // RAMP DOWN then CONSTANT 0.5 over the whole song: the constant is a constant, at most a cut on any beat
    useGenerator.setState({ rangeMode: 'song' });
    pickGenerator('ramp');
    setGenParam('ramp', 'a', 1);
    setGenParam('ramp', 'b', 0);
    applyGenerator(tr);
    pickGenerator('constant');
    setGenParam('constant', 'value', 0.5);
    applyGenerator(tr);
    applyGenerator(tr);
    expect(sampleKeys(tr.keys, 20, tr.smooth)).toBeCloseTo(0.5, 9);
    for (let i = 2; i < tr.keys.length; i++) expect(tr.keys[i][0] === tr.keys[i - 1][0] && tr.keys[i][0] === tr.keys[i - 2][0], `three keys on ${tr.keys[i][0]}`).toBe(false);
    expect(tr.keys.every((k) => k[0] <= tb)).toBe(true);
  });

  it('ANALYSIS ends on the range end with every key saying how it plays, and APPLY leaves the lane after it alone (generator-7)', () => {
    tr.keys = [[0, 0.2, 'linear'], [30, 0.9, 'linear'], [40, 0.1]];
    const before = tr.keys.map((k) => [...k] as KfPoint);
    useGenerator.setState({ source: 'analysis', analysis: { lane: 'ENERGY', everyBeats: 2 }, rangeMode: 'custom', custom: { from: 8.123, to: 23.877 } });
    const keys = previewKeys();
    expect(keys[0][0]).toBe(8.123);
    expect(keys[keys.length - 1][0]).toBe(23.877);                  // it stopped at 22.123 and left a gap
    expect(keys.slice(0, -1).every((k) => k[2] === 'smooth')).toBe(true);   // what the smooth lane played them as
    applyGenerator(tr);
    for (let b = 24; b <= 40; b += 0.25) expect(sampleKeys(tr.keys, b, tr.smooth), `beat ${b}`).toBeCloseTo(sampleKeys(before, b, tr.smooth), 2);
    for (let b = 0; b < 8.1; b += 0.25) expect(sampleKeys(tr.keys, b, tr.smooth), `beat ${b}`).toBeCloseTo(sampleKeys(before, b, tr.smooth), 2);
  });

  it('after APPLY the written keys are the selection — so RANGE › SELECTION stays put and Delete has real keys to delete (generator-8)', () => {
    tr.keys = [[0, 0.2, 'linear'], [6, 0.5, 'linear'], [10, 0.1, 'linear'], [22.5, 0.9, 'linear'], [40, 0.2]];
    selectKeys([tr.keys[1], tr.keys[3]]);
    useGenerator.setState({ rangeMode: 'selection' });
    expect(currentRange()).toEqual({ from: 6, to: 22.5 });
    pickGenerator('constant');
    expect(applyGenerator(tr)).toBe(true);
    const sel = selectedKeys();
    expect(sel.length).toBeGreaterThanOrEqual(2);
    expect(sel.every((k) => tr.keys.includes(k))).toBe(true);        // no key that is in no lane
    expect(currentRange()).toEqual({ from: 6, to: 22.5 });
  });

  it('a generator that would write hundreds of thousands of keys writes none and says why; a big one with DEPTH FADE does not crash (generator-10)', () => {
    E.A!.totalBeats = 4000;
    useGenerator.setState({ rangeMode: 'custom', custom: { from: 0, to: 4000 } });
    pickGenerator('strobe');
    setGenParam('strobe', 'rate', 1 / 32);
    expect(previewKeys()).toEqual([]);
    expect(emptyReason()).toMatch(/too many keys/);
    expect(applyGenerator(tr)).toBe(false);
    // 2000 beats at 1/32 = 128,000 keys: under the cap, and DEPTH FADE used to overflow the stack on it
    useGenerator.setState({ custom: { from: 0, to: 2000 } });
    setModifier('fade', { on: true, p: { in: 8, out: 8 } });
    const keys = previewKeys();
    expect(keys.length).toBeGreaterThan(100000);
  });

  it('a behaviour dropped on the GENERATOR bakes as CURVE LAB shapes it; a lane BEHAVIOR cannot bake is refused with a log line (generator-11, dragdrop-4)', () => {
    useGenerator.setState({ source: 'behavior', behavior: { lane: 'KICK', behavior: 'Beat Pulse', easing: 'linear', min: 0.3, max: 0.8, detail: 0.05 } });
    setCurveParam({ kind: 'behavior', lane: 'ENERGY' });
    expect(useGenerator.getState()).toMatchObject({ gen: null, source: 'behavior', behavior: { lane: 'ENERGY', behavior: 'lane', easing: 'lane', min: 0, max: 1, detail: 0.01 } });
    pickGenerator('sine');
    const was = useGenerator.getState();
    const n = logEntries().length;
    expect(pickBehaviorLane('LYRICS')).toBe(false);
    setCurveParam({ kind: 'behavior', lane: 'LYRICS' });
    expect(useGenerator.getState()).toBe(was);                      // nothing changed
    expect(logEntries().slice(n).filter((e) => e.level === 'warn' && /LYRICS/.test(e.msg)).length).toBe(2);
  });
});

import type { KfPoint } from './state';

// ---------- 0.23.1 R4.1: SWING through the app gets the song's grid ----------

import { applyTempoMap } from './tempoMap';

/**
 * Round 1 taught the SWING modifier to phase its pairs from the song's anchored grid when it is handed the
 * song — but previewKeys, which feeds both the GENERATOR's preview and APPLY, handed it nothing, so in the
 * app the swing still counted from beat 0. The case is kfGen/swingGrid.test.ts's, driven through the stores.
 */
describe('SWING through the GENERATOR swings on the song\'s anchored grid (R4.1)', () => {
  beforeEach(() => {
    useGenerator.setState({ gen: null, params: {}, mods: [], modsBy: {} });
    selectKeys([]);
    // 120 BPM with Beat 1 at 0, re-anchored at 10.2 s (beat 20.4): from there the half-beats fall on x.4 / x.9
    applyTempoMap(E.A!, [{ start: 0, bpm: 120, anchor: 0 }, { start: 10.2, bpm: 120, anchor: 10.2 }]);
    pickGenerator('euclidean');
    for (const [k, v] of Object.entries({ pulses: 8, steps: 8, step: 0.5, decay: 0 })) setGenParam('euclidean', k, v);
    setModifier('swing', { on: true, p: { amount: 0.62, grid: '8' } });
    useGenerator.setState({ rangeMode: 'custom', custom: { from: 16.4, to: 24.4 } });
  });
  /** where the hits start: the keys that go up (a gate's key on the hit is 'stepped' at the hit's level) */
  const onsets = (keys: readonly KfPoint[]) => keys.filter((k) => k[1] > 0).map((k) => k[0]);
  // before the marker the pairs are the whole beats (17.4 and 17.9 sit inside 17 … 18 and swing as they always
  // did); from beat 20.4 they are 20.4 … 21.4, 21.4 … 22.4 …: the hit ON the beat stays, the off-beat moves to x.4 + 0.62
  const SWUNG = [16.4, 16.924, 17.496, 17.924, 18.496, 18.924, 19.496, 19.924, 20.4, 21.02, 21.4, 22.02, 22.4, 23.02, 23.4, 24.02];

  it('the preview: after the marker the on-beat 21.4 stays and the off-beat 21.9 goes to 22.02 (it was 21.496 / 21.924)', () => {
    const keys = previewKeys();
    expect(onsets(keys)).toEqual(SWUNG);
    expect(keys.every((k) => Math.round(k[0] * 1000) / 1000 === k[0])).toBe(true);
  });

  it('APPLY writes exactly what the preview showed, in one undo step', () => {
    const want = previewKeys();
    tr.keys = [[0, 0, 'linear'], [40, 0]];
    expect(applyGenerator(tr)).toBe(true);
    expect(onsets(tr.keys.filter((k) => k[0] >= 16.4 && k[0] <= 24.4))).toEqual(SWUNG);
    for (const k of want) expect(tr.keys.some((x) => x[0] === k[0] && x[1] === k[1])).toBe(true);
    expect(undo()).toBe(true);
    expect(E.kfTracks[0].keys).toEqual([[0, 0, 'linear'], [40, 0]]);
  });

  it('a song with no anchor swings exactly as it always did (pairs from beat 0)', () => {
    applyTempoMap(E.A!, [{ start: 0, bpm: 120 }]);
    const keys = previewKeys();
    // every hit on x.4 / x.9 of a whole-beat pair: x.4 → x + 0.4 · 1.24, x.9 → x.62 + 0.4 · 0.76 (the first key keeps the range's start)
    expect(onsets(keys)).toEqual([16.4, 16.924, 17.496, 17.924, 18.496, 18.924, 19.496, 19.924, 20.496, 20.924, 21.496, 21.924, 22.496, 22.924, 23.496, 23.924]);
  });
});
