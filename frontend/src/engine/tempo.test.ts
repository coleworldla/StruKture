import { beforeEach, describe, expect, it } from 'vitest';
import { applyTempoMap, beatToSeconds, bpmAt, estimateRangeBpm, gridBeatAt, secondsToBeat, validateTempoMap } from './tempoMap';
import { setSongTempoMap } from './tempo';
import { E, allSongData, setActiveSong, songDataFor } from './state';
import { useApp } from '@/store/app';
import { undo } from './notes';
import { trackValueAt } from './keyframes';
import { routeVal } from './routing';
import { applyRecordToSong, decodeAnalysis, encodeAnalysis, recordFromSong } from './library';
import { loadProject, serializeProject } from './project';
import { setFileStore } from '@/persist/fs';
import { MemoryFileStore } from '@/persist/fsMemory';
import { drumKeys, DEFAULT_DRUMS, currentRange, useGenerator } from './generator';
import { useTransport } from './clock';
import type { Analysis } from './analysis';
import { buildMidiFile } from './midiFile';

const map = [{ start: 0, bpm: 120 }, { start: 10, bpm: 60 }, { start: 20, bpm: 180 }];
function analysis(): Analysis {
  const f = new Float32Array(900).fill(0.5);
  return { dur: 30, sr: 44100, bpm: 120, beatDur: 0.5, totalBeats: 60,
    beats: Array.from({ length: 60 }, (_, i) => i / 2 + 0.1), downbeats: [0.1, 2.1],
    C: { full: f, low: f, bass: f, mid: f, high: f, pitch: f, energy: f, brightness: f, vocal: f, density: f },
    flux: f, wpk: f, pitchData: f, events: { KICK: [{ t: 15, dur: 0.1, intensity: 1, curve: [] }], SNARE: [], HAT: [] }, allEvents: [],
    sections: [{ start: 0, end: 30, name: 'Song', e: 0.5, color: '#fff' }], bassNotes: [],
  };
}

beforeEach(() => {
  setFileStore(new MemoryFileStore());
  allSongData().clear(); useApp.setState({ songs: [], activeSong: 0 });
  const i = useApp.getState().addSong({ id: 'tempo-test', name: 'Tempo test', dur: 30, bpm: 120, nEv: 0, source: '' });
  const song = useApp.getState().songs[i];
  songDataFor(song.id).analysis = analysis(); setActiveSong(song.id);
});

