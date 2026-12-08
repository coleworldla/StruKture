import { describe, expect, it } from 'vitest';
import type { Analysis } from './analysis';
import { EDITOR_TEMPO_H, drawEditorTempoMarkers, editorTempoMarkerTime, hitEditorTempoMarker } from './editorTempoMarkers';
import { applyTempoMap, secondsToBeat, snapTempoBeat, tempoGridLines } from './tempoMap';

function analysis(): Analysis {
  const curve = new Float32Array(900);
  const A: Analysis = {
    dur: 30, sr: 44100, bpm: 120, beatDur: 0.5, totalBeats: 60, beats: [0.25], downbeats: [0.25],
    C: { full: curve, low: curve, bass: curve, mid: curve, high: curve, pitch: curve, energy: curve, brightness: curve, vocal: curve, density: curve },
    flux: curve, wpk: curve, pitchData: curve, events: { KICK: [], SNARE: [], HAT: [] }, allEvents: [], sections: [], bassNotes: [],
  };
  applyTempoMap(A, [{ start: 0, bpm: 120, anchor: 0.25 }, { start: 10, bpm: 60, anchor: 10.5 }, { start: 20, bpm: 180, anchor: 20.25 }]);
  return A;
}

/** Capture actual canvas positions, including the wrapper's nonzero translation. */
function drawing() {
  const rectangles: { x: number; y: number; width: number; height: number }[] = [];
  const labels: { text: string; x: number; y: number }[] = [];
  const points: { x: number; y: number }[] = [];
  let offset: [number, number] = [0, 0];
  const stack: [number, number][] = [];
  const methods: Record<string, unknown> = {
    save: () => stack.push([...offset]),
    restore: () => { offset = stack.pop() ?? [0, 0]; },
    translate: (x: number, y: number) => { offset = [offset[0] + x, offset[1] + y]; },
    fillRect: (x: number, y: number, width: number, height: number) => rectangles.push({ x: x + offset[0], y: y + offset[1], width, height }),
    fillText: (text: string, x: number, y: number) => labels.push({ text, x: x + offset[0], y: y + offset[1] }),
    moveTo: (x: number, y: number) => points.push({ x: x + offset[0], y: y + offset[1] }),
    lineTo: (x: number, y: number) => points.push({ x: x + offset[0], y: y + offset[1] }),
    measureText: (text: string) => ({ width: text.length * 5.6 }),
  };
  const context = new Proxy(methods, { get: (target, property) => target[String(property)] ?? (() => {}) }) as unknown as CanvasRenderingContext2D;
  return { context, rectangles, labels, points };
}

