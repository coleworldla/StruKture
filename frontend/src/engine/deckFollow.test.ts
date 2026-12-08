import { describe, expect, it } from 'vitest';
import { DECK_RTT_TRUST_MS, deckFollowTick, deckRate, deckStartAt, newDeckFollowMem, type DeckFollowIo, type DeckStart } from './deckFollow';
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

/** A fake transport the follow loop drives; records every action. */
function rig(p: Partial<Omit<DeckFollowIo, 'activate' | 'seek' | 'play' | 'pause' | 'setRate' | 'log'>> = {}) {
  const calls: string[] = [];
  const io: DeckFollowIo = {
    activeSong: 0, ready: true, playing: false, pos: 0, rate: 1, dur: 245, nowMs: 0, ...p,
    activate: (i) => { calls.push(`activate ${i}`); io.activeSong = i; },
    seek: (t) => { calls.push(`seek ${t.toFixed(3)}`); io.pos = t; },
    play: () => { calls.push('play'); io.playing = true; },
    pause: () => { calls.push('pause'); io.playing = false; },
    setRate: (r) => { calls.push(`rate ${r.toFixed(4)}`); io.rate = r; },
    log: () => {},
  };
  return { io, calls };
}
const opts = { trim: 0, followPitch: true };

describe('DECK SYNC follow: a switch lands on the deck, and a late answer moves nothing [0.59.9]', () => {
  it('the song is activated AT the deck\'s playhead (+ TRIM and the lead), running on at the deck\'s speed — never at its start', () => {
    const starts: (DeckStart | undefined)[] = [];
    const { io } = rig({ activeSong: 1, nowMs: 5000 });
    io.activate = (i, s) => { starts.push(s); io.activeSong = i; };
    const m = newDeckFollowMem();
    m.lead = 0.02;
    deckFollowTick(deck({ positionSec: 30, pitchPercent: 2 }), 0, io, { trim: 0.1, followPitch: true }, m);
    expect(starts[0]!.pos).toBeCloseTo(30 + 0.1 + 0.02 * 1.02, 9);
    expect([starts[0]!.atMs, starts[0]!.rate]).toEqual([5000, 1.02]);
    // the song lands 250 ms later: it comes in where the deck is then
    expect(deckStartAt(starts[0]!, 5250)).toBeCloseTo(30.1204 + 0.25 * 1.02, 6);
  });

  it('a paused deck: the song comes in where it stands; a playhead that is unknown or stale: no start given (its start, as before)', () => {
    const starts: (DeckStart | undefined)[] = [];
    const { io } = rig({ activeSong: 1 });
    io.activate = (_i, s) => { starts.push(s); io.activeSong = 1; };
    deckFollowTick(deck({ playing: false, positionSec: 64 }), 0, io, opts, newDeckFollowMem());
    expect([starts[0]!.pos, starts[0]!.rate]).toEqual([64, 0]);
    deckFollowTick(deck({ positionKnown: false }), 0, io, opts, newDeckFollowMem());
    deckFollowTick(deck({ seenAgeMs: 4000 }), 0, io, opts, newDeckFollowMem());
    expect(starts.slice(1)).toEqual([undefined, undefined]);
  });

  it('a poll whose answer came late (measureOk false) neither re-seeks nor teaches the lead; in-time polls still correct real drift', () => {
    const { io, calls } = rig();
    const m = newDeckFollowMem();
    deckFollowTick(deck({ positionSec: 10 }), 0, io, opts, m);
    calls.length = 0;
    // 2 s on, the transport 80 ms behind the deck — but each answer came late: a guess, not drift
    for (let k = 0; k < 4; k++) { io.nowMs = 2000 + k * 40; io.pos = 11.92 + k * 0.04; deckFollowTick(deck({ positionSec: 12 + k * 0.04 }), 0, io, { ...opts, measureOk: false }, m); }
    expect(calls).toEqual([]);
    expect(m.lead).toBe(0);
    // the same error on answers that came in time: re-aligned on the second
    for (let k = 0; k < 2; k++) { io.nowMs = 2200 + k * 40; io.pos = 12.12 + k * 0.04; deckFollowTick(deck({ positionSec: 12.2 + k * 0.04 }), 0, io, opts, m); }
    expect(calls).toEqual(['seek 12.280']);
    expect(DECK_RTT_TRUST_MS).toBe(60);
  });
});

