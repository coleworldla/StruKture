/**
 * 0.23.1 final review, the keys and the Edit menu under a dialog:
 * W1 the BPM / BEAT GRID editor (a portal, role=dialog aria-modal, no .st-scrim) was no dialog to the keys — Edit › Cut
 * and Paste acted on the KEYFRAMES lanes behind it, and with the focus fallen to the page Delete and F did too;
 * W2 Edit › Cut / Paste / Select All acted while the KEYFRAMES right-click dialog was open (the keyboard lets only Esc
 * and Space through then — the dialog holds keys by reference); W3 Ctrl-A on a dialog selected every note of the song
 * (and kept the key from the dialog), and a later Delete from another panel deleted them with SIGNAL NOTES nowhere on
 * screen; W4 M added a cue behind a dialog.
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useKeyboard } from './useKeyboard';
import { TempoEditor } from './TempoEditor';
import { KeyboardShortcutsDialog, closeShortcuts, openShortcuts } from './KeyboardShortcutsDialog';
import { installNativeCommands } from '@/bridge/commands';
import { E, setActiveSong, setNotes, songDataFor, type KfPoint, type SigNote } from '@/engine/state';
import type { Analysis } from '@/engine/analysis';
import { kfUi, selectKey } from '@/engine/drawKf';
import { clipInfo, copyKeys } from '@/engine/keyframes';
import { discardLastUndo, undoDepth } from '@/engine/notes';
import { clearNoteClipboard } from '@/engine/noteClipboard';
import { pause, seekTo, useTransport } from '@/engine/clock';
import { useApp } from '@/store/app';
import { logEntries } from '@/log/log';

let host: HTMLDivElement, root: Root, stopCommands: () => void;
let listeners: Map<string, (payload: unknown) => void>;
function analysis(): Analysis {
  const f = new Float32Array(900).fill(0.5);
  return { dur: 30, sr: 44100, bpm: 120, beatDur: 0.5, totalBeats: 60, beats: [0], downbeats: [0],
    C: { full: f, low: f, bass: f, mid: f, high: f, pitch: f, energy: f, brightness: f, vocal: f, density: f },
    flux: f, wpk: f, pitchData: f, events: { KICK: [], SNARE: [], HAT: [] }, allEvents: [], sections: [{ start: 0, end: 30, name: 'Song', e: 0.5, color: '#fff' }], bassNotes: [] } as Analysis;
}
function Harness({ notes = true, tempo = false }: { notes?: boolean; tempo?: boolean }) {
  useKeyboard();
  return <>
    <div data-panel-key="keyframes"><div data-kf>KEYFRAMES</div></div>
    <div data-panel-key="waveform"><div data-wf>WAVEFORM</div></div>
    {notes && <div data-panel-key="notes"><div data-notes>SIGNAL NOTES</div></div>}
    <KeyboardShortcutsDialog />
    {tempo && <TempoEditor close={() => { /* the test closes it by re-rendering */ }} />}
  </>;
}
function render(props: { notes?: boolean; tempo?: boolean } = {}) { act(() => { root.render(<Harness {...props} />); }); }
function menu(command: string) { act(() => { listeners.get('strukture_native_command')!({ command }); }); }
function press(key: string, init: KeyboardEventInit = {}, target: Element = document.body) {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init });
  act(() => { target.dispatchEvent(event); });
  return event;
}
function activate(selector: string) { act(() => { host.querySelector(selector)!.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true })); }); }
/** A press on a page element that takes no focus (the tempo editor's backdrop): the focus falls to the page. */
function focusToPage() { act(() => { (document.activeElement as HTMLElement | null)?.blur(); }); expect(document.activeElement).toBe(document.body); }
const lane = (id: string) => E.kfTracks.find((t) => t.id === id)!;
const note = (id: string, start: number): SigNote => ({ id, lane: 0, start, dur: 1, label: id, velocity: 0.8, curve: 'hold' });
const lastLogId = () => logEntries().at(-1)?.id ?? 0;
const logSince = (mark: number) => logEntries().filter((e) => e.id > mark).map((e) => e.msg);

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  listeners = new Map();
  vi.stubGlobal('__JUCE__', { backend: { emitEvent() {}, addEventListener: (name: string, cb: (p: unknown) => void) => { listeners.set(name, cb); return name; }, removeEventListener: (h: unknown) => { listeners.delete(String(h)); } } });
  while (undoDepth()) discardLastUndo();
  clearNoteClipboard();
  songDataFor('kb-dialogs').analysis = analysis();
  setActiveSong('kb-dialogs');
  E.lanes = [{ name: 'Low', color: '#f00' }];
  setNotes([note('n1', 2), note('n2', 6), note('n3', 10)]);
  E.cues = [];
  E.kfTracks = [
    { id: 'dim', name: 'Dimmer', addr: '/dim', color: '#ff4d8f', smooth: false, keys: [[6, 0.2, 'linear'], [12, 0.8, 'linear'], [18, 0.4, 'linear']] as KfPoint[] },
    { id: 'hue', name: 'Hue', addr: '/hue', color: '#7dd8ff', smooth: false, keys: [[6, 0.5, 'linear']] as KfPoint[] },
  ];
  songDataFor('kb-dialogs').kfTracks = E.kfTracks;
  E.paramGroups = []; songDataFor('kb-dialogs').paramGroups = [];
  E.kfSolo = null; E.snMulti = new Set();
  kfUi.multi = new Set(); kfUi.keySel = null;
  useApp.setState({ ready: true, kfSnap: true, kfSel: 'dim', kfSelAuto: false, kfMenu: null, kfDraw: false, midiLearn: null, snSel: null, settingsOpen: false, secEditor: false, drawer: false });
  useTransport.setState({ playing: false, dur: 30, loopA: null, loopB: null, loopOn: false });
  seekTo(10);
  closeShortcuts();
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host);
  stopCommands = installNativeCommands();
});
afterEach(() => {
  stopCommands();
  pause();
  act(() => { root.unmount(); }); host.remove();
  act(() => { closeShortcuts(); });
  document.querySelectorAll('.st-scrim').forEach((el) => el.remove());
  vi.restoreAllMocks(); vi.unstubAllGlobals();
});

