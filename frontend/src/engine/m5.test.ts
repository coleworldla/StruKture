import { describe, expect, it } from 'vitest';
import { sampleKeys } from './keyframes';
import { cueProgress } from './cues';
import { parseMidiAddr } from './routing';
import { engineStatus } from './timecode';
import type { Cue } from './state';

describe('keyframes', () => {
  it('samples with smooth default, linear and stepped modes', () => {
    expect(sampleKeys([[0, 0], [4, 1]], 2)).toBe(0.5);
    expect(sampleKeys([[0, 0], [4, 1]], 1)).toBeCloseTo(0.15625, 6);          // smoothstep
    expect(sampleKeys([[0, 0], [4, 1]], 1, false)).toBe(0.25);                // linear when smooth=false
    expect(sampleKeys([[0, 0, 'stepped'], [4, 1]], 3.9)).toBe(0);
    expect(sampleKeys([[0, 0.3], [4, 1]], -1)).toBe(0.3);
    expect(sampleKeys([[0, 0.3], [4, 1]], 9)).toBe(1);
    expect(sampleKeys([], 1)).toBe(0);
  });
});

describe('cue progress', () => {
  const cues: Cue[] = [{ id: 'a', t: 10, name: 'A', dept: 'lighting', notes: '' }, { id: 'b', t: 20, name: 'B', dept: 'video', notes: '' }];
  it('loads towards the cue (100 % when the playhead reaches it) and reads DONE afterwards', () => {
    // first cue counts in from the song start: 10 s → 50 % at 5 s, full at 10 s
    expect(cueProgress(cues[0], cues, 0, 5, 60)).toMatchObject({ p: 0.5, st: 'IN 0:05 · 50%', fg: '#ffc94d' });
    expect(cueProgress(cues[0], cues, 0, 9, 60)).toMatchObject({ p: 0.9, st: 'IN 0:01 · 90%' });
    expect(cueProgress(cues[0], cues, 0, 10, 60)).toEqual({ p: 1, st: 'DONE ✓', fg: '#6ee7b7' });
    expect(cueProgress(cues[0], cues, 0, 25, 60)).toEqual({ p: 1, st: 'DONE ✓', fg: '#6ee7b7' });
    // second cue is ARMED until the first fires, then loads over the 10 s gap
    expect(cueProgress(cues[1], cues, 1, 5, 60)).toEqual({ p: 0, st: 'ARMED', fg: '#575d6d' });
    expect(cueProgress(cues[1], cues, 1, 15, 60)).toMatchObject({ p: 0.5, st: 'IN 0:05 · 50%' });
    expect(cueProgress(cues[1], cues, 1, 20, 60)).toMatchObject({ p: 1, st: 'DONE ✓' });
  });
});

describe('routing', () => {
  it('parses MIDI addresses', () => {
    expect(parseMidiAddr('MIDI CC 74 · ch 1')).toEqual({ cc: 74, ch: 0 });
    expect(parseMidiAddr('cc 200 ch 16')).toEqual({ cc: 127, ch: 15 });
    expect(parseMidiAddr('/osc/path')).toBeNull();
  });
});

describe('timecode status', () => {
  it('mirrors the prototype labels and prefers native lock state', () => {
    expect(engineStatus({ on: true, src: 'Generator', rate: '30' }, null)).toMatchObject({ status: 'RUNNING', conf: 1 });
    expect(engineStatus({ on: false, src: 'MTC', rate: '30' }, null)).toMatchObject({ status: 'OFF', conf: 0 });
    expect(engineStatus({ on: true, src: 'Pro DJ Link', rate: '30' }, null)).toMatchObject({ status: 'v0.3 · SCAN', conf: 0.5 });
    expect(engineStatus({ on: true, src: 'MTC', rate: '30' }, { inputLocked: true, sourceState: 'online', timecode: '', currentSec: 0, generatorRunning: false })).toMatchObject({ status: 'LOCKED', conf: 1 });
    expect(engineStatus({ on: true, src: 'Art-Net', rate: '25' }, { inputLocked: false, sourceState: 'freewheel', timecode: '', currentSec: 0, generatorRunning: false })).toMatchObject({ status: 'FREEWHEEL' });
  });
});
