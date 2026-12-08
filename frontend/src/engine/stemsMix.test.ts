import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { audibleStems, bufferPeaks, clearStemMix, mixBuffers, stemMixLabel, stemRegions, stemRegionsFor, stemRows, stemSoloNote, toggleStemMute, toggleStemSolo, useStems, type BufLike } from './stems';
import { stemCueMoments, stemsToCues } from './stemCues';
import { E, songDataFor, setActiveSong, allSongData, type RealStems } from './state';
import type { Analysis } from './analysis';
import { setBuffer, soloBuffer } from './clock';
import { discardLastUndo, undoDepth } from './notes';

/** STEMS [0.59.0]: solos that add up, mutes, the waveform rows, where a stem comes in and goes out, and → CUES. */
class FakeBuffer implements BufLike {
  numberOfChannels: number; length: number; sampleRate: number; duration: number;
  private ch: Float32Array[];
  constructor(o: { numberOfChannels: number; length: number; sampleRate: number }) {
    this.numberOfChannels = o.numberOfChannels; this.length = o.length; this.sampleRate = o.sampleRate; this.duration = o.length / o.sampleRate;
    this.ch = Array.from({ length: o.numberOfChannels }, () => new Float32Array(o.length));
  }
  getChannelData(c: number): Float32Array { return this.ch[c]; }
}
const SR = 100, DUR = 60, FPS = 30;
const buf = (level: number, from = 0, to = DUR): FakeBuffer => {
  const b = new FakeBuffer({ numberOfChannels: 2, length: SR * DUR, sampleRate: SR });
  for (const c of [0, 1]) b.getChannelData(c).fill(level, from * SR, to * SR);
  return b;
};
/** an energy curve (30 fps) that is up in the given stretches */
const curve = (...on: [number, number][]) => {
  const e = new Float32Array(DUR * FPS);
  for (const [a, b] of on) e.fill(1, Math.round(a * FPS), Math.round(b * FPS));
  return { energy: e, low: e, high: e };
};
function analysis(): Analysis {
  const c = new Float32Array(DUR * FPS).fill(0.5);
  return { dur: DUR, sr: 44100, bpm: 120, beatDur: 0.5, totalBeats: 120, beats: [], downbeats: [0],
    C: { full: c, low: c, bass: c, mid: c, high: c, pitch: c, energy: c, brightness: c, vocal: c, density: c }, flux: c, wpk: new Float32Array(1600).fill(0.7), pitchData: c,
    events: { KICK: [], SNARE: [], HAT: [] }, allEvents: [], sections: [{ start: 0, end: DUR, name: 'Song', e: 0.5, color: '#fff' }], bassNotes: [] } as unknown as Analysis;
}
function realStems(): RealStems {
  const buffers = { drums: buf(0.5), bass: buf(0.25), vocals: buf(0.4, 10, 30), other: buf(0.1), instrumental: buf(0.6) };
  return {
    jobId: 'j', dir: '/stems', backend: 'Demucs', model: 'htdemucs', files: Object.fromEntries(Object.keys(buffers).map((k) => [k, { path: `/stems/${k}.wav` }])),
    buffers: buffers as unknown as RealStems['buffers'],
    curves: { drums: curve([0, DUR]), bass: curve([0, DUR]), vocals: curve([10, 20], [21, 30], [45, 50]), other: curve([0, DUR]), instrumental: curve([0, DUR]) },
  };
}
const heard = () => soloBuffer() as unknown as FakeBuffer | null;

beforeEach(() => {
  vi.stubGlobal('AudioBuffer', FakeBuffer);
  allSongData().clear();
  while (undoDepth()) discardLastUndo();
  songDataFor('s1').analysis = analysis();
  setActiveSong('s1');
  setBuffer(null);
  E.cues = [];
  useStems.setState({ solo: null, solos: [], mutes: [], job: null });
});
afterEach(() => { vi.unstubAllGlobals(); });