describe('W1: the BPM / BEAT GRID editor is a dialog to the keys and the Edit menu', () => {
  it('open over KEYFRAMES with a key selected: Edit › Cut cuts nothing, Paste pastes nothing', () => {
    render();
    activate('[data-kf]');
    act(() => { copyKeys([lane('hue').keys[0]]); });
    act(() => { selectKey(lane('dim'), lane('dim').keys[1]); });
    render({ tempo: true });
    expect(document.querySelector('[aria-modal="true"]')).not.toBeNull();
    menu('cut');
    expect(lane('dim').keys).toHaveLength(3);
    expect(clipInfo()).toEqual({ keys: 1, tracks: 1 });               // still HUE's key: the cut copied nothing either
    seekTo(20);
    menu('paste');
    expect(E.kfTracks.flatMap((t) => t.keys)).toHaveLength(4);
    expect(undoDepth()).toBe(0);
  });

  it('the focus fallen to the page (a press on its backdrop): Delete deletes no key, F adds none', () => {
    render();
    activate('[data-kf]');
    act(() => { selectKey(lane('dim'), lane('dim').keys[1]); });
    render({ tempo: true });
    focusToPage();
    press('Delete'); press('Backspace');
    expect(lane('dim').keys).toHaveLength(3);
    seekTo(20);
    press('f');
    expect(E.kfTracks.flatMap((t) => t.keys)).toHaveLength(4);
    expect(undoDepth()).toBe(0);
    expect(kfUi.keySel).not.toBeNull();                               // still selected for when the editor closes
  });

  it('the editor closed, the same keys and menu items work again', () => {
    render();
    activate('[data-kf]');
    act(() => { selectKey(lane('dim'), lane('dim').keys[1]); });
    render({ tempo: true });
    focusToPage();
    press('Delete');
    expect(lane('dim').keys).toHaveLength(3);
    render({ tempo: false });
    press('Delete');
    expect(lane('dim').keys).toHaveLength(2);
    act(() => { selectKey(lane('dim'), lane('dim').keys[0]); });
    menu('cut');
    expect(lane('dim').keys).toHaveLength(1);
  });

  it('Esc with the focus on the page closes nothing behind the editor (its selection stays)', () => {
    render();
    activate('[data-kf]');
    act(() => { selectKey(lane('dim'), lane('dim').keys[1]); });
    render({ tempo: true });
    focusToPage();
    press('Escape');
    expect(kfUi.keySel).not.toBeNull();
  });

  it('no aria-modal element is mounted when no dialog is open (the page itself is no dialog)', () => {
    render();
    expect(document.querySelector('[aria-modal="true"]')).toBeNull();
  });
});

