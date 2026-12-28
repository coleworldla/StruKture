/**
 * A song's id changes on Relink audio… and when a project opens and migrates a stored id to the file's fingerprint.
 * Its SONG routes and the transport apps' per-song values (songValues / songCues / songAddr) are keyed by that id:
 * before the fix they kept the old one, belonged to no song in the set, and ROUTING (which lists only the routes
 * active for the current song) hid them for good.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Analysis } from './analysis';
import type { ProjectFile } from './project';
import type { Mapping } from './routing';

const native = { on: false };
vi.mock('@/bridge/juce', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/bridge/juce')>(),
  isNative: () => native.on,
  invoke: async (name: string, args: unknown[] = []) => (name === 'registerAudioFile' ? { ok: true, url: `native-audio/file/${encodeURIComponent(String(args[0]))}` } : {}),
}));

/** A stand-in for a decoded AudioBuffer (jsdom has no Web Audio). */
function fakeBuffer(sec = 60, sampleRate = 48000): AudioBuffer {
  const ch = new Float32Array(16);
  return { numberOfChannels: 1, length: sec * sampleRate, sampleRate, duration: sec, getChannelData: () => ch } as unknown as AudioBuffer;
}
function fakeAnalysis(): Analysis {
  const c = new Float32Array(600).fill(0.5);
  return { dur: 60, sr: 48000, C: { full: c, low: c, bass: c, mid: c, high: c, pitch: c, energy: c, brightness: c, vocal: c, density: c }, pitchData: c, wpk: c, flux: c, bpm: 120, beatDur: 0.5, beats: [0], downbeats: [0], events: { KICK: [], SNARE: [], HAT: [] }, allEvents: [], sections: [], bassNotes: [], totalBeats: 120 } as Analysis;
}
vi.mock('./clock', async (importOriginal) => ({ ...await importOriginal<typeof import('./clock')>(), decodeAudio: async () => fakeBuffer() }));
vi.mock('./analysis', async (importOriginal) => ({ ...await importOriginal<typeof import('./analysis')>(), analyzeBuffer: async () => fakeAnalysis() }));

const { remapSongIds } = await import('./songIdRemap');
const { relinkSong } = await import('./songs');
const { loadProject, serializeProject, useProject } = await import('./project');
const { activeMappings, routeActive, setMappings, useRouting } = await import('./routing');
const { allSongData, setActiveSong, songDataFor } = await import('./state');
const { useTimecode } = await import('./timecode');
const { useApp } = await import('@/store/app');
const { defaultSettings, useSettings } = await import('@/settings/settings');
const { fs, setFileStore } = await import('@/persist/fs');
const { MemoryFileStore } = await import('@/persist/fsMemory');
const { usePrefs } = await import('@/persist/prefs');
const { useLibrary } = await import('./libraryStore');
const { songIdFromSha256 } = await import('@/persist/hash');
const { resolveSongAddress, songActionAddr } = await import('@/settings/transportPresets');
const { transportAddress } = await import('./transportOut');
const { clearHistory, pushUndo, redo, undo } = await import('./notes');
const { lyricsHint, lyricsLanguage, setLyricsHint, setLyricsLanguage } = await import('./lyrics');
const { useLaneCapture } = await import('./laneCapture');
const { useLightAct } = await import('./lightactStore');
const { useTempo } = await import('./tempo');

const OLD = 'song_1_legacy';
const OTHER = 'song_2_other';
const route = (id: string, songId: string | null | undefined, src = 'AN·ENERGY'): Mapping => ({ id, src, curve: 'energy', color: '#ff4d8f', target: 'LightAct', addr: `/la/${id}`, kind: 'OSC', on: true, addrAuto: false, songId });
const lightact = () => useSettings.getState().set.transportApps.find((a) => a.id === 'tapp_lightact')!;

