/**
 * NOTCH BRIDGE rules: the port of stk_bake.parse_lane_name / resolve (the same cases as scripts/notch/tests/test_kit.py),
 * lane names CREATE LANES writes and reads back, and the keys a lane plays — checked against the StruKture Link node's
 * own evaluator (notch/link_core.js, loaded as Notch loads it) so the live link plays what StruKture plays.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { evaluateScalar, exactModeString, sampleKeys, type EvalMood } from './parameterEvaluation';
import type { KfPoint, KfTrack } from './state';
import { findNotchNode, fmtRangeNumber, normalizedValue, suggestedRange, notchLaneKeys, notchLaneKeysInfo, notchLaneName, notchLanes, notchLanesBody, parseNotchLaneName, resolveNotchLanes, siblingPath, type NotchNode, type NotchProperty } from './notchBridge';

const prop = (name: string, o: Partial<NotchProperty> = {}): NotchProperty => ({
  group: 'Attributes', name, channels: 1, value: '0.500000', keys: 0, wholeNumber: false, ambiguous: false, exposed: null, range: [0, 1], rangeFrom: 'default 0..1', drivenBy: [], ...o,
});
const NODES: NotchNode[] = [
  { node: 'Orbit Camera', guid: 'E2', visible: true, properties: [prop('Camera Distance', { value: '10.000000', drivenBy: ['OSC Modifier'] }), prop('Rotation Heading', { group: 'Transform' }), prop('Position', { channels: 3 })] },
  { node: 'Light', guid: 'E3', visible: true, properties: [prop('Brightness', { range: [0, 4], rangeFrom: 'exposed range', exposed: { label: 'Glow', min: '0', max: '4' } }), prop('Mode', { value: '2', wholeNumber: true })] },
  { node: 'Bloom', guid: 'E4', visible: true, properties: [prop('Amount', { group: 'Pre'}), prop('Amount', { group: 'Post' })] },
];

/** notch/link_core.js as the node runs it (ES5; its sample() needs nothing of Notch). */
function linkCore(): { sample: (keys: unknown[], b: number) => number } {
  const code = readFileSync(resolve(process.cwd(), '../notch/link_core.js'), 'utf8');
  // eslint-disable-next-line @typescript-eslint/no-implied-eval
  return new Function('Log', `${code}; return STKLink;`)(() => undefined) as { sample: (keys: unknown[], b: number) => number };
}

const track = (keys: KfPoint[], o: Partial<KfTrack> = {}): KfTrack => ({ id: 'k1', name: 'Light › Brightness', addr: '', color: '#fff', smooth: true, keys, ...o });

describe('lane names (stk_bake.parse_lane_name)', () => {
  it('reads node, group, property and range as the helper does', () => {
    expect(parseNotchLaneName('Orbit Camera › Camera Distance [16..6]')).toEqual({ node: 'Orbit Camera', group: null, property: 'Camera Distance', range: [16, 6] });
    expect(parseNotchLaneName('Orbit Camera › Transform › Rotation Heading [-0.7..0.7]')).toEqual({ node: 'Orbit Camera', group: 'Transform', property: 'Rotation Heading', range: [-0.7, 0.7] });
    expect(parseNotchLaneName('Light > Brightness')).toEqual({ node: 'Light', group: null, property: 'Brightness', range: null });
    expect(parseNotchLaneName('MIDI·SNARE')).toBeNull();
    expect(parseNotchLaneName('A :: B / C › D [0,1]')).toEqual({ node: 'A › B', group: 'C', property: 'D', range: [0, 1] });
    expect(parseNotchLaneName('Light › Brightness [1e-3 to 2.5]')?.range).toEqual([0.001, 2.5]);
    // a range that is not two numbers stays part of the name, as float() refusing it leaves it in Python
    expect(parseNotchLaneName('Light › Brightness [1e..2]')).toEqual({ node: 'Light', group: null, property: 'Brightness [1e..2]', range: null });
  });

  it('CREATE LANES names read back as the same property', () => {
    const name = notchLaneName('Orbit Camera', NODES[0].properties[0], 16, 6);
    expect(name).toBe('Orbit Camera › Camera Distance [16..6]');
    const amb = notchLaneName('Bloom', { ...NODES[2].properties[1], ambiguous: true }, 0, 1);
    expect(amb).toBe('Bloom › Post › Amount [0..1]');
    const r = resolveNotchLanes(NODES, [{ id: 'a', name }, { id: 'b', name: amb }]);
    expect(r.bindings.map((b) => [b.node, b.group, b.property, b.lo, b.hi])).toEqual([['Orbit Camera', 'Attributes', 'Camera Distance', 16, 6], ['Bloom', 'Post', 'Amount', 0, 1]]);
    expect(fmtRangeNumber(0.1 + 0.2)).toBe('0.3');
    expect(fmtRangeNumber(-0)).toBe('0');
  });
});

