/**
 * 0.25.0 — the KEYFRAMES range and the view keys (engine/kfView.ts).
 *  - A range being painted (kfUi.rangePaint, a Shift-drag on the band or the music strip) is a held gesture: kfGestureHeld
 *    says so, so the edit keys, redo, save, the autosave and FOLLOW wait for it, and Z and the section jumps leave the
 *    view (and the range) where they are.
 *  - Z frames the range first — before the loop and the section at the playhead ('view · framed the range CHORUS 2
 *    (bars 9–12)'); a range a tempo edit left behind is let go of, said so, and Z frames what it would without one.
 *  - Shift+PgDn / Shift+PgUp (kfRangeStep): the next / previous section as KEYFRAMES draws it (on the bar with SNAP, at
 *    its own time without) becomes the range, reckoned from the range or else the playhead, and the playhead (paused) or
 *    only the view (playing or chasing timecode) moves as PgDn / PgUp move it. No undo step, no unsaved mark.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { followHeld, kfFrameSelection, kfGestureHeld, kfJumpSection, kfRangeStep } from './kfView';
import { E, setActiveSong, songDataFor, type KfPoint } from './state';
import type { Analysis, Section } from './analysis';
import { activeKfRange, kfUi, selectKey, setKfRange } from './drawKf';
import { clearHistory, undoDepth } from './notes';
import { now, pause, play, seekTo, useTransport } from './clock';
import { DEFAULT_ENGINES, tcChasing, useTimecode } from './timecode';
import { useProject } from './projectStore';
import { applyTempoMap } from './tempoMap';
import { useApp } from '@/store/app';
import { setKfPrefs } from '@/persist/prefs';
import { logEntries } from '@/log/log';

const sec = (name: string, start: number, end: number): Section => ({ name, start, end, e: 0.5, color: '#fff' });
/**
 * 120 BPM, 30 s, 60 beats; a bar is 2 s (4 beats). VERSE and CHORUS 2 start 30 ms (0.06 beat) before their bar lines
 * (beats 16 and 32): with SNAP their spans are 16–32 and 32–48, without 15.94–31.94 and 31.94–47.94.
 */
function analysis(sections: Section[] = [sec('INTRO', 0, 7.97), sec('VERSE', 7.97, 15.97), sec('CHORUS 2', 15.97, 23.97), sec('OUTRO', 23.97, 30)]): Analysis {
  const f = new Float32Array(900).fill(0.5);
  return { dur: 30, sr: 44100, bpm: 120, beatDur: 0.5, totalBeats: 60, beats: [0], downbeats: [0],
    C: { full: f, low: f, bass: f, mid: f, high: f, pitch: f, energy: f, brightness: f, vocal: f, density: f },
    flux: f, wpk: f, pitchData: f, events: { KICK: [], SNARE: [], HAT: [] }, allEvents: [], bassNotes: [], sections } as Analysis;
}
const lastLogId = () => logEntries().at(-1)?.id ?? 0;
const msgsSince = (mark: number) => logEntries().filter((e) => e.id > mark).map((e) => e.msg);
const range = () => kfUi.range && { from: kfUi.range.from, to: kfUi.range.to, label: kfUi.range.label, source: kfUi.range.source };
const HELD = 'view stays while the pointer holds a gesture';
const SNAP_NOTE = "SNAP put the range on the bar (G: the section's own time)";

function load(A: Analysis = analysis()) {
  songDataFor('kf-range-view').analysis = A;
  setActiveSong('kf-range-view');
  E.kfZoom = 1; E.kfOff = 0; E.kfScrollY = 0; E.kfSolo = null;
}

