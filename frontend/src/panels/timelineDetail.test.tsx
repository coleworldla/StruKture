/** The detailed TIMELINE view keeps every edit on the time shown under the pointer. */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TimelinePanel } from './Timeline';
import type { Analysis } from '@/engine/analysis';
import { E, allSongData, setActiveSong, songDataFor } from '@/engine/state';
import { now, pause, play, scrubEnd, seekTo, setBuffer, useTransport } from '@/engine/clock';
import { clearHistory, undo, undoDepth } from '@/engine/notes';
import { useTempo } from '@/engine/tempo';
import { markDirty, redrawNow, registerDrawer, startTick } from '@/engine/tick';
import { LANES, laneH } from '@/engine/draw';
import * as timelineDrawing from '@/engine/draw';
import { useProject } from '@/engine/projectStore';
import { useApp } from '@/store/app';
import { usePrefs } from '@/persist/prefs';
import { setFileStore } from '@/persist/fs';
import { MemoryFileStore } from '@/persist/fsMemory';
import { useUiScale } from '@/shell/uiScale';

const SONG = 'timeline-detail';
const WIDTH = 800;
let host: HTMLDivElement;
let root: Root;
let stopTick: (() => void) | null = null;
let pendingFrame: FrameRequestCallback | null = null;
let wallMs = 1000;
const stage = () => host.querySelector<HTMLDivElement>('.tl-canvas')!;
const button = (name: string) => [...host.querySelectorAll('button')].find((el) => el.textContent?.trim() === name)!;
const view = () => {
  const el = stage();
  const start = Number(el.dataset.viewStart), end = Number(el.dataset.viewEnd);
  return { start, end, span: end - start };
};
const xAt = (t: number) => ((t - view().start) / view().span) * WIDTH;
const lane = (name: string) => [...host.querySelectorAll<HTMLDivElement>('.tl-lane')]
  .find((el) => el.querySelector('.tl-name')?.textContent === name)!;
const playheadX = () => Number.parseFloat(stage().querySelector<HTMLDivElement>('.playhead')!.style.transform.slice('translateX('.length));

async function range(label: string, value: number) {
  const input = host.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, String(value));
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

async function startFrames() {
  wallMs = 1000;
  vi.spyOn(performance, 'now').mockImplementation(() => wallMs);
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { pendingFrame = cb; return 1; });
  vi.stubGlobal('cancelAnimationFrame', () => { pendingFrame = null; });
  Object.defineProperty(stage(), 'clientWidth', { configurable: true, value: WIDTH });
  await act(async () => { stopTick = startTick(); });
}

async function frame(ms = 16) {
  await act(async () => {
    wallMs += ms;
    const callback = pendingFrame; pendingFrame = null; callback?.(wallMs);
  });
}

async function mouse(el: Element, type: string, x = 0, y = 0, init: MouseEventInit = {}) {
  await act(async () => {
    const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, ...init });
    Object.defineProperties(event, { pointerId: { value: 1 }, isPrimary: { value: true }, pointerType: { value: 'mouse' } });
    el.dispatchEvent(event);
  });
}

function analysis(): Analysis {
  const c = new Float32Array(3600).fill(0.5);
  return {
    dur: 120, sr: 44100, bpm: 120, beatDur: 0.5, totalBeats: 240,
    beats: Array.from({ length: 240 }, (_, i) => i / 2), downbeats: [0],
    tempoMap: [{ start: 0, bpm: 120 }, { start: 52, bpm: 90 }],
    C: { full: c, low: c, bass: c, mid: c, high: c, pitch: c, energy: c, brightness: c, vocal: c, density: c },
    flux: c, wpk: c, pitchData: c, events: { KICK: [], SNARE: [], HAT: [] }, allEvents: [], bassNotes: [],
    sections: [
      { start: 0, end: 48, name: 'INTRO', e: 0.5, color: '#ff8a3d' },
      { start: 48, end: 56, name: 'VERSE', e: 0.5, color: '#5b9bd5' },
      { start: 56, end: 120, name: 'OUTRO', e: 0.5, color: '#8fcf5a' },
    ],
  } as Analysis;
}

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, WIDTH, 20));
  const prototype = HTMLElement.prototype as unknown as Record<string, unknown>;
  if (!prototype.setPointerCapture) prototype.setPointerCapture = () => {};
  if (!prototype.releasePointerCapture) prototype.releasePointerCapture = () => {};
  if (!prototype.hasPointerCapture) prototype.hasPointerCapture = () => false;
  setFileStore(new MemoryFileStore());
  clearHistory(); allSongData().clear();
  useProject.setState({ path: '', name: '', dirty: false, started: false, loading: false });
  useApp.setState({ songs: [], activeSong: 0, laneHidden: {}, secMenu: null, cueCards: [], ready: true });
  useApp.getState().addSong({ id: SONG, name: 'Detailed timeline', dur: 120, bpm: 120, nEv: 0, source: '' });
  const data = songDataFor(SONG);
  data.analysis = analysis();
  data.cues = [{ id: 'visible-cue', t: 54, name: 'Chorus lights', dept: 'lighting', notes: '' }];
  setActiveSong(SONG); setBuffer(null);
  useTransport.setState({ playing: false, dur: 120, loopOn: false, loopA: null, loopB: null }); seekTo(50);
  useTempo.setState({ open: false, requestedTime: undefined });
  usePrefs.setState({ tlSectionSnap: false, timelineHeights: {} });
  useUiScale.setState({ pct: 100 });
  useProject.setState({ dirty: false });
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
  await act(async () => root.render(<TimelinePanel />));
});

