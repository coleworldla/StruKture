/**
 * 0.23.1 — the keyboard fixes of group B, each case reproducing the report's scenario:
 * B2 Ctrl/Cmd+Shift+Z and Ctrl+Y undid a step (they redo since 0.24.0), B3 Esc kept a single selected key and fell
 * through to EXPAND or the SIGNAL NOTES selection behind, B4 F keyed the first lane with another panel in front,
 * B6 M and F stamped the RENDER position, which runs ahead of what is heard by the output latency.
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useKeyboard } from './useKeyboard';
import { E, setActiveSong, setNotes, songDataFor, type KfPoint, type SigNote } from '@/engine/state';
import type { Analysis } from '@/engine/analysis';
import { kfUi, selectKey } from '@/engine/drawKf';
import { clearHistory, pushUndo, redoDepth, undoDepth } from '@/engine/notes';
import { now, pause, play, seekTo, setBuffer, useTransport } from '@/engine/clock';
import { useApp } from '@/store/app';
import { logEntries } from '@/log/log';
import { setKfPrefs } from '@/persist/prefs';
import { keyBursts } from './keyBursts';

/** An AudioContext whose device plays 0.15 s behind the render clock (context time is set by the test). */
class FakeAudioContext {
  static last: FakeAudioContext | null = null;
  static LATENCY = 0.15;
  currentTime = 0;
  outputLatency = FakeAudioContext.LATENCY;
  destination = {};
  state = 'running';
  constructor() { FakeAudioContext.last = this; }
  resume() { return Promise.resolve(); }
  createBufferSource() { return { buffer: null, playbackRate: { value: 1 }, onended: null, connect: (n: unknown) => n, start() {}, stop() {} }; }
  /** what Chromium reports: the frame the device is outputting now is `LATENCY` of context time old */
  getOutputTimestamp() { return { contextTime: this.currentTime - this.outputLatency, performanceTime: performance.now() }; }
}
vi.stubGlobal('AudioContext', FakeAudioContext);

let host: HTMLDivElement, root: Root;
function analysis(): Analysis {
  const f = new Float32Array(900).fill(0.5);
  return { dur: 30, sr: 44100, bpm: 120, beatDur: 0.5, totalBeats: 60, beats: [0], downbeats: [0],
    C: { full: f, low: f, bass: f, mid: f, high: f, pitch: f, energy: f, brightness: f, vocal: f, density: f },
    flux: f, wpk: f, pitchData: f, events: { KICK: [], SNARE: [], HAT: [] }, allEvents: [], sections: [], bassNotes: [] } as Analysis;
}
function Harness() {
  useKeyboard();
  return <>
    <div data-panel-key="keyframes"><div data-kf>KEYFRAMES</div></div>
    <div data-panel-key="waveform"><div data-wf>WAVEFORM</div></div>
    <input data-field />
  </>;
}
function press(key: string, init: KeyboardEventInit = {}, target: Element = document.body) {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init });
  act(() => { target.dispatchEvent(event); });
  return event;
}
function activate(selector: string) { act(() => { host.querySelector(selector)!.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true })); }); }
const lane = (id: string) => E.kfTracks.find((t) => t.id === id)!;
const note = (id: string, start: number): SigNote => ({ id, lane: 0, start, dur: 1, label: id, velocity: 0.8, curve: 'hold' });
const logSince = (mark: number) => logEntries().filter((e) => e.id > mark);
const lastLogId = () => logEntries().at(-1)?.id ?? 0;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  clearHistory();
  songDataFor('kb-fixes').analysis = analysis();
  setActiveSong('kb-fixes');
  E.lanes = [{ name: 'Low', color: '#f00' }];
  setNotes([note('n1', 2), note('n2', 6)]);
  E.kfTracks = [
    { id: 'dim', name: 'Dimmer', addr: '/dim', color: '#ff4d8f', smooth: false, keys: [[6, 0.2, 'linear'], [12, 0.8, 'linear']] as KfPoint[] },
    { id: 'hue', name: 'Hue', addr: '/hue', color: '#7dd8ff', smooth: false, keys: [[6, 0.5, 'linear']] as KfPoint[] },
  ];
  songDataFor('kb-fixes').kfTracks = E.kfTracks;
  E.paramGroups = []; songDataFor('kb-fixes').paramGroups = [];
  E.kfSolo = null; E.snMulti = new Set();
  kfUi.multi = new Set(); kfUi.keySel = null;
  useApp.setState({ ready: true, kfSnap: true, kfSel: null, kfSelAuto: false, kfMenu: null, kfDraw: false, midiLearn: null, snSel: null });
  useTransport.setState({ playing: false, dur: 30, loopA: null, loopB: null, loopOn: false });
  seekTo(10);
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host);
  act(() => { root.render(<Harness />); });
});
afterEach(() => {
  pause(); setBuffer(null);
  act(() => { root.unmount(); }); host.remove();
  document.querySelectorAll('.st-scrim').forEach((el) => el.remove());
  vi.restoreAllMocks();
});

