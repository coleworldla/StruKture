import { beforeEach, describe, expect, it } from 'vitest';
import type { Analysis } from './analysis';
import { E, allSongData, setActiveSong, songDataFor } from './state';
import { useApp } from '@/store/app';
import { applyTempoMap, secondsToBeat } from './tempoMap';
import { behaviorKeys, DEFAULT_BEHAVIOR, DEFAULT_DRUMS, drumKeys } from './generator';
import { sampleKeys } from './keyframes';
import { routeVal } from './routing';
import { phraseNumber } from './perform';

beforeEach(() => {
  allSongData().clear();
  useApp.setState({ songs: [], activeSong: 0, selLane: 'KICK', blendLane: 'none' });
  const index = useApp.getState().addSong({ name: 'Anchored effects', dur: 50, bpm: 120, nEv: 0, source: '' });
  const song = useApp.getState().songs[index];
  const curve = new Float32Array(1500).fill(1);
  const A: Analysis = {
    dur: 50, sr: 44100, bpm: 120, beatDur: 0.5, totalBeats: 100,
    beats: Array.from({ length: 100 }, (_, i) => i * 0.5), downbeats: [],
    C: { full: curve, low: curve, bass: curve, mid: curve, high: curve, pitch: curve, energy: curve, brightness: curve, vocal: curve, density: curve },
    pitchData: curve, wpk: curve, flux: curve,
    events: { KICK: [{ t: 12.6, dur: 0.1, intensity: 1, curve: [] }], SNARE: [], HAT: [] }, allEvents: [],
    sections: [{ start: 0, end: 50, name: 'Song', e: 1, color: '#fff' }], bassNotes: [],
  };
  songDataFor(song.id).analysis = A;
  setActiveSong(song.id);
  applyTempoMap(A, [{ start: 0, bpm: 120, anchor: 0.2 }, { start: 10, bpm: 60, anchor: 10.3 }]);
});

describe('tempo anchors across effects and performance', () => {
  it('bakes beat-pulse peaks at the new grid anchor after a tempo change', () => {
    const keys = behaviorKeys(E.A!, { ...DEFAULT_BEHAVIOR(), lane: 'KICK', behavior: 'Beat Pulse', easing: 'linear' }, { from: 19, to: 24 });
    // The second range's beat 1 is 10.3 s, followed by 11.3 s at 60 BPM.
    expect(sampleKeys(keys, secondsToBeat(E.A!, 10.3), false)).toBeCloseTo(0.9, 1);
    expect(sampleKeys(keys, secondsToBeat(E.A!, 11.3), false)).toBeCloseTo(0.9, 1);
    expect(sampleKeys(keys, secondsToBeat(E.A!, 11), false)).toBeLessThan(0.3);
  });

  it('keeps detected drum envelopes and authored note routes on their audio times', () => {
    const keys = drumKeys(E.A!, { ...DEFAULT_DRUMS(), hold: 0, release: 1 }, { from: 20, to: 25 });
    expect(sampleKeys(keys, secondsToBeat(E.A!, 12.6), false)).toBeCloseTo(1, 2);
    expect(sampleKeys(keys, secondsToBeat(E.A!, 13.1), false)).toBeCloseTo(0.5, 2);
    E.notes = [{ id: 'timed-note', lane: 0, start: secondsToBeat(E.A!, 12.6), dur: 1, label: 'Hit', velocity: 1, curve: 'hold', kf: [[0, 1], [1, 1]] }];
    expect(routeVal('sn:0', 12.59, 378)).toBe(0);
    expect(routeVal('sn:0', 12.6, 378)).toBe(1);
    expect(routeVal('sn:0', 13.6, 408)).toBe(0);
  });

  it('counts phrases from the local beat 1 reference after a marker', () => {
    expect(phraseNumber(E.A!, 10.3)).toBe(1);
    expect(phraseNumber(E.A!, 42.29)).toBe(1);
    expect(phraseNumber(E.A!, 42.3)).toBe(2);
  });
});
