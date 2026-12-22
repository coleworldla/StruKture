/**
 * Two songs asked for one after the other [0.64.0]: the newest pick is the one that lands, whichever loads first. Until
 * then a song that had to decode or be analysed took the show back when it was ready — its playhead at 0, the song that
 * was playing gone. Decodes and analyses here wait on gates the tests open.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Analysis } from './analysis';

interface Gate { open: () => void; wait: Promise<void> }
const gate = (): Gate => { let open = () => undefined as void; const wait = new Promise<void>((r) => { open = r; }); return { open, wait }; };
const decodes = new Map<string, Gate>();
const analyses = new Map<string, Gate>();
const decoded: string[] = [];
const analysed: string[] = [];
let broken = '';

vi.mock('@/bridge/juce', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/bridge/juce')>(),
  isNative: () => true,
  invoke: async (name: string, args: unknown[] = []) => (name === 'registerAudioFile' ? { ok: true, url: String(args[0]) } : {}),
}));
class SilentAudioContext {
  currentTime = 0; outputLatency = 0; state = 'running'; destination = {};
  resume() { return Promise.resolve(); }
  createBufferSource() { return { buffer: null, playbackRate: { value: 1 }, onended: null, connect: (n: unknown) => n, disconnect() {}, start() {}, stop() {} }; }
  createGain() { return { gain: { value: 1 }, connect: (n: unknown) => n, disconnect() {} }; }
  getOutputTimestamp() { return { contextTime: 0, performanceTime: performance.now() }; }
}
vi.stubGlobal('AudioContext', SilentAudioContext);
/** a decoded file: which one, and which side of it */
type Named = AudioBuffer & { file: string };
function buffer(file: string, channels = 1): Named {
  const ch = new Float32Array(16);
  return { file, numberOfChannels: channels, length: 60 * 48000, sampleRate: 48000, duration: 60, getChannelData: () => ch } as unknown as Named;
}
function analysisOf(file: string): Analysis & { file: string } {
  const c = new Float32Array(600).fill(0.5);
  return { file, dur: 60, sr: 48000, C: { full: c, low: c, bass: c, mid: c, high: c, pitch: c, energy: c, brightness: c, vocal: c, density: c }, pitchData: c, wpk: c, flux: c, bpm: 120, beatDur: 0.5, beats: [0], downbeats: [0], events: { KICK: [], SNARE: [], HAT: [] }, allEvents: [], sections: [], bassNotes: [], totalBeats: 120 } as unknown as Analysis & { file: string };
}
vi.mock('./clock', async (importOriginal) => {
  const clock = await importOriginal<typeof import('./clock')>();
  return {
    ...clock,
    decodeAudio: async (bytes: ArrayBuffer) => { const file = new TextDecoder().decode(bytes); decoded.push(file); await decodes.get(file)?.wait; return buffer(file); },
    setBuffer: vi.fn(clock.setBuffer),
  };
});
vi.mock('./analysis', async (importOriginal) => ({
  ...await importOriginal<typeof import('./analysis')>(),
  analyzeBuffer: async (b: Named, step: (i: number) => Promise<void>) => { const run = analysed.push(b.file); await step(0); await analyses.get(b.file)?.wait; if (broken === b.file) throw new Error('cannot analyse it'); return { ...analysisOf(b.file), run }; },
}));

const { activateSong, addAndAnalyze, cancelBackgroundLoading, relinkSong, removeSong, setSongChannel, setWarmOnOpen } = await import('./songs');
const { E, allSongData, setActiveSong, songDataFor } = await import('./state');
const { play, setBuffer, useTransport } = await import('./clock');
const { transportReading, songSwitchingIn, songSwitchNotTaken } = await import('./transportReading');
const { useApp } = await import('@/store/app');
const { useSettings, defaultSettings } = await import('@/settings/settings');
const { clearLog, logEntries } = await import('@/log/log');
const { setFileStore, fs } = await import('@/persist/fs');
const { MemoryFileStore } = await import('@/persist/fsMemory');
const { usePrefs } = await import('@/persist/prefs');
const { useLibrary, resetLibraryGateForTest } = await import('./libraryStore');

