import { describe, expect, it } from 'vitest';
import { parameterForBinding, readResolumeCatalog } from './resolumeCatalog';
import { ARENA_STATIC, ARENA_TIMELINE } from './__fixtures__/resolumeTimeline';

describe('Resolume object catalog', () => {
  it('preserves empty native slots, actual source labels and separate same-name effect instances', () => {
    const catalog = readResolumeCatalog(ARENA_TIMELINE, ARENA_STATIC)!;
    expect(catalog.deckId).toBe('10');
    expect(catalog.layers[0]).toMatchObject({ id: '100', name: 'Layer 2', index: 2 });
    expect(catalog.clips[0]).toMatchObject({ id: '200', layerId: '100', columnId: '22', layerIndex: 2, columnIndex: 2, columnName: 'Column 2', durationSec: 2, schedulable: true });
    expect(catalog.effects.filter(e => e.name === 'Exposure').map(e => e.id)).toEqual(['300', '210', '220']);
    expect(parameterForBinding(catalog, { kind: 'effect', id: '220' }, 'params/Amount')).toMatchObject({ id: '222', value: -5, owner: { kind: 'effect', id: '220' } });
    expect(catalog.parameters.find(p => p.id === '204')?.owner).toEqual({ kind: 'clip', id: '200' });
    expect(catalog.effects.find(e => e.id === '220')?.bypassParameterId).toBeUndefined();
  });
  it('never grants unsupported or unknown/dynamic phase sources', () => {
    const catalog = readResolumeCatalog(ARENA_TIMELINE, { '212': 'bpm' })!;
    expect(catalog.parameters.find(p => p.id === '212')).toMatchObject({ static: false, supported: false, unavailableReason: expect.stringContaining('Static') });
    expect(catalog.parameters.find(p => p.id === '204')).toMatchObject({ supported: false, unavailableReason: expect.stringContaining('Checking') });
    expect(catalog.parameters.find(p => p.id === '2')?.supported).toBe(false);
  });
  it('resolves updates by parameter id and keeps property identity through display renames', () => {
    const updated = structuredClone(ARENA_TIMELINE);
    updated.video.effects[0].name = 'Renamed Exposure';
    const catalog = readResolumeCatalog(updated, ARENA_STATIC, { '302': { id: 302, value: 7 } })!;
    expect(parameterForBinding(catalog, { kind: 'effect', id: '300' }, 'params/Amount')).toMatchObject({ id: '302', value: 7, supported: true });
    expect(parameterForBinding(catalog, { kind: 'effect', id: 'missing' }, 'params/Amount')).toBeUndefined();
  });
  it('positions Timeline-transport clips frame by frame and triggers every other clip (BPM Sync …)', () => {
    expect(readResolumeCatalog(ARENA_TIMELINE, ARENA_STATIC)!.clips[0]).toMatchObject({ schedulable: true, trigger: false });
    const bpm = structuredClone(ARENA_TIMELINE);
    bpm.layers[1]!.clips[1]!.transporttype.value = 'BPM Sync';
    expect(readResolumeCatalog(bpm, ARENA_STATIC)!.clips[0]).toMatchObject({ schedulable: true, trigger: true, transportType: 'BPM Sync' });
  });
  it('omits ID-bearing empty slots without compacting source column indexes or repeating default labels', () => {
    const filled = structuredClone(ARENA_TIMELINE);
    const layer = filled.layers[1]!;
    const input = { ...filled, layers: [null, { ...layer, clips: [{ id: 199, name: { id: 198, valuetype: 'ParamString', value: '' }, video: null, audio: null, transport: null }, layer.clips[1]] }] };
    const catalog = readResolumeCatalog(input, ARENA_STATIC)!;
    expect(catalog.clips).toHaveLength(1);
    expect(catalog.clips[0]).toMatchObject({ id: '200', columnId: '22', columnIndex: 2 });
    expect(catalog.parameters.find(p => p.id === '204')?.label).toBe('Layer 2 › Column 2 › Pulse › video › opacity');
  });
  it('preserves native numeric units while exposing Arena display multipliers', () => {
    const filled = structuredClone(ARENA_TIMELINE);
    const raw = { ...filled.layers[1]!.clips[1]!.video.opacity, value: 0.65, view: { suffix: ' %', multiplier: 100 } };
    const catalog = readResolumeCatalog(filled, ARENA_STATIC, { '204': raw })!;
    expect(catalog.parameters.find(p => p.id === '204')).toMatchObject({ value: 0.65, min: 0, max: 1, units: '%', displayMultiplier: 100 });
  });
  it('keeps the id-less composition owner stable when runtime parameter ids change', () => {
    const input = { ...ARENA_TIMELINE, id: undefined, video: { ...ARENA_TIMELINE.video, opacity: { id: 3, valuetype: 'ParamRange', min: 0, max: 1, value: 0.8 } } };
    const catalog = readResolumeCatalog(input, { ...ARENA_STATIC, '3': 'static' })!;
    expect(catalog.compositionId).toBe('composition');
    expect(parameterForBinding(catalog, { kind: 'composition', id: 'composition' }, 'video/opacity')).toMatchObject({ id: '3', value: 0.8, supported: true });
    const reconnected = readResolumeCatalog({ ...input, name: { ...input.name, id: 2002 }, video: { ...input.video, opacity: { ...input.video.opacity, id: 3003 } } }, { '3003': 'static' })!;
    expect(parameterForBinding(reconnected, { kind: 'composition', id: 'composition' }, 'video/opacity')).toMatchObject({ id: '3003', supported: true });
  });
});
