/**
 * 0.23.1 B5 — the native Edit menu. MainComponent.cpp emits 'redo', 'cut', 'copy', 'paste', 'select_all' and
 * 'keyboard_shortcuts' as strukture_native_command; until 0.23.1 bridge/commands.ts logged them as "not handled
 * yet". They now run the keyboard's own actions (shell/editCommands.ts), a focused text field edits itself, and
 * Keyboard Shortcuts… opens a read-only dialog on the app's scrim. The menu items carry no accelerators, so a
 * press is one action: these cases also count the undo steps and keys an action leaves (exactly one).
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installNativeCommands } from './commands';
import { useKeyboard } from '@/shell/useKeyboard';
import { KeyboardShortcutsDialog, useShortcutsDialog } from '@/shell/KeyboardShortcutsDialog';
import { E, setActiveSong, setNotes, songDataFor, type KfPoint, type SigNote } from '@/engine/state';
import type { Analysis } from '@/engine/analysis';
import { kfUi, selectKey, selectKeys } from '@/engine/drawKf';
import { clipInfo, copyKeys, hasClipKeys } from '@/engine/keyframes';
import { clearNoteClipboard, noteClipboardCount } from '@/engine/noteClipboard';
import { clearHistory, redoDepth, undoDepth } from '@/engine/notes';
import { pause, seekTo, useTransport } from '@/engine/clock';
import { usePrefs } from '@/persist/prefs';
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
    <input data-field defaultValue="hello world" />
    <KeyboardShortcutsDialog />
  </>;
}
/** A click on the native menu: JUCE emits the command to the page. */
function menu(command: string) { act(() => { listeners.get('strukture_native_command')!({ command }); }); }
function press(key: string, init: KeyboardEventInit = {}, target: Element = document.body) {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init });
  act(() => { target.dispatchEvent(event); });
  return event;
}
function activate(selector: string) { act(() => { host.querySelector(selector)!.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true })); }); }
const lane = (id: string) => E.kfTracks.find((t) => t.id === id)!;
const note = (id: string, start: number): SigNote => ({ id, lane: 0, start, dur: 1, label: id, velocity: 0.8, curve: 'hold' });
const lastLogId = () => logEntries().at(-1)?.id ?? 0;
const logSince = (mark: number) => logEntries().filter((e) => e.id > mark);

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  listeners = new Map();
  vi.stubGlobal('__JUCE__', { backend: { emitEvent() {}, addEventListener: (name: string, cb: (p: unknown) => void) => { listeners.set(name, cb); return name; }, removeEventListener: (h: unknown) => { listeners.delete(String(h)); } } });
  clearHistory();
  clearNoteClipboard();
  songDataFor('edit-menu').analysis = analysis();
  setActiveSong('edit-menu');
  E.lanes = [{ name: 'Low', color: '#f00' }];
  setNotes([note('n1', 2), note('n2', 6)]);
  E.kfTracks = [
    { id: 'dim', name: 'Dimmer', addr: '/dim', color: '#ff4d8f', smooth: false, keys: [[6, 0.2, 'linear'], [12, 0.8, 'linear'], [18, 0.4, 'linear']] as KfPoint[] },
    { id: 'hue', name: 'Hue', addr: '', color: '#7dd8ff', smooth: false, keys: [[6, 0.5, 'linear']] as KfPoint[] },
  ];
  songDataFor('edit-menu').kfTracks = E.kfTracks;
  E.paramGroups = []; songDataFor('edit-menu').paramGroups = [];
  E.kfSolo = null; E.snMulti = new Set();
  kfUi.multi = new Set(); kfUi.keySel = null;
  useApp.setState({ ready: true, kfSnap: true, kfSel: 'dim', kfMenu: null, kfDraw: false, snSel: null });
  usePrefs.setState({ snSnap: true, snGrid: 0.5 });
  useTransport.setState({ playing: false, dur: 30 });
  useShortcutsDialog.setState({ open: false });
  seekTo(0);
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host);
  act(() => { root.render(<Harness />); });
  stopCommands = installNativeCommands();
});
afterEach(() => {
  stopCommands();
  pause();
  act(() => { root.unmount(); }); host.remove();
  delete (document as unknown as { execCommand?: unknown }).execCommand;
  vi.restoreAllMocks(); vi.unstubAllGlobals();
});

