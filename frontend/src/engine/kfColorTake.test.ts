/**
 * REC in the color picker: while the song plays and the mouse is held, the color is written at the playhead; let go, and
 * the take is thinned to a few color keys. One take is one undo step, and what was keyed around it plays as before.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { addColorParameter, alphaLane, colorAt, colorKeys, colorLanes, rgbToHex, setColorStrip, type Rgb } from './kfColor';
import { beginColorTake, cancelColorTake, endColorTake, layTake, takeSample, thinSamples, wrapTake, TAKE_TOL, type ColorSample } from './kfColorTake';
import { findGroup } from './parameterGroups';
import { refreshKeyframes } from './keyframes';
import { undo, undoDepth } from './notes';
import { allSongData, E, setActiveSong, songDataFor, type KfPoint, type ParameterGroup } from './state';
import type { Analysis } from './analysis';

const A = () => ({ beatDur: 0.5, dur: 60, totalBeats: 120, beats: [], downbeats: [], sections: [] }) as unknown as Analysis;
const S = (b: number, ...v: number[]): ColorSample => ({ b, v });
const lane = (keys: KfPoint[] = [], constant = 0) => ({ keys, smooth: true, constant });
const plain = (keys: KfPoint[]) => keys.map((k) => [k[0], k[1]]);

let g: ParameterGroup;
/** the color's R, G, B keys all at once */
function keyed(...at: [number, Rgb, string?][]) {
  colorLanes(g).forEach((tr, ch) => { tr.keys = at.map(([b, c, m]) => (m ? [b, c[ch], m] : [b, c[ch]]) as KfPoint); });
}
const shown = () => colorKeys(findGroup(g.id)!).map((k) => [k.beat, rgbToHex(k.rgb)]);

beforeEach(() => {
  allSongData().clear(); setActiveSong(null);
  const d = songDataFor('song_a');
  d.kfTracks = []; d.paramGroups = []; d.kfGroups = []; d.analysis = A();
  setActiveSong('song_a');
  g = addColorParameter()!;
});

describe('thinning a take', () => {
  it('keeps the ends and the turns, on beats every channel shares', () => {
    const up = Array.from({ length: 41 }, (_, i) => S(i / 10, Math.min(1, i / 20), i <= 20 ? 0 : (i - 20) / 20, 0));
    expect(thinSamples(up, TAKE_TOL).map((s) => s.b)).toEqual([0, 2, 4]);
  });

  it('every dropped sample is within the tolerance of what is left, on every channel', () => {
    const wave = Array.from({ length: 400 }, (_, i) => S(i / 50, 0.5 + 0.5 * Math.sin(i / 30), 0.5 + 0.5 * Math.cos(i / 47), (i % 100) / 100));
    const kept = thinSamples(wave, TAKE_TOL);
    expect(kept.length).toBeLessThan(80);
    for (const s of wave) {
      const j = Math.max(1, kept.findIndex((k) => k.b >= s.b)), a = kept[j - 1], z = kept[j];
      const u = (s.b - a.b) / (z.b - a.b);
      s.v.forEach((v, ch) => expect(Math.abs(a.v[ch] + (z.v[ch] - a.v[ch]) * u - v)).toBeLessThanOrEqual(TAKE_TOL + 1e-9));
    }
  });

  it('a color held still is two keys: where it began and where it ended', () => {
    expect(thinSamples(Array.from({ length: 200 }, (_, i) => S(i / 20, 1, 0, 0)), TAKE_TOL).map((s) => s.b)).toEqual([0, 199 / 20]);
  });
});

