/**
 * 0.23.1 round 3 — the native Edit menu. R3.5: Edit › Cut and Paste cut and pasted keys or notes behind an app
 * dialog (Settings, KEYBOARD SHORTCUTS, TRANSFER WORK…) when no field was focused. R3.8: Edit › Copy with nothing
 * of the app's selected but a line of the page selected (the LOG, outside any field) said 'copy: nothing
 * selected', while Ctrl+C copied it natively — the menu now copies the page's selection the same way.
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installNativeCommands } from './commands';
import { useKeyboard } from '@/shell/useKeyboard';
import { E, setActiveSong, setNotes, songDataFor, type KfPoint, type SigNote } from '@/engine/state';
import type { Analysis } from '@/engine/analysis';
import { kfUi, selectKey } from '@/engine/drawKf';
import { clipInfo, copyKeys } from '@/engine/keyframes';
import { clearNoteClipboard, copyNotes } from '@/engine/noteClipboard';
import { discardLastUndo, undoDepth } from '@/engine/notes';
import { pause, seekTo, useTransport } from '@/engine/clock';
import { useApp } from '@/store/app';
import { logEntries } from '@/log/log';

let host: HTMLDivElement, root: Root, stopCommands: () => void;
let listeners: Map<string, (payload: unknown) => void>;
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
    <div data-panel-key="notes"><div data-notes>SIGNAL NOTES</div></div>
    <div data-panel-key="log"><div data-log-line>12:00:01 info analysis complete in 2.1s</div></div>
  </>;
}
function menu(command: string) { act(() => { listeners.get('strukture_native_command')!({ command }); }); }
function activate(selector: string) { act(() => { host.querySelector(selector)!.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true })); }); }
function dialog(): HTMLElement { const s = document.createElement('div'); s.className = 'st-scrim about-scrim'; s.appendChild(document.createElement('div')).className = 'about-modal'; document.body.appendChild(s); return s; }
const lane = (id: string) => E.kfTracks.find((t) => t.id === id)!;
const note = (id: string, start: number): SigNote => ({ id, lane: 0, start, dur: 1, label: id, velocity: 0.8, curve: 'hold' });
const lastLogId = () => logEntries().at(-1)?.id ?? 0;
const logSince = (mark: number) => logEntries().filter((e) => e.id > mark);
/** Select a line of the page, outside any field, as a drag over the LOG does. */
function selectLogLine() {
  const el = host.querySelector('[data-log-line]')!;
  const range = document.createRange();
  range.selectNodeContents(el);
  const sel = window.getSelection()!;
  sel.removeAllRanges();
  sel.addRange(range);
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  listeners = new Map();
  vi.stubGlobal('__JUCE__', { backend: { emitEvent() {}, addEventListener: (name: string, cb: (p: unknown) => void) => { listeners.set(name, cb); return name; }, removeEventListener: (h: unknown) => { listeners.delete(String(h)); } } });
  while (undoDepth()) discardLastUndo();
  clearNoteClipboard();
  songDataFor('edit-menu-dlg').analysis = analysis();
  setActiveSong('edit-menu-dlg');
  E.lanes = [{ name: 'Low', color: '#f00' }];
  setNotes([note('n1', 2), note('n2', 6)]);
  E.kfTracks = [
    { id: 'dim', name: 'Dimmer', addr: '/dim', color: '#ff4d8f', smooth: false, keys: [[6, 0.2, 'linear'], [12, 0.8, 'linear'], [18, 0.4, 'linear']] as KfPoint[] },
    { id: 'hue', name: 'Hue', addr: '', color: '#7dd8ff', smooth: false, keys: [[6, 0.5, 'linear']] as KfPoint[] },
  ];
  songDataFor('edit-menu-dlg').kfTracks = E.kfTracks;
  E.paramGroups = []; songDataFor('edit-menu-dlg').paramGroups = [];
  E.kfSolo = null; E.snMulti = new Set();
  kfUi.multi = new Set(); kfUi.keySel = null;
  useApp.setState({ ready: true, kfSnap: true, kfSel: 'dim', kfSelAuto: false, kfMenu: null, kfDraw: false, snSel: null, settingsOpen: false });
  useTransport.setState({ playing: false, dur: 30 });
  seekTo(0);
  window.getSelection()?.removeAllRanges();
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host);
  act(() => { root.render(<Harness />); });
  stopCommands = installNativeCommands();
});
afterEach(() => {
  stopCommands();
  pause();
  act(() => { root.unmount(); }); host.remove();
  document.querySelectorAll('.st-scrim').forEach((el) => el.remove());
  window.getSelection()?.removeAllRanges();
  delete (document as unknown as { execCommand?: unknown }).execCommand;
  vi.restoreAllMocks(); vi.unstubAllGlobals();
});

