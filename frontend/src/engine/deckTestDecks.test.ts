/**
 * DECK VIEWER's slots [0.59.6]: TEST DECKS (a set-list song played on an empty slot as that player), the designators A and
 * B (AUTO takes the first deck that connects and HOLDS it; a number pins one) and M (what FOLLOW follows), and HOLD THE
 * LAST TRACK — through DECK SYNC's own snapshot and FOLLOW, so what follows a CDJ follows a test deck.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
// (the settings and the app store first: the engine's import cycle through DECK VIEWER's waveforms loads in the app's order)
import '@/settings/settings';
import { useApp } from '@/store/app';
import { clearableDecks, clearDecks, clearLastSeen, followOutput, followPlayer, resetDeckFollowForTest, runDeckFollowForTest, setDeckName, setDeckSync, setDesignator, setFollowOutput, useDeckSync, type DjSnapshot } from './deckSync';
import { logEntries } from '@/log/log';
import { clearTestDecks, cueTestDeck, ejectTestDeck, loadTestDeck, playTestDeck, seekTestDeck, setTestMaster, testDecks, useTestDecks } from './deckTest';
import { resolveDesignators, type DjDeck, type DjTrack } from './deckMatch';
import { now, pause, setRateLive, setTransportOwner, useTransport } from './clock';
import { deckSyncConfig } from './deckSync';
import { perfClock } from '@/test/gateTestKit';

const track: DjTrack = {
  state: 'ok', error: '', sourcePlayer: 3, slot: 3, trackType: 1, rekordboxId: 77, title: 'Elsewhere', artist: '', album: '', key: '', genre: '',
  durationSec: 200, bpm: 124, beats: 400, firstBeatSec: 0.3,
};
const cdj = (p: Partial<DjDeck> = {}): DjDeck => ({
  player: 3, name: 'CDJ-3000', ip: '', playing: true, playState: 3, onAir: true, onAirFromMixer: true, master: true, synced: false,
  pitchPercent: 0, trackBpm: 124, effectiveBpm: 124, beat: 1, beatInBar: 1, positionSec: 30, precise: true, gridTimed: false, trackLengthSec: 200,
  playingForMs: 1000, onAirForMs: 1000, statusAgeMs: 10, track, ...p,
});
const snap = (decks: DjDeck[], o: Partial<DjSnapshot> = {}): DjSnapshot => ({
  ok: true, enabled: false, running: false, state: 'off', message: '', error: '', joined: false, ourDevice: 0, interfaceIp: '', interfaceName: '',
  mixerPresent: false, mixerName: '', lastPacketAgeMs: null, statusPackets: 0, beatPackets: 0, positionPackets: 0, devices: [], decks, ...o,
});

let perf: ReturnType<typeof perfClock>;
let A = '';
beforeEach(() => {
  perf = perfClock(10000);
  setTransportOwner('local', 'test');
  resetDeckFollowForTest();
  clearTestDecks();
  if (useTransport.getState().playing) pause();
  setRateLive(1);
  useApp.setState({ songs: [], activeSong: 0 });
  useApp.getState().addSong({ name: 'Night Drive', dur: 245, bpm: 124, nEv: 0, source: '' });
  useApp.getState().addSong({ name: 'Interlude', dur: 0, bpm: 120, nEv: 0, source: '', filler: { bars: 4, bpm: 120 } });
  A = useApp.getState().songs[0].id;
  useApp.setState({ activeSong: 0, ready: true });
  useTransport.setState({ dur: 245 });
  useDeckSync.setState({ designated: { a: 0, b: 0 }, lastSeen: {}, following: 0 });
  setDeckSync({ on: false, mix: false, follow: true, mode: 'a', deckA: 0, deckB: 0, pitch: true });
});
afterEach(() => {
  if (useTransport.getState().playing) pause();
  clearTestDecks();
  resetDeckFollowForTest();
  perf.restore();
});

describe('the designators A and B', () => {
  it('AUTO: A the first deck that connects, B the next — by player number; a deck MIX hears is none of them', () => {
    expect(resolveDesignators([{ player: 4 }, { player: 2 }, { player: 21, mix: { songId: 'x', score: 1, margin: 1, lead: true } }], { a: 0, b: 0 }, { a: 0, b: 0 })).toEqual({ a: 2, b: 4 });
    expect(resolveDesignators([], { a: 0, b: 0 }, { a: 0, b: 0 })).toEqual({ a: 0, b: 0 });
  });

  it('AUTO holds its deck through a drop — FOLLOW never jumps to another one — and never takes the deck the other is pinned to', () => {
    expect(resolveDesignators([{ player: 2 }], { a: 0, b: 0 }, { a: 4, b: 0 })).toEqual({ a: 4, b: 2 });
    expect(resolveDesignators([{ player: 2 }, { player: 5 }], { a: 0, b: 2 }, { a: 0, b: 0 })).toEqual({ a: 5, b: 2 });
    expect(resolveDesignators([{ player: 2 }], { a: 0, b: 2 }, { a: 0, b: 0 })).toEqual({ a: 0, b: 2 });
  });

  it('a pinned one holds its player whatever the decks do; pressing AUTO lets go and takes the first deck again', () => {
    runDeckFollowForTest(snap([cdj({ player: 3 }), cdj({ player: 5, master: false, onAir: false })]));
    expect(useDeckSync.getState().designated).toEqual({ a: 3, b: 5 });
    setDesignator('a', 6);
    runDeckFollowForTest(snap([cdj({ player: 3 })]));
    expect(useDeckSync.getState().designated.a).toBe(6);
    expect(followPlayer()).toBe(6);
    setDesignator('a', 0);
    runDeckFollowForTest(snap([cdj({ player: 3 }), cdj({ player: 5, master: false, onAir: false })]));
    expect(useDeckSync.getState().designated).toEqual({ a: 3, b: 5 });
  });

  it('M: A, B, MASTER, ON AIR or INTERNAL — INTERNAL is FOLLOW off', () => {
    setFollowOutput('b');
    expect([deckSyncConfig().follow, deckSyncConfig().mode, followOutput()]).toEqual([true, 'b', 'b']);
    setFollowOutput('internal');
    expect([deckSyncConfig().follow, followOutput()]).toEqual([false, 'internal']);
    setFollowOutput('onair');
    expect(followOutput()).toBe('onair');
  });

  it('a slot keeps its name with the project', () => {
    setDeckName(2, '  DJ A ');
    expect(deckSyncConfig().names).toEqual(['', 'DJ A', '', '', '', '']);
  });

  it('the LOG says what each change set — never "[object Object]" [0.59.9]', () => {
    const before = logEntries().length;
    setFollowOutput('onair');
    setFollowOutput('internal');
    setDesignator('b', 4);
    setDeckName(3, 'Booth');
    setDeckSync({ pitch: false }, 'DECK SYNC follows the pitch');
    const lines = logEntries().slice(before).filter((e) => e.src === 'settings').map((e) => e.msg);
    expect(lines).toEqual(['DECK SYNC follow → ON AIR', 'DECK SYNC follow → off — INTERNAL', 'DECK B → deck 4', 'DECK 3 name → "Booth"', 'DECK SYNC follows the pitch → off']);
  });
});

describe('TEST DECKS', () => {
  it('load a set-list song on an empty slot — not on a slot a player holds, nor a filler, nor past 6', () => {
    expect(loadTestDeck(7, A)).toContain('player 1-6');
    expect(loadTestDeck(3, A, true)).toContain('on the network');
    expect(loadTestDeck(2, useApp.getState().songs[1].id)).toContain('filler');
    expect(loadTestDeck(2, A)).toBeNull();
    expect(useTestDecks.getState().decks[2]).toMatchObject({ songId: A, playing: false, onAir: true, master: true });
  });

  it('plays as that player: PLAY runs its playhead, PAUSE holds it, a click seeks, CUE goes back, the song\'s end stops it', () => {
    loadTestDeck(2, A);
    playTestDeck(2, true);
    perf.step(2000);
    const d = testDecks(performance.now(), new Set())[0];
    expect([d.player, d.playing, d.track.title, d.test]).toEqual([2, true, 'Night Drive', { songId: A }]);
    expect(d.positionSec).toBeCloseTo(2, 6);
    playTestDeck(2, false);
    perf.step(5000);
    expect(testDecks(performance.now(), new Set())[0].positionSec).toBeCloseTo(2, 6);
    seekTestDeck(2, 100);
    expect(testDecks(performance.now(), new Set())[0].positionSec).toBe(100);
    cueTestDeck(2);
    expect(testDecks(performance.now(), new Set())[0]).toMatchObject({ positionSec: 0, playing: false });
    seekTestDeck(2, 244);
    playTestDeck(2, true);
    perf.step(3000);
    expect(testDecks(performance.now(), new Set())[0]).toMatchObject({ positionSec: 245, playing: false });
  });

  it('MASTER is one test deck; a real player on its number takes the slot back; EJECT empties it', () => {
    loadTestDeck(1, A);
    loadTestDeck(2, A);
    expect([useTestDecks.getState().decks[1].master, useTestDecks.getState().decks[2].master]).toEqual([true, false]);
    setTestMaster(2);
    expect([useTestDecks.getState().decks[1].master, useTestDecks.getState().decks[2].master]).toEqual([false, true]);
    expect(testDecks(performance.now(), new Set([2])).map((d) => d.player)).toEqual([1]);
    expect(ejectTestDeck(1)).toBe(true);
    expect(Object.keys(useTestDecks.getState().decks)).toEqual(['2']);
  });

  it('DECK SYNC off, FOLLOW on A (AUTO): a test deck on slot 2 is A, FOLLOW plays its song where it is, and pauses with it', () => {
    loadTestDeck(2, A);
    seekTestDeck(2, 40);
    playTestDeck(2, true);
    perf.step(500);
    const d = runDeckFollowForTest(snap([]));
    expect(d?.player).toBe(2);
    expect(useDeckSync.getState().designated.a).toBe(2);
    expect(useDeckSync.getState().following).toBe(2);
    expect(useDeckSync.getState().matches[2]).toMatchObject({ i: 0, how: 'test' });
    expect(useTransport.getState().playing).toBe(true);
    expect(now()).toBeCloseTo(40.5, 1);
    playTestDeck(2, false);
    runDeckFollowForTest(snap([]));
    expect(useTransport.getState().playing).toBe(false);
  });

  it('a test deck is read where it is — no half round trip added however slow the poll was — so FOLLOW lands on its frame and stays [0.59.9]', () => {
    loadTestDeck(2, A);
    seekTestDeck(2, 40);
    playTestDeck(2, true);
    perf.step(500);
    runDeckFollowForTest(snap([]), 220);
    expect(now()).toBeCloseTo(40.5, 3);
    // polls 40 ms apart, each answer slow: the deck and the transport agree, nothing re-seeks
    const seeks = () => logEntries().filter((e) => e.msg.includes(' · re-aligned · ')).length;
    const before = seeks();
    for (let k = 0; k < 10; k++) { perf.step(40); runDeckFollowForTest(snap([]), 180); }
    expect(seeks()).toBe(before);
  });

  it('a player that joins on a test deck\'s number ejects it for good: when the player leaves, its slot keeps the player\'s last track [0.59.8]', () => {
    loadTestDeck(3, A);
    loadTestDeck(4, A);
    const before = logEntries().length;
    runDeckFollowForTest(snap([cdj({ player: 3, positionSec: 50 })]));
    expect(Object.keys(useTestDecks.getState().decks)).toEqual(['4']);
    expect(logEntries().slice(before).some((e) => e.src === 'deck sync' && e.msg.startsWith('player 3 joined the network — TEST DECK 3') && e.msg.includes('ejected'))).toBe(true);
    // the player leaves: slot 3 shows what it had, no test deck comes back
    runDeckFollowForTest(snap([]));
    expect(useDeckSync.getState().snap!.decks.map((d) => d.player)).toEqual([4]);
    expect(useDeckSync.getState().lastSeen[3].deck.positionSec).toBe(50);
  });

  it('CLEAR DECKS ejects every test deck and forgets the gone players\' last tracks — the players on the network stay [0.59.8]', () => {
    runDeckFollowForTest(snap([cdj({ player: 3 }), cdj({ player: 5, master: false })]));
    runDeckFollowForTest(snap([cdj({ player: 5, master: false })]));                // 3 left: its slot keeps its track
    loadTestDeck(1, A);
    loadTestDeck(2, A);
    runDeckFollowForTest(snap([cdj({ player: 5, master: false })]));
    expect(clearableDecks()).toEqual({ tests: 2, held: 1 });
    expect(clearDecks()).toEqual({ tests: 2, held: 1 });
    expect(useTestDecks.getState().decks).toEqual({});
    expect(Object.keys(useDeckSync.getState().lastSeen)).toEqual(['5']);           // the player on the network keeps its own
    expect(logEntries().some((e) => e.msg === 'CLEAR DECKS — 2 test decks ejected, 1 last-heard slot cleared')).toBe(true);
    runDeckFollowForTest(snap([cdj({ player: 5, master: false })]));
    expect(clearableDecks()).toEqual({ tests: 0, held: 0 });
  });

  it('a player that leaves keeps its slot\'s last deck (HOLD THE LAST TRACK) until CLEAR; a test deck never does', () => {
    runDeckFollowForTest(snap([cdj({ player: 3, positionSec: 88 })]));
    loadTestDeck(2, A);
    runDeckFollowForTest(snap([]));
    const held = useDeckSync.getState().lastSeen;
    expect(Object.keys(held)).toEqual(['3']);
    expect(held[3].deck.positionSec).toBe(88);
    clearLastSeen(3);
    expect(useDeckSync.getState().lastSeen).toEqual({});
  });
});
