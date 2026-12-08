import { describe, expect, it } from 'vitest';
import type { KfTrack } from './state';
import {
  bakeVersion, copyNameOf, defaultChoices, defaultRange, designerOscName, isCopyTrack, isLiveExpression, liveAddress, liveExpression, matchTrack, resolveBindings,
  sanitizeDisguiseRecord, songBpmOf, suggestFields, tempoNote,
  type D3Track, type D3TrackSummary,
} from './disguiseBridge';
import { asciiJson, pyCallScript } from './disguisePython';
import { designerMessage } from './disguiseApi';

const lane = (id: string, name: string): KfTrack => ({ id, name, addr: '', color: '#fff', smooth: false, keys: [[0, 0.5, 'linear']] });
const summary = (name: string, path = `objects/track/${name}.apx`): D3TrackSummary => ({ path, name, uid: name, bpm: 120, steadyBpm: true, lengthBeats: 400, lengthSec: 200, layers: 1 });
const TRACK: D3Track = {
  ...summary('fathom'), layerList: [
    { name: 'Screen', uid: 'l1', module: 'VideoModule', tStart: 0, tEnd: 400, fields: [
      { name: 'brightness', label: 'Brightness', type: 'float', kind: 'float', keys: 1, expression: '', range: { min: 0, max: 1, default: 1, step: 0.001 } },
      { name: 'hue shift', label: 'hue shift', type: 'float', kind: 'float', keys: 1, expression: '', range: { min: -360, max: 360, default: 0, step: 1 } },
      { name: 'blendMode', label: 'Blend mode', type: 'uint', kind: 'enum', keys: 1, expression: '', range: null, options: ['Over', 'Alpha', 'Add'] },
      { name: 'mapping', label: 'mapping', type: 'Projection::RP', kind: 'resource', keys: 1, expression: '', range: null, options: [{ path: 'objects/p/a.apx', name: 'a' }, { path: '', name: 'feed' }] },
      { name: 'label', label: 'label', type: 'string', kind: 'other', keys: 1, expression: '', range: null },
    ] },
  ],
};

describe('disguiseBridge — the song’s track', () => {
  it('matches by letters and digits, never a bake copy, and only when one track answers', () => {
    const tracks = [summary('fathom'), summary('fathom - strukture', 'objects/track/fathom - StruKture.apx'), summary('encore')];
    expect(matchTrack('FATHOM', tracks)?.name).toBe('fathom');
    expect(matchTrack('Encore!', tracks)?.name).toBe('encore');
    expect(matchTrack('Nothing', tracks)).toBeNull();
    expect(matchTrack('fathom', [summary('fathom a'), summary('fathom b')])).toBeNull();
    expect(isCopyTrack(tracks[1])).toBe(true);
    expect(isCopyTrack(tracks[0])).toBe(false);
    expect(copyNameOf('fathom')).toBe('fathom - StruKture');
  });
});

describe('disguiseBridge — bindings', () => {
  it('a saved binding wins; a "Layer › field [lo..hi]" name binds; problems are said', () => {
    const lanes = [lane('a', 'Screen › brightness [0..0.5]'), lane('b', 'Hue'), lane('c', 'Screen › Blend mode'), lane('d', 'Nope › x'), lane('e', 'plain')];
    const rec = { startBeat: 0, bindings: [{ id: 'x', laneId: 'b', layer: 'Screen', field: 'hue shift', kind: 'value' as const, lo: -360, hi: 360 }, { id: 'y', laneId: 'e', layer: 'Screen', field: 'gone', kind: 'value' as const, lo: 0, hi: 1 }] };
    const r = resolveBindings(rec, lanes, TRACK);
    expect(r.rows.map((x) => [x.lane.id, x.from, x.binding.field, x.binding.kind, x.binding.lo, x.binding.hi, x.problem ?? null])).toEqual([
      ['a', 'name', 'brightness', 'value', 0, 0.5, null],
      ['b', 'saved', 'hue shift', 'value', -360, 360, null],
      ['c', 'name', 'blendMode', 'choice', 0, 1, null],
      ['e', 'saved', 'gone', 'value', 0, 1, 'no field "gone" on Screen'],
    ]);
    expect(r.rows[2].binding.choices?.map((c) => c.label)).toEqual(['Over', 'Alpha', 'Add']);
    expect(r.unmatched).toEqual(['Nope › x']);
  });

  it('ranges and choices come from Designer: a field with no range is 0..1, a resource without a path is left out', () => {
    expect(defaultRange(TRACK.layerList[0].fields[1])).toEqual([-360, 360]);
    expect(defaultRange({ range: null })).toEqual([0, 1]);
    expect(defaultChoices(TRACK.layerList[0].fields[3])).toEqual([{ label: 'a', value: 'objects/p/a.apx' }]);
  });

  it('suggests the field a lane’s name says', () => {
    expect(suggestFields('Screen Brightness', TRACK)[0]).toMatchObject({ field: { name: 'brightness' }, score: 3 });
  });

  it('a saved record survives a round trip without the lanes the song lost', () => {
    const raw = { track: { path: 'objects/track/fathom.apx', name: 'fathom' }, startBeat: 8, bindings: [{ id: 'x', laneId: 'a', layer: 'L', field: 'f', kind: 'choice', lo: 0, hi: 1, choices: [{ label: 'Over', value: 0 }] }, { id: 'z', laneId: 'gone', layer: 'L', field: 'f' }],
      live: { path: 'objects/track/fathom.apx', prev: { 'L|f': 'self' } }, bake: { at: '2026-11-01', copyPath: 'p', keysVersion: 'v', keys: 3 } };
    const r = sanitizeDisguiseRecord(raw, [lane('a', 'x')])!;
    expect(r.bindings.map((b) => b.laneId)).toEqual(['a']);
    expect(r.bindings[0].choices).toEqual([{ label: 'Over', value: 0 }]);
    expect(r.live?.prev).toEqual({ 'L|f': 'self' });
    expect(r.bake).toMatchObject({ copyPath: 'p', keys: 3, fields: 0 });
    expect(sanitizeDisguiseRecord({}, [])).toBeUndefined();
  });
});

