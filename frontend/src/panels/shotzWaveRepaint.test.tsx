/**
 * The SHOTZ panel's waveform is TIMELINE's drawLane, which draws in Settings › LOOK › Waveform colour scheme and, under
 * SECTIONS, in the song's section colours [0.62.1]. The panel is no registered drawer — it paints on its own view
 * changes — so a scheme pick or a section edit while the song is paused must repaint it there and then.
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Analysis } from '@/engine/analysis';
import type { Song } from '@/store/app';

const drawn = vi.hoisted(() => ({ lanes: 0 }));
vi.mock('@/engine/draw', async (orig) => {
  const actual = await orig<typeof import('@/engine/draw')>();
  const ctx = new Proxy({}, { get: (_, k) => (k === 'measureText' ? () => ({ width: 10 }) : () => undefined), set: () => true });
  return {
    ...actual,
    cv: (c: HTMLCanvasElement | null) => (c ? { x: ctx, w: 400, h: 60 } : null),
    drawLane: () => { drawn.lanes += 1; },
    drawLyricsLane: () => undefined,
  };
});
vi.mock('@/engine/shotzPanelStore', async (orig) => {
  const actual = await orig<typeof import('@/engine/shotzPanelStore')>();
  return { ...actual, refreshShotz: async () => undefined };
});

import { ShotzPanel } from './ShotzPanel';
import { useApp } from '@/store/app';
import { E } from '@/engine/state';
import { bumpSections } from '@/engine/sections';
import { useSettings } from '@/settings/settings';

function analysis(): Analysis {
  const c = new Float32Array(900).fill(0.5);
  return { dur: 30, sr: 44100, bpm: 120, beatDur: 0.5, totalBeats: 60, beats: [], downbeats: [],
    C: { full: c, low: c, bass: c, mid: c, high: c, pitch: c, energy: c, brightness: c, vocal: c, density: c }, flux: c, wpk: c, pitchData: c,
    events: { KICK: [], SNARE: [], HAT: [] }, allEvents: [],
    sections: [{ start: 0, end: 15, name: 'Verse', e: 0.5, color: '#2dd4bf' }, { start: 15, end: 30, name: 'Drop', e: 0.9, color: '#ff4d8f' }],
    bassNotes: [] } as unknown as Analysis;
}

let host: HTMLDivElement;
let root: Root;
const was = { songs: useApp.getState().songs, activeSong: useApp.getState().activeSong, A: E.A, songId: E.songId, scheme: useSettings.getState().set.scheme };

beforeEach(async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  useApp.setState({ songs: [{ id: 'song-low-tide', name: 'Low Tide', dur: 30 } as unknown as Song], activeSong: 0 });
  E.songId = 'song-low-tide';
  E.A = analysis();
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => { root.render(<ShotzPanel />); });
});
afterEach(async () => {
  await act(async () => { root.unmount(); });
  host.remove();
  useApp.setState({ songs: was.songs, activeSong: was.activeSong });
  E.A = was.A; E.songId = was.songId;
  useSettings.getState().update('scheme', was.scheme);
  vi.unstubAllGlobals();
});

describe('the SHOTZ panel\'s waveform [0.62.1]', () => {
  it('repaints when Settings › LOOK › Waveform colour scheme changes, the song paused', async () => {
    const before = drawn.lanes;
    expect(before).toBeGreaterThan(0);
    await act(async () => { useSettings.getState().update('scheme', 'Heat'); });
    expect(drawn.lanes).toBeGreaterThan(before);
  });

  it('repaints when a section is added, moved or recoloured (SECTIONS), the song paused', async () => {
    await act(async () => { useSettings.getState().update('scheme', 'Sections'); });
    const before = drawn.lanes;
    await act(async () => { E.A!.sections[1].color = '#ffb020'; bumpSections(); });
    expect(drawn.lanes).toBeGreaterThan(before);
  });
});
