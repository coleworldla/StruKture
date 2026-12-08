import { beforeEach, describe, expect, it } from 'vitest';
import { E, setActiveSong, songDataFor } from './state';
import { useApp } from '@/store/app';
import { clearHistory, undo } from './notes';
import { logEntries } from '@/log/log';
import { frameIndex, routeVal } from './routing';
import { phraseNumber } from './perform';
import { gridBarBeatAt, gridBeatAt, secondsToBeat } from './tempoMap';
import { alignGridToKick, anchoredMap, gridConfidence, gridOffsetBeats, refineOnset, setGridOffset, type AudioLike } from './gridNudge';
import type { Analysis } from './analysis';

/**
 * The beat grid onto the music (0.31.0, the POPtober findings, item 2) — the three measured songs, rebuilt as synthetic
 * analyses: In My Mind (downbeats on beats 1, 5, 9 …), Don't Stop (beats and downbeats 171 ms after the kicks) and a grid
 * a third of a beat off the kicks (Yosemite).
 */
const SR = 8000;
function kickAudio(kicks: number[], dur: number): AudioLike {
  const data = new Float32Array(Math.round(dur * SR));
  let seed = 7;
  for (let i = 0; i < data.length; i++) { seed = (seed * 16807) % 2147483647; data[i] = ((seed / 2147483647) - 0.5) * 0.002; }
  for (const k of kicks) {
    const s0 = Math.round(k * SR);
    for (let n = 0; n < SR * 0.08 && s0 + n < data.length; n++) data[s0 + n] += Math.exp(-n / (SR * 0.03)) * Math.sin(2 * Math.PI * 60 * n / SR);
  }
  return { sampleRate: SR, length: data.length, numberOfChannels: 1, getChannelData: () => data };
}
const frame = (t: number) => Math.round(t * 30) / 30;                    // where the analysis puts an onset: a 30 fps frame
function analysis(o: { dur: number; bpm: number; firstBeat: number; downbeatIndex: number; kicks: number[] }): Analysis {
  const bd = 60 / o.bpm;
  const beats: number[] = [];
  for (let t = o.firstBeat; t < o.dur; t += bd) beats.push(t);
  const n = o.dur * 30, c = new Float32Array(n).fill(0.5);
  return { dur: o.dur, sr: SR, bpm: o.bpm, beatDur: bd, totalBeats: Math.floor(o.dur / bd), beats, downbeats: beats.filter((_, i) => i >= o.downbeatIndex && (i - o.downbeatIndex) % 4 === 0),
    C: { full: c, low: c, bass: c, mid: c, high: c, pitch: c, energy: c, brightness: c, vocal: c, density: c }, flux: c, wpk: c, pitchData: c,
    events: { KICK: o.kicks.map((t) => ({ t: frame(t), dur: 0.1, intensity: 0.8, curve: [] })), SNARE: [], HAT: [] }, allEvents: [], sections: [{ start: 0, end: o.dur, e: 0.5, name: 'A' }], bassNotes: [] } as unknown as Analysis;
}
function load(A: Analysis, buffer?: AudioLike): string {
  useApp.setState({ songs: [], activeSong: 0 });
  const i = useApp.getState().addSong({ name: 'Grid song', dur: A.dur, bpm: A.bpm, nEv: 0, source: '' });
  const id = useApp.getState().songs[i].id;
  const d = songDataFor(id);
  d.analysis = A; d.buffer = (buffer ?? null) as unknown as AudioBuffer;
  d.kfTracks = [{ id: 'lane', name: 'Lane', addr: '', color: '#fff', smooth: true, keys: [[10, 0.2], [20, 0.8]] }];
  setActiveSong(id);
  return id;
}
beforeEach(() => clearHistory());

