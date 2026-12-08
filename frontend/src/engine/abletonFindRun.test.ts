/**
 * FIND IN SET, run [0.56.0]: a set of one long stem (made-up music, __fixtures__/findSynth.ts) at 120 BPM, the host's
 * renderLiveMix stood in for by a renderer that plays the plan's pieces — the set heard in two-minute pieces, the song
 * found across a piece's edge, put on the set's beat, and a second song of a batch hearing no piece twice.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import type { AlsSet, AlsTrack } from './ableton';
import { findInSet, forgetFindCache, describeFind, type FindDeps } from './abletonFindRun';
import { runFindOp, type FindOp } from './abletonFind';
import { synth, synthEvents } from './__fixtures__/findSynth';
import { usePrefs } from '@/persist/prefs';

const STEM_SEC = 200;
const events = synthEvents(11, STEM_SEC);
const STEM_SR = 44100;
const stem = synth(events, STEM_SR, STEM_SEC);

function track(): AlsTrack {
  return {
    id: '20', kind: 'audio', name: 'MIX', group: null, midiClips: [], envelopes: [], out: 'AudioOut/Main',
    mixer: { on: true, onTarget: '', volume: 1, pan: 0, solo: false },
    audioClips: [{ name: 'mix', start: 0, end: STEM_SEC * 2, file: '/elsewhere/mix.wav', rel: 'Samples/mix.wav', disabled: false, warped: false, warp: [], ls: 0, le: STEM_SEC, sr: 0, loop: false, gain: 1 }],
  };
}
const set: AlsSet = {
  creator: 'Ableton Live 12.4.16', version: '12.0_12402', meter: { num: 4, den: 4 }, meterChanges: 0, notes: [],
  tempo: [{ beat: 0, bpm: 120 }],
  locators: [{ id: '1', beat: 0, name: 'ONE' }, { id: '2', beat: 200, name: 'TWO' }, { id: '3', beat: 360, name: 'THREE' }],
  tracks: [track()],
  main: { id: 'main', kind: 'main', name: 'Main', group: null, midiClips: [], audioClips: [], envelopes: [], out: '', mixer: { on: true, onTarget: '', volume: 1, pan: 0, solo: false } },
};
const SET_PATH = '/shows/Show Project/Show.als';

/** plays the plan's pieces out of the stem (straight in each: the stem's second at a song second) */
function deps() {
  const renders: { out: string; duration: number; sampleRate: number }[] = [];
  let last: { pcm: Float32Array; sr: number } | null = null;
  const d: FindDeps = {
    render: async (p) => {
      const plan = p as { out: string; sampleRate: number; duration: number; sources: { path: string; gainL: number; gainR: number; segments: [number, number, number, number][] }[] };
      renders.push({ out: plan.out, duration: plan.duration, sampleRate: plan.sampleRate });
      const sr = plan.sampleRate;
      const pcm = new Float32Array(Math.round(plan.duration * sr));
      for (const s of plan.sources) {
        expect(s.path).toBe('/shows/Show Project/Samples/mix.wav');
        for (const [o0, o1, src, rate] of s.segments) {
          for (let i = Math.round(o0 * sr); i < Math.round(o1 * sr) && i < pcm.length; i++) {
            const t = src + (i / sr - o0) * rate;
            const k = t * STEM_SR, j = Math.floor(k);
            if (j >= 0 && j + 1 < stem.length) pcm[i] += (stem[j] + (stem[j + 1] - stem[j]) * (k - j)) * (s.gainL + s.gainR) / 2;
          }
        }
      }
      last = { pcm, sr };
      return { ok: true };
    },
    decode: async () => last,
    exists: async (p) => p === '/shows/Show Project/Samples/mix.wav',
    mkdir: async () => undefined,
    op: async <T,>(r: FindOp) => runFindOp(r) as T,
  };
  return { d, renders };
}

/** a song cut from the set at `from` (another master: noise) */
const cut = (from: number, dur: number) => ({ pcm: synth(events, 44100, dur, { from, noise: 0.02 }), sr: 44100, dur });

beforeEach(() => { forgetFindCache(); usePrefs.setState({ home: '/Users/test/Documents/StruKture' }); });

