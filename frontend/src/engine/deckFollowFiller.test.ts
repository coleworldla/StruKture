import { describe, expect, it } from 'vitest';
import { armPanicHold, deckFollowTick, deckTrackIdentity, FILLER_WAIT_MS, newDeckFollowMem, type DeckFollowIo } from './deckFollow';
import type { DjDeck, DjTrack } from './deckMatch';

/**
 * FILLER [0.58.0] — DECK SYNC FOLLOW's FILLER FALLBACK: a track that is not in the set list starts the DEFAULT filler
 * instead of a pause; a set-list track brings its song back; a filler started by hand holds FOLLOW until the deck plays
 * another track; a track not in the set list never swaps a running filler for the default.
 */
const track = (p: Partial<DjTrack> = {}): DjTrack => ({
  state: 'ok', error: '', sourcePlayer: 2, slot: 3, trackType: 1, rekordboxId: 77, title: 'Unknown Promo', artist: '', album: '', key: '', genre: '',
  durationSec: 245, bpm: 124, beats: 500, firstBeatSec: 0.3, ...p,
});
const deck = (p: Partial<DjDeck> = {}): DjDeck => ({
  player: 2, name: 'CDJ-3000', ip: '', playing: true, playState: 3, onAir: true, onAirFromMixer: true, master: true, synced: false,
  pitchPercent: 0, trackBpm: 124, effectiveBpm: 124, beat: 1, beatInBar: 1, positionSec: 30, precise: true, gridTimed: false, trackLengthSec: 245,
  playingForMs: 1000, onAirForMs: 1000, statusAgeMs: 10, track: track(), ...p,
});

function rig(p: Partial<DeckFollowIo> = {}) {
  const calls: string[] = [];
  const lines: string[] = [];
  const io: DeckFollowIo = {
    activeSong: 0, ready: true, playing: true, pos: 30, rate: 1, dur: 245, nowMs: 0,
    activate: (i) => { calls.push(`activate ${i}`); io.activeSong = i; },
    seek: (t) => { calls.push(`seek ${t.toFixed(3)}`); io.pos = t; },
    play: () => { calls.push('play'); io.playing = true; },
    pause: () => { calls.push('pause'); io.playing = false; },
    setRate: (r) => { calls.push(`rate ${r.toFixed(4)}`); io.rate = r; },
    log: (msg) => lines.push(msg),
    fallbackFiller: () => ({ index: 3, name: 'FILLER CHILL' }),
    filler: null,
    startFiller: (i) => { calls.push(`filler ${i}`); },
    ...p,
  };
  return { io, calls, lines };
}
const opts = { trim: 0, followPitch: false };