describe('PHASE·BAR counts bars from the analysis\' downbeats [0.31.0]', () => {
  it('In My Mind: downbeats on beats 1, 5, 9 … — PHASE·BAR is 0 on them, PHASE·BEAT and lane beats as before', () => {
    const A = analysis({ dur: 30, bpm: 120, firstBeat: 0.25, downbeatIndex: 1, kicks: [] });
    load(A);
    for (const db of A.downbeats.slice(0, 6)) {
      expect(routeVal('phase:bar', db, frameIndex(db))).toBeCloseTo(0, 9);                              // was 0.25: a beat late
      expect(routeVal('phase:beat', db, frameIndex(db))).toBeCloseTo(0, 9);
    }
    expect(routeVal('phase:bar', A.downbeats[0] + 1, frameIndex(A.downbeats[0] + 1))).toBeCloseTo(0.5, 9);   // two beats into the bar
    expect(gridBarBeatAt(A, A.downbeats[0])).toBe(0);
    expect(gridBeatAt(A, A.downbeats[0])).toBe(1);                                                       // the beat count is the beats'
    expect(phraseNumber(A, A.downbeats[0] + 32 * 0.5)).toBe(2);                                         // 32 beats from the downbeat
    expect(secondsToBeat(A, 5)).toBe(10);                                                                // lanes: from 0 s, untouched
  });
});

describe('a nudge moves the grid and nothing else [0.31.0]', () => {
  // Don't Stop: kicks on every beat, the grid's beats and downbeats 171 ms (0.4275 beat at 150 BPM) after them
  const bpm = 150, bd = 0.4, late = 0.171;
  const kicks = Array.from({ length: 70 }, (_, i) => 0.1 + i * bd);
  const dontStop = () => analysis({ dur: 30, bpm, firstBeat: 0.1 + late, downbeatIndex: 0, kicks });

  it('get the offset from the kicks, nudge by −0.43 beat: the beats land on the kicks within ±10 ms; one undo step brings it back', () => {
    const A = dontStop();
    load(A);
    const conf = gridConfidence(A);
    expect(conf.resolution).toBe('frames');
    expect(conf.score!).toBeLessThan(0.2);                                                               // off the grid…
    expect(conf.consistency!).toBeGreaterThan(0.9);                                                      // …by a fixed amount
    expect(conf.offsetBeats!).toBeCloseTo(-late / bd, 1);
    expect(conf.suggestedOffsetBeats!).toBeCloseTo(-0.43, 1);
    expect(gridOffsetBeats(A)).toBe(0);
    const keysBefore = JSON.stringify(E.kfTracks[0].keys), timeOfKey = 10 * bd;
    const change = setGridOffset(-0.43);
    expect(change).toMatchObject({ offsetBeats: -0.43, createdGrid: true });
    expect(change.shiftMs).toBeCloseTo(-172, 0);
    const mid = A.beats.filter((t) => t > 2 && t < 28);
    expect(mid.length).toBeGreaterThan(50);
    for (const b of mid) expect(Math.min(...kicks.map((k) => Math.abs(k - b)))).toBeLessThanOrEqual(0.010);
    expect(gridOffsetBeats(A)).toBeCloseTo(-0.43, 6);
    expect(gridConfidence(A).score!).toBeGreaterThan(0.9);                                               // and now on it
    expect(JSON.stringify(E.kfTracks[0].keys)).toBe(keysBefore);                                         // the keys keep their beats…
    expect(secondsToBeat(A, timeOfKey)).toBeCloseTo(10, 9);                                              // …and their seconds
    expect(logEntries().at(-1)).toMatchObject({ src: 'tempo' });
    expect(logEntries().at(-1)!.msg).toMatch(/grid moved −0\.430 beat \(−172\.0 ms\) · Grid song — .*keys and notes stay where they are · the song now has a BPM \/ BEAT GRID/);
    expect(undo()).toBe(true);
    expect(A.tempoMap).toBeUndefined();
    expect(A.beats[0]).toBeCloseTo(0.1 + late, 9);
  });

  it('refuses a nudge of nothing, of too much, or with no song', () => {
    load(dontStop());
    expect(() => setGridOffset(0)).toThrow(/stays where it is/);
    expect(() => setGridOffset(65)).toThrow(/±64/);
    expect(() => setGridOffset(Number.NaN)).toThrow();
  });

  it('a grid of several tempos without Beat-1 references keeps its bars when it is given them', () => {
    const A = dontStop();
    load(A);
    A.tempoMap = [{ start: 0, bpm: 150 }, { start: 10.1, bpm: 120 }];
    const at = [3.3, 9.9, 12.25, 25.5];
    const before = at.map((t) => gridBeatAt(A, t) % 4);
    const anchored = { ...A, tempoMap: anchoredMap(A) };
    at.forEach((t, i) => expect(((gridBeatAt(anchored, t) % 4) + 4) % 4).toBeCloseTo(((before[i] % 4) + 4) % 4, 9));
  });
});

