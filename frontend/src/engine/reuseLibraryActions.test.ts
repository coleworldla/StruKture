import { beforeEach, describe, expect, it, vi } from 'vitest';
import { applyPreparedMove, applyPreparedSnapshot, importReuseLibrary, prepareMoveForSong, prepareSnapshotForSong, saveMoveToLibrary, takeSnapshot } from './reuseLibraryActions';
import { captureMove } from './movesLibrary';
import { allSongData, E, setActiveSong, songDataFor, type KfTrack } from './state';
import { clearHistory, redo, undo, undoDepth } from './notes';
import { emptyReuseLibrary, getReuseLibrary, setDeviceReuseLibrary, setProjectReuseLibrary } from './reuseLibraryStore';
import { useApp } from '@/store/app';
import { clearLog, logEntries } from '@/log/log';
import * as cost from './reuseCostContext';
import type { SavedMove } from './reuseTypes';

const lane = (id: string, value = 0.4): KfTrack => ({ id, name: id, addr: '', color: '#fff', smooth: false, keys: [[0, value], [80, value]] });
const good = <T extends object>(x: T | { refused: string }): T => { if ('refused' in x) throw new Error(x.refused); return x; };
let songId: string;
function move(): SavedMove {
  const tr = lane('a'); tr.keys = [[0, 0.1, 'ease:1.23456789,0.78912345'], [4, 0.9]];
  const clip = good(captureMove({ songId, tracks: [tr], groups: [], songEnd: 80 }, { kind: 'range', from: 0, to: 4, trackIds: ['a'] }));
  return { id: 'm', version: 1, name: 'Move', createdAt: 1, updatedAt: 1, clip };
}
beforeEach(() => {
  vi.restoreAllMocks(); clearHistory(); clearLog(); allSongData().clear(); localStorage.clear();
  setProjectReuseLibrary(emptyReuseLibrary()); setDeviceReuseLibrary(emptyReuseLibrary());
  useApp.setState({ songs: [], activeSong: 0, kfSnap: false });
  const i = useApp.getState().addSong({ name: 'Test', dur: 40, bpm: 120, nEv: 0, source: '' });
  songId = useApp.getState().songs[i].id;
  const d = songDataFor(songId); d.kfTracks = [lane('a'), lane('b')]; d.analysis = { dur: 40, totalBeats: 80, beatDur: 0.5, bpm: 120, sections: [], beats: [], downbeats: [] } as never;
  setActiveSong(songId); clearHistory(); clearLog();
});

