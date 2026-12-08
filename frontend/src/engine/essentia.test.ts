import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  ESS_FEATURES, curveAt, essFormat, essLive, essNorm, essRouteSources, essSourceKey, essSourceName, essSourceSlug, essSourceVal, ingestLive,
  liveValue, parseEssSource, resetEssentiaForTest, setEssSongForTest, songFromFile, songValue, useEssentia, type EssFrame, type EssSongFile,
} from './essentia';
import { ESSENTIA_DEFAULTS, essentiaNativeSettings, normalizeEssentia } from '@/settings/essentiaConfig';
import { useSettings } from '@/settings/settings';
import { E } from './state';
import { routeSources, routeVal, routingStreaming, sourceSlug } from './routing';

const frame = (p: Partial<EssFrame> = {}): EssFrame => ({
  t: 1, centroid: 1000, rolloff: 4000, flux: 0.5, hfc: 10, complexity: 12, flatness: 0.04,
  mfcc: [], mel: [], contrast: [], pitch: 440, pitchConfidence: 0.9, note: 9,
  chroma: [0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0], key: 0, scale: 0, keyStrength: 0.7, dissonance: 0.2, inharmonicity: 0.1,
  onsetStrength: 2, bpm: 120, beatPhase: 0.25, beatConfidence: 0.8,
  rms: 0.1, zcr: 0.05, momentary: -12, shortTerm: -14, integrated: -15, range: 4, spectrum: [], ...p,
});

const file = (p: Partial<EssSongFile> = {}): EssSongFile => ({
  format: 'strukture-essentia', version: 1, essentia: '2.1-beta6-dev', tag: 'abc', settings: { onsetMethod: 'hfc', keyProfile: 'bgate' },
  source: { path: 'C:/song.wav', channel: 'stereo', sampleRate: 44100, duration: 10 },
  bpm: 120, bpmConfidence: 0.9, beats: [0.5, 1.0, 1.5, 2.0], onsets: [0.5, 1.25], key: 'A', scale: 'minor', keyStrength: 0.6,
  loudness: { integrated: -9, range: 6, peak: 0.9 },
  curves: {
    fps: 10,
    names: ['centroid', 'flux', 'pitch', 'pitchConfidence', 'momentary'],
    values: [
      Array.from({ length: 100 }, (_, i) => 100 + i * 10),   // 100 Hz .. 1090 Hz
      Array.from({ length: 100 }, (_, i) => (i === 50 ? 10 : 1)),
      Array.from({ length: 100 }, () => 440),
      Array.from({ length: 100 }, () => 0.9),
      Array.from({ length: 100 }, () => -30),
    ],
  },
  ...p,
});

beforeEach(() => {
  resetEssentiaForTest();
  useSettings.setState((s) => ({ set: { ...s.set, essentia: { ...ESSENTIA_DEFAULTS } } }));
  E.songId = null;
});
afterEach(() => { resetEssentiaForTest(); E.songId = null; });

describe('ESSENTIA settings', () => {
  it('fills a project without them and keeps values in range', () => {
    expect(normalizeEssentia(undefined)).toEqual(ESSENTIA_DEFAULTS);
    const c = normalizeEssentia({ listen: true, onsetMethod: 'complex', onsetSensitivity: 3, bpmMin: 120, bpmMax: 125, keyProfile: 'edma', keySeconds: 0, smoothMs: -5 });
    expect(c).toMatchObject({ listen: true, onsetMethod: 'complex', onsetSensitivity: 1, bpmMin: 120, bpmMax: 140, keyProfile: 'edma', keySeconds: 2, smoothMs: 0 });
    expect(normalizeEssentia({ onsetMethod: 'nonsense', keyProfile: 'nope' })).toMatchObject({ onsetMethod: 'hfc', keyProfile: 'bgate' });
    expect(essentiaNativeSettings(c)).toEqual({ onsetMethod: 'complex', onsetSensitivity: 1, bpmMin: 120, bpmMax: 140, keyProfile: 'edma', keySeconds: 2 });
  });
});

