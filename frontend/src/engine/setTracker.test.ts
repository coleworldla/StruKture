import { describe, expect, it } from 'vitest';
import { fmtSpan, trackerRows, trackerSummary } from './setTracker';

const songs = [
  { name: 'Opener', tcOffset: '01:00:00:00', dur: 200 },        // 3600 – 3800
  { name: 'Second', tcOffset: '01:04:00:00', dur: 100 },        // 3840 – 3940
  { name: 'Long file', tcOffset: '01:10:00:00', dur: 5000 },    // 4200 – 4500 (cut by the next offset)
  { name: 'Undecoded', tcOffset: '01:15:00:00', dur: null },    // 4500 – ∞
  { name: 'Loose', tcOffset: '00:00:00:00', dur: 120 },         // unset
  { name: 'Gone', tcOffset: '01:30:00:00', dur: 90, missing: true },
];

describe('set tracker', () => {
  it('marks done / playing / next / queued against the incoming show clock', () => {
    const rows = trackerRows({ songs, showSec: 3860, fpsSel: '30', activeSong: 1, playing: true, pos: 20 });
    expect(rows.map((r) => r.status)).toEqual(['done', 'playing', 'next', 'queued', 'unset', 'missing']);
    expect(rows[1].local).toBe(20);
    expect(rows[1].progress).toBeCloseTo(0.2, 6);
    expect(rows[2].startsIn).toBe(340);
    expect(rows[0].progress).toBe(1);
    expect(trackerSummary(rows)).toBe('2 / 5 · PLAYING Second · NEXT in 5:40');
  });

  it('cuts a long file at the next offset and lets an undecoded song run to its successor', () => {
    const rows = trackerRows({ songs, showSec: 4400, fpsSel: '30', activeSong: 2, playing: true, pos: 200 });
    expect(rows[2]).toMatchObject({ status: 'playing', start: 4200, end: 4500 });
    expect(rows[2].progress).toBeCloseTo(200 / 300, 6);
    const later = trackerRows({ songs, showSec: 4600, fpsSel: '30', activeSong: 3, playing: true, pos: 100 });
    expect(later[3]).toMatchObject({ status: 'playing', local: 100, end: 5400 });       // no duration: runs to the next offset (the missing song's slot still counts)
    expect(later[3].progress).toBeCloseTo(100 / 900, 6);
    expect(later[2].status).toBe('done');
  });

  it('falls back to the transport when no timecode runs', () => {
    const rows = trackerRows({ songs, showSec: null, fpsSel: '30', activeSong: 4, playing: false, pos: 30 });
    expect(rows[4]).toMatchObject({ status: 'active', local: 30 });
    expect(rows[4].progress).toBeCloseTo(0.25, 6);
    expect(rows[0].status).toBe('queued');
    expect(rows.some((r) => r.status === 'next')).toBe(false);                            // no clock, no countdown
    const playing = trackerRows({ songs, showSec: null, fpsSel: '30', activeSong: 0, playing: true, pos: 100 });
    expect(playing[0].status).toBe('playing');
    expect(trackerSummary(playing)).toBe('1 / 5 · PLAYING Opener');
  });

  it('formats spans', () => {
    expect(fmtSpan(0)).toBe('0:00');
    expect(fmtSpan(74.9)).toBe('1:14');
    expect(fmtSpan(3725)).toBe('1:02:05');
  });
});
