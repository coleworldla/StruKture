/**
 * 0.24.0 — Ctrl+↑ / Ctrl+↓ bend the selected keys' segments with KEYFRAMES in front: 0.1 a press (Shift 0.25), ↑
 * bulging the curve UP on screen whichever way it runs (a rising segment eases out, a falling one eases in — the
 * Alt-drag rule), a SMOOTH segment starting from a straight line. One undo step per burst (presses within 600 ms on
 * the same selection), every press laid from where the burst began; a burst back where it began takes no step and
 * leaves each key's mode exactly as it was — one never spelled out stays unspelled. Cuts, holds (STEPPED) and flat
 * segments are left alone, and a selection of nothing else says so.
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useKeyboard } from './useKeyboard';
import { keyBursts } from './keyBursts';
import { E, setActiveSong, setNotes, songDataFor, type KfPoint, type KfTrack } from '@/engine/state';
import type { Analysis } from '@/engine/analysis';
import { kfUi } from '@/engine/drawKf';
import { clearHistory, redoDepth, undoDepth, undoTop } from '@/engine/notes';
import { editUndo } from './editCommands';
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
const up = (init: KeyboardEventInit = {}) => press('ArrowUp', { ctrlKey: true, ...init });
const down = (init: KeyboardEventInit = {}) => press('ArrowDown', { ctrlKey: true, ...init });
const lane = (id: string) => E.kfTracks.find((t) => t.id === id)!;
const select = (id: string, i: number) => { kfUi.multi = new Set(); kfUi.keySel = { trId: id, i, key: lane(id).keys[i] }; };
const lastLogId = () => logEntries().at(-1)?.id ?? 0;
const msgsSince = (mark: number) => logEntries().filter((e) => e.id > mark).map((e) => e.msg);

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  clearHistory();
  songDataFor('bend-keys').analysis = analysis();
  setActiveSong('bend-keys');
  E.kfZoom = 1; E.kfOff = 0; E.kfScrollY = 0; E.kfSolo = null;
  setNotes([]);
  E.cues = [];
  E.kfTracks = [
    // a rising segment (0.2 → 0.8), then a falling one (0.8 → 0.4); the first key carries no mode of its own
    { id: 'lin', name: 'Linear lane', addr: '/lin', color: '#ff4d8f', smooth: false, keys: [[0, 0.2], [4, 0.8, 'linear'], [8, 0.4, 'linear']] as KfPoint[] },
    { id: 'smo', name: 'Smooth lane', addr: '/smo', color: '#7dd8ff', keys: [[0, 0.1], [4, 0.9]] as KfPoint[] },
    // a cut and nothing else, then a hold, then a flat segment
    { id: 'odd', name: 'Odd lane', addr: '/odd', color: '#ffc94d', smooth: false, keys: [[2, 0.2, 'linear'], [2.001, 0.9, 'stepped'], [6, 0.3, 'linear'], [10, 0.3, 'linear']] as KfPoint[] },
  ] as KfTrack[];
  songDataFor('bend-keys').kfTracks = E.kfTracks;
  E.paramGroups = []; songDataFor('bend-keys').paramGroups = [];
  kfUi.multi = new Set(); kfUi.keySel = null;
  keyBursts.nudge = null; keyBursts.bend = null;
  useApp.setState({ ready: true, kfSnap: true, kfSel: 'lin', kfSelAuto: false, kfMenu: null, kfDraw: false, settingsOpen: false });
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host);
  act(() => { root.render(<Harness />); });
  act(() => { host.querySelector('[data-kf]')!.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true })); });
});
afterEach(() => {
  act(() => { root.unmount(); }); host.remove();
  vi.restoreAllMocks();
});

describe('Ctrl+↑ / Ctrl+↓ bend the selected segments', () => {
  it('Ctrl+↑ ×3 on a rising segment: bend:0.300 (it bulges up) — one undo step for the burst, the key kept from the page', () => {
    select('lin', 0);
    const mark = lastLogId();
    for (let n = 0; n < 3; n++) expect(up().defaultPrevented).toBe(true);
    expect(lane('lin').keys[0][2]).toBe('bend:0.300');
    expect(undoDepth()).toBe(1);
    expect(msgsSince(mark)).toEqual(['bend · 1 segment — Ctrl+↑ / Ctrl+↓ step it by 0.1 (Shift 0.25)']);   // once, at the burst's start
    press('z', { ctrlKey: true });
    expect(lane('lin').keys[0]).toEqual([0, 0.2]);                   // the undo puts back a key with no mode
  });

  it('Ctrl+↑ ×3 on a falling segment: bend:-0.300 — still bulging up on screen', () => {
    select('lin', 1);
    up(); up(); up();
    expect(lane('lin').keys[1][2]).toBe('bend:-0.300');
    expect(undoDepth()).toBe(1);
  });

  it('Ctrl+↑ ×3 then Ctrl+↓ ×3 within 600 ms: no undo step, each mode back as it was (a mode never spelled out stays unspelled)', () => {
    kfUi.multi = new Set(lane('lin').keys);                           // both segments: one with no mode, one 'linear'
    up(); up(); up();
    expect(lane('lin').keys.map((k) => k[2])).toEqual(['bend:0.300', 'bend:-0.300', 'linear']);
    down(); down(); down();
    expect(lane('lin').keys[0]).toEqual([0, 0.2]);
    expect(lane('lin').keys[0].length).toBe(2);
    expect(lane('lin').keys[1][2]).toBe('linear');
    expect(undoDepth()).toBe(0);
    expect(keyBursts.bend).toBeNull();
    up();                                                              // a new burst: a new step
    expect(undoDepth()).toBe(1);
  });

  it('a SMOOTH segment starts from a straight line; Shift steps 0.25', () => {
    select('smo', 0);
    up();
    expect(lane('smo').keys[0][2]).toBe('bend:0.100');
    up({ shiftKey: true });
    expect(lane('smo').keys[0][2]).toBe('bend:0.350');
    down({ shiftKey: true }); down({ shiftKey: true }); down({ shiftKey: true });
    expect(lane('smo').keys[0][2]).toBe('bend:-0.400');
    expect(undoDepth()).toBe(1);
  });

  it('clamped at ±1 it is Ease Out / Ease In; a first press that can go no further takes no step', () => {
    select('lin', 0);
    for (let n = 0; n < 5; n++) up({ shiftKey: true });
    expect(lane('lin').keys[0][2]).toBe('easeout');
    expect(undoDepth()).toBe(1);
    keyBursts.bend = null;                                             // (the burst over: 600 ms later)
    const mark = lastLogId();
    up();
    expect(lane('lin').keys[0][2]).toBe('easeout');
    expect(undoDepth()).toBe(1);
    expect(msgsSince(mark)).toEqual(['bend: the segment is bent all the way up already']);
  });

  it('presses more than 600 ms apart are two bursts, two undo steps', () => {
    select('lin', 0);
    up();
    keyBursts.bend!.at -= 1000;
    up();
    expect(lane('lin').keys[0][2]).toBe('bend:0.200');
    expect(undoDepth()).toBe(2);
    press('z', { ctrlKey: true });
    expect(lane('lin').keys[0][2]).toBe('bend:0.100');
    expect(redoDepth()).toBe(1);
  });

  it('a cut, a hold (STEPPED) and a flat segment are left alone: the log says why, no step', () => {
    for (const i of [0, 1, 2]) {                                       // the cut's key, the hold's key, the flat segment's key
      select('odd', i);
      const before = JSON.stringify(lane('odd').keys);
      const mark = lastLogId();
      up();
      expect(JSON.stringify(lane('odd').keys)).toBe(before);
      expect(undoDepth()).toBe(0);
      expect(msgsSince(mark)).toEqual(["nothing to bend: the selection's segments are cuts, holds (STEPPED) or flat"]);
    }
  });

  it('a marquee over a cut and a bendable segment bends only the bendable one', () => {
    lane('odd').keys = [[0, 0.1, 'linear'], [2, 0.2, 'linear'], [2.001, 0.9, 'linear'], [6, 0.3, 'linear']] as KfPoint[];
    kfUi.multi = new Set(lane('odd').keys);
    up();
    expect(lane('odd').keys.map((k) => k[2])).toEqual(['bend:0.100', 'linear', 'bend:-0.100', 'linear']);
  });

  it('with nothing selected Ctrl+↑ is left to the page', () => {
    expect(up().defaultPrevented).toBe(false);
    expect(undoDepth()).toBe(0);
  });

  it('Ctrl+Z mid-burst ends it: the next press is a new step laid from where the undo left the key', () => {
    select('lin', 0);
    up(); up();
    press('z', { ctrlKey: true });
    expect(lane('lin').keys[0]).toEqual([0, 0.2]);
    select('lin', 0);                                                  // (the restored key, selected again)
    up();
    expect(lane('lin').keys[0][2]).toBe('bend:0.100');
    expect(undoDepth()).toBe(1);
  });
});

describe('a burst held past a full bend', () => {
  it('Ctrl+↑ ×20 (auto-repeat) then one Ctrl+↓: bend:0.900 at once — the total stops where the segment stops', () => {
    select('lin', 0);
    for (let n = 0; n < 20; n++) up({ repeat: n > 0 });
    expect(lane('lin').keys[0][2]).toBe('easeout');
    down();
    expect(lane('lin').keys[0][2]).toBe('bend:0.900');
    expect(undoDepth()).toBe(1);
    for (let n = 0; n < 30; n++) down({ repeat: true });               // and the other way: Ctrl+↑ answers at once again
    expect(lane('lin').keys[0][2]).toBe('easein');
    up();
    expect(lane('lin').keys[0][2]).toBe('bend:-0.900');
    expect(undoDepth()).toBe(1);
  });

  it('two segments bent to different depths: the total runs on while one of them can still move, no further', () => {
    lane('lin').keys = [[0, 0.2, 'bend:0.500'], [4, 0.8, 'linear'], [8, 0.9, 'linear']] as KfPoint[];
    kfUi.multi = new Set(lane('lin').keys);                           // the two segments between the three keys
    for (let n = 0; n < 20; n++) up({ repeat: n > 0 });
    expect(lane('lin').keys.map((k) => k[2])).toEqual(['easeout', 'easeout', 'linear']);
    down();                                                            // the linear one moves back at once
    expect(lane('lin').keys.map((k) => k[2])).toEqual(['easeout', 'bend:0.900', 'linear']);
    for (let n = 0; n < 40; n++) down({ repeat: true });
    // the one that began at 0.5 bottoms out 0.5 later than the other: the total follows it there, and back up at once
    expect(lane('lin').keys.map((k) => k[2])).toEqual(['easein', 'easein', 'linear']);
    up();
    expect(lane('lin').keys.map((k) => k[2])).toEqual(['bend:-0.900', 'easein', 'linear']);
  });
});

describe('a burst is its own undo step, never another action\'s', () => {
  it('Ctrl+↑, M (a cue — a step of its own), Ctrl+↓ within 600 ms: the cue keeps its step; the bend back is a step of its own', () => {
    lane('lin').keys[0] = [0, 0.2, 'linear'];
    select('lin', 0);
    up();
    const bendStep = undoTop();
    expect(undoDepth()).toBe(1);
    press('m');
    expect(E.cues.length).toBe(1);
    const cueStep = undoTop();
    expect(cueStep).not.toBe(bendStep);
    down();                                                            // within 600 ms, the same selection
    expect(lane('lin').keys[0][2]).toBe('linear');
    expect(undoDepth()).toBe(3);                                       // the first bend, the cue, the bend back
    expect((undoTop() as { label?: string }).label).toBe('bend · 1 segment');
    act(() => { editUndo(); });                                        // the bend back
    expect(lane('lin').keys[0][2]).toBe('bend:0.100');
    expect(E.cues.length).toBe(1);
    expect(undoTop()).toBe(cueStep);
    act(() => { editUndo(); });                                        // the cue
    expect(E.cues.length).toBe(0);
    expect(lane('lin').keys[0][2]).toBe('bend:0.100');
    act(() => { editUndo(); });                                        // the first bend
    expect(lane('lin').keys[0][2]).toBe('linear');
    expect(undoDepth()).toBe(0);
  });

  it('a burst that comes back to its start gives back only its own step', () => {
    select('lin', 0);
    up(); up();
    down(); down();
    expect(undoDepth()).toBe(0);
    expect(keyBursts.bend).toBeNull();
  });
});