describe('B2: the redo chords never undo — they redo (0.24.0)', () => {
  it('with nothing undone, Ctrl+Shift+Z, Cmd+Shift+Z and Ctrl+Y leave the undo step where it is; after Ctrl+Z each one redoes', () => {
    pushUndo(); setNotes([...E.notes, note('n3', 10)]);
    const chords = [{ ctrlKey: true, shiftKey: true }, { metaKey: true, shiftKey: true }] as KeyboardEventInit[];
    for (const init of chords) {
      const mark = lastLogId();
      const ev = press('Z', init);
      expect(ev.defaultPrevented).toBe(true);
      expect(undoDepth()).toBe(1);
      expect(E.notes).toHaveLength(3);
      expect(logSince(mark).some((e) => /redo: nothing to redo/.test(e.msg))).toBe(true);
    }
    expect(press('y', { ctrlKey: true }).defaultPrevented).toBe(true);
    expect(undoDepth()).toBe(1);
    // plain Ctrl+Z still undoes — and every chord puts the step back, one step each
    for (const init of [...chords, { ctrlKey: true }] as KeyboardEventInit[]) {
      press('z', { ctrlKey: true });
      expect(undoDepth()).toBe(0);
      expect(redoDepth()).toBe(1);
      expect(E.notes).toHaveLength(2);
      const ev = press(init.shiftKey ? 'Z' : 'y', init);
      expect(ev.defaultPrevented).toBe(true);
      expect(undoDepth()).toBe(1);
      expect(redoDepth()).toBe(0);
      expect(E.notes.map((n) => n.id)).toEqual(['n1', 'n2', 'n3']);
    }
  });

  it('in a text field the redo chords stay the field\'s own', () => {
    const field = host.querySelector('[data-field]')!;
    expect(press('Z', { ctrlKey: true, shiftKey: true }, field).defaultPrevented).toBe(false);
    expect(press('y', { ctrlKey: true }, field).defaultPrevented).toBe(false);
  });
});

describe('B3: Esc lets go of a single selected key first', () => {
  it('KEYFRAMES in front, one key selected on an expanded lane: Esc clears the key and keeps the lane expanded', () => {
    activate('[data-kf]');
    E.kfSolo = 'dim';
    act(() => { selectKey(lane('dim'), lane('dim').keys[1]); });
    press('Escape');
    expect(kfUi.keySel).toBeNull();
    expect(E.kfSolo).toBe('dim');
    press('Escape');                                                  // the next one gives back every lane
    expect(E.kfSolo).toBeNull();
  });

  it('another panel in front, one key selected: Esc clears the key, not the SIGNAL NOTES selection behind', () => {
    activate('[data-wf]');
    E.snMulti = new Set(['n1', 'n2']);
    act(() => { selectKey(lane('hue'), lane('hue').keys[0]); });
    press('Escape');
    expect(kfUi.keySel).toBeNull();
    expect(E.snMulti.size).toBe(2);
    press('Escape');
    expect(E.snMulti.size).toBe(0);
  });

  it('a stale single selection (its key gone) does not swallow the Esc', () => {
    activate('[data-wf]');
    E.snMulti = new Set(['n1']);
    kfUi.keySel = { trId: 'dim', i: 0, key: [99, 0.5] };             // a key no lane holds
    press('Escape');
    expect(kfUi.keySel).toBeNull();
    expect(E.snMulti.size).toBe(0);
  });
});

describe('B4: F keys only a lane the user picked', () => {
  it('another panel in front, no lane selected: nothing is keyed and there is no undo step', () => {
    activate('[data-wf]');
    seekTo(12);                                                      // beat 24
    press('f');
    expect(lane('dim').keys).toHaveLength(2);
    expect(lane('hue').keys).toHaveLength(1);
    expect(undoDepth()).toBe(0);
  });

  it('another panel in front, a lane selected that no longer exists: nothing', () => {
    activate('[data-wf]');
    useApp.setState({ kfSel: 'gone' });
    press('f');
    expect(lane('dim').keys).toHaveLength(2);
    expect(undoDepth()).toBe(0);
  });

  it('another panel in front, HUE selected in KEYFRAMES: F keys HUE (the live "key it now")', () => {
    activate('[data-wf]');
    act(() => { useApp.getState().setKfSel('hue'); });               // a pick (setKfSel), not the automatic selection a song load makes
    seekTo(12);
    press('f');
    expect(lane('hue').keys.map((k) => k[0])).toEqual([6, 24]);
    expect(lane('dim').keys).toHaveLength(2);
    expect(undoDepth()).toBe(1);
  });

  it('KEYFRAMES in front: the selected lane, else the first (unchanged)', () => {
    activate('[data-kf]');
    seekTo(12);
    press('f');
    expect(lane('dim').keys.map((k) => k[0])).toEqual([6, 12, 24]);
    useApp.setState({ kfSel: 'hue' });
    seekTo(14);
    press('f');
    expect(lane('hue').keys.map((k) => k[0])).toEqual([6, 28]);
  });

  it('an app dialog up: F keys nothing behind it', () => {
    activate('[data-wf]');
    useApp.setState({ kfSel: 'hue' });
    const scrim = document.createElement('div'); scrim.className = 'st-scrim'; document.body.appendChild(scrim);
    press('f');
    expect(lane('hue').keys).toHaveLength(1);
    expect(undoDepth()).toBe(0);
  });
});