describe('a take laid into the lanes', () => {
  it('on an empty color is the take alone', () => {
    const out = layTake([lane(), lane()], [S(4, 1, 0), S(8, 0, 1)], 8);
    expect(out).toEqual([[[4, 1, 'linear'], [8, 0, 'linear']], [[4, 0, 'linear'], [8, 1, 'linear']]]);
  });

  it('plays what was keyed right up to where it starts, then jumps', () => {
    const [r] = layTake([lane([[0, 0, 'linear'], [16, 1, 'linear']])], [S(4, 0.9), S(8, 0.9)], 8);
    expect(plain(r)).toEqual([[0, 0], [4, 0.25], [4, 0.9], [8, 0.9], [16, 1]]);
  });

  it('starts with no jump when the color is already the one playing', () => {
    const [r] = layTake([lane([[0, 0.5, 'linear'], [16, 0.5, 'linear']])], [S(4, 0.5), S(8, 0.9)], 8);
    expect(plain(r)).toEqual([[0, 0.5], [4, 0.5], [8, 0.9], [16, 0.5]]);
  });

  it('replaces the keys under it and none outside', () => {
    const [r] = layTake([lane([[0, 0], [5, 1], [6, 0], [16, 1]])], [S(4, 0.3), S(8, 0.6)], 8);
    expect(r.map((k) => k[0])).toEqual([0, 4, 4, 8, 16]);
  });

  it('keeps a color held before the first key, and a keyless channel of a keyed color at its constant', () => {
    const [r, a] = layTake([lane([[16, 1]]), lane([], 0.4)], [S(4, 0.2, 0.9), S(8, 0.2, 0.9)], 8);
    expect(plain(r)).toEqual([[4, 1], [4, 0.2], [8, 0.2], [16, 1]]);
    expect(plain(a)).toEqual([[4, 0.4], [4, 0.9], [8, 0.9]]);
  });

  it('never leaves a third key on a beat: a cut where it starts keeps its near side', () => {
    const [r] = layTake([lane([[0, 0], [4, 0.2], [4, 0.8], [16, 1]])], [S(4, 0.5), S(8, 0.5)], 8);
    expect(plain(r)).toEqual([[0, 0], [4, 0.2], [4, 0.5], [8, 0.5], [16, 1]]);
  });

  it('while it runs it holds the last color, and clears what the playhead has reached', () => {
    const [r] = layTake([lane([[0, 0], [9, 1], [16, 1]])], [S(4, 0.3), S(8, 0.6)], 10, true);
    expect(r[r.length - 2].slice(0, 3)).toEqual([8, 0.6, 'stepped']);
    expect(r.map((k) => k[0])).toEqual([0, 4, 4, 8, 16]);
  });

  it('closed where a loop goes round, what follows plays as it did: on a key there, inside a blend, on a constant', () => {
    const [cut, blend, none] = layTake([lane([[0, 0], [8, 0], [8, 1], [16, 1]]), lane([[0, 0, 'linear'], [16, 1, 'linear']]), lane([], 0.4)],
      [S(4, 0.5, 0.9, 0.9), S(8, 0.5, 0.9, 0.9)], 8, false, true);
    expect(plain(cut)).toEqual([[0, 0], [4, 0], [4, 0.5], [8, 0.5], [8, 1], [16, 1]]);
    expect(plain(blend)).toEqual([[0, 0], [4, 0.25], [4, 0.9], [8, 0.9], [8, 0.5], [16, 1]]);
    expect(plain(none)).toEqual([[4, 0.4], [4, 0.9], [8, 0.9], [8, 0.4]]);
  });

  it('a click while playing is one color key', () => {
    expect(plain(layTake([lane()], [S(4, 1)], 4)[0])).toEqual([[4, 1]]);
  });
});