describe('what is heard', () => {
  it('nothing soloed or muted: the full mix', () => {
    expect(audibleStems([], [])).toBeNull();
    expect(stemMixLabel([], [])).toBeNull();
  });
  it('solos add up, in the mix\'s order; INSTRUMENTAL is heard alone', () => {
    expect(audibleStems(['BASS', 'DRUMS'], [])).toEqual(['DRUMS', 'BASS']);
    expect(stemMixLabel(['BASS', 'DRUMS'], [])).toBe('DRUMS + BASS');
    expect(audibleStems(['DRUMS', 'INSTRUMENTAL'], [])).toEqual(['INSTRUMENTAL']);
  });
  it('mutes: every stem but those; all four muted is nothing', () => {
    expect(audibleStems([], ['VOCALS'])).toEqual(['DRUMS', 'BASS', 'OTHER']);
    expect(stemMixLabel([], ['VOCALS'])).toBe('all but VOCALS');
    expect(stemMixLabel([], ['DRUMS', 'BASS', 'VOCALS', 'OTHER'])).toBe('nothing');
  });
});

describe('the mix of several stems', () => {
  it('adds them up sample by sample, every channel', () => {
    const m = mixBuffers([buf(0.5), buf(0.25)], buf(0), (c, n, sr) => new FakeBuffer({ numberOfChannels: c, length: n, sampleRate: sr }));
    expect([m.numberOfChannels, m.length, m.sampleRate]).toEqual([2, SR * DUR, SR]);
    expect(m.getChannelData(0)[123]).toBeCloseTo(0.75, 6);
    expect(m.getChannelData(1)[4000]).toBeCloseTo(0.75, 6);
  });
  it('none: silence the size of the song', () => {
    const m = mixBuffers([], buf(0.9), (c, n, sr) => new FakeBuffer({ numberOfChannels: c, length: n, sampleRate: sr }));
    expect(m.length).toBe(SR * DUR);
    expect(Math.max(...m.getChannelData(0))).toBe(0);
  });
});

describe('S and M on separated stems', () => {
  beforeEach(() => { songDataFor('s1').stems = realStems(); });

  it('S plays that stem\'s own audio; S again is the full mix', () => {
    toggleStemSolo('DRUMS');
    expect(useStems.getState()).toMatchObject({ solo: 'DRUMS', solos: ['DRUMS'], mutes: [] });
    expect(heard()).toBe(songDataFor('s1').stems!.buffers.drums);
    expect(stemSoloNote()).toBe('playing: DRUMS · separated');
    toggleStemSolo('DRUMS');
    expect(useStems.getState()).toMatchObject({ solo: null, solos: [] });
    expect(heard()).toBeNull();
  });

  it('a second S adds to the first: one buffer, the two summed', () => {
    toggleStemSolo('DRUMS');
    toggleStemSolo('BASS');
    expect(useStems.getState().solo).toBe('DRUMS + BASS');
    expect(heard()!.getChannelData(0)[500]).toBeCloseTo(0.75, 6);
    expect(stemSoloNote()).toBe('playing: DRUMS + BASS · separated');
    // the same mix again is the same buffer, not another 85 MB
    const first = heard();
    toggleStemSolo('BASS'); toggleStemSolo('BASS');
    expect(heard()).toBe(first);
  });

  it('M takes a stem out of the mix: the other three summed', () => {
    toggleStemMute('VOCALS');
    expect(useStems.getState()).toMatchObject({ solo: 'all but VOCALS', solos: [], mutes: ['VOCALS'] });
    // drums 0.5 + bass 0.25 + other 0.1, with or without the vocals' stretch
    expect(heard()!.getChannelData(0)[15 * SR]).toBeCloseTo(0.85, 6);
    toggleStemMute('VOCALS');
    expect(heard()).toBeNull();
  });

  it('a stem is never soloed and muted: S on a muted stem unmutes it, M on a soloed one un-solos it', () => {
    toggleStemMute('BASS');
    toggleStemSolo('BASS');
    expect(useStems.getState()).toMatchObject({ solos: ['BASS'], mutes: [] });
    toggleStemMute('BASS');
    expect(useStems.getState()).toMatchObject({ solos: [], mutes: ['BASS'] });
  });

  it('INSTRUMENTAL is heard alone, and cannot be muted', () => {
    toggleStemSolo('DRUMS');
    toggleStemSolo('INSTRUMENTAL');
    expect(useStems.getState()).toMatchObject({ solo: 'INSTRUMENTAL', solos: ['INSTRUMENTAL'] });
    expect(heard()).toBe(songDataFor('s1').stems!.buffers.instrumental);
    toggleStemSolo('BASS');
    expect(useStems.getState().solos).toEqual(['BASS']);
    toggleStemMute('INSTRUMENTAL');
    expect(useStems.getState().mutes).toEqual([]);
  });

  it('clearStemMix: back to the full mix', () => {
    toggleStemSolo('DRUMS'); toggleStemSolo('OTHER');
    clearStemMix();
    expect(useStems.getState()).toMatchObject({ solo: null, solos: [], mutes: [] });
    expect(heard()).toBeNull();
  });

  it('another song\'s buffer: S and M go off — the label never says a part plays while the room hears the mix', () => {
    toggleStemSolo('DRUMS'); toggleStemMute('VOCALS');
    setBuffer(null);
    expect(useStems.getState()).toMatchObject({ solo: null, solos: [], mutes: [] });
    expect(heard()).toBeNull();
  });
});