const settle = (ms = 90) => new Promise((r) => setTimeout(r, ms));
const rowName = () => useApp.getState().songs[useApp.getState().activeSong]?.name;
const engineName = () => useApp.getState().songs.find((s) => s.id === E.songId)?.name ?? null;
/** the file the clock plays */
const clockFile = () => (vi.mocked(setBuffer).mock.calls.at(-1)?.[0] as Named | null | undefined)?.file ?? null;
const flags = () => ({ ready: useApp.getState().ready, loading: useApp.getState().songs.filter((s) => s.loading).map((s) => s.name) });
const lines = (part: string) => logEntries().filter((e) => e.msg.includes(part));

/** A listed song; decoded and analysed when `loaded`. */
function song(name: string, loaded: boolean): number {
  const file = `D:/${name}.wav`;
  const i = useApp.getState().addSong({ id: `song_${name.replace(/\W/g, '').toLowerCase()}`, name, dur: 60, bpm: 120, nEv: 0, source: file }, { activate: false });
  if (loaded) { const d = songDataFor(useApp.getState().songs[i].id); d.buffer = buffer(file); d.analysis = analysisOf(file); }
  return i;
}
/** One thing the test holds back: opened by the returned gate. */
function hold(where: Map<string, Gate>, name: string): Gate { const g = gate(); where.set(`D:/${name}.wav`, g); return g; }

beforeEach(async () => {
  cancelBackgroundLoading();
  setWarmOnOpen(false);
  decodes.clear(); analyses.clear(); decoded.length = 0; analysed.length = 0; broken = '';
  setFileStore(new MemoryFileStore());
  for (const n of ['Juno Hale', 'Night Signal', 'Glass Harbor', 'New Harbor']) await fs().writeText(`D:/${n}.wav`, n);
  usePrefs.setState({ home: '/Users/test/Documents/StruKture', recent: [], lastProject: '' });
  useLibrary.setState({ entries: [], scannedAt: 0 });
  resetLibraryGateForTest();
  useSettings.getState().replace(defaultSettings());
  setBuffer(null);
  setActiveSong(null);
  allSongData().clear();
  useApp.setState({ songs: [], activeSong: 0, ready: true });
  vi.stubGlobal('fetch', async (url: string) => ({ ok: true, arrayBuffer: async () => new TextEncoder().encode(url).buffer }));
  vi.mocked(setBuffer).mockClear();
  clearLog();
});

