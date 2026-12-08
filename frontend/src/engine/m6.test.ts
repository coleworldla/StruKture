import { beforeEach, describe, expect, it } from 'vitest';
import { applyMidi, DEFAULT_MIDI_CHANS, midiBind, midiName, midiUnbind, onMidi, setMidiMap, useMidi } from './midi';
import { buildMidiFile, DRUM_NOTES, midiStats } from './midiFile';
import { rtValsFromAnalysis, RT_LANES, rtGain, setRtGain } from './realtime';
import { stemDefs, STEM_NAMES } from './stems';
import { lastEventText, nextInBars, phraseNumber, songMeta } from './perform';
import { midiInspect } from './drawMidi';
import { E } from './state';
import { useTransport } from './clock';
import { useApp } from '@/store/app';
import type { Analysis } from './analysis';

/** Minimal analysis: 10 s at 120 BPM, 30 fps curves, two hits per drum lane, two bass notes, two sections. */
function fakeAnalysis(): Analysis {
  const n = 300;
  const C = {} as Analysis['C'];
  for (const k of ['full', 'low', 'bass', 'mid', 'high', 'pitch', 'energy', 'brightness', 'vocal', 'density'] as const) {
    C[k] = new Float32Array(n).map((_, i) => ((i % 30) / 30) * (k === 'high' ? 0.5 : 1));
  }
  const ev = (t: number) => ({ t, dur: 0.2, intensity: 0.8, curve: Array.from({ length: 8 }, (_, i) => [i / 7, 1 - i / 7] as [number, number]) });
  const events = { KICK: [ev(0.5), ev(4.5)], SNARE: [ev(1), ev(5)], HAT: [ev(1.5), ev(5.5)] };
  const allEvents = ([['KICK', events.KICK], ['SNARE', events.SNARE], ['HAT', events.HAT]] as const)
    .flatMap(([kind, list]) => list.map((e) => ({ ...e, kind })))
    .sort((a, b) => a.t - b.t);
  const beats = Array.from({ length: 20 }, (_, i) => i * 0.5);
  return {
    dur: 10, sr: 44100, C, pitchData: new Float32Array(0), wpk: new Float32Array(0), flux: new Float32Array(n).fill(0.5),
    bpm: 120, beatDur: 0.5, beats, downbeats: beats.filter((_, i) => i % 4 === 0), events, allEvents,
    sections: [{ start: 0, end: 4, e: 0.3, name: 'INTRO', color: '#7dd8ff' }, { start: 4, end: 10, e: 0.8, name: 'DROP', color: '#ff4d8f' }],
    bassNotes: [{ midi: 40, t: 0.5, dur: 0.4, vel: 96, conf: 0.8 }, { midi: 45, t: 2.5, dur: 0.4, vel: 80, conf: 0.6 }],
    totalBeats: 20,
  } as Analysis;
}

beforeEach(() => {
  E.A = fakeAnalysis();
  useTransport.setState({ playing: false });
  useApp.setState({ midiLearn: null, blendAmt: 0.5, selLane: 'ENERGY' });
  setMidiMap({});
});

describe('MIDI learn', () => {
  it('learns a CC on the pending target, then drives it', () => {
    useApp.getState().setMidiLearn('blend');
    onMidi({ data: Uint8Array.from([0xb0 | 3, 74, 127]) });
    expect(useApp.getState().midiLearn).toBeNull();
    expect(midiBind('blend')).toBe('CC74·4');
    onMidi({ data: Uint8Array.from([0xb0 | 3, 74, 0]) });
    expect(useApp.getState().blendAmt).toBe(0);
    onMidi({ data: Uint8Array.from([0xb0 | 3, 74, 127]) });
    expect(useApp.getState().blendAmt).toBe(1);
    expect(midiUnbind('blend')).toBe(true);
    expect(midiBind('blend')).toBe('');
  });
  it('learns notes, ignores note-off and other channels, names targets', () => {
    useApp.getState().setMidiLearn('lane:0');
    onMidi({ data: Uint8Array.from([0x90 | 9, 36, 0]) });   // velocity 0 = note off → ignored
    expect(useApp.getState().midiLearn).toBe('lane:0');
    onMidi({ data: Uint8Array.from([0x90 | 9, 36, 100]) });
    expect(midiBind('lane:0')).toBe('N36·10');
    expect(midiName('lane:0')).toMatch(/^Lane · Drums/);
    expect(midiName('edY')).toBe('Editor point · value');
  });
  it('applyMidi drives tempo and bezier handles', () => {
    applyMidi('tempo', 1, false);
    expect(useTransport.getState().rateV).toBe(150);
    applyMidi('tempo', 0, false);
    expect(useTransport.getState().rateV).toBe(50);
    applyMidi('bez1', 0.25, false);
    expect(E.laneCfg.ENERGY.bez[1]).toBe(0.25);
  });
  it('default channel map and stats', () => {
    expect(useMidi.getState().chans.map((c) => c.ch)).toEqual([2, 10, 11, 12]);
    expect(DEFAULT_MIDI_CHANS()).toHaveLength(4);
    expect(midiStats(E.A)).toBe('2K · 2S · 2H · 2 bass');
  });
});

