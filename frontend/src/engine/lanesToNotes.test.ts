import { describe, expect, it } from 'vitest';
import { captureToNotes, envelopeKf, estimateCaptureOffsets, estimateOffsetSec, fitDur, laneTitle, levelSegments, mergeHits, splitLongSegments, TO_NOTES_DEFAULTS, type CapEvent, type CapLane } from './lanesToNotes';
import type { SigNote, SnLane } from './state';

const A = { beatDur: 0.5, totalBeats: 64 };   // 120 BPM, 32 s
const LANES: CapLane[] = [
  { key: 'kick.onset', name: 'kick hit', color: '#f00', kind: 'hit' },
  { key: 'bass.energy', name: 'bass', color: '#f80', kind: 'level' },
  { key: 'vocals.pitch', name: 'vocals pitch', color: '#fc0', kind: 'level' },
  { key: 'beat', name: 'beat', color: '#0f0', kind: 'pulse' },
  { key: 'is_music', name: 'is music', color: '#888', kind: 'level' },
];
let ids = 0;
const nextId = () => `t${++ids}`;

describe('offset estimate', () => {
  it('finds the median delay between hits and reference onsets', () => {
    const refs = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
    const hits = refs.map((r, i) => r + 0.05 + (i % 2 ? 0.004 : -0.004));
    const est = estimateOffsetSec(hits, refs);
    expect(est.ok).toBe(true);
    expect(est.pairs).toBe(10);
    expect(Math.abs(est.offsetSec - 0.05)).toBeLessThan(0.006);
  });
  it('refuses with too few close pairs', () => {
    expect(estimateOffsetSec([1.05, 2.05, 3.05], [1, 2, 3])).toEqual({ offsetSec: 0, pairs: 3, ok: false });
    expect(estimateOffsetSec([1.5, 2.5], [1, 2, 3, 4, 5, 6, 7, 8, 9]).ok).toBe(false);
    expect(estimateOffsetSec([], [1]).ok).toBe(false);
  });
  it('measures each hit lane on its own (the kick detector can lag while the snare is on time)', () => {
    const refs = { KICK: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10], SNARE: [1.5, 2.5, 3.5, 4.5, 5.5, 6.5, 7.5, 8.5, 9.5, 10.5], HAT: [1.25, 1.75, 2.25] };
    const events: CapEvent[] = [
      ...refs.KICK.map((t) => ({ t: t + 0.1, key: 'kick.onset', v: 0.9 })),           // 100 ms late
      ...refs.SNARE.map((t) => ({ t: t + 0.004, key: 'snare.onset', v: 0.7 })),       // on time
      ...refs.HAT.map((t) => ({ t: t + 0.01, key: 'hihat.onset', v: 0.5 })),          // 3 pairs: not enough
    ];
    const est = estimateCaptureOffsets(events, refs);
    expect(est.laneOffsets).toEqual({ 'kick.onset': 0.1, 'snare.onset': 0.004 });
    expect(est.measured.map((m) => [m.lane, m.pairs])).toEqual([['kick.onset', 10], ['snare.onset', 10]]);
    expect(est.short).toEqual({ lane: 'hihat.onset', pairs: 3 });
    // nothing lines up: no offsets, the closest lane named
    expect(estimateCaptureOffsets([{ t: 50, key: 'kick.onset', v: 1 }], refs)).toEqual({ laneOffsets: {}, measured: [], short: { lane: 'kick.onset', pairs: 0 } });
  });
});

describe('fitting and splitting', () => {
  it('shortens a note to the gap before the next one, floored to an eighth', () => {
    expect(fitDur(0.5, 1)).toBe(0.5);
    expect(fitDur(0.5, 0.5)).toBe(0.5);
    expect(fitDur(0.5, 0.3)).toBe(0.25);      // floor to 1/16
    expect(fitDur(0.5, 0.05)).toBe(0.125);
    expect(fitDur(0.5, Infinity)).toBe(0.5);
  });
  it('cuts a long level stretch at its deepest dips', () => {
    const samples: { t: number; v: number }[] = [];
    for (let i = 0; i <= 500; i++) { const t = Math.round(i * 4) / 100; samples.push({ t, v: t === 7 || t === 14 ? 0.25 : 0.6 }); }   // 0..20 s, dips that stay above the release
    const one = levelSegments(samples, 0.2, 0.12, 0.15);
    expect(one.length).toBe(1);
    const pieces = splitLongSegments(one, 8);
    expect(pieces.map((p) => [p.start, p.end])).toEqual([[0, 7], [7, 14], [14, 20]]);
    expect(pieces.every((p) => p.env.length > 2 && p.peak === 0.6)).toBe(true);
    expect(splitLongSegments(one, 0)).toBe(one);
  });
});

