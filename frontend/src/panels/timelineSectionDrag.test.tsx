/** TIMELINE section gestures edit shared ranges and keep one undo step per gesture. */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TimelinePanel } from './Timeline';
import { SectionStrip } from './SectionStrip';
import type { Analysis } from '@/engine/analysis';
import { E, allSongData, setActiveSong, songDataFor } from '@/engine/state';
import { now, pause, seekTo, setBuffer, useTransport } from '@/engine/clock';
import { clearHistory, redo, redoDepth, undo, undoDepth } from '@/engine/notes';
import { refreshSections, renameSection, setSections } from '@/engine/sections';
import { useProject } from '@/engine/projectStore';
import { useApp } from '@/store/app';
import { usePrefs } from '@/persist/prefs';
import { setFileStore } from '@/persist/fs';
import { MemoryFileStore } from '@/persist/fsMemory';
import { useUiScale } from '@/shell/uiScale';

const SONG = 'section-gestures';
let host: HTMLDivElement;
let root: Root;
const section = (i: number) => host.querySelector(`.tl-sec[data-section-index="${i}"]`)!;
const edge = (i: number, side: 'start' | 'end') => section(i).querySelector(`.tl-sechandle[data-edge="${side}"]`)!;
const ranges = () => E.A!.sections.map(({ start, end }) => [start, end]);
const original = [[0, 10], [10, 20], [20, 30]];

async function pointer(el: Element, type: string, x: number, init: MouseEventInit & { isPrimary?: boolean } = {}) {
  await act(async () => {
    const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: 5, button: 0, ...init });
    Object.defineProperties(event, { pointerId: { value: 1 }, isPrimary: { value: init.isPrimary ?? true }, pointerType: { value: 'mouse' } });
    el.dispatchEvent(event);
  });
}
async function click(el: Element, x = 0) {
  await act(async () => { el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, clientX: x, button: 0 })); });
}
function analysis(): Analysis {
  const c = new Float32Array(900).fill(0.5);
  return {
    dur: 30, sr: 44100, bpm: 120, beatDur: 0.5, totalBeats: 60,
    beats: Array.from({ length: 60 }, (_, i) => i / 2), downbeats: [0],
    C: { full: c, low: c, bass: c, mid: c, high: c, pitch: c, energy: c, brightness: c, vocal: c, density: c },
    flux: c, wpk: c, pitchData: c, events: { KICK: [], SNARE: [], HAT: [] }, allEvents: [], bassNotes: [],
    sections: [
      { start: 0, end: 10, name: 'INTRO', e: 0.5, color: '#ff8a3d' },
      { start: 10, end: 20, name: 'VERSE', e: 0.5, color: '#5b9bd5' },
      { start: 20, end: 30, name: 'OUTRO', e: 0.5, color: '#8fcf5a' },
    ],
  } as Analysis;
}

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 600, 20));
  // jsdom has no capture implementation; events below target the element that captured the pointer.
  const prototype = HTMLElement.prototype as unknown as Record<string, unknown>;
  if (!prototype.setPointerCapture) prototype.setPointerCapture = () => {};
  if (!prototype.releasePointerCapture) prototype.releasePointerCapture = () => {};
  if (!prototype.hasPointerCapture) prototype.hasPointerCapture = () => false;
  setFileStore(new MemoryFileStore());
  clearHistory(); allSongData().clear();
  useProject.setState({ path: '', name: '', dirty: false, started: false, loading: false });
  useApp.setState({ songs: [], activeSong: 0, laneHidden: {}, secMenu: null, ready: true });
  useApp.getState().addSong({ id: SONG, name: 'Sections', dur: 30, bpm: 120, nEv: 0, source: '' });
  songDataFor(SONG).analysis = analysis();
  setActiveSong(SONG); setBuffer(null);
  useTransport.setState({ playing: false, dur: 30 }); seekTo(5);
  usePrefs.setState({ tlSectionSnap: false });
  useUiScale.setState({ pct: 100 });
  useProject.setState({ dirty: false });
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
  await act(async () => root.render(<TimelinePanel />));
});

afterEach(async () => {
  pause();
  await act(async () => root.unmount());
  host.remove(); clearHistory(); vi.restoreAllMocks(); vi.unstubAllGlobals();
});