describe('Edit menu → the keyboard\'s own actions', () => {
  it('none of the six is "not handled yet" any more', () => {
    const mark = lastLogId();
    for (const c of ['redo', 'cut', 'copy', 'paste', 'select_all', 'keyboard_shortcuts']) menu(c);
    expect(logSince(mark).filter((e) => /not handled yet/.test(e.msg))).toEqual([]);
  });

  it('KEYFRAMES in front: Copy then Paste puts ONE copy of the selected key at the playhead, one undo step', () => {
    activate('[data-kf]');
    act(() => { selectKey(lane('dim'), lane('dim').keys[1]); });
    menu('copy');
    expect(hasClipKeys()).toBe(true);
    expect(clipInfo()).toEqual({ keys: 1, tracks: 1 });
    expect(undoDepth()).toBe(0);                                     // a copy changes nothing
    seekTo(12);                                                      // beat 24
    menu('paste');
    expect(lane('dim').keys.map((k) => k[0])).toEqual([6, 12, 18, 24]);
    expect(undoDepth()).toBe(1);
    expect([...kfUi.multi]).toEqual([lane('dim').keys[3]]);          // the pasted key is the selection
  });

  it('KEYFRAMES in front: Cut removes the selected keys (one undo step) and lets go of them', () => {
    activate('[data-kf]');
    act(() => { selectKeys([lane('dim').keys[0], lane('dim').keys[2]]); });
    menu('cut');
    expect(lane('dim').keys.map((k) => k[0])).toEqual([12]);
    expect(kfUi.multi.size).toBe(0);
    expect(undoDepth()).toBe(1);
    expect(clipInfo()).toEqual({ keys: 2, tracks: 1 });
  });

  it('Select All: KEYFRAMES in front, every key of the selected lane; SIGNAL NOTES in front, every note', () => {
    activate('[data-kf]');
    menu('select_all');
    expect(kfUi.multi.size).toBe(3);
    expect(E.snMulti.size).toBe(0);
    act(() => { selectKeys([]); });
    activate('[data-notes]');
    menu('select_all');
    expect(E.snMulti.size).toBe(2);
  });

  it('SIGNAL NOTES in front: Copy and Paste are the notes clipboard, as Ctrl-C / Ctrl-V', () => {
    activate('[data-notes]');
    useApp.setState({ snSel: 'n1' });
    act(() => { copyKeys(lane('dim').keys); });                    // the keyframe clipboard holds 3 keys…
    act(() => { selectKey(lane('dim'), lane('dim').keys[0]); });   // …and a keyframe selection left behind does not steal the copy
    menu('copy');
    expect(noteClipboardCount()).toBe(1);
    expect(clipInfo()).toEqual({ keys: 3, tracks: 1 });
    seekTo(10);                                                      // beat 20
    menu('paste');
    expect(E.notes.map((n) => n.start)).toEqual([2, 6, 20]);
    expect(undoDepth()).toBe(1);
  });

  it('Redo with nothing undone redoes nothing; Undo undoes, and Redo puts the cut back — one step each way (0.24.0)', () => {
    activate('[data-kf]');
    act(() => { selectKey(lane('dim'), lane('dim').keys[1]); });
    menu('cut');
    let mark = lastLogId();
    menu('redo');                                                    // nothing undone yet: nothing to redo
    expect(undoDepth()).toBe(1);
    expect(lane('dim').keys).toHaveLength(2);
    expect(logSince(mark).some((e) => /redo: nothing to redo/.test(e.msg))).toBe(true);
    menu('undo');
    expect(undoDepth()).toBe(0);
    expect(redoDepth()).toBe(1);
    expect(lane('dim').keys).toHaveLength(3);
    expect(kfUi.keySel?.key).toBe(lane('dim').keys[1]);             // the cut key is back, and selected
    mark = lastLogId();
    menu('redo');
    expect(lane('dim').keys.map((k) => k[0])).toEqual([6, 18]);
    expect(undoDepth()).toBe(1);
    expect(redoDepth()).toBe(0);
    expect(logSince(mark).some((e) => e.level === 'info' && /^redo · .* · 0 more to redo/.test(e.msg))).toBe(true);
  });
});

