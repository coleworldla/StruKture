/**
 * FIND IN SET's measure [0.56.0] on made-up music (__fixtures__/findSynth.ts): a song cut from a set's mix — another
 * master (noise), without the set render's missing instrument (its tones), at another sample rate — found where it was
 * cut to the millisecond, its windows agreeing; a song that is not in the set judged WEAK; and the whole-set search on
 * coarser frames landing on the same place.
 */
import { describe, expect, it } from 'vitest';
import { bestStretch, decimate, emptyFeat, fftSizeFor, fineLag, FIND_HOP, layFeat, locate, nccAt, nccScan, onsetEnvelope1ms, onsetFeatures, runFindOp, sliceFeat, verdictOf, windowsAt, type Feat, type FindMatch } from './abletonFind';
import { halfRate, synth, synthEvents } from './__fixtures__/findSynth';

const SET_SEC = 90;
const CUT = 31.237;
const SONG_SEC = 30;
const events = synthEvents(7, SET_SEC);
// the set's render: the whole mix at 22.05 kHz; the song: a cut of it at 44.1 kHz, with no tones, another master
const set22 = halfRate(synth(events, 44100, SET_SEC));
const song = synth(events, 44100, SONG_SEC, { from: CUT, tones: false, noise: 0.02 });

describe('the features', () => {
  it('measure 22.05 and 44.1 kHz with one window length, on frames at the same times', () => {
    expect(fftSizeFor(22050)).toBe(1024);
    expect(fftSizeFor(24000)).toBe(1024);
    expect(fftSizeFor(11025)).toBe(512);
    const f = onsetFeatures(set22, 22050, { from: 10, to: 20 });
    expect(f.frames).toBe(1000);
    const all = onsetFeatures(set22, 22050);
    // the stretch's frames are the whole's (a chunk laid on the timeline lines up)
    expect(Math.abs(f.data[5 * f.frames + 500] - all.data[5 * all.frames + 1500])).toBeLessThan(1e-4);
  });

  it('a chunk laid on a timeline is the timeline\'s own stretch', () => {
    const all = onsetFeatures(set22, 22050);
    const tl = emptyFeat(all.frames);
    for (let c = 0; c < SET_SEC; c += 20) {
      const r0 = Math.max(0, c - 0.5);
      const part = onsetFeatures(set22.subarray(Math.round(r0 * 22050), Math.round(Math.min(SET_SEC, c + 20.5) * 22050)), 22050, { from: c - r0, to: Math.min(SET_SEC, c + 20) - r0 });
      layFeat(tl, part, Math.round(c / FIND_HOP));
    }
    // (at 22.05 kHz a frame is 220.5 samples: a centre on the half can round one sample apart — 45 µs, nothing)
    let worst = 0, sum = 0;
    for (let i = 0; i < all.data.length; i++) { const d = Math.abs(all.data[i] - tl.data[i]); worst = Math.max(worst, d); sum += d; }
    expect(worst).toBeLessThan(0.1);
    expect(sum / all.data.length).toBeLessThan(1e-4);
  });
});

describe('the song\'s place', () => {
  const tl = onsetFeatures(set22, 22050);
  const w = onsetFeatures(song, 44100);

  it('is where it was cut, its windows agree, and the millisecond pass pins it', () => {
    const at = locate(tl, w)!;
    expect(Math.abs(at.at - CUT)).toBeLessThan(0.012);
    expect(at.peak).toBeGreaterThan(0.35);
    const ws = windowsAt(tl, w, at.at);
    expect(ws.length).toBe(6);
    expect(ws.filter((x) => x.agrees).length).toBeGreaterThanOrEqual(5);
    expect(verdictOf(at.peak, at.second, ws)).toBe('strong');
    const st = bestStretch(ws, SONG_SEC);
    const m = 40;
    const a = at.at + st.from - m / 1000;
    const piece = set22.subarray(Math.round(a * 22050), Math.round((at.at + st.to + m / 1000) * 22050));
    const f = fineLag(onsetEnvelope1ms(song, 44100, st.from, st.to), onsetEnvelope1ms(piece, 22050, 0, piece.length / 22050), m);
    expect(f.corr).toBeGreaterThan(0.3);
    expect(Math.abs(at.at + f.ms / 1000 - CUT)).toBeLessThan(0.001);
  });

  it('a song that is not in the set is WEAK', () => {
    const other = onsetFeatures(synth(synthEvents(8, SONG_SEC), 44100, SONG_SEC), 44100);
    const at = locate(tl, other)!;
    expect(verdictOf(at.peak, at.second, windowsAt(tl, other, at.at))).toBe('weak');
  });

  it('the whole set on 40 ms frames lands on the same place, refined at 10 ms (the worker\'s match step)', () => {
    const m = runFindOp({ op: 'match', timeline: tl, song: w, dur: SONG_SEC, coarse: 4 }) as FindMatch;
    expect(Math.abs(m.at - CUT)).toBeLessThan(0.012);
    expect(m.windows.filter((x) => x.agrees).length).toBeGreaterThanOrEqual(5);
    const direct = runFindOp({ op: 'match', timeline: tl, song: w, dur: SONG_SEC, coarse: 1 }) as FindMatch;
    expect(Math.abs(direct.at - m.at)).toBeLessThan(0.0105);
  });
});

describe('the correlation', () => {
  it('is 1 for the same shape at any level, at its place; decimate and slice keep the bands apart', () => {
    const tl = onsetFeatures(set22, 22050);
    const w = sliceFeat(tl, 2000, 1500);
    const scaled: Feat = { ...w, data: w.data.map((x) => x * 3 + 0.1) };
    const s = nccScan(tl, scaled);
    let best = 0;
    for (let i = 1; i < s.length; i++) if (s[i] > s[best]) best = i;
    expect(best).toBe(2000);
    expect(s[best]).toBeCloseTo(1, 4);
    expect(nccAt(tl, scaled, 2000)).toBeCloseTo(1, 6);
    const d = decimate(tl, 4);
    expect(d.frames).toBe(Math.floor(tl.frames / 4));
    expect(d.data[3 * d.frames + 10]).toBeCloseTo(tl.data[3 * tl.frames + 40] + tl.data[3 * tl.frames + 41] + tl.data[3 * tl.frames + 42] + tl.data[3 * tl.frames + 43], 5);
    expect(nccScan(sliceFeat(tl, 0, 10), tl)).toHaveLength(0);
  });
});
