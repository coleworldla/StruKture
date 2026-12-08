import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TempoEditor } from './TempoEditor';
import { E, allSongData, setActiveSong, songDataFor } from '@/engine/state';
import { useApp } from '@/store/app';
import { seekTo, useTransport } from '@/engine/clock';
import { applyTempoMap } from '@/engine/tempoMap';
import type { TempoDetectionResult } from '@/engine/tempoDetection';
import { analyzeTempo } from '@/engine/tempoAnalysis';
import { setFileStore } from '@/persist/fs';
import { MemoryFileStore } from '@/persist/fsMemory';
import type { Analysis } from '@/engine/analysis';

vi.mock('@/engine/tempoAnalysis', () => ({ analyzeTempo: vi.fn() }));

const proposed: TempoDetectionResult = {
  markers: [{ start: 0, bpm: 138.4, anchor: 0.2, strength: 0.8 }, { start: 12, bpm: 154.2, anchor: 12.3, strength: 0.6 }],
  beats: [0.2, 0.633526, 12.3, 12.689105], warnings: ['Review the suggested beat phase.'],
};

function analysis(): Analysis {
  const curve = new Float32Array(900).fill(0.5);
  return {
    dur: 30, sr: 44100, bpm: 120, beatDur: 0.5, totalBeats: 60,
    beats: Array.from({ length: 60 }, (_, i) => i / 2 + 0.1), downbeats: [0.1, 2.1],
    C: { full: curve, low: curve, bass: curve, mid: curve, high: curve, pitch: curve, energy: curve, brightness: curve, vocal: curve, density: curve },
    flux: curve, wpk: curve, pitchData: curve, events: { KICK: [], SNARE: [], HAT: [] }, allEvents: [],
    sections: [{ start: 0, end: 30, name: 'Song', e: 0.5, color: '#fff' }], bassNotes: [],
  };
}

