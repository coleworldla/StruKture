import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TempoOverview, type TempoOverviewProps } from './TempoOverview';
import type { Analysis } from '@/engine/analysis';
import type { TempoRange } from '@/engine/tempoMap';
import { now } from '@/engine/clock';
import { MIN_TEMPO_VIEW_SECONDS } from '@/engine/tempoViewport';

vi.mock('@/engine/clock', async (importOriginal) => ({ ...await importOriginal<typeof import('@/engine/clock')>(), now: vi.fn() }));
const rows: TempoRange[] = [{ start: 0, bpm: 120, anchor: .25 }, { start: 10, bpm: 60, anchor: 10.5 }, { start: 20, bpm: 180, anchor: 20.25 }];
function analysis(): Analysis {
  const curve = new Float32Array(1800).fill(.25);
  return { dur: 60, sr: 44100, bpm: 120, beatDur: .5, totalBeats: 120, beats: [.25, .75, 14.5, 15.5, 16.5, 17.5], downbeats: [.25],
    C: { full: curve, low: curve, bass: curve, mid: curve, high: curve, pitch: curve, energy: curve, brightness: curve, vocal: curve, density: curve },
    flux: curve, wpk: new Float32Array(1600).fill(.25), pitchData: curve, events: { KICK: [], SNARE: [], HAT: [] }, allEvents: [], sections: [], bassNotes: [] };
}
let root: Root, host: HTMLDivElement, A: Analysis;
let frames: Map<number, FrameRequestCallback>, frameId: number;
let resizeNotifications: ((width: number) => void)[];
const onSpan = vi.fn(), onSeek = vi.fn(), onMarker = vi.fn();
const rect = { left: 100, top: 20, width: 1000, height: 300, right: 1100, bottom: 320, x: 100, y: 20, toJSON: () => ({}) };
const plot = () => host.querySelector<HTMLDivElement>('.tempo-wave-view--detail')!;
const position = () => host.querySelector<HTMLInputElement>('input[aria-label="Beat grid view position"]')!;
const view = () => ({ start: Number(position().value), span: A.dur - Number(position().max) });
const findButton = (label: string) => {
  const button = [...host.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.getAttribute('aria-label') === label || b.textContent === label);
  expect(button, `button: ${label}`).toBeDefined(); return button!;
};
async function flushFrames() { await act(async () => { const pending = [...frames.values()]; frames.clear(); pending.forEach((callback) => callback(16)); }); }
async function click(label: string) { await act(async () => findButton(label).click()); await flushFrames(); }
async function render(patch: Partial<TempoOverviewProps> = {}) {
  await act(async () => root.render(<TempoOverview analysis={A} start={5} end={25} rows={rows} beats={A.beats}
    onSpan={onSpan} onSeek={onSeek} onMarker={onMarker} disabled={false} {...patch} />));
  for (const node of document.querySelectorAll<HTMLDivElement>('.tempo-wave-view')) { node.getBoundingClientRect = vi.fn(() => rect); node.setPointerCapture = vi.fn(); }
  await flushFrames();
}
async function wheel(deltaY: number, fraction = .5, options: { deltaX?: number; shiftKey?: boolean; deltaMode?: number } = {}, flush = true) {
  const event = new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY, clientX: rect.left + rect.width * fraction, ...options });
  await act(async () => plot().dispatchEvent(event)); expect(event.defaultPrevented).toBe(true);
  if (flush) await flushFrames();
}
async function pointer(type: string, fraction: number, altKey = false, target = plot()) {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, clientX: rect.left + rect.width * fraction, clientY: rect.top + 70, altKey });
  Object.defineProperty(event, 'pointerId', { value: 1 });
  await act(async () => target.dispatchEvent(event)); await flushFrames();
}
beforeEach(() => {
  vi.useFakeTimers(); vi.clearAllMocks(); vi.mocked(now).mockReturnValue(15); frames = new Map(); frameId = 0;
  vi.stubGlobal('requestAnimationFrame', vi.fn((callback: FrameRequestCallback) => { frames.set(++frameId, callback); return frameId; }));
  vi.stubGlobal('cancelAnimationFrame', vi.fn((id: number) => frames.delete(id)));
  resizeNotifications = [];
  vi.stubGlobal('ResizeObserver', class {
    constructor(private readonly callback: ResizeObserverCallback) {}
    observe(target: Element) {
      const notify = (width: number) => this.callback([{ target, contentRect: { ...rect, width } } as ResizeObserverEntry], this as unknown as ResizeObserver);
      resizeNotifications.push(notify); notify(rect.width);
    }
    unobserve() {} disconnect() {}
  });
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  A = analysis(); host = document.createElement('div'); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); vi.useRealTimers(); });

