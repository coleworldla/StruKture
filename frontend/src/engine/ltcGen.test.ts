import { describe, expect, it } from 'vitest';
import { decodeLtc, frameTc } from './ltc';
import { dbToAmp, ltcRate, ltcWorkletSource, newLtcCache, renderLtc } from './ltcGen';

const SR = 48000;
/** `sec` seconds of generated LTC starting at show time `tau`, at `rate` × speed */
function gen(sel: string, tau: number, sec: number, speed = 1): Float32Array {
  const r = ltcRate(sel);
  const out = new Float32Array(Math.round(sec * SR));
  renderLtc(out, out.length, tau, speed / SR, r.fps, r.nom, r.df, 0.5, newLtcCache());
  return out;
}

describe('LTC generator', () => {
  it('labels the show clock the way the readout does and decodes at every rate', () => {
    for (const [sel, tau, first] of [
      ['30', 3600 + 12.5, '01:00:12:15'],
      ['25', 3600 + 12.5, '01:00:12:12'], // 12.5 s · 25 = frame 12.5 → 12 is running
      ['24', 61, '00:01:01:00'],
    ] as const) {
      const res = decodeLtc(gen(sel, tau, 1.5), SR)!;
      expect(res, sel).not.toBeNull();
      // the first frame the decoder sees whole is the one after the partial frame the render started in
      const startAt = res.frames[0].startSample / SR;
      const expected = Math.round((tau + startAt) * ltcRate(sel).fps);
      const label = (n: number, nom: number) => [Math.floor(n / nom / 3600) % 24, Math.floor(n / nom / 60) % 60, Math.floor(n / nom) % 60, n % nom].map((v) => String(v).padStart(2, '0')).join(':');
      expect(frameTc(res.frames[0]), sel).toBe(label(expected, ltcRate(sel).nom));
      expect(res.rate, sel).toBe(sel);
      for (let i = 1; i < res.frames.length; i++) {
        const a = res.frames[i - 1]; const b = res.frames[i];
        expect((b.h * 3600 + b.m * 60 + b.s) * ltcRate(sel).nom + b.f - ((a.h * 3600 + a.m * 60 + a.s) * ltcRate(sel).nom + a.f), sel).toBe(1);
      }
      expect(first.length).toBe(11);
    }
  });

  it('drops frames 00 and 01 at each minute but the tenth at 29.97 DF, and flags drop-frame', () => {
    const r = ltcRate('29.97 DF');
    // real frame 1798 is the first frame of minute 1: labelled 00:01:00;02
    const tau = 1795 / r.fps;
    const res = decodeLtc(gen('29.97 DF', tau, 0.5), SR)!;
    const labels = res.frames.map(frameTc);
    expect(labels).toContain('00:00:59:29');
    expect(labels).toContain('00:01:00:02');
    expect(labels).not.toContain('00:01:00:00');
    expect(res.df).toBe(true);
    expect(res.rate).toBe('29.97 DF');
    // minute 10 keeps its 00
    const ten = decodeLtc(gen('29.97 DF', (17982 - 2) / r.fps, 0.5), SR)!;
    expect(ten.frames.map(frameTc)).toContain('00:10:00:00');
  });

  it('starts every frame at the same level (the polarity bit), so frames join at any time', () => {
    for (const sel of ['30', '25', '24', '29.97 DF']) {
      const r = ltcRate(sel);
      const cache = newLtcCache();
      const one = new Float32Array(1);
      for (const n of [0, 1, 7, 299, 1799, 54321, 107892]) {
        // a sample a hair after the frame's start holds the first half-bit's level, a hair before it the last one's
        renderLtc(one, 1, n / r.fps + 2e-6, 1e-6, r.fps, r.nom, r.df, 1, cache);
        expect(one[0], `${sel} frame ${n} start`).toBeCloseTo(1, 3);
        renderLtc(one, 1, (n + 1) / r.fps - 3e-6, 1e-6, r.fps, r.nom, r.df, 1, cache);
        expect(one[0], `${sel} frame ${n} end`).toBeCloseTo(-1, 3);
      }
    }
  });

  it('is silent before the show clock starts, at the level asked, and follows a rate change', () => {
    const r = ltcRate('30');
    const out = new Float32Array(480);
    renderLtc(out, 480, -1, 1 / SR, r.fps, r.nom, r.df, dbToAmp(-10), newLtcCache());
    expect(out.every((v) => v === 0)).toBe(true);
    const lvl = gen('30', 10, 0.2);
    expect(Math.max(...lvl)).toBeCloseTo(0.5, 2);
    expect(dbToAmp(-6)).toBeCloseTo(0.501, 3);
    const fast = decodeLtc(gen('30', 100, 1.5, 1.04), SR)!;
    expect(fast.measuredFps).toBeCloseTo(31.2, 0);
  });

  it('runs as an audio worklet from its source text, re-anchoring sample-exact', () => {
    let Ctor: (new () => { port: { onmessage: (e: { data: unknown }) => void }; process: (i: unknown[], o: Float32Array[][]) => boolean }) | null = null;
    const scope = { sampleRate: SR, currentFrame: 0 };
    class AudioWorkletProcessor { port = { onmessage: (_e: { data: unknown }) => {}, close: () => {} }; }
    // eslint-disable-next-line @typescript-eslint/no-implied-eval
    const install = new Function('AudioWorkletProcessor', 'registerProcessor', 'scope', `with (scope) { ${ltcWorkletSource()} }`);
    install(AudioWorkletProcessor, (_n: string, c: typeof Ctor) => { Ctor = c; }, scope);
    expect(Ctor).not.toBeNull();
    const node = new Ctor!();
    const r = ltcRate('25');
    const total = new Float32Array(SR);
    // silence, then run from 0.01 s (mid block) at show time 3600 s
    node.port.onmessage({ data: { type: 'run', at: 0.01, tau: 3600, rate: 1, fps: r.fps, nom: r.nom, df: r.df, amp: 0.5 } });
    for (let f = 0; f < SR; f += 128) {
      scope.currentFrame = f;
      const out = [[new Float32Array(128), new Float32Array(128)]];
      node.process([], out);
      total.set(out[0][0].subarray(0, Math.min(128, SR - f)), f);
      expect(out[0][1]).toEqual(out[0][0]);
    }
    expect(total.subarray(0, 479).every((v) => v === 0)).toBe(true);
    expect(total[481]).not.toBe(0);
    const res = decodeLtc(total, SR)!;
    expect(res.rate).toBe('25');
    expect(frameTc(res.frames[0]).startsWith('01:00:00')).toBe(true);
    node.port.onmessage({ data: { type: 'stop' } });
    scope.currentFrame = SR;
    const after = [[new Float32Array(128)]];
    expect(node.process([], after)).toBe(false); // a stopped processor ends: a restart never leaves one running
    expect(after[0][0].every((v) => v === 0)).toBe(true);
  });
});