describe('segments and hits', () => {
  it('merges hits of one lane inside the gap, keeping the strongest', () => {
    const merged = mergeHits([{ t: 1, v: 0.5 }, { t: 1.02, v: 0.9 }, { t: 1.2, v: 0.4 }], 0.06);
    expect(merged).toEqual([{ t: 1.02, v: 0.9 }, { t: 1.2, v: 0.4 }]);
  });
  it('opens a level stretch at the threshold, closes below the release, drops short ones', () => {
    const samples = [];
    for (let i = 0; i <= 100; i++) {
      const t = i * 0.04;
      const v = t >= 1 && t < 2 ? 0.6 : t >= 2 && t < 2.3 ? 0.15 : t >= 3 && t < 3.08 ? 0.9 : 0.02;   // long, tail inside hysteresis, then a blip
      samples.push({ t, v });
    }
    const segs = levelSegments(samples, 0.2, 0.12, 0.15);
    expect(segs.length).toBe(1);
    expect(segs[0].start).toBeCloseTo(1.0, 5);
    expect(segs[0].end).toBeCloseTo(2.32, 5);   // the 0.15 tail stays above the release; the stretch closes on the first sample below it
    expect(segs[0].peak).toBe(0.6);
  });
  it('bakes an envelope with at most 12 points, normalised to the peak', () => {
    const env: [number, number][] = [];
    for (let i = 0; i <= 50; i++) env.push([i * 0.02, 0.2 + 0.6 * Math.sin((i / 50) * Math.PI)]);
    const kf = envelopeKf({ start: 0, end: 1, peak: 0.8, peakT: 0.5, env });
    expect(kf.length).toBe(12);
    expect(kf[0][0]).toBe(0);
    expect(kf[kf.length - 1][0]).toBe(1);
    expect(Math.max(...kf.map((p) => p[1]))).toBe(1);
    expect(kf[0][1]).toBeCloseTo(0.25, 2);
  });
});

