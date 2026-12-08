import { beforeEach, describe, expect, it } from 'vitest';
import { loadProject, serializeProject, type ProjectFile } from './project';
import { allSongData, songDataFor } from './state';
import { useApp } from '@/store/app';
import { emptyReuseLibrary, getReuseLibrary, setDeviceReuseLibrary, setProjectReuseLibrary } from './reuseLibraryStore';
import { applyRecordToSong, recordFromSong } from './library';
import { planImport, planPackage, rewriteProject } from './projectPackage';
import { setFileStore } from '@/persist/fs';
import { MemoryFileStore } from '@/persist/fsMemory';
import { usePrefs } from '@/persist/prefs';
import type { ProjectReuseLibrary, SongReuseData } from './reuseTypes';

const template = (name: string): ProjectReuseLibrary => ({ schema: 1, moves: [], templates: [{ id: name, version: 1, name, createdAt: 1, updatedAt: 1, tracks: [], groups: [], profiles: [], routes: [], bindings: [], includesKeys: false }] });
const work: SongReuseData = { snapshots: [{ id: 'snap', name: 'Before', createdAt: 1, scope: { kind: 'song' }, tracks: [{ id: 'lane', name: 'Fade', addr: '', color: '#fff', smooth: false, keys: [[0, 0, 'ease:0.12345678912345678,2.718281828459045'], [4, 1]] }], groups: [] }], applications: [{ id: 'app', createdAt: 1, source: { kind: 'generator', name: 'Wave', version: 1 }, trackMap: { lane: 'lane' }, recipe: { kind: 'generator', version: 1, payload: { id: 'sine' }, options: { count: 4 } } }] };
beforeEach(() => { setFileStore(new MemoryFileStore()); usePrefs.setState({ home: '/test/strukture' }); allSongData().clear(); useApp.setState({ songs: [], activeSong: 0 }); setProjectReuseLibrary(emptyReuseLibrary()); setDeviceReuseLibrary(emptyReuseLibrary()); });
describe('portable reuse persistence', () => {
  it('round-trips project/song work and excludes device entries from the serialized package', async () => {
    useApp.getState().addSong({ id: 's', name: 'Song', source: '/source.wav', dur: 20, bpm: 120, nEv: 0 }); songDataFor('s').reuse = structuredClone(work);
    setProjectReuseLibrary(template('project')); setDeviceReuseLibrary(template('device'));
    const file = serializeProject(); expect(file.strukture.reuseLibrary).toEqual(template('project'));
    const pack = planPackage(file, [{ id: 's', title: 'Song', sha256: 'a'.repeat(64), audioPath: '/source.wav', audioExists: true, audioSize: 2, dir: null, files: [] }], { analysis: false, stems: false }, { appVersion: '0.27.0', now: new Date(0) });
    const portable = JSON.parse(pack.entries.find((e) => e.name === 'project.json')!.text!) as ProjectFile;
    expect(JSON.stringify(portable)).not.toContain('"device"'); expect(portable.strukture.songs[0].reuse).toEqual(work);
    const imported = rewriteProject(portable, pack.manifest, planImport(pack.manifest, pack.entries.map((e) => ({ name: e.name, size: 2, safe: true })), { home: '/import', projectNames: [], songFolders: [], library: [] }));
    expect(imported.strukture.songs[0].reuse).toEqual(work);
    await loadProject(file); expect(songDataFor('s').reuse).toEqual(work); expect(getReuseLibrary('device')).toEqual(template('device'));
    const legacy = serializeProject(); delete legacy.strukture.reuseLibrary; delete legacy.strukture.songs[0].reuse; await loadProject(legacy);
    expect(getReuseLibrary('project')).toEqual(emptyReuseLibrary()); expect(getReuseLibrary('device')).toEqual(template('device'));
  });
  it('song.json keeps snapshots/recipes detached from subsequent edits', () => {
    const i = useApp.getState().addSong({ id: 's', name: 'Song', source: '/source.wav', dur: 20, bpm: 120, nEv: 0 }); const song = useApp.getState().songs[i]; const data = songDataFor('s'); data.reuse = structuredClone(work);
    const rec = recordFromSong(song, data, { sha256: 'a'.repeat(64), size: 2, durationSec: 20 }); data.reuse.snapshots[0].tracks[0].keys[0][1] = .9;
    applyRecordToSong(rec, data); expect(data.reuse).toEqual(work); expect(rec.reuse).toEqual(work);
  });
});
