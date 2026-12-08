import { beforeAll, describe, expect, it } from 'vitest';
import { itemPos, renderMix, runMixBench, songFromPcm, synthSong, type MixItem } from './mixBench';
import { MixFeatureExtractor } from './mixFeatures';
import { MixTracker, type MixReport, type MixSong } from './mixTrack';
import { mixChangeLine } from './mixListen';

/**
 * DECK SYNC › MIX recogniser against made mixes of seeded club tracks (engine/mixBench.ts): the
 * songs repeat bar after bar inside their sections and share one drum kit's kind of sound, which is
 * the hard case — real set lists are easier to tell apart.
 */
const SR = 22050;
let pcm: Float32Array[] = [];
let songs: MixSong[] = [];

beforeAll(() => {
  const specs = [
    { seed: 11, bpm: 124 }, { seed: 22, bpm: 126 }, { seed: 33, bpm: 122 }, { seed: 44, bpm: 124 }, { seed: 55, bpm: 128 }, { seed: 66, bpm: 124 },
  ];
  pcm = specs.map((s) => synthSong({ ...s, bars: 64, sampleRate: SR }));
  songs = pcm.map((p, i) => songFromPcm(`s${i}`, `Song ${i + 1}`, p, SR));
}, 60000);

const bench = (items: MixItem[], listed = songs.length, tempo: { at: number; k: number }[] = [], onReport?: (r: MixReport) => void) =>
  runMixBench(renderMix(pcm, SR, items), songs.slice(0, listed), {}, onReport, tempo);

