/**
 * 0.25.0 — GENERATOR › RANGE, and SECTION / LOOP on the bar with SNAP (spec §9). RANGE writes into the KEYFRAMES range
 * and leaves it there (the written keys are not selected: a range and a key selection never exist together); with no
 * range it writes nothing and says why. SECTION is the section that claims the playhead (from the earlier of its own
 * start and its bar line: a jump to either names it), written on its bar; LOOP's points go to their bar lines, and
 * SELECTION with no keys stands in with the range. Every other mode resolves as 0.24 did. APPLY twice is a no-op, and an
 * APPLY with other settings after the first leaves the lane outside the range as the first did (review H1, H2).
 * The song is FATHOM-like: 180 BPM, Beat 1 at 2.1333 s, a section every 6 s — every raw start off its bar line.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { applyGenerator, currentRange, DEFAULT_BEHAVIOR, DEFAULT_DRUMS, DEFAULT_SHAPE, emptyReason, NO_KF_RANGE, pickGenerator, previewKeys, rangeFallback, rangeInfo, setGenParam, shapeKeys, updateGenerator, useGenerator, type GenRange, type RangeMode } from './generator';
import { blendKeys } from './kfGen/blend';
import { activeKfRange, kfUi, rangeLabelOf, selectedKeys, selectKey, selectKeys, setKfRange } from './drawKf';
import { now, seekTo, useTransport } from './clock';
import { kfJumpSection, kfRangeStep } from './kfView';
import { totalBeats, undo, undoDepth } from './notes';
import { E, setActiveSong, songDataFor, type KfPoint, type KfTrack } from './state';
import { beatToSeconds, secondsToBeat } from './tempoMap';
import { sectionIndexAtRaw } from './kfGen/anchors';
import { sampleKeys } from './parameterEvaluation';
import { useApp } from '@/store/app';
import { logEntries } from '@/log/log';
import type { Analysis } from './analysis';

const sec = (name: string, start: number, end: number) => ({ name, start, end, e: 0.5, color: '#fff' });
/** FATHOM-like: drawn starts 2.4, 18.4, 34.4, 54.4, 70.4 (the raw ones 0, 18, 36, 54, 72) — CHORUS 2 is 54.4–70.4 on the bar. */
function fathom(): Analysis {
  const f = new Float32Array(10).fill(0.5);
  return {
    dur: 30, sr: 44100, bpm: 180, beatDur: 60 / 180, totalBeats: 90, beats: [0], downbeats: [0], tempoMap: [{ start: 0, bpm: 180, anchor: 2.1333 }],
    C: { full: f, low: f, bass: f, mid: f, high: f, pitch: f, energy: f, brightness: f, vocal: f, density: f },
    flux: f, wpk: f, pitchData: f, events: { KICK: [], SNARE: [], HAT: [] }, allEvents: [], bassNotes: [],
    sections: [sec('INTRO', 0, 6), sec('VERSE', 6, 12), sec('DROP', 12, 18), sec('CHORUS 2', 18, 24), sec('OUTRO', 24, 30)],
  } as unknown as Analysis;
}
/** Cole's cuts: into CHORUS 2 drawn 54.399 → 54.4, out of it 70.4 → 70.401. */
const LANE: KfPoint[] = [[0, 0.1, 'linear'], [50, 0.2, 'linear'], [54.399, 0.2, 'linear'], [54.4, 0.8, 'linear'], [60, 0.8, 'linear'], [70.4, 0.8, 'linear'], [70.401, 0.3, 'linear'], [80, 0.3, 'linear'], [90, 0.5]];
const CHORUS = { from: 54.4, to: 70.4, label: 'CHORUS 2', source: 'section' as const };

let tr: KfTrack;

beforeEach(() => {
  const i = useApp.getState().addSong({ name: 'FATHOM', dur: 30, bpm: 180, nEv: 0, source: '' });
  const song = useApp.getState().songs[i];
  const d = songDataFor(song.id);
  d.analysis = fathom();
  d.kfTracks = [{ id: 'dim', name: 'DIMMER', addr: '', color: '#fff', smooth: false, keys: LANE.map((k) => [...k] as KfPoint) }];
  d.cues = [];
  setActiveSong(song.id);
  tr = E.kfTracks[0];
  useApp.setState({ kfSel: 'dim', secIdx: 0, kfSnap: true });
  useTransport.setState({ loopA: null, loopB: null });
  useGenerator.setState({ source: 'shape', shape: DEFAULT_SHAPE(), drums: DEFAULT_DRUMS(), analysis: { lane: 'ENERGY', everyBeats: 2 }, behavior: DEFAULT_BEHAVIOR(), rangeMode: 'range', custom: { from: 0, to: 16 }, blend: 'replace', gen: null, params: {}, mods: [], modsBy: {} });
  selectKeys([]);
  setKfRange(null);
  seekTo(0);
  E.kfZoom = 1;
  E.kfOff = 0;
});

