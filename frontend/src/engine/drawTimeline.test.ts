import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { drawLane, drawLyricsLane, drawTimeline, laneH, LANES, timelineHeight, timelineLanes, TIMELINE_HEADER_H } from './draw';
import { E, dropSongData, songDataFor } from './state';
import type { Analysis, AnEvent } from './analysis';
import type { Lyrics } from './lyricsTypes';

vi.mock('@/shell/uiScale', () => ({ uiZoom: () => 1 }));

interface Drawn { method: string; args: unknown[]; fill: unknown; stroke: unknown; font: unknown }
function recorder() {
  const calls: Drawn[] = [];
  const state: Record<string, unknown> = { fillStyle: '#000', strokeStyle: '#000', font: '10px sans-serif' };
  const stack: Record<string, unknown>[] = [];
  const ctx = new Proxy({}, {
    get(_target, key) {
      if (typeof key !== 'string') return undefined;
      if (key in state) return state[key];
      if (key === 'measureText') return (text: string) => ({ width: text.length * 6 });
      return (...args: unknown[]) => {
        calls.push({ method: key, args, fill: state.fillStyle, stroke: state.strokeStyle, font: state.font });
        if (key === 'save') stack.push({ ...state });
        if (key === 'restore') Object.assign(state, stack.pop());
      };
    },
    set(_target, key, value) { state[String(key)] = value; return true; },
  }) as CanvasRenderingContext2D;
  return { calls, ctx };
}

const lane = (name: string) => LANES.find((item) => item.name === name)!;
const event = (t: number): AnEvent => ({ t, dur: 0.1, intensity: 1, curve: [] });

beforeEach(() => {
  const c = Float32Array.from({ length: 101 }, (_, i) => i / 100);
  E.A = {
    dur: 100, sr: 44100, bpm: 120, beatDur: 0.5, totalBeats: 200,
    beats: Array.from({ length: 201 }, (_, i) => i / 2), downbeats: Array.from({ length: 51 }, (_, i) => i * 2),
    C: { full: c, low: c, bass: c, mid: c, high: c, pitch: c, energy: c, brightness: c, vocal: c, density: c },
    wpk: c, pitchData: c, flux: c, events: { KICK: [event(10), event(55), event(90)], SNARE: [], HAT: [] },
    allEvents: [], sections: [], bassNotes: [],
  } satisfies Analysis;
  E.songId = 'timeline-render'; E.cues = [];
  songDataFor(E.songId).lyrics = {
    v: 1, lang: 'en', engine: 'test', model: 'test', createdAt: '', source: { stem: 'vocal', path: '', sha256: '' },
    lines: [
      { s: 10, e: 12, text: 'Earlier phrase', words: [{ s: 10, e: 12, w: 'Earlier' }] },
      { s: 48, e: 54, text: 'One readable phrase', words: [{ s: 48, e: 51, w: 'One' }, { s: 51, e: 52, w: 'readable' }, { s: 52, e: 54, w: 'phrase' }] },
      { s: 90, e: 92, text: 'Later phrase', words: [{ s: 90, e: 92, w: 'Later' }] },
    ],
  } satisfies Lyrics;
});

afterEach(() => { dropSongData('timeline-render'); E.A = null; E.songId = null; vi.restoreAllMocks(); });

describe('timeline row geometry', () => {
  it('puts readable lyrics directly below the waveform and sizes each lane for its content', () => {
    expect(LANES.slice(0, 2).map((item) => item.name)).toEqual(['WAVEFORM', 'LYRICS']);
    expect(['WAVEFORM', 'LYRICS', 'VOCAL', 'KICK'].map((name) => laneH(lane(name), {}))).toEqual([64, 104, 44, 36]);
    expect(laneH(lane('LYRICS'), { LYRICS: true }, { LYRICS: 200 })).toBe(22);
    expect(timelineHeight({})).toBe(TIMELINE_HEADER_H + 64 + 104 + 8 * 44 + 3 * 36);
  });

  it('shares clamped resized heights and focused rows with the DOM', () => {
    expect(laneH(lane('LYRICS'), {}, { LYRICS: 20 })).toBe(80);
    expect(laneH(lane('WAVEFORM'), {}, { WAVEFORM: 400 })).toBe(240);
    expect(laneH(lane('LOW'), {}, { LOW: NaN })).toBe(44);
    expect(timelineLanes('lyrics').map((item) => item.name)).toEqual(['WAVEFORM', 'LYRICS', 'VOCAL']);
    expect(timelineHeight({ VOCAL: true }, { focus: 'lyrics', heights: { LYRICS: 140 } })).toBe(TIMELINE_HEADER_H + 64 + 140 + 22);
  });
});