describe('disguiseBridge — LIVE and the bake fingerprint', () => {
  it('a Designer track at another BPM than the song is said, with what it means (keys go by time; only the bars are off)', () => {
    expect(songBpmOf(60 / 128.6)).toBe(128.6);
    expect(songBpmOf(0)).toBeNull();
    expect(tempoNote(60, 128.6)).toMatch(/^the song is 128\.6 BPM — keys and FOLLOW go by time, so they play on time; give this track 128\.6 BPM in Designer/);
    expect(tempoNote(128.6, 128.6)).toBe('');
    expect(tempoNote(128.62, 128.6)).toBe('');
    expect(tempoNote(120, null)).toBe('');
  });

  it('addresses and expressions', () => {
    expect(liveAddress({ id: 'k', name: 'Screen › brightness [0..1]' })).toBe('/strukture/screen_brightness');
    expect(liveAddress({ id: 'k9', name: '!!' })).toBe('/strukture/k9');
    expect(liveAddress({ id: 'kt_ac65-54cd', name: '··' })).toBe('/strukture/kt_ac65_54cd');   // no "-": Designer would read a minus
    // Designer names the OSC address /strukture/a "osc:strukture.a": a slash in an expression is a division
    expect(liveExpression({ lo: 0, hi: 1 }, '/strukture/a')).toBe('osc:strukture.a');
    expect(liveExpression({ lo: -4, hi: 4 }, '/strukture/a')).toBe('-4 + 8 * osc:strukture.a');
    expect(liveExpression({ lo: 1, hi: 0 }, '/strukture/a')).toBe('1 + (-1) * osc:strukture.a');
    expect(designerOscName('/strukture/1a_kick')).toBe('osc:strukture.1a_kick');
    expect(designerOscName('/zz/deep/three')).toBe('osc:zz.deep.three');
    expect(isLiveExpression('-45 + 90 * osc:strukture.spin')).toBe(true);
    expect(isLiveExpression('osc:/strukture/spin')).toBe(true);
    expect(isLiveExpression('self * 0.5 + osc:desk.fader1')).toBe(false);
  });

  it('the fingerprint moves with a key, a binding or START AT', () => {
    const base = { lanes: [lane('a', 'x')], bindings: [], moods: [], timing: { beatDur: 0.5 }, startBeat: 0, bpm: 120, durationSec: 20 };
    const v = bakeVersion(base);
    expect(bakeVersion({ ...base })).toBe(v);
    expect(bakeVersion({ ...base, startBeat: 4 })).not.toBe(v);
    expect(bakeVersion({ ...base, lanes: [{ ...lane('a', 'x'), keys: [[0, 0.6, 'linear']] }] })).not.toBe(v);
  });
});

describe('disguisePython / disguiseApi — the wire', () => {
  it('a call script survives a Python 2 byte string: every non-ASCII letter escaped', () => {
    expect(asciiJson({ n: 'a · b' })).toBe('{"n":"a \\u00b7 b"}');
    const s = pyCallScript('track', { path: 'objects/track/é.apx' });
    expect(s.startsWith('import d3\nreturn call(d3, "')).toBe(true);
    expect(/[^\x00-\x7e]/.test(s)).toBe(false);
    expect(JSON.parse(JSON.parse(s.slice('import d3\nreturn call(d3, '.length, -1)) as string)).toEqual({ op: 'track', args: { path: 'objects/track/é.apx' } });
  });

  it('Designer’s Python errors read as their last line', () => {
    expect(designerMessage('Failed to run plugin: x\nError code: 0, Error message: class PythonException in \'y\' (line 32):\n\t\nTraceback (most recent call last):\n\n  File "<string>", line 5\n\nValueError: no layer called Wash on fathom\n.\n')).toBe('no layer called Wash on fathom');
    expect(designerMessage('Failed to run plugin: default_plugin\nError code: 0, Error message: TimeOutError')).toMatch(/took too long/);
  });
});