/** The lane plays bit for bit as LANE did at every 1e-3 beat of [a, b]. */
function playsAsBefore(a: number, b: number): void {
  for (let m = Math.round(a * 1000); m <= Math.round(b * 1000); m++) {
    const x = m / 1000;
    expect(Object.is(sampleKeys(tr.keys, x, false), sampleKeys(LANE, x, false)), `beat ${x}`).toBe(true);
  }
}
const lastLog = () => logEntries()[logEntries().length - 1];

describe('GENERATOR › RANGE — the KEYFRAMES range (0.25.0)', () => {
  it('resolves to the range, and APPLY writes only there — the range stays, nothing is selected, one undo step', () => {
    expect(setKfRange(CHORUS)).toBe(true);
    expect(currentRange()).toEqual({ from: 54.4, to: 70.4 });
    expect(rangeInfo()).toBe(`RANGE · ${rangeLabelOf(CHORUS, E.A)}`);
    expect(rangeInfo()).toMatch(/^RANGE · CHORUS 2 · bars \d+–\d+$/);
    expect(rangeFallback()).toBeNull();
    pickGenerator('constant');
    setGenParam('constant', 'value', 0.7);
    expect(previewKeys()).toEqual([[54.4, 0.7, 'linear'], [70.4, 0.7]]);
    const depth = undoDepth();
    const cutIn = tr.keys[2], cutOut = tr.keys[6];
    expect(applyGenerator(tr)).toBe(true);
    expect(undoDepth()).toBe(depth + 1);
    // written only inside, and each cut unit on the edges swallowed whole (REPLACE's edge-unit rule): two keys each side
    expect(tr.keys).toEqual([[0, 0.1, 'linear'], [50, 0.2, 'linear'], [54.399, 0.2, 'linear'], [54.4, 0.7, 'linear'], [70.4, 0.7, 'linear'], [70.401, 0.3, 'linear'], [80, 0.3, 'linear'], [90, 0.5]]);
    expect(tr.keys[2]).toBe(cutIn);
    expect(tr.keys[5]).toBe(cutOut);
    playsAsBefore(0, 54.399);
    playsAsBefore(70.402, 90);
    // the range is still there, and nothing is selected
    expect(activeKfRange()).toMatchObject({ from: 54.4, to: 70.4, label: 'CHORUS 2' });
    expect(selectedKeys()).toEqual([]);
    expect(kfUi.keySel).toBeNull();
    expect(lastLog().msg).toMatch(/RANGE · CHORUS 2 · bars \d+–\d+ — the range stays$/);
    expect(undo()).toBe(true);
    expect(E.kfTracks[0].keys).toEqual(LANE);
  });

  it('is on the 1e-3 grid and never past the song end, which falls between two grid lines', () => {
    E.A!.totalBeats = 89.9876;
    expect(setKfRange({ from: 80, to: 200, label: 'OUTRO', source: 'section' })).toBe(true);
    expect(currentRange()).toEqual({ from: 80, to: 89.987 });
    expect(totalBeats()).toBe(89.9876);
  });

  it('with no range: previewKeys is empty, APPLY writes nothing and takes no step, and the log says why', () => {
    expect(currentRange()).toBeNull();
    expect(rangeInfo()).toBeNull();
    expect(rangeFallback()).toBe(NO_KF_RANGE);
    expect(NO_KF_RANGE).toBe('no range in KEYFRAMES — double-click a section in the band');
    pickGenerator('constant');
    expect(previewKeys()).toEqual([]);
    expect(emptyReason()).toBe(NO_KF_RANGE);
    const keys = tr.keys, depth = undoDepth();
    expect(applyGenerator(tr)).toBe(false);
    expect(tr.keys).toBe(keys);
    expect(undoDepth()).toBe(depth);
    expect(lastLog()).toMatchObject({ level: 'warn', msg: NO_KF_RANGE });
  });

  it('a range made before a tempo edit is no range: APPLY lets go of it, says so, and writes nothing', () => {
    setKfRange(CHORUS);
    pickGenerator('constant');
    E.A!.tempoMap = [{ start: 0, bpm: 170, anchor: 2.1333 }];
    expect(currentRange()).toBeNull();                                  // (drawing reads it without letting go)
    expect(kfUi.range).not.toBeNull();
    const n = logEntries().length, depth = undoDepth();
    expect(applyGenerator(tr)).toBe(false);
    expect(kfUi.range).toBeNull();
    expect(logEntries().slice(n).map((e) => e.msg)).toEqual(['range let go — the tempo map changed', NO_KF_RANGE]);
    expect(undoDepth()).toBe(depth);
  });

  it('\'Generate into\'-style CUSTOM, then a key clicked (which lets go of the range): APPLY writes only the CUSTOM span', () => {
    updateGenerator({ rangeMode: 'custom', custom: { from: 54.4, to: 70.4 } });
    setKfRange(CHORUS);
    selectKey(tr, tr.keys[0]);                                          // the key at beat 0
    expect(activeKfRange()).toBeNull();
    expect(currentRange()).toEqual({ from: 54.4, to: 70.4 });
    pickGenerator('constant');
    setGenParam('constant', 'value', 0.7);
    expect(applyGenerator(tr)).toBe(true);
    playsAsBefore(0, 54.399);
    playsAsBefore(70.402, 90);
    expect(tr.keys.filter((k) => k[0] > 54.4 && k[0] < 70.4)).toEqual([]);
    // CUSTOM selects what it wrote, as before
    expect(selectedKeys().map((k) => [k[0], k[1]])).toEqual([[54.4, 0.7], [70.4, 0.7]]);
  });
});

