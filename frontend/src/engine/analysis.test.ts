import { describe, expect, it } from 'vitest';
import { beatGrid, buildSections, classifyEvents, detectOnsets, estimateTempo, FPS, rmsCurve, secAt, spectralFlux } from './analysis';

/** A synthetic flux track: an impulse every `bpm` beat for `dur` seconds. */
function impulseFlux(bpm: number, dur: number): Float32Array {
  const n = Math.ceil(dur * FPS);
  const f = new Float32Array(n);
  const bd = 60 / bpm;
  for (let t = 0.1; t < dur; t += bd) f[Math.round(t * FPS)] = 1;
  return f;
}

describe('tempo and beat grid', () => {
  it('recovers a 128 BPM impulse train', () => {
    const flux = impulseFlux(128, 60);
    const bpm = estimateTempo(flux, flux.length);
    expect(Math.abs(bpm - 128)).toBeLessThan(1.5);
    const low = new Float32Array(flux.length).fill(0.5);
    const { beats, downbeats } = beatGrid(flux, low, flux.length, 60, 60 / bpm);
    expect(beats.length).toBeGreaterThan(120);
    expect(downbeats.length).toBeGreaterThan(28);
    expect(beats[0]).toBeGreaterThanOrEqual(0);
  });

  it('folds tempo into 85–175', () => {
    const flux = impulseFlux(60, 60);
    const bpm = estimateTempo(flux, flux.length);
    expect(bpm).toBeGreaterThanOrEqual(85);
    expect(bpm).toBeLessThanOrEqual(175);
  });
});

describe('onsets and events', () => {
  it('detects isolated peaks and classifies by band balance', () => {
    const n = 300;
    const full = new Float32Array(n);
    const high = new Float32Array(n);
    const low = new Float32Array(n);
    [40, 120, 200].forEach((i) => { full[i] = 1; });
    low[40] = 0.8; high[40] = 0.1;   // kick
    low[120] = 0.1; high[120] = 0.9; // hat
    low[200] = 0.4; high[200] = 0.4; // snare
    const flux = spectralFlux(full, high, n);
    const onsets = detectOnsets(flux, n);
    expect(onsets.map((o) => o.i)).toEqual([40, 120, 200]);
    const ev = classifyEvents(onsets, { low, high, full }, n);
    expect(ev.KICK).toHaveLength(1);
    expect(ev.HAT).toHaveLength(1);
    expect(ev.SNARE).toHaveLength(1);
    expect(ev.KICK[0].curve).toHaveLength(8);
    expect(ev.KICK[0].intensity).toBeLessThanOrEqual(1);
  });
});

describe('sections', () => {
  it('names an intro, a drop and an outro from bar energy', () => {
    const bd = 0.5; // 120 BPM
    const dur = 64; // 32 bars
    const n = Math.ceil(dur * FPS);
    const energy = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const t = i / FPS;
      energy[i] = t < 16 ? 0.2 : t < 48 ? 1 : 0.15;
    }
    const secs = buildSections(energy, n, dur, bd);
    expect(secs[0].name).toBe('INTRO');
    expect(secs.some((s) => s.name === 'DROP')).toBe(true);
    expect(secs[secs.length - 1].name).toBe('OUTRO');
    expect(secs[secs.length - 1].end).toBe(dur);
    expect(secAt(secs, 20)).toBe(secs.findIndex((s) => s.name === 'DROP'));
    expect(secAt(null, 5)).toBe(-1);
  });

  it('adapts the change threshold to compressed masters and splits a long one-block song at its strongest changes', () => {
    const bd = 0.5;
    const bar = (b: number) => b * 2; // seconds
    // low-contrast master: 0.60 → 0.70 → 0.62 (changes below the old fixed 0.16 threshold)
    const dur = bar(32);
    const n = Math.ceil(dur * FPS);
    const energy = new Float32Array(n);
    for (let i = 0; i < n; i++) { const t = i / FPS; energy[i] = t < bar(8) ? 0.6 : t < bar(24) ? 0.7 : 0.62; }
    const secs = buildSections(energy, n, dur, bd);
    expect(secs.length).toBe(3);
    expect(secs[1].start).toBeCloseTo(bar(8), 3);
    // slow ramp, no clear step: the fallback still yields a usable structure
    const dur2 = bar(40);
    const n2 = Math.ceil(dur2 * FPS);
    const ramp = new Float32Array(n2);
    for (let i = 0; i < n2; i++) ramp[i] = 0.5 + 0.3 * (i / n2);
    const secs2 = buildSections(ramp, n2, dur2, bd);
    expect(secs2.length).toBeGreaterThanOrEqual(3);
    expect(secs2[secs2.length - 1].end).toBe(dur2);
    // a flat curve (a timecode-polluted mix) honestly stays one section
    const flat = new Float32Array(n).fill(0.9);
    expect(buildSections(flat, n, dur, bd).length).toBe(1);
  });

  it('adapts the change threshold to compressed masters and splits a long one-block song at its strongest changes', () => {
    const bd = 0.5;
    const bar = (b: number) => b * 2; // seconds
    // low-contrast master: 0.60 → 0.70 → 0.62 (changes below the old fixed 0.16 threshold)
    const dur = bar(32);
    const n = Math.ceil(dur * FPS);
    const energy = new Float32Array(n);
    for (let i = 0; i < n; i++) { const t = i / FPS; energy[i] = t < bar(8) ? 0.6 : t < bar(24) ? 0.7 : 0.62; }
    const secs = buildSections(energy, n, dur, bd);
    expect(secs.length).toBe(3);
    expect(secs[1].start).toBeCloseTo(bar(8), 3);
    // slow ramp, no clear step: the fallback still yields a usable structure
    const dur2 = bar(40);
    const n2 = Math.ceil(dur2 * FPS);
    const ramp = new Float32Array(n2);
    for (let i = 0; i < n2; i++) ramp[i] = 0.5 + 0.3 * (i / n2);
    const secs2 = buildSections(ramp, n2, dur2, bd);
    expect(secs2.length).toBeGreaterThanOrEqual(3);
    expect(secs2[secs2.length - 1].end).toBe(dur2);
    // a flat curve (a timecode-polluted mix) honestly stays one section
    const flat = new Float32Array(n).fill(0.9);
    expect(buildSections(flat, n, dur, bd).length).toBe(1);
  });
});

describe('rmsCurve', () => {
  it('normalises to a maximum of 1', () => {
    const d = new Float32Array(4800);
    for (let i = 0; i < d.length; i++) d[i] = i < 2400 ? 0.25 : 1;
    const c = rmsCurve(d, 3, 1600);
    expect(c[2]).toBe(1);
    expect(c[0]).toBeCloseTo(0.25, 2);
  });
});
