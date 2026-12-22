/**
 * The color strip: a second way to key a color, on the same R / G / B lanes. A color key is the R, G and B keys on one
 * beat; the strip and the picker read and write those keys, so routes, bridges, exports and saves see ordinary lanes.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { addColorKey, addColorKeys, addColorParameter, alphaLane, beginColorEdit, canStrip, cancelColorEdit, colorAt, colorKeyMode, colorKeys, colorLanes, colorKeysHolding, endColorEdit, hasStrip, hexToRgb, hsvToRgb, layColorEdit, liftForHue, rgbToHex, rgbToHsv, setColorKeyMode, setColorStrip, stripPixels, trueColor, type Rgb } from './kfColor';
import { cloneWithFreshIds, createParameters, findGroup, kfRows, layoutKfRows, patchGroup, sanitizeGroups, KF_GROUP_ROW_PX, KF_STRIP_ROW_PX } from './parameterGroups';
import { refreshKeyframes, trackValueAt } from './keyframes';
import { pushUndo, redo, undo, undoDepth } from './notes';
import { applyRecordToSong, recordFromSong } from './library';
import { allSongData, E, setActiveSong, songDataFor, type KfPoint, type ParameterGroup } from './state';
import { routeVal } from './routing';
import { skinColour, skinVarsIn } from '@/theme/skin';
import type { Analysis } from './analysis';

const A = () => ({ beatDur: 0.5, dur: 60, totalBeats: 120, beats: [], downbeats: [], sections: [] }) as unknown as Analysis;

function startSong(id = 'song_a') {
  const d = songDataFor(id);
  d.kfTracks = []; d.paramGroups = []; d.kfGroups = []; d.analysis = A();
  setActiveSong(id);
}

/** A color "Wash" with the strip on and these R / G / B keys. */
function wash(r: KfPoint[] = [], g: KfPoint[] = [], b: KfPoint[] = [], constants = [0, 0, 0, 1]): ParameterGroup {
  const { created } = createParameters([{ label: 'Wash', kind: 'color', linkKeyEdits: true, components: ['R', 'G', 'B', 'A'].map((label, i) => ({ label, constantValue: constants[i] })) }], { undo: false });
  const grp = created[0];
  [r, g, b].forEach((keys, i) => { E.kfTracks.find((t) => t.id === grp.components[i].scalarTrackId)!.keys = keys.map((k) => [...k] as KfPoint); });
  setColorStrip(grp.id, true);
  return findGroup(grp.id)!;
}
const keysOf = (g: ParameterGroup) => colorLanes(g).map((t) => t.keys.map((k) => [k[0], k[1]]));
/** The parameter's lanes in a LOCKED KEYFRAMES group. */
function lock(g: ParameterGroup) {
  E.kfGroups = [{ id: 'f1', name: 'Lights', color: '#7dd8ff', locked: true }];
  songDataFor(E.songId!).kfGroups = E.kfGroups;
  for (const c of g.components) E.kfTracks.find((t) => t.id === c.scalarTrackId)!.group = 'f1';
  refreshKeyframes();
}

beforeEach(() => { allSongData().clear(); setActiveSong(null); startSong(); });

