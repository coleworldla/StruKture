import { act, Profiler } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TempoEditor } from './TempoEditor';
import { allSongData, setActiveSong, songDataFor } from '@/engine/state';
import { useApp } from '@/store/app';
import { seekTo, useTransport } from '@/engine/clock';
import { applyTempoMap } from '@/engine/tempoMap';
import { waveColumns } from '@/engine/songWaveform';
import { useSettings } from '@/settings/settings';
import { setFileStore } from '@/persist/fs';
import { MemoryFileStore } from '@/persist/fsMemory';
import type { Analysis } from '@/engine/analysis';

/** Counts renders of every memo'd component by its function name — no instrumentation in the shipped code. */
const renders = new Map<string, number>();
vi.mock('react', async (importOriginal) => {
  const React = await importOriginal<typeof import('react')>();
  const memo = ((component: (props: object) => unknown, compare?: (a: object, b: object) => boolean) => {
    // The bundler renames `const X = memo(function X…)`'s inner function to X2; count under the source name.
    const name = component.name.replace(/\d+$/, '');
    const counted = (props: object) => { renders.set(name, (renders.get(name) ?? 0) + 1); return component(props); };
    return React.memo(counted as never, compare);
  }) as typeof React.memo;
  return { ...React, default: { ...React, memo }, memo };
});
vi.mock('@/engine/songWaveform', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/engine/songWaveform')>();
  return { ...original, waveColumns: vi.fn(original.waveColumns) };
});

const DUR = 400;
function analysis(): Analysis {
  const curve = new Float32Array(12000).fill(0.5);
  return { dur: DUR, sr: 44100, bpm: 120, beatDur: 0.5, totalBeats: 800, beats: Array.from({ length: 800 }, (_, i) => i / 2 + 0.1), downbeats: [0.1],
    C: { full: curve, low: curve, bass: curve, mid: curve, high: curve, pitch: curve, energy: curve, brightness: curve, vocal: curve, density: curve },
    flux: curve, wpk: curve, pitchData: curve, events: { KICK: [], SNARE: [], HAT: [] }, allEvents: [], sections: [{ start: 0, end: DUR, name: 'Song', e: 0.5, color: '#fff' }], bassNotes: [] };
}
let root: Root, host: HTMLDivElement, commits = 0;
const frames: FrameRequestCallback[] = [];
const count = (name: string) => renders.get(name) ?? 0;
const input = (label: string) => document.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!;
const button = (label: string) => [...document.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === label)!;
/** the waveforms drawn over the whole song: the overview's (the shared one every panel draws, engine/songWaveform.ts) */
const overviewWaves = () => vi.mocked(waveColumns).mock.calls.filter(([, , n, edge]) => Math.abs(edge(0)) < 1e-6 && Math.abs(edge(n) - DUR) < 1e-6).length;
const context = new Proxy({} as Record<string, unknown>, { get: (o, k) => o[String(k)] ?? (() => undefined), set: (o, k, v) => { o[String(k)] = v; return true; } });
async function change(label: string, value: string) {
  await act(async () => {
    const node = input(label);
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(node, value);
    node.dispatchEvent(new Event('input', { bubbles: true }));
  });
}
async function open() {
  await act(async () => root.render(<Profiler id="tempo" onRender={() => { commits++; }}><TempoEditor close={() => {}} /></Profiler>));
}