describe('GENERATOR › SECTION and LOOP on the bar with SNAP (0.25.0)', () => {
  /** The playhead at `beat`, and secIdx where the tick loop puts it: the section at its own time. */
  const at = (beat: number) => { seekTo(beatToSeconds(E.A!, beat)); useApp.setState({ secIdx: sectionIndexAtRaw(E.A!, beat) }); };

  it('SECTION is the section the playhead is in at its own time, written on its bar; SNAP off gives the raw edges', () => {
    const A = E.A!;
    updateGenerator({ rangeMode: 'section' });
    at(60);
    expect(currentRange()).toEqual({ from: 54.4, to: 70.4 });
    expect(rangeInfo()).toBe(`SECTION · ${rangeLabelOf(CHORUS, A)}`);
    // 54.2: CHORUS 2 at its own time (54) — its bar line is 54.4, and it is CHORUS 2 that is written, on its bar
    at(54.2);
    expect(useApp.getState().secIdx).toBe(3);
    expect(currentRange()).toEqual({ from: 54.4, to: 70.4 });
    expect(rangeInfo()).toMatch(/^SECTION · CHORUS 2 · bars/);
    // 35: DROP starts at 36, its bar line is 34.4 — DROP claims the playhead from the earlier of the two (review M4;
    // this pinned VERSE, the section at its own time, until then), so it is DROP, on its bars
    at(35);
    expect(currentRange()).toEqual({ from: 34.4, to: 54.4 });
    expect(rangeInfo()).toMatch(/^SECTION · DROP · bars/);
    // the pickup before the first section's bar line: the section at its own time, on its bar
    at(1);
    expect(currentRange()).toEqual({ from: 2.4, to: 18.4 });
    // SNAP off (G): the sections' own times on the 1/1000 grid
    useApp.setState({ kfSnap: false });
    at(54.2);
    expect(currentRange()).toEqual({ from: 54, to: 72 });
    at(35);
    expect(currentRange()).toEqual({ from: 18, to: 36 });
    at(1);
    expect(currentRange()).toEqual({ from: 0, to: 18 });
    // APPLY writes where it says, and selects what it wrote (SECTION is not the KEYFRAMES range)
    useApp.setState({ kfSnap: true });
    at(60);
    pickGenerator('constant');
    expect(applyGenerator(tr)).toBe(true);
    expect(selectedKeys().length).toBeGreaterThanOrEqual(2);
    expect(selectedKeys().every((k) => k[0] >= 54.4 && k[0] <= 70.4)).toBe(true);
  });

  it('a jump to a section (TIMELINE, PERFORM and the overlay seek to its raw start) then APPLY writes that section — click CHORUS 2, APPLY writes CHORUS 2 (review M3)', () => {
    const A = E.A!;
    updateGenerator({ rangeMode: 'section' });
    pickGenerator('constant');
    setGenParam('constant', 'value', 0.7);
    for (const [i, name, from, to] of [[3, 'CHORUS 2', 54.4, 70.4], [2, 'DROP', 34.4, 54.4], [1, 'VERSE', 18.4, 34.4], [4, 'OUTRO', 70.4, 90]] as const) {
      // what the section chips do: seekTo(s.start) — and secIdx where the tick loop then puts it
      seekTo(A.sections[i].start);
      useApp.setState({ secIdx: i });
      expect(currentRange(), name).toEqual({ from, to });
      expect(rangeInfo(), name).toBe(`SECTION · ${rangeLabelOf({ from, to, label: name }, A)}`);
    }
    seekTo(A.sections[3].start);
    useApp.setState({ secIdx: 3 });
    expect(applyGenerator(tr)).toBe(true);
    // CHORUS 2 on its bars: 0.7 from 54.4 to 70.4, DROP (34.4–54.4) as it was
    expect(tr.keys.filter((k) => k[0] >= 54.4 && k[0] <= 70.4 && k[1] === 0.7).map((k) => k[0])).toEqual([54.4, 70.4]);
    playsAsBefore(0, 54.399);
    playsAsBefore(70.402, 90);
    expect(lastLog().msg).toMatch(/over beats 54\.4–70\.4 \(replace\)$/);
  });

  it('KEYFRAMES\' section jumps seek to the bar line — before the section\'s own start for DROP and OUTRO — and SECTION then writes that section (review M4)', () => {
    const A = E.A!;
    updateGenerator({ rangeMode: 'section' });
    pickGenerator('constant');
    setGenParam('constant', 'value', 0.7);
    const sectionAt = (name: string, from: number, to: number, what = name) => {
      expect(currentRange(), what).toEqual({ from, to });
      expect(rangeInfo(), what).toBe(`SECTION · ${rangeLabelOf({ from, to, label: name }, A)}`);
    };
    // the review's repro: Shift+PgDn from beat 60 (in CHORUS 2) sets the range to OUTRO and puts the playhead on its bar
    // line 70.4 — OUTRO's own start is 72; it was CHORUS 2 that SECTION then wrote (54.4–70.4)
    seekTo(beatToSeconds(A, 60));
    expect(kfRangeStep(1)).toBe(true);
    expect(kfUi.range).toMatchObject({ from: 70.4, to: 90, label: 'OUTRO' });
    expect(secondsToBeat(A, now())).toBeCloseTo(70.4, 9);
    sectionAt('OUTRO', 70.4, 90);
    expect(applyGenerator(tr)).toBe(true);
    expect(lastLog().msg).toMatch(/over beats 70\.4–90 \(replace\)$/);
    expect(tr.keys.filter((k) => k[0] >= 70.4 && k[1] === 0.7).map((k) => k[0])).toEqual([70.4, 90]);
    playsAsBefore(0, 70.4);
    // Shift+PgUp back: CHORUS 2 on its bar (54.4, after its own 54), then DROP on its bar (34.4, before its own 36)
    selectKeys([]);
    setKfRange(null);
    seekTo(beatToSeconds(A, 60));
    expect(kfRangeStep(-1)).toBe(true);
    sectionAt('CHORUS 2', 54.4, 70.4);
    expect(kfRangeStep(-1)).toBe(true);
    expect(kfUi.range).toMatchObject({ from: 34.4, label: 'DROP' });
    sectionAt('DROP', 34.4, 54.4);
    // PgDn / PgUp land on the unrounded downbeat (70.3999…): the same section
    setKfRange(null);
    seekTo(beatToSeconds(A, 60));
    expect(kfJumpSection(1)).toBe(true);
    expect(secondsToBeat(A, now())).toBeLessThan(70.4 + 1e-6);
    sectionAt('OUTRO', 70.4, 90);
    seekTo(beatToSeconds(A, 20));
    expect(kfJumpSection(1)).toBe(true);
    sectionAt('DROP', 34.4, 54.4);
    seekTo(beatToSeconds(A, 60));
    expect(kfJumpSection(-1)).toBe(true);
    sectionAt('CHORUS 2', 54.4, 70.4);
    // … and a raw start still names its own section (review M3), the beats around it the section that claims them
    for (const [beat, name, from, to] of [[36, 'DROP', 34.4, 54.4], [34.399, 'VERSE', 18.4, 34.4], [54, 'CHORUS 2', 54.4, 70.4], [53.999, 'DROP', 34.4, 54.4], [72, 'OUTRO', 70.4, 90], [70.399, 'CHORUS 2', 54.4, 70.4], [0.5, 'INTRO', 2.4, 18.4]] as const) {
      seekTo(beatToSeconds(A, beat));
      sectionAt(name, from, to, `${name} at ${beat}`);
    }
    // SNAP off: the sections' own times, the bar lines naming the section at its own time, exactly as 0.24 did
    useApp.setState({ kfSnap: false });
    for (const beat of [34.4, 70.4, 70.39999, 35, 71, 36, 72]) {
      seekTo(beatToSeconds(A, beat));
      useApp.setState({ secIdx: sectionIndexAtRaw(A, beat) });
      expect(currentRange(), `SNAP off at ${beat}`).toEqual(currentRangeEfc());
    }
    seekTo(beatToSeconds(A, 70.4));
    expect(currentRange()).toEqual({ from: 54, to: 72 });
  });

  it('SECTION reads the playhead, not a stale secIdx: seeked into CHORUS 2 before the tick has run, it is CHORUS 2', () => {
    updateGenerator({ rangeMode: 'section' });
    useApp.setState({ secIdx: 0 });
    seekTo(E.A!.sections[3].start);
    expect(currentRange()).toEqual({ from: 54.4, to: 70.4 });
    expect(rangeInfo()).toMatch(/^SECTION · CHORUS 2 · bars/);
  });

  it('LOOP puts the loop points on their bar lines with SNAP, keeps their own times without it, and a loop inside one bar keeps its own', () => {
    const A = E.A!;
    updateGenerator({ rangeMode: 'loop' });
    useTransport.setState({ loopA: beatToSeconds(A, 55), loopB: beatToSeconds(A, 71) });
    expect(currentRange()).toEqual({ from: 54.4, to: 70.4 });
    expect(rangeFallback()).toBeNull();
    useApp.setState({ kfSnap: false });
    expect(currentRange()).toEqual({ from: 55, to: 71 });
    useApp.setState({ kfSnap: true });
    useTransport.setState({ loopA: beatToSeconds(A, 55), loopB: beatToSeconds(A, 56) });
    expect(currentRange()).toEqual({ from: 55, to: 56 });
    expect(rangeFallback()).toBe('the loop is shorter than its bar — SNAP left it at its own time');
    useTransport.setState({ loopA: null, loopB: null });
    expect(currentRange()).toEqual({ from: 0, to: 90 });
    expect(rangeFallback()).toMatch(/set loop points/);
  });

  it('SELECTION with no keys and a range is the range (SELECTION → RANGE), and APPLY leaves it; with keys it is theirs', () => {
    updateGenerator({ rangeMode: 'selection' });
    expect(currentRange()).toEqual({ from: 0, to: 90 });                // nothing: the whole song, as before
    expect(rangeFallback()).toMatch(/select two keys/);
    setKfRange(CHORUS);
    expect(currentRange()).toEqual({ from: 54.4, to: 70.4 });
    expect(rangeInfo()).toBe(`SELECTION → RANGE · ${rangeLabelOf(CHORUS, E.A)}`);
    expect(rangeFallback()).toBeNull();
    pickGenerator('constant');
    expect(applyGenerator(tr)).toBe(true);
    expect(activeKfRange()).toMatchObject({ from: 54.4, to: 70.4 });
    expect(selectedKeys()).toEqual([]);
    // keys selected: the range goes (never both), and the selection's own span is the range
    selectKeys([tr.keys[0], tr.keys[1]]);
    expect(activeKfRange()).toBeNull();
    expect(currentRange()).toEqual({ from: 0, to: 50 });
    expect(rangeInfo()).toBeNull();
  });
});