describe('color numbers', () => {
  it('goes from RGB to hue, saturation and brightness and back', () => {
    const cases: [Rgb, [number, number, number]][] = [[[1, 0, 0], [0, 1, 1]], [[0, 1, 0], [1 / 3, 1, 1]], [[0, 0, 1], [2 / 3, 1, 1]], [[0.5, 0.5, 0.5], [0, 0, 0.5]], [[1, 0.5, 0], [30 / 360, 1, 1]], [[0.25, 0, 0.5], [270 / 360, 1, 0.5]]];
    for (const [rgb, [h, s, v]] of cases) {
      const hsv = rgbToHsv(rgb);
      expect(hsv.h).toBeCloseTo(h, 6); expect(hsv.s).toBeCloseTo(s, 6); expect(hsv.v).toBeCloseTo(v, 6);
      hsvToRgb(hsv).forEach((c, i) => expect(c).toBeCloseTo(rgb[i], 6));
    }
  });

  it('keeps the hue the picker was on when the color has none: black and grey say no hue', () => {
    const was = { h: 0.6, s: 0.8, v: 1 };
    expect(rgbToHsv([0.4, 0.4, 0.4], was)).toEqual({ h: 0.6, s: 0, v: 0.4 });
    expect(rgbToHsv([0, 0, 0], was)).toEqual({ h: 0.6, s: 0.8, v: 0 });
    expect(rgbToHsv([1, 0, 0], was).h).toBe(0);
  });

  it('a hue picked on black, white or grey shows that hue: there is nothing to turn otherwise', () => {
    expect(liftForHue({ h: 0, s: 0, v: 0 })).toEqual({ h: 0, s: 1, v: 1 });
    expect(liftForHue({ h: 0, s: 0, v: 1 })).toEqual({ h: 0, s: 1, v: 1 });
    expect(liftForHue({ h: 0.2, s: 0.5, v: 0.4 })).toEqual({ h: 0.2, s: 0.5, v: 0.4 });
  });

  it('reads and writes hex, short and long, with or without the #', () => {
    expect(rgbToHex([1, 0.5, 0])).toBe('#ff8000');
    expect(hexToRgb('#ff8000')!.map((v) => Math.round(v * 255))).toEqual([255, 128, 0]);
    expect(hexToRgb(' F80 ')!.map((v) => Math.round(v * 255))).toEqual([255, 136, 0]);
    for (const bad of ['', '#12', '#gggggg', 'red', '#1234567']) expect(hexToRgb(bad)).toBeNull();
  });

  it('every 8-bit value survives the keys (stored to 1/1000)', () => {
    const g = wash();
    for (const n of [1, 77, 128, 200, 254]) {
      const e = beginColorEdit(g.id, { selected: new Set(), beat: 4, snap: false })!;
      layColorEdit(e, [n / 255, n / 255, n / 255]); endColorEdit(e);
      expect(rgbToHex(colorAt(findGroup(g.id)!, 4))).toBe(rgbToHex([n / 255, n / 255, n / 255]));
      undo();
    }
  });
});

describe('the strip switch', () => {
  it('is for a color, a vec3 and a vec4 — never a float or a vec2', () => {
    const { created } = createParameters((['float', 'vec2', 'vec3', 'vec4', 'color'] as const).map((kind, i) => ({ label: `P${i}`, kind, components: Array.from({ length: [1, 2, 3, 4, 4][i] }, (_, n) => ({ label: String(n), constantValue: 0 })) })));
    expect(created.map(canStrip)).toEqual([false, false, true, true, true]);
    setColorStrip(created[1].id, true);
    expect(hasStrip(findGroup(created[1].id)!)).toBe(false);
  });

  it('is off until switched on, and is a view: no undo step, allowed while LOCKED', () => {
    const { created } = createParameters([{ label: 'Tint', kind: 'vec3', components: ['X', 'Y', 'Z'].map((label) => ({ label, constantValue: 0 })) }]);
    const id = created[0].id;
    expect(hasStrip(findGroup(id)!)).toBe(false);
    expect('colorStrip' in findGroup(id)!).toBe(false);                        // a project without one saves as it did
    const depth = undoDepth();
    lock(findGroup(id)!);
    setColorStrip(id, true);
    expect(hasStrip(findGroup(id)!)).toBe(true);
    expect(undoDepth()).toBe(depth);
    setColorStrip(id, false);
    expect('colorStrip' in findGroup(id)!).toBe(false);
  });

  it('is saved, loaded, copied to another song and kept by the load-time repair', () => {
    const g = wash([[0, 1]], [[0, 0]], [[0, 0]]);
    const song = { id: 'song_a', name: 'Glass Harbor', dur: 60, source: 'glass-harbor.wav' } as never;
    const rec = JSON.parse(JSON.stringify(recordFromSong(song, songDataFor('song_a'), { sha256: 'a'.repeat(64), size: 1, durationSec: 60 } as never)));
    startSong('song_b');
    applyRecordToSong(rec, songDataFor('song_b'));
    expect(songDataFor('song_b').paramGroups[0].colorStrip).toBe(true);
    const copy = cloneWithFreshIds(songDataFor('song_a').kfTracks, songDataFor('song_a').paramGroups);
    expect(copy.groups[0].colorStrip).toBe(true);
    expect(copy.groups[0].id).not.toBe(g.id);
    expect(sanitizeGroups([{ ...g, colorStrip: 'yes' as never }], songDataFor('song_a').kfTracks)[0].colorStrip).toBeUndefined();
  });

  it('an undo of an older edit does not switch the strip off, and a redo still runs after a switch', () => {
    const g = wash([[0, 1]], [[0, 0]], [[0, 0]]);
    setColorStrip(g.id, false);
    pushUndo({ label: 'x' });
    colorLanes(findGroup(g.id)!)[0].keys = [[0, 0.5]];
    setColorStrip(g.id, true);
    expect(undo()).toBe(true);
    expect(hasStrip(findGroup(g.id)!)).toBe(true);
    setColorStrip(g.id, false);
    expect(redo()).toBe(true);
    expect(colorLanes(findGroup(g.id)!)[0].keys[0][1]).toBe(0.5);
    expect(hasStrip(findGroup(g.id)!)).toBe(false);
  });

  it('gives the header its own height, open or collapsed, and leaves every other header as it was', () => {
    const g = wash();
    expect(layoutKfRows(kfRows(), 600).rows[0].h).toBe(KF_STRIP_ROW_PX);
    patchGroup(g.id, { collapsed: true }, false);
    expect(layoutKfRows(kfRows(), 600).rows.map((r) => r.h)).toEqual([KF_STRIP_ROW_PX]);
    setColorStrip(g.id, false);
    expect(layoutKfRows(kfRows(), 600).rows.map((r) => r.h)).toEqual([600]);
    patchGroup(g.id, { collapsed: false }, false);
    expect(layoutKfRows(kfRows(), 600).rows[0].h).toBe(KF_GROUP_ROW_PX);
  });
});