describe('lanes to properties (stk_bake.resolve)', () => {
  it('binds by name with the lane range, else the exposed range, else 0..1', () => {
    const r = resolveNotchLanes(NODES, [
      { id: '1', name: 'Orbit Camera › Camera Distance [16..6]' },
      { id: '2', name: 'light › brightness' },
      { id: '3', name: 'Light › Mode' },
      { id: '4', name: 'Intensity' },
    ]);
    expect(r.bindings).toHaveLength(3);
    expect(r.bindings[0]).toMatchObject({ lo: 16, hi: 6, rangeFrom: 'lane name', drivenBy: ['OSC Modifier'] });
    expect(r.bindings[1]).toMatchObject({ node: 'Light', property: 'Brightness', lo: 0, hi: 4, rangeFrom: 'exposed range' });
    expect(r.bindings[2]).toMatchObject({ property: 'Mode', integer: true });
    expect(r.unmatched).toEqual([]);
  });

  it('says what does not bind', () => {
    const r = resolveNotchLanes(NODES, [
      { id: '1', name: 'Nope › Thing' },
      { id: '2', name: 'Bloom › Amount' },
      { id: '3', name: 'Orbit Camera › Position' },
      { id: '4', name: 'Orbit Camera › Zoom' },
    ]);
    expect(r.bindings).toEqual([]);
    expect(r.unmatched).toEqual(['Nope › Thing']);
    expect(r.problems[0]).toContain('name the group');
    expect(r.problems[1]).toContain('3 channels');
    expect(r.problems[2]).toContain('no number properties');
  });

  it('finds nodes exactly first, then loosely when only one matches', () => {
    expect(findNotchNode(NODES, 'orbit-camera')?.guid).toBe('E2');
    expect(findNotchNode([...NODES, { ...NODES[0], node: 'Orbit  Camera', guid: 'E9' }], 'orbitcamera')).toBeNull();
  });

  it('offers a range that holds the saved value: exposed, else 0..1, else a round number about twice it', () => {
    expect(suggestedRange(prop('A', { value: '10.304', range: [16, 6], rangeFrom: 'exposed range' }))).toEqual({ lo: 16, hi: 6, from: 'exposed range' });
    expect(suggestedRange(prop('B', { value: '0.700' }))).toMatchObject({ lo: 0, hi: 1 });
    expect(suggestedRange(prop('C', { value: '10.304' }))).toMatchObject({ lo: 0, hi: 25, from: 'around the saved value' });
    expect(suggestedRange(prop('D', { value: '2.623' }))).toMatchObject({ lo: 0, hi: 6 });
    expect(suggestedRange(prop('E', { value: '5.000' }))).toMatchObject({ lo: 0, hi: 10 });
    expect(suggestedRange(prop('F', { value: '-3' }))).toMatchObject({ lo: -6, hi: 0 });
    expect(suggestedRange(prop('G', { value: '0.003', channels: 1 }))).toMatchObject({ lo: 0, hi: 1 });
    // a lane named without a range keeps the helper's rule (stk_bake.default_range): 0..1 here
    expect(resolveNotchLanes([{ node: 'N', guid: 'g', visible: true, properties: [prop('C', { value: '10.304' })] }], [{ id: '1', name: 'N › C' }]).bindings[0]).toMatchObject({ lo: 0, hi: 1 });
  });

  it('puts the new key at the saved value on the range', () => {
    expect(normalizedValue({ value: '10.000000' }, 16, 6)).toBeCloseTo(0.6, 12);
    expect(normalizedValue({ value: '99' }, 0, 1)).toBe(1);
    expect(normalizedValue({ value: 'x' }, 0, 1)).toBe(0);
  });
});

