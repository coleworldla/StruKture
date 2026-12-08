/**
 * 0.25.0 — the section band on the KEYFRAMES bar (drawKf): with SNAP (G) each section's tint and its line the whole height
 * are drawn on its snapped span — where Z, PgUp / PgDn, the SECTIONS magnet and every range edge put it — with a 2 px tick
 * where the section itself starts; with SNAP off at the sections' own times, as before. Each name is written inside its
 * tint where it fits (and not under the range's label). kfBandAt hits what is drawn: the double-click makes THAT the range.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { drawKf, kfB2x, kfBandAt, kfGeom, kfUi, setKfCanvas, setKfHoverCanvas, setKfRange } from './drawKf';
import { E, setActiveSong, songDataFor } from './state';
import type { Analysis, Section } from './analysis';
import { secondsToBeat, type TempoRange } from './tempoMap';
import { sectionSpans } from './kfGen/anchors';
import { useApp } from '@/store/app';
import { setKfPrefs, usePrefs } from '@/persist/prefs';
import { useTransport } from './clock';

// ---------- a 2D context that records what is drawn ----------

interface Drawn { m: string; a: unknown[]; fill: unknown; font: unknown }
function recorder() {
  const calls: Drawn[] = [];
  const st: Record<string, unknown> = { fillStyle: '#000', strokeStyle: '#000', globalAlpha: 1, lineWidth: 1, font: '10px sans-serif' };
  const stack: Record<string, unknown>[] = [];
  const ctx = new Proxy({} as Record<string, unknown>, {
    get(_t, k) {
      if (typeof k !== 'string') return undefined;
      if (k in st) return st[k];
      if (k === 'measureText') return (t: string) => ({ width: String(t).length * 5 });
      if (k === 'getLineDash') return () => [];
      return (...a: unknown[]) => {
        if (k === 'save') stack.push({ ...st });
        else if (k === 'restore') { const s = stack.pop(); if (s) Object.assign(st, s); }
        calls.push({ m: k, a, fill: st.fillStyle, font: st.font });
        return k.startsWith('create') ? { addColorStop() {} } : undefined;
      };
    },
    set(_t, k, v) { if (typeof k === 'string') st[k] = v; return true; },
  });
  return { ctx: ctx as unknown as CanvasRenderingContext2D, calls, reset: () => { calls.length = 0; } };
}

const W = 400, H = 216;
function canvasWith(ctx: CanvasRenderingContext2D): HTMLCanvasElement {
  const c = document.createElement('canvas');
  vi.spyOn(c, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, width: W, height: H, right: W, bottom: H, x: 0, y: 0, toJSON: () => ({}) } as DOMRect);
  vi.spyOn(c, 'getContext').mockReturnValue(ctx as unknown as ReturnType<HTMLCanvasElement['getContext']>);
  return c;
}

const sec = (name: string, start: number, end: number, color: string): Section => ({ name, start, end, e: 0.5, color });
function analysis(sections: Section[], o: { bpm?: number; dur?: number; tempoMap?: TempoRange[] } = {}): Analysis {
  const bpm = o.bpm ?? 120, dur = o.dur ?? 30;
  const f = new Float32Array(10).fill(0.5);
  return {
    dur, sr: 44100, bpm, beatDur: 60 / bpm, totalBeats: (dur * bpm) / 60, beats: [0], downbeats: [0], tempoMap: o.tempoMap,
    C: { full: f, low: f, bass: f, mid: f, high: f, pitch: f, energy: f, brightness: f, vocal: f, density: f },
    flux: f, wpk: f, pitchData: f, events: { KICK: [], SNARE: [], HAT: [] }, allEvents: [], bassNotes: [], sections,
  } as Analysis;
}

/** FATHOM-like: 180 BPM, Beat 1 at 2.1333 s — its bar lines at 2.4 + 4n — a section every 6 s, and a sliver just before DROP. */
const COLORS = ['#a00001', '#a00002', '#a00003', '#a00004', '#a00005', '#a00006'];
const fathom = () => analysis(
  [sec('INTRO', 0, 6, COLORS[0]), sec('VERSE', 6, 11.9, COLORS[1]), sec('SLIVER', 11.9, 12, COLORS[2]), sec('DROP', 12, 18, COLORS[3]), sec('CHORUS 2', 18, 24, COLORS[4]), sec('CHORUS 2 B', 24, 30, COLORS[5])],
  { bpm: 180, dur: 30, tempoMap: [{ start: 0, bpm: 180, anchor: 2.1333 }] },
);

let lanes: ReturnType<typeof recorder>;
let canvas: HTMLCanvasElement;

