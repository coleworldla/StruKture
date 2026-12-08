import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Analysis } from './analysis';
import { E, allSongData, setActiveSong, songDataFor } from './state';
import { useApp } from '@/store/app';
import { usePrefs } from '@/persist/prefs';
import { applyTempoMap, beatToSeconds, secondsToBeat } from './tempoMap';
import { b2x, drawSigNotes, setNotesCanvas, snClamp, snGeom, snSetZoom, x2b } from './drawNotes';
import { drawKf, kfB2x, kfClamp, kfGeom, kfSetZoom, kfX2b, setKfCanvas } from './drawKf';
import { maxEditorZoom } from './editorZoom';

function recordingCanvas(width: number) {
  const strokes: { x: number; alpha: number }[] = [];
  let points: number[][] = [];
  const properties: Record<string, unknown> = {
    beginPath: () => { points = []; },
    moveTo: (x: number, y: number) => points.push([x, y]),
    lineTo: (x: number, y: number) => points.push([x, y]),
    measureText: () => ({ width: 0 }),
    stroke: () => {
      if (points.length === 2 && points[0][0] === points[1][0]) {
        const color = String(properties.strokeStyle);
        if (/^#ffffff[0-9a-f]{2}$/.test(color)) strokes.push({ x: points[0][0], alpha: parseInt(color.slice(-2), 16) });
      }
    },
  };
  const context = new Proxy(properties, { get: (target, key) => target[String(key)] ?? (() => {}) });
  const canvas = { width, height: 200, style: {}, getContext: () => context, getBoundingClientRect: () => ({ width, height: 200 }) } as unknown as HTMLCanvasElement;
  return { canvas, strokes };
}

const notes = recordingCanvas(510), keys = recordingCanvas(400);
const editors = [
  { name: 'Signal Notes', left: 110, right: 510, set: snSetZoom, clamp: snClamp,
    view: () => ({ zoom: E.snZoom, offset: E.snOff }), reset: (zoom: number, offset: number) => { E.snZoom = zoom; E.snOff = offset; },
    toX: (beat: number) => b2x(beat, snGeom(notes.canvas)!), toBeat: (x: number) => x2b(x, snGeom(notes.canvas)!),
    draw: () => drawSigNotes(notes.canvas, null), strokes: notes.strokes },
  { name: 'Keyframes', left: 0, right: 400, set: kfSetZoom, clamp: kfClamp,
    view: () => ({ zoom: E.kfZoom, offset: E.kfOff }), reset: (zoom: number, offset: number) => { E.kfZoom = zoom; E.kfOff = offset; },
    toX: (beat: number) => kfB2x(beat, kfGeom(keys.canvas)!), toBeat: (x: number) => kfX2b(x, kfGeom(keys.canvas)!),
    draw: () => drawKf(keys.canvas, null), strokes: keys.strokes },
];

beforeEach(() => {
  allSongData().clear(); useApp.setState({ songs: [], activeSong: 0, kfSnap: true });
  const i = useApp.getState().addSong({ id: 'zoom-test', name: 'Tempo zoom', dur: 64, bpm: 120, nEv: 0, source: '' });
  const song = useApp.getState().songs[i], curve = new Float32Array(1920).fill(0.5);
  songDataFor(song.id).analysis = {
    dur: 64, sr: 44100, bpm: 120, beatDur: 0.5, totalBeats: 128, beats: [0], downbeats: [0],
    C: { full: curve, low: curve, bass: curve, mid: curve, high: curve, pitch: curve, energy: curve, brightness: curve, vocal: curve, density: curve },
    flux: curve, wpk: curve, pitchData: curve, events: { KICK: [], SNARE: [], HAT: [] }, allEvents: [], sections: [], bassNotes: [],
  } as Analysis;
  setActiveSong(song.id); E.notes = []; E.kfTracks = []; E.lanes = [{ name: 'Notes', color: '#ff4d8f' }];
  applyTempoMap(E.A!, [{ start: 0, bpm: 120, anchor: 0 }, { start: 24, bpm: 90, anchor: 24.2 }]);
  usePrefs.setState((s) => ({ snSnap: true, snGrid: 0.5, editorVisibility: {
    ...s.editorVisibility, notes: { grid: true, tempo: true, sections: false }, keyframes: { grid: true, tempo: true, sections: false },
  } }));
  setNotesCanvas(notes.canvas); setKfCanvas(keys.canvas);
  for (const editor of editors) { editor.reset(6, 48); editor.strokes.length = 0; }
});

afterEach(() => { setNotesCanvas(null); setKfCanvas(null); });

describe.each(editors)('$name detailed zoom', (editor) => {
  it('keeps audio time under the cursor fixed across a tempo change at high zoom', () => {
    const beat = secondsToBeat(E.A!, 31.7);
    const cursor = editor.toX(beat);
    editor.set(256, beat, cursor);
    expect(editor.view().zoom).toBe(256);
    expect(editor.toX(beat)).toBeCloseTo(cursor, 8);
    expect(beatToSeconds(E.A!, editor.toBeat(cursor))).toBeCloseTo(31.7, 9);
    editor.set(128, beat, cursor);
    expect(editor.toX(beat)).toBeCloseTo(cursor, 8);
  });

  it('reaches a quarter-beat viewport and clamps both song edges and Fit', () => {
    editor.set(1e8, 0, editor.left);
    expect(editor.view()).toEqual({ zoom: 432, offset: 0 });
    expect(editor.toBeat(editor.right) - editor.toBeat(editor.left)).toBeCloseTo(0.25, 9);
    editor.set(1e8, E.A!.totalBeats, editor.right);
    expect(editor.view().offset).toBeCloseTo(107.75);
    expect(editor.toBeat(editor.right)).toBe(108);
    editor.reset(432, -10); editor.clamp(); expect(editor.view().offset).toBe(0);
    editor.reset(432, 1e9); editor.clamp(); expect(editor.view().offset).toBeCloseTo(107.75);
    editor.set(0.2); expect(editor.view()).toEqual({ zoom: 1, offset: 0 });
  });

  it('keeps the current viewport center for unanchored zoom buttons', () => {
    const centerX = (editor.left + editor.right) / 2, centerBeat = editor.toBeat(centerX);
    editor.set(12);
    expect(editor.toBeat(centerX)).toBeCloseTo(centerBeat, 10);
    editor.set(6);
    expect(editor.view().offset).toBeCloseTo(48, 10);
  });

  it('ignores nonfinite requests and recovers corrupted zoom and offsets', () => {
    for (const requested of [NaN, Infinity, -Infinity]) {
      editor.set(requested); expect(editor.view()).toEqual({ zoom: 6, offset: 48 });
    }
    const centerX = (editor.left + editor.right) / 2, centerBeat = editor.toBeat(centerX);
    editor.set(12, NaN, Infinity); expect(editor.toBeat(centerX)).toBeCloseTo(centerBeat, 10);
    editor.reset(NaN, Infinity); editor.clamp(); expect(editor.view()).toEqual({ zoom: 1, offset: 0 });
  });

  it('increases beat and subdivision contrast at detail scale while preserving hierarchy', () => {
    const gridBeats = [48.3, 48.8, 49.3]; // local downbeat, half beat, whole beat
    const alphas = () => gridBeats.map((beat) => editor.strokes.find((s) => Math.abs(s.x - editor.toX(beat)) < 1e-6)?.alpha);
    editor.reset(5.4, 48); editor.draw(); const overview = alphas();
    editor.strokes.length = 0; editor.reset(20, 48); editor.draw(); const detailed = alphas();
    expect(overview.every((a) => a !== undefined)).toBe(true);
    for (let i = 0; i < overview.length; i++) expect(detailed[i]).toBeGreaterThan(overview[i]!);
    expect(detailed[0]).toBeGreaterThan(detailed[2]!); expect(detailed[2]).toBeGreaterThan(detailed[1]!);
    expect(detailed[0]).toBeLessThan(64); // grid stays translucent beneath authored content
  });
});

it('keeps dynamic limits finite for short, invalid and giant song durations', () => {
  expect(maxEditorZoom(0.125)).toBe(1);
  expect(maxEditorZoom(1000)).toBe(4000);
  for (const beats of [0, -1, NaN, Infinity]) expect(maxEditorZoom(beats)).toBe(1);
  expect(maxEditorZoom(1e12)).toBe(1_000_000);
  expect(maxEditorZoom(Number.MAX_VALUE)).toBe(1_000_000);
});
