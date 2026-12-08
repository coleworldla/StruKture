import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { KeyframesPanel } from '@/panels/Keyframes';
import { usePrefs } from '@/persist/prefs';
import { useApp } from '@/store/app';
import { E, setActiveSong, songDataFor } from './state';
import type { Analysis } from './analysis';
import { applyTempoMap, beatToSeconds } from './tempoMap';
import { useTempo } from './tempo';
import { drawKf, kfB2x, kfGeom, kfHit, kfTempoViewport, kfUi } from './drawKf';
import { snapKeyBeat } from './keyframes';
import { useTransport } from './clock';

let root: Root | undefined;
let host: HTMLDivElement | undefined;
const rect = { left: 0, top: 0, width: 400, height: 216, right: 400, bottom: 216, x: 0, y: 0, toJSON: () => ({}) };
function visibility(values: Partial<{ tempo: boolean; grid: boolean; sections: boolean }>) {
  usePrefs.setState((s) => ({ editorVisibility: { ...s.editorVisibility, keyframes: { ...s.editorVisibility.keyframes, ...values } }, rev: s.rev + 1 }));
}
function mount() {
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host);
  act(() => { root!.render(<KeyframesPanel />); });
  return host.querySelector('canvas')!;
}
function fire(canvas: HTMLCanvasElement, type: string, x: number, y: number) {
  act(() => { canvas.dispatchEvent(new MouseEvent(type, { bubbles: true, clientX: x, clientY: y, button: 0 })); });
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.spyOn(HTMLCanvasElement.prototype, 'getBoundingClientRect').mockReturnValue(rect);
  const i = useApp.getState().addSong({ name: 'Keyframe BPM view', dur: 30, bpm: 120, nEv: 0, source: '' });
  const song = useApp.getState().songs[i]; const f = new Float32Array(900).fill(0.5);
  songDataFor(song.id).analysis = { dur: 30, sr: 44100, bpm: 120, beatDur: 0.5, totalBeats: 60, beats: [0], downbeats: [0],
    C: { full: f, low: f, bass: f, mid: f, high: f, pitch: f, energy: f, brightness: f, vocal: f, density: f },
    flux: f, wpk: f, pitchData: f, events: { KICK: [], SNARE: [], HAT: [] }, allEvents: [], bassNotes: [],
    sections: [{ start: 0, end: 30, name: 'Verse', color: '#abcdef', e: 0.5 }] } as Analysis;
  setActiveSong(song.id);
  E.kfTracks = [{ id: 'tempo-view-track', name: 'Level', addr: '', color: '#f00', smooth: true, keys: [] }];
  E.kfZoom = 1; E.kfOff = 0; kfUi.multi = new Set(); kfUi.keySel = null; kfUi.drag = null; kfUi.marquee = null;
  useApp.setState({ ready: true, kfSnap: true, kfSel: E.kfTracks[0].id, edMenu: null, kfMenu: null });
  useTransport.setState({ loopA: null, loopB: null });
  useTempo.setState({ open: false, requestedTime: undefined });
  visibility({ tempo: true, grid: true, sections: true });
  applyTempoMap(E.A!, [{ start: 0, bpm: 120, anchor: 0 }, { start: 10.2, bpm: 90, anchor: 10.2 }]);
});
afterEach(() => {
  if (root) act(() => { root!.unmount(); }); root = undefined; host?.remove(); host = undefined;
  vi.restoreAllMocks(); vi.unstubAllGlobals();
});

describe('keyframe BPM strip interaction', () => {
  it('reserves the visible strip and opens the clicked BPM marker', () => {
    const canvas = mount(); const g = kfGeom(canvas)!;
    expect(g.TY).toBe(38); expect(kfHit(200, 20, canvas)).toBeNull();
    fire(canvas, 'pointerdown', kfB2x(20.4, g), 10);
    expect(useTempo.getState().open).toBe(true); expect(useTempo.getState().requestedTime).toBe(10.2);
    expect(E.kfTracks[0].keys).toHaveLength(0); expect(kfUi.drag).toBeNull();
  });

  it('maps a blank strip double-click through current zoom and pan to audio seconds', () => {
    E.kfZoom = 2; E.kfOff = 20;
    const canvas = mount(); const g = kfGeom(canvas)!;
    expect(kfTempoViewport(g).fromBeat).toBe(20);
    fire(canvas, 'dblclick', kfB2x(40, g), 10);
    expect(useTempo.getState().requestedTime).toBeCloseTo(beatToSeconds(E.A!, 40));
    expect(E.kfTracks[0].keys).toHaveLength(0);
  });

  it('keeps snap, key editing and context menus working in the area of a hidden strip', () => {
    const canvas = mount(); act(() => { visibility({ tempo: false, grid: false }); });
    const g = kfGeom(canvas)!; expect(g.TY).toBe(16);
    const px = kfB2x(30, g);
    fire(canvas, 'dblclick', px, 20);
    expect(useTempo.getState().open).toBe(false); expect(E.kfTracks[0].keys).toHaveLength(1);
    expect(E.kfTracks[0].keys[0][0]).toBeCloseTo(snapKeyBeat(30));
    const keyX = kfB2x(E.kfTracks[0].keys[0][0], g);
    fire(canvas, 'pointerdown', keyX, 22); expect(kfUi.drag?.key).toBe(E.kfTracks[0].keys[0]);
    fire(canvas, 'pointerup', keyX, 22);
    fire(canvas, 'contextmenu', keyX, 22); expect(useApp.getState().kfMenu?.target).toBe('key');
  });
});

describe('keyframe visibility drawing', () => {
  it('hides only requested overlays and offsets the section and loop strip below BPM markers', () => {
    const fills: { color: string; top: number; height: number }[] = []; const strokeColors: string[] = []; const text: string[] = [];
    const props: Record<string, unknown> = {
      fillRect: (_x: number, top: number, _w: number, height: number) => fills.push({ color: String(props.fillStyle), top, height }),
      stroke: () => strokeColors.push(String(props.strokeStyle)),
      fillText: (value: string) => text.push(value), measureText: (value: string) => ({ width: value.length * 5 }),
    };
    const context = new Proxy(props, { get: (target, name) => target[String(name)] ?? (() => {}) });
    const canvas = { width: 400, height: 216, style: {}, getContext: () => context, getBoundingClientRect: () => rect } as unknown as HTMLCanvasElement;
    useTransport.setState({ loopA: 1, loopB: 5 }); drawKf(canvas, null);
    expect(fills.some((fill) => fill.color === '#abcdef30' && fill.top === 22 && fill.height === 14)).toBe(true);
    expect(fills.some((fill) => fill.color === '#ffffff08' && fill.top === 22 && fill.height === 194)).toBe(true);
    expect(strokeColors).toContain('#ffffff12');
    visibility({ grid: false, sections: false, tempo: false }); fills.length = 0; strokeColors.length = 0; text.length = 0;
    drawKf(canvas, null);
    expect(fills.some((fill) => fill.color.startsWith('#abcdef'))).toBe(false);
    expect(strokeColors).not.toContain('#ffffff12'); expect(strokeColors).not.toContain('#ffffff05');
    expect(text.some((value) => value.includes('BPM'))).toBe(false);
    expect(fills.some((fill) => fill.color === '#ffffff08' && fill.top === 0 && fill.height === 216)).toBe(true);
  });
});