function song(id: string, A: Analysis) {
  songDataFor(id).analysis = A;
  setActiveSong(id);
  E.kfTracks = [{ id: 'dim', name: 'Dimmer', addr: '', color: '#ff4d8f', smooth: false, keys: [[8, 0.2, 'linear'], [60, 0.8]] }];
  songDataFor(id).kfTracks = E.kfTracks;
  E.paramGroups = []; songDataFor(id).paramGroups = E.paramGroups;
}
function visibility(v: Partial<{ tempo: boolean; sections: boolean }>) {
  usePrefs.setState((s) => ({ editorVisibility: { ...s.editorVisibility, keyframes: { ...s.editorVisibility.keyframes, ...v } }, rev: s.rev + 1 }));
}
const x = (b: number) => kfB2x(b, kfGeom(canvas)!);
const rects = (fill: string) => lanes.calls.filter((c) => c.m === 'fillRect' && c.fill === fill).map((c) => c.a as number[]);

beforeEach(() => {
  song('kf-band', fathom());
  E.kfZoom = 1; E.kfOff = 0; E.kfScrollY = 0; E.kfSolo = null;
  kfUi.multi = new Set(); kfUi.keySel = null; kfUi.range = null; kfUi.rangePaint = null; kfUi.ghost = null; kfUi.laneMarks = new Map();
  useApp.setState({ ready: true, kfSnap: true, kfSel: 'dim', kfMenu: null, kfDraw: false });
  visibility({ tempo: false, sections: true });
  setKfPrefs({ kfLayers: { waveform: false, hits: false, cues: false } });
  useTransport.setState({ loopA: null, loopB: null, loopOn: false });
  lanes = recorder();
  canvas = canvasWith(lanes.ctx);
  setKfCanvas(canvas);
  setKfHoverCanvas(null);
});
afterEach(() => {
  setKfCanvas(null);
  kfUi.range = null;
  vi.restoreAllMocks();
});

describe('the section band on the bar', () => {
  it('SNAP on: tints and full-height lines on the snapped spans, a 2 px tick where each section itself starts, nothing for a merged sliver', () => {
    drawKf(canvas, 'dim');
    const spans = sectionSpans(E.A!, true);
    expect(spans.map((s) => s.from)).toEqual([2.4, 18.4, 34.4, 34.4, 54.4, 70.4]);
    for (const s of spans) {
      const c = COLORS[s.index];
      if (s.empty) {                                                   // SLIVER: merged onto DROP's bar line
        expect(lanes.calls.some((d) => d.m === 'fillRect' && String(d.fill).startsWith(c))).toBe(false);
        continue;
      }
      const tint = rects(c + '30');
      expect(tint).toHaveLength(1);
      expect(tint[0][0]).toBeCloseTo(x(s.from), 9);
      expect(tint[0][1]).toBe(0);
      expect(tint[0][2]).toBeCloseTo(x(s.to) - x(s.from), 9);
      expect(tint[0][3]).toBe(14);
      const line = rects(c + '66');
      expect(line).toHaveLength(1);
      expect(line[0][0]).toBeCloseTo(x(s.from), 9);
      expect(line[0].slice(1)).toEqual([0, 1, H]);                     // the whole height under the (hidden) BPM strip
      const tick = rects(c + 'cc');
      expect(tick).toHaveLength(1);
      expect(tick[0][0]).toBeCloseTo(x(s.rawFrom) - 1, 9);             // the section's own time …
      expect(tick[0].slice(1)).toEqual([0, 2, 3]);                     // … a 2 px tick at the top of the band
    }
    // CHORUS 2: the analysis starts it at 54 beats, the band on its bar line at 54.4 — and the tick at 54
    expect(rects(COLORS[4] + '30')[0][0]).toBeCloseTo(x(54.4), 9);
    expect(rects(COLORS[4] + 'cc')[0][0]).toBeCloseTo(x(54) - 1, 9);
  });

  it('SNAP off: the sections\' own times, as before — the sliver drawn too, and no tick', () => {
    useApp.setState({ kfSnap: false });
    drawKf(canvas, 'dim');
    const A = E.A!;
    A.sections.forEach((s, i) => {
      const tint = rects(COLORS[i] + '30');
      expect(tint).toHaveLength(1);
      expect(tint[0][0]).toBeCloseTo(x(secondsToBeat(A, s.start)), 9);
      expect(tint[0][2]).toBeCloseTo(x(secondsToBeat(A, s.end)) - x(secondsToBeat(A, s.start)), 9);
      expect(rects(COLORS[i] + '66')[0][0]).toBeCloseTo(x(secondsToBeat(A, s.start)), 9);
      expect(rects(COLORS[i] + 'cc')).toHaveLength(0);
    });
    expect(rects(COLORS[4] + '30')[0][0]).toBeCloseTo(x(54), 9);
  });

  it('section names are written inside their tints (8 px), and not where the tint is narrower than the name', () => {
    // 120 BPM: INTRO 0–20 beats, BREAKDOWN 20–24 (a bar: 26.7 px, narrower than its name), OUT 24–60
    song('kf-band-narrow', analysis([sec('INTRO', 0, 10, '#b00001'), sec('BREAKDOWN', 10, 12, '#b00002'), sec('OUT', 12, 30, '#b00003')]));
    for (const snap of [true, false]) {
      useApp.setState({ kfSnap: snap });
      lanes.reset();
      drawKf(canvas, 'dim');
      const texts = lanes.calls.filter((c) => c.m === 'fillText');
      const intro = texts.find((c) => c.a[0] === 'INTRO')!;
      expect(intro.fill).toBe('#b00001');
      expect(intro.font).toBe('8px "Red Hat Mono",monospace');
      expect(intro.a[1]).toBeCloseTo(x(0) + 3, 9);
      expect(intro.a[2]).toBe(10);
      const out = texts.find((c) => c.a[0] === 'OUT')!;
      expect(out.a[1] as number).toBeGreaterThanOrEqual(x(24));
      expect((out.a[1] as number) + 3 * 5).toBeLessThanOrEqual(x(60));
      expect(texts.some((c) => c.a[0] === 'BREAKDOWN')).toBe(false);   // 45 px of text in a 26.7 px tint
      // each name is clipped to its own tint
      const clip = lanes.calls.findIndex((c) => c.m === 'rect' && Math.abs((c.a[0] as number) - x(24)) < 1e-9 && c.a[3] === 14);
      expect(clip).toBeGreaterThanOrEqual(0);
    }
  });

  it('a name under the range\'s label is left out: the label says it there', () => {
    drawKf(canvas, 'dim');
    expect(lanes.calls.some((c) => c.m === 'fillText' && c.a[0] === 'CHORUS 2')).toBe(true);
    expect(setKfRange({ from: 54.4, to: 70.4, label: 'CHORUS 2', source: 'section' })).toBe(true);
    lanes.reset();
    drawKf(canvas, 'dim');
    const texts = lanes.calls.filter((c) => c.m === 'fillText').map((c) => c.a[0]);
    expect(texts).not.toContain('CHORUS 2');
    expect(texts.some((t) => String(t).startsWith('CHORUS 2 · bars'))).toBe(true);
    expect(texts).toContain('DROP');                                   // the others stay
  });

  it('SECTIONS off draws no tint, line, tick or name', () => {
    visibility({ sections: false });
    drawKf(canvas, 'dim');
    expect(lanes.calls.some((c) => c.m === 'fillRect' && COLORS.some((col) => String(c.fill).startsWith(col)))).toBe(false);
    expect(lanes.calls.some((c) => c.m === 'fillText' && ['INTRO', 'DROP', 'CHORUS 2'].includes(String(c.a[0])))).toBe(false);
  });
});

