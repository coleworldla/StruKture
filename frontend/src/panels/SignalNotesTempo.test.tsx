import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SignalNotesPanel } from './SignalNotes';
import { E, allSongData, setActiveSong, songDataFor } from '@/engine/state';
import type { Analysis } from '@/engine/analysis';
import { useApp } from '@/store/app';
import { usePrefs } from '@/persist/prefs';
import { useTempo } from '@/engine/tempo';
import { applyTempoMap } from '@/engine/tempoMap';
import { drawSigNotes, snGeom, snTempoGeom } from '@/engine/drawNotes';
import { snSnap } from '@/engine/notes';
import { scrubEnd, useTransport } from '@/engine/clock';
import { useUiScale } from '@/shell/uiScale';
import { MemoryFileStore } from '@/persist/fsMemory';
import { setFileStore } from '@/persist/fs';

let host: HTMLDivElement;
let root: Root;
const canvas = () => host.querySelector('canvas')!;
const setVisibility = (patch: Partial<{ grid: boolean; tempo: boolean; sections: boolean }>) => usePrefs.setState((s) => ({
  editorVisibility: { ...s.editorVisibility, notes: { ...s.editorVisibility.notes, ...patch } }, rev: s.rev + 1,
}));
const pointer = async (type: string, x: number, y: number) => act(async () => {
  canvas().dispatchEvent(new MouseEvent(type, { bubbles: true, clientX: x, clientY: y, button: type === 'contextmenu' ? 2 : 0 }));
});

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.spyOn(HTMLCanvasElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 510, 200));
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  setFileStore(new MemoryFileStore());
  allSongData().clear(); useApp.setState({ songs: [], activeSong: 0, ntMenu: null, snSel: null });
  const i = useApp.getState().addSong({ id: 'notes-tempo-test', name: 'Tempo notes', dur: 20, bpm: 120, nEv: 0, source: '' });
  const song = useApp.getState().songs[i], curve = new Float32Array(600).fill(0.5);
  songDataFor(song.id).analysis = {
    dur: 20, sr: 44100, bpm: 120, beatDur: 0.5, totalBeats: 40, beats: [0], downbeats: [0],
    C: { full: curve, low: curve, bass: curve, mid: curve, high: curve, pitch: curve, energy: curve, brightness: curve, vocal: curve, density: curve },
    flux: curve, wpk: curve, pitchData: curve, events: { KICK: [], SNARE: [], HAT: [] }, allEvents: [],
    sections: [{ start: 0, end: 20, name: 'Section', e: 0.5, color: '#ff8a3d' }], bassNotes: [],
  } as Analysis;
  setActiveSong(song.id);
  E.notes = []; E.lanes = [{ name: 'Notes', color: '#ff4d8f' }]; E.snOff = 15; E.snZoom = 2;
  applyTempoMap(E.A!, [{ start: 0, bpm: 120, anchor: 0 }, { start: 10, bpm: 60, anchor: 10 }]);
  usePrefs.setState({ snSnap: true, snGrid: 0.5 }); setVisibility({ grid: true, tempo: true, sections: true });
  useTempo.setState({ open: false, requestedTime: undefined });
  useTransport.setState({ playing: false, dur: 20 }); useUiScale.setState({ pct: 100 });
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
  await act(async () => root.render(<SignalNotesPanel />));
});

afterEach(async () => {
  scrubEnd();
  await act(async () => root.unmount());
  host.remove(); vi.restoreAllMocks(); vi.unstubAllGlobals();
});

describe('Signal Notes BPM strip and visibility', () => {
  it('opens the original audio-time BPM marker from the zoomed beat-coordinate strip', async () => {
    // 15..30 visible beats; the 10-second marker is beat 20, one third across.
    await pointer('pointerdown', 110 + 400 / 3, 10);
    expect(useTempo.getState().requestedTime).toBe(10);
    expect(useTempo.getState().open).toBe(true);
    expect(E.notes).toHaveLength(0); expect(useApp.getState().snSel).toBeNull();
  });

  it('double-clicks blank BPM space at the correct audio time without creating a note', async () => {
    await pointer('dblclick', 110 + 400 * 11 / 15, 10);
    expect(useTempo.getState().requestedTime).toBeCloseTo(16);
    expect(E.notes).toHaveLength(0);
    await act(async () => useTempo.setState({ open: false, requestedTime: undefined }));
    await pointer('dblclick', 400, 30); // the ordinary ruler below the BPM strip
    expect(useTempo.getState().open).toBe(false); expect(E.notes).toHaveLength(0);
  });

  it('ignores note context menus throughout the header and reclaims the strip when hidden', async () => {
    await pointer('contextmenu', 250, 10); await pointer('contextmenu', 250, 30);
    expect(useApp.getState().ntMenu).toBeNull();
    expect(snGeom(canvas())?.RY).toBe(42);
    await act(async () => setVisibility({ tempo: false, grid: false }));
    expect(snGeom(canvas())?.RY).toBe(20);
    expect(snSnap(22.3)).toBe(22.5); // visibility does not disable snapping
    await pointer('dblclick', 250, 10);
    expect(useTempo.getState().open).toBe(false); expect(E.notes).toHaveLength(0);
    await pointer('contextmenu', 250, 30);
    expect(useApp.getState().ntMenu?.lane).toBe(0); // reclaimed space belongs to the note lane
  });

  it('keeps lane-label positioning aligned to the viewport canvas at 125% UI scale', async () => {
    await act(async () => useUiScale.setState({ pct: 125 }));
    const labels = host.querySelector<HTMLElement>('.sn-lanes')!;
    expect(parseFloat(labels.style.top) * 1.25).toBe(snGeom(canvas())!.RY);
    expect(snTempoGeom(snGeom(canvas())!)).toMatchObject({ left: 110, width: 400, top: 0, height: 200, fromBeat: 15, toBeat: 30 });
  });

  it('hides grid, BPM and section drawings independently', async () => {
    E.snOff = 0; E.snZoom = 1;
    const labels: string[] = [], strokes: string[] = [];
    const properties: Record<string, unknown> = {
      measureText: () => ({ width: 40 }),
      fillText: (value: string) => labels.push(value),
      stroke: () => strokes.push(String(properties.strokeStyle)),
    };
    const ctx = new Proxy(properties, { get: (target, key) => target[String(key)] ?? (() => {}) });
    vi.mocked(HTMLCanvasElement.prototype.getContext).mockReturnValue(ctx as unknown as CanvasRenderingContext2D);
    await act(async () => setVisibility({ grid: false }));
    drawSigNotes(canvas(), null);
    expect(strokes).not.toContain('#ffffff1c'); expect(strokes).not.toContain('#ffffff08');
    expect(labels).toContain('120 BPM'); expect(labels).toContain('Section');
    labels.length = 0; strokes.length = 0;
    await act(async () => setVisibility({ grid: true, tempo: false, sections: false }));
    drawSigNotes(canvas(), null);
    expect(strokes).toContain('#ffffff1c');
    expect(labels).not.toContain('120 BPM'); expect(labels).not.toContain('Section');
  });
});
