import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { addClipOnNewLayer, addClipPlacement, addRow, getTimeline, removeClipPlacement, resolumeDeckConflict, setResolumeCatalogForTesting, setResolumeLive, transferParameterToKeyframes, useResolumeTimeline } from './resolumeTimeline';
import { readResolumeCatalog } from './resolumeCatalog';
import { ARENA_STATIC, ARENA_TIMELINE } from './__fixtures__/resolumeTimeline';
import { allSongData, setActiveSong, songDataFor } from './state';
import type { Analysis } from './analysis';
import { clearHistory, undo } from './notes';
import { useApp } from '@/store/app';
import { registerMock } from '@/bridge/juce';

/** the same composition with another deck selected (Arena keeps layers and composition effects across decks) */
const otherDeck = () => {
  const c = structuredClone(ARENA_TIMELINE) as typeof ARENA_TIMELINE & { decks: unknown[] };
  c.decks = [{ id: 10, name: { value: 'Show' }, selected: { id: 11, valuetype: 'ParamTrigger', value: false } }, { id: 12, name: { value: 'Encore' }, selected: { id: 13, valuetype: 'ParamTrigger', value: true } }];
  return c;
};

beforeEach(() => {
  delete window.__JUCE__;
  vi.useFakeTimers(); clearHistory(); allSongData().clear();
  const d = songDataFor('resolume-deck');
  d.analysis = { beatDur: 0.5, dur: 20, totalBeats: 40, tempoMap: [{ start: 0, bpm: 120 }], beats: [], downbeats: [], sections: [] } as unknown as Analysis;
  d.kfTracks = []; d.paramGroups = [];
  setActiveSong('resolume-deck');
  useApp.setState({ songs: [], activeSong: 0 });
  useResolumeTimeline.setState({ live: false, selectedPlacementId: null, status: null, host: '127.0.0.1', port: 8080, error: '' });
  setResolumeCatalogForTesting(readResolumeCatalog(ARENA_TIMELINE, ARENA_STATIC));
  registerMock('httpRequest', async (args) => {
    const url = (args[0] as { url: string }).url;
    if (url.endsWith('/phase-source')) return { status: 200, body: '{"phase_source":"static"}' };
    const p = useResolumeTimeline.getState().catalog?.parameters.find((q) => q.id === url.split('/').at(-1));
    return { status: p ? 200 : 404, body: p ? JSON.stringify({ id: p.id, valuetype: p.valueType, value: p.value, min: p.min, max: p.max }) : '' };
  });
});
afterEach(() => { delete window.__JUCE__; void setResolumeLive(false); vi.clearAllTimers(); vi.useRealTimers(); });

describe('Resolume timeline: decks and dropping', () => {
  it('a clip dropped below the last layer gets a layer of its own, in one undo', () => {
    const id = addClipOnNewLayer('200', 2);
    expect(id).toBeTruthy();
    expect(getTimeline().rows).toHaveLength(1);
    expect(getTimeline().placements[0].rowId).toBe(getTimeline().rows[0].id);
    expect(undo()).toBe(true);
    expect(getTimeline().rows).toHaveLength(0);
    expect(getTimeline().placements).toHaveLength(0);
  });

  it('a transferred composition parameter does not tie the timeline to a deck', async () => {
    expect(await transferParameterToKeyframes('302')).toBeTruthy();
    setResolumeCatalogForTesting(readResolumeCatalog(otherDeck(), ARENA_STATIC));
    expect(resolumeDeckConflict(getTimeline(), useResolumeTimeline.getState().catalog)).toBe('');
    expect(addClipOnNewLayer('200', 2)).toBeTruthy();
    expect(getTimeline().deckId).toBe('12');
  });

  it('only placed clips tie it to their deck, and the message names it; deleting them frees the timeline', () => {
    const row = addRow()!, clip = addClipPlacement('200', row, 2)!;
    setResolumeCatalogForTesting(readResolumeCatalog(otherDeck(), ARENA_STATIC));
    const conflict = resolumeDeckConflict(getTimeline(), useResolumeTimeline.getState().catalog);
    expect(conflict).toContain('“Show”');
    expect(addClipPlacement('200', row, 8)).toBeNull();
    expect(useResolumeTimeline.getState().error).toContain('“Show”');
    removeClipPlacement(clip);
    expect(resolumeDeckConflict(getTimeline(), useResolumeTimeline.getState().catalog)).toBe('');
  });
});
