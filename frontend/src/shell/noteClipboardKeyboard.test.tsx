import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useKeyboard } from './useKeyboard';
import { SignalNotesPanel } from '@/panels/SignalNotes';
import { E, setActiveSong, setNotes, songDataFor } from '@/engine/state';
import type { Analysis } from '@/engine/analysis';
import { clearNoteClipboard, noteClipboardCount } from '@/engine/noteClipboard';
import { copyKeys } from '@/engine/keyframes';
import { kfUi } from '@/engine/drawKf';
import { usePrefs } from '@/persist/prefs';
import { useApp } from '@/store/app';
import { seekTo, useTransport } from '@/engine/clock';

let host: HTMLDivElement, root: Root;
function analysis(): Analysis {
  const f = new Float32Array(900).fill(0.5);
  return { dur: 30, sr: 44100, bpm: 120, beatDur: 0.5, totalBeats: 60, beats: [0], downbeats: [0],
    C: { full: f, low: f, bass: f, mid: f, high: f, pitch: f, energy: f, brightness: f, vocal: f, density: f },
    flux: f, wpk: f, pitchData: f, events: { KICK: [], SNARE: [], HAT: [] }, allEvents: [], sections: [], bassNotes: [] };
}
function Harness() {
  useKeyboard();
  return <><div data-panel-key="notes"><div data-notes-focus>Notes editor</div><SignalNotesPanel /><input data-input /><textarea /><div contentEditable suppressContentEditableWarning><span data-editable>Editable text</span></div></div>
    <div data-panel-key="keyframes"><div data-keys-focus>Keys editor</div></div></>;
}
function press(key: string, target: HTMLElement = document.body, meta = false) {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ctrlKey: !meta, metaKey: meta });
  act(() => { target.dispatchEvent(event); }); return event;
}
function activate(selector: string) { act(() => { host.querySelector(selector)!.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true })); }); }

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.spyOn(HTMLCanvasElement.prototype, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, width: 510, height: 216 } as DOMRect);
  clearNoteClipboard(); songDataFor('note-shortcuts').analysis = analysis(); setActiveSong('note-shortcuts');
  E.lanes = [{ name: 'Low', color: '#f00' }];
  setNotes([{ id: 'selected-note', start: 2, lane: 0, dur: 1.5, label: 'Flash', velocity: 0.7, curve: 'hold' }]);
  E.kfTracks = [{ id: 'keys', name: 'Keys', addr: '', color: '#fff', smooth: true, keys: [[5, 0.5]] }];
  kfUi.multi = new Set(); kfUi.keySel = { trId: 'keys', i: 0 }; copyKeys(E.kfTracks[0].keys);
  useApp.setState({ ready: true, snSel: 'selected-note', selLane: 'NOTE', kfSel: 'keys', ntMenu: null });
  usePrefs.setState({ snSnap: true, snGrid: 0.5 }); useTransport.setState({ playing: false, dur: 30 }); seekTo(12);
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host);
  act(() => { root.render(<Harness />); });
});
afterEach(() => { act(() => { root.unmount(); }); host.remove(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('Signal Notes clipboard shortcuts and controls', () => {
  it('routes Ctrl/Cmd copy/paste to the active notes editor despite stale keyframe selection', () => {
    activate('[data-notes-focus]');
    expect(press('c').defaultPrevented).toBe(true); expect(noteClipboardCount()).toBe(1);
    expect(press('v', document.body, true).defaultPrevented).toBe(true);
    expect(E.notes.map((note) => note.start)).toEqual([2, 24]); expect(E.kfTracks[0].keys).toHaveLength(1);
    act(() => { document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true })); });
    expect(E.notes).toHaveLength(1); expect(E.kfTracks[0].keys).toHaveLength(1);
    activate('[data-keys-focus]'); press('v'); expect(E.kfTracks[0].keys).toHaveLength(2); expect(E.notes).toHaveLength(1);
  });

  it('leaves input, textarea and nested contenteditable clipboard/undo shortcuts native', () => {
    activate('[data-notes-focus]');
    for (const selector of ['[data-input]', 'textarea', '[data-editable]']) {
      const target = host.querySelector<HTMLElement>(selector)!;
      for (const key of ['c', 'v', 'z']) expect(press(key, target).defaultPrevented).toBe(false);
    }
    expect(noteClipboardCount()).toBe(0); expect(E.notes).toHaveLength(1); expect(E.kfTracks[0].keys).toHaveLength(1);
  });

  it('pastes into the newly loaded song while retaining the copied pattern and active editor', () => {
    activate('[data-notes-focus]'); press('c');
    act(() => { songDataFor('destination-song').analysis = analysis(); setActiveSong('destination-song'); setNotes([]); });
    press('v'); expect(E.notes).toHaveLength(1); expect(E.notes[0].start).toBe(24);
    expect(songDataFor('note-shortcuts').notes).toHaveLength(1);
  });

  it('provides whole-note buttons separately from shape-copy controls without Space playback leakage', () => {
    const buttons = [...host.querySelectorAll<HTMLButtonElement>('.sn-footer button')];
    const copy = buttons.find((button) => button.textContent === 'COPY NOTES')!, paste = buttons.find((button) => button.textContent === 'PASTE NOTES')!;
    expect(copy.disabled).toBe(false); expect(paste.disabled).toBe(true);
    expect(host.textContent).toContain('COPY SHAPE'); expect(host.textContent).toContain('PASTE SHAPE');
    act(() => { copy.click(); }); expect(noteClipboardCount()).toBe(1); expect(paste.disabled).toBe(false);
    act(() => { paste.click(); }); expect(E.notes).toHaveLength(2);
    const shortcut = vi.fn(); document.addEventListener('keydown', shortcut);
    try {
      act(() => { copy.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true })); });
      expect(shortcut).not.toHaveBeenCalled(); expect(useTransport.getState().playing).toBe(false);
    } finally { document.removeEventListener('keydown', shortcut); }
  });
});