describe('← → step by the GRID division (0.24.0 — ½ beat was hard-coded)', () => {
  const dimKey = () => lane('dim').keys.find((k) => k[1] === 0.2)!;   // DIMMER's first key, wherever the arrows put it
  beforeEach(() => { keyBursts.nudge = null; activate('[data-kf]'); act(() => { selectKey(lane('dim'), lane('dim').keys[0]); }); });
  afterEach(() => { setKfPrefs({ kfGrid: '1/2' }); });

  it('GRID ⅓: → moves the key ⅓ beat a press, laid from where the run began — three presses are exactly one beat, one undo step', () => {
    setKfPrefs({ kfGrid: '1/3' });
    expect(press('ArrowRight').defaultPrevented).toBe(true);
    expect(dimKey()[0]).toBe(6.333);
    press('ArrowRight');
    expect(dimKey()[0]).toBe(6.667);
    press('ArrowRight');
    expect(dimKey()[0]).toBe(7);                                     // never 6.999: each press from the run's start, not from 6.667
    expect(undoDepth()).toBe(1);
    press('ArrowLeft'); press('ArrowLeft'); press('ArrowLeft');
    expect(dimKey()[0]).toBe(6);                                     // back where it began: no edit, no step
    expect(undoDepth()).toBe(0);
  });

  it('GRID BAR: a bar a press; ⅛: an eighth of a beat', () => {
    setKfPrefs({ kfGrid: '4' });
    press('ArrowRight');
    expect(dimKey()[0]).toBe(10);
    keyBursts.nudge = null;
    setKfPrefs({ kfGrid: '1/8' });
    press('ArrowLeft');
    expect(dimKey()[0]).toBe(9.875);
  });

  it('Alt, or SNAP off: 1/16 beat whatever the grid; Shift: a bar', () => {
    setKfPrefs({ kfGrid: '1/3' });
    press('ArrowRight', { altKey: true });
    expect(dimKey()[0]).toBe(6.063);
    keyBursts.nudge = null;
    useApp.setState({ kfSnap: false });
    press('ArrowRight');
    expect(dimKey()[0]).toBe(6.126);
    keyBursts.nudge = null;
    press('ArrowLeft', { shiftKey: true });
    expect(dimKey()[0]).toBe(2.126);
  });
});

describe('B6: M and F stamp what is HEARD while playing', () => {
  function playFrom(t: number, elapsed: number) {
    setBuffer({ duration: 30, numberOfChannels: 1, length: 30 * 44100, sampleRate: 44100 } as unknown as AudioBuffer);
    seekTo(t);
    play();
    FakeAudioContext.last!.currentTime += elapsed;                 // the render clock has run `elapsed` seconds since play
  }

  it('M while playing: the cue lands where the downbeat was heard, 0.15 s behind the render position', () => {
    const addCueAt = vi.fn();
    useApp.setState({ addCueAt });
    playFrom(10, 2);
    expect(now()).toBeCloseTo(12, 6);
    press('m');
    expect(addCueAt).toHaveBeenCalledTimes(1);
    expect(addCueAt.mock.calls[0][0]).toBeCloseTo(12 - FakeAudioContext.LATENCY, 2);
  });

  it('M is stamped at the moment the key went down (the event\'s timeStamp), not when the handler ran', () => {
    const addCueAt = vi.fn();
    useApp.setState({ addCueAt });
    playFrom(10, 2);
    const ev = new KeyboardEvent('keydown', { key: 'm', bubbles: true, cancelable: true });
    Object.defineProperty(ev, 'timeStamp', { value: performance.now() - 50 });
    act(() => { document.body.dispatchEvent(ev); });
    expect(addCueAt.mock.calls[0][0]).toBeCloseTo(12 - FakeAudioContext.LATENCY - 0.05, 2);
  });

  it('M paused: the playhead, as before', () => {
    const addCueAt = vi.fn();
    useApp.setState({ addCueAt });
    seekTo(7.5);
    press('m');
    expect(addCueAt.mock.calls[0][0]).toBe(7.5);
  });

  it('F with SNAP off while playing: the key sits on the heard beat', () => {
    activate('[data-kf]');
    useApp.setState({ kfSnap: false, kfSel: 'hue' });
    playFrom(10, 2);                                                 // heard 11.85 s = beat 23.7
    press('f');
    const added = lane('hue').keys.find((k) => k[0] > 6)!;
    expect(added[0]).toBeCloseTo(23.7, 2);
  });
});
