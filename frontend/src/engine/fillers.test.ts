import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
// (the settings and the app store first: the engine's import cycles load in the app's order)
import { defaultSettings, useSettings } from '@/settings/settings';
import { useApp } from '@/store/app';
import { allSongData, E, setActiveSong, songDataFor } from './state';
import { addMapping, mappings, routeLive, routingStreaming, setMappings } from './routing';
import { duration, now, play, togglePlay, useTransport } from './clock';
import { setMoods, useMoods, type Mood } from './moods';
import { fillerAnalysis, fillerEntries, fillerLoopSec, fillerRunning, fillerTick, resetFillersForTest, runningFiller, useFillers } from './fillers';
import { addFiller, backToSong, duplicateFiller, fillerByRef, removeFiller, setDefaultFiller, setFillerCue, startFiller, takeFillerMoods, updateFiller } from './fillerEdits';
import { fillerCuePackets, setTransportSender, startTransportOut, type OutPacket } from './transportOut';
import { newTransportApp, SONG_TOKEN, lightactAddr } from '@/settings/transportPresets';
import { generatorShowAt, holdTimecodeForFiller } from './timecode';
import { loadProject, serializeProject, useProject } from './project';
import { setFileStore } from '@/persist/fs';
import { MemoryFileStore } from '@/persist/fsMemory';
import { trackValueAt } from './keyframes';
import { logEntries } from '@/log/log';
import type { Analysis } from './analysis';

/**
 * FILLER [0.58.0] — a set-list entry that is not a song: its activation (a cut: the song's transport stops, the engine
 * takes the filler and its silent loop timing), its loops sampled on its own clock, its MOODS faders and their way back,
 * its TRANSPORT cue, its edits and the project file.
 */
let nowMs = 0;
beforeEach(() => {
  nowMs = 1000;
  vi.spyOn(performance, 'now').mockImplementation(() => nowMs);
  setFileStore(new MemoryFileStore());
  useSettings.getState().replace(defaultSettings());
  useProject.setState({ path: '', name: '', dirty: false, started: false, loading: false });
  useApp.setState({ songs: [], activeSong: 0, ready: true });
  allSongData().clear();
  setActiveSong(null);
  resetFillersForTest();
  setMappings([]);
  setMoods([]);
});
afterEach(() => { vi.restoreAllMocks(); setTransportSender(null); });

/** a song with an analysis the engine holds (set active by hand: no audio to decode in a test) */
function song(id = 'song_a', name = 'Night Drive'): void {
  useApp.getState().addSong({ id, name, dur: 20, bpm: 120, nEv: 0, source: `C:\\Music\\${name}.wav` }, { activate: false });
  const A = fillerAnalysis({ bars: 10, bpm: 120 }) as Analysis;   // any analysis: 20 s at 120 BPM
  songDataFor(id).analysis = A;
}
function activateSongByHand(id: string): void {
  setActiveSong(id);
  useApp.setState({ activeSong: useApp.getState().songs.findIndex((s) => s.id === id) });
}