/** Two SONG routes for OLD, one for the other song, one for every song; LightAct's timeline number, a cue and an address override for OLD. */
function pinWork(oldId: string): void {
  setMappings([route('r1', oldId), route('r2', oldId, 'AN·BASS'), route('r3', OTHER), route('r4', null)]);
  useSettings.getState().updateTransportApp('tapp_lightact', {
    perSong: true,
    songValues: { [oldId]: '7', [OTHER]: '9' },
    songCues: { [oldId]: [{ id: 'cue1', cue: '83.69.67', at: 12 }] },
    songAddr: { [oldId]: { play: '/la/custom/play' } },
    songTimelines: { [oldId]: { 'c:/shows/northline.la': { id: 5, name: 'Low Tide Live' } } },
  });
}

/** Everything pinWork set is now found under `id` — and nothing is left under `oldId`. */
function expectWorkUnder(id: string, oldId: string): void {
  const ids = activeMappings(id).map((m) => m.id).sort();
  expect(ids).toEqual(['r1', 'r2', 'r4']);
  expect(useRouting.getState().mappings.filter((m) => m.songId === oldId)).toEqual([]);
  expect(routeActive(useRouting.getState().mappings.find((m) => m.id === 'r3')!, id)).toBe(false);   // the other song's route stays the other song's
  const a = lightact();
  expect(a.songValues).toEqual({ [id]: '7', [OTHER]: '9' });
  expect(a.songCues?.[id]?.[0]).toMatchObject({ cue: '83.69.67', at: 12 });
  expect(a.songAddr?.[id]).toEqual({ play: '/la/custom/play' });
  expect(a.songCues?.[oldId]).toBeUndefined();
  expect(a.songAddr?.[oldId]).toBeUndefined();
  expect(a.songTimelines).toEqual({ [id]: { 'c:/shows/northline.la': { id: 5, name: 'Low Tide Live' } } });
  expect(resolveSongAddress('/la/{song}/play', a, id)).toBe('/la/7/play');
  expect(songActionAddr(a, id, 'play', '7')).toBe('/la/custom/play');
}

beforeEach(() => {
  native.on = false;
  setFileStore(new MemoryFileStore());
  usePrefs.setState({ home: '/Users/test/Documents/StruKture', recent: [], lastProject: '' });
  useLibrary.setState({ entries: [], scannedAt: 0 });
  useProject.setState({ path: '', name: '', dirty: false, started: true, loading: false });
  useSettings.getState().replace(defaultSettings());
  useApp.setState({ songs: [], activeSong: 0 });
  setActiveSong(null);
  allSongData().clear();
  clearHistory();
  vi.stubGlobal('fetch', async () => ({ ok: true, arrayBuffer: async () => new ArrayBuffer(8) }));
});

describe('remapSongIds', () => {
  it('moves routes and per-song transport entries in one pass — a chain a → b, b → c moves each once', () => {
    setMappings([route('r1', 'a'), route('r2', 'b'), route('r3', undefined), route('r4', null)]);
    useSettings.getState().updateTransportApp('tapp_lightact', { songValues: { a: '1', b: '2', z: '26' } });
    useProject.setState({ dirty: false });
    expect(remapSongIds(new Map([['a', 'b'], ['b', 'c'], ['z', 'z']]))).toBe(4);
    expect(useRouting.getState().mappings.map((m) => m.songId)).toEqual(['b', 'c', undefined, null]);   // unset and ALL routes untouched
    expect(lightact().songValues).toEqual({ b: '1', c: '2', z: '26' });
    expect(useProject.getState().dirty).toBe(true);
  });

  it('what CREATE NOTCH PROJECT sent of the song moves with it: a lane taken out of ROUTING stays out', () => {
    useSettings.setState((s) => ({ set: { ...s.set, notchOsc: { lanes: true, sent: { [OLD]: ['kf:kt1'], [OTHER]: ['kf:kt2'], '': ['kick'] } } } }));
    remapSongIds(new Map([[OLD, 'song_new']]));
    expect(useSettings.getState().set.notchOsc).toEqual({ lanes: true, sent: { song_new: ['kf:kt1'], [OTHER]: ['kf:kt2'], '': ['kick'] } });
    expect(useProject.getState().dirty).toBe(true);
  });

  it('a renamed song\'s entry wins over a stale one under its new id; nothing referencing the id leaves the project clean', () => {
    useSettings.getState().updateTransportApp('tapp_lightact', { songValues: { old: '5', new: 'stale' } });
    remapSongIds(new Map([['old', 'new']]));
    expect(lightact().songValues).toEqual({ new: '5' });
    useProject.setState({ dirty: false });
    expect(remapSongIds(new Map([['nobody', 'someone']]))).toBe(0);
    expect(useProject.getState().dirty).toBe(false);
  });
});