describe('+ COLOR', () => {
  it('makes a color the exports take: R G B A, alpha 1, sRGB straight, linked, strip on, one undo step', () => {
    const depth = undoDepth();
    const g = addColorParameter()!;
    expect(g).toMatchObject({ label: 'Color', kind: 'color', linkKeyEdits: true, colorStrip: true, colorSemantics: { space: 'sRGB', alpha: 'straight' } });
    expect(g.components.map((c) => [c.label, c.constantValue])).toEqual([['R', 0], ['G', 0], ['B', 0], ['A', 1]]);
    expect(E.kfTracks.map((t) => t.name)).toEqual(['Color R', 'Color G', 'Color B', 'Color A']);
    expect(undoDepth()).toBe(depth + 1);
    expect(addColorParameter()!.label).toBe('Color 2');
    undo(); undo();
    expect(E.paramGroups).toEqual([]);
    expect(E.kfTracks).toEqual([]);
  });

  it('goes into the KEYFRAMES group asked for, and never into a LOCKED one', () => {
    E.kfGroups = [{ id: 'f1', name: 'Lights', color: '#7dd8ff' }];
    const g = addColorParameter('f1')!;
    expect(colorLanes(g).every((t) => t.group === 'f1')).toBe(true);
    E.kfGroups = [{ id: 'f1', name: 'Lights', color: '#7dd8ff', locked: true }];
    const depth = undoDepth();
    expect(addColorParameter('f1')).toBeNull();
    expect(undoDepth()).toBe(depth);
  });
});

describe('color keys', () => {
  it('are the R, G and B keys on one beat; a beat only some channels have is marked', () => {
    const g = wash([[0, 1], [8, 0.2]], [[0, 0], [4, 0.6], [8, 0.4]], [[0, 0], [8, 0.8]]);
    const keys = colorKeys(g);
    expect(keys.map((k) => [k.beat, k.full])).toEqual([[0, true], [4, false], [8, true]]);
    expect(keys[0].rgb).toEqual([1, 0, 0]);
    expect(keys[2].rgb).toEqual([0.2, 0.4, 0.8]);
    expect(keys[1].keys.map((k) => !!k)).toEqual([false, true, false]);
    expect(keys[1].rgb).toEqual(colorAt(g, 4));
  });

  it('keys within half a thousandth of a beat are one color key; the two sides of a cut are two', () => {
    const g = wash([[4, 0], [4, 1]], [[4.0003, 0.5], [4.0003, 0]], [[4, 0], [4, 0]]);
    expect(colorKeys(g).map((k) => k.rgb)).toEqual([[0, 0.5, 0], [1, 0, 0]]);
    expect(colorKeys(g).every((k) => k.full)).toBe(true);
  });

  it('can be read for the part on screen alone', () => {
    const many: KfPoint[] = Array.from({ length: 100 }, (_, i) => [i, 0.5]);
    const g = wash(many, many, many);
    expect(colorKeys(g, 10, 12).map((k) => k.beat)).toEqual([10, 11, 12]);
  });

  it('alpha has no part in them', () => {
    const g = wash([[0, 1]], [[0, 0]], [[0, 0]]);
    alphaLane(g)!.keys = [[2, 0.5]];
    expect(colorKeys(g)).toHaveLength(1);
  });

  it('are found from the lanes\' selected keys', () => {
    const g = wash([[0, 1], [8, 1]], [[0, 0], [8, 0]], [[0, 0], [8, 0]]);
    const [first, second] = colorKeys(g);
    expect(colorKeysHolding(g, new Set([second.keys[1]!])).map((k) => k.beat)).toEqual([8]);
    expect(colorKeysHolding(g, new Set([first.keys[0]!, second.keys[2]!])).map((k) => k.beat)).toEqual([0, 8]);
    expect(colorKeysHolding(g, new Set())).toEqual([]);
  });

  it('play their constants while nothing is keyed', () => {
    expect(colorAt(wash([], [], [], [0.1, 0.2, 0.3, 1]), 10)).toEqual([0.1, 0.2, 0.3]);
  });
});

