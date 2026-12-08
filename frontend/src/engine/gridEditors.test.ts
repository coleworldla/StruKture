import { beforeEach, describe, expect, it } from 'vitest';
import type { Analysis } from './analysis';
import { E, setActiveSong, songDataFor } from './state';
import { useApp } from '@/store/app';
import { usePrefs } from '@/persist/prefs';
import { applyTempoMap } from './tempoMap';
import { drawKf } from './drawKf';
import { drawSigNotes } from './drawNotes';

function canvasStrokes(width: number) {
  const strokes: { color: string; x: number; top: number; bottom: number }[] = [];
  let points: [number, number][] = [];
  const properties: Record<string, unknown> = {
    beginPath: () => { points = []; },
    moveTo: (x: number, y: number) => { points.push([x, y]); },
    lineTo: (x: number, y: number) => { points.push([x, y]); },
    measureText: () => ({ width: 0 }),
    stroke: () => {
      if (points.length === 2 && points[0][0] === points[1][0]) {
        strokes.push({ color: String(properties.strokeStyle), x: points[0][0], top: points[0][1], bottom: points[1][1] });
      }
    },
  };
  const context = new Proxy(properties, { get: (target, key) => target[String(key)] ?? (() => {}) });
  const canvas = { width, height: 200, style: {}, getContext: () => context,
    getBoundingClientRect: () => ({ width, height: 200 }) } as unknown as HTMLCanvasElement;
  return { canvas, strokes };
}

beforeEach(() => {
  const i = useApp.getState().addSong({ name: 'Anchored grid', dur: 20, bpm: 120, nEv: 0, source: '' });
  const song = useApp.getState().songs[i];
  const flat = new Float32Array(600).fill(0.5);
  songDataFor(song.id).analysis = {
    dur: 20, sr: 44100, bpm: 120, beatDur: 0.5, totalBeats: 40, beats: [0], downbeats: [0],
    C: { full: flat, low: flat, bass: flat, mid: flat, high: flat, pitch: flat, energy: flat, brightness: flat, vocal: flat, density: flat },
    flux: flat, wpk: flat, pitchData: flat, events: { KICK: [], SNARE: [], HAT: [] }, allEvents: [], sections: [], bassNotes: [],
  } as Analysis;
  setActiveSong(song.id);
  E.notes = []; E.kfTracks = []; E.snZoom = 1; E.snOff = 0; E.kfZoom = 1; E.kfOff = 0;
  useApp.setState({ kfSnap: true });
  usePrefs.setState({ snSnap: true, snGrid: 0.5 });
  applyTempoMap(E.A!, [{ start: 0, bpm: 120, anchor: 0 }, { start: 10.2, bpm: 120, anchor: 10.2 }]);
});

describe('tempo marker grids in beat-coordinate editors', () => {
  it('draws the signal-note downbeat, beats and half-beats from the local anchor', () => {
    // Grid starts at x=110 with 40 beats across 400px.
    const { canvas, strokes } = canvasStrokes(510);
    drawSigNotes(canvas, null);
    expect(strokes.some((s) => s.color === '#ffffff1c' && Math.abs(s.x - 314) < 1e-6)).toBe(true);
    expect(strokes.some((s) => s.color === '#ffffff08' && Math.abs(s.x - 324) < 1e-6)).toBe(true);
    expect(strokes.some((s) => s.color === '#ffffff06' && Math.abs(s.x - 319) < 1e-6)).toBe(true);
    expect(strokes.some((s) => s.color === '#ffffff08' && Math.abs(s.x - 320) < 1e-6)).toBe(false);
  });

  it('draws keyframe grid and half-beat snap guides at the same local positions', () => {
    const { canvas, strokes } = canvasStrokes(400);
    drawKf(canvas, null);
    expect(strokes.some((s) => s.color === '#ffffff12' && Math.abs(s.x - 204) < 1e-6)).toBe(true);
    expect(strokes.some((s) => s.color === '#ffffff05' && Math.abs(s.x - 214) < 1e-6)).toBe(true);
    expect(strokes.some((s) => s.color === '#ffffff03' && Math.abs(s.x - 209) < 1e-6)).toBe(true);
    expect(strokes.some((s) => s.color === '#ffffff05' && Math.abs(s.x - 210) < 1e-6)).toBe(false);
  });
});