describe('R3.5: Edit › Cut and Paste leave the lanes and notes behind a dialog alone', () => {
  it('a key selected, a dialog up: Cut cuts nothing, Paste pastes nothing, no undo step', () => {
    activate('[data-kf]');
    act(() => { copyKeys([lane('hue').keys[0]]); });
    act(() => { selectKey(lane('dim'), lane('dim').keys[1]); });
    dialog();
    menu('cut');
    expect(lane('dim').keys).toHaveLength(3);
    expect(clipInfo()).toEqual({ keys: 1, tracks: 1 });              // the clipboard still holds HUE's key
    seekTo(12);
    menu('paste');
    expect(E.kfTracks.flatMap((t) => t.keys)).toHaveLength(4);
    expect(undoDepth()).toBe(0);
  });

  it('Settings open: Paste into SIGNAL NOTES behind it pastes nothing', () => {
    activate('[data-notes]');
    useApp.setState({ snSel: 'n1' });
    act(() => { copyNotes(); });
    act(() => { useApp.getState().openSettings(true); });
    seekTo(10);
    menu('paste');
    expect(E.notes).toHaveLength(2);
    expect(undoDepth()).toBe(0);
  });

  it('the dialog closed, the same menu items work again', () => {
    activate('[data-kf]');
    act(() => { selectKey(lane('dim'), lane('dim').keys[1]); });
    const s = dialog();
    menu('cut');
    expect(lane('dim').keys).toHaveLength(3);
    s.remove();
    menu('cut');
    expect(lane('dim').keys).toHaveLength(2);
    expect(undoDepth()).toBe(1);
  });
});

describe('R3.8: Edit › Copy with a line of the page selected copies it, as Ctrl+C does', () => {
  it('nothing of the app selected, a LOG line selected: the document copies it, and no "nothing selected"', () => {
    const exec = vi.fn(() => true);
    Object.defineProperty(document, 'execCommand', { value: exec, configurable: true, writable: true });
    activate('[data-log-line]');
    selectLogLine();
    const mark = lastLogId();
    menu('copy');
    expect(exec).toHaveBeenCalledWith('copy', false, undefined);
    expect(logSince(mark).filter((e) => /nothing selected/.test(e.msg))).toEqual([]);
  });

  it('the WebView refuses execCommand (no user gesture in the page): the text goes through the async clipboard', () => {
    Object.defineProperty(document, 'execCommand', { value: vi.fn(() => false), configurable: true, writable: true });
    const writeText = vi.fn(() => Promise.resolve());
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText, readText: () => Promise.reject(new Error('denied')) } });
    activate('[data-log-line]');
    selectLogLine();
    menu('copy');
    expect(writeText).toHaveBeenCalledWith('12:00:01 info analysis complete in 2.1s');
  });

  it('Cut with only a page selection copies it (the page cannot be cut) and cuts no key', () => {
    const exec = vi.fn(() => true);
    Object.defineProperty(document, 'execCommand', { value: exec, configurable: true, writable: true });
    activate('[data-log-line]');
    selectLogLine();
    menu('cut');
    expect(exec).toHaveBeenCalledWith('copy', false, undefined);
    expect(lane('dim').keys).toHaveLength(3);
  });

  it('keys selected: Copy is still the keys\' (the app\'s selection first)', () => {
    const exec = vi.fn(() => true);
    Object.defineProperty(document, 'execCommand', { value: exec, configurable: true, writable: true });
    activate('[data-kf]');
    act(() => { copyKeys([lane('dim').keys[0], lane('hue').keys[0]]); });
    expect(clipInfo()).toEqual({ keys: 2, tracks: 2 });
    act(() => { selectKey(lane('dim'), lane('dim').keys[1]); });
    selectLogLine();
    menu('copy');
    expect(clipInfo()).toEqual({ keys: 1, tracks: 1 });
    expect(exec).not.toHaveBeenCalled();
  });

  it('nothing selected anywhere: the log still says so', () => {
    activate('[data-log-line]');
    const mark = lastLogId();
    menu('copy');
    expect(logSince(mark).some((e) => /copy: nothing selected/.test(e.msg))).toBe(true);
  });
});
