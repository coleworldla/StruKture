/**
 * BEAT GATES [0.42.0] — a DECK· gate on a deck as DECK SYNC hears it, packet by packet (fe/test/deckSim.ts): a CDJ-3000's
 * playhead in position packets every 30 ms and the jumps and motion the native side sees between them, or an older
 * player's beat packets; the play state only in status packets (every 200 ms, with or without one the moment it changes);
 * DECK SYNC asking every 40 / 100 ms (FOLLOW on) or 150 ms (off), each answer 2–8 ms on its way. Each case runs 40 seeded
 * times in each of the four ways and allows at most the misses it names (one number, or one for each way); what a case
 * `must` hold no run may break. The rules, in order: P1 a deck beat never fires twice (nor a beat the deck jumped away
 * from and the one it landed on); P2 a beat the deck jumped over never fires (one more than a position packet, 35 ms,
 * before where it landed); P3 the beat it landed on fires. They fail on 0.42.0's third fix round, which guessed a jump's
 * landing from DECK SYNC's words; the CUE-back and jog cases fail on its fourth (1483e59), whose CDJ-3000 played as its
 * status said; the PAUSE-before-a-beat and DECK 1·LEVEL cases on its fifth (4f31906), whose deck clock played on until the
 * packets stood and whose DECK· sources read the packets too, 0 for a word after every jump; the DECK· value cases on its
 * sixth (d15491e), whose DECK· routes' openings read the deck at its status: 0 until the status told the PLAY, so an EDGES
 * or NOTE route sent nothing for the beat the PLAY opened. The bounds at the end are what
 * one position packet, or an older player's beat count, cannot tell — their misses as measured, so they never grow.
 * DECK_SIM_TABLE=1 prints the counts.
 */
import { describe, expect, it } from 'vitest';
import { DECK_ROUTES, seeded, simulateDeck, type DeckAct, type DeckRun, type DeckSimOpts, type DeckSimResult } from '@/test/deckSim';

const RUNS = 40;
type Mode = Pick<DeckSimOpts, 'statusOnChange' | 'follow'>;
const MODES: Mode[] = [
  { statusOnChange: true, follow: true }, { statusOnChange: true, follow: false },
  { statusOnChange: false, follow: true }, { statusOnChange: false, follow: false },
];
const modeName = (m: Mode) => `status ${m.statusOnChange ? 'on change' : 'every 200 ms'}, FOLLOW ${m.follow ? 'on' : 'off'}`;

/** what a run sets beyond the mode: the player, AHEAD and its change, the answers' way, polls that fail, the DECK· routes */
type RunOpts = Pick<DeckSimOpts, 'aheadMs' | 'aheadAt' | 'latencyMs' | 'failPolls' | 'player' | 'deckRoutes'>;
/**
 * a case: what the DJ does (drawn from its seed) and whether the run went right; at most `most` of the 40 may not (one
 * number for every way, or one for each, in MODES' order); none may break what it `must` hold
 */
interface Case {
  name: string;
  most: number | readonly [number, number, number, number];
  opts?: RunOpts;
  play(R: () => number): { run: DeckRun; opts?: RunOpts; ok(r: DeckSimResult): boolean; must?(r: DeckSimResult): boolean };
}