describe('Relink audio… keeps the song\'s routes and per-song transport values', () => {
  it('a song adopting its file\'s fingerprint id keeps its SONG routes active for it and its LightAct timeline, cue and addresses', async () => {
    native.on = true;
    const path = 'D:/moved/legacy.wav';
    await fs().writeText(path, 'the relinked audio bytes');
    const newId = songIdFromSha256(await fs().sha256(path));
    useApp.getState().addSong({ name: 'Legacy', dur: 60, bpm: 120, nEv: 0, source: 'C:/gone/legacy.wav', id: OLD, missing: true });
    useApp.getState().addSong({ name: 'Other', dur: 60, bpm: 120, nEv: 0, source: 'C:/music/other.wav', id: OTHER, missing: true });
    songDataFor(OLD).notes = [{ id: 'n1', lane: 0, start: 1, dur: 1, label: 'Kept', velocity: 1, curve: 'pluck' }];
    songDataFor(OLD).seeded = true;
    pinWork(OLD);
    useProject.setState({ dirty: false });

    expect(await relinkSong(0, path)).toBe(true);
    const song = useApp.getState().songs[0];
    expect(song.id).toBe(newId);
    expect(song.missing).toBe(false);
    expect(songDataFor(newId).notes[0].label).toBe('Kept');
    expectWorkUnder(newId, OLD);
    expect(transportAddress(lightact(), 'play', newId)).toBe('/la/custom/play');
    expect(useProject.getState().dirty).toBe(true);
    // and saved that way: the project file names the new id everywhere
    const file = serializeProject();
    expect(file.strukture.mappings.filter((m) => m.songId === newId).map((m) => m.id).sort()).toEqual(['r1', 'r2']);
    const saved = (file.strukture.settings as { transportApps: { id: string; songValues?: Record<string, string> }[] }).transportApps.find((a) => a.id === 'tapp_lightact')!;
    expect(saved.songValues).toEqual({ [newId]: '7', [OTHER]: '9' });
  });
});

describe('Relink audio… keeps what this session holds about the song', () => {
  it('its undo step still undoes and redoes; its LYRICS hint, AS capture, LIGHTACT BRIDGE session and the TEMPO editor follow it', async () => {
    native.on = true;
    const path = 'D:/moved/legacy.wav';
    await fs().writeText(path, 'other audio bytes');
    const newId = songIdFromSha256(await fs().sha256(path));
    useApp.getState().addSong({ name: 'Legacy', dur: 60, bpm: 120, nEv: 0, source: 'C:/gone/legacy.wav', id: OLD, missing: true });
    const d = songDataFor(OLD);
    d.analysis = fakeAnalysis();
    d.seeded = true;
    d.notes = [{ id: 'n1', lane: 0, start: 1, dur: 1, label: 'First', velocity: 1, curve: 'pluck' }];
    setActiveSong(OLD);
    pushUndo({ label: 'add note' });
    d.notes.push({ id: 'n2', lane: 0, start: 2, dur: 1, label: 'Second', velocity: 1, curve: 'pluck' });
    setLyricsHint(OLD, 'words we know');
    setLyricsLanguage(OLD, 'fr');
    useLaneCapture.setState({ captures: { [OLD]: { songId: OLD, pluginId: 'as', pluginName: 'AudioSlice', lanes: {}, events: [], counts: {}, firstT: 0, lastT: 0, lastWall: 0, dropped: 0 } } });
    useLightAct.setState({ songId: OLD, sessions: { [OLD]: { preset: null, parked: [], reports: {}, hints: [], healed: [], carried: null, check: null } }, skipped: [OLD, OTHER] });
    useTempo.setState({ open: true, songId: OLD });

    expect(await relinkSong(0, path)).toBe(true);
    expect(useApp.getState().songs[0].id).toBe(newId);
    expect(lyricsHint(newId)).toBe('words we know');
    expect(lyricsLanguage(newId)).toBe('fr');
    expect(useLaneCapture.getState().captures[newId]?.songId).toBe(newId);
    expect(useLaneCapture.getState().captures[OLD]).toBeUndefined();
    expect(useLightAct.getState()).toMatchObject({ songId: newId, skipped: [newId, OTHER] });
    expect(Object.keys(useLightAct.getState().sessions)).toEqual([newId]);
    expect(useTempo.getState().songId).toBe(newId);
    // the step was taken under the old id: Ctrl+Z on the relinked song finds it, Ctrl+Y gives the edit back
    expect(undo()).toBe(true);
    expect(songDataFor(newId).notes.map((n) => n.label)).toEqual(['First']);
    expect(redo()).toBe(true);
    expect(songDataFor(newId).notes.map((n) => n.label)).toEqual(['First', 'Second']);
  });
});