describe('moving and resizing song sections', () => {
  it('moves a middle section without changing its duration, suppresses seek, and undoes the whole drag once', async () => {
    const middle = section(1);
    await pointer(middle, 'pointerdown', 300);
    await pointer(middle, 'pointermove', 320);
    await pointer(middle, 'pointermove', 340);
    expect(ranges()).toEqual([[0, 12], [12, 22], [22, 30]]);
    expect(host.querySelector('.tl-secfeedback')).not.toBeNull();
    expect(undoDepth()).toBe(1);
    await pointer(middle, 'pointerup', 340);
    await click(middle, 340);
    expect(now()).toBe(5);
    await act(async () => { expect(undo()).toBe(true); });
    expect(ranges()).toEqual(original);
    expect(undoDepth()).toBe(0);
    await act(async () => { expect(redo()).toBe(true); });
    expect(ranges()).toEqual([[0, 12], [12, 22], [22, 30]]);
  });

  it.each(['start', 'end'] as const)('resizes the %s edge and the adjacent section at their shared boundary', async (side) => {
    const handle = edge(1, side);
    await pointer(handle, 'pointerdown', 300);
    await pointer(handle, 'pointermove', 340);
    await pointer(handle, 'pointerup', 340);
    await click(handle, 340);
    expect(ranges()).toEqual(side === 'start' ? [[0, 12], [12, 20], [20, 30]] : [[0, 10], [10, 22], [22, 30]]);
    expect(now()).toBe(5);
    expect(undoDepth()).toBe(1);
    await act(async () => { expect(undo()).toBe(true); });
    expect(ranges()).toEqual(original);
  });

  it('clamps a moved section so its neighbour keeps the minimum range', async () => {
    const middle = section(1);
    await pointer(middle, 'pointerdown', 300);
    await pointer(middle, 'pointermove', 900);
    await pointer(middle, 'pointerup', 900);
    expect(ranges()).toEqual([[0, 19], [19, 29], [29, 30]]);
    expect(E.A!.sections.map((s) => s.name)).toEqual(['INTRO', 'VERSE', 'OUTRO']);
  });

  it('a small pointer tremble remains a seek click and does not dirty the song', async () => {
    const middle = section(1);
    await pointer(middle, 'pointerdown', 300);
    await pointer(middle, 'pointermove', 302);
    await pointer(middle, 'pointerup', 302);
    await click(middle, 302);
    expect(now()).toBe(10);
    expect(ranges()).toEqual(original);
    expect(undoDepth()).toBe(0);
    expect(useProject.getState().dirty).toBe(false);
  });

  it('the first and last section cannot move the pinned song endpoints', async () => {
    for (const i of [0, 2]) {
      await pointer(section(i), 'pointerdown', 300);
      await pointer(section(i), 'pointermove', 340);
      await pointer(section(i), 'pointerup', 340);
    }
    expect(ranges()).toEqual(original);
    expect(undoDepth()).toBe(0);
    expect(section(0).querySelector('[data-edge="start"]')).toBeNull();
    expect(section(2).querySelector('[data-edge="end"]')).toBeNull();
  });

  it.each([['right button', { button: 2 }], ['secondary pointer', { isPrimary: false }]] as const)('ignores a %s drag on bodies and edges', async (_label, init) => {
    for (const target of [section(1), edge(1, 'end')]) {
      await pointer(target, 'pointerdown', 300, init);
      await pointer(target, 'pointermove', 340, init);
      await pointer(target, 'pointerup', 340, init);
    }
    expect(ranges()).toEqual(original);
    expect(undoDepth()).toBe(0);
  });
});