describe('Standard MIDI File', () => {
  it('writes a format-1 file with a tempo track and four stream tracks on the mapped channels', () => {
    const bytes = buildMidiFile(E.A!, DEFAULT_MIDI_CHANS(), 'test');
    expect(String.fromCharCode(...bytes.subarray(0, 4))).toBe('MThd');
    expect(bytes[9]).toBe(1);                        // format 1
    expect((bytes[10] << 8) | bytes[11]).toBe(5);    // tempo + BASS + KICK + SNARE + HAT
    const text = Array.from(bytes).map((b) => String.fromCharCode(b)).join('');
    expect(text.split('MTrk').length - 1).toBe(5);
    // a kick note-on on channel 10 (0x99) with C1
    let found = false;
    for (let i = 0; i < bytes.length - 2; i++) if (bytes[i] === 0x99 && bytes[i + 1] === DRUM_NOTES.KICK && bytes[i + 2] > 0) found = true;
    expect(found).toBe(true);
    // a bass note-on on channel 2 (0x91) with E2 = 40
    let bass = false;
    for (let i = 0; i < bytes.length - 2; i++) if (bytes[i] === 0x91 && bytes[i + 1] === 40 && bytes[i + 2] === 96) bass = true;
    expect(bass).toBe(true);
  });
});

describe('realtime lanes', () => {
  it('mirror the analysis only while playing, with per-lane gain clamped', () => {
    expect(rtValsFromAnalysis(15, false).energy).toBe(0);
    const v = rtValsFromAnalysis(15, true);
    expect(v.energy).toBeCloseTo(0.5, 5);
    expect(v.drumsLikelihood).toBeCloseTo(Math.min(1, 0.5 * 0.7 + 0.5 * 0.4), 5);
    expect(v.onset).toBe(0.5);
    expect(RT_LANES).toHaveLength(11);
    setRtGain('energy', 9);
    expect(rtGain('energy')).toBe(4);
    setRtGain('energy', 1);
  });
});

describe('stems', () => {
  it('derives the five prototype cards with their sub-strips', () => {
    const defs = stemDefs(E.A);
    expect(defs.map((d) => d.name)).toEqual([...STEM_NAMES]);
    expect(defs[0].subs.map((s) => s.name)).toEqual(['Kick', 'Snare', 'Hats', 'Density']);
    expect(defs[1].subs[0].notes).toHaveLength(2);
    const instr = defs[4].subs[0].curve!;
    expect(instr[15]).toBeCloseTo(Math.max(0, 0.5 - 0.5 * 0.45), 5);
    expect(stemDefs(E.A)).toBe(defs); // cached per analysis
  });
});

describe('perform', () => {
  it('computes bars to next section, phrase number, last event and song meta', () => {
    const A = E.A!;
    expect(nextInBars(A, 0, 1)).toBe('2');
    expect(nextInBars(A, 1, 5)).toBe('—');
    expect(phraseNumber(A, 0)).toBe(1);
    expect(phraseNumber(A, 16.5)).toBe(2);
    expect(lastEventText(A, 0.4)).toBeNull();
    expect(lastEventText(A, 1.2)).toBe('SNARE · 0:01.00 · i=0.80');
    expect(songMeta(A, true)).toBe('WAV · 0:10 · 120 BPM');
    expect(songMeta(A, false)).toBe('analyzing…');
  });
});

describe('MIDI inspector', () => {
  it('describes bass notes and drum hits by selection id', () => {
    const b = midiInspect('b-0')!;
    expect(b.name).toBe('E2');
    expect(b.meta).toMatch(/^BASS · vel 96/);
    expect(b.curves[0]).toHaveLength(8);
    const d = midiInspect('d2-1')!;
    expect(d.name).toBe('KICK');
    expect(d.payload[0].name).toBe('TRANSIENT');
    expect(midiInspect('nope')).toBeNull();
  });
});
