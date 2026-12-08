import { describe, expect, it } from 'vitest';
import { compileResolumeProgram, type ResolumeBakeContext } from './resolumeRuntime';
import { readResolumeCatalog } from './resolumeCatalog';
import { ARENA_STATIC, ARENA_TIMELINE } from './__fixtures__/resolumeTimeline';
import { emptyResolumeTimeline, type ResolumeClipPlacement, type ResolumeTimelineBinding } from './resolumeTimelineTypes';
import type { KfTrack } from './state';

/** ARENA_TIMELINE's clip with the transport most DJ / VJ decks use */
const bpmSync = () => { const c = structuredClone(ARENA_TIMELINE); c.layers[1]!.clips[1]!.transporttype.value = 'BPM Sync'; return c; };
const placement = (rowId = 'row'): ResolumeClipPlacement => ({ id: 'p1', rowId, clipId: '200', layerId: '100', columnId: '22', deckId: '10', name: 'Pulse', layerName: 'Layer 2', columnName: 'Column 2', layerIndex: 2, columnIndex: 2, startSec: 2, endSec: 6, sourceInSec: 0, loop: false });
const opacity = (): ResolumeTimelineBinding => ({ id: 'b1', scopeId: 'p1', owner: { kind: 'clip', id: '200' }, propertyPath: 'video/opacity', label: 'Opacity', valueType: 'ParamRange', min: 0, max: 1, trackIds: ['lane'], groupId: 'g', staticGuard: true });
const lane = (): KfTrack => ({ id: 'lane', name: 'lane', addr: '', color: '#fff', smooth: false, keys: [[0, 0.5]] });
const context = (): ResolumeBakeContext => ({ generation: 1, durationSec: 12, timing: { beatDur: 0.5, tempoMap: [{ start: 0, bpm: 120 }] }, tracks: [lane()], groups: [], moods: [] });

describe('Resolume trigger clips (BPM Sync and other transports)', () => {
  it('compiles a triggered clip: its window and its automation, no position track', () => {
    const t = { ...emptyResolumeTimeline(), deckId: '10', rows: [{ id: 'row', name: 'Layer 1' }], placements: [placement()], bindings: [opacity()] };
    const result = compileResolumeProgram(t, readResolumeCatalog(bpmSync(), ARENA_STATIC)!, context());
    expect(result.issues).toEqual([]);
    const p = result.program!.placements[0];
    expect(p).toMatchObject({ kind: 'clip', trigger: true, clipId: '200', layerId: '100', startSec: 2, endSec: 6 });
    expect(p.positionParameterId).toBeUndefined();
    expect(p.tracks.map((x) => x.parameterId)).toEqual(['204']);
  });

  it('a Timeline-transport clip still carries its frame-by-frame position', () => {
    const t = { ...emptyResolumeTimeline(), deckId: '10', rows: [{ id: 'row', name: 'Layer 1' }], placements: [placement()], bindings: [] };
    const p = compileResolumeProgram(t, readResolumeCatalog(ARENA_TIMELINE, ARENA_STATIC)!, context()).program!.placements[0];
    expect(p.trigger).toBeUndefined();
    expect(p.tracks.map((x) => x.parameterId)).toEqual(['202']);
  });

  it('a row is only a lane: the clip plays on its own Arena layer whatever row holds it', () => {
    const t = { ...emptyResolumeTimeline(), deckId: '10', rows: [{ id: 'a', name: 'Layer 1' }, { id: 'b', name: 'Layer 2' }], placements: [placement('b')], bindings: [] };
    expect(compileResolumeProgram(t, readResolumeCatalog(bpmSync(), ARENA_STATIC)!, context()).program!.placements[0].layerId).toBe('100');
  });
});
