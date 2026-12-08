/**
 * 0.24.0 Z-MENUS E1 — an edit that throws half way is rolled back, not merely given its undo step back. KfMenus.edit
 * pushed its step, ran the edit, and when the edit threw it discarded the step — but REVERSE mirrors every beat in
 * place before it splices the lane back together, and on a 200k-key lane that splice spread 200k arguments and
 * overflowed the stack: a half-written lane (in descending order) and no step to take it back. The edit's step is now
 * put back as an undo puts it back (no redo entry — nothing was done) and then given back with its holds (the redo it
 * set aside, the item the budget evicted for it); and REVERSE builds the lane without the spread, so it works there.
 *
 * A 400-beat song (120 BPM, 200 s) on a 400 px canvas.
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { edit, KfMenu } from './KfMenus';
import './undoSelection';
import { setKfPrefs } from '@/persist/prefs';
import { useApp } from '@/store/app';
import { E, setActiveSong, setNotes, songDataFor, type KfPoint, type KfTrack } from '@/engine/state';
import type { Analysis } from '@/engine/analysis';
import { kfUi, selectKey } from '@/engine/drawKf';
import { refreshKeyframes } from '@/engine/keyframes';
import { clearHistory, pushUndo, redo, redoDepth, rollbackLastUndo, undo, undoDepth, undoTop, UNDO_LEVELS } from '@/engine/notes';
import { reverseKeys } from '@/engine/kfEdit';
import { useProject } from '@/engine/projectStore';
import { logEntries } from '@/log/log';

let root: Root | undefined;
let host: HTMLDivElement | undefined;

function analysis(beats = 400): Analysis {
  const f = new Float32Array(Math.ceil(beats / 2) * 30).fill(0.5);
  return { dur: beats / 2, sr: 44100, bpm: 120, beatDur: 0.5, totalBeats: beats, beats: [0], downbeats: [0],
    C: { full: f, low: f, bass: f, mid: f, high: f, pitch: f, energy: f, brightness: f, vocal: f, density: f },
    flux: f, wpk: f, pitchData: f, events: { KICK: [], SNARE: [], HAT: [] }, allEvents: [], bassNotes: [],
    sections: [{ start: 0, end: beats / 2, name: 'Verse', color: '#abcdef', e: 0.5 }] } as Analysis;
}

const lane = (id: string) => E.kfTracks.find((t) => t.id === id)!;
function setLanes(tracks: KfTrack[]) {
  act(() => {
    E.kfTracks = tracks;
    songDataFor('kf-rollback').kfTracks = tracks;
    E.paramGroups = [];
    songDataFor('kf-rollback').paramGroups = E.paramGroups;
    refreshKeyframes();
  });
}
const lastLogId = () => logEntries().at(-1)?.id ?? 0;
const logSince = (mark: number) => logEntries().filter((e) => e.id > mark);

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  clearHistory();
  songDataFor('kf-rollback').analysis = analysis();
  setActiveSong('kf-rollback');
  E.kfTracks = [];
  E.paramGroups = [];
  E.lanes = [{ name: 'Low', color: '#f00' }];
  setNotes([]);
  E.kfZoom = 1; E.kfOff = 0; E.kfScrollY = 0; E.kfSolo = null;
  kfUi.multi = new Set(); kfUi.keySel = null; kfUi.drag = null; kfUi.marquee = null;
  useApp.setState({ ready: true, kfSnap: true, kfSel: null, kfMenu: null, snSel: null, edMenu: null, kfDraw: false });
  setKfPrefs({ timeFormat: 'beats', kfGrid: '1/2' });
});
afterEach(() => {
  if (root) act(() => { root!.unmount(); });
  root = undefined; host?.remove(); host = undefined;
  clearHistory();
  vi.restoreAllMocks(); vi.unstubAllGlobals();
});

describe('an edit that writes, then throws (0.24.0 review, Y-MENUS E1)', () => {
  it('leaves the lane exactly as before, the undo and redo depths as before, and the selection on the live key', () => {
    setLanes([{ id: 'dim', name: 'Dimmer', addr: '', color: '#ff4d8f', smooth: false, keys: [[10, 0.2], [20, 0.8], [30, 0.4]] }]);
    act(() => { edit('lifted', () => { lane('dim').keys[2][1] = 0.5; return 1; }); });
    act(() => { undo(); });
    const before = JSON.stringify(E.kfTracks);
    const depth = undoDepth(), redos = redoDepth();
    expect(redos).toBe(1);
    act(() => { selectKey(lane('dim'), lane('dim').keys[1]); });
    act(() => { useProject.setState({ dirty: false }); });
    const mark = lastLogId();
    let took = true;
    expect(() => act(() => {
      took = edit('half', () => {
        const ks = lane('dim').keys;
        ks[0][0] = 25; ks[1][1] = 0.1; ks.push([40, 0.9]);            // written in place, out of order — then it fails
        throw new RangeError('Maximum call stack size exceeded');
      });
    })).not.toThrow();
    expect(took).toBe(false);
    expect(JSON.stringify(E.kfTracks)).toBe(before);
    expect(songDataFor('kf-rollback').kfTracks).toBe(E.kfTracks);
    expect(undoDepth()).toBe(depth);
    expect(redoDepth()).toBe(redos);
    expect(logSince(mark).some((e) => e.level === 'error' && e.msg === 'half failed — Maximum call stack size exceeded')).toBe(true);
    // the selected key is the lane's own again (the restore swapped in the step's copies)
    expect(kfUi.keySel?.key).toBe(lane('dim').keys[1]);
    expect(kfUi.keySel?.i).toBe(1);
    // and the redo the edit set aside still redoes
    act(() => { redo(); });
    expect(lane('dim').keys[2][1]).toBe(0.5);
  });

  it('that wrote nothing: the lane keeps its very keys, and the project stays saved', () => {
    setLanes([{ id: 'dim', name: 'Dimmer', addr: '', color: '#ff4d8f', smooth: false, keys: [[10, 0.2], [20, 0.8]] }]);
    const keys = lane('dim').keys, first = keys[0];
    act(() => { useProject.setState({ dirty: false }); });
    act(() => { edit('boom', () => { throw new Error('boom'); }); });
    expect(lane('dim').keys).toBe(keys);
    expect(lane('dim').keys[0]).toBe(first);
    expect(undoDepth()).toBe(0);
    expect(useProject.getState().dirty).toBe(false);
  });

  it('at the full history: the step the budget evicted for it comes back', () => {
    setLanes([{ id: 'dim', name: 'Dimmer', addr: '', color: '#ff4d8f', smooth: false, keys: [[10, 0.2], [20, 0.8]] }]);
    for (let i = 0; i < UNDO_LEVELS; i++) act(() => { edit(`v${i}`, () => { lane('dim').keys[0][1] = (i + 1) / 100; return 1; }); });
    expect(undoDepth()).toBe(UNDO_LEVELS);
    const before = JSON.stringify(E.kfTracks);
    act(() => { edit('half', () => { lane('dim').keys[1][1] = 0.33; throw new Error('late'); }); });
    expect(JSON.stringify(E.kfTracks)).toBe(before);
    expect(undoDepth()).toBe(UNDO_LEVELS);
    // every one of the 60 steps is still there: undoing them all goes back to the lane's first value
    for (let i = 0; i < UNDO_LEVELS; i++) act(() => { undo(); });
    expect(lane('dim').keys[0][1]).toBe(0.2);
  });
});

describe('rollbackLastUndo (engine/notes.ts)', () => {
  it('only takes back the step it is handed, and none of another song', () => {
    setLanes([{ id: 'dim', name: 'Dimmer', addr: '', color: '#ff4d8f', smooth: false, keys: [[10, 0.2], [20, 0.8]] }]);
    pushUndo({ label: 'mine' });
    const mine = undoTop();
    lane('dim').keys[0][1] = 0.9;
    // a stale identity: nothing happens
    expect(rollbackLastUndo({})).toBe(false);
    expect(lane('dim').keys[0][1]).toBe(0.9);
    expect(undoDepth()).toBe(1);
    expect(rollbackLastUndo(mine)).toBe(true);
    expect(lane('dim').keys[0][1]).toBe(0.2);
    expect(undoDepth()).toBe(0);
    expect(redoDepth()).toBe(0);
  });
});

describe('REVERSE on a 200k-key lane (0.24.0 review, Y-MENUS E1)', () => {
  function bigLane(): KfPoint[] {
    const keys: KfPoint[] = [];
    for (let i = 0; i < 200_000; i++) keys.push([i / 1000, (i % 1000) / 1000]);
    setLanes([{ id: 'gen', name: 'Generated', addr: '', color: '#fff', smooth: true, keys }]);
    return keys;
  }

  it('reverseKeys reverses it in place, without a spread', () => {
    const keys = bigLane();
    const arr = lane('gen').keys;
    expect(reverseKeys(E.kfTracks, keys)).toBe(200_000);
    expect(lane('gen').keys).toBe(arr);                                  // the lane's own array, still
    expect(arr.length).toBe(200_000);
    expect(arr[0][0]).toBe(0);
    expect(arr[0][1]).toBe(0.999);                                      // the last value comes first
    expect(arr[199_999][0]).toBe(199.999);
    expect(arr[199_999][1]).toBe(0);
    let sorted = true;
    for (let i = 1; i < arr.length; i++) if (arr[i][0] < arr[i - 1][0]) { sorted = false; break; }
    expect(sorted).toBe(true);
  });

  it('the lane dialog\'s REVERSE reverses it in one step, and Ctrl+Z gives it back', () => {
    bigLane();
    host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host);
    act(() => { root!.render(<KfMenu />); });
    act(() => { useApp.setState({ kfMenu: { x: 10, y: 10, trId: 'gen', target: 'lane', from: 'list' } }); });
    const chip = [...document.querySelectorAll<HTMLElement>('.kfmenu .kfm-chip')].find((c) => c.textContent === 'REVERSE')!;
    expect(chip).toBeTruthy();
    const depth = undoDepth();
    const mark = lastLogId();
    act(() => { chip.click(); });
    expect(logSince(mark).some((e) => e.level === 'error')).toBe(false);
    expect(logSince(mark).some((e) => e.msg === 'Generated: reversed')).toBe(true);
    expect(undoDepth()).toBe(depth + 1);
    const ks = lane('gen').keys;
    expect(ks.length).toBe(200_000);
    expect([ks[0][0], ks[0][1]]).toEqual([0, 0.999]);
    expect([ks[1][0], ks[1][1]]).toEqual([0.001, 0.998]);
    expect([ks[199_999][0], ks[199_999][1]]).toEqual([199.999, 0]);
    act(() => { undo(); });
    const back = lane('gen').keys;
    expect([back[0][0], back[0][1]]).toEqual([0, 0]);
    expect([back[199_999][0], back[199_999][1]]).toEqual([199.999, 0.999]);
  });
});
