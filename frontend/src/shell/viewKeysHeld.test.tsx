/**
 * 0.24.0 — Z and PgUp / PgDn never move the KEYFRAMES view under a hand at work. A DRAW stroke maps the pointer
 * through the live view and replaces every key between its ends, so a page turned mid-stroke erased a page of keys the
 * pointer never crossed; a marquee picked keys under the new mapping. While a key drag, a marquee, a stroke, a bend or
 * a box stretch is held these keys do nothing but say so — once, and kept from the page (a page scrolled under the hand
 * moves the canvas under the pointer just the same) — the reason FOLLOW holds during the same gestures.
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { KeyframesPanel } from '@/panels/Keyframes';
import { useKeyboard } from './useKeyboard';
import { setKfPrefs, usePrefs } from '@/persist/prefs';
import { useApp } from '@/store/app';
import { E, setActiveSong, setNotes, songDataFor, type KfPoint } from '@/engine/state';
import type { Analysis, Section } from '@/engine/analysis';
import { kfB2x, kfGeom, kfUi, type KfPlacedRow } from '@/engine/drawKf';
import { refreshKeyframes } from '@/engine/keyframes';
import { clearHistory } from '@/engine/notes';
import { isScrubbing, now, pause, scrubEnd, seekTo, useTransport } from '@/engine/clock';
import { logEntries } from '@/log/log';

// 400 × 216, a 60-beat song (120 BPM); zoomed ×6 a page is 10 beats, 40 px a beat
const rect = { left: 0, top: 0, width: 400, height: 216, right: 400, bottom: 216, x: 0, y: 0, toJSON: () => ({}) };
let root: Root | undefined;
let host: HTMLDivElement | undefined;
let canvas: HTMLCanvasElement;
const sec = (name: string, start: number, end: number): Section => ({ name, start, end, e: 0.5, color: '#fff' });
function analysis(): Analysis {
  const f = new Float32Array(900).fill(0.5);
  return { dur: 30, sr: 44100, bpm: 120, beatDur: 0.5, totalBeats: 60, beats: [0], downbeats: [0],
    C: { full: f, low: f, bass: f, mid: f, high: f, pitch: f, energy: f, brightness: f, vocal: f, density: f },
    flux: f, wpk: f, pitchData: f, events: { KICK: [], SNARE: [], HAT: [] }, allEvents: [], bassNotes: [],
    sections: [sec('INTRO', 0, 8), sec('VERSE', 8, 16), sec('CHORUS', 16, 24), sec('OUTRO', 24, 30)] } as Analysis;
}
function fire(el: Element, type: string, x: number, y: number, init: MouseEventInit = {}) {
  act(() => { el.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, clientX: Math.round(x), clientY: Math.round(y), button: 0, buttons: 1, ...init })); });
}
function press(key: string, init: KeyboardEventInit = {}) {
  const ev = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init });
  act(() => { document.body.dispatchEvent(ev); });
  return ev;
}
function laneRow(id: string): KfPlacedRow { return kfGeom(canvas)!.rows.find((r) => r.kind === 'track' && r.track.id === id)!; }
const X = (b: number) => kfB2x(b, kfGeom(canvas)!);
const Y = (id: string, v: number) => { const row = laneRow(id); return row.top + 6 + (1 - v) * (row.h - 12); };
const lastLogId = () => logEntries().at(-1)?.id ?? 0;
const msgsSince = (mark: number) => logEntries().filter((e) => e.id > mark).map((e) => e.msg);
const HELD = 'view stays while the pointer holds a gesture';
function Harness() { useKeyboard(); return <div data-panel-key="keyframes"><KeyframesPanel /></div>; }

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.spyOn(HTMLCanvasElement.prototype, 'getBoundingClientRect').mockReturnValue(rect as DOMRect);
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  clearHistory();
  songDataFor('view-keys-held').analysis = analysis();
  setActiveSong('view-keys-held');
  // a key on every beat, zig-zagging 0.1 / 0.9
  const keys: KfPoint[] = [];
  for (let b = 0; b <= 60; b += 1) keys.push([b, b % 2 ? 0.9 : 0.1, 'linear']);
  E.kfTracks = [{ id: 'dim', name: 'Dimmer', addr: '/dim', color: '#ff4d8f', smooth: false, keys }];
  songDataFor('view-keys-held').kfTracks = E.kfTracks;
  E.paramGroups = []; songDataFor('view-keys-held').paramGroups = E.paramGroups;
  E.lanes = [{ name: 'Low', color: '#f00' }];
  setNotes([]);
  E.kfZoom = 6; E.kfOff = 0; E.kfScrollY = 0; E.kfSolo = null;      // 10 beats in view: 0 … 10
  kfUi.multi = new Set(); kfUi.keySel = null; kfUi.drag = null; kfUi.marquee = null;
  useApp.setState({ ready: true, kfSnap: true, kfSel: 'dim', kfSelAuto: false, kfMenu: null, snSel: null, edMenu: null, kfDraw: false, settingsOpen: false });
  usePrefs.setState((s) => ({ editorVisibility: { ...s.editorVisibility, keyframes: { ...s.editorVisibility.keyframes, tempo: false } }, rev: s.rev + 1 }));
  setKfPrefs({ kfFollow: false, kfGrid: '1/2', kfLayers: { waveform: false, hits: false, cues: false } });
  useTransport.setState({ playing: false, dur: 30, loopA: null, loopB: null, loopOn: false });
  seekTo(1);
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host);
  act(() => { root!.render(<Harness />); });
  act(() => { refreshKeyframes(); });
  canvas = host.querySelector('canvas')!;
  // KEYFRAMES in front: a press on the panel makes it the active one
  act(() => { host!.querySelector('[data-panel-key="keyframes"]')!.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true })); });
});
afterEach(() => {
  if (isScrubbing()) scrubEnd();
  pause();
  if (root) act(() => { root!.unmount(); });
  root = undefined; host?.remove(); host = undefined;
  vi.restoreAllMocks(); vi.unstubAllGlobals();
});

describe('Z and PgUp / PgDn while a pointer gesture is held', () => {
  it('PgDn mid-stroke: the view and the playhead stay, the log says why once, the key is kept from the page — and the keys the pointer never crossed are kept', () => {
    act(() => { useApp.getState().setKfDraw(true); });
    const y = Y('dim', 0.5);
    fire(canvas, 'pointerdown', X(2), y);
    for (let b = 2.25; b <= 3; b += 0.25) fire(canvas, 'pointermove', X(b), y);
    expect(kfUi.stroke).not.toBeNull();
    const pxAt3 = X(3);
    const mark = lastLogId();
    const ev = press('PageDown');
    expect(ev.defaultPrevented).toBe(true);                           // (a page scrolled under the hand moves the canvas too)
    press('PageDown', { repeat: true });                              // held down: still nothing, and no second line
    expect(E.kfOff).toBe(0);
    expect(E.kfZoom).toBe(6);
    expect(now()).toBe(1);                                            // paused, PgDn would have moved the playhead to beat 16
    expect(msgsSince(mark)).toEqual([HELD]);
    fire(canvas, 'pointermove', pxAt3 + 4, y);                        // the hand moves 4 px on
    fire(canvas, 'pointerup', pxAt3 + 4, y);
    const kept = E.kfTracks[0].keys.filter((k) => k[0] >= 5 && k[0] <= 12 && Number.isInteger(k[0]));
    expect(kept.length).toBe(8);                                      // a stroke laid a page away erased every one of them
  });

  it('Z mid-stroke: the zoom stays and every key past the stroke is kept', () => {
    act(() => { useApp.getState().setKfDraw(true); });
    const y = Y('dim', 0.5);
    fire(canvas, 'pointerdown', X(2), y);
    for (let b = 2.25; b <= 3; b += 0.25) fire(canvas, 'pointermove', X(b), y);
    const pxAt3 = X(3);
    const mark = lastLogId();
    expect(press('z').defaultPrevented).toBe(true);
    expect(E.kfZoom).toBe(6);
    expect(msgsSince(mark)).toEqual([HELD]);
    fire(canvas, 'pointermove', pxAt3 + 4, y);
    fire(canvas, 'pointerup', pxAt3 + 4, y);
    expect(E.kfTracks[0].keys.filter((k) => k[0] >= 5 && k[0] <= 12 && Number.isInteger(k[0])).length).toBe(8);
  });

  it('Z mid-marquee: the view stays, and the marquee picks the keys under the rectangle the hand drew', () => {
    const row = laneRow('dim');
    // shift-drag on empty lane space from beat 2.5 to beat 4.5, the lane's whole height
    fire(canvas, 'pointerdown', X(2.5), row.top + 2, { shiftKey: true });
    expect(kfUi.marquee).not.toBeNull();
    fire(canvas, 'pointermove', X(4.5), row.top + row.h - 2, { shiftKey: true });
    expect([...kfUi.multi].map((k) => k[0]).sort((a, b) => a - b)).toEqual([3, 4]);
    const mark = lastLogId();
    expect(press('z').defaultPrevented).toBe(true);
    expect(E.kfZoom).toBe(6);
    expect(E.kfOff).toBe(0);
    expect(msgsSince(mark)).toEqual([HELD]);
    fire(canvas, 'pointermove', X(4.5), row.top + row.h - 2, { shiftKey: true });
    fire(canvas, 'pointerup', X(4.5), row.top + row.h - 2, { shiftKey: true });
    expect([...kfUi.multi].map((k) => k[0]).sort((a, b) => a - b)).toEqual([3, 4]);
    // the hand let go: Z frames again
    press('z');
    expect(E.kfZoom).not.toBe(6);
  });

  it('PgUp mid-marquee: the view stays; once the hand lets go PgDn jumps as before', () => {
    E.kfOff = 20;
    act(() => { refreshKeyframes(); });
    const row = laneRow('dim');
    fire(canvas, 'pointerdown', X(22.5), row.top + 2, { shiftKey: true });
    fire(canvas, 'pointermove', X(24.5), row.top + row.h - 2, { shiftKey: true });
    const mark = lastLogId();
    expect(press('PageUp').defaultPrevented).toBe(true);
    expect(E.kfOff).toBe(20);
    expect(now()).toBe(1);
    expect(msgsSince(mark)).toEqual([HELD]);
    fire(canvas, 'pointerup', X(24.5), row.top + row.h - 2, { shiftKey: true });
    expect(press('PageDown').defaultPrevented).toBe(true);
    expect(now()).toBeCloseTo(8, 9);                                  // VERSE's bar line, beat 16
  });
});
