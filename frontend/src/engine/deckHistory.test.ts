/**
 * DECK HISTORY [0.37.0]: a track heard on air for 12 s is in the history, once per load; KEEP survives CLEAR and AUTO
 * CLEAR; search, export and the history file.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { usePrefs } from '@/persist/prefs';
import { useApp } from '@/store/app';
import { useDeckSync, type DjSnapshot } from './deckSync';
import type { DjDeck } from './deckMatch';
import {
  MIN_PLAY_SEC, autoClear, cannotSave, clearHistory, entryForDeck, historyCsv, loadDeckHistory, recordSnapshot, resetDeckHistoryForTest, searchHistory, setKept,
  useDeckHistory, writeHistory, type DeckHistoryEntry,
} from './deckHistory';

const deck = (p: Partial<DjDeck> = {}): DjDeck => ({
  player: 2, name: 'CDJ-3000', ip: '192.168.1.22', playing: true, playState: 3, onAir: true, onAirFromMixer: true, master: true, synced: false,
  pitchPercent: 0, trackBpm: 124, effectiveBpm: 124, beat: 1, beatInBar: 1, positionSec: 10, positionKnown: true, seenAgeMs: 20, precise: true,
  gridTimed: false, trackLengthSec: 245, playingForMs: 4000, onAirForMs: 4000, statusAgeMs: 30,
  track: { state: 'ok', error: '', sourcePlayer: 3, slot: 3, trackType: 1, rekordboxId: 77, title: 'Nightcall', artist: 'Kavinsky', album: 'OutRun', key: '8A', genre: 'Synthwave', durationSec: 258, bpm: 91, beats: 500, firstBeatSec: 0.3, trackKey: 'ip/3/3/1/77', waveform: '3band', filePath: '/Contents/Kavinsky/Nightcall.mp3' },
  ...p,
});
const snap = (decks: DjDeck[], mixerPresent = true): DjSnapshot => ({
  ok: true, enabled: true, running: true, state: 'online', message: '', error: '', joined: true, ourDevice: 4, interfaceIp: '', interfaceName: '',
  mixerPresent, mixerName: 'DJM', lastPacketAgeMs: 10, statusPackets: 1, beatPackets: 1, positionPackets: 1,
  devices: [{ player: 3, name: 'CDJ-3000', ip: '192.168.1.23', type: 1, ageMs: 0 }], decks,
});
/** snapshots a second apart for `secs` seconds from `from` */
function play(s: DjSnapshot, secs: number, from = 0): number {
  for (let t = 0; t <= secs; t++) recordSnapshot(s, from + t * 1000);
  return from + secs * 1000;
}
const entries = () => useDeckHistory.getState().entries;

beforeEach(() => {
  resetDeckHistoryForTest();
  useApp.setState({ songs: [], activeSong: 0 });
  useDeckSync.setState({ snap: null, matches: {}, following: 0 });
  usePrefs.setState({ deckHistoryAutoClear: 'weekly' });
});
afterEach(() => resetDeckHistoryForTest());

describe('recording', () => {
  it('adds a track once it has been heard on air for 12 s, with where it came from', () => {
    play(snap([deck()]), MIN_PLAY_SEC - 1);
    expect(entries()).toHaveLength(0);
    play(snap([deck()]), 3, (MIN_PLAY_SEC - 1) * 1000);
    expect(entries()).toHaveLength(1);
    const e = entries()[0];
    expect([e.title, e.artist, e.deck, e.key, e.bpm, e.durationSec]).toEqual(['Nightcall', 'Kavinsky', 'DECK 2', '8A', 91, 258]);
    expect([e.slot, e.sourcePlayer, e.sourceIp, e.rekordboxId, e.filePath]).toEqual([3, 3, '192.168.1.23', 77, '/Contents/Kavinsky/Nightcall.mp3']);
    expect(e.at).toBe(0);
    expect(e.playedSec).toBeGreaterThanOrEqual(MIN_PLAY_SEC);
  });

  it('keeps one entry while the track plays on, and a new one for the next track', () => {
    const t = play(snap([deck()]), 40);
    expect(entries()).toHaveLength(1);
    expect(entries()[0].playedSec).toBe(40);
    play(snap([deck({ track: { ...deck().track, title: 'Strobe', trackKey: 'ip/3/3/1/78', rekordboxId: 78 } })]), 20, t);
    expect(entries().map((e) => e.title)).toEqual(['Nightcall', 'Strobe']);
  });

  it('counts only what is heard: a closed fader with a mixer is not, a deck with no mixer to say is', () => {
    play(snap([deck({ onAir: false })]), 30);
    expect(entries()).toHaveLength(0);
    play(snap([deck({ playing: false })]), 30, 30_000);
    expect(entries()).toHaveLength(0);
    play(snap([deck({ onAir: false })], false), 20, 60_000);
    expect(entries()).toHaveLength(1);
  });

  it('puts a deck\'s track in at once — kept — when SAVE is asked for before it has played long', () => {
    useDeckSync.setState({ snap: snap([deck()]) });
    const e = entryForDeck(deck())!;
    expect(e.kept && e.title === 'Nightcall').toBe(true);
    expect(entryForDeck(deck())?.id).toBe(e.id);
  });
});