beforeEach(() => {
  clearHistory();
  load();
  E.kfTracks = [{ id: 'dim', name: 'Dimmer', addr: '/dim', color: '#ff4d8f', smooth: false, keys: [[6, 0.2, 'linear'], [12, 0.8, 'linear'], [18, 0.4, 'linear'], [30, 0.6, 'linear']] as KfPoint[] }];
  songDataFor('kf-range-view').kfTracks = E.kfTracks;
  E.paramGroups = [];
  kfUi.multi = new Set(); kfUi.keySel = null; kfUi.range = null; kfUi.rangePaint = null;
  useApp.setState({ kfSnap: true, kfMenu: null });
  setKfPrefs({ kfGrid: '1/2', kfFollow: false });
  useTransport.setState({ playing: false, dur: 30, loopA: null, loopB: null, loopOn: false });
  seekTo(0);
  useProject.setState({ dirty: false });
});
afterEach(() => {
  pause();
  kfUi.rangePaint = null; kfUi.range = null;
  useTimecode.setState({ engines: DEFAULT_ENGINES() });
});

describe('a range being painted is a held gesture', () => {
  it('kfGestureHeld (and FOLLOW\'s hold) while kfUi.rangePaint is set, and not once it is let go', () => {
    expect(kfGestureHeld()).toBe(false);
    kfUi.rangePaint = { b0: 16, b1: 24, free: false };
    expect(kfGestureHeld()).toBe(true);
    expect(followHeld()).toBe(true);
    kfUi.rangePaint = null;
    expect(kfGestureHeld()).toBe(false);
    expect(followHeld()).toBe(false);
  });

  it('mid-paint Z, PgDn and Shift+PgDn move nothing — neither the view, the playhead nor the range — and each says why', () => {
    setKfRange({ from: 32, to: 48, label: 'CHORUS 2', source: 'section' });
    E.kfZoom = 6; E.kfOff = 3;
    kfUi.rangePaint = { b0: 4, b1: 9, free: true };
    const mark = lastLogId();
    expect(kfFrameSelection()).toBe(HELD);
    expect(kfJumpSection(1)).toBe(false);
    expect(kfRangeStep(1)).toBe(false);
    expect(kfRangeStep(-1, 123)).toBe(false);
    expect([E.kfZoom, E.kfOff, now()]).toEqual([6, 3, 0]);
    expect(range()).toEqual({ from: 32, to: 48, label: 'CHORUS 2', source: 'section' });
    expect(msgsSince(mark)).toEqual([HELD, HELD, HELD, HELD]);
  });
});

describe('Z frames the range first', () => {
  it('a range and a loop: the range, named with its bars — not the loop', () => {
    useTransport.setState({ loopA: 2, loopB: 4 });                         // beats 4 … 8
    setKfRange({ from: 32, to: 48, label: 'CHORUS 2', source: 'section' });
    const mark = lastLogId();
    const line = kfFrameSelection();
    expect(line).toBe('view · framed the range CHORUS 2 (bars 9–12)');
    expect(msgsSince(mark)).toEqual([line]);
    expect(E.kfZoom).toBeCloseTo(60 / 19.2, 9);                            // 16 beats + 2 × 10 %
    expect(E.kfOff).toBeCloseTo(40 - 9.6, 9);
    // let go of it: Z frames the loop, as before
    setKfRange(null);
    expect(kfFrameSelection()).toBe('view · framed the loop');
  });

  it('a painted range (no label) is named by its bars; one bar reads "bar"', () => {
    setKfRange({ from: 8, to: 16, label: '', source: 'paint' });
    expect(kfFrameSelection()).toBe('view · framed the range (bars 3–4)');
    setKfRange({ from: 20, to: 24, label: '  ', source: 'paint' });
    expect(kfFrameSelection()).toBe('view · framed the range (bar 6)');
  });

  it('a range a tempo edit left behind is let go of, said so, and Z frames what it would without one', () => {
    useTransport.setState({ loopA: 2, loopB: 4 });
    setKfRange({ from: 32, to: 48, label: 'CHORUS 2', source: 'section' });
    applyTempoMap(E.A!, [{ start: 0, bpm: 100, anchor: 0 }]);
    const mark = lastLogId();
    expect(kfFrameSelection()).toBe('view · framed the loop');
    expect(msgsSince(mark)).toEqual(['range let go — the tempo map changed', 'view · framed the loop']);
    expect(kfUi.range).toBeNull();
  });

  it('a view change only: no undo step, no unsaved mark, and the range stays', () => {
    setKfRange({ from: 32, to: 48, label: 'CHORUS 2', source: 'section' });
    kfFrameSelection();
    expect(undoDepth()).toBe(0);
    expect(useProject.getState().dirty).toBe(false);
    expect(activeKfRange()).toMatchObject({ from: 32, to: 48 });
  });
});

