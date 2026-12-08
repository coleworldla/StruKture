/**
 * BACKUP STRUKTURE [0.43.0] — the local followers on a STANDBY (§2.3): the LIVE computer drives the transport, so DECK
 * SYNC's FOLLOW only shadows — it still picks the deck and its song for the panel, but never runs deckFollowTick, never
 * learns a deck key (setSongDj, a project write) and is not "engaged" — and TC FOLLOW (and Auto-play) returns at once.
 * Neither touches the transport, and both keep their memory for a takeover. With this computer LIVE again both drive.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('./deckFollow', async (importOriginal) => {
  const m = await importOriginal<typeof import('./deckFollow')>();
  return { ...m, deckFollowTick: vi.fn(m.deckFollowTick) };
});

// (the settings and the app store first: the engine's import cycle through DECK VIEWER's waveforms loads in the app's order)
import { useSettings } from '@/settings/settings';
import { useApp } from '@/store/app';
import { deckFollowTick } from './deckFollow';
import { deckFollowMemory, resetDeckFollowForTest, runDeckFollowForTest, setDeckSync, stopDeckFollowForTest, useDeckSync, type DjSnapshot } from './deckSync';
import { deckSyncEngaged } from './deckSyncState';
import { DEFAULT_ENGINES, resetTcFollowForTest, runFollow, tcFollowMemForTest, tcFollowMemory, useTimecode, type NativeEngineState } from './timecode';
import { now, pause, rate, seekTo, setRateLive, setTransportOwner, useTransport } from './clock';
import { resetBackupGateForTest } from './backupGate';
import { logEntries } from '@/log/log';
import { perfClock } from '@/test/gateTestKit';
import type { DjDeck, DjTrack } from './deckMatch';

const track: DjTrack = {
  state: 'ok', error: '', sourcePlayer: 2, slot: 3, trackType: 1, rekordboxId: 77, title: 'Night Drive', artist: '', album: '', key: '', genre: '',
  durationSec: 245, bpm: 124, beats: 500, firstBeatSec: 0.3,
};
const deck = (p: Partial<DjDeck> = {}): DjDeck => ({
  player: 2, name: 'CDJ-3000', ip: '', playing: true, playState: 3, onAir: true, onAirFromMixer: true, master: true, synced: false,
  pitchPercent: 0, trackBpm: 124, effectiveBpm: 124, beat: 1, beatInBar: 1, positionSec: 30, precise: true, gridTimed: false, trackLengthSec: 245,
  playingForMs: 1000, onAirForMs: 1000, statusAgeMs: 10, track, ...p,
});
const snap = (decks: DjDeck[], o: Partial<DjSnapshot> = {}): DjSnapshot => ({
  ok: true, enabled: true, running: true, state: 'joined', message: '', error: '', joined: true, ourDevice: 5, interfaceIp: '', interfaceName: '',
  mixerPresent: false, mixerName: '', lastPacketAgeMs: 10, statusPackets: 1, beatPackets: 1, positionPackets: 1, devices: [], decks, ...o,
});

/** BACKUP on (the boot script's word) and the transport handed to the LIVE computer */
function standBy(): void {
  window.__STRUKTURE_BACKUP_BOOT__ = { enabled: true, designation: 'BACKUP', holds: { osc: true, dmx: true, midi: true, audio: true } };
  resetBackupGateForTest();
  setTransportOwner('mirror', 'test');
}
function live(): void {
  setTransportOwner('local', 'test');
  delete window.__STRUKTURE_BACKUP_BOOT__;
  resetBackupGateForTest();
}

beforeEach(() => {
  live();
  vi.mocked(deckFollowTick).mockClear();
  if (useTransport.getState().playing) pause();
  setRateLive(1);
  seekTo(0);
  useApp.setState({ songs: [], activeSong: 0, ready: true });
  useApp.getState().addSong({ name: 'Night Drive', dur: 245, bpm: 124, nEv: 0, source: '' });
  useApp.setState({ ready: true });
});
afterEach(() => {
  live();
  if (useTransport.getState().playing) pause();
  setRateLive(1);
  resetDeckFollowForTest();
  resetTcFollowForTest();
  useApp.setState({ songs: [], activeSong: 0 });
});