describe('BPM song overview and beat detail', () => {
  it('opens at four local beats, preserving analysis, In/Out and transport', async () => {
    const original = JSON.stringify({ A, rows }); await render();
    expect(view()).toEqual({ start: 14, span: 4 });
    expect(plot().querySelectorAll('.tempo-beat-tick.is-beat')).toHaveLength(4);
    expect(host.querySelector('.tempo-song-overview')).not.toBeNull();
    vi.mocked(now).mockReturnValue(25); await click('4 BEATS');
    expect(view().start).toBeCloseTo(24 + 2 / 3); expect(view().span).toBeCloseTo(4 / 3);
    expect(onSpan).not.toHaveBeenCalled(); expect(onSeek).not.toHaveBeenCalled(); expect(JSON.stringify({ A, rows })).toBe(original);
  });

  it('coalesces a burst of proportional wheel events and one rectangle read into one frame while preserving cursor time', async () => {
    await render(); const before = view(); vi.mocked(requestAnimationFrame).mockClear();
    await wheel(-20, .25, {}, false); await wheel(-20, .25, {}, false); await wheel(-20, .25, {}, false);
    expect(view()).toEqual(before); expect(requestAnimationFrame).toHaveBeenCalledTimes(1);
    expect(plot().getBoundingClientRect).toHaveBeenCalledTimes(1);
    await flushFrames(); expect(view().span).toBeCloseTo(4 / Math.exp(.15), 9);
    expect(view().start + view().span * .25).toBeCloseTo(15, 9);
    await click('Zoom in beat grid'); expect(view().span).toBeCloseTo(2 / Math.exp(.15), 9);
    expect(view().start + view().span * .25).toBeCloseTo(15, 9);
  });

  it('pans using a cached gesture rectangle and keeps song boundaries without accidental seeks', async () => {
    await render(); await pointer('pointerdown', .5, true); await pointer('pointermove', .75, true);
    expect(plot().getBoundingClientRect).toHaveBeenCalledTimes(1);
    await pointer('pointerup', .75, true); expect(view()).toEqual({ start: 13, span: 4 });
    await wheel(500, .5, { shiftKey: true }); expect(view()).toEqual({ start: 15, span: 4 });
    await click('Pan beat grid right'); expect(view()).toEqual({ start: 17, span: 4 });
    await wheel(0, .5, { deltaX: -100000 }); expect(view()).toEqual({ start: 0, span: 4 });
    expect(findButton('Pan beat grid left').disabled).toBe(true);
    await wheel(100000, .5, { shiftKey: true }); expect(view()).toEqual({ start: 56, span: 4 });
    expect(findButton('Pan beat grid right').disabled).toBe(true);
    expect(onSpan).not.toHaveBeenCalled(); expect(onSeek).not.toHaveBeenCalled();
  });

  it('provides live In/Out drag feedback and precise click seeking, while cancel clears the draft span', async () => {
    await render(); await pointer('pointerdown', .25); await pointer('pointermove', .75);
    expect(plot().querySelector('.tempo-wave-selection.is-dragging')).not.toBeNull();
    await pointer('pointerup', .75); expect(onSpan).toHaveBeenCalledExactlyOnceWith(15, 17);
    expect(plot().querySelector('.is-dragging')).toBeNull();
    await pointer('pointerdown', .5); await pointer('pointerup', .5); expect(onSeek).toHaveBeenCalledExactlyOnceWith(16);
    await pointer('pointerdown', .25); await pointer('pointermove', .75); await pointer('pointercancel', .75); await pointer('pointerup', .75);
    expect(onSpan).toHaveBeenCalledTimes(1); expect(onSeek).toHaveBeenCalledTimes(1);
  });

  it('moves the detail window from the full-song overview without changing In/Out or seeking', async () => {
    await render(); const overview = host.querySelector<HTMLDivElement>('.tempo-wave-view--overview')!;
    await pointer('pointerdown', .5, false, overview); await pointer('pointerup', .5, false, overview);
    expect(view()).toEqual({ start: 28, span: 4 });
    expect(onSpan).not.toHaveBeenCalled(); expect(onSeek).not.toHaveBeenCalled();
    expect(overview.querySelector<HTMLElement>('.tempo-detail-window')!.style.left).toBe(`${28 / 60 * 100}%`);
  });

  it('portals the overview and refocuses a repeatedly selected marker without changing analysis bounds', async () => {
    const slot = document.createElement('div'); document.body.append(slot);
    await render({ overviewSlot: slot, focusRequest: { time: 10, serial: 1 } });
    expect(slot.querySelector('.tempo-song-overview')).not.toBeNull(); expect(host.querySelector('.tempo-song-overview')).toBeNull();
    expect(view()).toEqual({ start: 10, span: 4 }); await click('Zoom in beat grid'); expect(view().span).toBe(2);
    await render({ overviewSlot: slot, focusRequest: { time: 10, serial: 2 } }); expect(view()).toEqual({ start: 10, span: 4 });
    const marker = slot.querySelector<HTMLButtonElement>('[aria-label="180 BPM marker at 0:20.000"]')!;
    await act(async () => marker.click()); await flushFrames();
    expect(onMarker).toHaveBeenCalledExactlyOnceWith(20); expect(view().start).toBe(20); expect(view().span).toBeCloseTo(4 / 3);
    expect(onSpan).not.toHaveBeenCalled(); slot.remove();
  });

  it('hides grid and BPM markers independently while keeping waveform, range and navigation intact', async () => {
    await render(); const initial = view();
    expect(plot().querySelectorAll('.tempo-beat-tick').length).toBeGreaterThan(0);
    await act(async () => host.querySelector<HTMLInputElement>('[aria-label="Show beat grid"]')!.click());
    expect(plot().querySelector('.tempo-beat-tick')).toBeNull(); expect(host.querySelector('.tempo-preview-marker')).not.toBeNull();
    await act(async () => host.querySelector<HTMLInputElement>('[aria-label="Show BPM markers"]')!.click());
    expect(host.querySelector('.tempo-preview-marker')).toBeNull(); expect(host.querySelector('.tempo-marker-line')).toBeNull();
    expect(plot().querySelector('.tempo-waveform')).not.toBeNull(); expect(host.querySelector('.tempo-range-line')).not.toBeNull(); expect(view()).toEqual(initial);
  });

  it('fits tiny ranges and schedules no extra renders for capped zoom or pan', async () => {
    await render({ start: 15, end: 15.001 }); await click('FIT RANGE');
    expect(view().span).toBeCloseTo(MIN_TEMPO_VIEW_SECONDS); expect(findButton('Zoom in beat grid').disabled).toBe(true);
    vi.mocked(requestAnimationFrame).mockClear(); await wheel(-100); await wheel(-100);
    expect(requestAnimationFrame).not.toHaveBeenCalled();
    await click('WHOLE VIEW'); vi.mocked(requestAnimationFrame).mockClear(); await wheel(100); await wheel(100, .5, { shiftKey: true });
    expect(requestAnimationFrame).not.toHaveBeenCalled(); expect(view()).toEqual({ start: 0, span: 60 }); expect(onSpan).not.toHaveBeenCalled();
  });

  it('keeps beat and marker labels out of SVG transforms and preserves proportional placement when resized', async () => {
    await render(); const before = plot().querySelector<HTMLElement>('.tempo-beat-tick.is-beat')!.style.left;
    await act(async () => resizeNotifications.forEach((notify) => notify(400)));
    expect(plot().querySelector<HTMLElement>('.tempo-beat-tick.is-beat')!.style.left).toBe(before);
    expect(host.querySelector('svg text')).toBeNull(); expect(plot().querySelector('.tempo-beat-tick span')?.textContent).toBe('1');
    expect(host.querySelector('.tempo-preview-marker')?.tagName).toBe('BUTTON'); expect(view()).toEqual({ start: 14, span: 4 });
  });

  it('refreshes decoded audio detail and disables analysis selection without blocking view navigation', async () => {
    const samples = new Float32Array(60000), alternate = new Float32Array(60000); samples[15000] = 1; alternate[15000] = -1;
    const source = (data: Float32Array) => ({ sampleRate: 1000, getChannelData: () => data } as unknown as AudioBuffer);
    let tallest = 0;                                              // how far the waveform reaches above its middle (50)
    const x: Record<string, unknown> = { fillRect: (_x: number, y: number) => { tallest = Math.max(tallest, 50 - y); } };
    const drawn = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(new Proxy(x, { get: (o, k) => o[String(k)] ?? (() => undefined) }) as never);
    const size = vi.spyOn(HTMLCanvasElement.prototype, 'getBoundingClientRect').mockReturnValue({ ...rect, height: 100 } as DOMRect);
    await render(); expect(host.querySelector('.tempo-wave-resolution')?.textContent).toContain('reload audio');
    tallest = 0; await render({ buffer: source(samples), disabled: true }); expect(tallest).toBeCloseTo(49, 0);
    tallest = 0; await render({ buffer: source(alternate), disabled: true }); expect(tallest).toBeLessThan(1);   // its hit points down
    drawn.mockRestore(); size.mockRestore();
    await pointer('pointerdown', .25); await pointer('pointerup', .75); expect(onSpan).not.toHaveBeenCalled(); expect(onSeek).not.toHaveBeenCalled();
    await wheel(-100); expect(view().span).toBeLessThan(4); expect(findButton('FIT RANGE').disabled).toBe(true);
  });

  it('ignores a collapsed plot and cancels queued frames on unmount', async () => {
    await render(); plot().getBoundingClientRect = () => ({ ...rect, width: 0 });
    await pointer('pointerdown', .25); await pointer('pointerup', .75); expect(onSpan).not.toHaveBeenCalled(); expect(onSeek).not.toHaveBeenCalled();
    plot().getBoundingClientRect = () => rect; await wheel(-100, .5, {}, false); expect(frames.size).toBe(1);
    await act(async () => root.unmount()); expect(frames.size).toBe(0);
  });

  it('reads BPM at the visible playhead across a transition without moving the detail view', async () => {
    vi.mocked(now).mockReturnValue(10); await render();
    expect(view().start).toBe(9.5);
    expect(host.querySelector('.tempo-detail-bpm')?.textContent).toBe('60 BPM');
    vi.mocked(now).mockReturnValue(9.75);
    await act(async () => { vi.advanceTimersByTime(40); });
    expect(host.querySelector('.tempo-detail-bpm')?.textContent).toBe('120 BPM');
    expect(view().start).toBe(9.5);
  });
});