describe('the keys a lane plays', () => {
  const keys: KfPoint[] = [[0, 0.1], [4, 0.9, 'easein'], [8, 0.2, 'bend:0.400'], [12, 0.7, 'ease:0.5,2'], [16, 0.3, 'stepped'], [18, 0.8], [18, 0.1], [24, 0.6]];

  it('spells every mode out, so the node in Notch plays the lane exactly', () => {
    const core = linkCore();
    for (const smooth of [true, false]) {
      const tr = track(keys, { smooth });
      const out = notchLaneKeys(tr, []);
      expect(out).toHaveLength(keys.length);
      expect(out.every((k) => typeof k[2] === 'string' && k[2] !== '')).toBe(true);
      for (let b = -1; b <= 26; b += 0.0625) expect(core.sample(out, b)).toBeCloseTo(sampleKeys(keys, b, smooth), 12);
    }
  });

  it('applies the moods that are up: exactly when they move values in a straight line, in steps where they clamp', () => {
    const core = linkCore();
    const tr = track(keys);
    const gentle: EvalMood[] = [{ weight: 0.5, mods: { 'name:light › brightness': { gain: 0.8, offset: 0.05, invert: true } } }];
    const g = notchLaneKeys(tr, gentle);
    expect(g).toHaveLength(keys.length);
    for (let b = 0; b <= 24; b += 0.03125) expect(core.sample(g, b)).toBeCloseTo(evaluateScalar(tr, { beatDur: 0.5 }, gentle, b * 0.5), 12);

    const clamping: EvalMood[] = [{ weight: 1, mods: { 'name:light › brightness': { gain: 2, offset: -0.3, invert: false } } }];
    const c = notchLaneKeys(tr, clamping);
    expect(c.length).toBeGreaterThan(keys.length);
    for (let b = 0; b <= 24; b += 0.03125) expect(Math.abs(core.sample(c, b) - evaluateScalar(tr, { beatDur: 0.5 }, clamping, b * 0.5))).toBeLessThan(0.02);
    // the cut on beat 18 is still a cut, and a mood with its fader down changes nothing
    expect(notchLaneKeys(tr, [{ ...clamping[0], weight: 0 }])).toEqual(notchLaneKeys(tr, []));
  });

  it('serves a body whose version follows its content', () => {
    const tr = track([[0, 0], [4, 1]]);
    const binding = resolveNotchLanes(NODES, [tr]).bindings;
    const song = { id: 's', name: 'Song', durationSec: 120, beatDur: 0.5, tempoMap: [{ start: 0, bpm: 120 }, { start: 30, bpm: 90 }] };
    const a = notchLanesBody(song, [tr], binding, []);
    const b = notchLanesBody(song, [tr], binding, []);
    expect(a.version).toBe(b.version);
    const body = JSON.parse(a.body) as { version: string; song: { bpmExact: number; tempoMap: unknown[] }; lanes: { keys: unknown[] }[]; bindings: { lo: number; hi: number }[] };
    expect(body.version).toBe(a.version);
    expect(body.song.bpmExact).toBe(120);
    expect(body.song.tempoMap).toEqual([{ start: 0, bpm: 120 }, { start: 30, bpm: 90 }]);
    expect(body.lanes[0].keys).toEqual([[0, 0, 'smooth'], [4, 1, 'smooth']]);
    expect(body.bindings[0]).toMatchObject({ lo: 0, hi: 4 });
    expect(notchLanesBody(song, [track([[0, 0], [4, 0.5]])], binding, []).version).not.toBe(a.version);
  });

  it('keeps the live body byte for byte as it was before the lanes feed shared its keys [0.41.0]', () => {
    // a bend, an ease and a mood that clamps inside a segment: the Notch body's version was captured before
    // notchLaneKeysInfo took a speller, and must never move (a Notch project baked earlier plays the same version)
    const tr = track([[0, 0.1], [4, 0.9, 'bend:0.12349999'], [8, 0.3, 'ease:1.5,0'], [12, 0.7, 'easein'], [16, 0.2]]);
    const binding = resolveNotchLanes(NODES, [tr]).bindings;
    const song = { id: 's', name: 'Song', durationSec: 120, beatDur: 0.5, tempoMap: [{ start: 0, bpm: 120 }, { start: 30, bpm: 90 }] };
    const clamping: EvalMood[] = [{ weight: 0.8, mods: { 'name:light › brightness': { gain: 2, offset: -0.3, invert: false } } }];
    expect(notchLaneKeys(tr, clamping).length).toBeGreaterThan(tr.keys.length);        // (the mood does clamp: steps)
    expect(notchLanesBody(song, [tr], binding, clamping).version).toBe('vb1ea22cc');
  });

  it('spells the keys the way it is told and counts the segments it stepped [0.41.0]', () => {
    const tr = track([[0, 0.1], [4, 0.9, 'bend:0.12349999'], [8, 0.3, 'ease:7,-2'], [12, 0.7]]);
    expect(notchLaneKeysInfo(tr, [])).toEqual({ keys: notchLaneKeys(tr, []), resampled: 0 });
    expect(notchLaneKeys(tr, []).map((k) => k[2])).toEqual(['smooth', 'bend:0.123', 'ease:7,-2', 'smooth']);
    expect(notchLaneKeys(tr, [], exactModeString).map((k) => k[2])).toEqual(['smooth', 'bend:0.12349999', 'ease:3,0', 'smooth']);
    const clamping: EvalMood[] = [{ weight: 1, mods: { 'name:light › brightness': { gain: 2, offset: -0.3, invert: false } } }];
    const info = notchLaneKeysInfo(tr, clamping, exactModeString);
    expect(info.resampled).toBeGreaterThan(0);
    expect(info.keys.length).toBeGreaterThan(tr.keys.length);
    expect(notchLanes([tr], resolveNotchLanes(NODES, [tr]).bindings, [], exactModeString)[0].keys[1][2]).toBe('bend:0.12349999');
  });
});

describe('outputs', () => {
  it('sit beside the project with a suffix', () => {
    expect(siblingPath('C:\\Shows\\Tour\\Main.dfx', '_WORK')).toBe('C:\\Shows\\Tour\\Main_WORK.dfx');
    expect(siblingPath('/shows/main.v2.dfx', '_BAKED')).toBe('/shows/main.v2_BAKED.dfx');
    expect(siblingPath('C:\\Shows\\Main_BAKED.dfx', '', '.mp4')).toBe('C:\\Shows\\Main_BAKED.mp4');
  });
});