describe('APPLY twice with unchanged settings is a no-op (review H1)', () => {
  /** The review's lanes: a smooth segment across the head edge, an ease-out across the tail edge. */
  const HEAD: KfPoint[] = [[0, 0.1, 'linear'], [50, 0.3, 'linear'], [54.16, 0.3, 'smooth'], [54.41, 0.9, 'linear'], [60, 0.8, 'linear'], [80, 0.3, 'linear'], [90, 0.5]];
  const TAIL: KfPoint[] = [[0, 0.1, 'linear'], [50, 0.3, 'linear'], [60, 0.8, 'linear'], [70.39, 0.9, 'easeout'], [70.64, 0.2, 'linear'], [80, 0.3, 'linear'], [90, 0.5]];
  /** How far the lane plays from `was` at every 1e-3 beat outside [54.4, 70.4]. */
  const outsideMiss = (was: readonly KfPoint[]) => {
    let w = 0;
    for (let m = 0; m <= 90000; m++) {
      const x = m / 1000;
      if (x >= 54.4 && x <= 70.4) continue;
      w = Math.max(w, Math.abs(sampleKeys(tr.keys, x, false) - sampleKeys(was as KfPoint[], x, false)));
    }
    return w;
  };

  for (const mode of ['custom', 'range'] as const) {
    for (const [name, lane] of [['head', HEAD], ['tail', TAIL]] as const) {
      it(`${mode.toUpperCase()} · CONSTANT 0.5 into CHORUS 2 over the ${name} lane: the second APPLY takes no step and leaves the lane as it is`, () => {
        tr.keys = lane.map((k) => [...k] as KfPoint);
        if (mode === 'custom') updateGenerator({ rangeMode: 'custom', custom: { from: 54.4, to: 70.4 } });
        else setKfRange(CHORUS);
        pickGenerator('constant');
        setGenParam('constant', 'value', 0.5);
        const depth = undoDepth();
        expect(applyGenerator(tr)).toBe(true);
        expect(undoDepth()).toBe(depth + 1);
        const once = tr.keys, copy = once.map((k) => [...k] as KfPoint);
        // RANGE left no selection, CUSTOM selected what it wrote: either way the second APPLY writes the same span
        if (mode === 'custom') selectKeys([]);
        expect(applyGenerator(tr)).toBe(true);
        expect(undoDepth()).toBe(depth + 1);
        expect(tr.keys).toBe(once);
        expect(tr.keys).toEqual(copy);
        // and outside the range the lane plays as it did (the re-drawn ease within 1e-4, its keys and the edge value on the 1e-3 grid)
        expect(outsideMiss(lane)).toBeLessThanOrEqual(1e-3);
      });
    }
  }
});