describe('the picker with the song stopped', () => {
  it('sets a key at the playhead on R, G and B — one undo step a drag, and a routed lane plays it', () => {
    const g = wash();
    const depth = undoDepth();
    const e = beginColorEdit(g.id, { selected: new Set(), beat: 8.1, snap: true })!;
    expect(undoDepth()).toBe(depth);                                           // nothing written yet: no step
    layColorEdit(e, [0.2, 0.4, 0.6]);
    layColorEdit(e, [1, 0.5, 0]);
    expect(endColorEdit(e)!.map((k) => k[0])).toEqual([8, 8, 8]);
    expect(undoDepth()).toBe(depth + 1);
    expect(keysOf(g)).toEqual([[[8, 1]], [[8, 0.5]], [[8, 0]]]);
    expect(alphaLane(g)!.keys).toEqual([]);
    expect(trackValueAt(colorLanes(g)[1], 4)).toBe(0.5);
    expect(routeVal('kf:' + colorLanes(g)[1].id, 4, 0)).toBeCloseTo(0.5, 6);
    undo();
    expect(keysOf(findGroup(g.id)!)).toEqual([[], [], []]);
  });

  it('changes the selected color key, wherever the playhead is', () => {
    const g = wash([[0, 1], [8, 0]], [[0, 0], [8, 1]], [[0, 0], [8, 0]]);
    const at8 = colorKeys(g)[1];
    const e = beginColorEdit(g.id, { selected: new Set(at8.keys as KfPoint[]), beat: 3, snap: true })!;
    layColorEdit(e, [0, 0, 1]); endColorEdit(e);
    expect(keysOf(g)).toEqual([[[0, 1], [8, 0]], [[0, 0], [8, 0]], [[0, 0], [8, 1]]]);
    expect(at8.keys[0]).toBe(colorLanes(g)[0].keys[1]);                        // the same keys: a selection on them holds
  });

  it('changes every selected color key', () => {
    const g = wash([[0, 1], [8, 0]], [[0, 0], [8, 1]], [[0, 0], [8, 0]]);
    const e = beginColorEdit(g.id, { selected: new Set(colorKeys(g).map((k) => k.keys[0]!)), beat: 3, snap: true })!;
    layColorEdit(e, [0.5, 0.5, 0.5]); endColorEdit(e);
    expect(keysOf(g)).toEqual([[[0, 0.5], [8, 0.5]], [[0, 0.5], [8, 0.5]], [[0, 0.5], [8, 0.5]]]);
  });

  it('takes the color key already near the playhead instead of adding one a hair away', () => {
    const g = wash([[4, 1]], [[4, 0]], [[4, 0]]);
    const e = beginColorEdit(g.id, { selected: new Set(), beat: 4.05, snap: false })!;
    layColorEdit(e, [0, 1, 0]); endColorEdit(e);
    expect(keysOf(g)).toEqual([[[4, 0]], [[4, 1]], [[4, 0]]]);
  });

  it('fills in the missing channels of a beat only some have', () => {
    const g = wash([[0, 0], [8, 1]], [[4, 0.6]], [[0, 0]]);
    const part = colorKeys(g).find((k) => k.beat === 4)!;
    const e = beginColorEdit(g.id, { selected: new Set([part.keys[1]!]), beat: 0, snap: true })!;
    layColorEdit(e, [0.3, 0.3, 0.3]); endColorEdit(e);
    expect(colorKeys(findGroup(g.id)!).find((k) => k.beat === 4)).toMatchObject({ full: true, rgb: [0.3, 0.3, 0.3] });
  });

  it('leaves the lanes playing as they did on both sides of a key added inside a blend', () => {
    const g = wash([[0, 0, 'linear'], [8, 1]], [[0, 0, 'linear'], [8, 1]], [[0, 0, 'linear'], [8, 1]]);
    const e = beginColorEdit(g.id, { selected: new Set(), beat: 4, snap: true })!;
    layColorEdit(e, [0.5, 0.5, 0.5]); endColorEdit(e);
    expect(colorAt(g, 2)).toEqual([0.25, 0.25, 0.25]);
    expect(colorAt(g, 6)).toEqual([0.75, 0.75, 0.75]);
  });

  it('a drag back to where it started is no edit; one taken back leaves nothing', () => {
    const g = wash([[0, 1]], [[0, 0]], [[0, 0]]);
    const depth = undoDepth(), was = colorLanes(g).map((t) => t.keys);
    const sel = new Set(colorKeys(g)[0].keys as KfPoint[]);
    const e = beginColorEdit(g.id, { selected: sel, beat: 0, snap: true })!;
    layColorEdit(e, [0, 1, 0]); layColorEdit(e, [1, 0, 0]);
    expect(endColorEdit(e)).toBeNull();
    expect(undoDepth()).toBe(depth);
    const e2 = beginColorEdit(g.id, { selected: new Set(), beat: 8, snap: true })!;
    layColorEdit(e2, [0, 1, 0]);
    cancelColorEdit(e2);
    expect(undoDepth()).toBe(depth);
    expect(keysOf(g)).toEqual([[[0, 1]], [[0, 0]], [[0, 0]]]);
    expect(colorLanes(g).map((t) => t.keys)).toEqual(was);
  });

  it('refuses a LOCKED parameter, one without the strip, and a song with no analysis', () => {
    const g = wash([[0, 1]], [[0, 0]], [[0, 0]]);
    setColorStrip(g.id, false);
    expect(beginColorEdit(g.id, { selected: new Set(), beat: 4, snap: true })).toBeNull();
    setColorStrip(g.id, true);
    lock(findGroup(g.id)!);
    const depth = undoDepth();
    expect(beginColorEdit(g.id, { selected: new Set(), beat: 4, snap: true })).toBeNull();
    expect(undoDepth()).toBe(depth);
    E.kfGroups = []; E.A = null;
    expect(beginColorEdit(g.id, { selected: new Set(), beat: 4, snap: true })).toBeNull();
  });

  it('keys alpha on its own, only when its slider is moved', () => {
    const g = wash([[4, 1]], [[4, 0]], [[4, 0]]);
    const e = beginColorEdit(g.id, { selected: new Set(colorKeys(g)[0].keys as KfPoint[]), beat: 0, snap: true, alpha: true })!;
    layColorEdit(e, [0.25]); endColorEdit(e);
    expect(alphaLane(g)!.keys.map((k) => [k[0], k[1]])).toEqual([[4, 0.25]]);    // on the selected color key's beat
    expect(keysOf(g)).toEqual([[[4, 1]], [[4, 0]], [[4, 0]]]);
    const { created } = createParameters([{ label: 'Tint', kind: 'vec3', components: ['X', 'Y', 'Z'].map((label) => ({ label, constantValue: 0 })) }]);
    setColorStrip(created[0].id, true);
    expect(beginColorEdit(created[0].id, { selected: new Set(), beat: 0, snap: true, alpha: true })).toBeNull();
  });
});

