/**
 * ARM [0.59.10] — a set-list song armed on a deck slot, one-shot: onto the track the deck holds when StruKture cannot tell
 * what it is, else onto the next track it loads; it plays that song unless the track is clearly another set-list song;
 * the armed track leaving the deck spends it. ARM FROM SET LIST and AUTO ARM fill the other decks from the running order.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
// the settings store first (as the app loads it): deckSync's import of it would otherwise run before ./clock is ready
import '@/settings/settings';
import { useApp } from '@/store/app';
import { logEntries } from '@/log/log';
import { armedMatch, armTarget, deckLoadId, stepArm, type DeckMatch, type DjDeck, type DjTrack } from './deckMatch';
import { normalizeDeckSync } from '@/settings/deckSyncConfig';
import { armDeck, armFromSetList, deckArm, resetDeckFollowForTest, runDeckFollowForTest, setArmAuto, setDeckSync, useDeckSync, type DjSnapshot } from './deckSync';
import { clearTestDecks, loadTestDeck, playTestDeck } from './deckTest';
import { pause, setRateLive, setTransportOwner, useTransport } from './clock';
import { DECK_SYNC_TOOLS } from './mcpDeckSync';
import { perfClock } from '@/test/gateTestKit';

const unknown = (key: string): DjTrack => ({
  state: 'ok', error: '', sourcePlayer: 3, slot: 3, trackType: 1, rekordboxId: Number(key.replace(/\D/g, '')) || 9, title: `Untitled ${key}`, artist: '', album: '', key: '', genre: '',
  durationSec: 200, bpm: 124, beats: 400, firstBeatSec: 0.3, trackKey: key,
});
const cdj = (p: Partial<DjDeck> = {}): DjDeck => ({
  player: 3, name: 'CDJ-3000', ip: '', playing: true, playState: 3, onAir: true, onAirFromMixer: true, master: false, synced: false,
  pitchPercent: 0, trackBpm: 124, effectiveBpm: 124, beat: 1, beatInBar: 1, positionSec: 30, precise: true, gridTimed: false, trackLengthSec: 200,
  playingForMs: 1000, onAirForMs: 1000, statusAgeMs: 10, track: unknown('k1'), ...p,
});
const snap = (decks: DjDeck[]): DjSnapshot => ({
  ok: true, enabled: false, running: false, state: 'off', message: '', error: '', joined: false, ourDevice: 0, interfaceIp: '', interfaceName: '',
  mixerPresent: false, mixerName: '', lastPacketAgeMs: null, statusPackets: 0, beatPackets: 0, positionPackets: 0, devices: [], decks,
});
const lines = (from: number) => logEntries().slice(from).filter((e) => e.src === 'deck sync').map((e) => e.msg);

describe('ARM — the pure rules', () => {
  it('a deck\'s load is its network identity (or a test deck\'s song) — never the title, which arrives after the load', () => {
    expect(deckLoadId(cdj())).toBe('k1');
    expect(deckLoadId(cdj({ track: { ...unknown('k1'), trackKey: undefined, rekordboxId: 77 } }))).toBe('3:3:1:77');
    expect(deckLoadId(cdj({ track: { ...unknown('k1'), trackKey: undefined, rekordboxId: 0 } }))).toBeNull();
    expect(deckLoadId({ ...cdj(), test: { songId: 'S' } })).toBe('test:S');
  });

  it('NEXT takes the next load — not the one held when armed; an eject makes the same track loaded again a new load; the armed track leaving spends it', () => {
    const armed = { next: { songId: 'S', from: 'k1' } };
    expect(stepArm(armed, 'k1').arm).toBe(armed);                                   // the track it held: nothing
    const ej = stepArm(armed, null);
    expect(ej.arm).toEqual({ next: { songId: 'S', from: null } });
    const took = stepArm(ej.arm, 'k1');                                              // the same track, loaded again
    expect(took).toEqual({ arm: { now: { songId: 'S', load: 'k1' } }, events: [{ kind: 'took', songId: 'S' }] });
    expect(stepArm(took.arm, 'k1').arm).toBe(took.arm);                              // it holds while the deck holds it
    expect(stepArm(took.arm, 'k2')).toEqual({ arm: {}, events: [{ kind: 'spent', songId: 'S' }] });
    // a NEXT waiting behind the held track takes the next load as the held one is spent
    expect(stepArm({ now: { songId: 'S', load: 'k1' }, next: { songId: 'T', from: 'k1' } }, 'k2'))
      .toEqual({ arm: { now: { songId: 'T', load: 'k2' } }, events: [{ kind: 'spent', songId: 'S' }, { kind: 'took', songId: 'T' }] });
  });

  it('the armed song plays unless the track is clearly another song: linked, its rekordbox title, a test deck\'s, what MIX hears — a guess by name or length gives way', () => {
    const m = (i: number, how: DeckMatch['how']): DeckMatch => ({ i, score: 0.9, how });
    expect(armedMatch(null, 4)).toEqual({ match: { i: 4, score: 0.9, how: 'armed' }, verdict: 'decides' });
    expect(armedMatch(m(4, 'name'), 4)).toEqual({ match: m(4, 'name'), verdict: 'agrees' });
    for (const how of ['name', 'length'] as const) expect(armedMatch(m(2, how), 4).verdict).toBe('decides');
    for (const how of ['linked', 'title', 'test', 'heard'] as const) expect(armedMatch(m(2, how), 4)).toEqual({ match: m(2, how), verdict: 'overruled' });
  });

  it('ARM goes onto the track the deck holds when it cannot be told (and no arm took it), else onto the next load; ARM FROM SET LIST never onto a track that plays', () => {
    const d = cdj({ playing: false });
    expect(armTarget(d, null, {})).toBe('this');
    expect(armTarget(d, { i: 0, score: 1, how: 'linked' }, {})).toBe('next');
    expect(armTarget(d, null, { now: { songId: 'S', load: 'k1' } })).toBe('next');
    expect(armTarget(null, null, {})).toBe('next');
    expect(armTarget(cdj({ playing: true }), null, {}, false)).toBe('next');
    expect(armTarget(cdj({ playing: true }), null, {})).toBe('this');
  });

  it('kept with the project: the arms read back as written, anything else dropped', () => {
    const c = normalizeDeckSync({ arms: [{ next: { songId: 'a', from: null } }, { now: { songId: 'b', load: 'k' } }, 'junk', { now: { songId: 'c' } }], armAuto: true });
    expect(c.arms).toEqual([{ next: { songId: 'a', from: null } }, { now: { songId: 'b', load: 'k' } }, {}, {}, {}, {}]);
    expect([normalizeDeckSync({}).armAuto, c.armAuto]).toEqual([false, true]);
  });
});

let perf: ReturnType<typeof perfClock>;
let A = '', C = '', D = '';
beforeEach(() => {
  perf = perfClock(10000);
  setTransportOwner('local', 'test');
  resetDeckFollowForTest();
  clearTestDecks();
  if (useTransport.getState().playing) pause();
  setRateLive(1);
  useApp.setState({ songs: [], activeSong: 0 });
  const add = (name: string, extra = {}) => useApp.getState().addSong({ name, dur: 245, bpm: 124, nEv: 0, source: '', ...extra });
  add('Night Drive');
  add('Interlude', { dur: 0, bpm: 120, filler: { bars: 4, bpm: 120 } });
  add('Third Light');
  add('Fourth Wall');
  [A, , C, D] = useApp.getState().songs.map((s) => s.id);
  useApp.setState({ activeSong: 0, ready: true });
  useTransport.setState({ dur: 245 });
  useDeckSync.setState({ designated: { a: 0, b: 0 }, lastSeen: {}, following: 0, armed: {} });
  setDeckSync({ on: false, mix: false, follow: true, mode: 'onair', deckA: 0, deckB: 0, pitch: true, arms: [{}, {}, {}, {}, {}, {}], armAuto: false });
});
afterEach(() => {
  if (useTransport.getState().playing) pause();
  clearTestDecks();
  resetDeckFollowForTest();
  perf.restore();
});

describe('ARM on the decks', () => {
  it('a track StruKture cannot tell: ARM makes it the song — FOLLOW plays it at the deck\'s playhead — until the DJ loads another track, which spends it', () => {
    runDeckFollowForTest(snap([cdj({ player: 3, positionSec: 50 })]));
    expect(useDeckSync.getState().matches[3]).toBeNull();                         // "not in the set list": FOLLOW holds
    const from = logEntries().length;
    expect(armDeck(3, C)).toEqual({ ok: true, target: 'this' });
    runDeckFollowForTest(snap([cdj({ player: 3, positionSec: 50 })]));
    expect(useDeckSync.getState().matches[3]).toMatchObject({ i: 2, how: 'armed' });
    expect(useDeckSync.getState().armed[3]).toEqual({ i: 2, verdict: 'decides' });
    expect(useDeckSync.getState().following).toBe(3);
    expect(lines(from)).toContain('ARM · deck 3\'s track is “Third Light” until it leaves the deck');
    // the DJ loads another track there: the arm is spent, the new track is not in the set list
    const at = logEntries().length;
    runDeckFollowForTest(snap([cdj({ player: 3, track: unknown('k2') })]));
    expect(deckArm(3)).toEqual({});
    expect(useDeckSync.getState().matches[3]).toBeNull();
    expect(lines(at)).toContain('ARM · deck 3\'s armed track (“Third Light”) left the deck — that arm is spent');
  });

  it('NEXT on an empty slot: the first track a player loads there takes it; a test deck that is clearly another song overrules it, said once in the LOG', () => {
    expect(armDeck(4, D)).toEqual({ ok: true, target: 'next' });
    expect(deckArm(4)).toEqual({ next: { songId: D, from: null } });
    runDeckFollowForTest(snap([cdj({ player: 4, track: unknown('k7') })]));
    expect(deckArm(4)).toEqual({ now: { songId: D, load: 'k7' } });
    expect(useDeckSync.getState().matches[4]).toMatchObject({ i: 3, how: 'armed' });
    // slot 5: armed with Fourth Wall, a test deck with Night Drive loaded there — Night Drive plays, the arm reads overruled
    armDeck(5, D);
    loadTestDeck(5, A);
    const from = logEntries().length;
    runDeckFollowForTest(snap([]));
    runDeckFollowForTest(snap([]));
    expect(useDeckSync.getState().matches[5]).toMatchObject({ i: 0, how: 'test' });
    expect(useDeckSync.getState().armed[5]).toEqual({ i: 3, verdict: 'overruled' });
    expect(lines(from).filter((l) => l.startsWith('ARM · deck 5 is armed with “Fourth Wall”, but its track is “Night Drive” (a test deck) — “Night Drive” plays'))).toHaveLength(1);
    // armed with the song it is: agrees
    armDeck(5, null);
    armDeck(6, A);
    loadTestDeck(6, A);
    runDeckFollowForTest(snap([]));
    expect(useDeckSync.getState().armed[6]).toEqual({ i: 0, verdict: 'agrees' });
  });

  it('refuses a slot out of 1-6, a filler, a song not in the set list; DISARM empties the slot', () => {
    expect(armDeck(7, A)).toEqual({ ok: false, why: 'deck slots are 1-6' });
    expect(armDeck(2, useApp.getState().songs[1].id)).toMatchObject({ ok: false, why: expect.stringMatching(/is a filler/) });
    expect(armDeck(2, 'nope')).toEqual({ ok: false, why: 'that song is not in the set list' });
    armDeck(2, A);
    expect(armDeck(2, null)).toEqual({ ok: true, target: 'none' });
    expect(deckArm(2)).toEqual({});
  });

  it('ARM FROM SET LIST: the decks FOLLOW does not follow get the songs after the one it plays, in turn after the followed deck — never onto a track that plays', () => {
    loadTestDeck(1, A);
    playTestDeck(1, true);
    runDeckFollowForTest(snap([cdj({ player: 2, onAir: false, track: unknown('k2') }), cdj({ player: 3, onAir: false, track: unknown('k3') })]));
    expect(useDeckSync.getState().following).toBe(1);
    const from = logEntries().length;
    const got = armFromSetList();
    expect(got.map((x) => [x.player, x.song, x.target])).toEqual([[2, 'Third Light', 'next'], [3, 'Fourth Wall', 'next']]);
    expect(deckArm(2)).toEqual({ next: { songId: C, from: 'k2' } });
    expect(lines(from)).toEqual(['ARM FROM SET LIST — deck 2 next: “Third Light” · deck 3 next: “Fourth Wall”']);
  });

  it('AUTO ARM: each time FOLLOW takes another song, the other decks are armed with the next songs — once a song', () => {
    setArmAuto(true);
    loadTestDeck(1, A);
    playTestDeck(1, true);
    const from = logEntries().length;
    const s = snap([cdj({ player: 2, onAir: false, playing: false, track: unknown('k2') })]);
    runDeckFollowForTest(s);
    runDeckFollowForTest(s);
    // deck 2 holds a track nobody can tell, paused: AUTO ARM puts the next song on it
    expect(deckArm(2)).toEqual({ now: { songId: C, load: 'k2' } });
    expect(lines(from).filter((l) => l.startsWith('AUTO ARM'))).toEqual(['AUTO ARM — deck 2\'s track is “Third Light”']);
  });

  it('arm_deck over MCP: arms, disarms, ARM FROM SET LIST and AUTO ARM — and says what it cannot do', async () => {
    const tool = DECK_SYNC_TOOLS.find((t) => t.name === 'arm_deck')!;
    const r = await tool.run({ player: 4, song: 'fourth' }) as { target: string; arms: unknown[] };
    expect(r).toMatchObject({ target: 'next', armAuto: false, arms: [{ player: 4, next: { songId: D, song: 'Fourth Wall' }, now: null }] });
    expect(lines(logEntries().length - 1)).toEqual(['ARM · the next track deck 4 loads plays “Fourth Wall”, unless it is clearly another set-list song (mcp)']);
    expect(await tool.run({ player: 4, clear: true })).toMatchObject({ arms: [] });
    expect(await tool.run({ auto: true })).toMatchObject({ armAuto: true });
    await expect(tool.run({ song: 'Night Drive' })).rejects.toThrow('song and clear need a player (1-6)');
    await expect(tool.run({ player: 9, song: 'Night Drive' })).rejects.toThrow('deck slots are 1-6');
    await expect(tool.run({})).rejects.toThrow(/nothing to do/);
    await expect(tool.run({ player: 2, song: 'Interlude' })).rejects.toThrow(/is a filler/);
  });
});
