/**
 * 0.23.1 round 3 — the keyboard's remaining holes, each case reproducing the report's scenario:
 * R3.1 F from another panel keyed the lane a song load (or a fallback) had put in the selection by itself,
 * R3.4 Esc with Settings open cleared a key BEHIND it and left Settings up, R3.5 Delete / Backspace, Ctrl-X and
 * Ctrl-V edited the lanes and notes behind an app dialog, R3.7 I and O stamped the render position while playing.
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useKeyboard } from './useKeyboard';
import { E, setActiveSong, setNotes, songDataFor, type KfPoint, type SigNote } from '@/engine/state';
import type { Analysis } from '@/engine/analysis';
import { kfUi, pruneKfSelection, selectKey, selectKeys } from '@/engine/drawKf';
import { copyKeys } from '@/engine/keyframes';
import { discardLastUndo, undoDepth } from '@/engine/notes';
import { clearNoteClipboard, copyNotes } from '@/engine/noteClipboard';
import { activateSong } from '@/engine/songs';
import { now, pause, play, seekTo, setBuffer, useTransport } from '@/engine/clock';
import { useApp } from '@/store/app';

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
const fakeBuffer = () => ({ duration: 30, numberOfChannels: 1, length: 30 * 44100, sampleRate: 44100 } as unknown as AudioBuffer);
function Harness() {
  useKeyboard();
  return <>
    <div data-panel-key="keyframes"><div data-kf>KEYFRAMES</div></div>
    <div data-panel-key="waveform"><div data-wf>WAVEFORM</div></div>
    <div data-panel-key="notes"><div data-notes>SIGNAL NOTES</div></div>
    <input data-field />
  </>;
}
function press(key: string, init: KeyboardEventInit = {}, target: Element = document.body) {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init });
  act(() => { target.dispatchEvent(event); });
  return event;
}
function activate(selector: string) { act(() => { host.querySelector(selector)!.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true })); }); }
/** An app dialog as the app draws one (TRANSFER WORK…, NOTCH PARAMETERS…, About, a package): its scrim over everything. */
function dialog(): HTMLElement { const s = document.createElement('div'); s.className = 'st-scrim la-scrim'; s.appendChild(document.createElement('div')).className = 'about-modal'; document.body.appendChild(s); return s; }
const lane = (id: string) => E.kfTracks.find((t) => t.id === id)!;
const note = (id: string, start: number): SigNote => ({ id, lane: 0, start, dur: 1, label: id, velocity: 0.8, curve: 'hold' });
const tracks = () => [
  { id: 'dim', name: 'Dimmer', addr: '/dim', color: '#ff4d8f', smooth: false, keys: [[6, 0.2, 'linear'], [12, 0.8, 'linear']] as KfPoint[] },
  { id: 'hue', name: 'Hue', addr: '/hue', color: '#7dd8ff', smooth: false, keys: [[6, 0.5, 'linear']] as KfPoint[] },
];

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  while (undoDepth()) discardLastUndo();
  clearNoteClipboard();
  songDataFor('kb-r3').analysis = analysis();
  setActiveSong('kb-r3');
  E.lanes = [{ name: 'Low', color: '#f00' }];
  setNotes([note('n1', 2), note('n2', 6)]);
  E.kfTracks = tracks();
  songDataFor('kb-r3').kfTracks = E.kfTracks;
  E.paramGroups = []; songDataFor('kb-r3').paramGroups = [];
  E.kfSolo = null; E.snMulti = new Set();
  kfUi.multi = new Set(); kfUi.keySel = null;
  useApp.setState({ ready: true, kfSnap: true, kfSel: null, kfSelAuto: false, kfMenu: null, kfDraw: false, midiLearn: null, snSel: null, settingsOpen: false, secEditor: false, drawer: false });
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

