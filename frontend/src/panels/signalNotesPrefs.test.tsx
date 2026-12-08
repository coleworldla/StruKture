/**
 * 0.24.0 — SIGNAL NOTES FOLLOW is a device pref (0.23.1 kept it in `E`, so every launch switched it back on), and its
 * log lines say `view FOLLOW` (FOLLOW alone is the timecode chase). And the grid select lets go of the focus once a grid
 * is picked: a focused select counts as typing, so Space no longer played and ← / → changed the grid under the user.
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SignalNotesExtras, SignalNotesPanel } from './SignalNotes';
import { useKeyboard } from '@/shell/useKeyboard';
import { E, allSongData, setActiveSong, songDataFor } from '@/engine/state';
import type { Analysis } from '@/engine/analysis';
import { useApp } from '@/store/app';
import { setKfPrefs, usePrefs } from '@/persist/prefs';
import { LS } from '@/persist/local';
import { notesFollow } from '@/engine/drawNotes';
import { pause, seekTo, useTransport } from '@/engine/clock';
import { MemoryFileStore } from '@/persist/fsMemory';
import { setFileStore } from '@/persist/fs';
import { logEntries } from '@/log/log';

let host: HTMLDivElement;
let root: Root;

function Harness() {
  useKeyboard();
  return <div data-panel-key="notes"><div className="extras"><SignalNotesExtras /></div><SignalNotesPanel /></div>;
}

const followChip = () => [...host.querySelectorAll<HTMLElement>('.sn-zfit')].find((el) => el.textContent === 'FOLLOW')!;
const gridSelect = () => host.querySelector<HTMLSelectElement>('select.sn-grid')!;
const lastLogId = () => logEntries().at(-1)?.id ?? 0;
const logSince = (mark: number) => logEntries().filter((e) => e.id > mark).map((e) => e.msg);
function press(key: string) {
  const target = (document.activeElement as HTMLElement | null) ?? document.body;
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
  act(() => { target.dispatchEvent(event); });
  return event;
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.spyOn(HTMLCanvasElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 510, 200));
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  setFileStore(new MemoryFileStore());
  allSongData().clear(); useApp.setState({ songs: [], activeSong: 0, ntMenu: null, snSel: null, ready: true });
  const i = useApp.getState().addSong({ id: 'notes-prefs-test', name: 'Prefs notes', dur: 20, bpm: 120, nEv: 0, source: '' });
  const curve = new Float32Array(600).fill(0.5);
  songDataFor(useApp.getState().songs[i].id).analysis = {
    dur: 20, sr: 44100, bpm: 120, beatDur: 0.5, totalBeats: 40, beats: [0], downbeats: [0],
    C: { full: curve, low: curve, bass: curve, mid: curve, high: curve, pitch: curve, energy: curve, brightness: curve, vocal: curve, density: curve },
    flux: curve, wpk: curve, pitchData: curve, events: { KICK: [], SNARE: [], HAT: [] }, allEvents: [], sections: [], bassNotes: [],
  } as Analysis;
  setActiveSong('notes-prefs-test');
  E.notes = []; E.lanes = [{ name: 'Notes', color: '#ff4d8f' }];
  usePrefs.setState({ snSnap: true, snGrid: 0.5 });
  setKfPrefs({ snFollow: true });
  useTransport.setState({ playing: false, dur: 20 });
  seekTo(0);
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
  act(() => { root.render(<Harness />); });
});

afterEach(() => {
  pause();
  act(() => { root.unmount(); });
  host.remove();
  vi.restoreAllMocks(); vi.unstubAllGlobals();
});

describe('SIGNAL NOTES FOLLOW is remembered on this device', () => {
  it('the chip writes the pref (and localStorage), logs view FOLLOW, and notesFollow obeys it', () => {
    const mark = lastLogId();
    act(() => { followChip().click(); });
    expect(usePrefs.getState().snFollow).toBe(false);
    expect(JSON.parse(localStorage.getItem(LS.prefs)!).snFollow).toBe(false);
    expect(followChip().style.color).toBe('');
    E.snZoom = 4; E.snOff = 0;
    expect(notesFollow(15)).toBe(false);                               // beat 30, outside 0–10: FOLLOW off stays put
    expect(E.snOff).toBe(0);
    act(() => { followChip().click(); });
    expect(usePrefs.getState().snFollow).toBe(true);
    expect(JSON.parse(localStorage.getItem(LS.prefs)!).snFollow).toBe(true);
    expect(followChip().style.color).not.toBe('');
    expect(notesFollow(15)).toBe(true);
    expect(E.snOff).toBeCloseTo(30 - 1, 9);
    expect(logSince(mark)).toEqual([
      'view FOLLOW off — the notes view stays where you leave it',
      'view FOLLOW on — the notes view pages along with the playhead when zoomed in',
    ]);
  });

  it('a pref switched off elsewhere (another window, a reload) shows on the chip', () => {
    act(() => { setKfPrefs({ snFollow: false }); });
    expect(followChip().style.color).toBe('');
  });
});

describe('the SIGNAL NOTES grid select lets go of the keys', () => {
  it('after a grid is picked, Space plays and ← leaves the grid alone', () => {
    const select = gridSelect();
    act(() => { select.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true })); select.focus(); });
    expect(document.activeElement).toBe(select);
    act(() => { select.value = '0.25'; select.dispatchEvent(new Event('change', { bubbles: true })); });
    expect(usePrefs.getState().snGrid).toBe(0.25);
    expect(document.activeElement).not.toBe(select);
    const space = press(' ');
    expect(space.defaultPrevented).toBe(true);
    expect(useTransport.getState().playing).toBe(true);
    press('ArrowLeft');
    expect(usePrefs.getState().snGrid).toBe(0.25);
    expect(gridSelect().value).toBe('0.25');
    press(' ');
    expect(useTransport.getState().playing).toBe(false);
  });
});