describe('DECK SYNC follow', () => {
  it('activates the deck’s song first, then plays from the deck’s playhead', () => {
    const { io, calls } = rig({ activeSong: 1 });
    const m = newDeckFollowMem();
    deckFollowTick(deck(), 0, io, opts, m);
    expect(calls).toEqual(['activate 0']);
    calls.length = 0;
    deckFollowTick(deck({ positionSec: 30.2 }), 0, io, opts, m);
    expect(calls).toEqual(['seek 30.200', 'play']);
    expect(m.engaged).toBe(true);
  });

  it('follows the DJ’s pitch with the playback rate and gives 100 % back on release', () => {
    const { io, calls } = rig();
    const m = newDeckFollowMem();
    deckFollowTick(deck({ pitchPercent: 3.5 }), 0, io, opts, m);
    expect(calls[0]).toBe('rate 1.0350');
    expect(deckRate(deck({ pitchPercent: 80 }))).toBe(1.5);
    calls.length = 0;
    deckFollowTick(null, -1, io, opts, m);
    expect(calls).toEqual(['pause', 'rate 1.0000']);
    expect(m.engaged).toBe(false);
  });

  it('re-aligns only on real drift (two polls past 40 ms) and learns the rig’s latency', () => {
    const { io, calls } = rig();
    const m = newDeckFollowMem();
    deckFollowTick(deck({ positionSec: 10 }), 0, io, opts, m);
    calls.length = 0;
    io.nowMs = 2000; io.pos = 11.01;
    deckFollowTick(deck({ positionSec: 11.02 }), 0, io, opts, m);
    expect(calls).toEqual([]);
    io.nowMs = 2100; io.pos = 11.05;
    deckFollowTick(deck({ positionSec: 11.15 }), 0, io, opts, m);
    expect(calls).toEqual([]);
    io.nowMs = 2200; io.pos = 11.15;
    deckFollowTick(deck({ positionSec: 11.25 }), 0, io, opts, m);
    expect(calls).toHaveLength(1);
    expect(m.lead).toBeCloseTo(0.05, 6);
    expect(calls[0]).toBe('seek 11.300');
  });

  it('pauses with the deck and moves with a cued deck', () => {
    const { io, calls } = rig();
    const m = newDeckFollowMem();
    deckFollowTick(deck({ positionSec: 50 }), 0, io, opts, m);
    calls.length = 0;
    io.pos = 50.5;
    deckFollowTick(deck({ playing: false, positionSec: 50.5 }), 0, io, opts, m);
    expect(calls).toEqual(['pause']);
    calls.length = 0;
    deckFollowTick(deck({ playing: false, positionSec: 50.51 }), 0, io, opts, m);
    expect(calls).toEqual([]);
    deckFollowTick(deck({ playing: false, positionSec: 12 }), 0, io, opts, m);
    expect(calls).toEqual(['seek 12.000']);
  });

  it('holds when the operator pauses by hand, and follows again on play', () => {
    const { io, calls } = rig();
    const m = newDeckFollowMem();
    deckFollowTick(deck({ positionSec: 20 }), 0, io, opts, m);
    io.playing = false; // the operator's pause
    calls.length = 0;
    deckFollowTick(deck({ positionSec: 21 }), 0, io, opts, m);
    deckFollowTick(deck({ positionSec: 22 }), 0, io, opts, m);
    expect(calls).toEqual([]);
    expect(m.held).toBe(true);
    io.playing = true; io.pos = 20; io.nowMs = 5000;
    deckFollowTick(deck({ positionSec: 23 }), 0, io, opts, m);
    deckFollowTick(deck({ positionSec: 23.1 }), 0, io, opts, m);
    expect(m.held).toBe(false);
    expect(calls.some((c) => c.startsWith('seek'))).toBe(true);
  });

  it('pauses when the deck plays a track that is not in the set list', () => {
    const { io, calls } = rig();
    const m = newDeckFollowMem();
    deckFollowTick(deck(), 0, io, opts, m);
    calls.length = 0;
    deckFollowTick(deck({ track: { ...track, title: 'Unknown' } }), -1, io, opts, m);
    expect(calls).toEqual(['pause']);
    expect(io.playing).toBe(false);
    expect(m.engaged).toBe(false);
  });

  it('holds at the end when the deck plays past StruKture’s file', () => {
    const { io, calls } = rig({ dur: 200 });
    const m = newDeckFollowMem();
    deckFollowTick(deck({ positionSec: 199.99 }), 0, io, opts, m);
    expect(calls).toEqual([]);
  });

  it('never seeks on a playhead that is only extrapolated (the deck went quiet) and resumes when it is heard', () => {
    const { io, calls } = rig();
    const m = newDeckFollowMem();
    deckFollowTick(deck({ positionSec: 40 }), 0, io, opts, m);
    calls.length = 0;
    io.nowMs = 3000; io.pos = 42.5;
    // the beat clock froze two beats after the last anchor while the transport runs on: no backward seek
    deckFollowTick(deck({ positionSec: 41, seenAgeMs: 2500 }), 0, io, opts, m);
    deckFollowTick(deck({ positionSec: 41, seenAgeMs: 2600 }), 0, io, opts, m);
    deckFollowTick(deck({ positionSec: 41, seenAgeMs: 2700 }), 0, io, opts, m);
    expect(calls).toEqual([]);
    expect(io.playing).toBe(true);
    io.nowMs = 4000;
    deckFollowTick(deck({ positionSec: 43.6, seenAgeMs: 20 }), 0, io, opts, m);
    deckFollowTick(deck({ positionSec: 43.7, seenAgeMs: 20 }), 0, io, opts, m);
    expect(calls.filter((c) => c.startsWith('seek'))).toHaveLength(1);
  });

  it('never seeks when the player gives no playhead for the track', () => {
    const { io, calls } = rig();
    deckFollowTick(deck({ positionKnown: false, positionSec: 0 }), 0, io, opts, newDeckFollowMem());
    expect(calls).toEqual([]);
  });

  it('the end of the file is not a pause by hand: a deck that jumps back is followed again', () => {
    const { io, calls } = rig({ dur: 200 });
    const m = newDeckFollowMem();
    deckFollowTick(deck({ positionSec: 190 }), 0, io, opts, m);
    io.pos = 199.97;
    deckFollowTick(deck({ positionSec: 199.98 }), 0, io, opts, m);
    expect(io.playing).toBe(false);
    calls.length = 0;
    deckFollowTick(deck({ positionSec: 64 }), 0, io, opts, m); // a hot cue back into the song
    expect(calls).toEqual(['seek 64.000', 'play']);
    expect(m.held).toBe(false);
  });

  it('asks again for a song switch that did not land', () => {
    const { io, calls } = rig({ activeSong: 1 });
    io.activate = (i) => { calls.push(`activate ${i}`); }; // superseded: the song never becomes active
    const m = newDeckFollowMem();
    deckFollowTick(deck(), 0, io, opts, m);
    io.nowMs = 2000;
    deckFollowTick(deck(), 0, io, opts, m);
    expect(calls).toEqual(['activate 0']);
    io.nowMs = 4500;
    deckFollowTick(deck(), 0, io, opts, m);
    expect(calls).toEqual(['activate 0', 'activate 0']);
  });

  it('applies the trim', () => {
    const { io, calls } = rig();
    deckFollowTick(deck({ positionSec: 30 }), 0, io, { trim: -0.12, followPitch: false }, newDeckFollowMem());
    expect(calls).toEqual(['seek 29.880', 'play']);
  });
});