afterEach(async () => {
  stopTick?.(); stopTick = null;
  registerDrawer('kf', null);
  pause(); scrubEnd();
  await act(async () => root.unmount());
  host.remove(); clearHistory(); vi.restoreAllMocks(); vi.unstubAllGlobals();
});

describe('detailed timeline coordinates', () => {
  it('DETAIL opens a 16-second view around the playhead, seeks the visible time, and FIT SONG restores the whole song', async () => {
    expect(view()).toEqual({ start: 0, end: 120, span: 120 });
    await mouse(button('DETAIL'), 'click');
    expect(view().span).toBeCloseTo(16);
    expect(view().start).toBeLessThan(50);
    expect(view().end).toBeGreaterThan(50);
    const t = view().start + view().span * 0.75;
    await mouse(stage(), 'pointerdown', WIDTH * 0.75, 100);
    expect(now()).toBeCloseTo(t);
    await act(async () => scrubEnd());
    await mouse(button('FIT SONG'), 'click');
    expect(view()).toEqual({ start: 0, end: 120, span: 120 });
    expect(useProject.getState().dirty).toBe(false);
    expect(undoDepth()).toBe(0);
  });

  it('keeps FIT SONG fitted when analysis corrects duration while preserving and clamping a detailed view', async () => {
    const changeDuration = async (duration: number) => {
      await act(async () => { E.A!.dur = duration; useTransport.setState({ dur: duration }); useApp.getState().bumpAnalysis(); });
    };
    expect(view()).toEqual({ start: 0, end: 120, span: 120 });
    await changeDuration(240);
    expect(view()).toEqual({ start: 0, end: 240, span: 240 });
    expect(E.tlVD).toBe(240);
    await mouse(button('DETAIL'), 'click');
    expect(view()).toEqual({ start: 42, end: 58, span: 16 });
    await changeDuration(300);
    expect(view()).toEqual({ start: 42, end: 58, span: 16 });
    await changeDuration(57);
    expect(view()).toEqual({ start: 41, end: 57, span: 16 });
    await mouse(button('FIT SONG'), 'click');
    expect(view()).toEqual({ start: 0, end: 57, span: 57 });
    await changeDuration(210);
    expect(view()).toEqual({ start: 0, end: 210, span: 210 });
    expect(useProject.getState().dirty).toBe(false);
    expect(undoDepth()).toBe(0);
  });

  it.each([100, 150])('BPM markers and cue flags use the same zoomed coordinates at %i percent UI scale', async (pct) => {
    await act(async () => useUiScale.setState({ pct }));
    await mouse(button('DETAIL'), 'click');
    await mouse(stage(), 'pointerdown', xAt(52), 8 * pct / 100);
    expect(useTempo.getState().requestedTime).toBe(52);
    expect(now()).toBe(50);
    await mouse(stage(), 'pointerdown', xAt(54), 26 * pct / 100);
    expect(E.cueSel).toBe('visible-cue');
    expect(useApp.getState().cueCards.map((c) => c.id)).toEqual(['visible-cue']);
    expect(now()).toBe(54);
    expect(useProject.getState().dirty).toBe(false);
  });

  it('double-clicking empty BPM and cue strips creates entries at visible time', async () => {
    await mouse(button('DETAIL'), 'click');
    await mouse(stage(), 'dblclick', xAt(51), 8);
    expect(useTempo.getState().requestedTime).toBeCloseTo(51);
    await mouse(stage(), 'dblclick', xAt(51), 26);
    expect(E.cues).toHaveLength(2);
    expect(E.cues.find((c) => c.id !== 'visible-cue')?.t).toBeCloseTo(51);
    expect(undoDepth()).toBe(1);
  });

  it('resizes a shared section edge by the detailed view scale and undoes it once', async () => {
    await mouse(button('DETAIL'), 'click');
    if (button('FOLLOW').getAttribute('aria-pressed') !== 'true') await mouse(button('FOLLOW'), 'click');
    const edge = host.querySelector('.tl-sec[data-section-index="1"] [data-edge="start"]')!;
    const x = xAt(48);
    await mouse(edge, 'pointerdown', x, 5);
    await mouse(edge, 'pointermove', x + WIDTH / 8, 5);
    await mouse(host.querySelector('.tl-secs')!, 'pointerup', x + WIDTH / 8, 5);
    expect(E.A!.sections.map(({ start, end }) => [start, end])).toEqual([[0, 50], [50, 56], [56, 120]]);
    expect(now()).toBe(50);
    expect(button('FOLLOW').getAttribute('aria-pressed')).toBe('false');
    expect(undoDepth()).toBe(1);
    await act(async () => { expect(undo()).toBe(true); });
    expect(E.A!.sections.map(({ start, end }) => [start, end])).toEqual([[0, 48], [48, 56], [56, 120]]);
  });

  it('holds the pressed section edge still before the drag threshold and resizes from that original time', async () => {
    await mouse(button('DETAIL'), 'click');
    await startFrames();
    await act(async () => play());
    await frame();
    const pressedView = view(), x = xAt(48);
    const edge = host.querySelector('.tl-sec[data-section-index="1"] [data-edge="start"]')!;
    await mouse(edge, 'pointerdown', x, 5);
    await frame(500);
    await mouse(edge, 'pointermove', x + 2, 5);
    await frame(100);
    expect(view()).toEqual(pressedView);
    expect(button('FOLLOW').getAttribute('aria-pressed')).toBe('true');
    expect(E.A!.sections[1].start).toBe(48);
    expect(undoDepth()).toBe(0);
    await mouse(edge, 'pointermove', x + WIDTH / 8, 5);
    expect(E.A!.sections.map(({ start, end }) => [start, end])).toEqual([[0, 50], [50, 56], [56, 120]]);
    expect(button('FOLLOW').getAttribute('aria-pressed')).toBe('false');
    await frame(1000);
    await mouse(host.querySelector('.tl-secs')!, 'pointerup', x + WIDTH / 8, 5);
    await frame(500);
    expect(view()).toEqual(pressedView);
    expect(undoDepth()).toBe(1);
  });

  it('a section click briefly holds the viewport, seeks on release, and resumes FOLLOW', async () => {
    await mouse(button('DETAIL'), 'click');
    await startFrames();
    await act(async () => play());
    await frame();
    const pressedView = view();
    const section = host.querySelector('.tl-sec[data-section-index="1"]')!;
    const x = xAt(52);
    await mouse(section, 'pointerdown', x, 5);
    await frame(500);
    expect(view()).toEqual(pressedView);
    await mouse(section, 'pointerup', x, 5);
    await mouse(section, 'click', x, 5);
    expect(now()).toBe(48);
    await frame();
    expect(button('FOLLOW').getAttribute('aria-pressed')).toBe('true');
    expect(view().start).toBeCloseTo(now() - 8);
    expect(playheadX()).toBeCloseTo(WIDTH / 2);
    const resumedStart = view().start;
    await frame(500);
    expect(view().start).toBeCloseTo(resumedStart + 0.5);
    expect(undoDepth()).toBe(0);
    expect(useProject.getState().dirty).toBe(false);
  });

  it.each(['double-click', 'F2'])('%s holds the view so a section rename remains visible during playback', async (method) => {
    await mouse(button('DETAIL'), 'click');
    await startFrames();
    await act(async () => play());
    await frame();
    const renameView = view();
    const section = host.querySelector('.tl-sec[data-section-index="1"]')!;
    if (method === 'double-click') await mouse(section.querySelector('.tl-secname')!, 'dblclick', xAt(52), 5);
    else await act(async () => { section.dispatchEvent(new KeyboardEvent('keydown', { key: 'F2', bubbles: true })); });
    expect(button('FOLLOW').getAttribute('aria-pressed')).toBe('false');
    await frame(16000);
    expect(view()).toEqual(renameView);
    expect(host.querySelector<HTMLInputElement>('.tl-secedit')?.value).toBe('VERSE');
    expect(undoDepth()).toBe(0);
    expect(useProject.getState().dirty).toBe(false);
  });

  it.each([true, false])('Ctrl-wheel zoom anchors the pointer without seeking and preserves FOLLOW=%s', async (follow) => {
    await mouse(button('DETAIL'), 'click');
    if (!follow) await mouse(button('FOLLOW'), 'click');
    const before = view(), fraction = 0.7;
    const pointedTime = before.start + before.span * fraction;
    await act(async () => {
      stage().dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, ctrlKey: true, deltaY: -120, clientX: WIDTH * fraction }));
    });
    expect(view().span).toBeLessThan(before.span);
    expect(view().start + view().span * fraction).toBeCloseTo(pointedTime);
    expect(button('FOLLOW').getAttribute('aria-pressed')).toBe(String(follow));
    expect(now()).toBe(50);
    expect(useProject.getState().dirty).toBe(false);
  });

  it.each([true, false])('the zoom slider and DETAIL preserve FOLLOW=%s', async (follow) => {
    if (!follow) await mouse(button('FOLLOW'), 'click');
    await range('Timeline zoom', 10);
    expect(view().span).toBe(12);
    expect(button('FOLLOW').getAttribute('aria-pressed')).toBe(String(follow));
    await mouse(button('DETAIL'), 'click');
    expect(view()).toEqual({ start: 42, end: 58, span: 16 });
    expect(button('FOLLOW').getAttribute('aria-pressed')).toBe(String(follow));
    expect(now()).toBe(50);
    expect(useProject.getState().dirty).toBe(false);
  });
});