describe('section gesture cancellation and snapping', () => {
  it.each([
    ['body', 'return'], ['body', 'cancel'], ['edge', 'return'], ['edge', 'cancel'],
  ] as const)('restores a loaded short neighbour exactly after a %s drag and %s', async (target, finish) => {
    await act(async () => {
      setSections(E.A!.sections.map((s, i) => ({ ...s, ...(i === 0 ? { end: 0.25 } : i === 1 ? { start: 0.25 } : {}) })));
    });
    const initial = ranges();
    const handle = target === 'body' ? section(1) : edge(1, 'start');
    await pointer(handle, 'pointerdown', 300);
    await pointer(handle, 'pointermove', 340);
    expect(ranges()).not.toEqual(initial);
    expect(undoDepth()).toBe(1);
    if (finish === 'return') {
      await pointer(handle, 'pointermove', 300);
      await pointer(handle, 'pointerup', 300);
    } else await pointer(handle, 'pointercancel', 340);
    expect(ranges()).toEqual(initial);
    expect(undoDepth()).toBe(0);
  });

  it('returning an off-grid section to the initial pointer position restores its exact range and existing redo', async () => {
    await act(async () => {
      setSections(E.A!.sections.map((s, i) => ({ ...s, start: i ? s.start + 0.13 : 0, end: i < 2 ? s.end + 0.13 : 30 })));
      renameSection(1, 'CHORUS');
      expect(undo()).toBe(true);
      usePrefs.setState({ tlSectionSnap: true });
    });
    const initial = ranges();
    const middle = section(1);
    await pointer(middle, 'pointerdown', 300);
    await pointer(middle, 'pointermove', 340);
    expect(ranges()).not.toEqual(initial);
    await pointer(middle, 'pointermove', 300);
    await pointer(middle, 'pointerup', 300);
    expect(ranges()).toEqual(initial);
    expect(undoDepth()).toBe(0);
    expect(redoDepth()).toBe(1);
    await act(async () => { expect(redo()).toBe(true); });
    expect(E.A!.sections[1].name).toBe('CHORUS');
  });

  it('a song switch under the held pointer cannot move the incoming song', async () => {
    const middle = section(1);
    await pointer(middle, 'pointerdown', 300);
    await pointer(middle, 'pointermove', 320);
    await act(async () => {
      useApp.getState().addSong({ id: 'other-sections', name: 'Other', dur: 30, bpm: 120, nEv: 0, source: '' });
      songDataFor('other-sections').analysis = analysis();
      setActiveSong('other-sections');
      refreshSections();
    });
    await pointer(section(1), 'pointermove', 340);
    await pointer(section(1), 'pointerup', 340);
    expect(ranges()).toEqual(original);
    expect(songDataFor(SONG).analysis!.sections.map(({ start, end }) => [start, end])).toEqual([[0, 11], [11, 21], [21, 30]]);
    expect(undoDepth()).toBe(1);
  });

  it('undo during a drag ends the gesture, so subsequent movement does not overwrite undo or consume redo', async () => {
    const middle = section(1);
    await pointer(middle, 'pointerdown', 300);
    await pointer(middle, 'pointermove', 340);
    await act(async () => { expect(undo()).toBe(true); });
    await pointer(middle, 'pointermove', 360);
    await pointer(middle, 'pointerup', 360);
    expect(ranges()).toEqual(original);
    expect(undoDepth()).toBe(0);
    expect(redoDepth()).toBe(1);
    await act(async () => { expect(redo()).toBe(true); });
    expect(ranges()).toEqual([[0, 12], [12, 22], [22, 30]]);
  });

  it.each(['pointercancel', 'Escape'])('%s restores the original range without leaving an undo entry', async (cancel) => {
    const middle = section(1);
    await pointer(middle, 'pointerdown', 300);
    await pointer(middle, 'pointermove', 340);
    if (cancel === 'pointercancel') await pointer(middle, cancel, 340);
    else await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
    expect(ranges()).toEqual(original);
    expect(undoDepth()).toBe(0);
  });

  it('snaps to local tempo-marker beats and Alt bypasses snapping', async () => {
    await act(async () => {
      E.A!.tempoMap = [{ start: 0, bpm: 120 }, { start: 10, bpm: 60, anchor: 10.1 }];
      usePrefs.setState({ tlSectionSnap: true });
    });
    const handle = edge(1, 'start');
    await pointer(handle, 'pointerdown', 200);
    await pointer(handle, 'pointermove', 214);
    expect(E.A!.sections[1].start).toBeCloseTo(11.1);
    await pointer(handle, 'pointermove', 214, { altKey: true });
    expect(E.A!.sections[1].start).toBeCloseTo(10.7);
    expect(E.A!.sections[0].end).toBeCloseTo(10.7);
    await pointer(handle, 'pointerup', 214, { altKey: true });
    expect(undoDepth()).toBe(1);
  });
});

describe('section editing in a clipped waveform view', () => {
  it.each(['body', 'edge'] as const)('keeps receiving captured pointer events after the %s moves outside the viewport', async (target) => {
    await act(async () => root.render(<SectionStrip viewStart={target === 'body' ? 0 : 5} viewEnd={target === 'body' ? 15 : 20} />));
    let captured: Element | null = null;
    vi.spyOn(HTMLElement.prototype, 'setPointerCapture').mockImplementation(function (this: HTMLElement) { captured = this; });
    const handle = target === 'body' ? section(1) : edge(1, 'start');
    await pointer(handle, 'pointerdown', 300);
    expect(captured).not.toBeNull();
    await pointer(captured!, 'pointermove', target === 'body' ? 600 : 60);
    expect(ranges()).not.toEqual(original);
    // The browser keeps dispatching to its capture target while the pointer is held.
    await pointer(captured!, 'pointermove', 300);
    await pointer(captured!, 'pointerup', 300);
    expect(ranges()).toEqual(original);
    expect(undoDepth()).toBe(0);
  });

  it('allows another visible section to resize after a view change hides an active rename field', async () => {
    await act(async () => root.render(<SectionStrip viewStart={0} viewEnd={15} />));
    await act(async () => { section(1).dispatchEvent(new MouseEvent('dblclick', { bubbles: true })); });
    expect(host.querySelector('input.tl-secedit')).not.toBeNull();
    await act(async () => root.render(<SectionStrip viewStart={20} viewEnd={30} />));
    expect(host.querySelector('input.tl-secedit')).toBeNull();
    const handle = edge(2, 'start');
    await pointer(handle, 'pointerdown', 300);
    await pointer(handle, 'pointermove', 360);
    await pointer(handle, 'pointerup', 360);
    expect(ranges()).toEqual([[0, 10], [10, 21], [21, 30]]);
    expect(undoDepth()).toBe(1);
  });
});