describe('timeline visible interval', () => {
  it('samples the visible waveform and curve interval and scales to the row height', () => {
    const waveform = recorder();
    drawLane(waveform.ctx, 100, lane('WAVEFORM'), 20, 100, 50, 10);
    const [x0, top, , tall] = waveform.calls.find((c) => c.method === 'fillRect')!.args as number[];   // peaks 0.5 → 0.6
    expect(x0).toBe(0);
    expect(top).toBeCloseTo(70 - 0.5 * 44, 0);
    expect(top + tall).toBeCloseTo(70 + 0.5 * 44, 0);
    const curve = recorder();
    drawLane(curve.ctx, 100, lane('LOW'), 20, 100, 50, 10);
    expect(curve.calls.find((c) => c.method === 'moveTo')?.args).toEqual([0, 116 - 0.5 * 90]);
    const points = curve.calls.filter((c) => c.method === 'lineTo').slice(0, 100);
    expect(points.at(-1)?.args[1]).toBeCloseTo(116 - 0.6 * 90);
  });

  it('draws decoded selected music rather than the original file timecode channel or analysed overview', () => {
    const selected = Float32Array.from({ length: 100 }, (_, i) => (i < 25 ? 0.1 : 0.2));
    const original = vi.fn(() => new Float32Array(100).fill(1));
    const data = songDataFor('timeline-render');
    data.buffer = { sampleRate: 100, numberOfChannels: 1, getChannelData: () => selected } as unknown as AudioBuffer;
    data.stereo = { sampleRate: 100, numberOfChannels: 2, getChannelData: original } as unknown as AudioBuffer;
    const { ctx, calls } = recorder();
    drawLane(ctx, 20, lane('WAVEFORM'), 20, 100, 0, 0.5);
    const tops = calls.filter((c, i) => c.method === 'fillRect' && calls[i - 1]?.args[0] !== c.args[0]).map((c) => c.args[1] as number);   // the peak, not its core
    expect(tops[2]).toBeCloseTo(70 - 0.5 * 44);                          // half the song's peak, then all of it
    expect(tops[15]).toBeCloseTo(70 - 44);
    expect(original).not.toHaveBeenCalled();
  });

  it('culls offscreen transients and positions visible hits in the zoomed range', () => {
    const { calls, ctx } = recorder();
    drawLane(ctx, 100, lane('KICK'), 20, 60, 50, 10);
    expect(calls.filter((c) => c.method === 'fillRect').map((c) => c.args)).toEqual([[48.8, 23, 2.4, 52]]);
  });

  function draw(options = {}) {
    const record = recorder();
    const canvas = document.createElement('canvas');
    vi.spyOn(canvas, 'getBoundingClientRect').mockReturnValue({ width: 600, height: 500 } as DOMRect);
    vi.spyOn(canvas, 'getContext').mockReturnValue(record.ctx);
    drawTimeline(canvas, {}, options);
    return record.calls;
  }

  it('limits grid density at overview scale and reveals individual beats after zooming', () => {
    const wide = draw();
    const zoomed = draw({ viewStart: 50, viewDuration: 10 });
    const gridX = (calls: Drawn[]) => calls.filter((c) => c.method === 'moveTo' && c.stroke === '#ffffff08').map((c) => c.args[0] as number);
    const overviewX = gridX(wide);
    expect(overviewX.length).toBeLessThanOrEqual(61);
    expect(overviewX.slice(1).every((x, i) => x - overviewX[i] >= 10)).toBe(true);
    expect(gridX(zoomed)).toEqual(Array.from({ length: 21 }, (_, i) => i * 30));
  });

  it('keeps the ruler below BPM/cues and all lane content below the header', () => {
    const calls = draw({ viewStart: 50, viewDuration: 10, focus: 'lyrics' });
    const ruler = calls.find((c) => c.method === 'fillText' && c.args[0] === '0:50');
    expect(ruler?.args).toEqual(['0:50', 5, 55]);
    const waveform = calls.filter((c) => c.method === 'fillRect' && String(c.fill).startsWith('rgb('));
    expect(waveform.length).toBeGreaterThan(600);
    for (const c of waveform) { expect(c.args[1]).toBeGreaterThan(TIMELINE_HEADER_H); expect(Number(c.args[1]) + Number(c.args[3])).toBeLessThan(TIMELINE_HEADER_H + 64); }
    expect(calls.some((c) => c.method === 'rect' && c.args[1] === TIMELINE_HEADER_H)).toBe(true);
    expect(calls.some((c) => c.method === 'fillText' && c.args[0] === '0:00')).toBe(false);
  });
});