describe('S without separated stems', () => {
  it('one stem at a time, as a filtered preview; M is refused', () => {
    toggleStemSolo('DRUMS');
    expect(stemSoloNote()).toBe('preview: DRUMS · filtered approximation');
    expect(heard()).toBeNull();
    toggleStemSolo('BASS');
    expect(useStems.getState()).toMatchObject({ solo: 'BASS', solos: ['BASS'] });
    toggleStemMute('BASS');
    expect(useStems.getState()).toMatchObject({ solo: 'BASS', mutes: [] });
    toggleStemSolo('BASS');
    expect(useStems.getState().solo).toBeNull();
  });
  it('a `solo` set alone (SHOW CHECK\'s older state) is switched off by its own S', () => {
    useStems.setState({ solo: 'DRUMS' });
    toggleStemSolo('DRUMS');
    expect(useStems.getState().solo).toBeNull();
  });
});

describe('where a stem comes in and goes out', () => {
  const e = (...on: [number, number][]) => curve(...on).energy;
  it('a stretch from the first frame up to the first one down', () => {
    expect(stemRegions(e([10, 20]), FPS)).toEqual([{ start: 10, end: 20 }]);
  });
  it('a gap shorter than minGap is a breath, not an OUT; a longer one is', () => {
    expect(stemRegions(e([10, 20], [21, 30], [45, 50]), FPS, { minGap: 4 })).toEqual([{ start: 10, end: 30 }, { start: 45, end: 50 }]);
  });
  it('a stray hit shorter than minLen is left out', () => {
    expect(stemRegions(e([5, 5.2], [20, 30]), FPS, { minGap: 2, minLen: 1 })).toEqual([{ start: 20, end: 30 }]);
  });
  it('hysteresis: once in, a dip between off and on does not end it', () => {
    const c = new Float32Array(DUR * FPS);
    c.fill(0.5, 10 * FPS, 15 * FPS); c.fill(0.08, 15 * FPS, 22 * FPS); c.fill(0.5, 22 * FPS, 30 * FPS);
    expect(stemRegions(c, FPS, { minGap: 1 })).toEqual([{ start: 10, end: 30 }]);
  });
  it('still up at the end: OUT is the end', () => {
    expect(stemRegions(e([50, DUR]), FPS)).toEqual([{ start: 50, end: DUR }]);
  });
  it('for the active song: the gap that still counts as playing is two bars (4 s at 120 BPM)', () => {
    songDataFor('s1').stems = realStems();
    expect(stemRegionsFor('VOCALS')).toEqual([{ start: 10, end: 30 }, { start: 45, end: 50 }]);
    expect(stemRegionsFor('DRUMS')).toEqual([{ start: 0, end: DUR }]);
  });
  it('no separated stems: none', () => {
    expect(stemRegionsFor('VOCALS')).toEqual([]);
  });
});