describe('an APPLY with other settings after the first leaves the outside as the first did (review H2)', () => {
  /** How far the lane plays from `was` at every 1e-3 beat outside [from, to] (a smooth lane). */
  const outsideMiss = (was: readonly KfPoint[], from: number, to: number) => {
    let w = 0, at = NaN;
    for (let m = 0; m <= 90000; m++) {
      const x = m / 1000;
      if (x >= from && x <= to) continue;
      const d = Math.abs(sampleKeys(tr.keys, x, true) - sampleKeys(was as KfPoint[], x, true));
      if (d > w) { w = d; at = x; }
    }
    return { w, at };
  };

  it('the review repro: a ½-beat GENERATOR sine, CUSTOM 13.126–21.126 (the tail) and 17.624–25.624 (the head), CONSTANT 0.5 then 0.9', () => {
    const sine = blendKeys({ keys: [], smooth: true }, shapeKeys({ ...DEFAULT_SHAPE(), wave: 'sine', cycleBeats: 0.5 }, { from: 0, to: 90 }), { from: 0, to: 90 }).keys;
    for (const [from, to, at] of [[13.126, 21.126, 21.127], [17.624, 25.624, 17.623]]) {
      // what one CONSTANT 0.9 leaves outside, applied straight onto the lane
      tr.smooth = true;
      tr.keys = sine.map((k) => [...k] as KfPoint);
      updateGenerator({ rangeMode: 'custom', custom: { from, to } });
      pickGenerator('constant');
      setGenParam('constant', 'value', 0.9);
      expect(applyGenerator(tr)).toBe(true);
      const bound = Math.max(2e-3, outsideMiss(sine, from, to).w) + 1e-12;
      // CONSTANT 0.5 (the lane's value on the edge: that edge holds one key), then CONSTANT 0.9 — one undo step each
      tr.keys = sine.map((k) => [...k] as KfPoint);
      selectKeys([]);
      const depth = undoDepth();
      setGenParam('constant', 'value', 0.5);
      expect(applyGenerator(tr)).toBe(true);
      expect(applyGenerator(tr)).toBe(true);                              // unchanged: a no-op, no second step
      expect(undoDepth()).toBe(depth + 1);
      setGenParam('constant', 'value', 0.9);
      expect(applyGenerator(tr)).toBe(true);
      expect(undoDepth()).toBe(depth + 2);
      // 0.248 (0.249) off at the review's beat before — now the outside is what one APPLY leaves
      expect(Math.abs(sampleKeys(tr.keys, at, true) - sampleKeys(sine, at, true)), `${from}–${to} at ${at}`).toBeLessThanOrEqual(bound);
      const m = outsideMiss(sine, from, to);
      expect(m.w, `${from}–${to}: off at ${m.at}`).toBeLessThanOrEqual(bound);
      // and back to 0.5: the outside held again, and a second APPLY of it a no-op
      setGenParam('constant', 'value', 0.5);
      expect(applyGenerator(tr)).toBe(true);
      const keys = tr.keys;
      expect(applyGenerator(tr)).toBe(true);
      expect(tr.keys).toBe(keys);
      expect(undoDepth()).toBe(depth + 3);
      expect(outsideMiss(sine, from, to).w).toBeLessThanOrEqual(bound);
    }
  });

  it('the lane\'s own key a cut unit past the edge (the G2-GEN review): a ¼-beat sine keyed 70.375 then 70.406, SECTION CHORUS 2, CONSTANT at the lane\'s value on 70.4 then 0.1 — the lane past 70.4 stays', () => {
    const sine = blendKeys({ keys: [], smooth: true }, shapeKeys({ ...DEFAULT_SHAPE(), wave: 'sine', cycleBeats: 0.25 }, { from: 0, to: 90 }), { from: 0, to: 90 }).keys;
    // an eased segment of 0.031 beat across the edge — no cut — whose far key is 0.006 beat past it
    expect(sine.filter((k) => k[0] > 70.3 && k[0] < 70.45).map((k) => k[0])).toEqual([70.313, 70.344, 70.375, 70.406, 70.438]);
    const leaving = Math.round(sampleKeys(sine, 70.4, true) * 1000) / 1000;
    expect(leaving).toBe(0.868);
    tr.smooth = true;
    updateGenerator({ rangeMode: 'section' });
    seekTo(beatToSeconds(E.A!, 60));
    expect(rangeInfo()).toBe('SECTION · CHORUS 2 · bars 14–17');
    pickGenerator('constant');
    // what one CONSTANT 0.1 leaves outside, applied straight onto the lane
    tr.keys = sine.map((k) => [...k] as KfPoint);
    setGenParam('constant', 'value', 0.1);
    expect(applyGenerator(tr)).toBe(true);
    const bound = Math.max(2e-3, outsideMiss(sine, 54.4, 70.4).w) + 1e-12;
    // CONSTANT at the lane's value on the edge — the tail equal to the new last key — then CONSTANT 0.1: a step each
    tr.keys = sine.map((k) => [...k] as KfPoint);
    selectKeys([]);
    const depth = undoDepth();
    setGenParam('constant', 'value', leaving);
    expect(applyGenerator(tr)).toBe(true);
    expect(undoDepth()).toBe(depth + 1);
    // the edge holds the new last key and the lane's own value leaving it, a key-on-key the next APPLY reads as the lane's
    expect(tr.keys.filter((k) => k[0] === 70.4).map((k) => k[1])).toEqual([leaving, leaving]);
    expect(outsideMiss(sine, 54.4, 70.4).w).toBeLessThanOrEqual(bound);
    selectKeys([]);
    expect(applyGenerator(tr)).toBe(true);                                // unchanged: a no-op, no second step
    expect(undoDepth()).toBe(depth + 1);
    setGenParam('constant', 'value', 0.1);
    expect(applyGenerator(tr)).toBe(true);
    expect(undoDepth()).toBe(depth + 2);
    expect(lastLog().msg).toMatch(/over beats 54\.4–70\.4 \(replace\)$/);
    // 70.401 played 0.342 here (the lane 0.864): the pair 70.4 / 70.406 was read as a cut and ramped into 0.1
    expect(Math.abs(sampleKeys(tr.keys, 70.401, true) - sampleKeys(sine, 70.401, true))).toBeLessThanOrEqual(bound);
    const m = outsideMiss(sine, 54.4, 70.4);
    expect(m.w, `off at ${m.at}`).toBeLessThanOrEqual(bound);
    // and the first again: held, and its second APPLY a no-op
    setGenParam('constant', 'value', leaving);
    expect(applyGenerator(tr)).toBe(true);
    const keys = tr.keys;
    selectKeys([]);
    expect(applyGenerator(tr)).toBe(true);
    expect(tr.keys).toBe(keys);
    expect(undoDepth()).toBe(depth + 3);
    expect(outsideMiss(sine, 54.4, 70.4).w).toBeLessThanOrEqual(bound);
  });
});

