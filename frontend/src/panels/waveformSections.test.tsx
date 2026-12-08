/** The editable WAVEFORM strip follows the same visible seconds as its canvas. */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WaveformPanel } from './Waveform';
import type { Analysis } from '@/engine/analysis';
import { E, allSongData, setActiveSong, songDataFor } from '@/engine/state';
import { now, pause, seekTo, setBuffer, useTransport } from '@/engine/clock';
import { clearHistory, undo, undoDepth } from '@/engine/notes';
import { redrawNow } from '@/engine/tick';
import { useTempo } from '@/engine/tempo';
import { useProject } from '@/engine/projectStore';
import { useApp } from '@/store/app';
import { usePrefs } from '@/persist/prefs';
import { setFileStore } from '@/persist/fs';
import { MemoryFileStore } from '@/persist/fsMemory';
import { useUiScale } from '@/shell/uiScale';
import { TEMPO_STRIP_H } from '@/engine/tempoMarkerDrawing';

const SONG = 'waveform-sections';
let host: HTMLDivElement;
let root: Root;
const section = (i: number) => host.querySelector<HTMLElement>(`.wf-secstrip [data-section-index="${i}"]`)!;
const canvas = () => host.querySelector<HTMLCanvasElement>('.wf-body canvas')!;
const ranges = () => E.A!.sections.map(({ start, end }) => [start, end]);
const labels: string[] = [];
const redraw = async () => act(async () => { redrawNow('wf'); });

async function pointer(el: Element, type: string, x: number, y = 5) {
  await act(async () => {
    const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0 });
    Object.defineProperties(event, { pointerId: { value: 1 }, isPrimary: { value: true }, pointerType: { value: 'mouse' } });
    el.dispatchEvent(event);
  });
}

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 600, 200));
  const context = new Proxy({
    measureText: (text: string) => ({ width: text.length * 5 }),
    fillText: (text: string) => labels.push(text),
  } as unknown as CanvasRenderingContext2D, { get: (obj, key) => obj[key as keyof CanvasRenderingContext2D] ?? (() => {}) });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(context);
  const prototype = HTMLElement.prototype as unknown as Record<string, unknown>;
  if (!prototype.setPointerCapture) prototype.setPointerCapture = () => {};
  if (!prototype.releasePointerCapture) prototype.releasePointerCapture = () => {};
  if (!prototype.hasPointerCapture) prototype.hasPointerCapture = () => false;
  setFileStore(new MemoryFileStore());
  clearHistory(); allSongData().clear();
  useProject.setState({ path: '', name: '', dirty: false, started: false, loading: false });
  useApp.setState({ songs: [], activeSong: 0, ready: true, wfZoom: 2, wfFollow: false, cueCards: [] });
  useApp.getState().addSong({ id: SONG, name: 'Waveform sections', dur: 30, bpm: 120, nEv: 0, source: '' });
  const curve = new Float32Array(900).fill(0.5);
  songDataFor(SONG).analysis = {
    dur: 30, sr: 1000, bpm: 120, beatDur: 0.5, totalBeats: 60,
    beats: Array.from({ length: 60 }, (_, i) => i / 2), downbeats: [0],
    C: { full: curve, low: curve, bass: curve, mid: curve, high: curve, pitch: curve, energy: curve, brightness: curve, vocal: curve, density: curve },
    flux: curve, wpk: curve, pitchData: curve, events: { KICK: [], SNARE: [], HAT: [] }, allEvents: [], bassNotes: [],
    sections: [
      { start: 0, end: 10, name: 'INTRO', e: 0.5, color: '#ff8a3d' },
      { start: 10, end: 20, name: 'VERSE', e: 0.5, color: '#5b9bd5' },
      { start: 20, end: 30, name: 'OUTRO', e: 0.5, color: '#8fcf5a' },
    ],
  } as Analysis;
  const samples = new Float32Array(30000);
  songDataFor(SONG).buffer = { sampleRate: 1000, length: samples.length, duration: 30, numberOfChannels: 1, getChannelData: () => samples } as unknown as AudioBuffer;
  setActiveSong(SONG); setBuffer(null);
  E.wfCenter = 12.5;
  useTransport.setState({ playing: false, dur: 30 }); seekTo(2);
  usePrefs.setState({ tlSectionSnap: false }); useUiScale.setState({ pct: 100 });
  useTempo.setState({ open: false, requestedTime: undefined });
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
  await act(async () => root.render(<WaveformPanel />));
  labels.length = 0;
  await redraw();
});

afterEach(async () => {
  pause(); await act(async () => root.unmount());
  host.remove(); clearHistory(); vi.restoreAllMocks(); vi.unstubAllGlobals();
});

