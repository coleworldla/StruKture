import { describe, expect, it } from 'vitest';
import { leadFrame, linkAt, linkFollowing, linkLine, type LinkState } from './abletonLink';
import { ABLETON_LINK_DEFAULTS, normalizeAbletonLink } from '@/settings/abletonLinkConfig';
import type { Analysis } from './analysis';

const st = (p: Partial<LinkState> = {}): LinkState => ({ built: true, enabled: true, lead: false, startStopSync: false, peers: 1, tempo: 120, beat: 10, phase: 2, quantum: 4, playing: false, ...p });

describe('Ableton Link', () => {
  it('keeps its settings clean: disabled, FOLLOW, no start/stop, a 4-beat bar unless the project says otherwise', () => {
    expect(normalizeAbletonLink(undefined)).toEqual(ABLETON_LINK_DEFAULTS);
    expect(normalizeAbletonLink({ on: true, mode: 'lead', startStop: true, quantum: 3.4 })).toEqual({ on: true, mode: 'lead', startStop: true, quantum: 3 });
    expect(normalizeAbletonLink({ mode: 'boss', quantum: 99 })).toEqual({ ...ABLETON_LINK_DEFAULTS, quantum: 16 });
  });

  it('runs the session’s beat on at its tempo between reads, the phase wrapping in the bar', () => {
    expect(linkAt(st(), 1000, 1500)).toEqual({ beat: 11, phase: 3 });
    expect(linkAt(st({ beat: 11.5 }), 1000, 1500).phase).toBeCloseTo(0.5, 9);
    expect(linkAt(st(), 1000, 900).beat).toBe(10);
  });

  it('LEAD shares the tempo at the playhead × the rate, and the bar beat (0 on a downbeat)', () => {
    const A = { beatDur: 0.5, beats: [0.25, 0.75], downbeats: [0.25], tempoMap: undefined } as unknown as Analysis;
    expect(leadFrame(A, 2.25, 1.02, true)).toEqual({ tempo: 120 * 1.02, beat: 4, playing: true });
    const mapped = { beatDur: 0.5, beats: [], downbeats: [], tempoMap: [{ start: 0, bpm: 120, anchor: 0.1 }, { start: 30, bpm: 128, anchor: 30 }] } as unknown as Analysis;
    expect(leadFrame(mapped, 31.875, 1, false)).toEqual({ tempo: 128, beat: 4, playing: false });
  });

  it('FOLLOW feeds MIX only from a session with another app in it', () => {
    expect(linkFollowing(st())).toBe(true);
    expect(linkFollowing(st({ peers: 0 }))).toBe(false);
    expect(linkFollowing(st({ lead: true }))).toBe(false);
    expect(linkFollowing(st({ built: false }))).toBe(false);
    expect(linkFollowing(null)).toBe(false);
  });

  it('says how many apps are in the session, its tempo and what LEAD last did', () => {
    const on = { ...ABLETON_LINK_DEFAULTS, on: true };
    expect(linkLine(st({ peers: 1, tempo: 124 }), on)).toBe('1 Link · 124.00 BPM');
    expect(linkLine(st({ peers: 0 }), on)).toContain('no other app in the session yet');
    expect(linkLine(st({ peers: 3, startStopSync: true, playing: true, lastLead: 'tempo 128.00' }), { ...on, mode: 'lead' })).toBe('3 Links · 120.00 BPM · playing · last: tempo 128.00');
    expect(linkLine(st({ built: false }), on)).toContain('without Ableton Link');
  });
});