describe('REC', () => {
  /** the picker held from beat `b0` to `b1`, 60 samples a second at 120 BPM */
  function run(t: ReturnType<typeof beginColorTake>, b0: number, b1: number, color: (u: number) => Rgb) {
    const n = Math.round((b1 - b0) * 30);
    for (let i = 0; i <= n; i++) takeSample(t!, b0 + (b1 - b0) * (i / n), color(i / n));
  }

  it('writes at the playhead while it runs, thins when let go, and is one undo step', () => {
    keyed([0, [0, 0, 1]], [32, [1, 1, 1]]);
    const depth = undoDepth();
    const t = beginColorTake(g.id)!;
    run(t, 8, 12, (u) => [1, u, 0]);
    expect(colorAt(g, 12)).toEqual([1, 1, 0]);
    expect(colorAt(g, 20)).toEqual([1, 1, 0]);                                  // held: what goes out live is what is picked
    expect(endColorTake(t)).toBe(3);                                            // the jump in, and the two ends
    expect(undoDepth()).toBe(depth + 1);
    expect(shown().map((k) => k[0])).toEqual([0, 8, 8, 12, 32]);
    expect(shown()[2]).toEqual([8, '#ff0000']);
    expect(shown()[3]).toEqual([12, '#ffff00']);
    expect(colorKeys(g).every((k) => k.full)).toBe(true);
    undo();
    expect(shown()).toEqual([[0, '#0000ff'], [32, '#ffffff']]);
  });

  it('a loop that goes round records over the pass before, still one undo step', () => {
    const depth = undoDepth();
    const t = beginColorTake(g.id)!;
    run(t, 4, 8, () => [1, 0, 0]);
    run(t, 4, 6, () => [0, 1, 0]);
    endColorTake(t);
    expect(rgbToHex(colorAt(g, 5))).toBe('#00ff00');
    expect(rgbToHex(colorAt(g, 8))).toBe('#ff0000');
    expect(undoDepth()).toBe(depth + 1);
    undo();
    expect(shown()).toEqual([]);
  });

  it('a loop is covered from its IN to its OUT, and what is outside it plays as it did', () => {
    keyed([0, [0, 0, 0], 'stepped'], [16, [0, 0, 0], 'stepped'], [16, [1, 1, 1], 'stepped'], [32, [1, 1, 1], 'stepped'], [32, [0, 0, 1]]);
    const t = beginColorTake(g.id)!;
    run(t, 20, 31.97, () => [1, 0, 0]);
    wrapTake(t, 32, 16, [1, 0, 0]);
    run(t, 16.02, 31.97, () => [1, 0, 0]);
    wrapTake(t, 32, 16, [0, 1, 0]);
    run(t, 16.02, 31.97, () => [0, 1, 0]);
    endColorTake(t);
    expect(rgbToHex(colorAt(g, 15.99))).toBe('#000000');
    for (const b of [16.001, 16.01, 16.02, 17, 31.9]) expect(rgbToHex(colorAt(g, b))).toBe('#00ff00');
    expect(rgbToHex(colorAt(g, 32))).toBe('#ff0000');                           // (let go: on to the next key, the pass before's end)
    for (const b of [32.001, 40]) expect(rgbToHex(colorAt(g, b))).toBe('#0000ff');
    for (const tr of colorLanes(g)) for (const k of tr.keys) expect(tr.keys.filter((x) => Math.abs(x[0] - k[0]) < 5e-4).length).toBeLessThanOrEqual(2);
  });

  it('a jump forward leaves what is between alone', () => {
    keyed([0, [0, 0, 1], 'stepped'], [20, [0, 0, 1]], [60, [0, 0, 1]]);
    const t = beginColorTake(g.id)!;
    run(t, 4, 6, () => [1, 0, 0]);
    takeSample(t, 40, [1, 0, 0], true);
    run(t, 40, 42, () => [1, 0, 0]);
    endColorTake(t);
    expect(shown().map((k) => k[0])).toEqual([0, 4, 4, 6, 20, 40, 40, 42, 60]);
  });

  it('taken back, it leaves the very keys it found and no step', () => {
    keyed([0, [0, 0, 1]], [32, [1, 1, 1]]);
    const were = colorLanes(g).map((t) => t.keys), depth = undoDepth();
    const t = beginColorTake(g.id)!;
    run(t, 8, 12, (u) => [1, u, 0]);
    cancelColorTake(t);
    expect(colorLanes(g).map((x) => x.keys)).toEqual(were);
    colorLanes(g).forEach((x, i) => expect(x.keys).toBe(were[i]));
    expect(undoDepth()).toBe(depth);
  });

  it('with no sample taken it is nothing: no step, no key', () => {
    const depth = undoDepth();
    expect(endColorTake(beginColorTake(g.id)!)).toBe(0);
    expect(undoDepth()).toBe(depth);
    expect(shown()).toEqual([]);
  });

  it('a hand moving all the time leaves a slope, not a stair: the frame between two moves is no rest', () => {
    const t = beginColorTake(g.id)!;
    let was = [0, 0, 0];
    for (let i = 0; i <= 20; i++) {                                     // red up, blue down, in 2/3 of a beat: a frame, then a move
      const b = 4 + i / 30, now = [i / 20, 0, 1 - i / 20];
      if (i) takeSample(t, b - 0.001, was);
      takeSample(t, b, now);
      was = now;
    }
    expect(endColorTake(t)).toBe(2);
  });

  it('a hand that rests, then moves, holds its color until it moved', () => {
    const t = beginColorTake(g.id)!;
    for (let b = 4; b <= 6.0001; b += 0.03) takeSample(t, b, [1, 0, 0]);
    takeSample(t, 6.03, [0, 0, 1]);
    endColorTake(t);
    const at = colorLanes(g)[0].keys.filter((k) => k[1] === 1).map((k) => k[0]);
    expect(at[0]).toBe(4);
    expect(at.at(-1)).toBeCloseTo(5.98, 1);
  });

  it('records alpha alone from its own slider', () => {
    keyed([0, [0, 0, 1]]);
    const t = beginColorTake(g.id, true)!;
    for (let b = 4; b <= 8; b += 0.1) takeSample(t, b, [(b - 4) / 4]);
    endColorTake(t);
    expect(alphaLane(g)!.keys.length).toBeGreaterThan(1);
    expect(shown()).toEqual([[0, '#0000ff']]);
  });

  it('refuses a LOCKED parameter and one without the strip', () => {
    setColorStrip(g.id, false);
    expect(beginColorTake(g.id)).toBeNull();
    setColorStrip(g.id, true);
    E.kfGroups = [{ id: 'f1', name: 'Lights', color: '#7dd8ff', locked: true }];
    for (const tr of E.kfTracks) tr.group = 'f1';
    refreshKeyframes();
    expect(beginColorTake(g.id)).toBeNull();
  });

  it('lanes someone else rewrote in the middle of a take are not put back: the take goes on from theirs', () => {
    const t = beginColorTake(g.id)!;
    run(t, 4, 6, () => [1, 0, 0]);
    keyed([0, [0, 0, 1]], [30, [0, 0, 1]]);
    run(t, 6.1, 8, () => [0, 1, 0]);
    endColorTake(t);
    expect(rgbToHex(colorAt(g, 0))).toBe('#0000ff');
    expect(rgbToHex(colorAt(g, 7))).toBe('#00ff00');
    expect(shown().map((k) => k[0])).toContain(30);
  });
});