describe('DECK SYNC › MIX recogniser', () => {
  it('follows a set through blends: each song found within seconds of taking over, to a few ms, at the DJ’s speed', () => {
    const r = bench([
      { song: 0, cue: 20, at: 0, until: 60, rate: 1.0, fadeOut: 12 },
      { song: 2, cue: 0, at: 44, until: 110, rate: 1.04, fadeIn: 8, bassCutUntil: 54, fadeOut: 10 },
      { song: 1, cue: 16, at: 100, until: 150, rate: 0.95, fadeIn: 6 },
    ]);
    for (const it of r.items) {
      expect(it.lockAfter).not.toBeNull();
      expect(it.lockAfter!).toBeLessThan(9);
      expect(it.posErrMedMs).toBeLessThan(30);
      expect(it.rateErrPct).toBeLessThan(0.2);
    }
    expect(r.wrongSec).toBeLessThan(1);
  }, 60000);

  it('finds a hard cut to a song pitched up 8 % and one pitched down 8 %', () => {
    const r = bench([{ song: 4, cue: 30, at: 0, until: 40, rate: 1.08 }, { song: 5, cue: 30, at: 40, until: 80, rate: 0.92 }]);
    for (const it of r.items) {
      expect(it.lockAfter!).toBeLessThan(9);
      expect(it.posErrMedMs).toBeLessThan(30);
    }
    // the old song is still believed for a few seconds after the cut; nothing is mixed up
    expect(r.wrongSec).toBeLessThan(1);
    expect(r.heldSec).toBeLessThan(7);
  }, 60000);

  it('names nothing while a song that is not in the set list plays, then finds the next one', () => {
    const r = bench([{ song: 5, cue: 20, at: 0, until: 60, rate: 1.0, fadeOut: 8 }, { song: 1, cue: 30, at: 55, until: 100, rate: 1.0, fadeIn: 5 }], 5);
    expect(r.wrongSec).toBeLessThan(1);
    expect(r.items[1].lockAfter!).toBeLessThan(9);
  }, 60000);

  it('follows hot cues inside a song', () => {
    const r = bench([{ song: 3, cue: 10, at: 0, until: 90, rate: 1.02, jumps: [{ at: 40, to: 70 }, { at: 70, to: 20 }] }]);
    expect(r.items[0].lockAfter!).toBeLessThan(9);
    expect(r.items[0].posErrMedMs).toBeLessThan(50);
  }, 60000);

  it('rides a sudden +4 % pitch move: from the sound alone, and tighter at once with Ableton Link’s tempo', () => {
    const items: MixItem[] = [{ song: 0, cue: 20, at: 0, until: 50, rate: 1.0, rides: [{ at: 25, rate: 1.04 }] }];
    const errs = (tempo: { at: number; k: number }[]) => {
      const e: number[] = [];
      bench(items, songs.length, tempo, (rep) => {
        if (rep.mixTime > 25.5 && rep.mixTime < 31 && rep.lead) e.push(Math.abs(rep.lead.posSec - (itemPos(items[0], rep.mixTime) ?? 0)) * 1000);
      });
      return e.sort((a, b) => a - b)[Math.floor(e.length * 0.9)];
    };
    const withLink = errs([{ at: 25, k: 1.04 }]);
    const soundOnly = errs([]);
    expect(withLink).toBeLessThan(40);
    expect(soundOnly).toBeLessThan(120);
    expect(withLink).toBeLessThan(soundOnly);
  }, 60000);

  it('holds the position through silence (a stopped deck) and picks the song up where it plays on', () => {
    const items: MixItem[] = [{ song: 2, cue: 30, at: 0, until: 30, rate: 1.0 }, { song: 2, cue: 60, at: 40, until: 70, rate: 1.0 }];
    const mix = renderMix(pcm, SR, items, { noiseDb: -90 });
    const seen: { t: number; state: string; pos: number | null; playing: boolean | null }[] = [];
    runMixBench(mix, songs, {}, (rep) => seen.push({ t: rep.mixTime, state: rep.state, pos: rep.lead?.posSec ?? null, playing: rep.lead?.playing ?? null }));
    const quiet = seen.filter((s) => s.t > 33 && s.t < 39);
    expect(quiet.every((s) => s.state === 'silent' && s.playing === false)).toBe(true);
    expect(Math.abs((quiet[quiet.length - 1].pos ?? 0) - 59)).toBeLessThan(1.5);
    const after = seen.filter((s) => s.t > 50 && s.t < 70 && s.state === 'locked');
    expect(after.length).toBeGreaterThan(20);
    for (const s of after) expect(Math.abs((s.pos ?? 0) - (60 + s.t - 40))).toBeLessThan(0.05);
  }, 60000);

  it('writes each lock, move, jump, hold and release to the LOG once', () => {
    const g = (id: string, posSec: number, p: Partial<NonNullable<MixReport['lead']>> = {}) => ({ song: 0, id, name: id.toUpperCase(), posSec, rate: 1.02, score: 0.81, margin: 0.3, playing: true, stale: false, lockedFor: 1, ...p });
    const r = (state: MixReport['state'], lead: MixReport['lead']): MixReport => ({ state, mixTime: 0, frame: 0, levelDb: -12, lead, next: null, hypotheses: 1, note: '' });
    expect(mixChangeLine(null, r('locked', g('a', 30)))).toBe('MIX · hears “A” at 30.0 s, +2.0 %, match 0.81');
    expect(mixChangeLine(r('locked', g('a', 30)), r('locked', g('a', 30.4)))).toBe('');
    expect(mixChangeLine(r('locked', g('a', 30)), r('locked', g('b', 12)))).toContain('moved from “A” to “B”');
    expect(mixChangeLine(r('locked', g('a', 30)), r('locked', g('a', 70)))).toContain('jumped to 70.0 s');
    expect(mixChangeLine(r('locked', g('a', 30)), r('lost', g('a', 30.1, { stale: true })))).toContain('stopped matching');
    expect(mixChangeLine(r('locked', g('a', 30)), r('silent', g('a', 30, { playing: false })))).toContain('silent');
    expect(mixChangeLine(r('silent', g('a', 30, { playing: false })), r('locked', g('a', 30.2)))).toContain('heard again');
    expect(mixChangeLine(r('locked', g('a', 30)), r('listening', null))).toContain('let “A” go');
  });

  it('keeps its lock when the set list is sent again or grows', () => {
    const items: MixItem[] = [{ song: 1, cue: 30, at: 0, until: 30, rate: 1.0 }];
    const mix = renderMix(pcm, SR, items);
    const ex = new MixFeatureExtractor(SR);
    const tracker = new MixTracker(songs.slice(0, 4), ex.period);
    let rep: MixReport | null = null;
    const block = Math.round(SR / 15);
    for (let s = 0; s < mix.pcm.length; s += block) {
      const f = ex.push(mix.pcm.subarray(s, s + block));
      if (!f.length) continue;
      tracker.push(f, ex.frames - f.length / 4);
      rep = tracker.step();
      if (rep.mixTime > 20 && rep.mixTime < 20.1) tracker.setSongs(songs.slice(0, 4).map((m) => ({ ...m, low: m.low.slice(), mid: m.mid.slice(), high: m.high.slice() })));
      if (rep.mixTime > 24 && rep.mixTime < 24.1) tracker.setSongs([songs[5], ...songs.slice(0, 4)]);
    }
    expect(rep?.state).toBe('locked');
    expect(rep?.lead?.id).toBe('s1');
    expect(rep?.lead?.song).toBe(2);
    expect(rep?.lead?.lockedFor).toBeGreaterThan(15);
  }, 60000);
});
