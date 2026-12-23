import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AUTOSAVE_MS, createProject, flushAutosave, listProjects, loadProject, newProject, openProjectPath, PROJECT_SCHEMA, saveProject, saveProjectTo, serializeProject, useProject, type ProjectFile } from './project';
import { clearLog } from '@/log/log';
import { markProjectDirty } from './projectStore';
import { useApp } from '@/store/app';
import { allSongData, E, songDataFor } from './state';
import { DEFAULT_MAPPINGS, routeArgType, setMappings, setRouteArgType, useRouting } from './routing';
import { useTimecode } from './timecode';
import { bumpNotes } from './notes';
import { fs, setFileStore } from '@/persist/fs';
import { MemoryFileStore } from '@/persist/fsMemory';
import { usePrefs } from '@/persist/prefs';
import { useSettings, defaultSettings } from '@/settings/settings';
import { useLibrary } from './libraryStore';
import { sampleKeys } from './parameterEvaluation';

const SHA = 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad';

beforeEach(() => {
  setFileStore(new MemoryFileStore());
  usePrefs.setState({ home: '/Users/test/Documents/StruKture', recent: [], lastProject: '' });
  useLibrary.setState({ entries: [], scannedAt: 0 });
  useProject.setState({ path: '', name: '', dirty: false, started: false, loading: false });
  useSettings.getState().replace(defaultSettings());
  useApp.setState({ songs: [], activeSong: 0 });
  allSongData().clear();
});

