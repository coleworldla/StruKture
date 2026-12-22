/**
 * IMPORT FROM ABLETON LIVE from a start that is not a locator [0.56.0], into the active song and over MCP: the song's
 * 0:00 at a beat of the set (a typed bar, or where FIND IN SET heard it), its own locator a cue, TC OFFSET left as it is
 * unless asked, where it sits kept with it (the record and the project), the sections of set-list songs from the same
 * set carried by set time, and FIND & IMPORT over a batch. The set is __fixtures__/live12-mini.als (beat 6 = 3 s, one
 * second before ALPHA).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MemoryFileStore } from '@/persist/fsMemory';
import { setFileStore } from '@/persist/fs';
import { usePrefs } from '@/persist/prefs';
import { useApp } from '@/store/app';
import { useSettings } from '@/settings/settings';
import { logEntries } from '@/log/log';
import { allSongData, E, setActiveSong, songDataFor } from './state';
import { clearHistory, redo, undo } from './notes';
import { useTransport } from './clock';
import { flushSongRecords, useLibrary } from './libraryStore';
import { handleMcpRequest } from './mcp';
import { defaultChoice, importAbleton, originIn, sectionSourcesFor } from './abletonImport';
import { setSignature } from './abletonOrigin';
import { findAndImportSongs, findCandidates, importLiveSet } from './abletonSetImport';
import { projectSongOf, applySongWork } from './projectApply';
import { noteWorkspaceReset } from './projectStore';
import { applyRecordToSong, recordFromSong } from './library';
import type { FindResult } from './abletonFindRun';
import { fixtureBytes, fixtureSet } from './__fixtures__/liveSet';
import type { Analysis } from './analysis';

function fakeAnalysis(dur = 40, sections = [{ start: 0, end: dur, e: 0.5, name: 'SONG', color: '#7dd8ff' }]): Analysis {
  const n = dur * 30;
  const energy = new Float32Array(n).fill(0.5);
  const C = { full: energy, low: energy, bass: energy, mid: energy, high: energy, pitch: energy, energy, brightness: energy, vocal: energy, density: energy };
  const beats = Array.from({ length: dur * 2 }, (_, i) => i * 0.5);
  return {
    dur, sr: 44100, C, pitchData: new Float32Array(0), wpk: new Float32Array(0), flux: new Float32Array(n), bpm: 120, beatDur: 0.5, beats, downbeats: beats.filter((_, i) => i % 4 === 0),
    events: { KICK: [], SNARE: [], HAT: [] }, allEvents: [], sections, bassNotes: [], totalBeats: dur * 2,
  } as Analysis;
}

const A_ID = 'song_aaaaaaaaaaaa';
const B_ID = 'song_bbbbbbbbbbbb';
const C_ID = 'song_cccccccccccc';
const HOME = '/Users/test/Documents/StruKture';
const PATH = '/in/Show.als';
const lines = () => logEntries().filter((e) => e.src === 'ableton');
const call = async (name: string, args: Record<string, unknown> = {}) => {
  const r = (await handleMcpRequest('tools/call', { name, arguments: args })) as { content: { text: string }[]; isError: boolean };
  return { isError: r.isError, value: r.isError ? r.content[0].text : JSON.parse(r.content[0].text) };
};
const found = (startBeat: number, o: Partial<FindResult> = {}): FindResult => ({
  startSec: startBeat / 2, startBeat, snapped: true, snapMs: 0.4, label: 'bar 2.3.1 (1.00 s before ALPHA)', peak: 0.61, second: 0.3, secondAtSec: 30, windows: 9, agree: 9, verdict: 'strong',
  fineMs: -0.4, fineCorr: 0.7, where: 'near', around: 'ALPHA', heardSec: 60, ms: 900, notes: [], ...o,
});

beforeEach(async () => {
  clearHistory();
  const disk = new MemoryFileStore();
  setFileStore(disk);
  usePrefs.setState({ home: HOME, recent: [], lastProject: '', mcpDev: false, mcpFollow: false, abletonTcStart: '01:00:00:00' });
  useSettings.getState().update('fps', '25');
  useLibrary.setState({ entries: [], scannedAt: 0 });
  allSongData().clear();
  useTransport.setState({ playing: false });
  useApp.setState({ songs: [], activeSong: 0, cueCards: [], drawer: false, songMenu: -1 });
  useApp.getState().choosePreset('STUDIO');
  useApp.getState().addSong({ id: A_ID, name: '00_10 Intro & Alpha', dur: 40, bpm: 120, nEv: 0, source: '/md/00_10 Intro & Alpha.wav', tcOffset: '00:10:00:00', channel: 'right' }, { activate: false });
  useApp.getState().addSong({ id: B_ID, name: 'ALPHA', dur: 30, bpm: 120, nEv: 0, source: `${HOME}/Live Sets/Show/ALPHA.wav` }, { activate: false });
  useApp.getState().addSong({ id: C_ID, name: 'Beta', dur: 40, bpm: 120, nEv: 0, source: '/audio/Beta.wav' }, { activate: false });
  songDataFor(A_ID).analysis = fakeAnalysis();
  songDataFor(B_ID).analysis = fakeAnalysis(30, [{ start: 0, end: 12, e: 0.5, name: 'INTRO', color: '#ff4d8f' }, { start: 12, end: 30, e: 0.5, name: 'DROP', color: '#ffc94d' }]);
  songDataFor(C_ID).analysis = fakeAnalysis();
  setActiveSong(A_ID);
  useApp.setState({ activeSong: 0 });
  E.lanes.length = 0;
  await disk.writeBinary(PATH, fixtureBytes());
});

afterEach(async () => { await flushSongRecords(); setFileStore(null); });

describe('a start at a beat of the set', () => {
  it('leaves TC OFFSET unticked, makes the song\'s locator a cue, and keeps where it sits with the song', async () => {
    const set = await fixtureSet();
    const { matched, ...c } = defaultChoice(set, useApp.getState().songs[0], null, { startBeat: 6 });
    void matched;
    expect(c.parts).not.toContain('tc');
    expect(c.startBeat).toBe(6);
    const r = importAbleton(set, A_ID, c, { fileName: 'Show.als', found: found(6) });
    expect(r.changed).toBe(true);
    expect(r.summary.start).toMatchObject({ at: 'beat', bar: '2.3.1', setSec: 3, beat: 6 });
    expect(r.summary.locator).toBeNull();
    expect(useApp.getState().songs[0].tcOffset).toBe('00:10:00:00');
    expect(E.cues.find((x) => x.name === 'ALPHA')!.t).toBeCloseTo(1, 6);
    expect(songDataFor(A_ID).ableton).toEqual({ set: 'Show.als', sig: setSignature(set), startBeat: 6, startSec: 3, at: 'beat' });
    const line = lines().at(-1)!;
    expect(line.msg).toMatch(/^"00_10 Intro & Alpha" · from Show\.als · bar 2\.3\.1 \(1\.00 s before ALPHA\) at 0:03.00 in the set, found by ear \(STRONG, match 0\.61, 9 of 9 windows, on the beat\) · tempo/);
    // Ctrl+Z gives the song back, where it sat in the set too; Ctrl+Y takes the import again
    undo();
    expect(E.cues.some((x) => x.name === 'ALPHA')).toBe(false);
    expect(songDataFor(A_ID).ableton).toBeUndefined();
    redo();
    expect(songDataFor(A_ID).ableton).toMatchObject({ startBeat: 6, at: 'beat' });
  });

  it('takes the TC offset when asked: the LTC at the set\'s 0:00 plus the beat\'s time', async () => {
    const set = await fixtureSet();
    const { matched, ...c } = defaultChoice(set, useApp.getState().songs[0], null, { startBeat: 6 });
    void matched;
    importAbleton(set, A_ID, { ...c, parts: ['tc'] }, { fileName: 'Show.als' });
    expect(useApp.getState().songs[0].tcOffset).toBe('01:00:03:00');
  });

  it('refuses no start at all', async () => {
    const set = await fixtureSet();
    const { matched, ...c } = defaultChoice(set, useApp.getState().songs[0], null);
    void matched;
    expect(() => importAbleton(set, A_ID, { ...c, locatorId: '', startBeat: null }, { fileName: 'Show.als' })).toThrow(/no start is chosen/);
  });
});

describe('set-list songs from the same set', () => {
  it('a song IMPORT A LIVE SET rendered into the set\'s folder sits at its locator; a song with an origin where it was kept', async () => {
    const set = await fixtureSet();
    const songs = useApp.getState().songs;
    expect(originIn(set, 'Show.als', songs[1])).toEqual({ startBeat: 8, atLocator: true });
    expect(originIn(set, 'Show.als', songs[2])).toBeNull();
    songDataFor(C_ID).ableton = { set: 'Show copy.als', sig: setSignature(set), startBeat: 40, startSec: 0, at: 'beat' };
    expect(originIn(set, 'Show.als', songs[2])).toEqual({ startBeat: 40, atLocator: false });
    songDataFor(C_ID).ableton = { set: 'show.ALS', sig: 'another-arrangement', startBeat: 40, startSec: 0, at: 'beat' };
    // (the same file name: an MD's set delivered again, edited)
    expect(originIn(set, 'Show.als', songs[2])).toEqual({ startBeat: 40, atLocator: false });
    songDataFor(C_ID).ableton = { set: 'Other.als', sig: 'another-arrangement', startBeat: 40, startSec: 0, at: 'locator' };
    expect(originIn(set, 'Show.als', songs[2])).toBeNull();
    const sources = await sectionSourcesFor(set, 'Show.als');
    expect(sources.map((x) => [x.name, x.startSec, x.atLocator, x.sections.length])).toEqual([['ALPHA', 4, true, 2]]);
  });

  it('carry their sections into a song found in the set where the set has no section clips — names and colours as they are', async () => {
    const set = await fixtureSet();
    // after the Outro clip (beats 40–56): beat 60; ALPHA (4 s → 34 s in the set) covers it from 4 s before
    songDataFor(B_ID).ableton = { set: 'Show.als', sig: setSignature(set), startBeat: 56, startSec: 0, at: 'locator' };
    const sources = await sectionSourcesFor(set, 'Show.als');
    const { matched, ...c } = defaultChoice(set, useApp.getState().songs[0], null, { startBeat: 60, sources });
    void matched;
    expect(c.sectionsFrom).toBe('songs');
    const r = importAbleton(set, A_ID, c, { fileName: 'Show.als', sources });
    expect(r.summary.sections).toMatchObject({ from: 'songs', songs: [{ name: 'ALPHA', count: 2 }] });
    expect(E.A!.sections.map((x) => x.name)).toContain('DROP');
    expect(E.A!.sections.find((x) => x.name === 'DROP')!.color).toBe('#ffc94d');
    expect(lines().at(-1)!.msg).toMatch(/sections? from the set-list songs from the set \(ALPHA 2\)/);
  });

  it('FIND & IMPORT offers the songs that are not the set\'s own — the timecode files ticked', async () => {
    const set = await fixtureSet();
    const c = findCandidates(set, 'Show.als', useApp.getState().songs);
    expect(c.map((x) => [x.song.name, x.tick])).toEqual([['00_10 Intro & Alpha', true], ['Beta', false]]);
  });
});

describe('where it sits is kept with the song', () => {
  it('in the project and the song library\'s record', () => {
    const origin = { set: 'Show.als', sig: 'abc-3', startBeat: 6, startSec: 3, at: 'beat' as const };
    songDataFor(A_ID).ableton = origin;
    const song = useApp.getState().songs[0];
    const ps = projectSongOf(song);
    expect(ps.ableton).toEqual(origin);
    songDataFor(A_ID).ableton = undefined;
    applySongWork(A_ID, { song: ps, notes: [], keyframeTracks: [], cues: [], parameterGroups: [], lightactPresets: [] } as never, { keepEntry: true });
    expect(songDataFor(A_ID).ableton).toEqual(origin);
    const rec = recordFromSong(song, songDataFor(A_ID), { sha256: 'a'.repeat(64), size: 1, durationSec: 40 });
    expect(rec.ableton).toEqual(origin);
    songDataFor(A_ID).ableton = undefined;
    applyRecordToSong(rec, songDataFor(A_ID));
    expect(songDataFor(A_ID).ableton).toEqual(origin);
  });
});

describe('over MCP', () => {
  it('get_ableton_set and import_ableton take startBeat or startSec, and one start only', async () => {
    const g = await call('get_ableton_set', { path: PATH, song: A_ID, startSec: 3 });
    expect(g.isError).toBe(false);
    expect(g.value.choice).toMatchObject({ startBeat: 6, locator: null });
    expect(g.value.choice.parts).not.toContain('tc');
    expect(g.value.wouldImport.start).toMatchObject({ at: 'beat', bar: '2.3.1', beat: 6 });
    expect(g.value.wouldImport.cues.locators[0]).toMatchObject({ name: 'ALPHA', songSec: 1 });
    expect((await call('get_ableton_set', { path: PATH, song: A_ID, locator: 'ALPHA', startBeat: 6 })).value).toMatch(/give one start/);
    expect((await call('get_ableton_set', { path: PATH, song: A_ID, startBeat: -1 })).value).toMatch(/startBeat must be/);
    const i = await call('import_ableton', { path: PATH, startBeat: 6 });
    expect(i.isError).toBe(false);
    expect(i.value.summary.start.at).toBe('beat');
    expect(useApp.getState().songs[0].tcOffset).toBe('00:10:00:00');
    expect(lines().at(-1)!.msg).toMatch(/bar 2\.3\.1 .* \(mcp\)$/);
  });

  it('find is refused for a song that could not take the import, before anything is heard', async () => {
    const before = lines().length;
    const r = await call('import_ableton', { path: PATH, song: C_ID, find: true });
    expect(r.isError).toBe(true);
    expect(r.value).toMatch(/is not the active song/);
    expect(lines().slice(before).some((x) => /found in|not found in/.test(x.msg))).toBe(false);
  });

  it('find needs the song decoded (and the desktop app): it says so', async () => {
    const r = await call('import_ableton', { path: PATH, find: true });
    expect(r.isError).toBe(true);
    expect(r.value).toMatch(/not decoded yet/);
    expect((await call('import_live_set', { path: PATH, find: ['Beta'], songs: ['ALPHA'] })).value).toMatch(/not both/);
  });
});

describe('FIND & IMPORT', () => {
  it('loads each song, finds it and imports it from where it was heard — one LOG line each and one for the lot', async () => {
    const set = await fixtureSet();
    const activated: number[] = [];
    const r = await findAndImportSongs(set, PATH, { songs: [A_ID, C_ID], parts: ['cues', 'tempo'], tcStart: '01:00:00:00' }, { by: 'ui' }, {
      activate: async (i) => { activated.push(i); const id = useApp.getState().songs[i].id; setActiveSong(id); useApp.setState({ activeSong: i }); return true; },
      find: async (id) => (id === A_ID ? found(6) : found(30, { verdict: 'weak', label: 'bar 8.3.1', peak: 0.2 })),
    });
    expect(activated).toEqual([0, 2]);
    // (a WEAK match is not imported: it may not be from this set at all)
    expect(r).toMatchObject({ imported: 1, failed: 0, weak: 1 });
    expect(songDataFor(A_ID).ableton).toMatchObject({ startBeat: 6, at: 'beat' });
    expect(songDataFor(C_ID).ableton).toBeUndefined();
    const last = lines().at(-1)!;
    expect(last.msg).toMatch(/^Show\.als · FIND & IMPORT — 1 of 2 songs found in the set and imported · not: "Beta" \(a WEAK match at bar 8\.3\.1 — not imported: check it by ear with its IMPORT…, or type the bar\)$/);
    expect(last.level).toBe('warn');
  });

  it('stops when another show opens while it listens: nothing goes into that show\'s song of the same id [0.64.0]', async () => {
    const set = await fixtureSet();
    const asked: string[] = [];
    const r = await findAndImportSongs(set, PATH, { songs: [A_ID, C_ID], parts: ['cues', 'tempo'], tcStart: '01:00:00:00' }, { by: 'ui' }, {
      activate: async (i) => { setActiveSong(useApp.getState().songs[i].id); useApp.setState({ activeSong: i }); return true; },
      find: async (id) => { asked.push(id); noteWorkspaceReset(); return found(6); },
    });
    expect(asked).toEqual([A_ID]);
    expect(r).toMatchObject({ imported: 0, failed: 0 });
    expect(songDataFor(A_ID).ableton).toBeUndefined();
    expect(lines().at(-1)!.msg).toMatch(/ · stopped — the show it was for was closed$/);
  });

  it('IMPORT N SONGS leaves a song ticked for FIND & IMPORT as it is — at its locator it would start a bar or two off', async () => {
    const set = await fixtureSet();
    const deps = { render: async () => ({ ok: true }), exists: async () => true, mkdir: async () => undefined, addSongs: async () => undefined, activate: async () => true, order: () => undefined };
    const r = await importLiveSet(set, PATH, { songs: ['1'], audio: 'main', parts: ['cues'], tcStart: '01:00:00:00', leave: [B_ID] }, { by: 'ui' }, deps);
    expect(r).toMatchObject({ left: 1, imported: 0, rendered: 0, failed: 0 });
    expect(r.songs[0]).toMatchObject({ name: 'ALPHA', left: 'ALPHA', imported: false });
    expect(lines().at(-1)!.msg).toMatch(/1 left to FIND & IMPORT \(ALPHA\)/);
  });

  it('refuses while the show plays, and with nothing ticked', async () => {
    const set = await fixtureSet();
    const deps = { activate: async () => true, find: async () => found(6) };
    await expect(findAndImportSongs(set, PATH, { songs: [], parts: ['cues'], tcStart: '01:00:00:00' }, {}, deps)).rejects.toThrow(/no song is ticked/);
    useTransport.setState({ playing: true });
    await expect(findAndImportSongs(set, PATH, { songs: [A_ID], parts: ['cues'], tcStart: '01:00:00:00' }, {}, deps)).rejects.toThrow(/show is playing/);
  });
});