describe('align to the kick, read from the audio [0.31.0]', () => {
  // Yosemite: the grid a third of a beat off the kicks (it locked to off-beat hats)
  const bpm = 144, bd = 60 / bpm;
  const kicks = Array.from({ length: 80 }, (_, i) => 0.31 + i * bd);
  const yosemite = () => analysis({ dur: 36, bpm, firstBeat: 0.31 + bd / 3, downbeatIndex: 0, kicks });

  it('the attack from the audio is within 3 ms of the kick; the analysis frame only within 17 ms', () => {
    const audio = kickAudio(kicks, 36);
    for (const k of kicks.slice(5, 15)) {
      expect(Math.abs(refineOnset(audio, frame(k))! - k)).toBeLessThan(0.003);
      expect(Math.abs(frame(k) - k)).toBeLessThanOrEqual(1 / 60 + 1e-9);
    }
  });

  it('align_grid puts the nearest line on the kick (±3 ms) — and with bar, makes that kick beat 1', () => {
    const A = yosemite();
    load(A, kickAudio(kicks, 36));
    const k = kicks[20];
    const r = alignGridToKick(k + 0.03);
    expect(r).toMatchObject({ changed: true, fromAudio: true, bar: false });
    expect(Math.abs(r.kickSec - k)).toBeLessThan(0.003);
    const g = gridBarBeatAt(A, k);
    expect(Math.abs(g - Math.round(g)) * bd).toBeLessThan(0.003);
    expect(gridConfidence(A, songDataFor(E.songId!).buffer).score!).toBeGreaterThan(0.9);
    const drop = kicks[42];
    const b = alignGridToKick(drop, { bar: true });
    expect(b.bar).toBe(true);
    const gb = gridBarBeatAt(A, drop);
    expect(((Math.round(gb) % 4) + 4) % 4).toBe(0);                                                       // beat 1 of a bar
    expect(routeVal('phase:bar', b.kickSec, frameIndex(b.kickSec))).toBeLessThan(0.01);
    expect(undo()).toBe(true); expect(undo()).toBe(true); expect(A.tempoMap).toBeUndefined();
  });

  it('without decoded audio it aligns to the analysis frame and says so; no kick near t is refused', () => {
    const A = yosemite();
    load(A);
    const r = alignGridToKick(kicks[10]);
    expect(r.fromAudio).toBe(false);
    expect(r.kickSec).toBe(frame(kicks[10]));
    expect(logEntries().at(-1)!.msg).toMatch(/\(its analysis frame\)/);
    const sparse = analysis({ dur: 36, bpm, firstBeat: 0.31, downbeatIndex: 0, kicks: [5, 6, 7, 8, 9, 10, 11, 12] });
    load(sparse);
    expect(() => alignGridToKick(20)).toThrow(/no kick within half a beat/);
  });

  it('a song with too few kicks has no score, and says why', () => {
    const A = analysis({ dur: 10, bpm: 120, firstBeat: 0, downbeatIndex: 0, kicks: [1, 2, 3] });
    expect(gridConfidence(A)).toMatchObject({ score: null, kicks: 3, note: expect.stringMatching(/too few/) });
  });
});