describe('alpha on a cut', () => {
  let g: ParameterGroup;
  const alpha = () => E.kfTracks.find((t) => t.id === g.components[3].scalarTrackId)!;
  const lay = (ask: { selected?: KfPoint[]; beat?: number }, v = 0.5) => {
    const e = beginColorEdit(g.id, { selected: new Set(ask.selected ?? []), beat: ask.beat ?? 0, snap: true, alpha: true })!;
    layColorEdit(e, [v]); endColorEdit(e);
    return alpha().keys.map((k) => [k[0], k[1]]);
  };
  beforeEach(() => { g = wash(); alpha().keys = [[10, 0.2], [10, 0.9]]; });

  it('the side selected is the side changed', () => {
    expect(lay({ selected: [alpha().keys[1]] })).toEqual([[10, 0.2], [10, 0.5]]);
    expect(lay({ selected: [alpha().keys[0]] }, 0.1)).toEqual([[10, 0.1], [10, 0.5]]);
  });
  it('at the playhead it is the far side, what plays on — as a color is', () => {
    expect(lay({ beat: 10 })).toEqual([[10, 0.2], [10, 0.5]]);
  });
  it('a color key with no cut of its own takes the far side; the two sides of a color cut take one each', () => {
    colorLanes(g).forEach((t) => { t.keys = [[10, 1]]; });
    expect(lay({ selected: [colorLanes(g)[0].keys[0]] })).toEqual([[10, 0.2], [10, 0.5]]);
    colorLanes(g).forEach((t) => { t.keys = [[10, 1], [10, 0]]; });
    expect(lay({ selected: [colorLanes(g)[0].keys[0]] }, 0.3)).toEqual([[10, 0.3], [10, 0.5]]);
  });
});