describe('R3.1: F from another panel keys only a lane the USER picked', () => {
  it('from the state a song load leaves (KEYFRAMES never touched): F on the WAVEFORM keys nothing, no undo step', async () => {
    useApp.setState({ songs: [{ id: 'kb-r3-song', name: 'Song', dur: 30, bpm: 120, nEv: 0, tcOffset: '00:00:00:00', source: '', jobs: { stems: '—', analyze: '—', midi: '—', cues: '—' } }], activeSong: 0 });
    const d = songDataFor('kb-r3-song');
    d.buffer = fakeBuffer(); d.analysis = analysis(); d.seeded = true; d.notes = []; d.kfTracks = tracks(); d.paramGroups = [];
    await act(async () => { await activateSong(0); });
    expect(E.songId).toBe('kb-r3-song');
    expect(useApp.getState().kfSel).toBe('dim');                    // the load put the first lane there by itself…
    expect(useApp.getState().kfSelAuto).toBe(true);                 // …and says so
    while (undoDepth()) discardLastUndo();
    activate('[data-wf]');
    seekTo(12);                                                      // beat 24
    press('f');
    expect(lane('dim').keys).toHaveLength(2);
    expect(lane('hue').keys).toHaveLength(1);
    expect(undoDepth()).toBe(0);
    // the user picks a lane in KEYFRAMES: from then on F is the live "key it now" on it
    act(() => { useApp.getState().setKfSel('dim'); });
    press('f');
    expect(lane('dim').keys.map((k) => k[0])).toEqual([6, 12, 24]);
    expect(undoDepth()).toBe(1);
  });

  it('KEYFRAMES in front keeps keying the lane the load selected (the first) — the rule is only for other panels', () => {
    act(() => { useApp.getState().setKfSelAuto('dim'); });
    activate('[data-kf]');
    seekTo(12);
    press('f');
    expect(lane('dim').keys.map((k) => k[0])).toEqual([6, 12, 24]);
  });

  it('the selected lane gone (undo, delete): the fallback to the first lane is automatic, F from the WAVEFORM keys nothing', () => {
    act(() => { useApp.getState().setKfSel('hue'); });
    E.kfTracks = E.kfTracks.filter((t) => t.id !== 'hue');           // an undo took HUE away
    act(() => { pruneKfSelection(); });
    expect(useApp.getState().kfSel).toBe('dim');
    expect(useApp.getState().kfSelAuto).toBe(true);
    activate('[data-wf]');
    seekTo(12);
    press('f');
    expect(lane('dim').keys).toHaveLength(2);
    expect(undoDepth()).toBe(0);
  });

  it('setKfSel (a pick) clears the automatic mark, setKfSelAuto sets it', () => {
    act(() => { useApp.getState().setKfSelAuto('hue'); });
    expect(useApp.getState()).toMatchObject({ kfSel: 'hue', kfSelAuto: true });
    act(() => { useApp.getState().setKfSel('hue'); });
    expect(useApp.getState()).toMatchObject({ kfSel: 'hue', kfSelAuto: false });
  });
});

describe('R3.4: Esc with a dialog open closes the dialog, nothing behind it', () => {
  it('one key selected, Settings open: one Esc closes Settings and keeps the key', () => {
    activate('[data-kf]');
    const k = lane('dim').keys[1];
    act(() => { selectKey(lane('dim'), k); });
    act(() => { useApp.getState().openSettings(true); });
    press('Escape');
    expect(useApp.getState().settingsOpen).toBe(false);
    expect(kfUi.keySel?.key).toBe(k);
    press('Escape');                                                 // the next Esc is the selection's again
    expect(kfUi.keySel).toBeNull();
  });

  it('Settings open over an expanded lane and a SIGNAL NOTES selection: both stay', () => {
    activate('[data-kf]');
    E.kfSolo = 'dim';
    E.snMulti = new Set(['n1']);
    act(() => { useApp.getState().openSettings(true); });
    press('Escape');
    expect(useApp.getState().settingsOpen).toBe(false);
    expect(E.kfSolo).toBe('dim');
    expect(E.snMulti.size).toBe(1);
  });

  it('another app dialog up (it closes through its own listener): the keys, EXPAND and the notes behind it are left alone', () => {
    activate('[data-kf]');
    E.kfSolo = 'dim';
    E.snMulti = new Set(['n1']);
    act(() => { selectKeys([lane('dim').keys[0], lane('dim').keys[1]]); });
    dialog();
    press('Escape');
    expect(kfUi.multi.size).toBe(2);
    expect(E.kfSolo).toBe('dim');
    expect(E.snMulti.size).toBe(1);
  });

  it('a dialog opened OVER Settings: its own Esc closes it, Settings stays up', () => {
    act(() => { useApp.getState().openSettings(true); });
    const settingsScrim = document.createElement('div'); settingsScrim.className = 'st-scrim';
    settingsScrim.appendChild(document.createElement('div')).className = 'st-modal';
    document.body.appendChild(settingsScrim);
    dialog();
    press('Escape');
    expect(useApp.getState().settingsOpen).toBe(true);
  });
});