describe('the model', () => {
  it('+ FILLER: an entry with no audio, 4 bars at 120 BPM, the first one DEFAULT', () => {
    const a = addFiller();
    const b = addFiller('FILLER PEAK', 'ui', { bars: 8, bpm: 128 });
    expect(a).toMatchObject({ name: 'FILLER 1', source: '', dur: null, filler: { bars: 4, bpm: 120, isDefault: true } });
    expect(a.id).toMatch(/^filler_/);
    expect(a.fingerprint).toBeUndefined();
    expect(b.filler).toEqual({ bars: 8, bpm: 128 });
    expect(fillerEntries().map((f) => f.song.name)).toEqual(['FILLER 1', 'FILLER PEAK']);
    expect(fillerByRef('')?.song.id).toBe(a.id);
    expect(fillerByRef('peak')?.song.id).toBe(b.id);
    setDefaultFiller(b.id);
    expect(useApp.getState().songs.map((s) => !!s.filler?.isDefault)).toEqual([false, true]);
    expect(fillerByRef()?.song.id).toBe(b.id);
  });

  it('its loop and BPM are checked; a rename keeps it a filler', () => {
    const a = addFiller();
    expect(() => updateFiller(a.id, { bars: 3 })).toThrow(/1, 2, 4, 8, 16/);
    expect(() => updateFiller(a.id, { bpm: 400 })).toThrow(/30–300/);
    const b = updateFiller(a.id, { name: 'CHILL', bars: 2, bpm: 90 });
    expect(b).toMatchObject({ name: 'CHILL', filler: { bars: 2, bpm: 90, isDefault: true } });
  });

  it('remove: its own routes and TRANSPORT values go with it, the DEFAULT passes to the next filler', async () => {
    const a = addFiller();
    const b = addFiller('FILLER PEAK');
    await startFiller(a.id);
    addMapping(a.id, { source: { v: 'rt:low', name: 'RT·low', color: '#ff5c33' } });
    const app = { ...newTransportApp('Resolume', 'resolume', '127.0.0.1', '7000', true), id: 'tapp_r' };
    useSettings.getState().update('transportApps', [app]);
    setFillerCue(a.id, 'tapp_r', '/composition/columns/3/connect');
    song();
    expect(await removeFiller(a.id)).toBe(true);
    expect(useApp.getState().songs.some((s) => s.id === a.id)).toBe(false);
    expect(mappings().some((m) => m.songId === a.id)).toBe(false);
    expect(useSettings.getState().set.transportApps[0].songAddr?.[a.id]).toBeUndefined();
    expect(useApp.getState().songs.find((s) => s.id === b.id)?.filler?.isDefault).toBe(true);
    expect(runningFiller()).toBeNull();
  });

  it('DUPLICATE: its loops, notes and routes under a copy, not DEFAULT, right under it', async () => {
    const a = addFiller();
    songDataFor(a.id).kfTracks[0].keys = [[0, 0], [4, 1]];
    addMapping(a.id, { source: { v: `kf:${songDataFor(a.id).kfTracks[0].id}`, name: 'KEY·Track 1', color: '#7dd8ff' } });
    addFiller('FILLER 2');
    const c = duplicateFiller(a.id)!;
    expect(useApp.getState().songs.map((s) => s.name)).toEqual(['FILLER 1', 'FILLER 1 COPY', 'FILLER 2']);
    expect(c.filler?.isDefault).toBeUndefined();
    expect(songDataFor(c.id).kfTracks[0].keys).toEqual([[0, 0], [4, 1]]);
    expect(mappings().filter((m) => m.songId === c.id)).toHaveLength(1);
  });
});