describe('project file round trip', () => {
  it('schema 6 saves full ease digits and reopens them unchanged, including a schema-5 resave from an older build', async () => {
    const i = useApp.getState().addSong({ name: 'Ease round trip', dur: 120, bpm: 120, nEv: 0, source: 'ease.wav', id: 'ease-song' });
    const id = useApp.getState().songs[i].id;
    songDataFor(id).kfTracks = [{
      id: 'ease-track', name: 'Dimmer', addr: '/dimmer', color: '#7dd8ff', smooth: false,
      keys: [[0, 0.2, 'ease:0.30000000000000004,2.123456789012345'], [4, 0.9, 'smooth'], [8, 0.1, 'ease:1e-7,2.5'], [12, 0.8]],
    }];
    const original = serializeProject();
    const keys = original.strukture.keyframeTracks[0].keys;
    const values = Array.from({ length: 121 }, (_, j) => sampleKeys(keys, j / 10, false));
    expect(original.strukture.schema).toBe(PROJECT_SCHEMA);
    // Older builds leave unknown mode strings intact when saving under their schema.
    for (const schema of [6, 5]) {
      const file = JSON.parse(JSON.stringify(original)) as ProjectFile;
      file.strukture.schema = schema;
      await loadProject(file);
      const restored = songDataFor(id).kfTracks[0];
      expect(restored.keys).toEqual(keys);
      expect(Array.from({ length: 121 }, (_, j) => sampleKeys(restored.keys, j / 10, false))).toEqual(values);
      const saved = serializeProject();
      expect(saved.strukture.schema).toBe(PROJECT_SCHEMA);
      expect(saved.strukture.keyframeTracks[0].keys).toEqual(keys);
    }
  });

  it('serialises per-song notes/keyframes/cues with project-wide lanes, bands, mappings and settings, then loads them back', async () => {
    const app = useApp.getState();
    const i = app.addSong({ name: 'Test song', dur: 120, bpm: 128, nEv: 0, source: 'C:/music/test.wav', id: 'song_ba7816bf8f01', fingerprint: { sha256: SHA, size: 99, durationSec: 120 } });
    const song = useApp.getState().songs[i];
    const d = songDataFor(song.id);
    d.notes = [{ id: 'sn1', lane: 0, start: 4, dur: 2, label: 'Hit', velocity: 0.8, curve: 'pluck', kf: [[0, 0, 'smooth'], [1, 1]] }];
    d.kfTracks = [{ id: 'kt9', name: 'Beam', addr: '/beam', color: '#7dd8ff', smooth: true, keys: [[0, 0], [8, 1, 'stepped']] }];
    d.cues = [{ id: 'c1', t: 12.5, name: 'LX · DROP', dept: 'lighting', notes: 'go', gen: true }];
    useApp.getState().setSongTcOffset(i, '01:00:00:00');
    E.lanes.push({ name: 'Extra', color: '#5b9bd5' });
    useRouting.getState().mappings[0].addr = '/custom/addr';
    useTimecode.setState((s) => ({ engines: s.engines.map((e, j) => (j === 1 ? { ...e, on: true } : e)) }));
    useProject.setState({ name: 'Friday show', started: true });

    const file = serializeProject();
    expect(file.version).toBe(1);
    expect(file.name).toBe('Friday show');
    expect(file.strukture.schema).toBe(PROJECT_SCHEMA);
    expect(file.strukture.name).toBe('Friday show');
    expect(file.strukture.songs[0]).toMatchObject({ id: 'song_ba7816bf8f01', title: 'Test song', tcOffset: '01:00:00:00', audio: { path: 'C:/music/test.wav', durationSec: 120 }, fingerprint: { sha256: SHA, size: 99 } });
    expect(file.strukture.notes[0]).toMatchObject({ id: 'sn1', songId: song.id, curve: 'pluck' });
    expect(file.strukture.keyframeTracks[0].keys[1]).toEqual([8, 1, 'stepped']);
    expect(file.strukture.cues[0]).toMatchObject({ id: 'c1', dept: 'lighting', songId: song.id });
    expect(file.cues[0]).toMatchObject({ timeSec: 12.5, kind: 'point' });
    expect(file.setlist[0].tcOffsetSec).toBe(3600);
    expect(file.strukture.lanes.some((l) => l.name === 'Extra')).toBe(true);
    expect(file.strukture.mappings[0].addr).toBe('/custom/addr');
    expect(file.strukture.timecode.engines[1].on).toBe(true);
    expect(file.strukture.bands).toHaveLength(8);
    expect((file.strukture.bands[0] as { curve?: unknown }).curve).toBeUndefined();
    expect((file.strukture.settings as { assets?: unknown }).assets).toBeUndefined();

    // mutate everything, then load the file back
    const json = JSON.parse(JSON.stringify(file));
    E.lanes.length = 0;
    useRouting.getState().mappings[0].addr = '/changed';
    const report = await loadProject(json);
    expect(report).toMatchObject({ songs: 1, withAudio: 0, notes: 1, cues: 1, tracks: 1, migrated: 0 });
    const songs = useApp.getState().songs;
    expect(songs[0]).toMatchObject({ id: 'song_ba7816bf8f01', name: 'Test song', tcOffset: '01:00:00:00', source: 'C:/music/test.wav', missing: true });
    const d2 = songDataFor(songs[0].id);
    expect(d2.notes[0]).toMatchObject({ id: 'sn1', label: 'Hit' });
    expect(d2.kfTracks[0].keys).toEqual([[0, 0], [8, 1, 'stepped']]);
    expect(d2.cues[0].name).toBe('LX · DROP');
    expect(E.lanes.some((l) => l.name === 'Extra')).toBe(true);
    expect(useRouting.getState().mappings[0].addr).toBe('/custom/addr');
    expect(useTimecode.getState().engines[1].on).toBe(true);
    expect(useProject.getState().name).toBe('Friday show');
    expect(useProject.getState().dirty).toBe(false);        // loading never marks the project dirty
  });

  it('an adopted or imported cue keeps its colour and origin through save and load; the interchange cue says where it came from [0.40.0]', async () => {
    const i = useApp.getState().addSong({ name: 'Cue song', dur: 120, bpm: 128, nEv: 0, source: 'C:/music/cues.wav', id: 'song_cue0000001' });
    const id = useApp.getState().songs[i].id;
    const loop = { id: 'r1', t: 61, name: 'Loop A', dept: 'general', notes: '', color: '#ff007f', src: { kind: 'rb' as const, key: 'memloop:61000', ms: 61000, endMs: 69500, trimMs: 0, name: 'Loop A', dept: 'general' } };
    const marker = { id: 'p1', t: 30, name: 'Verse', dept: 'lighting', notes: '', color: '#00ff00', src: { kind: 'reaper' as const, key: 'm3', ms: 30000, name: 'Verse', dept: 'lighting' } };
    const linked = { id: 'x1', t: 40, name: 'Mine', dept: 'video', notes: '', src: { kind: 'reaper' as const, key: 'm4' } };
    const plain = { id: 'c1', t: 12.5, name: 'LX · DROP', dept: 'lighting', notes: 'go' };
    songDataFor(id).cues = [plain, loop, marker, linked];
    const file = serializeProject();
    const ic = (cid: string) => file.cues.find((c) => c.id === cid)!;
    expect(ic('c1')).toMatchObject({ color: '#4ec9e8', durationSec: null, tags: ['lighting', id] });
    expect(ic('r1')).toMatchObject({ color: '#ff007f', durationSec: 8.5, tags: ['general', id, 'rekordbox'] });
    expect(ic('p1')).toMatchObject({ color: '#00ff00', durationSec: null, tags: ['lighting', id, 'reaper'] });
    // an export link is the user's own cue
    expect(ic('x1')).toMatchObject({ color: '#4ec9e8', durationSec: null, tags: ['video', id] });
    await loadProject(JSON.parse(JSON.stringify(file)));
    const back = songDataFor(useApp.getState().songs[0].id).cues;
    expect(back.find((c) => c.id === 'r1')).toMatchObject({ color: '#ff007f', src: loop.src });
    expect(back.find((c) => c.id === 'p1')).toMatchObject({ color: '#00ff00', src: marker.src });
    expect(back.find((c) => c.id === 'x1')!.src).toEqual({ kind: 'reaper', key: 'm4' });
    expect(back.find((c) => c.id === 'c1')!.src).toBeUndefined();
  });

  it('a route\'s FLOAT / INT choice survives save and load; a project saved before the chip loads every route as FLOAT', async () => {
    setMappings(DEFAULT_MAPPINGS());
    const osc = useRouting.getState().mappings.filter((m) => m.kind === 'OSC');
    setRouteArgType(osc[1].id, 'i');
    useProject.setState({ name: 'Typed routes', started: true });
    const file = serializeProject();
    // the file names the type of every route — 'f' is written out, not implied
    expect(file.strukture.mappings.map((m) => m.argType)).toEqual(file.strukture.mappings.map((m) => (m.id === osc[1].id ? 'i' : 'f')));
    expect(file.mappings.find((m) => m.id === osc[1].id)!.argType).toBe('i');
    expect(file.mappings.find((m) => m.id === osc[0].id)!.argType).toBe('f');

    const json = JSON.parse(JSON.stringify(file)) as ProjectFile;
    setMappings(DEFAULT_MAPPINGS());                                       // everything back to FLOAT, then load
    await loadProject(json);
    const loaded = useRouting.getState().mappings;
    expect(routeArgType(loaded.find((m) => m.id === osc[1].id)!)).toBe('i');
    expect(loaded.filter((m) => m.id !== osc[1].id).every((m) => routeArgType(m) === 'f')).toBe(true);

    // a .struk from before the chip: no argType anywhere (and a value that is not a type is not INT)
    const old = JSON.parse(JSON.stringify(file)) as ProjectFile;
    old.strukture.mappings.forEach((m, i) => { if (i === 0) (m as { argType?: unknown }).argType = 'int32'; else delete m.argType; });
    await loadProject(old);
    expect(useRouting.getState().mappings.length).toBe(file.strukture.mappings.length);
    expect(useRouting.getState().mappings.every((m) => m.argType === 'f')).toBe(true);
  });

  it('the untouched default DMX route loads switched off — it sent nothing before Art-Net output; a DMX route of your own stays on', async () => {
    expect(DEFAULT_MAPPINGS().find((m) => m.kind === 'DMX')!.on).toBe(false);   // a new show starts with it off
    setMappings([
      ...DEFAULT_MAPPINGS().map((m) => (m.kind === 'DMX' ? { ...m, on: true } : m)),   // as projects saved before 0.30.0 carry it
      { id: 'mine', src: 'AN·ENERGY', curve: 'energy', color: '#fff', target: 'Lighting rig', addr: 'Art-Net U1 · Ch 1', kind: 'DMX', on: true, addrAuto: false },
    ]);
    useProject.setState({ name: 'Old DMX', started: true });
    await loadProject(JSON.parse(JSON.stringify(serializeProject())) as ProjectFile);
    const dmx = useRouting.getState().mappings.filter((m) => m.kind === 'DMX');
    expect(dmx.map((m) => [m.src, m.on])).toEqual([['AN·KICK', false], ['AN·ENERGY', true]]);
  });

  it('opens a schema-2 file and migrates song ids to fingerprints when the audio can be identified', async () => {
    const legacy: ProjectFile = {
      version: 1, name: 'Old show', smpteRate: '30', setlist: [], cues: [], mappings: [],
      strukture: {
        schema: 2, savedAt: '2026-01-01T00:00:00Z',
        songs: [{ id: 'song_1_abc', title: 'Legacy', audio: { path: 'C:/music/legacy.wav', durationSec: 60 }, tcOffset: '00:00:00:00', bpm: 100 }],
        activeSongId: 'song_1_abc', lanes: [{ name: 'Drums', color: '#f00' }], laneCfg: {},
        notes: [{ id: 'n1', lane: 0, start: 1, dur: 1, label: 'Old', velocity: 1, curve: 'pluck', songId: 'song_1_abc' }],
        keyframeTracks: [], cues: [{ id: 'c1', t: 1, name: 'GO', dept: 'general', notes: '', songId: 'song_1_abc' }],
        mappings: [], bands: [], timecode: { engines: useTimecode.getState().engines }, layouts: { active: 'STUDIO', user: {} }, curvePresets: [], settings: defaultSettings(),
      },
    };
    // no reattach → ids stay, nothing is lost
    let report = await loadProject(JSON.parse(JSON.stringify(legacy)));
    expect(report.migrated).toBe(0);
    expect(useApp.getState().songs[0].id).toBe('song_1_abc');
    expect(songDataFor('song_1_abc').notes[0].label).toBe('Old');
    // a reattach that identifies the file → fingerprint id, work follows
    report = await loadProject(JSON.parse(JSON.stringify(legacy)), async () => ({ buffer: null, fingerprint: { sha256: SHA, size: 5, durationSec: 60 }, path: 'D:/moved/legacy.wav' }));
    expect(report.migrated).toBe(1);
    const s = useApp.getState().songs[0];
    expect(s.id).toBe('song_ba7816bf8f01');
    expect(s.source).toBe('D:/moved/legacy.wav');
    expect(songDataFor(s.id).notes[0].label).toBe('Old');
    expect(songDataFor(s.id).cues[0].name).toBe('GO');
    expect(serializeProject().strukture.schema).toBe(PROJECT_SCHEMA);   // 4 since parameter groups; older files migrate on the next save
  });

  it('opens a file saved with the settings that did nothing (Noise gate, Sample rate, Buffer size, Send MIDI clock, Pro DJ Link, StageLinQ) and saves without them', async () => {
    const old = { ...defaultSettings(), oscMs: 40, gateDb: -30, sr: '96000', buf: '128', midiClk: true, pdj: true, slq: true };
    const file: ProjectFile = {
      version: 1, name: 'Old settings', smpteRate: '30', setlist: [], cues: [], mappings: [],
      strukture: {
        schema: PROJECT_SCHEMA, savedAt: '2026-10-01T00:00:00Z', songs: [], activeSongId: null, lanes: [], laneCfg: {}, notes: [],
        keyframeTracks: [], cues: [], mappings: [], bands: [], timecode: { engines: useTimecode.getState().engines }, layouts: { active: 'STUDIO', user: {} }, curvePresets: [],
        settings: old as unknown as ProjectFile['strukture']['settings'],
      },
    };
    await loadProject(JSON.parse(JSON.stringify(file)));
    expect(useSettings.getState().set.oscMs).toBe(40);
    const saved = serializeProject().strukture.settings as unknown as Record<string, unknown>;
    for (const k of ['gateDb', 'sr', 'buf', 'midiClk', 'pdj', 'slq']) expect(k in saved).toBe(false);
    expect(saved.oscMs).toBe(40);
  });

  it('rejects files without the strukture block', async () => {
    await expect(loadProject({ version: 1 } as never)).rejects.toThrow(/strukture block/);
  });
});