describe('the rows', () => {
  it('MASTER, then the five stems; separated stems share one scale, the loudest column of any', () => {
    songDataFor('s1').stems = realStems();
    const rows = stemRows();
    expect(rows.map((r) => r.name)).toEqual(['MASTER', 'DRUMS', 'BASS', 'VOCALS', 'OTHER', 'INSTRUMENTAL']);
    expect(rows.slice(1).every((r) => r.real && Math.abs(r.scale - 0.6) < 1e-6)).toBe(true);
    expect(rows[3].regions).toHaveLength(2);
    // the vocals' waveform is silent before they come in
    expect(rows[3].peaks[0]).toBe(0);
    expect(rows[3].peaks[Math.round((20 / DUR) * 2000)]).toBeCloseTo(0.4, 6);
  });
  it('without separated stems: derived curves, no stretches', () => {
    const rows = stemRows();
    expect(rows.slice(1).every((r) => !r.real && r.regions.length === 0 && r.note === 'derived from the analysis')).toBe(true);
  });
  it('peaks are a buffer\'s own level, kept per buffer', () => {
    const b = buf(0.3);
    expect(bufferPeaks(b)).toBe(bufferPeaks(b));
    expect(bufferPeaks(b)[1000]).toBeCloseTo(0.3, 6);
  });
});

describe('→ CUES', () => {
  beforeEach(() => { songDataFor('s1').stems = realStems(); });

  it('IN at the start of each stretch, OUT at its end — none for a stem that plays to the song\'s end', () => {
    expect(stemCueMoments('VOCALS', [{ start: 10, end: 30 }, { start: 45, end: 50 }], DUR).map((m) => `${m.name}@${m.t}`)).toEqual(['VOCALS IN@10', 'VOCALS OUT@30', 'VOCALS IN@45', 'VOCALS OUT@50']);
    expect(stemCueMoments('DRUMS', [{ start: 0, end: DUR }], DUR).map((m) => m.name)).toEqual(['DRUMS IN']);
  });

  it('writes them as GENERAL cues in the stem\'s colour, one undo step', () => {
    expect(stemsToCues('VOCALS')).toBe(4);
    expect(E.cues.map((c) => [c.name, c.t, c.dept, c.color, c.stem])).toEqual([
      ['VOCALS IN', 10, 'general', '#b48cff', 'VOCALS'], ['VOCALS OUT', 30, 'general', '#b48cff', 'VOCALS'],
      ['VOCALS IN', 45, 'general', '#b48cff', 'VOCALS'], ['VOCALS OUT', 50, 'general', '#b48cff', 'VOCALS'],
    ]);
    expect(undoDepth()).toBe(1);
  });

  it('again with nothing changed: no cue, no undo step', () => {
    stemsToCues('VOCALS');
    expect(stemsToCues('VOCALS')).toBe(0);
    expect(E.cues).toHaveLength(4);
    expect(undoDepth()).toBe(1);
  });

  it('again after an edit: the cue you renamed stays, and no new one is laid on its moment; your own cues are untouched', () => {
    stemsToCues('VOCALS');
    E.cues.push({ id: 'mine', t: 12, name: 'Blackout', dept: 'lighting', notes: '' });
    E.cues[0].name = 'Verse vox';
    E.cues.splice(1, 1);                                                   // one of its cues deleted
    expect(stemsToCues('VOCALS')).toBe(3);
    const names = [...E.cues].sort((a, b) => a.t - b.t).map((c) => `${c.name}@${c.t}`);
    expect(names).toEqual(['Verse vox@10', 'Blackout@12', 'VOCALS OUT@30', 'VOCALS IN@45', 'VOCALS OUT@50']);
  });

  it('another stem keeps its own', () => {
    stemsToCues('VOCALS');
    stemsToCues('DRUMS');
    expect(E.cues.filter((c) => c.stem === 'VOCALS')).toHaveLength(4);
    expect(E.cues.filter((c) => c.stem === 'DRUMS').map((c) => c.name)).toEqual(['DRUMS IN']);
  });

  it('no separated stems: nothing is placed', () => {
    songDataFor('s1').stems = undefined;
    expect(stemsToCues('VOCALS')).toBe(0);
    expect(E.cues).toEqual([]);
    expect(undoDepth()).toBe(0);
  });
});
