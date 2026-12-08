import { describe, expect, it } from 'vitest';
import { deckShowClock } from './deckClock';
import { PANEL_KEYS, PRESETS, PRESET_ORDER, panelsIn } from '@/dock/tree';

/** A deck's show clock [0.59.0], and the CUES and DJ workspaces that came with it. */
describe('a deck\'s show clock', () => {
  it('the deck\'s position in its set-list song plus the song\'s TC offset, at the project frame rate', () => {
    expect(deckShowClock(75.5, { tcOffset: '01:04:00:00' }, 0, '30')).toBe('01:05:15:15');
    expect(deckShowClock(75.5, { tcOffset: '01:04:00:00' }, 0, '25')).toBe('01:05:15:13');
  });
  it('DECK SYNC\'s TRIM is in it: the time FOLLOW plays the song at', () => {
    expect(deckShowClock(10, { tcOffset: '00:00:00:00' }, 500, '30')).toBe('00:00:10:15');
    expect(deckShowClock(0.1, { tcOffset: '00:00:00:00' }, -500, '30')).toBe('00:00:00:00');
  });
  it('a song with no TC offset counts from zero', () => {
    expect(deckShowClock(61, {}, 0, '30')).toBe('00:01:01:00');
  });
  it('a track that is no set-list song has no place in the show\'s timecode', () => {
    expect(deckShowClock(61, null, 0, '30')).toBeNull();
    expect(deckShowClock(NaN, { tcOffset: '01:00:00:00' }, 0, '30')).toBeNull();
  });
});

describe('the CUES and DJ workspaces', () => {
  it('are factory tabs after the five there were', () => {
    expect(Object.keys(PRESETS)).toEqual(['STUDIO', 'ANALYZE', 'REALTIME', 'PERFORM', 'KEYFRAMES', 'CUES', 'DJ']);
    expect([...PRESET_ORDER].sort()).toEqual(Object.keys(PRESETS).sort());
  });
  it('CUES lays cues out and calls them; DJ shows the decks, the set list, the timecode and the cues', () => {
    expect(panelsIn(PRESETS.CUES)).toEqual(['timeline', 'cuelanes', 'cuesheet', 'cuecaller']);
    expect(panelsIn(PRESETS.DJ)).toEqual(['deckviewer', 'settracker', 'timecode', 'cuecaller']);
    for (const p of [...panelsIn(PRESETS.CUES), ...panelsIn(PRESETS.DJ)]) expect(PANEL_KEYS).toContain(p);
  });
});