describe('BPM marker geometry in the note and keyframe editors', () => {
  // Panned to beat 12 with 40 visible beats. Audio seconds are not uniformly spaced:
  // 10s = beat 20, 20s = beat 30, and 24s = beat 42.
  const geometry = { left: 110, width: 800, top: 18, height: 180, fromBeat: 12, toBeat: 52 };

  it('draws BPM changes and phase references in continuous beat coordinates with zoom, pan and a label gutter', () => {
    const A = analysis(), before = JSON.stringify(A), captured = drawing();
    drawEditorTempoMarkers(captured.context, A, geometry);
    // 20 and 30 beats map to x=270 and x=470; an audio-linear mapping would differ.
    for (const expectedX of [270, 470]) {
      expect(captured.rectangles.some((r) => Math.abs(r.x - expectedX) < 1e-8 && r.width <= 2 && r.height > 0)).toBe(true);
    }
    // The third phase anchor is 30.75 beats, not 40.5 beats at the original tempo.
    expect(captured.points.some((p) => Math.abs(p.x - 485) < 1e-8)).toBe(true);
    expect(captured.labels.some((p) => p.text === '60 BPM' && p.x >= 270 && p.x < 470)).toBe(true);
    expect(captured.labels.every((p) => p.x >= geometry.left && p.x <= geometry.left + geometry.width)).toBe(true);
    expect(JSON.stringify(A)).toBe(before);
  });

  it('hits the displayed labels and ticks but returns their original audio start and anchor', () => {
    const A = analysis(), y = geometry.top + EDITOR_TEMPO_H / 2;
    expect(hitEditorTempoMarker(A, 272, y, geometry)).toEqual({ start: 10, bpm: 60, anchor: 10.5 });
    expect(hitEditorTempoMarker(A, 488, y, geometry)).toEqual({ start: 20, bpm: 180, anchor: 20.25 });
    // The ongoing range keeps a label when its actual start has panned offscreen.
    expect(hitEditorTempoMarker(A, geometry.left + 15, y, geometry)?.start).toBe(0);
    expect(hitEditorTempoMarker(A, 650, y, geometry)).toBeNull();
    expect(hitEditorTempoMarker(A, 270, geometry.top - 1, geometry)).toBeNull();
    expect(hitEditorTempoMarker(A, 270, geometry.top + EDITOR_TEMPO_H, geometry)).toBeNull();
    expect(hitEditorTempoMarker(A, geometry.left - 1, y, geometry)).toBeNull();
    expect(hitEditorTempoMarker(A, geometry.left + geometry.width + 1, y, geometry)).toBeNull();
  });

  it('inverts the same beat viewport when inserting a marker across each tempo range', () => {
    const A = analysis();
    for (const t of [6, 9.75, 10, 15, 19.9, 20, 24.25]) {
      const x = geometry.left + (secondsToBeat(A, t) - geometry.fromBeat) / (geometry.toBeat - geometry.fromBeat) * geometry.width;
      expect(editorTempoMarkerTime(A, x, geometry)).toBeCloseTo(t, 3);
    }
    // The keyframe editor has no left gutter and a different zoom; conversion remains shared.
    const keyframes = { ...geometry, left: 0, width: 600, fromBeat: 20, toBeat: 35 };
    expect(editorTempoMarkerTime(A, 200, keyframes)).toBe(15);
    expect(hitEditorTempoMarker(A, 402, geometry.top + 10, keyframes)?.start).toBe(20);
  });

  it('keeps marker starts distinct from anchored grid lines and snaps to those visible local subdivisions', () => {
    const A = analysis();
    expect(secondsToBeat(A, 10)).toBe(20);
    expect(tempoGridLines(A, 20, 22, 0.5).map((line) => line.beat)).toContain(20.5);
    expect(snapTempoBeat(A, 20.69, 0.5)).toBe(20.5);
    expect(snapTempoBeat(A, 31.14, 0.5)).toBe(31.25);
    const anchorX = geometry.left + (20.5 - geometry.fromBeat) / 40 * geometry.width;
    expect(editorTempoMarkerTime(A, anchorX, geometry)).toBe(10.5);
    expect(hitEditorTempoMarker(A, 270, geometry.top + 10, geometry)?.start).toBe(10);
  });

  it('keeps densely spaced ticks individually selectable and excludes collapsed viewports', () => {
    const A = analysis();
    applyTempoMap(A, [{ start: 0, bpm: 120 }, { start: 10, bpm: 60 }, { start: 10.4, bpm: 62 }, { start: 10.8, bpm: 65 }]);
    const dense = { left: 110, width: 800, top: 18, height: 180, fromBeat: 20, toBeat: 40 };
    for (const marker of A.tempoMap!.slice(1)) {
      const x = dense.left + (secondsToBeat(A, marker.start) - dense.fromBeat) / 20 * dense.width;
      expect(hitEditorTempoMarker(A, x, dense.top + 10, dense)?.start).toBe(marker.start);
    }
    expect(hitEditorTempoMarker(A, 120, 25, { ...dense, width: 0 })).toBeNull();
    expect(hitEditorTempoMarker(A, 120, 25, { ...dense, toBeat: dense.fromBeat })).toBeNull();
  });
});