describe('DECK SYNC FOLLOW on a STANDBY', () => {
  beforeEach(() => {
    setDeckSync({ on: true, follow: true, mode: 'master', pitch: true });
    useApp.getState().setSongDj(0, { title: 'Night Drive', via: 'xml' });
  });

  it('shadows: the deck and its song for the panel, no deckFollowTick, no deck key learned, not engaged, the transport untouched — its memory kept', () => {
    // LIVE first: FOLLOW engages, starts the transport and learns the deck key of a song linked by its title
    runDeckFollowForTest(snap([deck()]));
    expect(vi.mocked(deckFollowTick)).toHaveBeenCalledTimes(1);
    expect(useTransport.getState().playing).toBe(true);
    expect(useApp.getState().songs[0].dj?.deckKeys).toEqual(['3:77:245']);
    const mem = deckFollowMemory();
    expect(mem).toMatchObject({ player: 2, songIndex: 0, engaged: true, started: true });
    pause();
    useApp.getState().setSongDj(0, { title: 'Night Drive', via: 'xml' });   // the key forgotten again
    const at = now();
    standBy();
    const setSongDj = vi.spyOn(useApp.getState(), 'setSongDj');
    runDeckFollowForTest(snap([deck({ positionSec: 90 })]));
    runDeckFollowForTest(snap([deck({ positionSec: 90.1, playing: false })]));
    expect(vi.mocked(deckFollowTick)).toHaveBeenCalledTimes(1);
    expect(setSongDj).not.toHaveBeenCalled();
    expect(useApp.getState().songs[0].dj?.deckKeys).toBeUndefined();
    expect(deckSyncEngaged()).toBe(false);
    expect(useDeckSync.getState().following).toBe(2);
    expect([useTransport.getState().playing, now()]).toEqual([false, at]);
    expect(deckFollowMemory()).toEqual(mem);
    setSongDj.mockRestore();
  });

  it('FOLLOW switched off on the LIVE computer reaches the STANDBY quietly: no "the transport is yours again", no rate given back', () => {
    runDeckFollowForTest(snap([deck({ pitchPercent: 2 })]));
    expect(rate()).toBeCloseTo(1.02, 9);
    pause();
    standBy();
    const n = logEntries().length;
    setDeckSync({ follow: false });
    stopDeckFollowForTest();                                       // what the poll does when FOLLOW is off
    expect(deckFollowMemory()).toMatchObject({ engaged: false });
    expect(rate()).toBeCloseTo(1.02, 9);                           // the rate is the LIVE computer's here: not given back
    expect(logEntries().slice(n).map((e) => e.msg)).toEqual([]);
  });

  it('LIVE again: FOLLOW drives once more', () => {
    standBy();
    runDeckFollowForTest(snap([deck()]));
    expect(vi.mocked(deckFollowTick)).not.toHaveBeenCalled();
    live();
    runDeckFollowForTest(snap([deck()]));
    expect(vi.mocked(deckFollowTick)).toHaveBeenCalledTimes(1);
    expect(useTransport.getState().playing).toBe(true);
  });
});

describe('TC FOLLOW on a STANDBY', () => {
  const locked = (sec: number): (NativeEngineState | null)[] => DEFAULT_ENGINES().map((_, i) => (i === 3 ? { inputLocked: true, sourceState: 'locked', timecode: '', currentSec: sec, generatorRunning: false } : null));
  beforeEach(() => {
    useApp.getState().updateSong(0, { tcOffset: '01:00:00:00' });
    useSettings.getState().update('fps', '30');
    useTimecode.setState({ engines: DEFAULT_ENGINES().map((en, i) => (i === 3 ? { on: true, src: 'Art-Net', rate: '30', follow: true } : en)) });
    useTransport.setState({ dur: 245 });                           // the song's length (no audio decoded: the silent clock)
  });
  afterEach(() => { useSettings.getState().update('tcAutoPlay', false); useTimecode.setState({ engines: DEFAULT_ENGINES() }); useTransport.setState({ dur: 60 }); });

  it('runFollow returns at once — the transport untouched, FOLLOW\'s memory kept; LIVE again it chases', () => {
    const perf = perfClock(1000);
    try {
      runFollow(locked(3610));                                     // LIVE: it chases (01:00:10:00 is 10 s into the song)
      expect(useTransport.getState().playing).toBe(true);
      expect(now()).toBeCloseTo(10, 6);
      const mem = { ...tcFollowMemForTest(3) };
      expect(mem).toMatchObject({ engaged: true, started: true });
      expect(tcFollowMemory()).toEqual([{ slot: 3, engaged: true, started: true, lead: 0 }]);   // what the live state carries to the other computer
      standBy();
      perf.step(1000);
      runFollow(locked(3700));                                     // the house clock 89 s on: a LIVE computer would re-seek
      perf.step(50);
      runFollow(locked(3700.05));
      expect(useTransport.getState().playing).toBe(true);
      expect(now()).toBeCloseTo(11.05, 6);                          // it ran on, untouched
      expect(tcFollowMemForTest(3)).toEqual(mem);
      live();
      perf.step(50);
      runFollow(locked(3700.1));
      perf.step(50);
      runFollow(locked(3700.15));
      expect(now()).toBeCloseTo(100.15, 6);
    } finally { perf.restore(); }
  });

  it('Auto-play from timecode stands down the same way', () => {
    useTimecode.setState({ engines: DEFAULT_ENGINES().map((en, i) => (i === 3 ? { on: true, src: 'Art-Net', rate: '30' } : en)) });
    useSettings.getState().update('tcAutoPlay', true);
    standBy();
    runFollow(locked(3610));
    expect(useTransport.getState().playing).toBe(false);
    live();
    runFollow(locked(3610));
    expect(useTransport.getState().playing).toBe(true);
  });
});