describe('a song picked while another one loads', () => {
  it('a song still decoding never takes the show from the decoded one picked after it', async () => {
    song('Juno Hale', true); const b = song('Night Signal', false), c = song('Glass Harbor', true);
    await activateSong(0);
    const decode = hold(decodes, 'Night Signal');
    const first = activateSong(b);
    await settle(20);
    expect(flags()).toEqual({ ready: false, loading: ['Night Signal'] });
    await activateSong(c);
    play();
    expect({ row: rowName(), engine: engineName(), clock: clockFile(), playing: useTransport.getState().playing, ...flags() })
      .toEqual({ row: 'Glass Harbor', engine: 'Glass Harbor', clock: 'D:/Glass Harbor.wav', playing: true, ready: true, loading: ['Night Signal'] });
    decode.open();
    await first; await settle();
    expect({ row: rowName(), engine: engineName(), clock: clockFile(), playing: useTransport.getState().playing, ...flags() })
      .toEqual({ row: 'Glass Harbor', engine: 'Glass Harbor', clock: 'D:/Glass Harbor.wav', playing: true, ready: true, loading: [] });
    expect(lines('"Night Signal" was not made active — "Glass Harbor" was picked while it loaded')).toHaveLength(1);
    // its decode is kept: the next pick lands without another
    const before = decoded.length;
    await activateSong(b);
    expect(engineName()).toBe('Night Signal');
    expect(decoded.length).toBe(before);
  });

  it('a song being analysed gives way too: the engine, the row, the audio and the transport stay the newer song\'s', async () => {
    song('Juno Hale', true); const b = song('Night Signal', false), c = song('Glass Harbor', true);
    await activateSong(0);
    const analysis = hold(analyses, 'Night Signal');
    const first = activateSong(b);
    await settle();
    expect(transportReading()).toMatchObject({ songName: 'Night Signal', switching: true });
    expect(useApp.getState().ready).toBe(false);
    await activateSong(c);
    play();
    analysis.open();
    await first; await settle();
    expect({ row: rowName(), engine: engineName(), clock: clockFile(), playing: useTransport.getState().playing, ...flags() })
      .toEqual({ row: 'Glass Harbor', engine: 'Glass Harbor', clock: 'D:/Glass Harbor.wav', playing: true, ready: true, loading: [] });
    expect((E.A as unknown as { file: string }).file).toBe('D:/Glass Harbor.wav');
    expect(transportReading()).toMatchObject({ songName: 'Glass Harbor', switching: false });
    expect(songSwitchNotTaken()).toBeNull();
    // its analysis is kept: the next pick does not analyse it again
    await activateSong(b);
    expect(engineName()).toBe('Night Signal');
    expect(analysed).toEqual(['D:/Night Signal.wav']);
  });

  it('two songs that both have to decode: the last pick lands, whichever is ready first', async () => {
    const b = song('Night Signal', false), c = song('Glass Harbor', false);
    const slow = hold(decodes, 'Glass Harbor');
    const one = activateSong(b), two = activateSong(c);
    await one; await settle();
    expect(engineName()).toBeNull();                                          // Night Signal was ready first and stands back
    expect(useApp.getState()).toMatchObject({ activeSong: c, ready: false });  // Glass Harbor still loads
    slow.open();
    await two;
    expect({ row: rowName(), engine: engineName(), ...flags() }).toEqual({ row: 'Glass Harbor', engine: 'Glass Harbor', ready: true, loading: [] });
  });

  it('the same song asked for again while it loads goes on loading, once — and lands where the last asker put it', async () => {
    const b = song('Night Signal', false);
    const analysis = hold(analyses, 'Night Signal'), decode = hold(decodes, 'Night Signal');
    const one = activateSong(b);
    await settle(20);
    const two = activateSong(b, { at: () => 12.5 });     // DECK SYNC asks for the song its deck plays
    decode.open();
    await settle();
    const three = activateSong(b);                       // and a third time, while it is analysed
    analysis.open();
    await Promise.all([one, two, three]);
    expect(engineName()).toBe('Night Signal');
    expect(decoded).toEqual(['D:/Night Signal.wav']);
    expect(analysed).toEqual(['D:/Night Signal.wav']);
    expect(vi.mocked(setBuffer).mock.calls.filter((x) => x[0])).toHaveLength(1);
    expect(transportReading().positionSec).toBeCloseTo(12.5, 3);
    expect(lines('was not made active')).toHaveLength(0);
  });

  it('a newer pick that has no audio ends the switch: the clock goes back to the song the engine holds', async () => {
    song('Juno Hale', true); const b = song('Night Signal', false), c = song('Low Tide', false);
    useApp.getState().updateSong(c, { missing: true });
    await activateSong(0);
    const analysis = hold(analyses, 'Night Signal');
    const first = activateSong(b);
    await settle();
    expect(clockFile()).toBe('D:/Night Signal.wav');
    await activateSong(c);
    analysis.open();
    await first; await settle();
    expect({ engine: engineName(), clock: clockFile(), row: rowName(), ...flags() }).toEqual({ engine: 'Juno Hale', clock: 'D:/Juno Hale.wav', row: 'Low Tide', ready: true, loading: [] });
    expect(songSwitchingIn()).toBeNull();
  });

  it('an analysis that fails after its song was given up says so in the LOG and changes nothing', async () => {
    const b = song('Night Signal', false), c = song('Glass Harbor', true);
    const analysis = hold(analyses, 'Night Signal');
    broken = 'D:/Night Signal.wav';
    const first = activateSong(b);
    await settle();
    await activateSong(c);
    analysis.open();
    await first; await settle();
    expect({ engine: engineName(), row: rowName(), err: useApp.getState().err ?? '', ...flags() }).toEqual({ engine: 'Glass Harbor', row: 'Glass Harbor', err: '', ready: true, loading: [] });
    expect(lines('cannot analyse it')).toHaveLength(1);
  });
});