describe('a punt', () => {
  it('is a cut: the engine takes the filler and its silent loop, the song stops, PLAY has nothing to play', async () => {
    song();
    activateSongByHand('song_a');
    const f = addFiller();
    await startFiller(f.id);
    expect(E.songId).toBe(f.id);
    expect(useApp.getState().songs[useApp.getState().activeSong].id).toBe(f.id);
    expect(E.A?.dur).toBeCloseTo(8, 9);                        // 4 bars of 4 beats at 120 BPM
    expect(E.A?.sections.map((s) => s.name)).toEqual(['LOOP']);
    expect(duration()).toBeCloseTo(8, 9);
    expect(useTransport.getState().playing).toBe(false);
    expect(useFillers.getState()).toMatchObject({ running: f.id, byHand: true, from: 'song_a', source: 'free' });
    expect(fillerRunning()).toBe(true);
    expect(routingStreaming(false)).toBe(true);                // its routes stream with the transport stopped
    play();
    togglePlay();
    expect(useTransport.getState().playing).toBe(false);
    expect(logEntries().some((e) => /a FILLER is running on the live beat/.test(e.msg))).toBe(true);
  });

  it('its lanes loop on its clock: with no live beat at its own BPM, KEY· routes read the loop where the clock is', async () => {
    const f = addFiller('CHILL', 'ui', { bars: 1, bpm: 120 });
    const lane = songDataFor(f.id).kfTracks[0];
    lane.smooth = false;
    lane.keys = [[0, 0], [4, 1]];   // a one-bar ramp, straight
    await startFiller(f.id);
    const m = addMapping(f.id, { source: { v: `kf:${lane.id}`, name: 'KEY·Track 1', color: '#7dd8ff' } });
    nowMs += 500;   // one beat at 120 BPM
    fillerTick(nowMs);
    const t = fillerLoopSec(nowMs);
    expect(t).toBeCloseTo(0.5, 6);
    expect(routeLive(m, t, 0).value).toBeCloseTo(0.25, 6);
    expect(trackValueAt(lane, t)).toBeCloseTo(0.25, 6);
    nowMs += 1500;  // three beats more: the bar is done, the loop starts over
    fillerTick(nowMs);
    expect(fillerLoopSec(nowMs)).toBeCloseTo(0, 6);
    // the transport's own playhead never moved
    expect(now()).toBe(0);
  });

  it('its MOODS faders move when it starts and go back when it ends', async () => {
    const moods: Mood[] = [{ id: 'mA', name: 'Calm', color: '#7dd8ff', weight: 0.2, mods: {} }, { id: 'mB', name: 'Chaos', color: '#ff4d8f', weight: 0, mods: {} }];
    setMoods(moods);
    song();
    activateSongByHand('song_a');
    const f = addFiller();
    useMoods.setState({ moods: useMoods.getState().moods.map((m) => (m.id === 'mB' ? { ...m, weight: 0.7 } : m)) });
    takeFillerMoods(f.id);
    useMoods.setState({ moods: useMoods.getState().moods.map((m) => (m.id === 'mB' ? { ...m, weight: 0.1 } : m)) });
    await startFiller(f.id);
    expect(useMoods.getState().moods.map((m) => m.weight)).toEqual([0.2, 0.7]);
    activateSongByHand('song_a');   // a song takes over
    expect(runningFiller()).toBeNull();
    expect(useMoods.getState().moods.map((m) => m.weight)).toEqual([0.2, 0.1]);
  });

  it('SONG goes back to the song that ran before it (a filler after a filler keeps the first one\'s)', async () => {
    song();
    activateSongByHand('song_a');
    const a = addFiller();
    const b = addFiller('FILLER 2');
    await startFiller(a.id);
    await startFiller(b.id);
    expect(useFillers.getState().from).toBe('song_a');
    const activate = vi.spyOn(await import('./songs'), 'activateSong').mockImplementation(async () => { activateSongByHand('song_a'); });
    expect((await backToSong())?.id).toBe('song_a');
    expect(activate).toHaveBeenCalledWith(0);
    expect(runningFiller()).toBeNull();
  });

  it('PANIC, then the filler started again — or another: SONG still goes back to the song it took over from, not the set list\'s first [0.58.1]', async () => {
    song('song_a', 'Intro');
    song('song_b', 'Third Song');
    activateSongByHand('song_b');
    const f = addFiller('FILLER CHILL'), g = addFiller('FILLER PEAK');
    await startFiller(f.id);
    expect(useFillers.getState().from).toBe('song_b');
    const { panic } = await import('./perform');
    panic();
    expect(useFillers.getState().from).toBe('song_b');            // nothing took over: kept with the stopped row
    await startFiller(f.id);                                       // a click on the stopped filler
    expect(useFillers.getState().from).toBe('song_b');
    panic();
    await startFiller(g.id);                                       // another filler after PANIC
    expect(useFillers.getState().from).toBe('song_b');
    const activate = vi.spyOn(await import('./songs'), 'activateSong').mockImplementation(async (i: number) => { activateSongByHand(useApp.getState().songs[i].id); });
    expect((await backToSong())?.id).toBe('song_b');               // it went to "Intro"
    expect(activate).toHaveBeenCalledWith(1);
    expect(useFillers.getState().from).toBeNull();                 // a song took over: nothing kept
  });

  it('✕ REMOVE on a filler started again after PANIC goes back to the song it took over from [0.58.1]', async () => {
    song('song_a', 'Intro');
    song('song_b', 'Third Song');
    activateSongByHand('song_b');
    const f = addFiller('FILLER CHILL');
    await startFiller(f.id);
    const { panic } = await import('./perform');
    panic();
    await startFiller(f.id);
    const activate = vi.spyOn(await import('./songs'), 'activateSong').mockImplementation(async (i: number) => { activateSongByHand(useApp.getState().songs[i].id); });
    expect(await removeFiller(f.id)).toBe(true);
    expect(activate).toHaveBeenCalledWith(1);
    expect(E.songId).toBe('song_b');
  });

  it('the timecode outputs hold where the song stood (never the filler\'s 00:00:00:00)', async () => {
    song();
    useApp.getState().updateSong(0, { tcOffset: '01:00:00:00' });
    activateSongByHand('song_a');
    const f = addFiller();
    const before = generatorShowAt(performance.now());
    expect(before).toBeCloseTo(3600, 3);
    await startFiller(f.id);
    expect(generatorShowAt(performance.now())).toBeCloseTo(3600, 3);
    holdTimecodeForFiller();   // a filler after a filler keeps the hold
    expect(generatorShowAt(performance.now())).toBeCloseTo(3600, 3);
  });

  it('PANIC, then the filler started again (or another one): still where the song stood — a song picked lets go [0.58.0 review]', async () => {
    song();
    useApp.getState().updateSong(0, { tcOffset: '01:00:00:00' });
    activateSongByHand('song_a');
    const f = addFiller('FILLER CHILL'), g = addFiller('FILLER PEAK');
    await startFiller(f.id);
    const { panic } = await import('./perform');
    panic();
    expect(E.songId).toBeNull();                                    // the engine holds nothing; the filler's row stays active
    expect(generatorShowAt(performance.now())).toBeCloseTo(3600, 3);
    await startFiller(f.id);                                        // a click on the stopped filler
    expect(generatorShowAt(performance.now())).toBeCloseTo(3600, 3);
    panic();
    await startFiller(g.id);                                        // another filler after PANIC
    expect(generatorShowAt(performance.now())).toBeCloseTo(3600, 3);
    activateSongByHand('song_a');                                   // the song carries its own timecode again
    expect(generatorShowAt(performance.now())).toBeCloseTo(3600, 3);
    expect(useFillers.getState().running).toBeNull();
  });

  it('a show opened after one that held: its filler row holds at 0, not at the closed show\'s time [0.58.0 review]', async () => {
    song();
    useApp.getState().updateSong(0, { tcOffset: '01:00:00:00' });
    activateSongByHand('song_a');
    const f = addFiller('FILLER CHILL');
    await startFiller(f.id);
    const { panic } = await import('./perform');
    panic();
    expect(generatorShowAt(performance.now())).toBeCloseTo(3600, 3);
    // another show: the same filler alone, its row the active entry, nothing running
    const file = serializeProject();
    file.strukture.songs = file.strukture.songs.filter((s) => s.filler);
    file.setlist = [];
    file.strukture.activeSongId = f.id;
    await loadProject(JSON.parse(JSON.stringify(file)));
    expect(runningFiller()).toBeNull();
    expect(generatorShowAt(performance.now())).toBeCloseTo(0, 3);
    expect(useFillers.getState().from).toBeNull();                 // nor the closed show's song to go back to [0.58.1]
  });
});