describe('readable lanes without changing show data', () => {
  it.each([true, false])('FIT LINE reveals the lyric lane, restores the top when there is room, and preserves FOLLOW=%s', async (follow) => {
    if (!follow) await mouse(button('FOLLOW'), 'click');
    await act(async () => {
      songDataFor(SONG).lyrics = {
        v: 1, lang: 'en', engine: 'test', model: 'test', createdAt: '', source: { stem: 'vocals', path: '', sha256: '' },
        lines: [{ s: 48, e: 53, text: 'Hear every word', words: [{ w: 'Hear', s: 48, e: 49 }, { w: 'every', s: 49, e: 51 }, { w: 'word', s: 51, e: 53 }] }],
      };
      useApp.getState().bumpAnalysis();
    });
    const body = host.querySelector<HTMLDivElement>('.tl-body')!;
    Object.defineProperty(body, 'clientHeight', { configurable: true, value: 100 });
    await mouse(button('FIT LINE'), 'click');
    expect(view()).toEqual({ start: 47.5, end: 53.5, span: 6 });
    expect(body.scrollTop).toBeGreaterThan(0);
    expect(button('FOLLOW').getAttribute('aria-pressed')).toBe(String(follow));
    expect(now()).toBe(50);
    Object.defineProperty(body, 'clientHeight', { configurable: true, value: 1000 });
    await mouse(button('FIT LINE'), 'click');
    expect(body.scrollTop).toBe(0);
    expect(useProject.getState().dirty).toBe(false);
  });

  it('LYRICS FOCUS leaves waveform, lyrics and vocal lanes visible without changing lane collapse preferences', async () => {
    await act(async () => useApp.setState({ laneHidden: { KICK: true } }));
    await mouse(button('LYRICS FOCUS'), 'click');
    expect(button('LYRICS FOCUS').getAttribute('aria-pressed')).toBe('true');
    const names = [...host.querySelectorAll('.tl-lanes .tl-name')].map((el) => el.textContent)
      .filter((name) => LANES.some((ln) => ln.name === name));
    expect(names).toEqual(['WAVEFORM', 'LYRICS', 'VOCAL']);
    expect(useApp.getState().laneHidden).toEqual({ KICK: true });
    await mouse(button('LYRICS FOCUS'), 'click');
    expect(lane('KICK')).toBeDefined();
    expect(lane('KICK').style.height).toBe(`${laneH(LANES.find((ln) => ln.name === 'KICK')!, { KICK: true })}px`);
    expect(useProject.getState().dirty).toBe(false);
  });

  it('resizes the lyric lane, remembers its height, and restores its default on double-click', async () => {
    const resizer = host.querySelector('.tl-lane-resize[data-lane="LYRICS"]')!;
    const initial = Number.parseFloat(lane('LYRICS').style.height);
    await mouse(resizer, 'pointerdown', 50, 100);
    await mouse(resizer, 'pointermove', 50, 160);
    await mouse(resizer, 'pointerup', 50, 160);
    expect(Number.parseFloat(lane('LYRICS').style.height)).toBe(initial + 60);
    expect(usePrefs.getState().timelineHeights.LYRICS).toBe(initial + 60);
    expect(useProject.getState().dirty).toBe(false);
    expect(undoDepth()).toBe(0);
    await mouse(resizer, 'dblclick');
    expect(Number.parseFloat(lane('LYRICS').style.height)).toBe(initial);
  });

  it('pans the zoomed view with Shift-wheel without seeking and disengages FOLLOW', async () => {
    await mouse(button('DETAIL'), 'click');
    if (button('FOLLOW').getAttribute('aria-pressed') !== 'true') await mouse(button('FOLLOW'), 'click');
    const start = view().start;
    await act(async () => {
      stage().dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, shiftKey: true, deltaY: 160, clientX: WIDTH / 2 }));
    });
    expect(view().start).toBeGreaterThan(start);
    expect(button('FOLLOW').getAttribute('aria-pressed')).toBe('false');
    expect(now()).toBe(50);
    expect(useProject.getState().dirty).toBe(false);
  });

  it('FOLLOW centers the viewport during playback and leaves a manually panned view in place', async () => {
    await mouse(button('DETAIL'), 'click');
    const start = view().start;
    await act(async () => { seekTo(80); play(); redrawNow('tlFollow'); pause(); });
    expect(view().start).toBeGreaterThan(start);
    expect(view().start).toBeCloseTo(72);
    expect(view().end).toBeCloseTo(88);
    expect(E.tlVS).toBe(view().start);
    expect(E.tlVD).toBe(view().span);
    await act(async () => {
      stage().dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, shiftKey: true, deltaY: -100, clientX: WIDTH / 2 }));
    });
    const panned = view();
    await act(async () => { seekTo(110); play(); redrawNow('tlFollow'); pause(); });
    expect(view()).toEqual(panned);
    expect(useProject.getState().dirty).toBe(false);
  });

  it('moving the POSITION slider holds that range through later playback', async () => {
    await mouse(button('DETAIL'), 'click');
    await range('Timeline position', 20);
    expect(view()).toEqual({ start: 20, end: 36, span: 16 });
    expect(button('FOLLOW').getAttribute('aria-pressed')).toBe('false');
    await startFrames();
    await act(async () => play());
    await frame(500);
    expect(view()).toEqual({ start: 20, end: 36, span: 16 });
    expect(stage().querySelector<HTMLDivElement>('.playhead')!.style.display).toBe('none');
    expect(useProject.getState().dirty).toBe(false);
  });

  it.each(['Escape', 'pointercancel'])('%s cancels an Alt-drag pan without moving the transport', async (cancel) => {
    await mouse(button('DETAIL'), 'click');
    const before = view();
    await mouse(stage(), 'pointerdown', 400, 100, { altKey: true });
    await mouse(stage(), 'pointermove', 500, 100, { altKey: true });
    expect(view().start).toBeLessThan(before.start);
    if (cancel === 'Escape') await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
    else await mouse(stage(), 'pointercancel', 500, 100);
    expect(view()).toEqual(before);
    expect(now()).toBe(50);
    expect(undoDepth()).toBe(0);
    expect(useProject.getState().dirty).toBe(false);
  });

  it('cancelling a lane resize restores its previous height without persisting the preview', async () => {
    const resizer = host.querySelector('.tl-lane-resize[data-lane="LYRICS"]')!;
    const initial = lane('LYRICS').style.height;
    await mouse(resizer, 'pointerdown', 50, 100);
    await mouse(resizer, 'pointermove', 50, 160);
    expect(lane('LYRICS').style.height).not.toBe(initial);
    expect(usePrefs.getState().timelineHeights.LYRICS).toBeUndefined();
    await mouse(resizer, 'pointercancel', 50, 160);
    expect(lane('LYRICS').style.height).toBe(initial);
    expect(usePrefs.getState().timelineHeights.LYRICS).toBeUndefined();
    expect(useProject.getState().dirty).toBe(false);
  });

  it('FOLLOW scrolls on every playback frame with a centered tick and holds its range during paused seeks', async () => {
    await mouse(button('DETAIL'), 'click');
    await startFrames();
    const ph = stage().querySelector<HTMLDivElement>('.playhead')!;
    expect(ph.style.display).toBe('block');
    expect(ph.style.transform).toBe('translateX(400px)');
    await act(async () => play());
    for (let i = 0; i < 5; i++) {
      const previousStart = view().start;
      await frame(16);
      expect(view().start).toBeCloseTo(previousStart + 0.016);
      expect(view().start).toBeCloseTo(now() - 8);
      expect(view().span).toBe(16);
      expect(ph.style.display).toBe('block');
      expect(playheadX()).toBeCloseTo(WIDTH / 2);
    }
    await act(async () => pause());
    const pausedView = view(), pausedAt = now();
    await act(async () => seekTo(10));
    await frame();
    expect(view()).toEqual(pausedView);
    expect(button('FOLLOW').getAttribute('aria-pressed')).toBe('true');
    expect(ph.style.display).toBe('none');
    await act(async () => seekTo(pausedAt));
    await frame();
    expect(view()).toEqual(pausedView);
    expect(ph.style.display).toBe('block');
    expect(playheadX()).toBeCloseTo(WIDTH / 2);
  });

  it('FOLLOW clamps at both song edges and recovers immediately from a backward seek or loop wrap', async () => {
    await mouse(button('DETAIL'), 'click');
    await startFrames();
    await act(async () => { seekTo(2); play(); });
    await frame();
    expect(view()).toEqual({ start: 0, end: 16, span: 16 });
    expect(playheadX()).toBeCloseTo(now() / 16 * WIDTH);
    await act(async () => seekTo(118));
    await frame();
    expect(view()).toEqual({ start: 104, end: 120, span: 16 });
    expect(playheadX()).toBeCloseTo((now() - 104) / 16 * WIDTH);
    await act(async () => seekTo(50));
    await frame();
    expect(view().start).toBeCloseTo(now() - 8);
    expect(playheadX()).toBeCloseTo(WIDTH / 2);
    await act(async () => {
      useTransport.setState({ loopOn: true, loopA: 48, loopB: 52 });
      seekTo(51.99);
    });
    await frame(32);
    expect(now()).toBe(48);
    expect(view()).toEqual({ start: 40, end: 56, span: 16 });
    expect(playheadX()).toBeCloseTo(WIDTH / 2);
  });

  it('FOLLOW draws the timeline once per frame without repainting unrelated canvases', async () => {
    const unrelatedCanvas = vi.fn();
    const draw = vi.spyOn(timelineDrawing, 'drawTimeline');
    registerDrawer('kf', unrelatedCanvas);
    await mouse(button('DETAIL'), 'click');
    await startFrames();
    await act(async () => play());
    await frame();
    unrelatedCanvas.mockClear(); draw.mockClear();
    for (let i = 0; i < 4; i++) {
      await frame();
      expect(draw).toHaveBeenCalledTimes(i + 1);
      expect(unrelatedCanvas).not.toHaveBeenCalled();
    }
    // An independently requested full frame and FOLLOW still share one timeline draw.
    draw.mockClear();
    await act(async () => markDirty());
    await frame();
    expect(draw).toHaveBeenCalledTimes(1);
    expect(unrelatedCanvas).toHaveBeenCalledTimes(1);
  });

  it('dragging a lane divider repaints no unrelated canvas on preview or commit', async () => {
    const unrelatedCanvas = vi.fn();
    registerDrawer('kf', unrelatedCanvas);
    await startFrames();
    unrelatedCanvas.mockClear();
    const resizer = host.querySelector('.tl-lane-resize[data-lane="LYRICS"]')!;
    await mouse(resizer, 'pointerdown', 50, 100);
    await mouse(resizer, 'pointermove', 50, 130);
    await frame();
    expect(unrelatedCanvas).not.toHaveBeenCalled();
    await mouse(resizer, 'pointermove', 50, 160);
    await frame();
    expect(unrelatedCanvas).not.toHaveBeenCalled();
    await mouse(resizer, 'pointerup', 50, 160);
    await frame();
    expect(unrelatedCanvas).not.toHaveBeenCalled();
  });
});
