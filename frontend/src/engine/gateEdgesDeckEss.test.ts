/**
 * BEAT GATES on a deck's ESSENTIA sources [0.45.0] — the beat a PLAY opens is sent, as for the DECK· waveform sources
 * since 0.42.0. A CDJ-3000's status can tell a PLAY up to 200 ms after its packets: DECK 1·RMS read at the status carried
 * 0 there (EDGES and a MIDI NOTE sent nothing), and DECK 1·BEAT PULSE, sampled as a live pulse, never fired the beat a
 * PLAY or a hot cue lands on. Now a level is read as the deck clock has the deck, and a deck's beats and onsets are
 * events. 40 seeded runs of each case in each status / FOLLOW mode (the deck simulator of gateEdgesDeckSim).
 */
import { describe, expect, it } from 'vitest';
import { deckEssRoutes, seeded, simulateDeck, type DeckRun } from '@/test/deckSim';

const within = (R: () => number, a: number, b: number) => a + R() * (b - a);
const MODES = [{ statusOnChange: true, follow: true }, { statusOnChange: true, follow: false }, { statusOnChange: false, follow: true }, { statusOnChange: false, follow: false }];
const CASES: [string, number, (R: () => number) => { p: number; run: DeckRun }][] = [
  ['CUE back, then PLAY on the 4.0 beat', 4.0, (R) => {
    const c = within(R, 2900, 3100), p = c + within(R, 500, 1500);
    return { p, run: { start: 4.0, playing: false, acts: [{ t: 500, play: true }, { t: c, to: 4.0, play: false }, { t: p, play: true }], endMs: p + 400 } };
  }],
  ['a hot cue onto 8.0 from a pause', 8.0, (R) => {
    const t = within(R, 2200, 2800);
    return { p: t, run: { start: 4.2, playing: true, acts: [{ t: 1900, play: false }, { t, to: 8.0, play: true }], endMs: t + 600 } };
  }],
];

describe('BEAT GATES on a deck\'s ESSENTIA sources: the PLAY\'s beat is sent', () => {
  for (const what of ['rms', 'beat'] as const) {
    const routes = deckEssRoutes(what);
    for (const [name, beat, make] of CASES) for (const m of MODES) {
      it(`DECK 1·${what === 'rms' ? 'RMS' : 'BEAT PULSE'} — ${name} — status ${m.statusOnChange ? 'on change' : 'every 200 ms'}, FOLLOW ${m.follow ? 'on' : 'off'}`, () => {
        const missed: number[] = [];
        for (let k = 0; k < 40; k++) {
          const { p, run } = make(seeded(1000 + k));
          const r = simulateDeck(run, { ...m, deckRoutes: routes, seed: 7 + 31 * k });
          const i = r.fired.findIndex((b, j) => Math.abs(b - beat) < 1e-6 && r.firedAt[j] >= p);
          const t0 = i >= 0 ? r.firedAt[i] : p;
          const sent = (id: string) => r.sent.some((s) => s.id === id && s.t >= p && s.t <= t0 + 120 && s.value > 0);
          if (!sent('lvl') || !sent('low')) missed.push(k);
        }
        expect(missed).toEqual([]);
      });
    }
  }
});