describe('Shift+PgDn / Shift+PgUp: the next / previous section becomes the range', () => {
  it('paused: from the playhead, the next section on the bar is the range and the playhead goes to its start, as PgDn; the SNAP note when the bar moved it', () => {
    E.kfZoom = 8;                                                          // 7.5 beats in view, 0 … 7.5
    const mark = lastLogId();
    expect(kfRangeStep(1)).toBe(true);
    expect(range()).toEqual({ from: 16, to: 32, label: 'VERSE', source: 'section' });
    expect(now()).toBeCloseTo(8, 9);                                       // beat 16 — where PgDn puts the playhead
    expect(E.kfOff).toBeCloseTo(16 - 0.75, 9);                             // paged to it, 10 % in
    expect(msgsSince(mark)).toEqual([`range · VERSE · bars 5–8 (beats 16–32) · playhead › bar 5 — VERSE starts 0.06 beat before its bar line; ${SNAP_NOTE}`]);
    // PgDn from the same start goes to the same place: the jump is PgDn's
    const step = { t: now(), off: E.kfOff };
    seekTo(0); E.kfOff = 0;
    kfJumpSection(1);
    expect(now()).toBeCloseTo(step.t, 9);
    expect(E.kfOff).toBeCloseTo(step.off, 9);
  });

  it('from the range: on to the next, back to the previous, and the ends say so', () => {
    setKfRange({ from: 16, to: 32, label: 'VERSE', source: 'section' });
    seekTo(29);                                                            // (the playhead is not the reference while a range exists)
    kfRangeStep(1);
    expect(range()).toMatchObject({ from: 32, to: 48, label: 'CHORUS 2' });
    expect(now()).toBeCloseTo(16, 9);
    kfRangeStep(1);
    expect(range()).toMatchObject({ from: 48, to: 60, label: 'OUTRO' });   // the last runs to the song's end
    const mark = lastLogId();
    expect(kfRangeStep(1)).toBe(false);
    expect(msgsSince(mark)).toEqual(['no section after this']);
    expect(range()).toMatchObject({ from: 48, to: 60 });                   // nothing to step to: the range stays
    kfRangeStep(-1); kfRangeStep(-1);
    expect(range()).toMatchObject({ from: 16, to: 32, label: 'VERSE' });
    kfRangeStep(-1);
    expect(range()).toMatchObject({ from: 0, to: 16, label: 'INTRO' });
    expect(now()).toBe(0);
    expect(kfRangeStep(-1)).toBe(false);
    expect(msgsSince(mark).at(-1)).toBe('no section before this');
  });

  it('a range inside a section: Shift+PgUp goes to that section (PgUp\'s rule — its own start), Shift+PgDn to the next', () => {
    setKfRange({ from: 36, to: 40, label: '', source: 'paint' });
    kfRangeStep(-1);
    expect(range()).toMatchObject({ from: 32, to: 48, label: 'CHORUS 2' });
    setKfRange({ from: 36, to: 40, label: '', source: 'paint' });
    kfRangeStep(1);
    expect(range()).toMatchObject({ from: 48, to: 60, label: 'OUTRO' });
  });

  it('SNAP off: the section at its own time on the 1/1000 grid, and no SNAP note', () => {
    useApp.setState({ kfSnap: false });
    const mark = lastLogId();
    kfRangeStep(1);
    expect(range()).toEqual({ from: 15.94, to: 31.94, label: 'VERSE', source: 'section' });
    expect(now()).toBeCloseTo(7.97, 9);
    expect(msgsSince(mark)).toEqual(['range · VERSE · bars 4–8 (beats 15.94–31.94) · playhead › bar 4']);
  });

  it('playing: only the view moves — the playhead plays on, no seek', () => {
    seekTo(1);                                                             // beat 2, in INTRO
    play();
    E.kfZoom = 8; E.kfOff = 0;
    const rev = useTransport.getState().posRev;
    const mark = lastLogId();
    expect(kfRangeStep(1)).toBe(true);
    expect(range()).toMatchObject({ from: 16, to: 32, label: 'VERSE' });
    expect(E.kfOff).toBeCloseTo(16 - 0.75, 9);
    expect(useTransport.getState().posRev).toBe(rev);
    expect(now()).toBeLessThan(2);
    expect(logEntries().filter((e) => e.id > mark && e.src === 'transport')).toEqual([]);
    expect(msgsSince(mark).at(-1)).toMatch(/^range · VERSE · bars 5–8 \(beats 16–32\) · view › bar 5 \(the playhead plays on\)/);
    // from the range now, not the playhead: on to CHORUS 2, the view with it
    kfRangeStep(1);
    expect(range()).toMatchObject({ from: 32, to: 48 });
    expect(E.kfOff).toBeCloseTo(32 - 0.75, 9);
    expect(now()).toBeLessThan(2);
    // at FIT the whole song is in view: the range moves on, nothing else does
    E.kfZoom = 1; E.kfOff = 0;
    const mark2 = lastLogId();
    expect(kfRangeStep(1)).toBe(true);
    expect(range()).toMatchObject({ from: 48, to: 60 });
    expect(E.kfOff).toBe(0);
    expect(useTransport.getState().posRev).toBe(rev);
    expect(msgsSince(mark2)).toEqual(['range · OUTRO · bars 13–15 (beats 48–60) · the whole song is in view (the playhead plays on) — OUTRO starts 0.06 beat before its bar line; ' + SNAP_NOTE]);
  });

  it('chasing timecode, paused: the view only — the playhead stays and no seek is made', () => {
    useTimecode.setState({ engines: [{ on: true, src: 'LTC (audio in)', rate: '25', follow: true }, ...DEFAULT_ENGINES().slice(1)] });
    expect(tcChasing()).toBe(true);
    seekTo(1);
    const rev = useTransport.getState().posRev;
    E.kfZoom = 8; E.kfOff = 0;
    expect(kfRangeStep(1)).toBe(true);
    expect(range()).toMatchObject({ from: 16, to: 32 });
    expect(now()).toBe(1);
    expect(useTransport.getState().posRev).toBe(rev);
    expect(E.kfOff).toBeCloseTo(15.25, 9);
  });

  it('the range lets go of the key selection; no undo step and no unsaved mark', () => {
    selectKey(E.kfTracks[0], E.kfTracks[0].keys[1]);
    kfRangeStep(1);
    expect(kfUi.keySel).toBeNull();
    expect(kfUi.multi.size).toBe(0);
    kfRangeStep(1); kfRangeStep(-1);
    expect(undoDepth()).toBe(0);
    expect(useProject.getState().dirty).toBe(false);
  });

  it('a song with no section: nothing to step to either way', () => {
    load(analysis([]));
    const mark = lastLogId();
    expect(kfRangeStep(1)).toBe(false);
    expect(kfRangeStep(-1)).toBe(false);
    expect(kfUi.range).toBeNull();
    expect(msgsSince(mark)).toEqual(['no section after this', 'no section before this']);
  });
});
