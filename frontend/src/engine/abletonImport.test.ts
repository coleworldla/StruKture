/**
 * IMPORT FROM ABLETON LIVE [0.53.0] into the active song, and over MCP: one undo step for the tempo, sections, cues,
 * SIGNAL NOTES and KEYFRAMES lanes (the TC offset outside it, as its field always is), one LOG line, an import again
 * that changes nothing, and the refusals. The set is __fixtures__/live12-mini.als; the song "Alpha" a 40 s bounce from
 * its ALPHA locator.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryFileStore } from '@/persist/fsMemory';
import { setFileStore } from '@/persist/fs';
import { usePrefs } from '@/persist/prefs';
import { useApp } from '@/store/app';
import { useSettings } from '@/settings/settings';
import { logEntries } from '@/log/log';
import { hasPanel } from '@/dock/tree';
import { allSongData, E, setActiveSong, songDataFor, type KfTrack } from './state';
import { clearHistory, pushUndo, redo, undo, undoDepth } from './notes';
import { useTransport } from './clock';
import { flushSongRecords, useLibrary } from './libraryStore';
import { handleMcpRequest } from './mcp';
import { AlsFileError } from './ableton';
import { defaultChoice, importAbleton, importAbletonPath, ltcStartOf, previewAbleton, readAlsPath } from './abletonImport';
import { ALS_PARTS } from './abletonPlan';
import { fixtureBytes, fixtureSet, RAMP_SEC } from './__fixtures__/liveSet';
import type { Analysis } from './analysis';

function fakeAnalysis(dur = 40): Analysis {
  const n = dur * 30;
  const energy = new Float32Array(n).fill(0.5);
  const C = { full: energy, low: energy, bass: energy, mid: energy, high: energy, pitch: energy, energy, brightness: energy, vocal: energy, density: energy };
  const beats = Array.from({ length: dur * 2 }, (_, i) => i * 0.5);
  return {
    dur, sr: 44100, C, pitchData: new Float32Array(0), wpk: new Float32Array(0), flux: new Float32Array(n), bpm: 120, beatDur: 0.5, beats, downbeats: beats.filter((_, i) => i % 4 === 0),
    events: { KICK: [], SNARE: [], HAT: [] }, allEvents: [], sections: [{ start: 0, end: dur, e: 0.5, name: 'SONG', color: '#7dd8ff' }], bassNotes: [], totalBeats: dur * 2,
  } as Analysis;
}

const A_ID = 'song_aaaaaaaaaaaa';
const B_ID = 'song_bbbbbbbbbbbb';
const PATH = '/in/Show.als';
const lines = (src: string) => logEntries().filter((e) => e.src === src);
const call = async (name: string, args: Record<string, unknown> = {}) => {
  const r = (await handleMcpRequest('tools/call', { name, arguments: args })) as { content: { text: string }[]; isError: boolean };
  return { isError: r.isError, value: r.isError ? r.content[0].text : JSON.parse(r.content[0].text) };
};
const isOpen = (key: Parameters<typeof hasPanel>[1]) => { const d = useApp.getState().dock; return !!d.floats[key] || hasPanel(d.layout, key); };
const choiceAll = async () => { const set = await fixtureSet(); const { matched, ...c } = defaultChoice(set, { name: 'Alpha', dur: 40 }); void matched; return { set, c }; };
let disk: MemoryFileStore;

beforeEach(async () => {
  clearHistory();
  disk = new MemoryFileStore();
  setFileStore(disk);
  usePrefs.setState({ home: '/Users/test/Documents/StruKture', recent: [], lastProject: '', mcpDev: false, mcpFollow: false, abletonTcStart: '01:00:00:00' });
  useSettings.getState().update('fps', '25');
  useLibrary.setState({ entries: [], scannedAt: 0 });
  allSongData().clear();
  useTransport.setState({ playing: false });
  useApp.setState({ songs: [], activeSong: 0, cueCards: [], drawer: false, songMenu: -1 });
  useApp.getState().choosePreset('STUDIO');
  useApp.getState().addSong({ id: A_ID, name: 'Alpha', dur: 40, bpm: 120, nEv: 0, source: '/audio/Alpha.wav' }, { activate: false });
  useApp.getState().addSong({ id: B_ID, name: 'Beta', dur: 40, bpm: 120, nEv: 0, source: '/audio/Beta.wav' }, { activate: false });
  songDataFor(A_ID).analysis = fakeAnalysis();
  songDataFor(B_ID).analysis = fakeAnalysis();
  setActiveSong(A_ID);
  useApp.setState({ activeSong: 0 });
  E.lanes.length = 0;
  await disk.writeBinary(PATH, fixtureBytes());
});

afterEach(async () => { await flushSongRecords(); setFileStore(null); });

describe('importAbleton into the active song', () => {
  it('takes every part in one undo step; undo gives the song back, TC offset and all, redo takes it again', async () => {
    const { set, c } = await choiceAll();
    expect(c).toMatchObject({ locatorId: '1', parts: [...ALS_PARTS], tcStart: '01:00:00:00', sectionsTrackId: '10', noteTrackIds: ['11'], autoTrackIds: ['12', '13', '16'] });
    // a key the user placed at 10 s stays at 10 s through the new grid
    const mine: KfTrack = { id: 'kmine', name: 'Mine', addr: '', color: '#ffffff', smooth: false, keys: [[20, 0.5, 'linear']] };
    E.kfTracks.push(mine);
    const depth = undoDepth();
    const r = importAbleton(set, A_ID, c, { fileName: 'Show.als' });
    expect(r.changed).toBe(true);
    expect(undoDepth()).toBe(depth + 1);
    const A = E.A!;
    expect(A.tempoMap).toHaveLength(10);
    expect(A.tempoMap![0]).toEqual({ start: 0, bpm: 120, anchor: 0 });
    expect(mine.keys[0][0]).toBeCloseTo(20, 6);
    expect(A.sections.map((s) => s.name)).toEqual(['Intro', 'Verse & Hook', 'Chorus', 'GAP', 'Outro', 'GAP']);
    expect(songDataFor(A_ID).sectionsEdited).toBe(true);
    expect(E.cues.map((x) => [x.name, x.src?.kind])).toEqual([['HIT', 'ableton'], ['BETA', 'ableton'], ['ALPHA x BETA', 'ableton']]);
    expect(useApp.getState().songs[0].tcOffset).toBe('01:00:04:00');
    expect(E.lanes.map((l) => l.name)).toEqual(['LIVE·Cues·C3', 'LIVE·Cues·E3']);
    expect(E.notes.filter((n) => n.lane === 0).map((n) => n.start)).toEqual([1, 3, 5, 7]);
    expect(E.notes.every((n) => n.auto)).toBe(true);
    const live = E.kfTracks.filter((t) => t.fromLive);
    expect(live.map((t) => t.name)).toEqual(['LIVE·REFS·Mixer Volume', 'LIVE·FX <Main>·Auto Filter Filter Frequency', 'LIVE·FX <Main>·Mixer Track On', 'LIVE·FX <Main>·Shimmer Verb Size', 'LIVE·Stem·Mixer Track On']);
    const groups = E.kfGroups;
    const top = groups.find((g) => g.name === 'LIVE SET' && !g.parent)!;
    expect(groups.filter((g) => g.parent === top.id).map((g) => g.name)).toEqual(['REFS', 'FX <Main>', 'Stem']);
    expect(live.every((t) => groups.find((g) => g.id === t.group)?.parent === top.id)).toBe(true);
    expect(r.firstLaneId).toBe(live[0].id);
    const line = lines('ableton').at(-1)!;
    expect(line.level).toBe('warn');
    expect(line.msg).toBe('"Alpha" · from Show.als · ALPHA at 0:04.00 in the set · tempo 10 ranges from 120 BPM · 6 sections from 4 clips (1 back-to-back clip of one name joined), 2 GAP · 3 cues from locators (3 new) · 8 notes on 2 LIVE· lanes · 5 KEYFRAMES lanes (5 new) in LIVE SET · TC offset 01:00:04:00 (was 00:00:00:00) — the LTC from 01:00:00:00 at the set\'s 0:00 · Ctrl+Z undoes it');
    expect(line.detail).toMatch(/1 tempo ramp laid as a step a beat/);
    expect(line.detail).toMatch(/1 envelope holds one value all through the song — left out/);

    expect(undo()).toBe(true);
    expect(E.A!.tempoMap).toBeUndefined();
    expect(mine.keys[0][0]).toBe(20);
    expect(E.A!.sections.map((s) => s.name)).toEqual(['SONG']);
    expect(E.cues).toEqual([]);
    expect(E.notes).toEqual([]);
    expect(E.lanes).toEqual([]);
    expect(E.kfTracks.some((t) => t.fromLive)).toBe(false);
    expect(E.kfGroups).toEqual([]);
    expect(useApp.getState().songs[0].tcOffset).toBe('00:00:00:00');

    expect(redo()).toBe(true);
    expect(E.A!.tempoMap).toHaveLength(10);
    expect(E.cues).toHaveLength(3);
    expect(E.kfTracks.filter((t) => t.fromLive)).toHaveLength(5);
    expect(useApp.getState().songs[0].tcOffset).toBe('01:00:04:00');
  });

  it('an import that only moves the TC offset is a step of its own; an offset typed by hand is never taken back by another step', async () => {
    const { set, c } = await choiceAll();
    const depth = undoDepth();
    expect(importAbleton(set, A_ID, { ...c, parts: ['tc'] }).changed).toBe(true);
    expect(undoDepth()).toBe(depth + 1);
    // typed in the TC OFFSET field (no step), then an unrelated edit and its undo: the typed offset stays
    useApp.getState().setSongTcOffset(0, '02:00:00:00');
    pushUndo({ label: 'a key' });
    E.kfTracks[0].keys.push([1, 0.5, 'linear']);
    expect(undo()).toBe(true);
    expect(useApp.getState().songs[0].tcOffset).toBe('02:00:00:00');
    // the import's own undo puts back the offset it found; its redo the offset as that undo found it (typed since)
    expect(undo()).toBe(true);
    expect(useApp.getState().songs[0].tcOffset).toBe('00:00:00:00');
    expect(redo()).toBe(true);
    expect(useApp.getState().songs[0].tcOffset).toBe('02:00:00:00');
  });

  it('again with the same set changes nothing — no undo step, the LOG says so; a note placed by hand on a LIVE· lane stays', async () => {
    const { set, c } = await choiceAll();
    importAbleton(set, A_ID, c, { fileName: 'Show.als' });
    E.notes.push({ id: 'hand', lane: 0, start: 2, dur: 0.5, label: 'mine', velocity: 1, curve: 'linear' });
    const keys = E.kfTracks.find((t) => t.fromLive === '12:500')!;
    keys.name = 'Volume (renamed)';
    const depth = undoDepth();
    const r = importAbleton(set, A_ID, c, { fileName: 'Show.als' });
    expect(r.changed).toBe(false);
    expect(undoDepth()).toBe(depth);
    expect(lines('ableton').at(-1)!.msg).toMatch(/^"Alpha" · from Show\.als · ALPHA at 0:04\.00 in the set · nothing changed — the song already has all of it · /);
    expect(E.notes.find((n) => n.id === 'hand')).toBeTruthy();
    expect(E.kfTracks.filter((t) => t.fromLive)).toHaveLength(5);
    expect(keys.name).toBe('Volume (renamed)');
  });

  it('takes only the parts ticked, and only the tracks chosen', async () => {
    const { set, c } = await choiceAll();
    const r = importAbleton(set, A_ID, { ...c, parts: ['notes', 'automation'], autoTrackIds: ['12'] }, { fileName: 'Show.als' });
    expect(r.summary).toMatchObject({ tempo: null, sections: null, cues: null, tcOffset: null, notes: [{ lane: 'LIVE·Cues·C3', notes: 4 }, { lane: 'LIVE·Cues·E3', notes: 4 }], automation: { lanes: [{ lane: 'LIVE·REFS·Mixer Volume', keys: 6, again: false }] } });
    // again: the lane an import made, updated in place
    expect(importAbleton(set, A_ID, { ...c, parts: ['automation'], autoTrackIds: ['12'] }).summary.automation!.lanes[0].again).toBe(true);
    expect(E.A!.tempoMap).toBeUndefined();
    expect(useApp.getState().songs[0].tcOffset).toBe('00:00:00:00');
    expect(E.cues).toEqual([]);
  });

  it('refuses a song that is not the active one, the song that is playing, no locator and a TC start that is no timecode', async () => {
    const { set, c } = await choiceAll();
    const refused = (f: () => unknown) => { try { f(); } catch (e) { if (e instanceof AlsFileError) return e; throw e; } throw new Error('not refused'); };
    expect(refused(() => importAbleton(set, B_ID, c)).message).toBe('"Beta" is not the active song — load it in SET LIST first (its analysis places the sections, the notes and the lanes)');
    useTransport.setState({ playing: true });
    expect(refused(() => importAbleton(set, A_ID, c)).message).toBe('"Alpha" is the song that is playing — stop first; its grid, cues and lanes do not change mid-song');
    expect(importAbleton(set, A_ID, { ...c, parts: ['cues'] }, { whilePlaying: true }).changed).toBe(true);
    useTransport.setState({ playing: false });
    expect(refused(() => importAbleton(set, A_ID, { ...c, locatorId: '' })).code).toBe('A11');
    expect(refused(() => importAbleton(set, A_ID, { ...c, parts: [] })).code).toBe('A12');
    expect(refused(() => importAbleton(set, A_ID, { ...c, tcStart: 'soon' })).message).toBe('"soon" is not a timecode — the LTC\'s start reads HH:MM:SS:FF');
    expect(lines('ableton').at(-1)!.msg).toMatch(/^"Alpha" · the Live Set not imported — "soon" is not a timecode/);
    expect(refused(() => importAbleton(set, A_ID, { ...c, tcStart: '01:00:00:27' })).message).toBe('"01:00:00:27" is not a timecode at 25 fps — frames run 00–24 at 25');
  });

  it('reads the LTC start as it may be typed', () => {
    expect(ltcStartOf('1:0:0:0', '25')).toEqual({ ok: true, tc: '01:00:00:00' });
    expect(ltcStartOf('01000000', '25')).toEqual({ ok: true, tc: '01:00:00:00' });
    expect(ltcStartOf('09;59;59;24', '25')).toEqual({ ok: true, tc: '09:59:59:24' });
    expect(ltcStartOf('', '25').ok).toBe(false);
    expect(ltcStartOf('25:00:00:00', '25')).toEqual({ ok: false, why: '"25:00:00:00" is not a timecode at 25 fps — hours run 00–23' });
  });

  it('a TC start typed in the dialog is remembered for the next import on this computer', async () => {
    const { set, c } = await choiceAll();
    importAbleton(set, A_ID, { ...c, parts: ['tc'], tcStart: '10:00:00:00' });
    expect(useApp.getState().songs[0].tcOffset).toBe('10:00:04:00');
    expect(usePrefs.getState().abletonTcStart).toBe('10:00:00:00');
    expect(defaultChoice(set, { name: 'Alpha', dur: 40 }).tcStart).toBe('10:00:00:00');
  });
});

describe('a Live Set from disk', () => {
  it('importAbletonPath reads it through the file store, matches the song\'s locator, and refuses a name two locators share', async () => {
    const r = await importAbletonPath(PATH, A_ID, { parts: ['cues', 'tc'] });
    expect(r).toMatchObject({ changed: true, file: 'Show.als', summary: { locator: { name: 'ALPHA', setSec: 4 }, cues: { added: 3 } } });
    useApp.getState().updateSong(0, { name: 'Stop' });
    await expect(importAbletonPath(PATH, A_ID, { parts: ['tc'] })).rejects.toThrow('2 locators fit "Stop" as well (STOP · 5, STOP · 6) — name the one it starts at');
    const named = await importAbletonPath(PATH, A_ID, { parts: ['tc'], locatorId: '6' });
    expect(named.summary.tcOffset?.would).toBe('01:00:' + String(Math.floor(16 + RAMP_SEC + 33.6)).padStart(2, '0') + ':' + String(Math.round(((16 + RAMP_SEC + 33.6) % 1) * 25)).padStart(2, '0'));
  });

  it('readAlsPath refuses what is not a Live Set, and reads one set once while it does not change', async () => {
    await disk.writeText('/in/notes.als', 'not a set');
    await expect(readAlsPath('/in/notes.als')).rejects.toThrow('it is not an Ableton Live Set — a .als is compressed XML that Live writes');
    await expect(readAlsPath('/in/none.als')).rejects.toThrow('there is no file at /in/none.als');
    const a = await readAlsPath(PATH);
    expect(await readAlsPath(PATH)).toBe(a);
  });

  it('previewAbleton: the set, and what an import would do — nothing changed', async () => {
    const v = await previewAbleton(PATH, A_ID);
    expect(v).toMatchObject({ creator: 'Ableton Live 12.4.16', meter: '4/4', tempoPoints: 5, tempoRamps: 1, song: { name: 'Alpha', matched: 'ALPHA', active: true } });
    expect((v.locators as { name: string }[]).map((l) => l.name)).toEqual(['ALPHA', 'HIT', 'BETA', 'ALPHA x BETA', 'STOP', 'STOP']);
    expect(v.wouldImport).toMatchObject({ tempo: { ranges: 10, bpm: 120, ramps: 1 }, sections: { count: 6 }, cues: { added: 3 }, tcOffset: { would: '01:00:04:00', now: '00:00:00:00' } });
    expect(E.cues).toEqual([]);
    expect(E.A!.tempoMap).toBeUndefined();
    const other = await previewAbleton(PATH, B_ID);
    expect(other.refusal).toBe('import_ableton would refuse: "Beta" is not the active song — activate_song first (its analysis places the sections, the notes and the lanes)');
    // a song not decoded yet: the set all the same, and why there is no plan
    useApp.getState().updateSong(1, { dur: undefined });
    songDataFor(B_ID).analysis = null;
    const raw = await previewAbleton(PATH, B_ID, { locator: '1' });
    expect(raw).toMatchObject({ wouldImport: null, why: '"Beta" is not decoded yet, so its length is not known — wait for LOADING… to clear in SET LIST' });
    expect((raw.locators as unknown[]).length).toBe(6);
  });
});

describe('the Ableton tools', () => {
  it('are listed, and refuse what they do not take', async () => {
    const list = (await handleMcpRequest('tools/list', undefined)) as { tools: { name: string }[] };
    expect(list.tools.map((t) => t.name)).toEqual(expect.arrayContaining(['get_ableton_set', 'import_ableton']));
    expect(await call('get_ableton_set', { path: PATH, x: 1 })).toEqual({ isError: true, value: 'unknown argument: x' });
    expect((await call('import_ableton', { path: '/in/show.rpp' })).value).toBe('path must name a .als — "/in/show.rpp" does not');
    expect((await call('import_ableton', { path: 'Show.als' })).value).toBe('path must be absolute — "Show.als" is not');
    expect((await call('import_ableton', { path: PATH, parts: ['tempo', 'lyrics'] })).value).toMatch(/^parts must be a list of "tempo", "sections"/);
    expect((await call('import_ableton', { path: PATH, noteTracks: ['Nope'] })).value).toBe('the set has no track "Nope" — get_ableton_set lists them');
    expect((await call('import_ableton', { path: PATH, locator: 'STOP' })).value).toBe('2 locators are named "STOP" (ids 5, 6) — name it by its id');
  });

  it('get_ableton_set changes nothing; import_ableton logs its line ending (mcp), takes tracks by name, and FOLLOW THE MODEL shows its first lane', async () => {
    usePrefs.setState({ mcpFollow: true });
    const g = await call('get_ableton_set', { path: PATH, song: 'none' });
    expect(g.isError).toBe(false);
    expect(g.value.song).toBeUndefined();
    expect(E.cues).toEqual([]);
    const r = await call('import_ableton', { path: PATH, parts: ['automation', 'cues'], automationTracks: ['REFS'], locator: 'ALPHA' });
    expect(r.isError).toBe(false);
    expect(lines('ableton').at(-1)!.msg).toMatch(/ \(mcp\)$/);
    expect(E.kfTracks.filter((t) => t.fromLive).map((t) => t.name)).toEqual(['LIVE·REFS·Mixer Volume']);
    await vi.waitFor(() => expect(isOpen('keyframes')).toBe(true));
  });
});
