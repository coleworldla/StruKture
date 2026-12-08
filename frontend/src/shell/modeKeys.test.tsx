/**
 * 0.24.0 — 1–5 set the interpolation of the selected keys' segments (Linear · Smooth · Stepped · Ease In · Ease Out, in
 * the menus' order) with KEYFRAMES in front. The segments are kfEdit.modeTargetsFor's: a click on a cut grabs ONE of
 * its keys, and 4 then set the 1/1000-beat jump itself in 0.23.1 — nothing anyone could see changed. Now a key of a cut
 * means the segment LEAVING the cut, and the cuts inside a marquee are left alone and counted in the log. One undo
 * step a press; a press that changes nothing takes none.
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useKeyboard } from './useKeyboard';
import { E, setActiveSong, setNotes, songDataFor, type KfPoint, type KfTrack } from '@/engine/state';
import type { Analysis } from '@/engine/analysis';
import { kfUi } from '@/engine/drawKf';
import { clearHistory, undoDepth } from '@/engine/notes';
import { useProject } from '@/engine/projectStore';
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
  songDataFor('mode-keys').analysis = analysis();
  setActiveSong('mode-keys');
  E.kfZoom = 1; E.kfOff = 0; E.kfScrollY = 0; E.kfSolo = null;
  setNotes([]);
  E.kfTracks = [
    { id: 'dim', name: 'Dimmer', addr: '/dim', color: '#ff4d8f', smooth: false, keys: [[0, 0.2, 'linear'], [4, 0.8, 'linear'], [8, 0.4, 'linear'], [12, 0.6, 'linear']] as KfPoint[] },
    // a cut at 4: the arriving key 4 and the leaving key 4.001 — the 1/1000-beat jump between them
    { id: 'cut', name: 'Cut', addr: '/cut', color: '#7dd8ff', smooth: false, keys: [[0, 0.2, 'linear'], [4, 0.2, 'linear'], [4.001, 0.9, 'linear'], [8, 0.5, 'linear']] as KfPoint[] },
  ] as KfTrack[];
  songDataFor('mode-keys').kfTracks = E.kfTracks;
  E.paramGroups = []; songDataFor('mode-keys').paramGroups = [];
  kfUi.multi = new Set(); kfUi.keySel = null;
  useApp.setState({ ready: true, kfSnap: true, kfSel: 'dim', kfSelAuto: false, kfMenu: null, kfDraw: false, settingsOpen: false });
  useProject.setState({ dirty: false });
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host);
  act(() => { root.render(<Harness />); });
  act(() => { host.querySelector('[data-kf]')!.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true })); });
});
afterEach(() => {
  act(() => { root.unmount(); }); host.remove();
  vi.restoreAllMocks();
});

describe('1–5 set the interpolation of the selected keys\' segments', () => {
  it('three neighbouring keys selected, 4: the two segments between them become Ease In — one undo step', () => {
    kfUi.multi = new Set(lane('dim').keys.slice(0, 3));
    const mark = lastLogId();
    const ev = press('4');
    expect(ev.defaultPrevented).toBe(true);
    expect(modes('dim')).toEqual(['easein', 'easein', 'linear', 'linear']);
    expect(undoDepth()).toBe(1);
    expect(msgsSince(mark)).toContain('ease in · 2 segments');
    expect(useProject.getState().dirty).toBe(true);                    // an edit of the song
  });

  it('each of 1–5 is its mode, in the menus\' order', () => {
    kfUi.keySel = { trId: 'dim', i: 1, key: lane('dim').keys[1] };
    for (const [key, mode] of [['1', 'linear'], ['2', 'smooth'], ['3', 'stepped'], ['4', 'easein'], ['5', 'easeout']] as const) {
      press(key);
      expect(lane('dim').keys[1][2]).toBe(mode);                       // the segment leaving the key
    }
    expect(undoDepth()).toBe(4);                                       // (1 on a linear segment changed nothing: no step)
  });

  it('the ARRIVING key of a cut selected, 4: the segment LEAVING the cut, never the 1/1000-beat jump', () => {
    kfUi.keySel = { trId: 'cut', i: 1, key: lane('cut').keys[1] };
    press('4');
    expect(modes('cut')).toEqual(['linear', 'linear', 'easein', 'linear']);
    expect(undoDepth()).toBe(1);
  });

  it('the LEAVING key of the cut selected: the same segment', () => {
    kfUi.keySel = { trId: 'cut', i: 2, key: lane('cut').keys[2] };
    press('5');
    expect(modes('cut')).toEqual(['linear', 'linear', 'easeout', 'linear']);
  });

  it('a marquee over the whole lane: every segment but the cut, and the log counts the cut left alone', () => {
    kfUi.multi = new Set(lane('cut').keys);
    const mark = lastLogId();
    press('2');
    expect(modes('cut')).toEqual(['smooth', 'linear', 'smooth', 'linear']);
    expect(msgsSince(mark)).toContain('smooth · 2 segments (1 cut left alone)');
  });

  it('a lane that is only a cut: nothing set, the log says why, no step', () => {
    lane('cut').keys = [[4, 0.2, 'linear'], [4.001, 0.9, 'linear']] as KfPoint[];
    kfUi.keySel = { trId: 'cut', i: 0, key: lane('cut').keys[0] };
    const mark = lastLogId();
    press('4');
    expect(modes('cut')).toEqual(['linear', 'linear']);
    expect(undoDepth()).toBe(0);
    expect(msgsSince(mark)).toEqual(["nothing to set: the selection's only segment is a cut"]);
  });

  it('pressing 2 twice: the second press changes nothing and takes no step', () => {
    kfUi.multi = new Set(lane('dim').keys.slice(1, 3));
    press('2');
    expect(undoDepth()).toBe(1);
    press('2');
    expect(undoDepth()).toBe(1);
    expect(modes('dim')).toEqual(['linear', 'smooth', 'linear', 'linear']);
  });

  it('no selection: a log line, no step, nothing changed', () => {
    const before = JSON.stringify(E.kfTracks);
    const mark = lastLogId();
    press('3');
    expect(JSON.stringify(E.kfTracks)).toBe(before);
    expect(undoDepth()).toBe(0);
    expect(msgsSince(mark)).toEqual(["1–5 set the interpolation of the selected keys' segments — select keys first"]);
    expect(useProject.getState().dirty).toBe(false);
  });

  it('with DRAW on too; a held key (auto-repeat) sets nothing more', () => {
    useApp.setState({ kfDraw: true });
    kfUi.keySel = { trId: 'dim', i: 0, key: lane('dim').keys[0] };
    press('3');
    expect(lane('dim').keys[0][2]).toBe('stepped');
    press('4', { repeat: true });
    expect(lane('dim').keys[0][2]).toBe('stepped');
    expect(undoDepth()).toBe(1);
  });

  it('Ctrl+Z puts the modes back', () => {
    kfUi.multi = new Set(lane('dim').keys);
    press('5');
    expect(modes('dim')).toEqual(['easeout', 'easeout', 'easeout', 'linear']);
    press('z', { ctrlKey: true });
    expect(modes('dim')).toEqual(['linear', 'linear', 'linear', 'linear']);
  });
});