beforeEach(() => {
  vi.clearAllMocks(); renders.clear(); commits = 0; frames.length = 0;
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => frames.push(callback));
  vi.stubGlobal('cancelAnimationFrame', () => {});
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(context as never);
  vi.spyOn(HTMLCanvasElement.prototype, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, width: 800, height: 60, right: 800, bottom: 60, x: 0, y: 0, toJSON: () => ({}) });
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  setFileStore(new MemoryFileStore()); allSongData().clear(); useApp.setState({ songs: [], activeSong: 0 });
  const index = useApp.getState().addSong({ id: 'tempo-renders', name: 'Tempo renders', dur: DUR, bpm: 120, nEv: 0, source: '' });
  const song = useApp.getState().songs[index], A = analysis();
  songDataFor(song.id).analysis = A; setActiveSong(song.id);
  // 200 ranges two seconds apart, each Beat 1 at its start (so ALIGN START is a no-op).
  applyTempoMap(A, Array.from({ length: 200 }, (_, i) => ({ start: i * 2, bpm: 120 + (i % 7), anchor: i * 2 })));
  useTransport.setState({ playing: false, dur: DUR, loopA: null, loopB: null }); seekTo(0);
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('BPM editor render budget at 200 ranges', () => {
  it('mounts the song overview once, in its slot, in one commit', async () => {
    await open();
    expect(overviewWaves()).toBe(1); expect(commits).toBe(1);
    const slot = document.querySelector('.tempo-song-overview-slot')!;
    expect(slot.firstElementChild?.classList.contains('tempo-song-overview')).toBe(true);
    expect(slot.previousElementSibling?.classList.contains('tempo-intro')).toBe(true);
    expect(slot.nextElementSibling?.classList.contains('tempo-workspace')).toBe(true);
    expect(document.querySelectorAll('.tempo-song-overview')).toHaveLength(1);
  });

  it('opens in at most two commits (both before paint) when the overview plot has a real width, still one waveform', async () => {
    // jsdom lays nothing out (clientWidth 0), so the first test sees one commit; a browser's first layout-effect
    // measure adds one synchronous commit before paint — never the passive-effect re-render or the remount.
    Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, get() { return 800; } });
    try {
      await open();
      expect(commits).toBeLessThanOrEqual(2); expect(overviewWaves()).toBe(1);
      expect(document.querySelectorAll('.tempo-song-overview')).toHaveLength(1);
    } finally { delete (HTMLElement.prototype as { clientWidth?: number }).clientWidth; }
  });

  it('re-renders one draft row and only the edited marker label per view on a BPM keystroke', async () => {
    await open(); renders.clear();
    await change('Marker 1 BPM', '125');
    expect(count('MarkerRow')).toBe(1);
    expect(count('MarkerLabel')).toBeLessThanOrEqual(2); expect(count('MarkerLine')).toBe(0);
    expect(document.querySelectorAll('.tempo-marker-list [role="option"]')[0].getAttribute('aria-label')).toBe('Marker 1: 00:00.000, 125 BPM');
    expect(document.querySelectorAll('[aria-label="125 BPM marker at 0:00.000"]')).toHaveLength(2);
  });

  it('zooms the beat detail without re-rendering the overview waveform', async () => {
    await open();
    const plot = document.querySelector<HTMLDivElement>('.tempo-wave-view--detail')!;
    plot.getBoundingClientRect = () => ({ left: 0, top: 0, width: 1000, height: 300, right: 1000, bottom: 300, x: 0, y: 0, toJSON: () => ({}) });
    const box = document.querySelector<HTMLElement>('.tempo-wave-view--overview .tempo-detail-window')!, before = box.style.width;
    renders.clear(); const waves = overviewWaves();
    await act(async () => { plot.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: -40, clientX: 500 })); frames.splice(0).forEach((frame) => frame(16)); });
    expect(count('WaveView')).toBe(1); expect(count('DetailWindow')).toBe(1); expect(count('MarkerRow')).toBe(0);
    expect(overviewWaves()).toBe(waves);
    expect(document.querySelector('.tempo-wave-view--overview .tempo-detail-window')).toBe(box); expect(box.style.width).not.toBe(before);
  });

  it('both waveforms are drawn again when the colour scheme changes, and not for a BPM keystroke', async () => {
    await open(); vi.mocked(waveColumns).mockClear();
    await change('Marker 1 BPM', '125');
    expect(waveColumns).not.toHaveBeenCalled();
    await act(async () => useSettings.getState().update('scheme', 'Heat'));
    expect(waveColumns).toHaveBeenCalledTimes(2);
    expect(vi.mocked(waveColumns).mock.calls.map(([, paint]) => paint.name)).toEqual(['Heat', 'Heat']);
  });

  it('skips the overview entirely for a no-op ALIGN START, and still clears the error', async () => {
    await open(); await change('Marker 1 BPM', '301');
    await act(async () => button('APPLY GRID').click());
    expect(document.querySelector('[role="alert"]')?.textContent).toContain('BPM must be');
    await change('Marker 1 BPM', '120'); renders.clear(); commits = 0;
    await act(async () => button('ALIGN START').click());
    expect(count('TempoOverview')).toBe(0); expect(count('MarkerRow')).toBe(0);
    // The editor's own state-update render can't be skipped eagerly (setRows takes an updater), but it keeps the same
    // rows, so everything beneath it bails out: at most that one commit.
    expect(commits).toBeLessThanOrEqual(1);
    await change('Marker 1 BPM', '301'); await act(async () => button('APPLY GRID').click());
    renders.clear(); await act(async () => button('ALIGN START').click());
    expect(count('TempoOverview')).toBe(0); expect(document.querySelector('[role="alert"]')).toBeNull();
  });
});
