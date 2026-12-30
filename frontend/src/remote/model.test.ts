/** WEB REMOTE phone page [0.44.0]: the clock, the playhead between polls, the section and its countdown, the songs around. */
import { describe, expect, it } from 'vitest';
import { clock, cueAt, errorText, headerName, neighbourSong, phoneNameFrom, positionNow, sectionAt, verdictTone, type RemoteSnapshot } from './model';

const snap = (over: Partial<RemoteSnapshot['transport']> = {}): RemoteSnapshot => ({
  v: 1, skin: 'dark',
  transport: { playing: true, positionSec: 10, durationSec: 100, rateV: 100, songId: 's2', songName: 'B', loading: false, ...over },
  songs: [{ id: 's1', name: 'A', durationSec: 1, bpm: 1 }, { id: 's2', name: 'B', durationSec: 1, bpm: 1 }, { id: 's3', name: 'C', durationSec: 1, bpm: 1 }],
  active: 1,
  sections: [{ name: 'Intro', start: 0, end: 8 }, { name: 'Verse', start: 8, end: 40 }, { name: 'Outro', start: 40, end: 100 }],
  cues: [{ id: 'a', t: 5, name: 'x', dept: 'l', color: '' }, { id: 'b', t: 20, name: 'y', dept: 'l', color: '' }],
  decks: [], showCheck: null, backup: null, standby: false, blackout: false, tcIn: { state: 'none', tc: '' }, lightact: null,
});

describe('the phone page model', () => {
  it('clock', () => {
    expect(clock(75.43)).toBe('1:15.4');
    expect(clock(5)).toBe('0:05.0');
    expect(clock(3725.9, false)).toBe('1:02:05');
    expect(clock(-3)).toBe('−0:03.0');
    expect(clock(Number.NaN)).toBe('—');
  });
  it('the playhead runs on while playing, at the tempo, never past the end; stands while paused', () => {
    expect(positionNow(snap(), 1000, 1500)).toBeCloseTo(10.5);
    expect(positionNow(snap({ rateV: 110 }), 1000, 2000)).toBeCloseTo(11.1);
    expect(positionNow(snap({ positionSec: 99.9 }), 0, 1000)).toBe(100);
    expect(positionNow(snap({ playing: false }), 0, 1000)).toBe(10);
    expect(positionNow(snap(), 0, 60_000)).toBeCloseTo(12);   // a stale snapshot runs on at most 2 s
  });
  it('the section now, the next and the seconds to it', () => {
    const s = snap();
    expect(sectionAt(s.sections, 10)).toEqual({ index: 1, name: 'Verse', next: 'Outro', nextIn: 30, progress: 2 / 32 });
    expect(sectionAt(s.sections, 50)).toMatchObject({ index: 2, name: 'Outro', next: null, nextIn: null });
    expect(sectionAt(s.sections, 500)).toMatchObject({ index: 2 });
    expect(sectionAt([], 3)).toBeNull();
  });
  it('the songs before and after; the cue passed', () => {
    expect(neighbourSong(snap(), -1)).toEqual({ id: 's1', name: 'A' });
    expect(neighbourSong(snap(), 1)).toEqual({ id: 's3', name: 'C' });
    expect(neighbourSong({ ...snap(), active: 2 }, 1)).toBeNull();
    expect(cueAt(snap().cues, 4)).toBe(-1);
    expect(cueAt(snap().cues, 25)).toBe(1);
  });
  it('the phone\'s name, and as a header carries it', () => {
    expect(phoneNameFrom('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)')).toBe('iPhone');
    expect(phoneNameFrom('Mozilla/5.0 (Linux; Android 14; Pixel 8) Mobile')).toBe('Android phone');
    expect(headerName('Cole’s iPhone 📱')).toBe('Coles iPhone');
    expect(headerName('x'.repeat(50))).toHaveLength(32);
  });
  it('what a refusal says, and the verdict tones', () => {
    expect(errorText('locked', 42)).toBe('Too many wrong PINs — try again in 42 s.');
    expect(errorText('view-only')).toMatch(/VIEW ONLY/);
    expect(verdictTone('NOT READY')).toBe('bad');
    expect(verdictTone(null)).toBe('idle');
  });
});
