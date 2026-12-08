import { describe, expect, it } from 'vitest';
import { compileResolumeProgram, normalizedResolumeValue, sampleResolumeSpan, type ResolumeBakeContext } from './resolumeRuntime';
import { readResolumeCatalog } from './resolumeCatalog';
import { ARENA_STATIC, ARENA_TIMELINE } from './__fixtures__/resolumeTimeline';
import { emptyResolumeTimeline, type ResolumeClipPlacement, type ResolumeTimelineBinding } from './resolumeTimelineTypes';
import type { KfTrack } from './state';
import { evaluateScalar } from './parameterEvaluation';

const placement = (id = 'p1', startSec = 2, endSec = 6): ResolumeClipPlacement => ({ id, rowId: 'row', clipId: '200', layerId: '100', columnId: '22', deckId: '10', name: 'Pulse', layerName: 'Layer 2', columnName: 'Column 2', layerIndex: 2, columnIndex: 2, startSec, endSec, sourceInSec: 0.25, loop: true });
const binding = (scopeId = 'p1', trackId = 'lane'): ResolumeTimelineBinding => ({ id: 'binding' + scopeId, scopeId, owner: { kind: 'clip', id: '200' }, propertyPath: 'video/opacity', label: 'Opacity', valueType: 'ParamRange', min: 0, max: 1, trackIds: [trackId], groupId: 'group', staticGuard: true });
const lane = (id = 'lane'): KfTrack => ({ id, name: id, addr: '', color: '#fff', smooth: false, keys: [[0, 0], [12, 1, 'ease:0,3']] });
const context = (tracks = [lane()]): ResolumeBakeContext => ({ generation: 3, durationSec: 12, timing: { beatDur: 0.5, tempoMap: [{ start: 0, bpm: 120 }, { start: 4, bpm: 60 }] }, tracks, groups: [], moods: [] });
const timeline = () => ({ ...emptyResolumeTimeline(), deckId: '10', rows: [{ id: 'row', name: 'Layer 2', layerId: '100' }], placements: [placement()], bindings: [binding()] });

describe('Resolume native program compiler', () => {
  it('bakes the existing keyframe evaluator in song time while position stays raw milliseconds', () => {
    const catalog = readResolumeCatalog(ARENA_TIMELINE, ARENA_STATIC)!;
    const c = context(), result = compileResolumeProgram(timeline(), catalog, c);
    expect(result.issues).toEqual([]);
    const p = result.program!.placements[0];
    expect(p).toMatchObject({ clipId: '200', layerId: '100', directionParameterId: '203' });
    const position = p.tracks[0], opacity = p.tracks[1];
    expect(position.samples[0]).toBe(250);
    expect(position.samples[120]).toBe(250);
    expect(position.step).toBe(true);
    expect(opacity.samples[180]).toBe(evaluateScalar({ ...c.tracks[0], smooth: false }, c.timing, [], 5));
    expect(opacity.samples).toHaveLength(241);
  });
  it('keeps each placement’s automation independent even when they trigger the same native clip', () => {
    const t = timeline(); t.placements.push(placement('p2', 7, 10)); t.bindings.push(binding('p2', 'other'));
    const other = lane('other'); other.keys = [[0, 0.8]];
    const result = compileResolumeProgram(t, readResolumeCatalog(ARENA_TIMELINE, ARENA_STATIC)!, context([lane(), other]));
    expect(result.issues).toEqual([]);
    expect(result.program!.placements[1].tracks[1].samples[0]).toBe(0.8);
    expect(result.program!.placements[0].tracks[1].samples[0]).not.toBe(0.8);
  });
  it('blocks missing native identities, deck mismatches and duplicate layer ownership', () => {
    const t = timeline(); t.bindings[0].owner.id = 'no-longer-present';
    expect(compileResolumeProgram(t, readResolumeCatalog(ARENA_TIMELINE, ARENA_STATIC)!, context()).issues.join(' ')).toContain('missing');
    t.bindings = []; t.deckId = 'old-deck';
    expect(compileResolumeProgram(t, readResolumeCatalog(ARENA_TIMELINE, ARENA_STATIC)!, context()).program).toBeNull();
    t.deckId = '10'; t.placements.push(placement('p2', 3, 5));
    expect(compileResolumeProgram(t, readResolumeCatalog(ARENA_TIMELINE, ARENA_STATIC)!, context()).issues.join(' ')).toContain('overlap');
  });
  it('retains muted FX ownership so the native union gate bypasses effects outside every enabled window', () => {
    const t = timeline(); t.effectWindows = [{ id: 'fx1', effectId: '300', name: 'Exposure', startSec: 1, endSec: 5 }, { id: 'fx2', effectId: '300', name: 'Exposure', startSec: 4, endSec: 8, muted: true }];
    const result = compileResolumeProgram(t, readResolumeCatalog(ARENA_TIMELINE, ARENA_STATIC)!, context());
    expect(result.issues).toEqual([]);
    expect(result.program!.placements.filter(p => p.kind === 'composition-effect').map(p => [p.bypassParameterId, p.muted])).toEqual([['301', false], ['301', true]]);
  });
  it('uses native range units, choice labels, booleans and exact RGBA hexadecimal values', () => {
    const p = readResolumeCatalog(ARENA_TIMELINE, ARENA_STATIC)!.parameters.find(x => x.id === '212')!;
    expect(normalizedResolumeValue(p, [0.75])).toBe(5);
    expect(normalizedResolumeValue({ ...p, valueType: 'ParamChoice', options: ['Alpha', 'Add', 'Screen'] }, [0.5])).toBe('Add');
    expect(normalizedResolumeValue({ ...p, valueType: 'ParamBoolean' }, [0.499])).toBe(false);
    expect(normalizedResolumeValue({ ...p, valueType: 'ParamColor' }, [1, 0.5, 0, 1])).toBe('#ff8000ff');
    expect(normalizedResolumeValue({ ...p, min: 0, max: 1, units: '%', displayMultiplier: 100 }, [0.65])).toBe(0.65);
  });
  it('places the terminal sample at the exact end of a non-frame-aligned span', () => {
    const samples = sampleResolumeSpan(2, 2.021, t => t);
    expect(samples).toHaveLength(3);
    expect(samples[1]).toBe(2 + 1 / 60);
    expect(samples[2]).toBe(2.021);
  });
  it('retains muted clip actors for layer ownership without requiring their transferred lanes', () => {
    const t = timeline(); t.placements[0].muted = true; t.bindings[0].owner.id = 'missing-but-muted';
    t.placements.push({ ...placement('p2', 3, 5), muted: true });
    const result = compileResolumeProgram(t, readResolumeCatalog(ARENA_TIMELINE, ARENA_STATIC)!, context());
    expect(result.issues).toEqual([]);
    expect(result.program!.placements).toHaveLength(2);
    expect(result.program!.placements[0]).toMatchObject({ kind: 'clip', layerId: '100', muted: true });
    expect(result.program!.placements[0].tracks).toHaveLength(1);
  });
  it('a binding whose lanes were deleted in KEYFRAMES no longer blocks LIVE — the parameter is simply not automated', () => {
    const result = compileResolumeProgram(timeline(), readResolumeCatalog(ARENA_TIMELINE, ARENA_STATIC)!, context([]));
    expect(result.issues).toEqual([]);
    expect(result.program!.placements[0].tracks.map(t => t.parameterId)).toEqual([result.program!.placements[0].positionParameterId]);
  });
});