const count = (r: DeckSimResult, beat: number) => r.fired.filter((b) => Math.abs(b - beat) < 1e-6).length;
/** the beats that fired at or after `t` ms into the run */
const firedFrom = (r: DeckSimResult, t: number) => r.fired.filter((_, i) => r.firedAt[i] >= t);
/** how often `beat` fired from `a` to before `b` ms into the run */
const firedIn = (r: DeckSimResult, beat: number, a: number, b: number) => r.fired.filter((x, i) => Math.abs(x - beat) < 1e-6 && r.firedAt[i] >= a && r.firedAt[i] < b).length;
/** a beat strictly between `a` and `b` fired */
const between = (r: DeckSimResult, a: number, b: number) => r.fired.some((x) => x > a + 1e-6 && x < b - 1e-6);
/** the most openings that left in one frame */
const burst = (r: DeckSimResult) => Math.max(0, ...r.firedAt.map((t) => r.firedAt.filter((u) => u === t).length));
/** no beat fired twice */
const once = (r: DeckSimResult) => new Set(r.fired.map((b) => b.toFixed(3))).size === r.fired.length;
/** a time between a and b ms */
const within = (R: () => number, a: number, b: number) => a + R() * (b - a);
/**
 * `beat` fired at or after `t` ms into the run (null: whichever beat fired first from then), and in its frame each DECK·
 * route (DECK_ROUTES) sent an opening that carried more than 0
 */
const sentOn = (r: DeckSimResult, beat: number | null, t: number) => {
  const i = r.fired.findIndex((b, k) => (beat === null || Math.abs(b - beat) < 1e-6) && r.firedAt[k] >= t);
  return i >= 0 && DECK_ROUTES.every((m) => r.sent.some((s) => s.id === m.id && s.t === r.firedAt[i] && s.value > 0));
};
/** a beat more than this before where the deck landed was jumped over (one position packet and its rounding) */
const OVER_SEC = 0.035;