describe('project folder system', () => {
  it('createProject writes <home>/Projects/<Name>/<Name>.struk, remembers it and refuses duplicates', async () => {
    const r = await createProject('Friday: Night 1');
    expect(r.ok).toBe(true);
    expect(r.path).toBe('/Users/test/Documents/StruKture/Projects/Friday Night 1/Friday Night 1.struk');
    const p = useProject.getState();
    expect(p).toMatchObject({ path: r.path, name: 'Friday Night 1', dirty: false, started: true });
    expect((await fs().stat(r.path!)).isFile).toBe(true);
    expect((await fs().stat('/Users/test/Documents/StruKture/Projects/Friday Night 1/Exports')).isDir).toBe(true);
    expect(usePrefs.getState().recent).toEqual([r.path]);
    expect(usePrefs.getState().lastProject).toBe(r.path);
    const dup = await createProject('Friday Night 1');
    expect(dup.ok).toBe(false);
    expect(dup.error).toMatch(/already exists/);
    expect((await listProjects()).map((x) => x.name)).toEqual(['Friday Night 1']);
  });

  it('saves in place with a rolling .bak, and autosave writes AUTOSAVE_MS after an edit', async () => {
    const r = await createProject('Show');
    const path = r.path!;
    useApp.getState().addSong({ name: 'One', dur: 10, bpm: 100, nEv: 0, source: 'x.wav' });
    expect(useProject.getState().dirty).toBe(true);
    expect(await saveProject()).toBe(true);
    expect(useProject.getState().dirty).toBe(false);
    const saved = JSON.parse(await fs().readText(path)) as ProjectFile;
    expect(saved.strukture.songs[0].title).toBe('One');
    const bak = JSON.parse(await fs().readText(path + '.bak')) as ProjectFile;
    expect(bak.strukture.songs).toHaveLength(0);
    vi.useFakeTimers();
    try {
      E.lanes.push({ name: 'Auto', color: '#000' });
      bumpNotes();                                   // any edit → dirty → autosave 2 s later
      expect(useProject.getState().dirty).toBe(true);
      await vi.advanceTimersByTimeAsync(AUTOSAVE_MS - 100);
      expect((JSON.parse(await fs().readText(path)) as ProjectFile).strukture.lanes.some((l) => l.name === 'Auto')).toBe(false);
      await vi.advanceTimersByTimeAsync(200);
      expect((JSON.parse(await fs().readText(path)) as ProjectFile).strukture.lanes.some((l) => l.name === 'Auto')).toBe(true);
      expect(useProject.getState().dirty).toBe(false);
      // autosave off → the file keeps its content until Ctrl+S
      useSettings.getState().update('autosave', false);
      markProjectDirty('project');
      E.lanes.push({ name: 'Manual', color: '#000' });
      bumpNotes();
      await vi.advanceTimersByTimeAsync(AUTOSAVE_MS * 2);
      expect((JSON.parse(await fs().readText(path)) as ProjectFile).strukture.lanes.some((l) => l.name === 'Manual')).toBe(false);
      await flushAutosave();
    } finally {
      vi.useRealTimers();
    }
  });

  it('openProjectPath restores a saved project and File › New returns to the start screen', async () => {
    const r = await createProject('Reopen');
    useApp.getState().addSong({ name: 'Two', dur: 5, bpm: 90, nEv: 0, source: 'y.wav', id: 'song_ba7816bf8f01', fingerprint: { sha256: SHA, size: 1, durationSec: 5 } });
    songDataFor('song_ba7816bf8f01').cues = [{ id: 'c9', t: 2, name: 'HIT', dept: 'general', notes: '' }];
    await saveProject();
    await newProject();
    expect(useProject.getState().started).toBe(false);
    expect(useApp.getState().songs).toHaveLength(0);
    expect(await openProjectPath(r.path!)).toBe(true);
    expect(useProject.getState()).toMatchObject({ path: r.path, name: 'Reopen', started: true, dirty: false });
    expect(useApp.getState().songs[0].name).toBe('Two');
    expect(songDataFor('song_ba7816bf8f01').cues[0].name).toBe('HIT');
    expect(usePrefs.getState().recent[0]).toBe(r.path);
    expect(await openProjectPath('/Users/test/Documents/StruKture/Projects/missing/missing.struk')).toBe(false);
  });

  /** Routes as a person reads them: the ids are new on every list made. */
  const rows = () => useRouting.getState().mappings.map(({ id: _id, ...m }) => m);
  const exampleRows = () => DEFAULT_MAPPINGS().map(({ id: _id, ...m }) => m);
  /** A saved show with two routes of its own: one for every song, one pinned to its song. */
  const showWithRoutes = async (): Promise<string> => {
    const r = await createProject('Northline Tour');
    useApp.getState().addSong({ name: 'Glass Harbor', dur: 5, bpm: 90, nEv: 0, source: 'y.wav', id: 'song_ba7816bf8f01', fingerprint: { sha256: SHA, size: 1, durationSec: 5 } });
    const [a, b] = DEFAULT_MAPPINGS();
    setMappings([{ ...a, songId: null, addr: '/show/every', addrAuto: false }, { ...b, songId: 'song_ba7816bf8f01', addr: '/show/one', addrAuto: false }]);
    expect(await saveProject()).toBe(true);
    return r.path!;
  };

  it('a new project starts with the example routes, not the closed show\'s — an every-song route went on sending in it', async () => {
    const path = await showWithRoutes();
    await newProject();
    // the start screen: no show is open, so none of its routes is
    expect(rows()).toEqual(exampleRows());
    const made = await createProject('Night Signal');
    expect(rows()).toEqual(exampleRows());
    expect(useProject.getState()).toMatchObject({ name: 'Night Signal', dirty: false });
    const saved = JSON.parse(await fs().readText(made.path!)) as ProjectFile;
    // (a save writes every route's FLOAT / INT)
    expect(saved.strukture.mappings.map(({ id: _id, ...m }) => m)).toEqual(exampleRows().map((m) => ({ ...m, argType: 'f' })));
    // the show's own file keeps its routes
    expect(await openProjectPath(path)).toBe(true);
    expect(useRouting.getState().mappings.map((m) => [m.addr, m.songId])).toEqual([['/show/every', null], ['/show/one', 'song_ba7816bf8f01']]);
  });

  it('CREATE with a show still open starts with the example routes too', async () => {
    await showWithRoutes();
    expect((await createProject('Low Tide')).ok).toBe(true);
    expect(rows()).toEqual(exampleRows());
  });

  it('while a show opens no route sends: not the closed show\'s, and not the examples', async () => {
    const path = await showWithRoutes();
    const file = JSON.parse(await fs().readText(path)) as ProjectFile;
    let during: unknown = 'the audio was never asked for';
    await loadProject(file, async () => { during = useRouting.getState().mappings; return { buffer: null }; });
    expect(during).toEqual([]);
    expect(useRouting.getState().mappings.map((m) => m.addr)).toEqual(['/show/every', '/show/one']);
  });

  it('a save that fails is kept in the project store until a good save — LOG › CLEAR does not lose it (SHOW CHECK reads it there)', async () => {
    const r = await createProject('Readonly');
    expect(useProject.getState()).toMatchObject({ lastSaveError: '', lastSaveErrorAt: 0 });
    const store = fs();
    const writeText = store.writeText.bind(store);
    store.writeText = async () => { throw new Error('the drive is read-only'); };
    useApp.getState().addSong({ name: 'One', dur: 10, bpm: 100, nEv: 0, source: 'x.wav' });
    const before = Date.now();
    expect(await saveProjectTo(r.path!)).toBe(false);
    clearLog();
    expect(useProject.getState()).toMatchObject({ dirty: true, lastSaveError: 'the drive is read-only' });
    expect(useProject.getState().lastSaveErrorAt).toBeGreaterThanOrEqual(before);
    // the next good save clears it
    store.writeText = writeText;
    expect(await saveProject()).toBe(true);
    expect(useProject.getState()).toMatchObject({ dirty: false, lastSaveError: '', lastSaveErrorAt: 0 });
    // and File › New starts without one
    store.writeText = async () => { throw new Error('gone'); };
    expect(await saveProjectTo(r.path!)).toBe(false);
    await newProject();
    expect(useProject.getState()).toMatchObject({ lastSaveError: '', lastSaveErrorAt: 0 });
  });

  it('a project that cannot be read or parsed does not leave the show loading (autosave and SHOW CHECK wait while it is)', async () => {
    expect(await openProjectPath('/Users/test/Documents/StruKture/Projects/missing/missing.struk')).toBe(false);
    expect(useProject.getState()).toMatchObject({ loading: false, stage: '' });
    const bad = '/Users/test/Documents/StruKture/Projects/Broken/Broken.struk';
    await fs().mkdir('/Users/test/Documents/StruKture/Projects/Broken');
    await fs().writeText(bad, '{ not json');
    expect(await openProjectPath(bad)).toBe(false);
    expect(useProject.getState()).toMatchObject({ loading: false, stage: '' });
  });
});