describe('FILLER FALLBACK', () => {
  it('a track that is not in the set list starts the DEFAULT filler instead of a pause (the song stops first), asked once', () => {
    const { io, calls, lines } = rig();
    const m = newDeckFollowMem();
    m.engaged = true;
    deckFollowTick(deck(), -1, io, opts, m);
    expect(calls).toEqual(['pause', 'filler 3']);
    expect(lines.at(-1)).toMatch(/“Unknown Promo”, which is not in the set list — the default FILLER "FILLER CHILL" takes over/);
    calls.length = 0;
    io.nowMs = 500;
    deckFollowTick(deck(), -1, io, opts, m);
    expect(calls).toEqual([]);   // not asked again while it lands
  });

  it('off (no default filler, or FILLER FALLBACK off): the pause of before', () => {
    const { io, calls, lines } = rig({ fallbackFiller: () => null });
    const m = newDeckFollowMem();
    m.engaged = true;
    deckFollowTick(deck(), -1, io, opts, m);
    expect(calls).toEqual(['pause']);
    expect(lines.at(-1)).toMatch(/not in the set list — paused/);
  });

  it('a stopped deck with a track not in the set list starts no filler', () => {
    const { io, calls } = rig({ playing: false });
    deckFollowTick(deck({ playing: false }), -1, io, opts, newDeckFollowMem());
    expect(calls).toEqual([]);
  });

  it('a player that has not said what it plays yet gets FILLER_WAIT_MS before the filler starts', () => {
    const { io, calls } = rig();
    const m = newDeckFollowMem();
    const untold = deck({ track: track({ title: '', rekordboxId: 0 }) });
    deckFollowTick(untold, -1, io, opts, m);
    expect(calls.filter((c) => c.startsWith('filler'))).toEqual([]);
    io.nowMs = FILLER_WAIT_MS - 1;
    deckFollowTick(untold, -1, io, opts, m);
    expect(calls.filter((c) => c.startsWith('filler'))).toEqual([]);
    io.nowMs = FILLER_WAIT_MS;
    deckFollowTick(untold, -1, io, opts, m);
    expect(calls.filter((c) => c.startsWith('filler'))).toEqual(['filler 3']);
  });

  it('a running filler goes on through a track that is not in the set list — FOLLOW\'s own or the operator\'s — never swapped for the default', () => {
    for (const byHand of [false, true]) {
      const { io, calls } = rig({ activeSong: 5, filler: { name: 'FILLER PEAK', byHand, start: byHand ? 1 : 0 }, playing: false });
      const m = newDeckFollowMem();
      deckFollowTick(deck(), -1, io, opts, m);
      io.nowMs = 3000;
      deckFollowTick(deck({ track: track({ title: 'Another Promo', rekordboxId: 78 }) }), -1, io, opts, m);
      expect(calls.filter((c) => c.startsWith('filler') || c.startsWith('activate'))).toEqual([]);
    }
  });

  it('FOLLOW\'s own filler ends when a set-list track comes on air: that song is activated', () => {
    const { io, calls } = rig({ activeSong: 3, filler: { name: 'FILLER CHILL', byHand: false }, playing: false });
    deckFollowTick(deck({ track: track({ title: 'Night Drive', rekordboxId: 12 }) }), 0, io, opts, newDeckFollowMem());
    expect(calls).toEqual(['activate 0']);
  });

  it('a filler started by hand holds FOLLOW while the deck plays the same track, and lets go when it plays another', () => {
    const known = deck({ track: track({ title: 'Night Drive', rekordboxId: 12 }) });
    const { io, calls, lines } = rig({ activeSong: 3, filler: { name: 'FILLER PEAK', byHand: true, start: 1 }, playing: false });
    const m = newDeckFollowMem();
    deckFollowTick(known, 0, io, opts, m);
    expect(calls).toEqual([]);
    expect(m.fillerHold).toBe(deckTrackIdentity(known));
    expect(lines.at(-1)).toMatch(/FILLER "FILLER PEAK" was started by hand — FOLLOW waits for the deck's next track/);
    io.nowMs = 10_000;
    deckFollowTick(known, 0, io, opts, m);
    expect(calls).toEqual([]);
    // the DJ loads and plays the next set-list track: FOLLOW takes over
    deckFollowTick(deck({ track: track({ title: 'Bend And Break', rekordboxId: 13 }) }), 1, io, opts, m);
    expect(calls).toEqual(['activate 1']);
    expect(m.fillerHold).toBeNull();
  });

  it('armed once per start: after it let go, FOLLOW\'s own pending activation is not held again (it asks again after the retry time)', () => {
    const { io, calls } = rig({ activeSong: 3, filler: { name: 'FILLER PEAK', byHand: true, start: 1 }, playing: false });
    io.activate = (i) => { calls.push(`activate ${i}`); };   // it does not land (a decode that takes time, or fails)
    const m = newDeckFollowMem();
    deckFollowTick(deck({ track: track({ title: 'Night Drive', rekordboxId: 12 }) }), 0, io, opts, m);
    const b = deck({ track: track({ title: 'Bend And Break', rekordboxId: 13 }) });
    deckFollowTick(b, 1, io, opts, m);
    io.nowMs = 1000;
    deckFollowTick(b, 1, io, opts, m);
    expect(calls).toEqual(['activate 1']);
    expect(m.fillerHold).toBeNull();
    io.nowMs = 5000;
    deckFollowTick(b, 1, io, opts, m);
    expect(calls).toEqual(['activate 1', 'activate 1']);
  });

  it('a punt before the player told what it plays: the hold keeps the track once its details come', () => {
    const { io, calls } = rig({ activeSong: 3, filler: { name: 'FILLER PEAK', byHand: true, start: 1 }, playing: false });
    const m = newDeckFollowMem();
    deckFollowTick(deck({ track: track({ title: '', rekordboxId: 0 }), trackLengthSec: 0 }), -1, io, opts, m);
    deckFollowTick(deck({ track: track({ title: 'Night Drive', rekordboxId: 12 }) }), 0, io, opts, m);
    expect(calls).toEqual([]);
  });

  it('left by hand on a track not in the set list, FOLLOW does not start the default again for that track — the next such track it does', () => {
    const { io, calls } = rig();
    const m = newDeckFollowMem();
    const x = deck();
    deckFollowTick(x, -1, io, opts, m);
    expect(calls.filter((c) => c.startsWith('filler'))).toEqual(['filler 3']);
    io.filler = null;   // SONG pressed: the filler ended
    io.nowMs = 6000;
    deckFollowTick(x, -1, io, opts, m);
    expect(calls.filter((c) => c.startsWith('filler'))).toEqual(['filler 3']);
    deckFollowTick(deck({ track: track({ title: 'Night Drive', rekordboxId: 12 }) }), 0, io, opts, m);
    io.nowMs = 12000;
    deckFollowTick(x, -1, io, opts, m);
    expect(calls.filter((c) => c.startsWith('filler'))).toEqual(['filler 3', 'filler 3']);
  });

  it('the hold goes with the deck: another deck taking the show is another track', () => {
    const { io, calls } = rig({ activeSong: 3, filler: { name: 'FILLER PEAK', byHand: true, start: 1 }, playing: false });
    const m = newDeckFollowMem();
    deckFollowTick(deck({ track: track({ title: 'Night Drive', rekordboxId: 12 }) }), 0, io, opts, m);
    deckFollowTick(deck({ player: 3, track: track({ title: 'Night Drive', rekordboxId: 12, sourcePlayer: 3 }) }), 0, io, opts, m);
    expect(calls).toEqual(['activate 0']);
  });

  it('a rekordbox track whose details are still being fetched gets FILLER_WAIT_MS too: the default filler only once the wait is over', () => {
    const { io, calls } = rig();
    const m = newDeckFollowMem();
    // an NXS2 (no track length of its own) reading the track's details: the rekordbox id is known, the title not yet
    const fetching = deck({ trackLengthSec: 0, track: track({ title: '', state: 'fetching', durationSec: 0, rekordboxId: 77 }) });
    deckFollowTick(fetching, -1, io, opts, m);
    io.nowMs = FILLER_WAIT_MS - 1;
    deckFollowTick(fetching, -1, io, opts, m);
    expect(calls.filter((c) => c.startsWith('filler'))).toEqual([]);
    io.nowMs = FILLER_WAIT_MS;
    deckFollowTick(fetching, -1, io, opts, m);
    expect(calls.filter((c) => c.startsWith('filler'))).toEqual(['filler 3']);
  });

  it('a set-list track whose title arrives within the wait brings its song — the default filler never starts', () => {
    const { io, calls } = rig({ activeSong: 1, playing: false });
    const m = newDeckFollowMem();
    deckFollowTick(deck({ trackLengthSec: 0, track: track({ title: '', state: 'fetching', durationSec: 0, rekordboxId: 12 }) }), -1, io, opts, m);
    io.nowMs = 300;
    deckFollowTick(deck({ track: track({ title: 'Night Drive', rekordboxId: 12 }) }), 0, io, opts, m);
    expect(calls).toEqual(['activate 0']);
  });

  it('a track whose details were read (or cannot be) is told: no wait — a failed read, details switched off, no title in them', () => {
    for (const state of ['failed', 'unavailable', 'ok'] as const) {
      const { io, calls } = rig();
      deckFollowTick(deck({ track: track({ title: '', state, rekordboxId: 77 }) }), -1, io, opts, newDeckFollowMem());
      expect(calls.filter((c) => c.startsWith('filler'))).toEqual(['filler 3']);
    }
  });
});

describe('PANIC [0.58.0]', () => {
  const known = (p: Partial<DjTrack> = {}) => deck({ track: track({ title: 'Night Drive', rekordboxId: 12, ...p }) });

  it('PANIC stopped a filler: FOLLOW starts and brings back nothing while the deck plays that track — its next track lets go', () => {
    // the filler's row (3) is still the active entry, the engine holds nothing: the deck plays set-list song 1 (index 0)
    const { io, calls, lines } = rig({ activeSong: 3, playing: false, fillerStopped: true });
    const m = newDeckFollowMem();
    armPanicHold(m, known());
    deckFollowTick(known(), 0, io, opts, m);
    io.nowMs = 10_000;
    deckFollowTick(known({ title: 'Night Drive' }), 0, io, opts, m);
    expect(calls).toEqual([]);
    expect(lines.filter((l) => /PANIC/.test(l))).toEqual(['DECK SYNC · player 2 · PANIC — FOLLOW holds until the deck\'s next track, or a song or filler you start']);
    // the DJ plays the next set-list track: FOLLOW takes over
    deckFollowTick(deck({ track: track({ title: 'Bend And Break', rekordboxId: 13 }) }), 1, io, opts, m);
    expect(calls).toEqual(['activate 1']);
    expect(m.panicHold).toBeNull();
  });

  it('on a track not in the set list the DEFAULT filler does not start — not while held, nor after a song started by hand lets go', () => {
    const { io, calls } = rig({ activeSong: 3, playing: false, fillerStopped: true });
    const m = newDeckFollowMem();
    armPanicHold(m, deck());
    deckFollowTick(deck(), -1, io, opts, m);
    io.nowMs = 5000;
    deckFollowTick(deck(), -1, io, opts, m);
    expect(calls).toEqual([]);
    io.fillerStopped = false;   // a song is started by hand
    io.activeSong = 0;
    io.nowMs = 10_000;
    deckFollowTick(deck(), -1, io, opts, m);
    expect(calls.filter((c) => c.startsWith('filler'))).toEqual([]);
    // the next track not in the set list falls back again
    deckFollowTick(deck({ track: track({ title: 'Another Promo', rekordboxId: 78 }) }), -1, io, opts, m);
    expect(calls.filter((c) => c.startsWith('filler'))).toEqual(['filler 3']);
  });

  it('a song started by hand or a filler started by hand lets go (and a transport that runs again, though PLAY itself is refused on a stopped filler)', () => {
    // a song: FOLLOW goes on — the deck's song is brought back
    {
      const { io, calls } = rig({ activeSong: 3, playing: false, fillerStopped: true });
      const m = newDeckFollowMem();
      armPanicHold(m, known());
      deckFollowTick(known(), 0, io, opts, m);
      io.activeSong = 1;
      io.fillerStopped = false;
      deckFollowTick(known(), 0, io, opts, m);
      expect(calls).toEqual(['activate 0']);
    }
    // a filler: its own hold by hand takes over (FOLLOW waits for the deck's next track)
    {
      const { io, calls, lines } = rig({ activeSong: 3, playing: false, fillerStopped: true });
      const m = newDeckFollowMem();
      m.fillerStart = 1;
      armPanicHold(m, known());
      deckFollowTick(known(), 0, io, opts, m);
      io.fillerStopped = false;
      io.filler = { name: 'FILLER PEAK', byHand: true, start: 2 };
      deckFollowTick(known(), 0, io, opts, m);
      expect(calls).toEqual([]);
      expect(lines.at(-1)).toMatch(/FILLER "FILLER PEAK" was started by hand — FOLLOW waits for the deck's next track/);
      expect(m.panicHold).toBeNull();
      expect(m.fillerHold).toBe(deckTrackIdentity(known()));
    }
    // the transport running again lets go — no PLAY gets there while the stopped filler is the active entry (clock.ts's
    // guard refuses it), so it is the hold's own rule only
    {
      const { io } = rig({ activeSong: 3, playing: false, fillerStopped: true });
      const m = newDeckFollowMem();
      armPanicHold(m, known());
      deckFollowTick(known(), 0, io, opts, m);
      io.playing = true;
      deckFollowTick(known(), 0, io, opts, m);
      expect(m.panicHold).toBeNull();
    }
  });

  it('PANIC before the player told what it plays: the hold keeps the track once its details come', () => {
    const { io, calls } = rig({ activeSong: 3, playing: false, fillerStopped: true });
    const m = newDeckFollowMem();
    const untold = deck({ track: track({ title: '', rekordboxId: 0 }), trackLengthSec: 0 });
    armPanicHold(m, untold);
    deckFollowTick(untold, -1, io, opts, m);
    deckFollowTick(known(), 0, io, opts, m);
    expect(calls).toEqual([]);
    expect(m.panicHold).toBe(deckTrackIdentity(known()));
  });

  it('PANIC while the rekordbox details were still being read: the hold keeps the track once they come (an NXS2, a CDJ-3000)', () => {
    for (const len of [0, 245]) {
      const { io, calls } = rig({ activeSong: 3, playing: false, fillerStopped: true });
      const m = newDeckFollowMem();
      // the player says its slot and rekordbox id at once; the title (and on an NXS2 the length) only with the details
      const fetching = deck({ trackLengthSec: len, track: track({ title: '', state: 'fetching', durationSec: len, rekordboxId: 12 }) });
      armPanicHold(m, fetching);
      deckFollowTick(fetching, -1, io, opts, m);
      deckFollowTick(known(), 0, io, opts, m);   // Night Drive, set-list song 1
      expect([len, calls]).toEqual([len, []]);
      expect(m.panicHold).toBe(deckTrackIdentity(known()));
      // another track on that slot still lets go
      deckFollowTick(deck({ track: track({ title: 'Bend And Break', rekordboxId: 13 }) }), 1, io, opts, m);
      expect([len, calls]).toEqual([len, ['activate 1']]);
    }
  });

  it('no deck followed when PANIC came: nothing is held', () => {
    const m = newDeckFollowMem();
    armPanicHold(m, null);
    expect(m.panicHold).toBeNull();
  });
});
