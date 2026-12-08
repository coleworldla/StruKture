/**
 * 0.24.0 — PASTE EASE from the keyboard: Ctrl+Shift+V and Ctrl+Alt+V (both — AltGr is Ctrl+Alt) put the ease copied
 * with the right-click dialog's Copy ease onto the selected keys' segments (kfEdit.modeTargetsFor's: the cuts left
 * alone and counted), in one undo step. With nothing copied the log says how to copy one, and nothing changes. The
 * plain Ctrl+V is the keys' clipboard as before.
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useKeyboard } from './useKeyboard';
import { E, setActiveSong, setNotes, songDataFor, type KfPoint, type KfTrack } from '@/engine/state';
import type { Analysis } from '@/engine/analysis';
import { kfUi } from '@/engine/drawKf';
import { copyEase, easeClipboard } from '@/engine/easeClip';
import { clearHistory, undoDepth } from '@/engine/notes';
import { pause, seekTo, useTransport } from '@/engine/clock';
import { useApp } from '@/store/app';
import { logEntries } from '@/log/log';

let host: HTMLDivElement, root: Root;
function analysis(): Analysis {
  const f = new Float32Array(900).fill(0.5);
  return { dur: 30, sr: 44100, bpm: 120, beatDur: 0.5, totalBeats: 60, beats: [0], downbeats: [0],
    C: { full: f, low: f, bass: f, mid: f, high: f, pitch: f, energy: f, brightness: f, vocal: f, density: f },
    flux: f, wpk: f, pitchData: f, events: { KICK: [], SNARE: [], HAT: [] }, allEvents: [], sections: [], bassNotes: [] } as Analysis;
}
function Harness() {
  useKeyboard();
  return <div data-panel-key="keyframes"><div data-kf>KEYFRAMES</div></div>;
}
function press(key: string, init: KeyboardEventInit = {}, target: Element = document.body) {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init });
  act(() => { target.dispatchEvent(event); });
  return event;
}
const lane = (id: string) => E.kfTracks.find((t) => t.id === id)!;
const modes = (id: string) => lane(id).keys.map((k) => k[2]);
const lastLogId = () => logEntries().at(-1)?.id ?? 0;
const msgsSince = (mark: number) => logEntries().filter((e) => e.id > mark).map((e) => e.msg);

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  clearHistory();
  songDataFor('paste-ease-keys').analysis = analysis();
  setActiveSong('paste-ease-keys');
  E.kfZoom = 1; E.kfOff = 0; E.kfScrollY = 0; E.kfSolo = null;
  setNotes([]);
  E.kfTracks = [
    { id: 'src', name: 'Source', addr: '/src', color: '#ff4d8f', smooth: false, keys: [[0, 0.2, 'bend:0.4'], [4, 0.8, 'linear']] as KfPoint[] },
    // a cut at 4 (4 → 4.001) between two ordinary segments
    { id: 'dst', name: 'Target', addr: '/dst', color: '#7dd8ff', smooth: false, keys: [[0, 0.2, 'linear'], [4, 0.2, 'linear'], [4.001, 0.9, 'linear'], [8, 0.5, 'linear']] as KfPoint[] },
  ] as KfTrack[];
  songDataFor('paste-ease-keys').kfTracks = E.kfTracks;
  E.paramGroups = []; songDataFor('paste-ease-keys').paramGroups = [];
  kfUi.multi = new Set(); kfUi.keySel = null;
  useApp.setState({ ready: true, kfSnap: true, kfSel: 'dst', kfSelAuto: false, kfMenu: null, kfDraw: false, settingsOpen: false });
  useTransport.setState({ playing: false, dur: 30, loopA: null, loopB: null, loopOn: false });
  seekTo(0);
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host);
  act(() => { root.render(<Harness />); });
  act(() => { host.querySelector('[data-kf]')!.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true })); });
});
afterEach(() => {
  pause();
  act(() => { root.unmount(); }); host.remove();
  vi.restoreAllMocks();
});

describe('PASTE EASE: Ctrl+Shift+V and Ctrl+Alt+V', () => {
  // (first: the ease clipboard is empty until a test copies one)
  it('with nothing copied: kept from the page, a log line saying how to copy one, no step', () => {
    expect(easeClipboard()).toBeNull();
    kfUi.multi = new Set(lane('dst').keys);
    const before = JSON.stringify(E.kfTracks);
    const mark = lastLogId();
    expect(press('V', { ctrlKey: true, shiftKey: true }).defaultPrevented).toBe(true);
    expect(JSON.stringify(E.kfTracks)).toBe(before);
    expect(undoDepth()).toBe(0);
    expect(msgsSince(mark)).toEqual(['PASTE EASE: nothing copied — right-click a segment › Copy ease']);
  });

  it('Ctrl+Shift+V puts the copied ease verbatim on the selected keys\' segments, the cut left alone — one undo step', () => {
    copyEase(lane('src').keys[0], lane('src'));
    kfUi.multi = new Set(lane('dst').keys);
    const mark = lastLogId();
    expect(press('V', { ctrlKey: true, shiftKey: true }).defaultPrevented).toBe(true);
    expect(modes('dst')).toEqual(['bend:0.4', 'linear', 'bend:0.4', 'linear']);
    expect(undoDepth()).toBe(1);
    expect(msgsSince(mark)).toContain('ease pasted · Bend +0.40 out · 2 segments (1 cut left alone)');
    press('z', { ctrlKey: true });
    expect(modes('dst')).toEqual(['linear', 'linear', 'linear', 'linear']);
  });

  it('Ctrl+Alt+V does the same; a key of the cut means the segment leaving it', () => {
    lane('src').keys[1][2] = 'easein';
    copyEase(lane('src').keys[1], lane('src'));
    kfUi.keySel = { trId: 'dst', i: 1, key: lane('dst').keys[1] };     // the cut's arriving key
    expect(press('v', { ctrlKey: true, altKey: true }).defaultPrevented).toBe(true);
    expect(modes('dst')).toEqual(['linear', 'linear', 'easein', 'linear']);
    expect(undoDepth()).toBe(1);
  });

  it('pasting what the segments already have takes no step; no selection says so', () => {
    copyEase(lane('dst').keys[0], lane('dst'));                        // 'linear'
    kfUi.multi = new Set(lane('dst').keys);
    press('V', { ctrlKey: true, shiftKey: true });
    expect(undoDepth()).toBe(0);
    kfUi.multi = new Set();
    const mark = lastLogId();
    press('V', { ctrlKey: true, shiftKey: true });
    expect(msgsSince(mark)).toEqual(['PASTE EASE: select keys first']);
    expect(undoDepth()).toBe(0);
  });

  it('plain Ctrl+V still pastes keys at the playhead', () => {
    copyEase(lane('src').keys[0], lane('src'));                        // an ease on the clipboard must not change Ctrl+V
    kfUi.multi = new Set(lane('src').keys);
    press('c', { ctrlKey: true });
    seekTo(10);                                                        // beat 20
    const ev = press('v', { ctrlKey: true });
    expect(ev.defaultPrevented).toBe(true);
    expect(lane('dst').keys.map((k) => k[0])).toEqual([0, 4, 4.001, 8, 20, 24]);
    expect(modes('dst').slice(4)).toEqual(['bend:0.400', 'linear']);   // the keys as the keys' clipboard spells them, not the ease
  });
});