describe('findInSet', () => {
  it('hears the whole set in two-minute pieces when no locator\'s name matches, and finds the song across a piece\'s edge, on the beat', async () => {
    const { d, renders } = deps();
    // 100.504 s: 4 ms past beat 201, the song running over the first piece's end (120 s)
    const r = await findInSet(set, SET_PATH, { name: 'Unknown song', audio: cut(100.504, 30) }, {}, d);
    expect(r).toMatchObject({ where: 'whole', around: null, snapped: true, startBeat: 201, verdict: 'strong' });
    expect(r.startSec).toBeCloseTo(100.5, 9);
    expect(r.snapMs).toBeCloseTo(-4, 0);
    expect(r.label).toBe('bar 51.2.1 (0.50 s after TWO)');
    expect(r.fineMs).not.toBeNull();
    // the set's clips end at 200 s: two pieces of the whole set, then a minute where the windows agree best
    expect(renders.map((x) => [Math.round(x.duration), x.sampleRate])).toEqual([[121, 22050], [86, 22050], [30, 22050]]);
    expect(renders.every((x) => /[\/]_find[\/]listen\.wav$/.test(x.out) && x.out.startsWith('/Users/test/Documents/StruKture'))).toBe(true);
    expect(describeFind(r)).toMatch(/^STRONG — match 0\.\d\d, \d+ of \d+ windows agree, next best place 0\.\d\d$/);
  });

  it('listens around the locator its name matches, and a second song in the same stretch hears no piece again', async () => {
    const { d, renders } = deps();
    const a = await findInSet(set, SET_PATH, { name: '01 Two', audio: cut(97.0, 40) }, {}, d);
    expect(a).toMatchObject({ where: 'near', around: 'TWO', startBeat: 194, snapped: true });
    const pieces = renders.length;
    const b = await findInSet(set, SET_PATH, { name: '02 Two', audio: cut(110.25, 20) }, {}, d);
    // (110.25 s is half a beat: not snapped; the minute check is the only render)
    expect(b.startSec).toBeCloseTo(110.25, 2);
    expect(b.snapped).toBe(false);
    expect(renders.length).toBe(pieces + 1);
  });

  it('a song that is not in the set comes back WEAK, after trying the whole set too', async () => {
    const { d } = deps();
    const other = synthEvents(12, 30);
    const r = await findInSet(set, SET_PATH, { name: 'Two', audio: { pcm: synth(other, 44100, 30), sr: 44100, dur: 30 } }, {}, d);
    expect(r.verdict).toBe('weak');
    expect(r.notes.join(' ')).toMatch(/nothing in the set matches it well/);
  });

  it('refuses a dropped set (no folder), a song with no audio, and a second run at once', async () => {
    const { d } = deps();
    await expect(findInSet(set, '', { name: 'x', audio: cut(10, 20) }, {}, d)).rejects.toThrow(/carries no folder/);
    await expect(findInSet(set, SET_PATH, { name: 'x', audio: { pcm: new Float32Array(0), sr: 44100, dur: 0 } }, {}, d)).rejects.toThrow(/no audio/);
    const first = findInSet(set, SET_PATH, { name: 'Unknown', audio: cut(50, 20) }, {}, d);
    await expect(findInSet(set, SET_PATH, { name: 'y', audio: cut(60, 20) }, {}, d)).rejects.toThrow(/already listening/);
    await first;
  });

  it('STOP after the set is heard still stops: nothing more is rendered, nothing is found', async () => {
    const { d, renders } = deps();
    let matched = false;
    const op = d.op;
    d.op = async <T,>(r: FindOp) => { const v = await op<T>(r); if (r.op === 'match') matched = true; return v; };
    await expect(findInSet(set, SET_PATH, { name: 'Two', audio: cut(97, 30) }, { cancelled: () => matched }, d)).rejects.toThrow(/stopped/);
    // (the two pieces of the set around TWO, and no minute for the millisecond check)
    expect(renders.map((x) => Math.round(x.duration))).toEqual([121, 41]);
  });

  it('a stopped search says so', async () => {
    const { d } = deps();
    await expect(findInSet(set, SET_PATH, { name: 'Unknown', audio: cut(50, 20) }, { cancelled: () => true }, d)).rejects.toThrow(/stopped/);
  });
});