describe('Edit menu with a text field focused: the field edits itself', () => {
  it('Select All selects the field\'s text and nothing of the app', () => {
    activate('[data-kf]');
    const field = host.querySelector<HTMLInputElement>('[data-field]')!;
    act(() => { field.focus(); });
    menu('select_all');
    expect([field.selectionStart, field.selectionEnd]).toEqual([0, 'hello world'.length]);
    expect(kfUi.multi.size).toBe(0);
    expect(E.snMulti.size).toBe(0);
  });

  it('Copy and Cut go to the document\'s own commands; the app clipboard is untouched', () => {
    const exec = vi.fn(() => true);
    Object.defineProperty(document, 'execCommand', { value: exec, configurable: true, writable: true });
    activate('[data-kf]');
    act(() => { copyKeys(lane('hue').keys); });                    // the keyframe clipboard: 1 key of HUE
    act(() => { selectKey(lane('dim'), lane('dim').keys[1]); });
    const field = host.querySelector<HTMLInputElement>('[data-field]')!;
    act(() => { field.focus(); field.setSelectionRange(0, 5); });
    menu('copy'); menu('cut');
    expect(exec.mock.calls.map((c) => (c as unknown[])[0])).toEqual(['copy', 'cut']);
    expect(clipInfo()).toEqual({ keys: 1, tracks: 1 });
    expect(hasClipKeys()).toBe(true);
    expect(lane('dim').keys).toHaveLength(3);
  });

  it('Copy refused by the WebView (no user gesture): the selected text goes through the async clipboard', async () => {
    Object.defineProperty(document, 'execCommand', { value: vi.fn(() => false), configurable: true, writable: true });
    const writeText = vi.fn(() => Promise.resolve());
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText, readText: () => Promise.reject(new Error('denied')) } });
    const field = host.querySelector<HTMLInputElement>('[data-field]')!;
    act(() => { field.focus(); field.setSelectionRange(6, 11); });
    menu('copy');
    expect(writeText).toHaveBeenCalledWith('world');
  });

  it('Paste reads the async clipboard and inserts into the field; a host that keeps it is not an error', async () => {
    const exec = vi.fn(() => true);
    Object.defineProperty(document, 'execCommand', { value: exec, configurable: true, writable: true });
    vi.stubGlobal('navigator', { ...navigator, clipboard: { readText: () => Promise.resolve('pasted'), writeText: () => Promise.resolve() } });
    const field = host.querySelector<HTMLInputElement>('[data-field]')!;
    act(() => { field.focus(); });
    menu('paste');
    await act(async () => { await Promise.resolve(); });
    expect(exec).toHaveBeenCalledWith('insertText', false, 'pasted');
    vi.stubGlobal('navigator', { ...navigator, clipboard: { readText: () => Promise.reject(new Error('denied')), writeText: () => Promise.resolve() } });
    const mark = lastLogId();
    menu('paste');
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    expect(logSince(mark).filter((e) => e.level !== 'info')).toEqual([]);
  });
});

describe('Keyboard Shortcuts…', () => {
  it('opens a searchable read-only reference; filters and keyboard or native edit commands leave the song alone', () => {
    activate('[data-kf]');
    const k = lane('dim').keys[1];
    act(() => { selectKey(lane('dim'), k); });
    menu('keyboard_shortcuts');
    const scrim = document.querySelector('.st-scrim');
    expect(scrim).not.toBeNull();
    expect(scrim!.textContent).toContain('KEYBOARD SHORTCUTS');
    expect(scrim!.textContent).toContain('Ctrl-Z');
    const search = scrim!.querySelector<HTMLInputElement>('input[aria-label="Search keyboard shortcuts"]')!;
    expect(document.activeElement).toBe(search);
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, 'bend');
      search.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(scrim!.querySelectorAll('.ks-row')).toHaveLength(1);
    expect(scrim!.querySelector('.ks-row')!.textContent).toContain('Ctrl-↑');
    const category = [...scrim!.querySelectorAll<HTMLButtonElement>('.ks-categories button')].find((b) => b.textContent === 'KEYFRAMES')!;
    act(() => { category.click(); category.focus(); });
    press('ArrowRight');
    press('ArrowUp', {}, category); press('1', {}, category); press('Delete', {}, category);
    menu('cut'); menu('paste'); menu('select_all');
    expect(k).toEqual([12, 0.8, 'linear']);
    expect(lane('dim').keys).toHaveLength(3);
    expect(kfUi.keySel?.key).toBe(k);
    expect(undoDepth()).toBe(0);
  });

  it('Esc closes it — and only it: the key selection behind stays', () => {
    activate('[data-kf]');
    const k = lane('dim').keys[1];
    act(() => { selectKey(lane('dim'), k); });
    menu('keyboard_shortcuts');
    press('Escape');
    expect(useShortcutsDialog.getState().open).toBe(false);
    expect(document.querySelector('.st-scrim')).toBeNull();
    expect(kfUi.keySel?.key).toBe(k);
    press('Escape');                                                 // the next Esc is the app's again
    expect(kfUi.keySel).toBeNull();
  });

  it('a click on the scrim closes it; a click inside does not', () => {
    menu('keyboard_shortcuts');
    act(() => { (document.querySelector('.ks-modal') as HTMLElement).click(); });
    expect(useShortcutsDialog.getState().open).toBe(true);
    act(() => { (document.querySelector('.st-scrim') as HTMLElement).click(); });
    expect(useShortcutsDialog.getState().open).toBe(false);
  });
});