describe('ESSENTIA scales', () => {
  it('maps each feature to 0–1 the way ROUTING reads it', () => {
    expect(essNorm('centroid', 100)).toBe(0);
    expect(essNorm('centroid', 8000)).toBe(1);
    expect(essNorm('centroid', Math.sqrt(100 * 8000))).toBeCloseTo(0.5, 5);   // log scale: the geometric middle is half
    expect(essNorm('pitch', 0)).toBe(0);
    expect(essNorm('rms', 1)).toBe(1);
    expect(essNorm('rms', 0.001)).toBe(0);                                       // −60 dBFS
    expect(essNorm('momentary', -30)).toBeCloseTo(0.5, 5);
    expect(essNorm('integrated', -144)).toBe(0);
    expect(essNorm('key', 11)).toBe(1);
    expect(essNorm('key', -1)).toBe(0);
    expect(essNorm('scale', 1)).toBe(1);
    expect(essNorm('bpm', 130)).toBeCloseTo(0.5, 5);
    expect(essNorm('flux', 0.5, 2)).toBe(0.25);                                   // auto: against its own peak
    expect(essNorm('flux', 3, 0)).toBe(0);
    expect(essNorm('dissonance', 0.3)).toBe(0.3);
    expect(essNorm('chroma4', 0.6)).toBe(0.6);
    expect(essNorm('centroid', NaN)).toBe(0);
  });

  it('reads out raw values with their units', () => {
    expect(essFormat('centroid', 1500)).toBe('1.50 kHz');
    expect(essFormat('pitch', 440)).toBe('440 Hz');
    expect(essFormat('key', 9)).toBe('A');
    expect(essFormat('scale', 1)).toBe('minor');
    expect(essFormat('momentary', -80)).toBe('−∞');
    expect(essFormat('rms', 0.5)).toBe('-6.0 dB');
  });
});

describe('ESS· sources', () => {
  it('lists every feature for ROUTING, grouped, with names and slugs of their own', () => {
    const src = essRouteSources();
    expect(src).toHaveLength(ESS_FEATURES.length);
    expect(src.find((s) => s.v === 'ess:centroid')).toMatchObject({ name: 'ESS·CENTROID', group: 'essentia spectral' });
    expect(src.find((s) => s.v === 'ess:chroma1')).toMatchObject({ name: 'ESS·CHROMA C#', group: 'essentia tonal' });
    expect(routeSources().some((s) => s.v === 'ess:onset' && s.name === 'ESS·ONSET')).toBe(true);
    expect(essSourceSlug('ess:onsetStrength')).toBe('ess_onset_strength');
    expect(essSourceSlug('ess:chroma1')).toBe('ess_chroma_cs');
    expect(sourceSlug('ess:shortTerm', 'ESS·SHORT-TERM')).toBe('ess_short_term');
    expect(parseEssSource(essSourceKey('bpm'))).toBe('bpm');
    expect(parseEssSource('ess:nonsense')).toBeNull();
    expect(essSourceName('beatPhase')).toBe('ESS·BEAT PHASE');
    const slugs = new Set(src.map((s) => essSourceSlug(s.v)));
    expect(slugs.size).toBe(src.length);
  });
});

describe('ESSENTIA LIVE', () => {
  it('pulses ONSET and BEAT when the native counters move, never twice for one', () => {
    useEssentia.setState({ hearing: true });
    ingestLive({ generation: 1, onsets: 5, beats: 3, frame: frame() }, 1000);
    expect(liveValue('onset', 1000)).toBe(0);                                     // the counts a stream starts with are not onsets
    ingestLive({ generation: 1, onsets: 7, beats: 3, frame: frame() }, 1020);
    expect(liveValue('onset', 1020)).toBe(1);
    expect(liveValue('onset', 1095)).toBeCloseTo(0.5, 5);
    expect(liveValue('onset', 1200)).toBe(0);
    ingestLive({ generation: 1, onsets: 7, beats: 4, frame: frame() }, 1300);
    expect(liveValue('beat', 1300)).toBe(1);
    expect(liveValue('beat', 1450)).toBe(0);
    ingestLive({ generation: 2, onsets: 0, beats: 0, frame: frame() }, 1400);   // a new stream: counters start over, no pulse
    expect(liveValue('onset', 1400)).toBe(0);
  });

  it('runs the beat phase on between frames at the frame\'s tempo', () => {
    ingestLive({ generation: 1, frame: frame({ bpm: 120, beatPhase: 0.25 }) }, 2000);
    expect(liveValue('beatPhase', 2000)).toBeCloseTo(0.25, 5);
    expect(liveValue('beatPhase', 2250)).toBeCloseTo(0.75, 5);                    // half a beat at 120 BPM
    expect(liveValue('beatPhase', 2500)).toBeCloseTo(0.25, 5);                    // wrapped
  });

  it('scales the auto features to their own recent peak, which fades', () => {
    ingestLive({ generation: 1, frame: frame({ flux: 4 }) }, 0);
    ingestLive({ generation: 1, frame: frame({ flux: 1 }) }, 10);
    expect(liveValue('flux', 10)).toBeCloseTo(0.25, 2);
    // ten seconds later the peak has faded to 4/e
    ingestLive({ generation: 1, frame: frame({ flux: 1 }) }, 10010);
    expect(liveValue('flux', 10010)).toBeCloseTo(1 / (4 / Math.E), 2);
  });

  it('is live only while frames are fresh and the capture is heard', () => {
    ingestLive({ generation: 1, frame: frame() }, 5000);
    expect(essLive(5100)).toBe(false);                                            // not heard
    useEssentia.setState({ hearing: true });
    expect(essLive(5100)).toBe(true);
    expect(essLive(5600)).toBe(false);                                            // stale
    expect(routingStreaming(false)).toBe(essLive());
  });
});

