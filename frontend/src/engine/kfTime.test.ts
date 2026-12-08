/**
 * 0.24.0 — KEYFRAMES' song time: songTime.ts on the live song — the active song's analysis, Settings' frame rate and
 * the song's TC offset (what the transport's readout uses), with the format passed in by the caller.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Analysis } from './analysis';
import { allSongData, setActiveSong, songDataFor } from './state';
import { kfFieldLabel, kfParseTime, kfTimeCtx, kfTimeLog, kfTimePhrase, kfTimeText } from './kfTime';
import { useApp } from '@/store/app';
import { useSettings } from '@/settings/settings';
import { setFileStore } from '@/persist/fs';
import { MemoryFileStore } from '@/persist/fsMemory';

/** 120 BPM, no tempo map: beat 124.7 is 62.35 s, bar 32's downbeat is beat 124. */
function analysis(dur: number): Analysis {
  const f = new Float32Array(Math.ceil(dur * 30)).fill(0.5);
  return {
    dur, sr: 44100, bpm: 120, beatDur: 0.5, totalBeats: dur * 2, beats: [0], downbeats: [0],
    C: { full: f, low: f, bass: f, mid: f, high: f, pitch: f, energy: f, brightness: f, vocal: f, density: f },
    flux: f, wpk: f, pitchData: f, events: { KICK: [], SNARE: [], HAT: [] }, allEvents: [], sections: [], bassNotes: [],
  } as unknown as Analysis;
}

let fps: string;
beforeEach(() => {
  fps = useSettings.getState().set.fps;
  setFileStore(new MemoryFileStore());
  allSongData().clear();
  useApp.setState({ songs: [], activeSong: 0 });
  useApp.getState().addSong({ id: 'kf-time-a', name: 'A', dur: 120, bpm: 120, nEv: 0, source: '', tcOffset: '01:00:00:00' });
  useApp.getState().addSong({ id: 'kf-time-b', name: 'B', dur: 120, bpm: 120, nEv: 0, source: '', tcOffset: '00:00:10:00' });
  songDataFor('kf-time-a').analysis = analysis(120);
  songDataFor('kf-time-b').analysis = analysis(120);
  useApp.setState({ activeSong: 0 });
  setActiveSong('kf-time-a');
  useSettings.setState((s) => ({ set: { ...s.set, fps: '25' } }));
});
afterEach(() => {
  useSettings.setState((s) => ({ set: { ...s.set, fps: fps as typeof s.set.fps } }));
  setActiveSong(null);
});

describe('kfTime', () => {
  it('reads the active song, Settings\' rate and the song\'s TC offset when it is called', () => {
    expect(kfTimeCtx()).toMatchObject({ fps: '25', tcOffset: '01:00:00:00' });
    expect(kfTimeCtx()!.A).toBe(songDataFor('kf-time-a').analysis);
  });

  it('text, phrase and log in each format — the log keeps the exact beat for Codex and MCP', () => {
    expect([kfTimeText(124.7, 'beats'), kfTimeText(124.7, 'barbeat'), kfTimeText(124.7, 'seconds'), kfTimeText(124.7, 'tc')])
      .toEqual(['124.7', '32.1.700', '1:02.350', '01:01:02:09']);
    expect([kfTimePhrase(124.7, 'beats'), kfTimePhrase(124.7, 'barbeat'), kfTimePhrase(124.7, 'seconds'), kfTimePhrase(124.7, 'tc')])
      .toEqual(['beat 124.7', 'bar 32.1.700', '1:02.350', 'TC 01:01:02:09']);
    expect([kfTimeLog(124.7, 'beats'), kfTimeLog(124.7, 'barbeat'), kfTimeLog(124.7, 'seconds'), kfTimeLog(124.7, 'tc')])
      .toEqual(['beat 124.7', 'bar 32.1.700 [beat 124.7]', '1:02.350 [beat 124.7]', 'TC 01:01:02:09 [beat 124.7]']);
    expect(kfTimeLog(130.12345, 'barbeat')).toBe('bar 33.3.123 [beat 130.123]');
  });

  it('TC follows Settings\' frame rate and the active song\'s own offset', () => {
    useSettings.setState((s) => ({ set: { ...s.set, fps: '30' } }));
    expect(kfTimePhrase(124.7, 'tc')).toBe('TC 01:01:02:11');
    useApp.setState({ activeSong: 1 });
    setActiveSong('kf-time-b');
    expect(kfTimePhrase(124.7, 'tc')).toBe('TC 00:01:12:11');
    useApp.getState().setSongTcOffset(1, '00:00:00:00');
    expect(kfTimePhrase(124.7, 'tc')).toBe('TC 00:01:02:11');
  });

  it('field labels: BEAT, BAR.BEAT, TIME, TC', () => {
    expect([kfFieldLabel('beats'), kfFieldLabel('barbeat'), kfFieldLabel('seconds'), kfFieldLabel('tc')]).toEqual(['BEAT', 'BAR.BEAT', 'TIME', 'TC']);
  });

  it('kfParseTime reads the song\'s bars, seconds and its own timecode', () => {
    expect(kfParseTime('32|1.7', 'beats')).toEqual({ ok: true, kind: 'abs', beat: 124.7 });
    expect(kfParseTime('32.1.700', 'barbeat')).toEqual({ ok: true, kind: 'abs', beat: 124.7 });
    const s = kfParseTime('1:02.35', 'seconds');
    expect(s.ok && s.kind === 'abs' && s.beat).toBeCloseTo(124.7, 9);
    // the readout at 25 fps with the song's 01:00:00:00 offset typed back: within a frame of where it was read
    const tc = kfParseTime(kfTimeText(124.7, 'tc'), 'tc');
    expect(tc.ok && tc.kind === 'abs' && Math.abs(tc.beat - 124.7)).toBeLessThan(2 / 25);
    expect(kfParseTime('+2', 'tc')).toEqual({ ok: true, kind: 'rel', delta: 2 });
  });

  it('with no song: plain beats in BEATS and beats to move by still read; the rest waits for a song', () => {
    setActiveSong(null);
    expect(kfTimeCtx()).toBeNull();
    expect([kfTimeText(130.5, 'tc'), kfTimePhrase(130.5, 'barbeat'), kfTimeLog(130.5, 'seconds')]).toEqual(['130.5', 'beat 130.5', 'beat 130.5']);
    expect(kfParseTime('12', 'beats')).toEqual({ ok: true, kind: 'abs', beat: 12 });
    expect(kfParseTime('+1', 'tc')).toEqual({ ok: true, kind: 'rel', delta: 1 });
    expect(kfParseTime('−0.5', 'barbeat')).toEqual({ ok: true, kind: 'rel', delta: -0.5 });
    expect(kfParseTime('*2', 'beats')).toMatchObject({ ok: false, reason: expect.stringMatching(/^time takes a number/) });
    for (const [t, f] of [['12', 'seconds'], ['33|2', 'beats'], ['1:02', 'beats'], ['33.2', 'barbeat']] as const) {
      expect(kfParseTime(t, f), `${t} in ${f}`).toEqual({ ok: false, reason: 'no song loaded' });
    }
  });
});