/** efcc896's currentRange (0.24.2), frozen: what 0.25.0 leaves alone must resolve exactly as it did. */
function currentRangeEfc(state = useGenerator.getState()): GenRange {
  const A = E.A;
  const tb = totalBeats();
  const end = Math.max(0, Math.floor(tb * 1000 + 1e-6) / 1000);
  const song: GenRange = { from: 0, to: end };
  const r3 = (b: number) => Math.round(b * 1000) / 1000;
  const on = (a: number, b: number): GenRange => { const lo = Math.max(0, Math.min(end, r3(Math.min(a, b)))); return { from: lo, to: Math.max(lo, Math.min(end, r3(Math.max(a, b)))) }; };
  if (!A) return song;
  switch (state.rangeMode) {
    case 'loop': { const t = useTransport.getState(); if (t.loopA != null && t.loopB != null && t.loopB > t.loopA) return on(secondsToBeat(A, t.loopA), secondsToBeat(A, t.loopB)); return song; }
    case 'section': { const i = useApp.getState().secIdx; const s = A.sections[i >= 0 ? i : 0]; return s ? on(secondsToBeat(A, s.start), secondsToBeat(A, s.end)) : song; }
    case 'custom': return on(state.custom.from, state.custom.to);
    case 'selection': { let lo = Infinity, hi = -Infinity; for (const k of selectedKeys()) { if (k[0] < lo) lo = k[0]; if (k[0] > hi) hi = k[0]; } return hi - lo > 1e-6 ? on(lo, hi) : song; }
    case 'view': { const from = Math.max(0, Math.min(tb, E.kfOff)); const to = Math.min(tb, E.kfOff + tb / Math.max(1e-6, E.kfZoom || 1)); return to - from > 1e-6 ? on(from, to) : song; }
    default: return song;
  }
}