describe('ESSENTIA SONG', () => {
  it('reads the curves at the playhead, the onsets and beats as pulses and the beat phase between beats', () => {
    const s = songFromFile(file());
    expect(curveAt(s, 'centroid', 0.1)).toBe(100);                                // frame 0 ends at 0.1 s
    expect(curveAt(s, 'centroid', 0.25)).toBeCloseTo(115, 5);                      // halfway between frames 1 and 2
    expect(curveAt(s, 'centroid', 99)).toBe(1090);
    expect(curveAt(s, 'rolloff', 1)).toBeNaN();                                     // a curve the file does not carry
    expect(songValue(s, 'rolloff', 1)).toBe(0);
    expect(songValue(s, 'onset', 0.5)).toBe(1);
    expect(songValue(s, 'onset', 0.575)).toBeCloseTo(0.5, 5);
    expect(songValue(s, 'onset', 1.0)).toBe(0);
    expect(songValue(s, 'beat', 1.0)).toBe(1);
    expect(songValue(s, 'beatPhase', 1.25)).toBeCloseTo(0.5, 5);
    expect(songValue(s, 'beatPhase', 2.25)).toBeCloseTo(0.5, 5);                   // past the last beat: on at the song's tempo
    expect(songValue(s, 'beatPhase', 0.1)).toBe(0);                                // before the first beat
  });

  it('takes tempo, key and loudness from the whole song, and the note from the pitch curve', () => {
    const s = songFromFile(file());
    expect(s.keyIndex).toBe(9);
    expect(songValue(s, 'key', 3)).toBeCloseTo(9 / 11, 5);
    expect(songValue(s, 'scale', 3)).toBe(1);
    expect(songValue(s, 'bpm', 3)).toBeCloseTo((120 - 60) / 140, 5);
    expect(songValue(s, 'integrated', 3)).toBeCloseTo(1 - 9 / 60, 5);
    expect(songValue(s, 'range', 3)).toBeCloseTo(0.3, 5);
    expect(songValue(s, 'note', 3)).toBeCloseTo(9 / 11, 5);                        // 440 Hz = A
    expect(songValue(s, 'momentary', 3)).toBeCloseTo(0.5, 5);
  });

  it('scales auto curves to the song\'s own 99th percentile', () => {
    // one spike of 10 among 199 ones: the spike does not set the scale, so the ones read full and the spike clips
    const flux = Array.from({ length: 200 }, (_, i) => (i === 50 ? 10 : 1));
    const s = songFromFile(file({ curves: { fps: 10, names: ['flux'], values: [flux] } }));
    expect(s.p99.get('flux')).toBe(1);
    expect(songValue(s, 'flux', 5.1)).toBe(1);
    expect(songValue(s, 'flux', 2)).toBe(1);
    const half = songFromFile(file({ curves: { fps: 10, names: ['flux'], values: [Array.from({ length: 200 }, (_, i) => (i < 100 ? 1 : 2))] } }));
    expect(songValue(half, 'flux', 2)).toBeCloseTo(0.5, 5);
  });

  it('feeds ESS· routes when LISTEN does not hear the capture, smoothed when asked', () => {
    E.songId = 'song_1';
    expect(essSourceVal('ess:onset', 0.5)).toBe(0);                                // no analysis yet
    setEssSongForTest('song_1', songFromFile(file()));
    expect(essSourceVal('ess:onset', 0.5)).toBe(1);
    expect(routeVal('ess:onset', 0.5, 0)).toBe(1);
    expect(routeVal('ess:nonsense', 0.5, 0)).toBe(0);
    // LISTEN hearing the capture wins over the song
    useEssentia.setState({ hearing: true });
    ingestLive({ generation: 1, frame: frame({ momentary: -6 }) }, performance.now());
    expect(essSourceVal('ess:momentary', 3)).toBeCloseTo(0.9, 5);
    // SMOOTH eases continuous values; pulses stay sharp
    useEssentia.setState({ hearing: false });
    useSettings.setState((s) => ({ set: { ...s.set, essentia: { ...ESSENTIA_DEFAULTS, smoothMs: 100 } } }));
    expect(essSourceVal('ess:momentary', 3, 0)).toBeCloseTo(0.5, 5);
    E.songId = 'song_1';
    setEssSongForTest('song_1', songFromFile(file({ curves: { ...file().curves, values: file().curves.values.map((v, i) => (i === 4 ? v.map(() => -6) : v)) } })));
    const eased = essSourceVal('ess:momentary', 3, 100);
    expect(eased).toBeGreaterThan(0.5);
    expect(eased).toBeLessThan(0.9);
    expect(eased).toBeCloseTo(0.5 + 0.4 * (1 - Math.exp(-1)), 3);
    expect(essSourceVal('ess:onset', 0.5, 200)).toBe(1);
  });
});