describe('several color keys, one channel', () => {
  it('a value left out leaves that channel of each key as it is; a sum is worked out key by key', () => {
    const g = wash([[4, 1], [8, 0]], [[4, 0], [8, 1]], [[4, 0.2], [8, 0.4]]);
    const e = beginColorEdit(g.id, { selected: new Set(colorKeys(g).map((k) => k.keys[0]!)), beat: 0, snap: true })!;
    layColorEdit(e, [null, null, (v) => v + 0.1]); endColorEdit(e);
    expect(colorKeys(g).map((k) => k.rgb)).toEqual([[1, 0, 0.3], [0, 1, 0.5]]);
  });
});

describe('an edit taken back', () => {
  it('leaves a lane someone else rewrote under it as they left it', () => {
    const g = wash([[4, 1]], [[4, 1]], [[4, 1]]);
    const [r, gr] = colorLanes(g);
    const e = beginColorEdit(g.id, { selected: new Set([r.keys[0]]), beat: 0, snap: true })!;
    layColorEdit(e, [0, 0, 0]);
    r.keys = [[4, 0.7], [6, 0.7]];
    cancelColorEdit(e);
    expect(r.keys).toEqual([[4, 0.7], [6, 0.7]]);
    expect(gr.keys).toEqual([[4, 1]]);
  });
});

describe('BLEND and HOLD', () => {
  it('HOLD keeps the color until the next key; BLEND goes back to the lane\'s own', () => {
    const g = wash([[0, 1], [8, 0]], [[0, 0], [8, 1]], [[0, 0], [8, 0]]);
    const k = colorKeys(g)[0];
    expect(colorKeyMode(g, k)).toBe('blend');
    const depth = undoDepth();
    expect(setColorKeyMode(g.id, [k], 'hold')).toBe(true);
    expect(colorAt(g, 7.9)).toEqual([1, 0, 0]);
    expect(colorKeyMode(g, k)).toBe('hold');
    expect(undoDepth()).toBe(depth + 1);
    expect(setColorKeyMode(g.id, [k], 'hold')).toBe(false);                     // already so: no step
    expect(undoDepth()).toBe(depth + 1);
    setColorKeyMode(g.id, [k], 'blend');
    expect(colorAt(g, 4)).toEqual([0.5, 0.5, 0]);
  });

  it('BLEND leaves an ease as it is, and a channel apart from the others reads as mixed', () => {
    const g = wash([[0, 1, 'easein'], [8, 0]], [[0, 0, 'stepped'], [8, 1]], [[0, 0, 'linear'], [8, 0]]);
    const k = colorKeys(g)[0];
    expect(colorKeyMode(g, k)).toBe('mixed');
    setColorKeyMode(g.id, [k], 'blend');
    expect(colorLanes(g).map((t) => t.keys[0][2])).toEqual(['easein', 'smooth', 'linear']);
  });
});