let root: Root;
let host: HTMLDivElement;
const close = vi.fn();
const draftRows = () => [...document.querySelectorAll<HTMLButtonElement>('.tempo-marker-list [role="option"]')];
async function selectMarker(index: number): Promise<void> { await act(async () => draftRows()[index - 1].click()); }
const input = (label: string) => {
  const node = document.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`);
  expect(node, `input: ${label}`).not.toBeNull();
  return node!;
};
const button = (label: string) => {
  const node = [...document.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === label);
  expect(node, `button: ${label}`).toBeDefined();
  return node!;
};
async function click(label: string): Promise<void> {
  await act(async () => button(label).click());
}
async function change(label: string, value: string): Promise<void> {
  await act(async () => {
    const node = input(label);
    // Use the native setter so React observes a real value change instead of
    // updating its internal value tracker through the patched element setter.
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(node, value);
    node.dispatchEvent(new Event('input', { bubbles: true }));
  });
}
async function render(initialTime?: number): Promise<void> {
  function Harness() {
    const [visible, setVisible] = useState(true);
    return visible ? <TempoEditor initialTime={initialTime} close={() => { close(); setVisible(false); }} /> : null;
  }
  await act(async () => root.render(<Harness />));
}
async function completeAnalysis(): Promise<void> {
  await act(async () => { await vi.advanceTimersByTimeAsync(25); });
}

beforeEach(() => {
  vi.useFakeTimers(); vi.clearAllMocks();
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  setFileStore(new MemoryFileStore());
  allSongData().clear(); useApp.setState({ songs: [], activeSong: 0 });
  const index = useApp.getState().addSong({ id: 'tempo-editor-test', name: 'Tempo editor test', dur: 30, bpm: 120, nEv: 0, source: '' });
  const song = useApp.getState().songs[index];
  songDataFor(song.id).analysis = analysis(); setActiveSong(song.id);
  useTransport.setState({ playing: false, dur: 30, loopA: null, loopB: null }); seekTo(0);
  vi.mocked(analyzeTempo).mockResolvedValue(proposed);
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove(); vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers();
});

describe('BPM marker editor workflow', () => {
  it('keeps automatic proposals and accepted draft rows isolated until Apply, then saves the edited anchor', async () => {
    const original = JSON.stringify(E.A);
    await render(); await click('AUTO DETECT CHANGES'); await completeAnalysis();
    expect(analyzeTempo).toHaveBeenCalledWith(E.A!.flux, 30, expect.objectContaining({ start: 0, end: 30, minBpm: 80, maxBpm: 180, auto: true }));
    expect(document.querySelectorAll('.tempo-suggestion')).toHaveLength(2);
    expect(button('APPLY GRID').disabled).toBe(true);
    expect(draftRows()).toHaveLength(1);
    expect(JSON.stringify(E.A)).toBe(original);
    await click('USE SELECTED MARKERS');
    expect(draftRows()).toHaveLength(2);
    await selectMarker(2);
    expect(input('Marker 2 BPM').value).toBe('154.2');
    expect(document.querySelector('.tempo-results')).toBeNull();
    expect(JSON.stringify(E.A)).toBe(original);
    await change('Marker 2 BPM', '145.7'); await change('Marker 2 beat 1 seconds', '12.456');
    expect(JSON.stringify(E.A)).toBe(original);
    await click('APPLY GRID');
    expect(E.A!.tempoMap).toEqual([{ start: 0, bpm: 138.4, anchor: 0.2 }, { start: 12, bpm: 145.7, anchor: 12.456 }]);
    expect(E.A!.beats.some((t) => Math.abs(t - 12.456) < 1e-6)).toBe(true);
    expect(songDataFor(E.songId!).tempoMap).toEqual(E.A!.tempoMap);
    expect(close).toHaveBeenCalledOnce(); expect(document.querySelector('[role="dialog"]')).toBeNull();
  });

  it('uses chronological range boundaries after moving a marker past another', async () => {
    applyTempoMap(E.A!, [{ start: 0, bpm: 120 }, { start: 10, bpm: 130 }, { start: 20, bpm: 140 }]);
    await render(); await selectMarker(2); await change('Marker 2 start seconds', '25');
    await click('SET IN/OUT');
    expect(input('Analysis In seconds').value).toBe('25');
    expect(input('Analysis Out seconds').value).toBe('30');
  });

  it('uses only checked proposals and Cancel discards an accepted draft', async () => {
    const original = JSON.stringify(E.A);
    await render(); await click('AUTO DETECT CHANGES'); await completeAnalysis();
    const checks = [...document.querySelectorAll<HTMLInputElement>('.tempo-suggestion input[type="checkbox"]')];
    await act(async () => checks[1].click());
    await click('USE SELECTED MARKERS');
    expect(draftRows()).toHaveLength(1); expect(input('Marker 1 BPM').value).toBe('138.4');
    await click('CANCEL');
    expect(JSON.stringify(E.A)).toBe(original);
    expect(close).toHaveBeenCalledOnce(); expect(document.querySelector('[role="dialog"]')).toBeNull();
  });

  it('stops running analysis, ignores its late result, and closes without changing the song', async () => {
    let finish!: (value: TempoDetectionResult) => void;
    vi.mocked(analyzeTempo).mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
    const original = JSON.stringify(E.A);
    await render(); await click('AUTO DETECT CHANGES'); await completeAnalysis();
    const signal = vi.mocked(analyzeTempo).mock.calls[0][2].signal!;
    expect(signal.aborted).toBe(false); expect(button('APPLY GRID').disabled).toBe(true);
    await click('STOP ANALYSIS');
    expect(signal.aborted).toBe(true); expect(button('APPLY GRID').disabled).toBe(false);
    await act(async () => finish(proposed));
    expect(document.querySelector('.tempo-results')).toBeNull(); expect(draftRows()).toHaveLength(1);
    expect(document.querySelector('[role="status"]')?.textContent).toContain('cancelled');
    await click('CANCEL');
    expect(JSON.stringify(E.A)).toBe(original);
  });

  it('aborts an in-flight scan when Cancel closes the editor', async () => {
    let finish!: (value: TempoDetectionResult) => void;
    vi.mocked(analyzeTempo).mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
    const original = JSON.stringify(E.A);
    await render(); await click('AUTO DETECT CHANGES'); await completeAnalysis();
    const signal = vi.mocked(analyzeTempo).mock.calls[0][2].signal!;
    await click('CANCEL'); expect(signal.aborted).toBe(true);
    await act(async () => finish(proposed));
    expect(JSON.stringify(E.A)).toBe(original); expect(document.querySelector('[role="dialog"]')).toBeNull();
  });

  it('rejects invalid BPM limits, short spans and invalid manual BPM without changing analysis', async () => {
    const original = JSON.stringify(E.A);
    await render(); await change('Estimate minimum BPM', '190'); await click('AUTO DETECT CHANGES');
    expect(document.querySelector('[role="alert"]')?.textContent).toContain('BPM limits');
    expect(analyzeTempo).not.toHaveBeenCalled();
    await change('Estimate minimum BPM', '80'); await change('Analysis Out seconds', '2'); await click('AUTO DETECT CHANGES');
    expect(document.querySelector('[role="alert"]')?.textContent).toContain('at least four seconds');
    expect(analyzeTempo).not.toHaveBeenCalled();
    await change('Marker 1 BPM', '301'); await click('APPLY GRID');
    expect(document.querySelector('[role="alert"]')?.textContent).toContain('BPM must be');
    expect(close).not.toHaveBeenCalled(); expect(JSON.stringify(E.A)).toBe(original);
  });

  it('selects an existing marker passed by the timeline instead of adding a duplicate', async () => {
    applyTempoMap(E.A!, [{ start: 0, bpm: 120, anchor: 0.1 }, { start: 12, bpm: 150, anchor: 12.2 }]);
    const original = JSON.stringify(E.A);
    await render(12);
    expect(draftRows()).toHaveLength(2); expect(draftRows()[1].classList.contains('selected')).toBe(true);
    expect(input('New marker start seconds').value).toBe('12');
    await click('+ ADD MARKER'); expect(draftRows()).toHaveLength(2);
    await click('CANCEL'); expect(JSON.stringify(E.A)).toBe(original);
  });

  it('opens a new timeline marker as a draft and applies its start, local BPM and anchor together', async () => {
    applyTempoMap(E.A!, [{ start: 0, bpm: 120, anchor: 0.1 }, { start: 12, bpm: 150, anchor: 12.2 }]);
    const original = JSON.stringify(E.A);
    await render(7.25);
    expect(draftRows()).toHaveLength(3); expect(draftRows()[1].classList.contains('selected')).toBe(true);
    expect(input('Marker 2 start seconds').value).toBe('7.25'); expect(input('Marker 2 BPM').value).toBe('120');
    expect(input('Marker 2 beat 1 seconds').value).toBe('7.25'); expect(JSON.stringify(E.A)).toBe(original);
    await change('Marker 2 BPM', '132.5'); await click('APPLY GRID');
    expect(E.A!.tempoMap).toEqual([{ start: 0, bpm: 120, anchor: 0.1 }, { start: 7.25, bpm: 132.5, anchor: 7.25 }, { start: 12, bpm: 150, anchor: 12.2 }]);
  });

  it('analyzes In/Out as one tempo suggestion and restores the existing grid after Out', async () => {
    vi.mocked(analyzeTempo).mockResolvedValue({ markers: [{ start: 5, bpm: 132.25, anchor: 5.2, strength: 0.8 }], beats: [5.2, 5.653686], warnings: [] });
    const original = JSON.stringify(E.A);
    await render(); await change('Analysis In seconds', '5'); await change('Analysis Out seconds', '15');
    await click('ANALYZE IN/OUT'); await completeAnalysis();
    expect(analyzeTempo).toHaveBeenCalledWith(E.A!.flux, 30, expect.objectContaining({ start: 5, end: 15, minBpm: 80, maxBpm: 180, auto: false }));
    expect(document.querySelectorAll('.tempo-suggestion')).toHaveLength(1);
    await click('USE SELECTED MARKERS'); expect(JSON.stringify(E.A)).toBe(original);
    expect(draftRows()).toHaveLength(3);
    await click('APPLY GRID');
    expect(E.A!.tempoMap?.map(({ start, bpm }) => ({ start, bpm }))).toEqual([{ start: 0, bpm: 120 }, { start: 5, bpm: 132.25 }, { start: 15, bpm: 120 }]);
    expect(E.A!.tempoMap![1].anchor).toBe(5.2);
  });

  it('keeps selected marker edits while navigating and preserves analysis bounds', async () => {
    applyTempoMap(E.A!, [{ start: 0, bpm: 120, anchor: 0.1 }, { start: 12, bpm: 150, anchor: 12.2 }]);
    await render(); await change('Analysis In seconds', '4'); await change('Analysis Out seconds', '22');
    await selectMarker(2); await change('Marker 2 BPM', '142'); await change('Marker 2 beat 1 seconds', '12.345');
    await selectMarker(1); expect(input('Marker 1 BPM').value).toBe('120');
    await selectMarker(2); expect(input('Marker 2 BPM').value).toBe('142'); expect(input('Marker 2 beat 1 seconds').value).toBe('12.345');
    expect(input('Analysis In seconds').value).toBe('4'); expect(input('Analysis Out seconds').value).toBe('22');
    expect(E.A!.tempoMap![1].bpm).toBe(150);
    expect(document.querySelectorAll('.tempo-selected-marker input')).toHaveLength(3);
  });

  it('selects a neighboring marker after deletion and protects the song-start marker', async () => {
    applyTempoMap(E.A!, [{ start: 0, bpm: 120 }, { start: 10, bpm: 130 }, { start: 20, bpm: 140 }]);
    await render(); expect(button('REMOVE').disabled).toBe(true);
    await selectMarker(2); await click('REMOVE');
    expect(draftRows()).toHaveLength(2); expect(draftRows()[1].getAttribute('aria-selected')).toBe('true');
    expect(input('Marker 2 start seconds').value).toBe('20');
    await click('APPLY GRID'); expect(E.A!.tempoMap?.map((r) => r.start)).toEqual([0, 20]);
  });

  it('navigates markers with arrow keys and retains full anchor precision without editing', async () => {
    applyTempoMap(E.A!, [{ start: 0, bpm: 120, anchor: 1 / 15 }, { start: 12, bpm: 150, anchor: 12.23456789 }]);
    await render(); await act(async () => {
      draftRows()[0].focus(); draftRows()[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    });
    expect(draftRows()[1].getAttribute('aria-selected')).toBe('true'); expect(document.activeElement).toBe(draftRows()[1]);
    expect(input('Marker 2 beat 1 seconds').value).toBe('12.235');
    await click('APPLY GRID'); expect(E.A!.tempoMap![0].anchor).toBe(1 / 15); expect(E.A!.tempoMap![1].anchor).toBe(12.23456789);
  });

  it.each([[7.2506, 7.251, 3], [11.9996, 12, 2]])('selects the requested marker when timeline time %s rounds or reuses a nearby marker', async (time, selectedStart, count) => {
    applyTempoMap(E.A!, [{ start: 0, bpm: 120 }, { start: 12, bpm: 150 }]);
    await render(time);
    expect(draftRows()).toHaveLength(count); expect(draftRows()[1].getAttribute('aria-selected')).toBe('true');
    expect(input('Marker 2 start seconds').value).toBe(String(selectedStart));
  });
});