describe('project open: lazy audio', () => {
  it('decodes only the active song; the others stay on disk and decode when activated, with at most two kept in memory', async () => {
    const { activateSong, backgroundLoading, loadSongAudio, setWarmOnOpen } = await import('./songs');
    setWarmOnOpen(false); // this test checks the lazy open itself; the background warm-up is a separate feature
    const sha = (n: number) => n.toString(16).padEnd(64, 'a');
    const song = (n: number, title: string) => ({ id: `song_${sha(n).slice(0, 12)}`, title, audio: { path: `C:/music/${title}.wav`, durationSec: 60 }, tcOffset: '00:00:00:00', bpm: 120, fingerprint: { sha256: sha(n), size: 5, durationSec: 60 } });
    const file: ProjectFile = {
      version: 1, name: 'Big set', smpteRate: '30', setlist: [], cues: [], mappings: [],
      strukture: {
        schema: PROJECT_SCHEMA, savedAt: '2026-01-01T00:00:00Z',
        songs: [song(1, 'A'), song(2, 'B'), { ...song(3, 'C'), channel: 'left' as const, dj: { title: 'Night Drive', artist: 'Test Artist', via: 'xml' as const, deckKeys: ['3:77:245'] } }], activeSongId: `song_${sha(2).slice(0, 12)}`,
        lanes: [], laneCfg: {}, notes: [], keyframeTracks: [], cues: [], mappings: [], bands: [],
        timecode: { engines: useTimecode.getState().engines }, layouts: { active: 'STUDIO', user: {} }, curvePresets: [], settings: defaultSettings(),
      },
    };
    const calls: string[] = [];
    const reattach = async (s: { title: string; audio: { path: string }; fingerprint?: { sha256: string; size: number; durationSec: number | null } }) => {
      calls.push(s.title);
      // the active song stays without audio (a fake buffer would trigger analysis); the others get one on demand
      return { buffer: s.title === 'B' ? null : ({ duration: 60 } as AudioBuffer), fingerprint: s.fingerprint ?? null, path: s.audio.path };
    };
    const report = await loadProject(JSON.parse(JSON.stringify(file)), reattach);
    await backgroundLoading();
    expect(calls).toEqual(['B']);                       // only the active song was decoded
    expect(report.pending).toBe(2);
    const songs = useApp.getState().songs;
    expect(songs.map((s) => !!s.missing)).toEqual([false, true, false]);
    expect(songs.map((s) => s.channel)).toEqual([undefined, undefined, 'left']);   // L / R choice travels with the project
    // DECK SYNC: the rekordbox link travels with the project, and is written back on save
    expect(songs.map((s) => s.dj?.title)).toEqual([undefined, undefined, 'Night Drive']);
    expect(serializeProject().strukture.songs[2].dj).toEqual({ title: 'Night Drive', artist: 'Test Artist', via: 'xml', deckKeys: ['3:77:245'] });
    expect(songs.every((s) => !s.loading)).toBe(true);
    expect(useProject.getState().dirty).toBe(false);
    expect(useProject.getState().progress).toBe(1);
    // activating A decodes it on demand through the same reattach
    expect(await loadSongAudio(0)).toBe(true);
    expect(calls).toEqual(['B', 'A']);
    expect(songDataFor(songs[0].id).buffer).toBeTruthy();
    expect(useApp.getState().songs[0].loading).toBeFalsy();
    void activateSong;
  });
});