describe('the TRANSPORT cue', () => {
  const la = () => ({ ...newTransportApp('LightAct', 'lightact', '127.0.0.1', '8010', true), id: 'tapp_la', perSong: true, addr: lightactAddr(SONG_TOKEN) });
  const res = () => ({ ...newTransportApp('Resolume', 'resolume', '127.0.0.1', '7000', true), id: 'tapp_res' });
  const qlab = () => ({ ...newTransportApp('QLab', 'qlab', '127.0.0.1', '53000', true), id: 'tapp_q' });

  it('PER-SONG apps get their {song} address with the filler\'s name, other apps only an address typed for it — never a QLab GO', () => {
    const f = addFiller('FILLER CHILL');
    const apps = [la(), res(), qlab()];
    expect(fillerCuePackets('play', f.id, apps).map((p) => p.address)).toEqual(['/la/playctrl/timeline/fillerchill/play']);
    expect(fillerCuePackets('stop', f.id, apps).map((p) => p.address)).toEqual(['/la/playctrl/timeline/fillerchill/stop']);
    apps[1] = { ...apps[1], songAddr: { [f.id]: { play: '/composition/columns/3/connect' } } };
    expect(fillerCuePackets('play', f.id, apps).map((p) => [p.address, p.args])).toEqual([['/la/playctrl/timeline/fillerchill/play', [1]], ['/composition/columns/3/connect', [1]]]);
    // a column launch has no stop of its own
    expect(fillerCuePackets('stop', f.id, apps).map((p) => p.address)).toEqual(['/la/playctrl/timeline/fillerchill/stop']);
  });

  it('TC CHASE mutes the PER-SONG default, not an address typed for the filler (a timeline …/play stops on …/stop)', () => {
    const f = addFiller('FILLER CHILL');
    const chasing = { ...la(), chase: true };
    expect(fillerCuePackets('play', f.id, [chasing])).toEqual([]);
    const typed = { ...chasing, songAddr: { [f.id]: { play: '/la/playctrl/timeline/7/play' } } };
    expect(fillerCuePackets('play', f.id, [typed]).map((p) => p.address)).toEqual(['/la/playctrl/timeline/7/play']);
    expect(fillerCuePackets('stop', f.id, [typed]).map((p) => p.address)).toEqual(['/la/playctrl/timeline/7/stop']);
    // '' typed = nothing to this app
    expect(fillerCuePackets('play', f.id, [{ ...la(), songAddr: { [f.id]: { play: '' } } }])).toEqual([]);
  });

  it('Notch: the layer typed for the filler, right before its play', () => {
    const f = addFiller('FILLER CHILL');
    const notch = { ...newTransportApp('Notch', 'notch', '127.0.0.1', '9001', true), id: 'tapp_n', perSong: true, songValues: { [f.id]: '3' } };
    expect(fillerCuePackets('play', f.id, [notch]).map((p) => [p.address, p.args])).toEqual([['/notch/transport/layer', [3]], ['/notch/transport/play', [1]]]);
    expect(fillerCuePackets('play', f.id, [{ ...notch, songValues: {} }])).toEqual([]);
  });

  it('a click on a filler the set list already highlights (a show opened on it) still sends its cue', async () => {
    useSettings.getState().update('transportApps', [la()]);
    const sent: OutPacket[] = [];
    setTransportSender((p) => sent.push(...p));
    const stop = startTransportOut();
    try {
      const f = addFiller('FILLER CHILL');
      useApp.setState({ activeSong: 0 });
      sent.length = 0;
      await startFiller(f.id);
      expect(sent.map((p) => p.address)).toContain('/la/playctrl/timeline/fillerchill/play');
    } finally { stop(); }
  });

  it('goes out when the filler starts, and its stop when the song takes over', async () => {
    useSettings.getState().update('transportApps', [la()]);
    const sent: OutPacket[] = [];
    setTransportSender((p) => sent.push(...p));
    const stop = startTransportOut();
    try {
      song();
      activateSongByHand('song_a');
      const f = addFiller('FILLER CHILL');
      sent.length = 0;
      await startFiller(f.id);
      await Promise.resolve();
      expect(sent.map((p) => p.address)).toContain('/la/playctrl/timeline/fillerchill/play');
      sent.length = 0;
      activateSongByHand('song_a');
      await Promise.resolve();
      expect(sent.map((p) => p.address)).toContain('/la/playctrl/timeline/fillerchill/stop');
    } finally { stop(); }
  });
});

