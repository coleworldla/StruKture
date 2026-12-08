import { beforeEach, describe, expect, it } from 'vitest';
import { useApp } from '@/store/app';
import { setFileStore } from '@/persist/fs';
import { MemoryFileStore } from '@/persist/fsMemory';
import { usePrefs } from '@/persist/prefs';
import { allSongData, songDataFor } from './state';
import { loadProject, PROJECT_SCHEMA, serializeProject, type ProjectFile } from './project';
import { applyRecordToSong, recordFromSong } from './library';
import { sanitizeResolumeTimeline, type ResolumeSongTimeline } from './resolumeTimelineTypes';

const fingerprint = { sha256: 'a'.repeat(64), size: 1024, durationSec: 10 };
function prepareSong() {
  const i = useApp.getState().addSong({ id: 'song_aaaaaaaaaaaa', name: 'Visual show', dur: 10, bpm: 120, nEv: 0, source: 'C:/Show/Visual.wav', fingerprint });
  const song = useApp.getState().songs[i];
  const data = songDataFor(song.id);
  data.kfTracks = [{ id: 'opacity', name: 'Fog / Opacity', addr: '', color: '#ff4d8f', smooth: true, keys: [[2, 0.65], [8, 1, 'ease:0,3']] }];
  data.paramGroups = [{ id: 'opacity-group', label: 'Fog / Opacity', kind: 'float', linkKeyEdits: false, components: [{ id: 'opacity-component', label: '', scalarTrackId: 'opacity', units: '%', authoredRange: [0, 1], constantValue: 0.65 }] }];
  data.resolume = {
    schema: 1, deckId: '444', rows: [{ id: 'row1', name: 'Visuals', layerId: '111', layerName: 'Layer 1' }],
    placements: [{ id: 'place1', rowId: 'row1', clipId: '222', layerId: '111', columnId: '333', deckId: '444', name: 'Fog', layerName: 'Layer 1', columnName: 'Intro', layerIndex: 1, columnIndex: 3, startSec: 1, endSec: 5, sourceInSec: 0.5, loop: true }],
    effectWindows: [{ id: 'window1', effectId: '555', name: 'Shift RGB', startSec: 2, endSec: 4 }],
    bindings: [{ id: 'bind1', scopeId: 'place1', owner: { kind: 'clip', id: '222' }, propertyPath: 'video/opacity', label: 'Opacity', valueType: 'ParamRange', min: 0, max: 1, trackIds: ['opacity'], groupId: 'opacity-group', staticGuard: true }],
  } satisfies ResolumeSongTimeline;
  return { song, data };
}

beforeEach(() => {
  setFileStore(new MemoryFileStore());
  usePrefs.setState({ home: '/Users/test/Documents/StruKture' });
  useApp.setState({ songs: [], activeSong: 0 });
  allSongData().clear();
});

describe('song-owned Resolume work', () => {
  it('reopens placements, local rows, effects and bindings alongside the ordinary KEYFRAMES lanes', async () => {
    const { song, data } = prepareSong();
    const expected = JSON.parse(JSON.stringify(data.resolume));
    const project = JSON.parse(JSON.stringify(serializeProject())) as ProjectFile;
    expect(project.strukture.schema).toBe(PROJECT_SCHEMA);
    expect(project.strukture.songs[0].resolume).toEqual(expected);
    expect(project.strukture.songs[0].resolume).not.toHaveProperty('armed');
    expect(project.strukture.songs[0].resolume).not.toHaveProperty('connected');
    await loadProject(project);
    const restored = songDataFor(song.id);
    expect(restored.resolume?.placements[0]).toMatchObject(expected.placements[0]);
    expect(restored.resolume?.bindings).toEqual(expected.bindings);
    expect(restored.kfTracks[0].keys).toEqual([[2, 0.65], [8, 1, 'ease:0,3']]);
    expect(restored.paramGroups[0].components[0].scalarTrackId).toBe('opacity');
  });

  it('restores the same work when the audio is re-added from its song library record', () => {
    const { song, data } = prepareSong();
    const record = JSON.parse(JSON.stringify(recordFromSong(song, data, fingerprint)));
    const destination = songDataFor('another-song');
    applyRecordToSong(record, destination);
    expect(destination.resolume?.deckId).toBe('444');
    expect(destination.resolume?.placements[0]).toMatchObject({ clipId: '222', layerId: '111', columnId: '333', startSec: 1, sourceInSec: 0.5, loop: true });
    expect(destination.resolume?.effectWindows[0]).toMatchObject({ effectId: '555', startSec: 2, endSec: 4 });
    expect(destination.resolume?.bindings[0].trackIds).toEqual(['opacity']);
    destination.resolume!.placements[0].name = 'Edited';
    expect(record.resolume.placements[0].name).toBe('Fog');
  });

  it('opens earlier projects without retaining Resolume work from the previous show', async () => {
    const { song } = prepareSong();
    const project = JSON.parse(JSON.stringify(serializeProject())) as ProjectFile;
    project.strukture.schema = 7;
    delete project.strukture.songs[0].resolume;
    await loadProject(project);
    expect(songDataFor(song.id).resolume).toBeUndefined();
  });

  it('preserves missing native identities while removing bindings to deleted local keyframe lanes', () => {
    const { data } = prepareSong();
    const parsed = sanitizeResolumeTimeline(data.resolume, [], []);
    expect(parsed?.placements[0].clipId).toBe('222');
    expect(parsed?.effectWindows[0].effectId).toBe('555');
    expect(parsed?.bindings).toEqual([]);
    expect(sanitizeResolumeTimeline({ ...data.resolume, schema: 99 }, data.kfTracks)).toBeUndefined();
  });
});