describe('keeping, clearing, searching', () => {
  const add = (over: Partial<DeckHistoryEntry>) => {
    useDeckSync.setState({ snap: snap([deck()]) });
    const e = entryForDeck(deck({ player: Math.floor(Math.random() * 1000) + 10, track: { ...deck().track, trackKey: Math.random().toString(36) } }))!;
    useDeckHistory.setState((s) => ({ entries: s.entries.map((x) => (x.id === e.id ? { ...x, kept: false, ...over } : x)) }));
    return e.id;
  };

  it('AUTO CLEAR drops what was last heard longer ago than the setting — kept tracks stay', () => {
    const now = Date.UTC(2026, 9, 20);
    const old = add({ title: 'Old', lastAt: now - 8 * 86_400_000 });
    add({ title: 'Recent', lastAt: now - 2 * 86_400_000 });
    const keep = add({ title: 'Kept old', lastAt: now - 40 * 86_400_000 });
    setKept(keep, true);
    expect(autoClear(now, 'never')).toBe(0);
    expect(autoClear(now, 'monthly')).toBe(0);
    expect(autoClear(now, 'weekly')).toBe(1);
    expect(entries().map((e) => e.title).sort()).toEqual(['Kept old', 'Recent']);
    expect(entries().some((e) => e.id === old)).toBe(false);
    expect(autoClear(now, 'daily')).toBe(1);
    expect(entries().map((e) => e.title)).toEqual(['Kept old']);
  });

  it('CLEAR leaves the kept tracks; CLEAR ALL takes them too', () => {
    add({ title: 'A' });
    const k = add({ title: 'B' });
    setKept(k, true);
    expect(clearHistory()).toBe(1);
    expect(entries().map((e) => e.title)).toEqual(['B']);
    expect(clearHistory(true)).toBe(1);
    expect(entries()).toEqual([]);
  });

  it('search needs every word, in any field and case', () => {
    add({ title: 'Nightcall', artist: 'Kavinsky', key: '8A' });
    add({ title: 'Strobe', artist: 'deadmau5', genre: 'Progressive', key: '11B' });
    expect(searchHistory(entries(), 'kavinsky').map((e) => e.title)).toEqual(['Nightcall']);
    expect(searchHistory(entries(), 'PROGRESSIVE 11b').map((e) => e.title)).toEqual(['Strobe']);
    expect(searchHistory(entries(), 'strobe kavinsky')).toEqual([]);
    expect(searchHistory(entries(), '  ')).toHaveLength(2);
  });

  it('exports CSV, quoting what needs it', () => {
    add({ title: 'Say "Hi"', artist: 'A, B', at: new Date(2026, 9, 10, 22, 15).getTime(), playedSec: 125 });
    const csv = historyCsv(entries());
    expect(csv.split('\n')[0]).toBe('date,time,deck,artist,title,album,key,bpm,length,heard,kept,saved');
    expect(csv).toContain('"2026-10-10","22:15:00"');
    expect(csv).toContain('"A, B","Say ""Hi"""');
    expect(csv).toContain('"2:05"');
  });

  it('keeps the history in a file across runs', async () => {
    add({ title: 'Nightcall' });
    await writeHistory();
    resetDeckHistoryForTest();
    expect(entries()).toEqual([]);
    await loadDeckHistory();
    expect(entries().map((e) => e.title)).toEqual(['Nightcall']);
    expect(useDeckHistory.getState().loaded).toBe(true);
  });
});

describe('SAVE', () => {
  it('says why a track cannot be saved', () => {
    const base = { slot: 3, sourceIp: '192.168.1.23', rekordboxId: 77, filePath: '' } as DeckHistoryEntry;
    expect(cannotSave(base)).toBe('saving needs the desktop app');                  // (the tests run as the browser)
  });
});