describe('the independent review [0.58.0]', () => {
  it('a punt while a song plays: the song\'s halt goes first, the filler\'s cue last — Notch ends on the filler\'s layer playing, a typed QLab cue is not stopped', async () => {
    const notch = { ...newTransportApp('Notch', 'notch', '127.0.0.1', '9001', true), id: 'tapp_n', perSong: true, songValues: {} as Record<string, string> };
    const qlab = { ...newTransportApp('QLab', 'qlab', '127.0.0.1', '53000', true), id: 'tapp_q' };
    song();
    const f = addFiller('FILLER CHILL');
    notch.songValues = { song_a: '1', [f.id]: '3' };
    useSettings.getState().update('transportApps', [notch, { ...qlab, songAddr: { [f.id]: { play: '/cue/F/start' } } }]);
    const sent: OutPacket[] = [];
    setTransportSender((p) => sent.push(...p));
    const stop = startTransportOut();
    try {
      activateSongByHand('song_a');
      play();
      await Promise.resolve();
      expect(useTransport.getState().playing).toBe(true);
      sent.length = 0;
      await startFiller(f.id);
      await new Promise((r) => setTimeout(r, 0));
      const toNotch = sent.filter((p) => p.port === 9001).map((p) => p.address);
      expect(toNotch.slice(-2)).toEqual(['/notch/transport/layer', '/notch/transport/play']);
      expect(sent.filter((p) => p.port === 9001 && p.address === '/notch/transport/layer').at(-1)?.args).toEqual([3]);
      const toQlab = sent.filter((p) => p.port === 53000).map((p) => p.address);
      expect(toQlab).toEqual(['/cue/F/start']);
    } finally { stop(); }
  });

  it('PANIC stops a running filler too (its stop goes out, its MOODS faders go back)', async () => {
    const { panic } = await import('./perform');
    const f = addFiller();
    await startFiller(f.id);
    expect(fillerRunning()).toBe(true);
    panic();
    expect(fillerRunning()).toBe(false);
    expect(E.songId).toBeNull();
    expect(routingStreaming(false)).toBe(false);
    expect(logEntries().some((e) => /stopped — PANIC/.test(e.msg))).toBe(true);
  });

  it('a punt while a song is still loading wins: the song is not made active over the filler', async () => {
    song();
    const d = songDataFor('song_a');
    d.buffer = { duration: 20, numberOfChannels: 1, sampleRate: 44100, length: 882000, getChannelData: () => new Float32Array(16) } as unknown as AudioBuffer;
    const f = addFiller();
    const songs = await import('./songs');
    const loading = songs.activateSong(0);
    await songs.activateSong(1);                 // the punt, while the song waits
    await loading;
    expect(E.songId).toBe(f.id);
    expect(runningFiller()?.id).toBe(f.id);
    expect(logEntries().some((e) => /was not made active — a filler started while it loaded/.test(e.msg))).toBe(true);
  });

  it('removing the active song never starts a filler in its place; removing a running filler whose song cannot play just ends it', async () => {
    song();
    const f = addFiller();
    useApp.getState().reorderSong(1, 0);                    // the filler first, the song after it
    activateSongByHand('song_a');
    const songs = await import('./songs');
    expect(await songs.removeSong(1)).toBe(true);
    expect(runningFiller()).toBeNull();
    expect(E.songId).toBeNull();
    song('song_b', 'No Audio');
    useApp.getState().updateSong(1, { missing: true });
    await startFiller(f.id);
    expect(await removeFiller(f.id)).toBe(true);
    expect(fillerRunning()).toBe(false);
    expect(E.songId).not.toBe(f.id);
  });
});

