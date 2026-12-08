import { describe, expect, it } from 'vitest';
import { FILLER_DECKS_CHECKS, FILLER_ROUTING_CHECKS, FILLER_SONGS_CHECKS } from './fillers';
import { SONGS_CHECKS } from './songs';
import { fxSong, showCtx, type DeepPartial } from './fixtures';
import { isSkip } from './util';
import type { RawFinding, ShowCtx, ShowFiller } from './types';

/** SHOW CHECK › FILLER slots [0.58.0]: a filler that changes nothing, its song-grid gates, FOLLOW with no filler to fall back to. */
const ALL = [...FILLER_SONGS_CHECKS, ...FILLER_ROUTING_CHECKS, ...FILLER_DECKS_CHECKS, ...SONGS_CHECKS];
const def = (id: string) => ALL.find((d) => d.id === id)!;
const check = (id: string, c: ShowCtx): RawFinding | 'gated' | null => {
  if (!def(id).gate(c)) return 'gated';
  const r = def(id).run(c);
  if (isSkip(r)) throw new Error(`skipped: ${r.skip}`);
  return r;
};
const filler = (over: Partial<ShowFiller> = {}): ShowFiller => ({ i: 1, id: 'filler_a', name: 'FILLER CHILL', isDefault: true, routesOn: 0, lanesSending: 0, cueApps: [], moods: 0, songGates: 0, ...over });
const withFillers = (fs: ShowFiller[], more: DeepPartial<ShowCtx> = {}) => showCtx({
  songs: { list: [fxSong(), fxSong({ id: 'filler_a', name: 'FILLER CHILL', source: '', fingerprint: false, dur: null, tcOffset: '00:00:00:00', filler: true })], fillers: fs },
}, more);

describe('filler-empty', () => {
  it('a filler with no route, no keyed lane a route reads, no cue and no moods would change nothing — its row opens in SET LIST', () => {
    const f = check('filler-empty', withFillers([filler()]));
    expect(f).not.toBe('gated');
    expect((f as RawFinding).title).toBe('FILLER CHILL would change nothing');
    expect((f as RawFinding).detail).toMatch(/DECK SYNC falls back to one of them/);
    expect((f as RawFinding).fix).toMatchObject({ label: 'OPEN IN SET LIST', show: { setList: 'filler_a' } });
  });

  it('any one of them gives it a look', () => {
    for (const over of [{ routesOn: 1 }, { lanesSending: 2 }, { cueApps: ['LightAct'] }, { moods: 1 }]) expect(check('filler-empty', withFillers([filler(over)]))).toBeNull();
    expect(check('filler-empty', showCtx())).toBe('gated');
  });
});

describe('filler-song-gates', () => {
  it('its routes gated on the song\'s beat grid stay closed while it runs', () => {
    const f = check('filler-song-gates', withFillers([filler({ routesOn: 3, songGates: 2 })])) as RawFinding;
    expect(f.detail).toMatch(/^2 routes of FILLER CHILL open on the song's beat grid/);
    expect(check('filler-song-gates', withFillers([filler({ routesOn: 3 })]))).toBe('gated');
  });
});

describe('filler-fallback-none', () => {
  const follow = (fillerFallback: boolean): DeepPartial<ShowCtx> => ({ native: true, ds: { on: true, follow: true, fillerFallback } });
  it('FOLLOW with FILLER FALLBACK on and no filler: a track not in the set list pauses the show (info)', () => {
    const f = check('filler-fallback-none', showCtx(follow(true))) as RawFinding;
    expect(def('filler-fallback-none').severity).toBe('info');
    expect(f.detail).toMatch(/pauses the show/);
    expect(check('filler-fallback-none', withFillers([filler({ routesOn: 1 })], follow(true)))).toBeNull();
    expect(check('filler-fallback-none', showCtx(follow(false)))).toBe('gated');
  });
});

describe('a filler is no song to SHOW CHECK', () => {
  it('it is never in `present`, and a filler highlighted while nothing runs is no song that failed to load', () => {
    const c = showCtx({ songs: { list: [fxSong({ id: 'filler_a', name: 'FILLER CHILL', source: '', fingerprint: false, dur: null, filler: true })], active: 0, playingId: null, ready: true } });
    expect(c.songs.present).toEqual([]);
    expect(c.songs.mismatch).toBeNull();
    expect(check('song-no-audio', c)).toBeNull();
  });
});