describe('kfBandAt: the drawn section under the pointer', () => {
  it('returns the span drawn there — snapped with SNAP, the section\'s own times without it; a merged sliver is the span that absorbed it', () => {
    const band = 8;
    // between CHORUS 2's own start (54) and its bar line (54.4): DROP's tint with SNAP, CHORUS 2's without
    const at = kfBandAt(x(54.2), band)!;
    expect(at.beat).toBeCloseTo(54.2, 6);
    expect(at.span).toMatchObject({ name: 'DROP', from: 34.4, to: 54.4 });
    expect(kfBandAt(x(60), band)!.span).toMatchObject({ name: 'CHORUS 2', from: 54.4, to: 70.4 });
    expect(kfBandAt(x(35.8), band)!.span).toMatchObject({ name: 'DROP', index: 3 });   // SLIVER's own time: DROP holds it
    expect(kfBandAt(x(1), band)).toEqual({ beat: expect.any(Number), span: null });   // the pickup before the first bar line
    useApp.setState({ kfSnap: false });
    expect(kfBandAt(x(54.2), band)!.span).toMatchObject({ name: 'CHORUS 2', from: 54, to: 72 });
    expect(kfBandAt(x(35.8), band)!.span).toMatchObject({ name: 'SLIVER', from: 35.7, to: 36 });
  });

  it('null in the BPM strip, the music strip and the lanes, with SECTIONS off, and with no song', () => {
    visibility({ tempo: true });                                       // the BPM strip: 0–22, the band 22–38
    setKfPrefs({ kfLayers: { waveform: true, hits: false, cues: false } });   // the music strip under the band
    const px = x(60);
    expect(kfBandAt(px, 10)).toBeNull();
    expect(kfBandAt(px, 22)!.span?.name).toBe('CHORUS 2');
    expect(kfBandAt(px, 37)!.span?.name).toBe('CHORUS 2');
    expect(kfBandAt(px, 38)).toBeNull();                               // the music strip
    expect(kfBandAt(px, 50)).toBeNull();
    expect(kfBandAt(px, 150)).toBeNull();                              // a lane
    expect(kfBandAt(-3, 30)).toBeNull();
    visibility({ sections: false });
    expect(kfBandAt(px, 30)).toBeNull();
    visibility({ sections: true });
    setActiveSong(null);
    expect(kfBandAt(px, 30)).toBeNull();
  });
});