describe('WAVEFORM section editing', () => {
  it('clips sections to the actual 5–20 second viewport and leaves section names out of the canvas', () => {
    expect(E.wfVS).toBe(5); expect(E.wfVD).toBe(15);
    expect(section(0).style.left).toBe('0%');
    expect(parseFloat(section(0).style.width)).toBeCloseTo(100 / 3);
    expect(parseFloat(section(1).style.left)).toBeCloseTo(100 / 3);
    expect(parseFloat(section(1).style.width)).toBeCloseTo(200 / 3);
    expect(section(2)).toBeNull();
    expect(labels).not.toContain('INTRO'); expect(labels).not.toContain('VERSE');
    expect(labels).toContain('120 BPM');
  });

  it('moves and resizes using visible seconds, freezes FOLLOW, and preserves the playhead', async () => {
    await act(async () => useApp.getState().setWfFollow(true));
    const middle = section(1);
    await pointer(middle, 'pointerdown', 300);
    await pointer(middle, 'pointermove', 340);
    await pointer(middle, 'pointerup', 340);
    expect(ranges()).toEqual([[0, 11], [11, 21], [21, 30]]); // 40px of 600px is 1s in this view
    expect(useApp.getState().wfFollow).toBe(false);
    expect(now()).toBe(2);
    expect(undoDepth()).toBe(1);
    await act(async () => { expect(undo()).toBe(true); });
    const start = section(1).querySelector('[data-edge="start"]')!;
    await pointer(start, 'pointerdown', 200);
    await pointer(start, 'pointermove', 240);
    await pointer(start, 'pointerup', 240);
    expect(ranges()).toEqual([[0, 11], [11, 20], [20, 30]]);
  });

  it('updates the strip after waveform pan and wheel zoom without editing sections', async () => {
    await pointer(canvas(), 'pointerdown', 300, 100);
    await pointer(canvas(), 'pointermove', 420, 100);
    await pointer(canvas(), 'pointerup', 420, 100);
    await redraw();
    expect(E.wfVS).toBe(2);
    expect(parseFloat(section(1).style.left)).toBeCloseTo(8 / 15 * 100);
    await act(async () => { canvas().dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, clientX: 300, deltaY: -100 })); });
    await redraw();
    expect(useApp.getState().wfZoom).toBeCloseTo(2.36);
    expect(E.wfVS + E.wfVD / 2).toBeCloseTo(9.5); // midpoint stays under the wheel
    expect(parseFloat(section(1).style.left)).toBeCloseTo((10 - E.wfVS) / E.wfVD * 100);
    expect(ranges()).toEqual([[0, 10], [10, 20], [20, 30]]);
    expect(undoDepth()).toBe(0);
  });

  it('shows only true section boundaries after FOLLOW moves the visible window', async () => {
    E.wfCenter = 19.5; // the tick follows the playhead by updating this before drawing
    await redraw();
    expect(E.wfVS).toBe(12); expect(E.wfVD).toBe(15);
    expect(section(0)).toBeNull();
    expect(section(1).style.left).toBe('0%');
    expect(section(1).querySelector('[data-edge="start"]')).toBeNull();
    expect(section(1).querySelector('[data-edge="end"]')).not.toBeNull();
    expect(parseFloat(section(2).style.left)).toBeCloseTo(8 / 15 * 100);
  });

  it('keeps BPM and cue hit regions aligned after replacing the canvas section band', async () => {
    await pointer(canvas(), 'pointerdown', 15, 6);
    expect(useTempo.getState().open).toBe(true);
    expect(useTempo.getState().requestedTime).toBe(0);
    E.cues.push({ id: 'verse-cue', t: 10, name: 'GO', dept: 'general', notes: '' });
    await redraw();
    await pointer(canvas(), 'pointerdown', 204, TEMPO_STRIP_H + 5);
    expect(useApp.getState().cueCards.some((card) => card.id === 'verse-cue')).toBe(true);
    expect(now()).toBe(10);
  });
});

describe('WAVEFORM grid controls [0.31.0]', () => {
  const control = (text: string) => [...host.querySelectorAll<HTMLElement>('.wf-footer button, .wf-footer [role="button"]')].find((b) => b.textContent?.startsWith(text))!;
  const click = async (el: HTMLElement, shiftKey = false) => act(async () => { el.dispatchEvent(new MouseEvent('click', { bubbles: true, shiftKey })); });
  const readout = () => host.querySelector('.wf-gridoff')!.textContent;

  it('◂ / ▸ move the grid a 16th of a beat (Shift: a whole beat), the readout follows, each one undo step; the ON GRID chip applies what it suggests', async () => {
    // kicks every beat, 0.1 s (0.2 beat) after the grid's lines
    E.A!.events.KICK = Array.from({ length: 40 }, (_, i) => ({ t: 0.1 + i * 0.5, dur: 0.1, intensity: 0.8, curve: [] }));
    await act(async () => useApp.getState().bumpAnalysis());
    expect(readout()).toBe('GRID +0.00');
    expect(control('ON GRID').textContent).toBe('ON GRID 0%');
    expect(control('ON GRID').className).toContain('poor');
    const depth = undoDepth();
    await click(control('▸'));
    expect(readout()).toBe('GRID +0.06');
    await click(control('◂'), true);                                                                    // Shift: a beat earlier
    expect(readout()).toBe('GRID −0.94');
    expect(undoDepth()).toBe(depth + 2);
    await act(async () => { undo(); undo(); });
    expect(readout()).toBe('GRID +0.00');
    await click(control('ON GRID'));                                                                    // its suggestion: +0.2 beat
    expect(readout()).toBe('GRID +0.20');
    expect(control('ON GRID').textContent).toBe('ON GRID 100%');
    expect(control('ON GRID').className).toContain('good');
  });

  it('ALIGN KICK puts the line nearest the playhead on its kick (the analysis frame here: the audio is silent)', async () => {
    E.A!.events.KICK = Array.from({ length: 40 }, (_, i) => ({ t: 0.15 + i * 0.5, dur: 0.1, intensity: 0.8, curve: [] }));
    await act(async () => useApp.getState().bumpAnalysis());
    seekTo(4.1);
    await click(control('ALIGN KICK'));
    expect(readout()).toBe('GRID +0.30');
    expect(Math.min(...E.A!.beats.map((b) => Math.abs(b - 4.15)))).toBeLessThan(1e-6);
  });
});