describe('the project file', () => {
  it('saves a filler with its loop, lanes and routes, and opens with no filler running', async () => {
    song();
    activateSongByHand('song_a');
    const f = addFiller('FILLER PEAK', 'ui', { bars: 8, bpm: 128 });
    songDataFor(f.id).kfTracks[0].keys = [[0, 0.5], [16, 1]];
    await startFiller(f.id);
    addMapping(f.id, { source: { v: 'rt:low', name: 'RT·low', color: '#ff5c33' } });
    const file = serializeProject();
    const entry = file.strukture.songs.find((s) => s.id === f.id)!;
    expect(file.strukture.schema).toBe(11);
    expect(entry).toMatchObject({ title: 'FILLER PEAK', filler: { bars: 8, bpm: 128, isDefault: true }, audio: { path: '' } });
    expect(entry.sections).toBeUndefined();
    expect(file.setlist.map((s) => s.id)).toEqual(['song_a']);   // the v1 set list is audio
    expect(file.strukture.activeSongId).toBe(f.id);
    await loadProject(JSON.parse(JSON.stringify(file)));
    const back = useApp.getState().songs.find((s) => s.id === f.id)!;
    expect(back).toMatchObject({ filler: { bars: 8, bpm: 128, isDefault: true }, missing: false, source: '' });
    expect(songDataFor(f.id).kfTracks[0].keys).toEqual([[0, 0.5], [16, 1]]);
    expect(mappings().filter((m) => m.songId === f.id)).toHaveLength(1);
    expect(runningFiller()).toBeNull();
    expect(E.songId).not.toBe(f.id);
  });

  it('saved while a filler ran, the songs fingerprinted: the set list\'s first song is the one decoded at the open — not deferred with the rest [0.58.0 review]', async () => {
    const { fileId } = await import('./songIdentity');
    const fp = (sha: string, name: string): string => {
      const id = fileId(sha);
      useApp.getState().addSong({ id, name, dur: 20, bpm: 120, nEv: 0, source: `C:\\Music\\${name}.wav`, fingerprint: { sha256: sha, size: 1000, durationSec: 20 } }, { activate: false });
      songDataFor(id).analysis = fillerAnalysis({ bars: 10, bpm: 120 }) as Analysis;
      return id;
    };
    const a = fp('a1'.repeat(32), 'Night Drive');
    fp('b2'.repeat(32), 'Bend and Break');
    const f = addFiller('WALK-IN');
    useApp.getState().reorderSong(2, 0);                         // the walk-in filler first
    activateSongByHand(a);
    await startFiller(f.id);
    const file = serializeProject();
    expect(file.strukture.activeSongId).toBe(f.id);
    const asked: string[] = [];
    await loadProject(JSON.parse(JSON.stringify(file)), async (s) => { asked.push(s.title); return { buffer: null, fingerprint: s.fingerprint ?? null, path: s.audio?.path ?? '' }; });
    expect(asked).toEqual(['Night Drive']);                        // it was [] — every song deferred, none loaded
    expect(runningFiller()).toBeNull();
  });
});