const CASES: Case[] = [
  // ---- 0.42.0's committed cases
  {
    name: 'PLAY from a cue on a beat: that beat fires', most: 2,
    play: (R) => {
      const t = within(R, 500, 900);
      return { run: { start: 4.0, playing: false, acts: [{ t, play: true }], endMs: t + 700 }, ok: (r) => count(r, 4.0) === 1 };
    },
  },
  {
    name: 'PAUSE 5–19 ms after a beat that fired, PLAY where it stood: that beat never fires twice', most: 2,
    play: (R) => {
      const t = within(R, 805, 819), p = t + within(R, 150, 900);
      return { run: { start: 4.2, playing: true, acts: [{ t, play: false }, { t: p, play: true }], endMs: p + 600 }, ok: (r) => count(r, 5.0) === 1 };
    },
  },
  {
    // a start DECK SYNC never hears (no word says the deck plays — a CDJ-3000's packets moving on — before the CUE is over)
    // cannot fire: then the beat fires once
    name: 'a false start (PLAY from the cue on a beat, CUE 120 ms later, PLAY again): the beat fires on each start DECK SYNC hears', most: 2,
    play: (R) => {
      const t = within(R, 500, 900), p = t + 120 + within(R, 300, 800);
      const heard = (r: DeckSimResult) => r.said.some((w) => w.plays && w.t > t && w.t < p);
      return { run: { start: 4.0, playing: false, acts: [{ t, play: true }, { t: t + 120, to: 4.0, play: false }, { t: p, play: true }], endMs: p + 600 }, ok: (r) => count(r, 4.0) === (heard(r) ? 2 : 1) };
    },
  },
  {
    name: 'PAUSE 60 ms before a beat, PLAY: that beat fires once', most: 2,
    play: (R) => {
      const p = 1240 + within(R, 150, 900);
      return { run: { start: 4.2, playing: true, acts: [{ t: 1240, play: false }, { t: p, play: true }], endMs: p + 500 }, ok: (r) => count(r, 5.5) === 1 };
    },
  },
  {
    name: 'PAUSE 50 ms before a beat, PLAY, each answer 0–30 ms on its way: that beat fires once', most: 2, opts: { latencyMs: [0, 30] },
    play: (R) => {
      const p = 1250 + within(R, 150, 900);
      return { run: { start: 4.2, playing: true, acts: [{ t: 1250, play: false }, { t: p, play: true }], endMs: p + 500 }, ok: (r) => count(r, 5.5) === 1 };
    },
  },
  ...[0, 30, 80].flatMap((aheadMs): Case[] => [
    {
      name: `a hot cue onto a beat while playing (AHEAD ${aheadMs} ms): that beat fires once`, most: 2, opts: { aheadMs },
      play: (R) => {
        const t = within(R, 900, 1100);
        return { run: { start: 4.2, playing: true, acts: [{ t, to: 12.0 }], endMs: t + 600 }, ok: (r) => count(r, 12.0) === 1 };
      },
    },
    {
      name: `a hot cue onto a beat from a pause, playing at once (AHEAD ${aheadMs} ms): that beat fires once`, most: 2, opts: { aheadMs },
      play: (R) => {
        const t = within(R, 2200, 2800);
        return { run: { start: 4.2, playing: true, acts: [{ t: 1900, play: false }, { t, to: 8.0, play: true }], endMs: t + 600 }, ok: (r) => count(r, 8.0) === 1 };
      },
    },
  ]),
  ...[0, 80].flatMap((aheadMs): Case[] => [
    {
      name: `a hot cue while playing (5.05–5.2 → 12.25, AHEAD ${aheadMs} ms): none of the beats it jumps fire`, most: 0, opts: { aheadMs },
      play: (R) => {
        const t = within(R, 850, 1000);
        return { run: { start: 4.2, playing: true, acts: [{ t, to: 12.25 }], endMs: t + 500 }, ok: (r) => !r.fired.some((b) => b >= 5.5 - 1e-6 && b <= 12.0 + 1e-6) };
      },
    },
    {
      name: `a hot cue from a pause, playing at once (5.2 → 5.8, AHEAD ${aheadMs} ms): the beat it jumps never fires`, most: 0, opts: { aheadMs },
      play: (R) => {
        const t = within(R, 1300, 1800);
        return { run: { start: 4.2, playing: true, acts: [{ t: 1000, play: false }, { t, to: 5.8, play: true }], endMs: t + 400 }, ok: (r) => count(r, 5.5) === 0 };
      },
    },
    {
      name: `a needle search while paused (5.2 → 5.65), then PLAY (AHEAD ${aheadMs} ms): the beat it jumps never fires`, most: 0, opts: { aheadMs },
      play: (R) => {
        const t = within(R, 1300, 1600), p = t + within(R, 300, 700);
        return { run: { start: 4.2, playing: true, acts: [{ t: 1000, play: false }, { t, to: 5.65 }, { t: p, play: true }], endMs: p + 400 }, ok: (r) => count(r, 5.5) === 0 };
      },
    },
  ]),

  // ---- P1: a quantized jump, a loop's wrap on the beat — the beat it left and the one it landed on are one instant
  ...[0, 80].flatMap((aheadMs): Case[] => [
    {
      name: `a quantized hot cue while playing, the jump on the 5.5 beat to 12.0 (AHEAD ${aheadMs} ms): one of the two fires, once`, most: 2, opts: { aheadMs },
      play: () => ({ run: { start: 4.2, playing: true, acts: [{ t: 1300, to: 12.0 }], endMs: 2000 }, ok: (r) => count(r, 5.5) + count(r, 12.0) === 1 && count(r, 12.5) === 1 }),
    },
    {
      name: `a 4-beat loop 6.0–8.0 wrapping on the 8.0 beat twice (AHEAD ${aheadMs} ms): each wrap fires 8.0 or 6.0, once`, most: 2, opts: { aheadMs },
      play: () => ({ run: { start: 4.2, playing: true, acts: [{ t: 3800, to: 6.0 }, { t: 5800, to: 6.0 }], endMs: 7700 }, ok: (r) => count(r, 6.0) + count(r, 8.0) === 3 && count(r, 7.0) === 3 }),
    },
    {
      name: `a 1-beat loop 6.0–6.5 wrapping on the 6.5 beat four times (AHEAD ${aheadMs} ms): each wrap fires 6.5 or 6.0, once`, most: 2, opts: { aheadMs },
      play: () => ({ run: { start: 4.2, playing: true, acts: [2300, 2800, 3300, 3800].map((t) => ({ t, to: 6.0 })), endMs: 4200 }, ok: (r) => count(r, 6.0) + count(r, 6.5) === 5 && count(r, 7.0) === 0 }),
    },
  ]),

  // ---- P2: a beat jump or an off-grid hot cue lands past a beat — the beat it jumped over never fires
  ...[[10, 40], [40, 80], [80, 140]].flatMap(([a, b]): Case[] => [
    {
      name: `BEAT JUMP +4 pressed ${a}–${b} ms after the 5.0 beat: none of the beats it jumps over fire, 7.5 fires`, most: 0,
      play: (R) => {
        const ph = within(R, a, b) / 1000, t = 800 + ph * 1000, land = 7.0 + ph;
        const over = [5.5, 6.0, 6.5, 7.0].filter((x) => x < land - OVER_SEC);
        return { run: { start: 4.2, playing: true, acts: [{ t, to: land }], endMs: t + 700 }, ok: (r) => over.every((x) => count(r, x) === 0) && count(r, 5.0) === 1 && count(r, 7.5) === 1 };
      },
    },
    {
      name: `BEAT JUMP −4 pressed ${a}–${b} ms after the 7.0 beat: the 5.0 beat it jumps back over never fires again, 5.5 does`, most: 0,
      play: (R) => {
        const ph = within(R, a, b) / 1000, t = 2800 + ph * 1000, land = 5.0 + ph;
        return { run: { start: 4.2, playing: true, acts: [{ t, to: land }], endMs: t + 700 }, ok: (r) => (5.0 < land - OVER_SEC ? count(r, 5.0) === 1 : count(r, 5.0) <= 2) && count(r, 5.5) === 2 && count(r, 7.0) === 1 };
      },
    },
  ]),
  ...[[35, 60], [60, 100], [100, 140]].flatMap(([a, b]): Case[] => [
    {
      name: `a hot cue while playing onto ${a}–${b} ms past the 12.0 beat: 12.0 never fires, 12.5 does`, most: 0,
      play: (R) => {
        const ph = within(R, a, b) / 1000, t = within(R, 900, 1100);
        return { run: { start: 4.2, playing: true, acts: [{ t, to: 12.0 + ph }], endMs: t + 700 }, ok: (r) => count(r, 12.0) === 0 && count(r, 12.5) === 1 };
      },
    },
    {
      name: `a hot cue from a pause, playing at once, onto ${a}–${b} ms past the 8.0 beat: 8.0 never fires, 8.5 does`, most: 0,
      play: (R) => {
        const ph = within(R, a, b) / 1000, t = within(R, 2200, 2800);
        return { run: { start: 4.2, playing: true, acts: [{ t: 1900, play: false }, { t, to: 8.0 + ph, play: true }], endMs: t + 700 }, ok: (r) => count(r, 8.0) === 0 && count(r, 8.5) === 1 };
      },
    },
  ]),

  // ---- an older player: no position packets, a paused deck reported at the start of its beat
  {
    name: 'an older player: PAUSE inside the 5.0 beat, PLAY where it stood — 5.0 never fires twice, nor 5.5', most: 2, opts: { player: 'older' },
    play: (R) => {
      const t = 800 + within(R, 20, 450), p = t + within(R, 300, 900);
      return { run: { start: 4.2, playing: true, acts: [{ t, play: false }, { t: p, play: true }], endMs: p + 700 }, ok: (r) => count(r, 5.0) === 1 && count(r, 5.5) <= 1 };
    },
  },

  // ---- sparse words: a poll fails and DECK SYNC hears nothing for a second while a 2-beat loop wraps — the deck reads as
  // having played on from where it was, but its clock ran past the loop's end: it lands, and the loop's beats fire again
  // (an older player's beat packets put it a beat on at each wrap until its next status: there, a beat of the loop)
  ...(['cdj3000', 'mix'] as const).map((player): Case => ({
    name: `${player === 'mix' ? 'a deck MIX hears' : 'a CDJ-3000'}: a 2-beat loop 6.0–7.0 wraps while DECK SYNC hears nothing for a second — it lands, and the loop's 6.5 fires again`, most: 2,
    play: () => ({
      run: { start: 4.2, playing: true, acts: [{ t: 2800, to: 6.0 }, { t: 3800, to: 6.0 }], endMs: 4250 }, opts: { player, failPolls: [2100, 2300] },
      ok: (r) => firedFrom(r, 3100).filter((b) => Math.abs(b - 6.5) < 1e-6).length === 1 && count(r, 6.5) === 2,
    }),
  })),
  {
    name: 'an older player: a 2-beat loop 6.0–7.0 wraps while DECK SYNC hears nothing for a second — it lands, and a beat of the loop fires again', most: 2,
    play: () => ({
      run: { start: 4.2, playing: true, acts: [{ t: 2800, to: 6.0 }, { t: 3800, to: 6.0 }], endMs: 4250 }, opts: { player: 'older', failPolls: [2100, 2300] },
      ok: (r) => firedFrom(r, 3100).some((b) => b < 7.5 - 1e-6) && !r.fired.some((b) => b >= 7.5 - 1e-6),
    }),
  },

  // ---- AHEAD moved while the deck plays: re-anchored, no burst, nothing twice
  {
    name: 'AHEAD raised from 0 to 1000 ms while the deck plays: the beats it crosses never fire, no burst, nothing late or skipped', most: 0,
    play: () => ({
      run: { start: 4.2, playing: true, acts: [], endMs: 2500 }, opts: { aheadAt: { t: 1100, ms: 1000 } },
      ok: (r) => count(r, 5.5) + count(r, 6.0) === 0 && burst(r) <= 1 && r.late + r.skipped === 0 && count(r, 7.0) === 1,
    }),
  },
  {
    name: 'AHEAD lowered from 1000 to 0 ms while the deck plays: no beat fires twice', most: 0, opts: { aheadMs: 1000 },
    play: () => ({ run: { start: 4.2, playing: true, acts: [], endMs: 2500 }, opts: { aheadAt: { t: 1100, ms: 0 } }, ok: (r) => once(r) && count(r, 6.5) === 1 }),
  },

  // ---- a CDJ-3000's deck clock plays as its status or its position packets say, whichever changed last: its status can
  // tell a CUE, a PLAY or a PAUSE up to 200 ms late
  {
    name: 'PLAY from the cue on the 4.0 beat, CUE back while playing, PLAY again: the cue\'s beat is never sent while the deck stands, and fires once at the restart', most: 2,
    play: (R) => {
      const c = within(R, 2900, 3100), p = c + within(R, 500, 1500);
      return {
        run: { start: 4.0, playing: false, acts: [{ t: 500, play: true }, { t: c, to: 4.0, play: false }, { t: p, play: true }], endMs: p + 400 },
        ok: (r) => firedIn(r, 4.0, c, p) === 0 && firedIn(r, 4.0, p, Infinity) === 1 && count(r, 4.0) === 2,
      };
    },
  },
  {
    name: 'CUE back to the 4.0 beat while playing past 5.5, PLAY 150–500 ms later: the cue\'s beat is never sent while the deck stands, and fires once at the restart', most: 2,
    play: (R) => {
      const c = within(R, 1300, 1500), p = c + within(R, 150, 500);
      return {
        run: { start: 4.2, playing: true, acts: [{ t: c, to: 4.0, play: false }, { t: p, play: true }], endMs: p + 400 },
        ok: (r) => firedIn(r, 4.0, c, p) === 0 && firedIn(r, 4.0, p, Infinity) === 1,
      };
    },
  },
  {
    // the deck clock stops on whichever changed last, its status (at once, or up to 200 ms late) or its packets (within one
    // packet) — and hears it at DECK SYNC's next answer: with FOLLOW off one every 150 ms, so a PAUSE just before a beat can
    // still be heard after it (1483e59, its status heard at once, measured the same 11 with status on change)
    name: 'PAUSE 20–170 ms before the 5.5 beat, PLAY 150–900 ms later: 5.5 is never sent while the deck stands, and is sent once after the PLAY — at most 2, 11, 3, 16 of 40 send it first', most: [2, 11, 3, 16],
    play: (R) => {
      const t = 1300 - within(R, 20, 170), p = t + within(R, 150, 900);
      return { run: { start: 4.2, playing: true, acts: [{ t, play: false }, { t: p, play: true }], endMs: p + 500 }, ok: (r) => firedIn(r, 5.5, 0, p) === 0 && firedIn(r, 5.5, p, Infinity) === 1, must: once };
    },
  },
  ...[0.5, 1, 1.9].map((speed): Case => ({
    name: `a jog back at ${speed} s/s while paused (5.2 → 4.75, too slow to be told a jump), then PLAY: the 5.0 beat it plays again fires, once`, most: 2,
    play: (R) => {
      const acts: DeckAct[] = [{ t: 1000, play: false }];
      const steps = Math.round((0.45 / speed) * 100);   // a step every 10 ms
      for (let i = 1; i <= steps; i++) acts.push({ t: 1300 + i * 10, to: 5.2 - (0.45 * i) / steps });
      const p = 1300 + steps * 10 + within(R, 300, 800);
      acts.push({ t: p, play: true });
      return { run: { start: 4.2, playing: true, acts, endMs: p + 450 }, ok: (r) => count(r, 5.0) === 2 && firedIn(r, 5.0, p, Infinity) === 1 && count(r, 4.5) === 1 };
    },
  })),

  // ---- DECK· itself reads the deck's status (only the deck clock reads its packets): no jump a CDJ-3000 tells drops it
  // while the deck plays on (DECK 1·LEVEL is 0.5 wherever the deck plays)
  ...([
    ['a hot cue onto 12.0', (R: () => number): DeckRun => { const t = within(R, 900, 1100); return { start: 4.2, playing: true, acts: [{ t, to: 12.0 }], endMs: t + 600 }; }],
    ['BEAT JUMP +4', (R: () => number): DeckRun => { const t = within(R, 800, 1000); return { start: 4.2, playing: true, acts: [{ t, to: 4.2 + t / 1000 + 2 }], endMs: t + 600 }; }],
    ['a 1-beat loop 6.0–6.5 wrapping four times', (): DeckRun => ({ start: 4.2, playing: true, acts: [2300, 2800, 3300, 3800].map((t) => ({ t, to: 6.0 })), endMs: 4200 })],
    ['a 4-beat loop 6.0–8.0 wrapping twice', (): DeckRun => ({ start: 4.2, playing: true, acts: [3800, 5800].map((t) => ({ t, to: 6.0 })), endMs: 6500 })],
  ] as const).map(([what, run]): Case => ({
    name: `DECK 1·LEVEL through ${what} while the deck plays: it never reads 0`, most: 0,
    play: (R) => ({ run: run(R), ok: (r) => r.dropouts === 0 }),
  })),

  // ---- but a DECK· route's opening on its deck's grid reads the deck where its clock has it: the beat a CDJ-3000's PLAY
  // opens before its status tells the PLAY (up to 200 ms) carries the deck's value — read at the status it would carry 0,
  // and an EDGES or NOTE route sends nothing for 0 (N6)
  ...([
    ['PLAY from the cue on the 4.0 beat, CUE back while playing, PLAY again: the cue\'s beat', 4.0, (R: () => number): { p: number; run: DeckRun } => {
      const c = within(R, 2900, 3100), p = c + within(R, 500, 1500);
      return { p, run: { start: 4.0, playing: false, acts: [{ t: 500, play: true }, { t: c, to: 4.0, play: false }, { t: p, play: true }], endMs: p + 400 } };
    }],
    ['a hot cue onto the 8.0 beat from a pause, playing at once: 8.0', 8.0, (R: () => number): { p: number; run: DeckRun } => {
      const t = within(R, 2200, 2800);
      return { p: t, run: { start: 4.2, playing: true, acts: [{ t: 1900, play: false }, { t, to: 8.0, play: true }], endMs: t + 600 } };
    }],
    // (5.5, 60 ms on — unless DECK SYNC heard the PAUSE after 5.5 fired, as it can with FOLLOW off: then 6.0)
    ['PAUSE 60 ms before the 5.5 beat, PLAY 150–900 ms later: the first beat after the PLAY', null, (R: () => number): { p: number; run: DeckRun } => {
      const p = 1240 + within(R, 150, 900);
      return { p, run: { start: 4.2, playing: true, acts: [{ t: 1240, play: false }, { t: p, play: true }], endMs: p + 700 } };
    }],
  ] as const).map(([what, beat, play]): Case => ({
    name: `DECK 1·LEVEL on OSC and DECK 1·LOW on a MIDI NOTE, EDGES on their deck's grid — ${what}, opened on the PLAY, carries the deck's value and is sent`, most: 2, opts: { deckRoutes: true },
    play: (R) => {
      const { p, run } = play(R);
      return { run, ok: (r) => sentOn(r, beat, p) };
    },
  })),

  // ---- bounds: one position packet cannot tell (M2). A jump pressed within a packet of a beat that fired can let that
  // beat stand in for the one it lands on (P1 at a packet's grain); a landing just past a beat is measured from its packet.
  ...([[0, 10, 37], [10, 20, 23], [20, 32, 12]] as const).map(([a, b, most]): Case => ({
    name: `a hot cue onto the 12.0 beat pressed ${a}–${b} ms after the 5.0 beat fired: 12.0 fires, or 5.0 stands in for it — at most ${most} of 40`, most,
    play: (R) => {
      const t = 800 + within(R, a, b);
      return {
        run: { start: 4.2, playing: true, acts: [{ t, to: 12.0 }], endMs: t + 700 },
        // (a jump 0–10 ms after the beat can leave before the run reached it: then 12.0 fires alone)
        ok: (r) => count(r, 12.0) === 1, must: (r) => once(r) && count(r, 5.0) + count(r, 12.0) >= 1 && count(r, 12.5) === 1 && !between(r, 5.0, 12.0),
      };
    },
  })),
  ...([[0, 10, 7], [10, 20, 19]] as const).map(([a, b, most]): Case => ({
    name: `a hot cue while playing onto ${a}–${b} ms past the 12.0 beat: 12.0 fires — at most ${most} of 40 lose it`, most,
    play: (R) => {
      const t = within(R, 900, 1100), ph = within(R, a, b) / 1000;
      return { run: { start: 4.2, playing: true, acts: [{ t, to: 12.0 + ph }], endMs: t + 700 }, ok: (r) => count(r, 12.0) === 1, must: (r) => once(r) && count(r, 12.5) === 1 && !between(r, 5.0, 12.0) };
    },
  })),
  ...([[0, 10, 5], [10, 20, 16]] as const).map(([a, b, most]): Case => ({
    name: `a hot cue from a pause, playing at once, onto ${a}–${b} ms past the 8.0 beat: 8.0 fires — at most ${most} of 40 lose it`, most,
    play: (R) => {
      const t = within(R, 2200, 2800), ph = within(R, a, b) / 1000;
      return {
        run: { start: 4.2, playing: true, acts: [{ t: 1900, play: false }, { t, to: 8.0 + ph, play: true }], endMs: t + 700 },
        ok: (r) => count(r, 8.0) === 1, must: (r) => once(r) && count(r, 8.5) === 1 && !between(r, 6.0, 8.0),
      };
    },
  })),

  // ---- bounds: an older player counts beats (M3) — a PAUSE or a jump recounts them, and a beat it plays through after can
  // be lost (the song clock, DECK SYNC FOLLOW's matched song, is the steadier clock there); a deck MIX hears tells no jumps
  {
    name: 'an older player: PAUSE 60 ms before the 5.5 beat, PLAY: 5.5 and 6.0 fire — at most 20, 11, 0, 0 of 40 lose one', most: [20, 11, 0, 0], opts: { player: 'older' },
    play: (R) => {
      const p = 1240 + within(R, 150, 900);
      return { run: { start: 4.2, playing: true, acts: [{ t: 1240, play: false }, { t: p, play: true }], endMs: p + 900 }, ok: (r) => count(r, 5.5) === 1 && count(r, 6.0) === 1, must: once };
    },
  },
  {
    name: 'an older player: PAUSE inside the 5.0 beat, PLAY: 5.5 and 6.0, played through after it, fire — at most 19, 14, 5, 3 of 40 lose one', most: [19, 14, 5, 3], opts: { player: 'older' },
    play: (R) => {
      const t = 800 + within(R, 20, 450), p = t + within(R, 300, 900);
      return { run: { start: 4.2, playing: true, acts: [{ t, play: false }, { t: p, play: true }], endMs: p + 1300 }, ok: (r) => count(r, 5.5) === 1 && count(r, 6.0) === 1, must: once };
    },
  },
  {
    name: 'an older player: a hot cue onto the 12.0 beat while playing: the next beat, 12.5, fires — at most 13 of 40 lose it (12.0 itself it says as the start of its beat)', most: 13, opts: { player: 'older' },
    play: (R) => {
      const t = within(R, 900, 1100);
      return { run: { start: 4.2, playing: true, acts: [{ t, to: 12.0 }], endMs: t + 900 }, ok: (r) => count(r, 12.5) === 1, must: (r) => once(r) && !between(r, 5.5, 12.0) };
    },
  },
  {
    name: 'a deck MIX hears: a hot cue onto the 12.0 beat while playing: 12.0 fires — at most 21, 38, 21, 38 of 40 lose it', most: [21, 38, 21, 38], opts: { player: 'mix' },
    play: (R) => {
      const t = within(R, 900, 1100);
      return { run: { start: 4.2, playing: true, acts: [{ t, to: 12.0 }], endMs: t + 700 }, ok: (r) => count(r, 12.0) === 1, must: (r) => once(r) && count(r, 12.5) === 1 && !between(r, 5.5, 12.0) };
    },
  },
];

/** the runs of a case, in one way, that went wrong, and the ones that broke what it must hold */
function misses(c: Case, m: Mode): { bad: number; broke: number } {
  let bad = 0, broke = 0;
  for (let k = 0; k < RUNS; k++) {
    const { run, ok, must, opts } = c.play(seeded(1000 + k));
    const r = simulateDeck(run, { ...m, ...c.opts, ...opts, seed: 7 + 31 * k });
    if (!ok(r)) bad++;
    if (must && !must(r)) broke++;
  }
  return { bad, broke };
}

describe('a DECK· gate on a simulated deck', () => {
  it.each(CASES.flatMap((c) => MODES.map((m, i) => [`${c.name} — ${modeName(m)}`, c, m, i] as const)))('%s', (name, c, m, i) => {
    const { bad, broke } = misses(c, m);
    const most = typeof c.most === 'number' ? c.most : c.most[i];
    // eslint-disable-next-line no-console
    if (process.env.DECK_SIM_TABLE) console.log(`[deck sim] ${name}: ${bad}/${RUNS}${broke ? ` (${broke} broke what it must hold)` : ''}`);
    expect(broke).toBe(0);
    expect(bad).toBeLessThanOrEqual(most);
  });
});