describe('the other modes resolve exactly as 0.24 did', () => {
  it('SONG, CUSTOM, SELECTION with keys or none, VIEW — and LOOP and SECTION with SNAP off', () => {
    const same = (label: string) => expect(currentRange(), label).toEqual(currentRangeEfc());
    const set = (rangeMode: RangeMode) => updateGenerator({ rangeMode });
    E.A!.totalBeats = 89.9876;
    set('song'); same('song');
    set('custom');
    for (const custom of [{ from: 30, to: 10.12345 }, { from: -4, to: 400 }, { from: 54.3996, to: 70.4004 }]) { updateGenerator({ custom }); same(`custom ${custom.from}–${custom.to}`); }
    set('selection'); same('selection, none');
    selectKeys([tr.keys[3], tr.keys[6]]); same('selection, two keys');
    selectKeys([tr.keys[3]]); same('selection, one key');
    selectKeys([]);
    set('view');
    for (const [off, zoom] of [[0, 1], [10.1234, 4], [80, 2], [-3, 1]]) { E.kfOff = off; E.kfZoom = zoom; same(`view ${off} ×${zoom}`); }
    E.kfOff = 0; E.kfZoom = 1;
    useApp.setState({ kfSnap: false });
    set('loop'); same('loop, none');
    useTransport.setState({ loopA: 18.123456, loopB: 23.98765 }); same('loop');
    set('section');
    for (const beat of [1, 17.99, 35, 36.5, 54.2, 60, 80, 89.5]) {
      seekTo(beatToSeconds(E.A!, beat));
      useApp.setState({ secIdx: sectionIndexAtRaw(E.A!, beat) });
      same(`section at ${beat}`);
    }
  });
});
