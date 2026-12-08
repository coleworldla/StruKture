import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { KeyframesPanel } from './Keyframes';
import { useKeyboard } from '@/shell/useKeyboard';
import { E, setActiveSong, songDataFor, type KfTrack } from '@/engine/state';
import type { Analysis } from '@/engine/analysis';
import { kfB2x, kfGeom, kfPick, kfUi, selectKey, tangentHandlesOf } from '@/engine/drawKf';
import { slopesOfMode } from '@/engine/parameterEvaluation';
import { clearHistory, undoDepth, undoTop } from '@/engine/notes';
import { refreshKeyframes } from '@/engine/keyframes';
import { useApp } from '@/store/app';
import { setKfPrefs, usePrefs } from '@/persist/prefs';

let host: HTMLDivElement, root: Root, canvas: HTMLCanvasElement, tr: KfTrack;
const rect = { left: 0, top: 0, width: 600, height: 216, right: 600, bottom: 216, x: 0, y: 0, toJSON() {} };
function Harness() { useKeyboard(); return <div data-panel-key="keyframes"><KeyframesPanel /></div>; }
function fire(type: string, x: number, y: number, altKey = false) { act(() => { canvas.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, buttons: 1, altKey })); }); }
const point = () => { const g = kfGeom(canvas)!, row = g.rows.find(r => r.kind === 'track')!; return { x: kfB2x(tr.keys[1][0], g), y: row.top + 6 + (1 - tr.keys[1][1]) * (row.h - 12) }; };
const out = () => tangentHandlesOf(canvas).find(h => h.end === 0)!;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.spyOn(HTMLCanvasElement.prototype, 'getBoundingClientRect').mockReturnValue(rect as DOMRect);
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  const f = new Float32Array(900).fill(0.5);
  songDataFor('tangent-test').analysis = { dur: 30, sr: 44100, bpm: 120, beatDur: 0.5, totalBeats: 60, beats: [0], downbeats: [0], C: { full: f, low: f, bass: f, mid: f, high: f, pitch: f, energy: f, brightness: f, vocal: f, density: f }, flux: f, wpk: f, pitchData: f, events: { KICK: [], SNARE: [], HAT: [] }, allEvents: [], bassNotes: [], sections: [] } as Analysis;
  setActiveSong('tangent-test');
  tr = { id: 'dim', name: 'Dimmer', addr: '', color: '#ff4d8f', smooth: false, keys: [[0, 0.2], [20, 0.5], [40, 0.8]] };
  E.kfTracks = [tr]; songDataFor('tangent-test').kfTracks = E.kfTracks; E.paramGroups = [];
  E.kfZoom = 1; E.kfOff = 0; E.kfScrollY = 0; E.kfSolo = null; kfUi.multi = new Set(); kfUi.keySel = null; kfUi.tangent = null;
  useApp.setState({ ready: true, kfSel: 'dim', kfDraw: false, kfMenu: null, kfSnap: false });
  usePrefs.setState(s => ({ editorVisibility: { ...s.editorVisibility, keyframes: { ...s.editorVisibility.keyframes, tempo: false } } }));
  setKfPrefs({ kfLayers: { waveform: false, hits: false, cues: false } });
  clearHistory(); host = document.createElement('div'); document.body.append(host); root = createRoot(host);
  act(() => { root.render(<Harness />); selectKey(tr, tr.keys[1]); refreshKeyframes(); }); canvas = host.querySelector('canvas')!;
});
afterEach(() => { act(() => { kfUi.abortGestures?.(); root.unmount(); }); host.remove(); vi.restoreAllMocks(); });

describe('selected-key tangent handles', () => {
  it('two chord-aligned handles, hit-tested before the segment; none on a hold, flat or cut', () => {
    const h = out(); expect(tangentHandlesOf(canvas)).toHaveLength(2); expect(kfPick(h.x, h.y, canvas).kind).toBe('tangent');
    const p = point(); expect(h.y).toBeLessThan(p.y);
    tr.keys[1][2] = 'stepped'; expect(tangentHandlesOf(canvas).filter(h => h.end === 0)).toHaveLength(0);
    tr.keys[1][2] = 'linear'; tr.keys[2][1] = tr.keys[1][1]; expect(tangentHandlesOf(canvas)).toHaveLength(1);
    tr.keys[2][1] = 0.8; tr.keys[2][0] = 20.001; expect(tangentHandlesOf(canvas)).toHaveLength(1);
  });
  it('flat direction changes the paired slopes, keeps all key positions and takes one step', () => {
    const before = tr.keys.map(k => k.slice(0, 2)), h = out(), p = point();
    fire('pointerdown', h.x, h.y); fire('pointermove', p.x + 30, p.y); fire('pointermove', p.x + 40, p.y); fire('pointerup', p.x + 40, p.y);
    expect(slopesOfMode(tr.keys[0][2], false)).toEqual([1, 0]); expect(slopesOfMode(tr.keys[1][2], false)).toEqual([0, 1]);
    expect(tr.keys.map(k => k.slice(0, 2))).toEqual(before); expect(undoDepth()).toBe(1);
  });
  it('Alt moves the dragged end alone; Ctrl+Z restores both original mode spellings', () => {
    const h = out(), p = point(); fire('pointerdown', h.x, h.y, true); fire('pointermove', p.x + 30, p.y, true);
    expect(tr.keys[0][2]).toBeUndefined(); expect(slopesOfMode(tr.keys[1][2], false)).toEqual([0, 1]);
    expect(kfUi.readout?.text).toContain('pair broken');
    act(() => document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true, cancelable: true })));
    expect(tr.keys.every(k => k.length === 2)).toBe(true); expect(undoDepth()).toBe(0); expect(kfUi.tangent).toBeNull();
  });
  it('back to the press takes no step; double-click levels both ends without moving keys', () => {
    const h = out(), p = point(); fire('pointerdown', h.x, h.y); fire('pointermove', p.x + 30, p.y); fire('pointermove', h.x, h.y); fire('pointerup', h.x, h.y);
    expect(undoDepth()).toBe(0); expect(tr.keys.every(k => k.length === 2)).toBe(true);
    tr.keys[0][2] = 'ease:1,0'; tr.keys[1][2] = 'ease:0,1'; act(() => refreshKeyframes());
    const flat = out(); fire('dblclick', flat.x, flat.y);
    expect(tr.keys[0][2]).toBe('linear'); expect(tr.keys[1][2]).toBe('linear'); expect(undoDepth()).toBe(1);
    expect((undoTop() as { label: string }).label).toBe('level tangent · Dimmer');
    const level = out(); fire('dblclick', level.x, level.y); expect(undoDepth()).toBe(1);
  });
});
