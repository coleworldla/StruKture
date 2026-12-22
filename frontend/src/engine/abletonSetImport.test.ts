/**
 * IMPORT A LIVE SET [0.54.0], the whole set, on __fixtures__/live12-mini.als: which locators are songs and where each
 * ends, the set-list song each one already is, and the run — the songs not in SET LIST rendered from the set (the host's
 * renderer stood in for), added, loaded in turn and given the set, the set list put in the set's order, one LOG line.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MemoryFileStore } from '@/persist/fsMemory';
import { setFileStore } from '@/persist/fs';
import { usePrefs } from '@/persist/prefs';
import { useApp } from '@/store/app';
import { useSettings } from '@/settings/settings';
import { logEntries } from '@/log/log';
import { allSongData, E, setActiveSong, songDataFor } from './state';
import { clearHistory } from './notes';
import { useTransport } from './clock';
import { noteWorkspaceReset } from './projectStore';
import { flushSongRecords, useLibrary } from './libraryStore';
import { defaultSongLocators, importLiveSet, leftOutText, setListSongFor, setSongs, staleRender, type LiveSetDeps } from './abletonSetImport';
import { alsClock } from './ableton';
import { fixtureSet, RAMP_SEC } from './__fixtures__/liveSet';
import type { Analysis } from './analysis';
import { fmt } from '@/time/smpte';

function fakeAnalysis(dur: number): Analysis {
  const n = Math.ceil(dur * 30);
  const energy = new Float32Array(n).fill(0.5);
  const C = { full: energy, low: energy, bass: energy, mid: energy, high: energy, pitch: energy, energy, brightness: energy, vocal: energy, density: energy };
  const beats = Array.from({ length: Math.floor(dur * 2) }, (_, i) => i * 0.5);
  return {
    dur, sr: 44100, C, pitchData: new Float32Array(0), wpk: new Float32Array(0), flux: new Float32Array(n), bpm: 120, beatDur: 0.5, beats, downbeats: beats.filter((_, i) => i % 4 === 0),
    events: { KICK: [], SNARE: [], HAT: [] }, allEvents: [], sections: [{ start: 0, end: dur, e: 0.5, name: 'SONG', color: '#7dd8ff' }], bassNotes: [], totalBeats: dur * 2,
  } as Analysis;
}

const A_ID = 'song_aaaaaaaaaaaa';
const HOME = '/Users/test/Documents/StruKture';
const SET = '/shows/Show Project/Show.als';
const lines = () => logEntries().filter((e) => e.src === 'ableton');

beforeEach(() => {
  clearHistory();
  setFileStore(new MemoryFileStore());
  usePrefs.setState({ home: HOME, recent: [], lastProject: '', abletonTcStart: '01:00:00:00' });
  useSettings.getState().update('fps', '25');
  useLibrary.setState({ entries: [], scannedAt: 0 });
  allSongData().clear();
  useTransport.setState({ playing: false });
  useApp.setState({ songs: [], activeSong: 0, cueCards: [] });
  useApp.getState().addSong({ id: A_ID, name: 'Alpha', dur: 8, bpm: 120, nEv: 0, source: '/audio/Alpha.wav' }, { activate: false });
  songDataFor(A_ID).analysis = fakeAnalysis(8);
  setActiveSong(A_ID);
  E.lanes.length = 0;
});
afterEach(async () => { await flushSongRecords(); setFileStore(null); });

describe('the set\'s songs', () => {
  it('every locator but a stop is a song; each runs to the next one chosen, the last to the next locator', async () => {
    const set = await fixtureSet();
    expect(defaultSongLocators(set)).toEqual(['1', '2', '3', '4']);
    const all = setSongs(set, defaultSongLocators(set));
    expect(all.map((s) => [s.name, s.startBeat, s.endBeat])).toEqual([['ALPHA', 8, 24], ['HIT', 24, 40], ['BETA', 40, 72], ['ALPHA x BETA', 72, 88]]);
    // HIT unticked: inside ALPHA, which runs on to BETA
    expect(setSongs(set, ['1', '3']).map((s) => [s.name, s.startBeat, s.endBeat])).toEqual([['ALPHA', 8, 40], ['BETA', 40, 72]]);
    const c = alsClock(set.tempo);
    expect(all[1].endSec - all[1].startSec).toBeCloseTo(c.sec(40) - c.sec(24), 9);
  });

  it('the last song ends with its music: at the bar after its last clip heard, never past the locator after it [0.56.0]', async () => {
    const set = await fixtureSet();
    const c = alsClock(set.tempo);
    // REFS (the main mix's last clip in HIT) cut to beat 29: HIT, the last song ticked, ends at bar 32, not at BETA (40)
    const cut = { ...set, tracks: set.tracks.map((x) => (x.name === 'REFS' ? { ...x, audioClips: x.audioClips.map((k) => ({ ...k, end: 29 })) } : x)) };
    const [alpha, hit] = setSongs(cut, ['1', '2']);
    expect([alpha.endBeat, alpha.endsWithMusic]).toEqual([24, null]);
    expect([hit.startBeat, hit.endBeat]).toEqual([24, 32]);
    expect(hit.endSec - hit.startSec).toBeCloseTo(4, 9);
    expect(hit.endsWithMusic!.next).toBe('BETA');
    expect(hit.endsWithMusic!.leftOut).toBeCloseTo(RAMP_SEC, 9);
    expect(leftOutText(hit.endsWithMusic!)).toBe(`the ${fmt(RAMP_SEC)} on to BETA left out`);
    // a song with a song after it keeps its whole stretch: ALPHA runs on to HIT though its music ends with REFS at 29
    expect(setSongs(cut, ['1', '3']).map((s) => [s.name, s.endBeat, s.endsWithMusic])).toEqual([['ALPHA', 40, null], ['BETA', 72, null]]);
    // the bar after the music past the locator: the locator — BETA moved to beat 39, REFS ending at 37
    const close = { ...cut, locators: cut.locators.map((l) => (l.name === 'BETA' ? { ...l, beat: 39 } : l)), tracks: cut.tracks.map((x) => (x.name === 'REFS' ? { ...x, audioClips: x.audioClips.map((k) => ({ ...k, end: 37 })) } : x)) };
    expect(setSongs(close, ['2']).map((s) => [s.endBeat, s.endsWithMusic])).toEqual([[39, null]]);
    // what the render hears: CLICK alone runs on to 40
    expect(setSongs(cut, ['2'], '17').map((s) => [s.endBeat, s.endsWithMusic])).toEqual([[40, null]]);
    // no locator after it: the arrangement's last clip (Outro, to beat 56) was its end
    const last = { ...cut, locators: cut.locators.filter((l) => l.beat <= 24) };
    const [, end] = setSongs(last, ['1', '2']);
    expect(end.endBeat).toBe(32);
    expect(end.endsWithMusic!.next).toBeNull();
    expect(end.endsWithMusic!.leftOut).toBeCloseTo(c.sec(56) - c.sec(32), 9);
    expect(leftOutText(end.endsWithMusic!)).toBe(`the ${fmt(c.sec(56) - c.sec(32))} on to the end of the set left out`);
    // nothing heard in it (ALPHA x BETA): it runs to the next locator as it did — its render says why it has no audio
    expect(setSongs(set, ['4']).map((s) => [s.endBeat, s.endsWithMusic])).toEqual([[88, null]]);
  });

  it('a song already in SET LIST is the one its name matches', async () => {
    const set = await fixtureSet();
    const [alpha, hit] = setSongs(set, ['1', '2']);
    expect(setListSongFor(set, alpha, useApp.getState().songs)?.id).toBe(A_ID);
    expect(setListSongFor(set, hit, useApp.getState().songs)).toBeNull();
  });
});

describe('importLiveSet', () => {
  function deps(log: string[]): LiveSetDeps & { plans: unknown[] } {
    const plans: unknown[] = [];
    return {
      plans,
      render: async (plan) => { plans.push(plan); return { ok: true, path: (plan as { out: string }).out, bytes: 1, missing: [], scaled: 1 }; },
      exists: async (p) => p.includes('Samples'),
      mkdir: async (d) => { log.push(`mkdir ${d}`); },
      addSongs: async (items) => {
        for (const it of items) {
          const plan = plans.find((p) => (p as { out: string }).out === it.path) as { duration: number };
          const i = useApp.getState().addSong({ name: it.name, dur: plan.duration, bpm: 120, nEv: 0, source: it.path }, { activate: false });
          songDataFor(useApp.getState().songs[i].id).analysis = fakeAnalysis(plan.duration);
          log.push(`added ${it.name}`);
        }
      },
      activate: async (i) => { const sg = useApp.getState().songs[i]; setActiveSong(sg.id); useApp.setState({ activeSong: i }); log.push(`loaded ${sg.name}`); return true; },
      order: (names) => { log.push(`order ${names.join(' / ')}`); },
    };
  }

  it('renders the songs not in SET LIST, adds them, and brings the set into every one, in the set\'s order', async () => {
    const set = await fixtureSet();
    const log: string[] = [];
    const d = deps(log);
    const r = await importLiveSet(set, SET, { songs: ['1', '2'], audio: 'main', parts: ['cues', 'tc'], tcStart: '01:00:00:00' }, {}, d);
    expect(r).toMatchObject({ rendered: 1, matched: 1, imported: 2, failed: 0, folder: `${HOME}/Live Sets/Show` });
    expect(log).toEqual([`mkdir ${HOME}/Live Sets`, `mkdir ${HOME}/Live Sets/Show`, 'added HIT', 'loaded Alpha', 'loaded HIT', 'order Alpha / HIT']);
    // HIT's render: REFS through the ramp from beat 24, its file next to the set
    const plan = d.plans[0] as { out: string; duration: number; sources: { path: string; segments: number[][] }[] };
    expect(plan.out).toBe(`${HOME}/Live Sets/Show/HIT.wav`);
    expect(plan.duration).toBeCloseTo(4 + RAMP_SEC, 9);
    expect(plan.sources.map((s) => s.path)).toEqual(['/shows/Show Project/Samples/Imported/Alpha REF.wav']);
    expect(plan.sources[0].segments[0]).toEqual([0, 4, 8, 1]);
    // each song took the set: ALPHA's cue HIT is outside it now (HIT is a song); the TC offsets from the locators
    const songs = useApp.getState().songs;
    expect(songs.map((s) => [s.name, s.tcOffset])).toEqual([['Alpha', '01:00:04:00'], ['HIT', '01:00:12:00']]);
    expect(lines().at(-1)!.msg).toBe(`Show.als · 2 songs from the set — 1 rendered from its audio (its main mix) into ${HOME}/Live Sets/Show, 1 already in SET LIST · 2 imported`);
  });

  it('renders the last song to the bar after its music and says what it left out [0.56.0]', async () => {
    const set = await fixtureSet();
    const cut = { ...set, tracks: set.tracks.map((x) => (x.name === 'REFS' ? { ...x, audioClips: x.audioClips.map((k) => ({ ...k, end: 29 })) } : x)) };
    const log: string[] = [];
    const d = deps(log);
    const r = await importLiveSet(cut, SET, { songs: ['2'], audio: 'main', parts: ['tc'], tcStart: '01:00:00:00' }, {}, d);
    expect(r).toMatchObject({ rendered: 1, imported: 1, failed: 0 });
    const plan = d.plans[0] as { duration: number; sources: { segments: number[][] }[] };
    expect(plan.duration).toBeCloseTo(4, 9);
    expect(plan.sources[0].segments).toEqual([[0, 2.5, 8, 1]]);
    expect(lines().filter((e) => e.msg.includes('rendered from the set')).at(-1)!.msg).toBe(`Show.als · "HIT" rendered from the set — 0:04.00, 1 track, 1 clip · it ends with its music, at the bar after its last clip — the ${fmt(RAMP_SEC)} on to BETA left out`);
    // the song StruKture rendered is as long as the set says: its import is not told to check the bounce (the fixture's
    // curved automation point is the one note)
    expect(lines().at(-2)!.msg).toContain('"HIT" · from Show.als');
    expect(lines().at(-2)!.detail).toBe('1 automation point is curved in Live — StruKture draws that segment straight');
  });

  it('a song rendered from one track ends with that track\'s music, and its import checks its length against it [0.56.0]', async () => {
    const set = await fixtureSet();
    // CLICK (out to hardware, rendered alone) cut to 29; the main mix (REFS) runs on to BETA at 40
    const clickTo29 = { ...set, tracks: set.tracks.map((x) => (x.name === 'CLICK' ? { ...x, audioClips: x.audioClips.map((k) => ({ ...k, end: 29 })) } : x)) };
    const d = deps([]);
    const r = await importLiveSet(clickTo29, SET, { songs: ['2'], audio: '17', parts: ['tc'], tcStart: '01:00:00:00' }, {}, d);
    expect(r).toMatchObject({ rendered: 1, imported: 1, failed: 0 });
    expect((d.plans[0] as { duration: number }).duration).toBeCloseTo(4, 9);
    expect(lines().at(-2)!.msg).toContain('"HIT" · from Show.als');
    expect(lines().at(-2)!.detail).not.toContain('check that the bounce');
    // a stretch the one track has nothing in says so in its own words
    const r2 = await importLiveSet(set, SET, { songs: ['3'], audio: '17', parts: ['tc'], tcStart: '01:00:00:00' }, {}, deps([]));
    expect(r2.songs[0].why).toBe('no clip of CLICK plays in it');
  });

  it('says when a song an earlier import rendered is not the set\'s song\'s length now — it is never rendered over [0.56.0]', async () => {
    const set = await fixtureSet();
    const cut = { ...set, tracks: set.tracks.map((x) => (x.name === 'REFS' ? { ...x, audioClips: x.audioClips.map((k) => ({ ...k, end: 29 })) } : x)) };
    // 0.54.0 rendered HIT to BETA, 7.45 s; the set's HIT ends with its music now, 4 s
    useApp.getState().addSong({ id: 'song_hhhhhhhhhhhh', name: 'HIT', dur: 4 + RAMP_SEC, bpm: 120, nEv: 0, source: `${HOME}/Live Sets/Show/HIT.wav` }, { activate: false });
    songDataFor('song_hhhhhhhhhhhh').analysis = fakeAnalysis(4 + RAMP_SEC);
    const [hit] = setSongs(cut, ['2']);
    const have = useApp.getState().songs.find((x) => x.id === 'song_hhhhhhhhhhhh')!;
    expect(staleRender(hit, have, SET)).toBeCloseTo(4 + RAMP_SEC, 9);
    expect(staleRender(hit, { ...have, dur: 4.5 }, SET)).toBeNull();
    expect(staleRender(hit, { ...have, source: '/audio/HIT.wav' }, SET)).toBeNull();
    const d = deps([]);
    const r = await importLiveSet(cut, SET, { songs: ['2'], audio: 'main', parts: ['tc'], tcStart: '01:00:00:00' }, {}, d);
    expect(r).toMatchObject({ rendered: 0, matched: 1, imported: 1 });
    expect(d.plans).toEqual([]);
    expect(lines().find((e) => e.msg.includes('rendered by an earlier import'))).toMatchObject({ level: 'warn', msg: `Show.als · "HIT" — rendered by an earlier import, ${fmt(4 + RAMP_SEC)} long — the set's song is 0:04.00 now; remove it from SET LIST and import again to render it anew` });
  });

  it('never renders over a file a set-list song plays: that song, renamed since, takes the import', async () => {
    const set = await fixtureSet();
    const log: string[] = [];
    // an earlier import's render of HIT, renamed in SET LIST since
    useApp.getState().addSong({ id: 'song_hhhhhhhhhhhh', name: 'Big Hit (show edit)', dur: 7, bpm: 120, nEv: 0, source: `${HOME}/Live Sets/Show/HIT.wav` }, { activate: false });
    songDataFor('song_hhhhhhhhhhhh').analysis = fakeAnalysis(4 + RAMP_SEC);
    const d = deps(log);
    const r = await importLiveSet(set, SET, { songs: ['2'], audio: 'main', parts: ['tc'], tcStart: '01:00:00:00' }, {}, d);
    expect(r).toMatchObject({ rendered: 0, matched: 1, imported: 1 });
    expect(d.plans).toEqual([]);
    expect(useApp.getState().songs.find((s) => s.id === 'song_hhhhhhhhhhhh')!.tcOffset).toBe('01:00:12:00');
  });

  it('says why a song gets no audio, and refuses while the show plays', async () => {
    const set = await fixtureSet();
    const log: string[] = [];
    // BETA (beats 40 – 72): no audio clip plays in it
    const r = await importLiveSet(set, SET, { songs: ['3'], audio: 'main', parts: ['tc'], tcStart: '01:00:00:00' }, {}, deps(log));
    expect(r.songs).toEqual([{ locatorId: '3', name: 'BETA', songId: null, rendered: false, imported: false, why: 'no audio track plays into the main output in it' }]);
    expect(r.failed).toBe(1);
    // its files not next to the set nor where it was saved
    const gone = { ...deps(log), exists: async () => false };
    const r2 = await importLiveSet(set, SET, { songs: ['2'], audio: 'main', parts: ['tc'], tcStart: '01:00:00:00' }, {}, gone);
    expect(r2.songs[0].why).toBe('none of its 1 audio file is next to the set (Samples/Imported/Alpha REF.wav…) — keep the .als in its Live project folder, with its Samples');
    // a TC start that is no timecode is refused before anything is rendered
    const none: string[] = [];
    await expect(importLiveSet(set, SET, { songs: ['2'], audio: 'main', parts: ['tc'], tcStart: '25:00:00:00' }, {}, deps(none))).rejects.toThrow('"25:00:00:00" is not a timecode at 25 fps — hours run 00–23');
    expect(none).toEqual([]);
    useTransport.setState({ playing: true });
    await expect(importLiveSet(set, SET, { songs: ['2'], audio: 'main', parts: ['tc'], tcStart: '01:00:00:00' }, {}, deps(log))).rejects.toThrow('the show is playing — stop first; the import loads each song in turn');
  });

  // [0.64.0]
  it.each(['render', 'load'] as const)('stops when another show opens during a %s: the next show gets no song, no order and no import', async (when) => {
    const set = await fixtureSet();
    const log: string[] = [];
    const d = deps(log);
    const nextShow = () => {
      noteWorkspaceReset();
      useApp.setState({ songs: [], activeSong: 0 });
      allSongData().clear();
      useApp.getState().addSong({ id: A_ID, name: 'Alpha', dur: 8, bpm: 120, nEv: 0, source: '/audio/Alpha.wav' }, { activate: false });
      songDataFor(A_ID).analysis = fakeAnalysis(8);
      setActiveSong(A_ID);
      log.push('next show');
    };
    const { render, activate } = d;
    if (when === 'render') d.render = async (plan) => { const r = await render(plan); nextShow(); return r; };
    else d.activate = async (i) => { const r = await activate(i); nextShow(); return r; };
    const r = await importLiveSet(set, SET, { songs: ['1', '2'], audio: 'main', parts: ['cues', 'tc'], tcStart: '01:00:00:00' }, {}, d);
    expect(log.slice(log.indexOf('next show') + 1)).toEqual([]);
    expect(useApp.getState().songs.map((x) => [x.name, x.tcOffset])).toEqual([['Alpha', '00:00:00:00']]);
    expect(songDataFor(A_ID).cues).toEqual([]);
    expect(r.imported).toBe(0);
    expect(lines().at(-1)!.msg).toMatch(/ · stopped — the show it was for was closed$/);
  });
});