describe('the strip\'s pixels', () => {
  it('look a keyless lane\'s constant up once, not at every column', () => {
    const g = wash();
    let reads = 0;
    for (const c of findGroup(g.id)!.components) Object.defineProperty(c, 'constantValue', { get: () => { reads++; return 0.2; }, configurable: true });
    expect([...stripPixels(findGroup(g.id)!, 500, (x) => x / 10).slice(0, 4)]).toEqual([51, 51, 51, 255]);
    expect(reads).toBeLessThan(10);
  });

  it('are the colors the lanes play, one a column', () => {
    const g = wash([[0, 1, 'linear'], [10, 0]], [[0, 0, 'linear'], [10, 1]], [[0, 0], [10, 0]]);
    const px = stripPixels(g, 11, (x) => x);
    expect([...px.slice(0, 4)]).toEqual([255, 0, 0, 255]);
    expect([...px.slice(5 * 4, 5 * 4 + 4)]).toEqual([128, 128, 0, 255]);
    expect([...px.slice(10 * 4)]).toEqual([0, 255, 0, 255]);
  });
});

describe('a color key added at a beat (a double-click on the strip)', () => {
  it('completes a beat where only one channel has a cut: both sides, playing as they did', () => {
    const g = wash([[4, 1], [4, 0]], [[0, 0, 'linear'], [8, 1]]);
    expect(addColorKeys(g.id, [4])).toHaveLength(6);
    expect(colorKeys(g, 4, 4).map((k) => [k.full, k.rgb])).toEqual([[true, [1, 0.5, 0]], [true, [0, 0.5, 0]]]);
    expect(addColorKeys(g.id, [4])).toBeNull();                        // (a full cut takes no third key)
  });

  it('is an R, a G and a B key at the color playing there: nothing plays differently, one undo step', () => {
    const g = wash([[0, 1], [8, 0]], [[0, 0, 'linear'], [8, 1]], [[0, 0.2, 'easein'], [8, 0.6]]);
    const before = [1, 2, 3, 4, 5, 6, 7].map((b) => colorAt(g, b));
    const depth = undoDepth();
    const made = addColorKey(g.id, 4)!;
    expect(made.map((k) => k[0])).toEqual([4, 4, 4]);
    expect(colorKeys(g).map((k) => [k.beat, k.full])).toEqual([[0, true], [4, true], [8, true]]);
    [1, 2, 3, 4, 5, 6, 7].forEach((b, i) => colorAt(g, b).forEach((v, c) => expect(v).toBeCloseTo(before[i][c], 2)));
    expect(undoDepth()).toBe(depth + 1);
    expect(alphaLane(g)!.keys).toEqual([]);
  });

  it('fills a beat where only some channels have a key', () => {
    const g = wash([[0, 1], [4, 0.5], [8, 0]], [[0, 0], [8, 1]], [[0, 0], [8, 0]]);
    expect(colorKeys(g).map((k) => k.full)).toEqual([true, false, true]);
    const red = colorLanes(g)[0].keys[1];
    expect(addColorKey(g.id, 4)).toContain(red);
    expect(colorKeys(g).map((k) => k.full)).toEqual([true, true, true]);
  });

  it('on a color key already there hands it back with no step; on a cut it adds nothing', () => {
    const g = wash([[0, 1], [4, 1], [4, 0]], [[0, 0], [4, 0], [4, 1]], [[0, 0], [4, 0], [4, 0]]);
    const depth = undoDepth();
    expect(addColorKey(g.id, 0)).toEqual(colorKeys(g)[0].keys);
    expect(addColorKey(g.id, 4)).toBeNull();
    expect(undoDepth()).toBe(depth);
    expect(keysOf(g)[0]).toHaveLength(3);
  });

  it('refuses a LOCKED group', () => {
    const g = wash([[0, 1]], [[0, 0]], [[0, 0]]);
    lock(g);
    expect(addColorKey(g.id, 4)).toBeNull();
    expect(keysOf(g)[0]).toHaveLength(1);
  });
});

describe('a color the song plays', () => {
  it('is drawn as it is in every skin: LIGHT and MIDDAY map the app\'s own colors, not this one', () => {
    const css = trueColor([1, 0.5, 0]);
    for (const skin of ['light', 'midday'] as const) expect(skinColour(css, skin)).toBe(css);
    expect(skinVarsIn(`linear-gradient(to right, ${css}, ${trueColor([0, 0, 0])})`)).toBe(`linear-gradient(to right, ${css}, ${trueColor([0, 0, 0])})`);
  });
});