describe('readable timeline lyrics', () => {
  it('culls offscreen phrases, clips boundary words and uses natural 12px text', () => {
    const { calls, ctx } = recorder();
    drawLyricsLane(ctx, 600, 50, 104, '#e8a94e', 50, 10);
    const labels = calls.filter((c) => c.method === 'fillText');
    expect(labels.map((c) => c.args[0])).toEqual(expect.arrayContaining(['One readable phrase', 'One', 'readable', 'phrase']));
    expect(labels.some((c) => c.args[0] === 'Earlier' || c.args[0] === 'Later')).toBe(false);
    expect(labels.filter((c) => c.args[0] !== 'PHRASES / TIMED WORDS').every((c) => c.font === '12px Manrope,sans-serif' && c.args.length === 3)).toBe(true);
    const chips = calls.filter((c) => c.method === 'fillRect' && c.fill === '#e8a94e44');
    expect(chips).toHaveLength(3);
    expect(chips[0].args[0]).toBe(0);
    expect(chips[0].args[2]).toBe(59);
    expect(chips.every((c) => Number(c.args[0]) >= 0 && Number(c.args[0]) + Number(c.args[2]) <= 600)).toBe(true);
  });

  it('keeps word timing blocks at overview scale and prompts for zoom instead of tiny labels', () => {
    const { calls, ctx } = recorder();
    drawLyricsLane(ctx, 300, 0, 104, '#e8a94e');
    const labels = calls.filter((c) => c.method === 'fillText');
    expect(labels.some((c) => c.args[0] === 'Zoom in to read timed words · full line in the reader')).toBe(true);
    expect(labels.some((c) => c.args[0] === 'readable')).toBe(false);
    expect(calls.filter((c) => c.method === 'fillRect' && c.fill === '#e8a94e44')).toHaveLength(5);
  });

  it('crops phrase labels rather than passing a canvas maxWidth that compresses text', () => {
    const { calls, ctx } = recorder();
    drawLyricsLane(ctx, 180, 0, 80, '#e8a94e', 48, 12);
    const phrase = calls.find((c) => c.method === 'fillText' && c.fill === '#f0e7d8')!;
    expect(String(phrase.args[0])).toMatch(/…$/);
    expect(phrase.args).toHaveLength(3);
    expect(phrase.font).toBe('12px Manrope,sans-serif');
  });

  it('distinguishes missing lyrics from an instrumental range', () => {
    const emptyRange = recorder();
    drawLyricsLane(emptyRange.ctx, 600, 0, 104, '#e8a94e', 20, 10);
    expect(emptyRange.calls.some((c) => c.args[0] === 'No lyrics in this range — pan to a vocal phrase.')).toBe(true);
    songDataFor('timeline-render').lyrics = undefined;
    const noLyrics = recorder();
    drawLyricsLane(noLyrics.ctx, 600, 0, 104, '#e8a94e');
    expect(noLyrics.calls.some((c) => c.args[0] === 'Add words in LYRICS — transcribe the vocal stem or paste your lyrics.')).toBe(true);
  });
});