describe('a project that migrates song ids on load keeps the songs\' routes and per-song transport values', () => {
  const SHA = 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad';

  function legacyFile(): ProjectFile {
    pinWork(OLD);
    const settings = JSON.parse(JSON.stringify(useSettings.getState().set));
    const mappings = JSON.parse(JSON.stringify(useRouting.getState().mappings));
    const song = (id: string, title: string) => ({ id, title, audio: { path: `C:/music/${title}.wav`, durationSec: 60 }, tcOffset: '00:00:00:00', bpm: 100 });
    return {
      version: 1, name: 'Old show', smpteRate: '30', setlist: [], cues: [], mappings: [],
      strukture: {
        schema: 2, savedAt: '2026-01-01T00:00:00Z',
        songs: [song(OLD, 'Legacy'), song(OTHER, 'Other')],
        activeSongId: OLD, lanes: [{ name: 'Drums', color: '#f00' }], laneCfg: {},
        notes: [{ id: 'n1', lane: 0, start: 1, dur: 1, label: 'Old', velocity: 1, curve: 'pluck', songId: OLD }],
        keyframeTracks: [], cues: [], mappings, bands: [], timecode: { engines: useTimecode.getState().engines }, layouts: { active: 'STUDIO', user: {} }, curvePresets: [], settings,
      },
    } as ProjectFile;
  }

  it('the song whose audio is identified moves to its fingerprint id with its routes, timeline number, cue and addresses; the project opens clean', async () => {
    const file = legacyFile();
    useSettings.getState().replace(defaultSettings());
    setMappings([]);
    // only Legacy's audio is found and hashed; Other keeps its stored id
    const report = await loadProject(file, async (s) => ({ buffer: null, fingerprint: s.id === OLD ? { sha256: SHA, size: 5, durationSec: 60 } : null, path: s.audio?.path || '' }));
    expect(report.migrated).toBe(1);
    const newId = songIdFromSha256(SHA);
    expect(useApp.getState().songs.map((s) => s.id)).toEqual([newId, OTHER]);
    expect(songDataFor(newId).notes[0].label).toBe('Old');
    expectWorkUnder(newId, OLD);
    expect(activeMappings(OTHER).map((m) => m.id).sort()).toEqual(['r3', 'r4']);
    expect(useProject.getState().dirty).toBe(false);
    // the next save names the new id, so the following open has nothing left to migrate
    const saved = serializeProject();
    expect(saved.strukture.mappings.find((m) => m.id === 'r1')?.songId).toBe(newId);
  });

  it('without audio to identify, ids stay and so does everything keyed by them', async () => {
    const file = legacyFile();
    setMappings([]);
    const report = await loadProject(file);
    expect(report.migrated).toBe(0);
    expectWorkUnder(OLD, 'nobody');
  });
});
