import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
// (the settings and the app store first: the engine's import cycles load in the app's order)
import { defaultSettings, useSettings } from '@/settings/settings';
import { useApp } from '@/store/app';
import { allSongData, E, setActiveSong } from './state';
import { setMappings } from './routing';
import { resetDeckFollowForTest, runDeckFollowForTest, setDeckSync, type DjSnapshot } from './deckSync';
import { pause, seekTo, setRateLive, setTransportOwner, useTransport } from './clock';
import { setMoods } from './moods';
import { fillerRunning, resetFillersForTest, runningFiller } from './fillers';
import { addFiller, startFiller } from './fillerEdits';
import { panic } from './perform';
import { DEFAULT_ENGINES, resetTcFollowForTest, runFollow, useTimecode, type NativeEngineState } from './timecode';
import { logEntries } from '@/log/log';
import type { DjDeck, DjTrack } from './deckMatch';

/**
 * FILLER [0.58.0] — PANIC stops a running filler and its row stays the active entry: FOLLOW then holds. DECK SYNC FOLLOW
 * starts and brings back nothing (not the song, not the DEFAULT filler) until the followed deck plays another track, or a
 * song or a filler started by hand (PLAY is refused on the stopped filler); TC FOLLOW's hold for a filler started by hand
 * lasts through it, until the incoming timecode reaches another song.
 */
const trk = (p: Partial<DjTrack> = {}): DjTrack => ({
  state: 'ok', error: '', sourcePlayer: 2, slot: 3, trackType: 1, rekordboxId: 12, title: 'Night Drive', artist: '', album: '', key: '', genre: '',
  durationSec: 245, bpm: 124, beats: 500, firstBeatSec: 0.3, ...p,
});
const deck = (p: Partial<DjDeck> = {}): DjDeck => ({
  player: 2, name: 'CDJ-3000', ip: '', playing: true, playState: 3, onAir: true, onAirFromMixer: true, master: true, synced: false,
  pitchPercent: 0, trackBpm: 124, effectiveBpm: 124, beat: 1, beatInBar: 1, positionSec: 30, precise: true, gridTimed: false, trackLengthSec: 245,
  playingForMs: 1000, onAirForMs: 1000, statusAgeMs: 10, track: trk(), ...p,
});
const snap = (decks: DjDeck[]): DjSnapshot => ({
  ok: true, enabled: true, running: true, state: 'joined', message: '', error: '', joined: true, ourDevice: 5, interfaceIp: '', interfaceName: '',
  mixerPresent: false, mixerName: '', lastPacketAgeMs: 10, statusPackets: 1, beatPackets: 1, positionPackets: 1, devices: [], decks,
});
const poll = (d: Partial<DjDeck> = {}) => runDeckFollowForTest(snap([deck(d)]));
/** whatever FOLLOW asked for (an activation goes through a dynamic import) has had its time to land */
const settle = () => new Promise((r) => setTimeout(r, 50));
const linesFrom = (n: number, src: string) => logEntries().slice(n).filter((e) => e.src === src).map((e) => e.msg);

beforeEach(() => {
  useSettings.getState().replace(defaultSettings());
  setTransportOwner('local', 'test');
  useApp.setState({ songs: [], activeSong: 0, ready: true });
  allSongData().clear();
  setActiveSong(null);
  resetFillersForTest();
  if (useTransport.getState().playing) pause();
  setRateLive(1);
  seekTo(0);
  resetDeckFollowForTest();
  resetTcFollowForTest();
  setMappings([]);
  setMoods([]);
});
afterEach(() => {
  vi.restoreAllMocks();
  if (useTransport.getState().playing) pause();
  resetDeckFollowForTest();
  resetTcFollowForTest();
  resetFillersForTest();
  useTimecode.setState({ engines: DEFAULT_ENGINES() });
});