describe('W2: the Edit menu leaves the KEYFRAMES right-click dialog\'s keys alone', () => {
  function openKeyDialog() {
    const key = lane('dim').keys[1];
    act(() => { selectKey(lane('dim'), key); });
    act(() => { useApp.getState().setKfMenu({ x: 10, y: 10, target: 'key', trId: 'dim', key, beat: 12, from: 'canvas' }); });
    return key;
  }

  it('Cut does not remove the key the dialog shows; Paste pastes nothing behind it; no undo step', () => {
    render();
    activate('[data-kf]');
    act(() => { copyKeys([lane('hue').keys[0]]); });
    const key = openKeyDialog();
    const mark = lastLogId();
    menu('cut');
    expect(lane('dim').keys).toContain(key);
    expect(lane('dim').keys).toHaveLength(3);
    seekTo(20);
    menu('paste');
    expect(E.kfTracks.flatMap((t) => t.keys)).toHaveLength(4);
    expect(undoDepth()).toBe(0);
    expect(useApp.getState().kfMenu).not.toBeNull();
    expect(logSince(mark).filter((m) => /dialog is open/.test(m))).toHaveLength(2);
  });

  it('Select All does not widen the dialog\'s selection', () => {
    render();
    activate('[data-kf]');
    const key = openKeyDialog();
    menu('select_all');
    expect(kfUi.multi.size).toBe(0);
    expect(kfUi.keySel?.key).toBe(key);
  });

  it('Copy still copies (it changes nothing the dialog shows)', () => {
    render();
    activate('[data-kf]');
    openKeyDialog();
    menu('copy');
    expect(clipInfo()).toEqual({ keys: 1, tracks: 1 });
    expect(lane('dim').keys).toHaveLength(3);
  });

  it('the dialog closed: Cut cuts again', () => {
    render();
    activate('[data-kf]');
    openKeyDialog();
    act(() => { useApp.getState().setKfMenu(null); });
    menu('cut');
    expect(lane('dim').keys).toHaveLength(2);
    expect(undoDepth()).toBe(1);
  });
});

describe('W3: Ctrl-A under a dialog selects nothing, and Delete takes notes only with SIGNAL NOTES on screen', () => {
  it('the report\'s case: KEYFRAMES + WAVEFORM only, Ctrl-A on KEYBOARD SHORTCUTS, Esc, Delete on the WAVEFORM — every note stays', () => {
    render({ notes: false });
    activate('[data-kf]');
    act(() => { openShortcuts(); });
    const modal = document.querySelector('.ks-modal')!;
    expect(modal).not.toBeNull();
    const ctrlA = press('a', { ctrlKey: true }, modal);
    expect(E.snMulti.size).toBe(0);
    expect(ctrlA.defaultPrevented).toBe(false);                       // the dialog keeps its own Ctrl-A (its text)
    press('Escape', {}, modal);
    expect(document.querySelector('.ks-modal')).toBeNull();
    activate('[data-wf]');
    press('Delete');
    expect(E.notes).toHaveLength(3);
    expect(undoDepth()).toBe(0);
  });

  it('Settings open: Ctrl-A and Edit › Select All select no note and no key', () => {
    render();
    activate('[data-kf]');
    act(() => { useApp.getState().openSettings(true); });
    expect(press('a', { ctrlKey: true }).defaultPrevented).toBe(false);
    expect(press('a', { ctrlKey: true, shiftKey: true }).defaultPrevented).toBe(false);
    menu('select_all');
    expect(E.snMulti.size).toBe(0);
    expect(kfUi.multi.size).toBe(0);
  });

  it('notes selected, SIGNAL NOTES not on screen: Delete from the WAVEFORM deletes none (the multi-selection and the single one)', () => {
    render({ notes: false });
    activate('[data-wf]');
    E.snMulti = new Set(['n1', 'n2', 'n3']);
    press('Delete');
    expect(E.notes).toHaveLength(3);
    E.snMulti = new Set();
    useApp.setState({ snSel: 'n2' });
    press('Backspace');
    expect(E.notes).toHaveLength(3);
    expect(undoDepth()).toBe(0);
  });

  it('SIGNAL NOTES on screen, the WAVEFORM in front: Delete still deletes its selected notes, as before', () => {
    render();
    activate('[data-wf]');
    E.snMulti = new Set(['n1', 'n2']);
    press('Delete');
    expect(E.notes.map((n) => n.id)).toEqual(['n3']);
  });

  it('no dialog, KEYFRAMES in front: Ctrl-A still selects every key of the lane and keeps the key from the page', () => {
    render();
    activate('[data-kf]');
    expect(press('a', { ctrlKey: true }).defaultPrevented).toBe(true);
    expect(kfUi.multi.size).toBe(3);
  });
});

describe('W4: M adds no cue behind a dialog', () => {
  it('Settings or KEYBOARD SHORTCUTS up: M adds nothing; closed, M adds a cue at the playhead', () => {
    render();
    activate('[data-wf]');
    act(() => { useApp.getState().openSettings(true); });
    press('m');
    expect(E.cues).toHaveLength(0);
    act(() => { useApp.getState().openSettings(false); });
    act(() => { openShortcuts(); });
    press('m');
    expect(E.cues).toHaveLength(0);
    expect(undoDepth()).toBe(0);
    act(() => { closeShortcuts(); });
    press('m');
    expect(E.cues.map((c) => c.t)).toEqual([10]);
  });
});