describe('the set list changes while a song loads', () => {
  it('reordered: the song lands on its own row', async () => {
    const b = song('Night Signal', false); song('Glass Harbor', true);
    const decode = hold(decodes, 'Night Signal');
    const first = activateSong(b);
    await settle(20);
    useApp.getState().reorderSong(0, 2);
    decode.open();
    await first;
    expect({ row: rowName(), engine: engineName(), order: useApp.getState().songs.map((s) => s.name) }).toEqual({ row: 'Night Signal', engine: 'Night Signal', order: ['Glass Harbor', 'Night Signal'] });
    expect(useApp.getState().songs.map((s) => s.source)).toEqual(['D:/Glass Harbor.wav', 'D:/Night Signal.wav']);
  });

  it('removed: the song the engine holds is the active one again, ready', async () => {
    song('Glass Harbor', true); song('Juno Hale', true); const b = song('Night Signal', false);
    await activateSong(1);
    const analysis = hold(analyses, 'Night Signal');
    const first = activateSong(b);
    await settle();
    expect(await removeSong(b)).toBe(true);
    analysis.open();
    await first; await settle();
    expect({ row: rowName(), engine: engineName(), clock: clockFile(), ...flags() }).toEqual({ row: 'Juno Hale', engine: 'Juno Hale', clock: 'D:/Juno Hale.wav', ready: true, loading: [] });
    expect(songSwitchingIn()).toBeNull();
  });

  it('another show opened with the same song in it: the load of the closed show does not reach it', async () => {
    const b = song('Night Signal', false);
    const decode = hold(decodes, 'Night Signal');
    const first = activateSong(b);
    await settle(20);
    // what project.ts resetWorkspace and the open do
    cancelBackgroundLoading();
    allSongData().clear();
    useApp.setState({ songs: [], activeSong: 0, ready: true });
    song('Night Signal', false);
    decode.open();
    await first; await settle();
    expect(engineName()).toBeNull();
    expect(songDataFor('song_nightsignal').buffer).toBeNull();
    await activateSong(0);
    expect(engineName()).toBe('Night Signal');
    expect(flags()).toEqual({ ready: true, loading: [] });
  });

  it('the other channel chosen while the song is analysed: the old side\'s analysis is not taken for the new one\'s', async () => {
    const b = song('Night Signal', false);
    const old = hold(analyses, 'Night Signal');
    const first = activateSong(b);
    await settle();
    const again = setSongChannel(b, 'left');
    await settle(20);
    old.open();
    await Promise.all([first, again]);
    expect(analysed).toEqual(['D:/Night Signal.wav', 'D:/Night Signal.wav']);
    expect((E.A as unknown as { run: number }).run).toBe(2);
    expect({ engine: engineName(), ...flags() }).toEqual({ engine: 'Night Signal', ready: true, loading: [] });
  });

  it('its channel detected by an import while it is analysed: analysed on that side, and still made active', async () => {
    const b = song('Night Signal', false);
    const old = hold(analyses, 'Night Signal');
    const first = activateSong(b);
    await settle();
    useApp.getState().updateSong(b, { channel: 'right' });   // (importQueue.ts autoDetectLtc: no activation of its own)
    old.open();
    await first;
    expect((E.A as unknown as { run: number }).run).toBe(2);
    expect({ engine: engineName(), ...flags() }).toEqual({ engine: 'Night Signal', ready: true, loading: [] });
  });

  it('relinked while the set list is reordered: the file goes to the song it was picked for', async () => {
    song('Night Signal', false); song('Low Tide', false);
    const [night, low] = useApp.getState().songs.map((s) => s.id);
    songDataFor(night).cues = [{ id: 'c1', t: 1, name: 'NIGHT', dept: 'lighting', notes: '' } as never];
    songDataFor(low).cues = [{ id: 'c2', t: 1, name: 'LOW', dept: 'lighting', notes: '' } as never];
    const decode = hold(decodes, 'New Harbor');
    const relinking = relinkSong(0, 'D:/New Harbor.wav');
    await settle(20);
    useApp.getState().reorderSong(0, 2);
    decode.open();
    expect(await relinking).toBe(true);
    const got = useApp.getState().songs.map((s) => ({ name: s.name, source: s.source, cues: songDataFor(s.id).cues.map((c) => c.name) }));
    expect(got).toEqual([{ name: 'Low Tide', source: 'D:/Low Tide.wav', cues: ['LOW'] }, { name: 'Night Signal', source: 'D:/New Harbor.wav', cues: ['NIGHT'] }]);
    expect({ row: rowName(), engine: engineName() }).toEqual({ row: 'Night Signal', engine: 'Night Signal' });
  });

  it('removed while its new audio is read: nothing is relinked', async () => {
    song('Night Signal', false); song('Low Tide', false);
    const decode = hold(decodes, 'New Harbor');
    const relinking = relinkSong(0, 'D:/New Harbor.wav');
    await settle(20);
    useApp.getState().removeSong(0);
    decode.open();
    expect(await relinking).toBe(false);
    expect(useApp.getState().songs.map((s) => [s.name, s.source])).toEqual([['Low Tide', 'D:/Low Tide.wav']]);
  });

  it('added from its library record while the set list is reordered: the record\'s title goes to the added song', async () => {
    song('Juno Hale', true);
    const sha = 'd'.repeat(64);
    await fs().writeText('/Users/test/Documents/StruKture/Songs/Glass/song.json', JSON.stringify({ v: 1, id: `song_${sha.slice(0, 12)}`, title: 'Glass Harbor', fingerprint: { sha256: sha, size: 1, durationSec: 60 }, audio: { path: '', name: '' }, tcOffset: '03:00:00:00', bpm: 120, notes: [], kfTracks: [], cues: [], seeded: true, analysisCache: { v: 1, file: 'analysis.json' }, savedAt: '' }));
    const store = fs() as InstanceType<typeof MemoryFileStore>;
    const read = store.readText.bind(store);
    let moved = false;
    vi.spyOn(store, 'readText').mockImplementation(async (p: string) => { if (p.endsWith('analysis.json') && !moved) { moved = true; useApp.getState().reorderSong(1, 0); } return read(p); });
    const at = await addAndAnalyze('glass raw', buffer('D:/Glass Harbor.wav'), 'D:/Glass Harbor.wav', { sha256: sha, size: 1, durationSec: 60 });
    expect(moved).toBe(true);
    expect(useApp.getState().songs.map((s) => [s.name, s.tcOffset])).toEqual([['Glass Harbor', '03:00:00:00'], ['Juno Hale', '00:00:00:00']]);
    expect(at).toBe(0);
    expect(engineName()).toBe('Glass Harbor');
  });
});

it('a tempo map with changes past the end of the song\'s audio activates: they are left out, and said once', async () => {
  const b = song('Night Signal', true);
  const d = songDataFor(useApp.getState().songs[b].id);
  d.tempoMap = [{ start: 0, bpm: 120 }, { start: 30, bpm: 128 }, { start: 61, bpm: 90 }];
  await activateSong(b);
  expect({ engine: engineName(), ...flags() }).toEqual({ engine: 'Night Signal', ready: true, loading: [] });
  expect(d.tempoMap).toEqual([{ start: 0, bpm: 120 }, { start: 30, bpm: 128 }]);
  expect(E.A!.tempoMap).toEqual(d.tempoMap);
  expect(lines('"Night Signal" · 1 tempo change past the song\'s end left out — check TEMPO')).toHaveLength(1);
});