describe('variable tempo timing', () => {
  it('is continuous and invertible at changes, seeks, and song end', () => {
    const A = E.A!; applyTempoMap(A, map);
    expect(secondsToBeat(A, 10)).toBe(20);
    expect(secondsToBeat(A, 15)).toBe(25);
    expect(secondsToBeat(A, 20)).toBe(30);
    expect(secondsToBeat(A, 30)).toBe(60);
    for (const t of [-0.1, 0, 9.999, 10, 10.001, 20, 29.999, 30]) expect(beatToSeconds(A, secondsToBeat(A, t))).toBeCloseTo(t, 9);
    expect(bpmAt(A, 9.999)).toBe(120); expect(bpmAt(A, 10)).toBe(60); expect(bpmAt(A, 25)).toBe(180);
    expect(A.beats).toContain(15); expect(A.beats).toContain(21);
    expect(A.downbeats).toContain(14);
    expect(gridBeatAt(A, 15)).toBe(25);
  });

  it('leaves legacy timing and its detected phase intact until edited', () => {
    const A = E.A!;
    expect(secondsToBeat(A, 10)).toBe(20);
    expect(gridBeatAt(A, 0.1)).toBe(0);
    expect(beatToSeconds(A, 20)).toBe(10);
  });

  it('rejects invalid maps before changing timing or authored data', () => {
    for (const bad of [[], [{ start: 1, bpm: 120 }], [{ start: 0, bpm: NaN }], [{ start: 0, bpm: 0 }], [{ start: 0, bpm: 301 }], [...map, { start: 10, bpm: 90 }], [...map, { start: 30, bpm: 90 }]]) {
      expect(() => setSongTempoMap(bad)).toThrow(); expect(E.A!.tempoMap).toBeUndefined();
    }
    expect(validateTempoMap([map[2], map[0], map[1]], 30)).toEqual(map);
  });

  it('preserves note endpoints, key times and cues, and restores everything with undo', () => {
    E.notes.push({ id: 'n', lane: 0, start: 18, dur: 24, label: 'hold', velocity: 1, curve: 'hold' });
    E.kfTracks[0].keys = [[18, 0], [30, 1], [42, 0]];
    E.cues.push({ id: 'c', t: 15, name: 'go', dept: 'video', notes: '' });
    const oldGrid = [...E.A!.beats];
    setSongTempoMap(map);
    expect(E.notes[0].start).toBe(18); expect(E.notes[0].dur).toBe(15);
    expect(E.kfTracks[0].keys.map((k) => k[0])).toEqual([18, 25, 33]);
    expect(trackValueAt(E.kfTracks[0], 15)).toBe(1);
    expect(E.cues[0].t).toBe(15);
    expect(undo()).toBe(true);
    expect(E.notes[0].dur).toBe(24); expect(E.kfTracks[0].keys.map((k) => k[0])).toEqual([18, 30, 42]);
    expect(E.A!.tempoMap).toBeUndefined(); expect(E.A!.beats).toEqual(oldGrid);
    expect(songDataFor(E.songId!).tempoMap).toBeUndefined();
  });

  it('samples authored effects and generated drum keys using the local BPM', () => {
    applyTempoMap(E.A!, map);
    E.notes.push({ id: 'n', lane: 0, start: 25, dur: 1, label: 'hit', velocity: 1, curve: 'hold' });
    expect(routeVal('sn:0', 14.9, 447)).toBe(0);
    expect(routeVal('sn:0', 15.1, 453)).toBeGreaterThan(0);
    expect(routeVal('sn:0', 16.1, 483)).toBe(0);
    const keys = drumKeys(E.A!, DEFAULT_DRUMS(), { from: 20, to: 30 });
    expect(keys.some((k) => k[0] === 25 && k[1] > 0)).toBe(true);
    useTransport.setState({ loopA: 10, loopB: 20 }); useGenerator.setState({ rangeMode: 'loop' });
    // (updated for 0.25.0: GENERATOR › LOOP puts the loop points on the nearest drawn downbeat with SNAP (G) — beat 30
    // sits halfway between the bar lines 28 and 32, and a tie goes to the earlier; SNAP off keeps their own times)
    expect(currentRange()).toEqual({ from: 20, to: 28 });
    useApp.setState({ kfSnap: false });
    expect(currentRange()).toEqual({ from: 20, to: 30 });
    useApp.setState({ kfSnap: true });
  });

  it('writes MIDI tempo changes at cumulative beat positions and keeps drum hits on the audio', () => {
    applyTempoMap(E.A!, map);
    const bytes = buildMidiFile(E.A!, []);
    const view = new DataView(bytes.buffer);
    const events: { tick: number; type: number; data: number[] }[][] = [];
    let p = 14;
    const vlq = () => { let value = 0, byte: number; do { byte = bytes[p++]; value = value * 128 + (byte & 127); } while (byte & 128); return value; };
    while (p < bytes.length) {
      expect(String.fromCharCode(...bytes.slice(p, p + 4))).toBe('MTrk');
      const end = p + 8 + view.getUint32(p + 4); p += 8;
      let tick = 0;
      const track: typeof events[number] = [];
      while (p < end) {
        tick += vlq(); const status = bytes[p++];
        if (status === 255) { const type = bytes[p++], length = vlq(); track.push({ tick, type, data: [...bytes.slice(p, p + length)] }); p += length; }
        else { track.push({ tick, type: status, data: [bytes[p++], bytes[p++]] }); }
      }
      events.push(track);
    }
    const tempos = events[0].filter((e) => e.type === 81);
    expect(tempos.map((e) => e.tick)).toEqual([0, 9600, 14400]);
    expect(tempos.map((e) => e.data[0] * 65536 + e.data[1] * 256 + e.data[2])).toEqual([500000, 1000000, 333333]);
    // 15 seconds is 20 beats at 120 BPM + 5 beats at 60 BPM.
    expect(events[2].find((e) => (e.type & 240) === 144)?.tick).toBe(12000);
  });

  it('persists tempo edits in song records while keeping analysis caches independent', () => {
    const original = [...E.A!.beats]; setSongTempoMap(map);
    const song = useApp.getState().songs[0], d = songDataFor(song.id);
    const rec = recordFromSong(song, d, { sha256: 'a'.repeat(64), size: 1, durationSec: 30 });
    applyRecordToSong(rec, songDataFor('restored'));
    expect(songDataFor('restored').tempoMap).toEqual(map);
    const restored = decodeAnalysis(encodeAnalysis(E.A!, song.id, 'a'.repeat(64)))!;
    expect(restored.tempoMap).toBeUndefined(); expect(restored.beats).toEqual(original);
    applyTempoMap(restored, songDataFor('restored').tempoMap!);
    expect(secondsToBeat(restored, 15)).toBe(25);
  });

  it('round trips ranges through a project, including songs with audio offline', async () => {
    setSongTempoMap(map);
    const file = serializeProject();
    expect(file.strukture.songs[0].tempoMap).toEqual(map);
    await loadProject(JSON.parse(JSON.stringify(file)));
    expect(songDataFor(useApp.getState().songs[0].id).tempoMap).toEqual(map);
  });

  it('rejects malformed project ranges before clearing the current song', async () => {
    const file = serializeProject();
    file.strukture.songs[0].tempoMap = [{ start: 5, bpm: 120 }];
    const id = E.songId;
    await expect(loadProject(file)).rejects.toThrow('first tempo range');
    expect(E.songId).toBe(id); expect(E.A).not.toBeNull();
  });
});

describe('local BPM estimation', () => {
  it('finds different tempi in two spans instead of averaging the whole song', () => {
    const flux = new Float32Array(1800);
    for (const [start, end, bpm] of [[0, 30, 123.4], [30, 60, 137.2]]) {
      for (let t = start + 0.1; t < end; t += 60 / bpm) flux[Math.round(t * 30)] = 1;
    }
    expect(estimateRangeBpm(flux, 30, 0, 30, 110, 150)).toBeCloseTo(123.4, 0);
    expect(estimateRangeBpm(flux, 30, 30, 60, 110, 150)).toBeCloseTo(137.2, 0);
  });
  it('does not invent BPM for silence, constant energy, short spans or invalid bounds', () => {
    expect(estimateRangeBpm(new Float32Array(1800), 30, 0, 60)).toBeNull();
    expect(estimateRangeBpm(new Float32Array(1800).fill(1), 30, 0, 60)).toBeNull();
    expect(estimateRangeBpm(new Float32Array(90), 30, 0, 3)).toBeNull();
    expect(estimateRangeBpm(new Float32Array(1800), 30, 0, 60, 200, 100)).toBeNull();
  });
});