describe('DECK SYNC FOLLOW after PANIC stopped a filler', () => {
  beforeEach(() => {
    useApp.getState().addSong({ name: 'Night Drive', dur: 245, bpm: 124, nEv: 0, source: '' }, { activate: false });
    useApp.getState().addSong({ name: 'Bend and Break', dur: 245, bpm: 124, nEv: 0, source: '' }, { activate: false });
    useApp.setState({ ready: true, activeSong: 0 });
    setDeckSync({ on: true, follow: true, mode: 'master', pitch: false });
    useApp.getState().setSongDj(0, { title: 'Night Drive', via: 'xml' });
    useApp.getState().setSongDj(1, { title: 'Bend and Break', via: 'xml' });
  });

  it('a filler punted by hand over the followed song, then PANIC: nothing comes back on that track — the deck\'s next track does', async () => {
    const f = addFiller('FILLER PEAK');
    poll({ positionSec: 30 });
    expect(useTransport.getState().playing).toBe(true);
    await startFiller(f.id, 'ui');
    poll({ positionSec: 31 });
    expect(fillerRunning()).toBe(true);
    const n = logEntries().length;
    panic();
    expect(fillerRunning()).toBe(false);
    for (const p of [32, 32.2, 32.4]) poll({ positionSec: p });
    await settle();
    poll({ positionSec: 32.6 });
    await settle();
    expect(useApp.getState().songs[useApp.getState().activeSong].id).toBe(f.id);   // the filler's row, as PANIC left it
    expect(useTransport.getState().playing).toBe(false);
    expect(E.songId).toBeNull();
    expect(linesFrom(n, 'deck sync')).toEqual(['DECK SYNC · player 2 · PANIC — FOLLOW holds until the deck\'s next track, or a song or filler you start']);
    // the DJ plays the next set-list track: FOLLOW takes over
    poll({ positionSec: 1, track: trk({ title: 'Bend and Break', rekordboxId: 13 }) });
    await vi.waitFor(() => expect(useApp.getState().activeSong).toBe(1));
  });

  it('a filler punted by hand on a track not in the set list, then PANIC: the DEFAULT filler does not take over on that track', async () => {
    const chill = addFiller('FILLER CHILL');   // the DEFAULT
    const peak = addFiller('FILLER PEAK');
    const promo = trk({ title: 'Unknown Promo', rekordboxId: 77 });
    poll({ playing: false, track: promo });
    await startFiller(peak.id, 'ui');
    poll({ playing: false, track: promo });
    poll({ playing: true, track: promo, positionSec: 1 });
    const n = logEntries().length;
    panic();
    for (const p of [2, 2.2]) poll({ playing: true, track: promo, positionSec: p });
    await settle();
    poll({ playing: true, track: promo, positionSec: 2.4 });
    await settle();
    expect(fillerRunning()).toBe(false);
    expect(E.songId).toBeNull();
    expect(logEntries().slice(n).some((e) => /takes over/.test(e.msg))).toBe(false);
    // the next track not in the set list: FOLLOW falls back to the DEFAULT filler
    poll({ playing: true, track: trk({ title: 'Another Promo', rekordboxId: 78 }), positionSec: 1 });
    await vi.waitFor(() => expect(runningFiller()?.id).toBe(chill.id));
  });

  it('a song started by hand lets go: FOLLOW follows the deck again', async () => {
    const f = addFiller('FILLER PEAK');
    poll({ positionSec: 30 });
    await startFiller(f.id, 'ui');
    poll({ positionSec: 31 });
    panic();
    poll({ positionSec: 32 });
    await settle();
    expect(useTransport.getState().playing).toBe(false);
    const { activateSong } = await import('./songs');
    await activateSong(0);                     // SET LIST: the operator clicks the deck's song
    poll({ positionSec: 32.4 });
    expect(useTransport.getState().playing).toBe(true);
  });

  it('a filler started by hand after PANIC lets go: its own hold takes over until the deck\'s next track', async () => {
    const f = addFiller('FILLER PEAK');
    poll({ positionSec: 30 });
    await startFiller(f.id, 'ui');
    poll({ positionSec: 31 });
    panic();
    poll({ positionSec: 32 });
    const n = logEntries().length;
    await startFiller(f.id, 'ui');            // the same filler, clicked again
    poll({ positionSec: 32.4 });
    await settle();
    poll({ positionSec: 32.6 });
    expect(runningFiller()?.id).toBe(f.id);
    expect(linesFrom(n, 'deck sync')).toEqual(['DECK SYNC · player 2 · FILLER "FILLER PEAK" was started by hand — FOLLOW waits for the deck\'s next track']);
  });

  it('PANIC over a song (no filler) holds as a pause by hand always did', async () => {
    poll({ positionSec: 30 });
    expect(useTransport.getState().playing).toBe(true);
    const n = logEntries().length;
    panic();
    for (const p of [31, 31.2]) poll({ positionSec: p });
    await settle();
    expect(useTransport.getState().playing).toBe(false);
    expect(linesFrom(n, 'deck sync')).toEqual(['DECK SYNC · player 2 · transport paused by hand — DECK SYNC holds (press play to follow again)']);
  });
});

describe('TC FOLLOW: a filler started by hand, then PANIC', () => {
  const LTC = 2;
  const nat = (sec: number): (NativeEngineState | null)[] => DEFAULT_ENGINES().map((_, i) => (i === LTC ? { inputLocked: true, sourceState: 'locked', timecode: '', currentSec: sec, generatorRunning: false } : null));

  beforeEach(() => {
    useApp.getState().addSong({ name: 'Night Drive', dur: 200, bpm: 120, nEv: 0, source: '' }, { activate: false });
    useApp.getState().addSong({ name: 'Bend and Break', dur: 100, bpm: 120, nEv: 0, source: '' }, { activate: false });
    useApp.getState().updateSong(0, { tcOffset: '01:00:00:00' });
    useApp.getState().updateSong(1, { tcOffset: '01:04:00:00' });
    useApp.setState({ ready: true, activeSong: 0 });
    useSettings.getState().update('fps', '25');
    useTransport.setState({ dur: 200 });
    useTimecode.setState({ engines: DEFAULT_ENGINES().map((en, i) => (i === LTC ? { ...en, on: true, src: 'LTC', rate: '25', follow: true } : en)) });
  });

  it('the punt holds FOLLOW while the clock stays in the song — through PANIC too — and the next song takes over', async () => {
    const f = addFiller('FILLER CHILL');
    runFollow(nat(3630));
    runFollow(nat(3630.05));
    expect(useTransport.getState().playing).toBe(true);
    await startFiller(f.id, 'ui');
    const songs = await import('./songs');
    const activate = vi.spyOn(songs, 'activateSong').mockImplementation(async () => {});
    runFollow(nat(3630.1));
    runFollow(nat(3630.15));
    await settle();
    expect(activate).not.toHaveBeenCalled();
    expect(runningFiller()?.id).toBe(f.id);
    expect(logEntries().some((e) => e.src === 'timecode' && e.msg === 'ENG 3 · FILLER "FILLER CHILL" was started by hand — FOLLOW waits for the timecode to reach another song')).toBe(true);
    panic();
    runFollow(nat(3630.2));
    runFollow(nat(3630.25));
    await settle();
    expect(activate).not.toHaveBeenCalled();
    expect(useTransport.getState().playing).toBe(false);
    // the house clock reaches song 2
    runFollow(nat(3841));
    await vi.waitFor(() => expect(activate).toHaveBeenCalledWith(1));
  });
});