describe('captureToNotes', () => {
  const events: CapEvent[] = [];
  // kicks on beats 2, 3, 4 (1.0 s, 1.5 s, 2.0 s) reported 50 ms late, plus a double trigger and a weak one
  for (const [t, v] of [[1.05, 0.9], [1.53, 0.7], [1.55, 0.3], [2.05, 0.8], [2.6, 0.02]] as [number, number][]) events.push({ t, key: 'kick.onset', v });
  // bass energy present from 4.05 s to 6.05 s (beats 8..12), sampled at 25 Hz
  for (let t = 3.0; t <= 7.0; t += 0.04) events.push({ t: Math.round(t * 1000) / 1000, key: 'bass.energy', v: t >= 4.05 && t < 6.05 ? 0.5 + 0.3 * Math.sin(((t - 4.05) / 2) * Math.PI) : 0.03 });
  // vocal pitch phrase, low values (pitch silence maps to 0)
  for (let t = 8.05; t < 9.05; t += 0.04) events.push({ t: Math.round(t * 1000) / 1000, key: 'vocals.pitch', v: 0.08 });
  events.push({ t: 1.05, key: 'beat', v: 1 }, { t: 1.55, key: 'beat', v: 1 });
  events.push({ t: 0.5, key: 'is_music', v: 1 });

  it('makes hit, level and (optionally) pulse notes on their own lanes, offset-corrected', () => {
    const existing: { notes: SigNote[]; lanes: SnLane[] } = {
      notes: [
        { id: 'hand', lane: 0, start: 10, dur: 1, label: 'mine', velocity: 0.5, curve: 'pluck' },
        { id: 'oldauto', lane: 1, start: 20, dur: 1, label: 'old', velocity: 0.5, curve: 'hit', auto: true },
      ],
      lanes: [{ name: 'Lane 1', color: '#111' }, { name: 'AS·KICK HIT', color: '#f00' }],
    };
    const res = captureToNotes(events, LANES, A, existing, { offsetSec: 0.05 }, nextId);
    expect(res.lanes.map((l) => l.name)).toEqual(['Lane 1', 'AS·KICK HIT', 'AS·BASS', 'AS·VOCALS PITCH']);
    expect(res.lanesAdded).toBe(2);
    // hand note kept, the previous auto note on the kick lane replaced
    expect(res.notes.some((n) => n.id === 'hand')).toBe(true);
    expect(res.notes.some((n) => n.id === 'oldauto')).toBe(false);
    const kicks = res.notes.filter((n) => n.lane === 1).sort((a, b) => a.start - b.start);
    expect(kicks.length).toBe(3);                         // the double trigger merged, the weak one dropped
    expect(kicks.map((n) => n.start)).toEqual([2, 2.96, 4]); // beats after the 50 ms offset; the merged pair keeps the stronger hit's time
    expect(kicks[0].velocity).toBe(0.9);
    expect(kicks.every((n) => n.curve === 'hit' && n.dur === 0.5 && n.auto)).toBe(true);
    const bass = res.notes.filter((n) => n.lane === 2);
    expect(bass.length).toBe(1);
    expect(bass[0].start).toBeCloseTo(8, 0);   // the 25 Hz sampling puts the first sample a few tens of ms in
    expect(bass[0].dur).toBe(4);
    expect(bass[0].velocity).toBeCloseTo(0.8, 1);
    expect(bass[0].kf && bass[0].kf.length).toBe(12);
    expect(['ramp', 'hold', 'slow', 'pluck', 'hit']).toContain(bass[0].curve);
    const pitch = res.notes.filter((n) => n.lane === 3);
    expect(pitch.length).toBe(1);                          // the 0.05 pitch threshold lets the quiet phrase through
    expect(res.notes.some((n) => n.label.startsWith('beat'))).toBe(false);   // pulses off by default
    expect(res.notes.some((n) => n.label.startsWith('is music'))).toBe(false);
    expect(res.made).toBe(5);
    expect(res.perLane).toEqual({ 'AS·KICK HIT': 3, 'AS·BASS': 1, 'AS·VOCALS PITCH': 1 });
  });

  it('adds pulse lanes when asked and never overlaps notes on a lane', () => {
    const res = captureToNotes(events, LANES, A, { notes: [], lanes: [] }, { offsetSec: 0.05, includePulses: true }, nextId);
    const beats = res.notes.filter((n) => n.label.startsWith('beat'));
    expect(beats.length).toBe(2);
    expect(beats.every((n) => n.dur === 0.25 && n.velocity === 1 && n.curve === 'pulse')).toBe(true);
    for (const lane of new Set(res.notes.map((n) => n.lane))) {
      const on = res.notes.filter((n) => n.lane === lane).sort((a, b) => a.start - b.start);
      for (let i = 1; i < on.length; i++) expect(on[i].start + 1e-9).toBeGreaterThanOrEqual(on[i - 1].start + on[i - 1].dur);
    }
  });

  it('applies a lane\'s own offset and leaves the other lanes where they were heard', () => {
    const lanes: CapLane[] = [...LANES, { key: 'snare.onset', name: 'snare hit', color: '#0f0', kind: 'hit' }];
    const evs: CapEvent[] = [];
    for (let b = 2; b < 10; b += 2) evs.push({ t: b * 0.5 + 0.1, key: 'kick.onset', v: 0.9 });      // kicks reported 100 ms late
    for (let b = 3; b < 10; b += 2) evs.push({ t: b * 0.5, key: 'snare.onset', v: 0.8 });           // snares on time
    const res = captureToNotes(evs, lanes, A, { notes: [], lanes: [] }, { offsetSec: 0, laneOffsets: { 'kick.onset': 0.1 } }, nextId);
    const kick = res.notes.filter((n) => n.label.startsWith('kick')).map((n) => n.start);
    const snare = res.notes.filter((n) => n.label.startsWith('snare')).map((n) => n.start);
    expect(kick).toEqual([2, 4, 6, 8]);
    expect(snare).toEqual([3, 5, 7, 9]);
  });

  it('keeps dense hits by shortening them instead of dropping them for lack of room', () => {
    const dense: CapEvent[] = [];
    for (let i = 0; i < 16; i++) dense.push({ t: 1 + i * 0.125, key: 'kick.onset', v: 0.8 });   // sixteenths at 120 BPM
    const res = captureToNotes(dense, LANES, A, { notes: [], lanes: [] }, { offsetSec: 0 }, nextId);
    expect(res.made).toBe(16);
    expect(res.skipped).toBe(0);
    const on = res.notes.sort((a, b) => a.start - b.start);
    expect(on.slice(0, -1).every((n) => n.dur === 0.25)).toBe(true);   // each ends where the next begins
    expect(on[on.length - 1].dur).toBe(0.5);                            // the last one has room for its full length
    for (let i = 1; i < on.length; i++) expect(on[i].start + 1e-9).toBeGreaterThanOrEqual(on[i - 1].start + on[i - 1].dur);
  });

  it('leaves pan and spread out and clears the notes an earlier conversion made from them', () => {
    const lanes: CapLane[] = [...LANES, { key: 'vocals.pan', name: 'vocals pan', color: '#0ff', kind: 'level' }, { key: 'snare.spread', name: 'snare spread', color: '#f0f', kind: 'level' }];
    const evs: CapEvent[] = [];
    for (let t = 1; t < 5; t += 0.04) evs.push({ t, key: 'vocals.pan', v: 0.5 }, { t, key: 'snare.spread', v: 0.6 }, { t, key: 'bass.energy', v: 0.7 });
    const existing = { notes: [{ id: 'oldpan', lane: 0, start: 2, dur: 4, label: 'vocals pan 1', velocity: 0.5, curve: 'hold', auto: true } as SigNote], lanes: [{ name: 'AS·VOCALS PAN', color: '#0ff' }] };
    const res = captureToNotes(evs, lanes, A, existing, { offsetSec: 0 }, nextId);
    expect(res.lanes.map((l) => l.name)).toEqual(['AS·VOCALS PAN', 'AS·BASS']);   // no SPREAD lane made, the PAN lane kept but emptied
    expect(res.notes.some((n) => n.lane === 0)).toBe(false);
    expect(res.perLane).toEqual({ 'AS·BASS': 1 });
    // opting the streams back in converts them
    const back = captureToNotes(evs, lanes, A, { notes: [], lanes: [] }, { offsetSec: 0, skipStreams: [] }, nextId);
    expect(Object.keys(back.perLane).sort()).toEqual(['AS·BASS', 'AS·SNARE SPREAD', 'AS·VOCALS PAN']);
  });

  it('turns a level stretch longer than maxSegmentBeats into consecutive phrase notes', () => {
    const evs: CapEvent[] = [];
    for (let i = 0; i <= 500; i++) { const t = Math.round(i * 4) / 100; evs.push({ t, key: 'bass.energy', v: t === 7 || t === 14 ? 0.25 : 0.6 }); }   // 20 s = 40 beats
    const res = captureToNotes(evs, LANES, A, { notes: [], lanes: [] }, { offsetSec: 0 }, nextId);
    const bass = res.notes.sort((a, b) => a.start - b.start);
    expect(bass.map((n) => [n.start, n.dur])).toEqual([[0, 14], [14, 14], [28, 12]]);
    expect(bass.every((n) => n.kf && n.kf.length === 12)).toBe(true);
    expect(res.skipped).toBe(0);
  });

  it('respects the tempo map when converting times to beats', () => {
    const mapped = { beatDur: 0.5, totalBeats: 64, tempoMap: [{ start: 0, bpm: 60 }, { start: 4, bpm: 120 }] };
    const res = captureToNotes([{ t: 2, key: 'kick.onset', v: 0.8 }, { t: 6, key: 'kick.onset', v: 0.8 }], LANES, mapped, { notes: [], lanes: [] }, { offsetSec: 0 }, nextId);
    expect(res.notes.map((n) => n.start)).toEqual([2, 8]);   // 2 s at 60 BPM = beat 2; 4 s + 2 s at 120 BPM = beat 4 + 4
  });

  it('keeps the defaults documented', () => {
    expect(TO_NOTES_DEFAULTS.includePulses).toBe(false);
    expect(TO_NOTES_DEFAULTS.skipKeys).toContain('is_music');
    expect(TO_NOTES_DEFAULTS.skipStreams).toEqual(['pan', 'spread']);
    expect(TO_NOTES_DEFAULTS.maxSegmentBeats).toBe(16);
    expect(laneTitle('AS·', 'kick hit')).toBe('AS·KICK HIT');
  });
});
