/**
 * FIND IN SET runs by itself only for a song that does not fit the locator its name matches [0.56.0] — judged by the
 * import's own check (lengthFits), so a song that ends with the set's music (the last song before a stop or a line
 * check, as IMPORT A LIVE SET renders it) is imported from its locator, not found again and moved to a beat.
 */
import { describe, expect, it, vi } from 'vitest';

vi.mock('@/bridge/juce', async (orig) => ({ ...(await orig<typeof import('@/bridge/juce')>()), isNative: () => true }));

import { shouldAutoFind } from './abletonStore';
import { planAbletonImport } from './abletonPlan';
import { fixtureSet } from './__fixtures__/liveSet';

describe('shouldAutoFind against the length check of the import [0.56.0]', () => {
  it('a song that ends with the set\'s music fits and is not found again; one that stops short of it is', async () => {
    const set = await fixtureSet();
    // REFS cut to beat 29 (10.5 s in), the next locator BETA 15.45 s in
    const cut = { ...set, tracks: set.tracks.map((x) => (x.name === 'REFS' ? { ...x, audioClips: x.audioClips.map((c) => ({ ...c, end: 29 })) } : x)) };
    const song = (dur: number) => ({ name: 'alpha', dur });
    const warned = (dur: number) => planAbletonImport(cut, { locatorId: '1', parts: ['tc'], tcStart: '01:00:00:00', sectionsTrackId: null, noteTrackIds: [], autoTrackIds: [] },
      { dur, fps: '25', A: null, cues: [], sectionsEdited: false, timing: { beatDur: 0.5 }, newId: () => 'c' }).notesOut.some((n) => n.includes('check that the bounce starts at'));
    // 9.6 s ends with REFS' music: no warning in the dialog, and FIND IN SET does not run by itself
    expect(warned(9.6)).toBe(false);
    expect(shouldAutoFind(cut, song(9.6), 'C:/Sets/set.als')).toBe(false);
    // 9.4 s stops short of it: the dialog warns, and FIND IN SET listens
    expect(warned(9.4)).toBe(true);
    expect(shouldAutoFind(cut, song(9.4), 'C:/Sets/set.als')).toBe(true);
    // a dropped set carries no folder: nothing to listen to
    expect(shouldAutoFind(cut, song(9.4), null)).toBe(false);
  });
});