describe('shared reuse actions', () => {
  it('writes a move and its detached recipe in one undo and one log', () => {
    const m = move(), prepared = good(prepareMoveForSong(songId, m, { kind: 'playhead', beat: 16 }));
    const before = JSON.stringify(E.kfTracks);
    const result = applyPreparedMove(prepared);
    expect(result.changed).toBe(true);
    expect(undoDepth()).toBe(1);
    expect(logEntries().filter((x) => x.src === 'keyframes')).toHaveLength(1);
    expect(songDataFor(songId).reuse!.applications).toHaveLength(1);
    m.clip.lanes[0].clip!.keys[0][1] = 0.99;
    expect(JSON.stringify(songDataFor(songId).reuse!.applications[0])).not.toContain('0.99');
    const after = JSON.stringify(E.kfTracks);
    undo(); expect(JSON.stringify(E.kfTracks)).toBe(before); expect(songDataFor(songId).reuse).toBeUndefined();
    redo(); expect(JSON.stringify(E.kfTracks)).toBe(after); expect(songDataFor(songId).reuse!.applications).toHaveLength(1);
  });
  it('refuses stale plans and unacknowledged over-limit cost without a step', () => {
    const p = good(prepareMoveForSong(songId, move(), { kind: 'playhead', beat: 16 }));
    E.kfTracks[0].keys[0][1] = 0.2;
    expect(applyPreparedMove(p)).toMatchObject({ changed: false, error: expect.stringMatching(/changed|stale/i) });
    expect(undoDepth()).toBe(0);
    vi.spyOn(cost, 'reuseCostForSongs').mockReturnValue({ estimate: true, total: 500000, overLimit: true, unknown: [], lanes: [], label: 'over' });
    const over = good(prepareMoveForSong(songId, move(), { kind: 'playhead', beat: 16 }));
    expect(applyPreparedMove(over)).toMatchObject({ changed: false, error: expect.stringMatching(/acknowledge/i) });
    expect(applyPreparedMove(over, { allowOverLimit: true }).changed).toBe(true);
  });
  it('snapshot eviction is named and undo gives the old list back', () => {
    for (let i = 0; i < 20; i++) expect(takeSnapshot(songId, { kind: 'song' }, `S${i}`).changed).toBe(true);
    const r = takeSnapshot(songId, { kind: 'song' }, 'Latest');
    expect(r.dropped).toEqual(['S0']);
    expect(songDataFor(songId).reuse!.snapshots).toHaveLength(20);
    undo(); expect(songDataFor(songId).reuse!.snapshots[0].name).toBe('S0');
  });
  it('restores full attributes and layout in one undo, and exact restore is a no-op', () => {
    const snap = takeSnapshot(songId, { kind: 'song' }, 'Original').snapshot!;
    clearHistory();
    E.kfTracks[0].name = 'Later'; E.kfTracks.push(lane('extra'));
    const p = good(prepareSnapshotForSong(songId, snap));
    expect(p.plan.removed.map((t) => t.id)).toEqual(['extra']);
    expect(applyPreparedSnapshot(p).changed).toBe(true);
    expect(E.kfTracks.map((t) => t.name)).toEqual(['a', 'b']);
    expect(undoDepth()).toBe(1);
    const noop = good(prepareSnapshotForSong(songId, snap));
    expect(applyPreparedSnapshot(noop).changed).toBe(false); expect(undoDepth()).toBe(1);
    undo(); expect(E.kfTracks.map((t) => t.name)).toEqual(['Later', 'b', 'extra']);
  });
  it('saves to project without importing the device library, and invalid import is atomic', () => {
    const result = saveMoveToLibrary(songId, { kind: 'range', from: 0, to: 4, trackIds: ['a'] }, 'Project phrase');
    expect(result.changed).toBe(true);
    expect(getReuseLibrary('project').moves).toHaveLength(1);
    expect(getReuseLibrary('device').moves).toHaveLength(0);
    const before = JSON.stringify(getReuseLibrary('project'));
    expect(importReuseLibrary('{"schema":100}', 'project').changed).toBe(false);
    expect(JSON.stringify(getReuseLibrary('project'))).toBe(before);
  });
  it('device quota failure leaves the store and undo untouched', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('quota'); });
    const result = saveMoveToLibrary(songId, { kind: 'range', from: 0, to: 4, trackIds: ['a'] }, 'Too large', 'device');
    expect(result).toMatchObject({ changed: false, error: expect.stringMatching(/quota/i) });
    expect(getReuseLibrary('device').moves).toHaveLength(0); expect(undoDepth()).toBe(0);
  });
  it('saving one unlinked component keeps its original component index', () => {
    E.paramGroups = [{ id: 'g', label: 'POS', kind: 'vec2', linkKeyEdits: false, components: ['a', 'b'].map((id, index) => ({ id: `c${index}`, label: index ? 'Y' : 'X', scalarTrackId: id, constantValue: 0, authoredRange: [0, 1], units: '' })) }];
    songDataFor(songId).paramGroups = E.paramGroups;
    const r = saveMoveToLibrary(songId, { kind: 'selection', keys: [{ trackId: 'b', index: 0 }, { trackId: 'b', index: 1 }] }, 'Y only');
    expect(r.changed).toBe(true);
    expect(r.move!.clip.groups[0].components).toEqual([{ laneId: 'b', label: 'Y', index: 1 }]);
  });
  it('an inactive song is written and undone without switching the active song', () => {
    const i = useApp.getState().addSong({ name: 'Other', dur: 40, bpm: 120, nEv: 0, source: '' });
    const other = useApp.getState().songs[i].id;
    const d = songDataFor(other); d.kfTracks = [lane('a')]; d.analysis = songDataFor(songId).analysis;
    const activeKeys = E.kfTracks;
    const p = good(prepareMoveForSong(other, move(), { kind: 'playhead', beat: 8 }));
    expect(applyPreparedMove(p).changed).toBe(true);
    expect(E.songId).toBe(songId); expect(E.kfTracks).toBe(activeKeys);
    setActiveSong(other); undo(); expect(E.kfTracks).toEqual([lane('a')]);
  });
  it('a lane-only restore preserves unrelated key references and its selected work', () => {
    const snap = takeSnapshot(songId, { kind: 'lane', trackId: 'a' }, 'A').snapshot!;
    E.kfTracks[0].name = 'later';
    const untouched = E.kfTracks[1], keys = untouched.keys;
    expect(applyPreparedSnapshot(good(prepareSnapshotForSong(songId, snap))).changed).toBe(true);
    expect(E.kfTracks[1]).toBe(untouched); expect(E.kfTracks[1].keys).toBe(keys);
  });
  it('inactive placement uses saved tempo edits without changing raw analysis or the active song', () => {
    const i = useApp.getState().addSong({ name: 'Slow song', dur: 40, bpm: 120, nEv: 0, source: '' });
    const other = useApp.getState().songs[i].id, d = songDataFor(other);
    d.kfTracks = [lane('a')];
    d.analysis = { ...songDataFor(songId).analysis!, sections: [{ name: 'INTRO', start: 0, end: 8 }, { name: 'CHORUS', start: 8, end: 40 }] } as never;
    d.tempoMap = [{ start: 0, bpm: 60 }];
    const before = JSON.stringify(d.analysis);
    const p = good(prepareMoveForSong(other, move(), { kind: 'section', sectionIndex: 1, fit: 'once' }));
    expect(p.plan.placements[0].from).toBe(8);
    expect(JSON.stringify(d.analysis)).toBe(before); expect(E.songId).toBe(songId);
  });
});