describe('R3.5: nothing is deleted, cut or pasted behind an app dialog', () => {
  it('a key selected, KEYBOARD SHORTCUTS (or any dialog) up: Delete and Backspace delete nothing', () => {
    activate('[data-kf]');
    act(() => { selectKey(lane('dim'), lane('dim').keys[1]); });
    dialog();
    press('Delete'); press('Backspace');
    expect(lane('dim').keys).toHaveLength(2);
    expect(undoDepth()).toBe(0);
    expect(kfUi.keySel).not.toBeNull();                              // still selected for when the dialog closes
  });

  it('several keys selected behind a dialog: Delete deletes nothing', () => {
    activate('[data-wf]');
    act(() => { selectKeys([lane('dim').keys[0], lane('hue').keys[0]]); });
    dialog();
    press('Delete');
    expect(lane('dim').keys).toHaveLength(2);
    expect(lane('hue').keys).toHaveLength(1);
    expect(undoDepth()).toBe(0);
  });

  it('SIGNAL NOTES in front, notes selected, a dialog up: Delete deletes no note', () => {
    activate('[data-notes]');
    E.snMulti = new Set(['n1', 'n2']);
    useApp.setState({ snSel: 'n1' });
    dialog();
    press('Delete');
    expect(E.notes).toHaveLength(2);
    expect(undoDepth()).toBe(0);
  });

  it('Settings open (no scrim needed to tell): Delete deletes nothing behind it', () => {
    activate('[data-kf]');
    act(() => { selectKey(lane('dim'), lane('dim').keys[1]); });
    act(() => { useApp.getState().openSettings(true); });
    press('Delete');
    expect(lane('dim').keys).toHaveLength(2);
    expect(undoDepth()).toBe(0);
  });

  it('Ctrl-X and Ctrl-V behind a dialog: no key cut, none pasted — and the key is not kept from the dialog', () => {
    activate('[data-kf]');
    act(() => { copyKeys([lane('hue').keys[0]]); });
    act(() => { selectKey(lane('dim'), lane('dim').keys[1]); });
    dialog();
    expect(press('x', { ctrlKey: true }).defaultPrevented).toBe(false);
    expect(lane('dim').keys).toHaveLength(2);
    seekTo(12);
    expect(press('v', { ctrlKey: true }).defaultPrevented).toBe(false);
    expect(E.kfTracks.flatMap((t) => t.keys)).toHaveLength(3);
    expect(undoDepth()).toBe(0);
  });

  it('Ctrl-V with SIGNAL NOTES in front behind a dialog: no note pasted', () => {
    activate('[data-notes]');
    useApp.setState({ snSel: 'n1' });
    act(() => { copyNotes(); });
    dialog();
    seekTo(12);
    press('v', { ctrlKey: true });
    expect(E.notes).toHaveLength(2);
    expect(undoDepth()).toBe(0);
  });

  it('the dialog gone, the same keys work again', () => {
    activate('[data-kf]');
    act(() => { selectKey(lane('dim'), lane('dim').keys[1]); });
    const s = dialog();
    press('Delete');
    expect(lane('dim').keys).toHaveLength(2);
    s.remove();
    press('Delete');
    expect(lane('dim').keys).toHaveLength(1);
    expect(undoDepth()).toBe(1);
  });
});

describe('R3.7: I and O stamp what is HEARD while playing', () => {
  function playFrom(t: number, elapsed: number) {
    setBuffer(fakeBuffer());
    seekTo(t);
    play();
    FakeAudioContext.last!.currentTime += elapsed;
  }

  it('I and O while playing: the loop points land where they were heard, 0.15 s behind the render position', () => {
    playFrom(10, 2);
    expect(now()).toBeCloseTo(12, 6);
    press('i');
    expect(useTransport.getState().loopA).toBeCloseTo(12 - FakeAudioContext.LATENCY, 2);
    FakeAudioContext.last!.currentTime += 3;                        // render 15 s
    press('o');
    expect(useTransport.getState().loopB).toBeCloseTo(15 - FakeAudioContext.LATENCY, 2);
    expect(useTransport.getState().loopOn).toBe(true);
  });

  it('paused: the playhead, as before', () => {
    seekTo(7.5);
    press('i');
    seekTo(9.25);
    press('o');
    expect(useTransport.getState()).toMatchObject({ loopA: 7.5, loopB: 9.25 });
  });
});
