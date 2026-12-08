/**
 * DECK· sources [0.34.2]: the decks' waveforms (what DECK VIEWER draws) as audio-reactive ROUTING sources — the bands,
 * the level, the hits and the grid at each deck's playhead, the followed deck's and each deck's, silent when a deck is
 * paused or off air, AHEAD read later in the track.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { useSettings } from '@/settings/settings';
import { DECK_SYNC_DEFAULTS } from '@/settings/deckSyncConfig';
import { useApp } from '@/store/app';
import { clearDeckVisuals, rememberVisualForTest, type DeckVisual } from './deckVisual';
import { useDeckSync } from './deckSync';
import { MIX_PLAYER, type DjDeck } from './deckMatch';
import { routeSources, routeVal, sourceSlug } from './routing';
import {
  deckClockPlays, deckFeatureValue, deckForSel, deckPlayhead, deckRouteSources, deckSourceKey, deckSourceName, deckSourceSlug, deckSourceVal, decksPlaying, gridPhase, hitPulse, parseDeckSource,
  resetHeldDeckForTest, sampleWave, waveHits,
} from './deckWave';

/** A 3-band visual: `fn(t)` gives [low, mid, high] at second t. */
function bandsVisual(key: string, seconds: number, perSecond: number, fn: (t: number) => [number, number, number], beats: number[] = [], bars: number[] = []): DeckVisual {
  const n = Math.round(seconds * perSecond);
  const low = new Float32Array(n), mid = new Float32Array(n), high = new Float32Array(n), height = new Float32Array(n);
  for (let i = 0; i < n; i++) { const [l, m, h] = fn(i / perSecond); low[i] = l; mid[i] = m; high[i] = h; height[i] = Math.max(l, m, h); }
  return { key, source: 'player', style: '3band', perSecond, n, height, low, mid, high, beats, bars, durationSec: seconds };
}

const deck = (o: Partial<DjDeck> & { player: number }): DjDeck => ({
  name: `CDJ-3000 ${o.player}`, ip: '', playing: true, playState: 3, onAir: true, onAirFromMixer: true, master: false, synced: false, pitchPercent: 0,
  trackBpm: 128, effectiveBpm: 128, beat: 1, beatInBar: 1, positionSec: 0, positionKnown: true, seenAgeMs: 0, precise: true, gridTimed: true,
  trackLengthSec: 60, playingForMs: 0, onAirForMs: 0, statusAgeMs: 0, track: { trackKey: `t${o.player}`, waveform: '3band' } as DjDeck['track'], ...o,
});
const snap = (decks: DjDeck[], mixerPresent = true) => ({ ok: true, enabled: true, running: true, state: 'on', message: '', error: '', joined: true, ourDevice: 5, interfaceIp: '', interfaceName: '',
  mixerPresent, mixerName: 'DJM', lastPacketAgeMs: 0, statusPackets: 1, beatPackets: 1, positionPackets: 1, devices: [], decks });

beforeEach(() => {
  clearDeckVisuals();
  resetHeldDeckForTest();
  useDeckSync.setState({ snap: null, snapAt: 0, following: 0, matches: {} });
  useSettings.getState().update('deckSync', { ...DECK_SYNC_DEFAULTS });
});

describe('DECK· source names', () => {
  it('keys, names and automatic addresses for the followed deck, a player and the MIX decks', () => {
    expect(deckSourceKey('f', 'low')).toBe('deck:f:low');
    expect(parseDeckSource('deck:2:hit')).toEqual({ sel: 2, feature: 'hit' });
    expect(parseDeckSource('deck:f:nope')).toBeNull();
    expect(parseDeckSource('kf:abc')).toBeNull();
    expect([deckSourceName('f', 'low'), deckSourceName(2, 'level'), deckSourceName(MIX_PLAYER, 'beat'), deckSourceName(22, 'bar')]).toEqual(['DECK·LOW', 'DECK 2·LEVEL', 'MIX·BEAT', 'MIX 2·BAR']);
    expect([deckSourceSlug('deck:f:low'), deckSourceSlug('deck:2:mid'), deckSourceSlug(`deck:${MIX_PLAYER}:hit`), deckSourceSlug('deck:22:bar')]).toEqual(['deck_low', 'deck2_mid', 'deck_mix_hit', 'deck_mix2_bar']);
    expect(sourceSlug('deck:f:level', 'DECK·LEVEL')).toBe('deck_level');
  });
});

describe('the waveform at the playhead', () => {
  it('reads a 3-band waveform: the bands and the height, averaged over ±20 ms', () => {
    const v = bandsVisual('k', 4, 150, (t) => (t < 2 ? [0.8, 0.4, 0.2] : [0.1, 0.6, 0.9]));
    expect(sampleWave(v, 1)).toEqual({ low: expect.closeTo(0.8, 6), mid: expect.closeTo(0.4, 6), high: expect.closeTo(0.2, 6), level: expect.closeTo(0.8, 6) });
    expect(sampleWave(v, 3).high).toBeCloseTo(0.9, 6);
    const edge = sampleWave(v, 2);                                   // half the window each side of the change
    expect(edge.low).toBeGreaterThan(0.1); expect(edge.low).toBeLessThan(0.8);
    expect(sampleWave(v, -1).level).toBe(0);
    expect(sampleWave(v, 99).level).toBe(0);
    expect(sampleWave(null, 1).level).toBe(0);
  });

  it('reads an NXS2 colour waveform as rekordbox paints it (red bass, green mids, blue highs) and a mono one by its whiteness', () => {
    const one = (o: Partial<DeckVisual>): DeckVisual => ({ key: 'c', source: 'player', style: 'color', perSecond: 150, n: 1, height: Float32Array.of(0.5), beats: [], bars: [], durationSec: 1 / 150, ...o });
    const c = sampleWave(one({ r: Float32Array.of(1), g: Float32Array.of(0), b: Float32Array.of(0.5) }), 0);
    expect([c.low, c.mid, c.high, c.level]).toEqual([0.5, 0, 0.25, 0.5]);
    const white = sampleWave(one({ style: 'mono', r: Float32Array.of(1), g: Float32Array.of(1), b: Float32Array.of(1) }), 0);
    expect([white.low, white.high]).toEqual([0, 0.5]);
    const dark = sampleWave(one({ style: 'mono', r: Float32Array.of(0.12), g: Float32Array.of(0.36), b: Float32Array.of(1) }), 0);
    expect(dark.low).toBeCloseTo(0.5, 6); expect(dark.high).toBeCloseTo(0, 6);
  });

  it('finds the hits: one per kick, where the low band jumps', () => {
    // a kick every 0.5 s: the low band jumps to 1 and falls away over 0.15 s, a quiet bed under it
    const v = bandsVisual('k', 8, 150, (t) => { const k = t % 0.5; return [k < 0.15 ? 1 - k / 0.15 * 0.8 : 0.15, 0.3, 0.2]; });
    const hits = waveHits(v);
    expect(hits.map((h) => Math.round(h.t * 2) / 2)).toEqual([0.5, 1, 1.5, 2, 2.5, 3, 3.5, 4, 4.5, 5, 5.5, 6, 6.5, 7, 7.5]);
    expect(hits.every((h) => Math.abs(h.t - Math.round(h.t * 2) / 2) < 0.02 && h.w > 0.5)).toBe(true);
    expect(waveHits(v)).toBe(hits);                                    // worked out once
    expect(hitPulse(hits, 2.0 + 0.01)).toBeGreaterThan(0.8);
    expect(hitPulse(hits, 2.0 + 0.2)).toBeLessThan(0.3);
    expect(hitPulse(hits, 2.0 + 0.3)).toBe(0);
    expect(hitPulse([], 1)).toBe(0);
    const flat = bandsVisual('f', 4, 150, () => [0.5, 0.5, 0.5]);
    expect(waveHits(flat)).toEqual([]);
  });

  it('runs 0 to 1 through each beat and bar of the grid', () => {
    expect(gridPhase([0, 0.5, 1, 1.5], 0.25)).toBeCloseTo(0.5, 9);
    expect(gridPhase([0, 0.5, 1, 1.5], 1)).toBe(0);
    expect(gridPhase([0.5, 1], 0.2)).toBe(0);
    expect(gridPhase([], 3)).toBe(0);
  });

  it('a paused or off-air deck is silent; its beat and bar keep their place', () => {
    const v = bandsVisual('k', 4, 150, () => [0.7, 0.7, 0.7], [0, 0.5, 1, 1.5, 2], [0, 2]);
    expect(deckFeatureValue(v, 'low', 1.25, true)).toBeCloseTo(0.7, 6);
    expect(deckFeatureValue(v, 'low', 1.25, false)).toBe(0);
    expect(deckFeatureValue(v, 'beat', 1.25, false)).toBeCloseTo(0.5, 9);
    expect(deckFeatureValue(v, 'bar', 1.5, false)).toBeCloseTo(0.75, 9);
    expect(deckFeatureValue(null, 'beat', 1, true)).toBe(0);
  });
});

describe('the live decks, through ROUTING', () => {
  it('DECK· is the followed deck, at its playhead and pitch; DECK n· any deck', () => {
    rememberVisualForTest(bandsVisual('t1', 60, 150, (t) => (t < 30 ? [0.9, 0, 0] : [0, 0, 0.9])));
    rememberVisualForTest(bandsVisual('t2', 60, 150, () => [0, 0.6, 0]));
    useDeckSync.setState({ snap: snap([deck({ player: 1, positionSec: 29.5, pitchPercent: 0 }), deck({ player: 2, positionSec: 10 })]) as never, snapAt: 1000, following: 1 });
    expect(deckSourceVal('deck:f:low', 1000)).toBeCloseTo(0.9, 6);
    expect(deckSourceVal('deck:f:high', 2000)).toBeCloseTo(0.9, 6);         // a second later the deck is past 30 s
    expect(deckSourceVal('deck:2:mid', 1000)).toBeCloseTo(0.6, 6);
    expect(deckSourceVal('deck:4:mid', 1000)).toBe(0);                      // no deck 4
    // a +8 % pitch runs the playhead faster
    useDeckSync.setState({ snap: snap([deck({ player: 1, positionSec: 29, pitchPercent: 8 })]) as never, snapAt: 0 });
    expect(deckSourceVal('deck:f:high', 950)).toBeCloseTo(0.9, 6);         // 29 + 0.95 × 1.08 = 30.03
    expect(deckSourceVal('deck:f:high', 900)).toBe(0);                     // 29.97
    // AHEAD reads later in the track
    useSettings.getState().update('deckSync', { ...DECK_SYNC_DEFAULTS, waveAheadMs: 100 });
    expect(deckSourceVal('deck:f:high', 900)).toBeCloseTo(0.9, 6);
  });

  it('DECK· reads a CDJ-3000\'s status, as before; only BEAT GATES\' deck clock plays it as its packets say when they changed last [0.42.0]', () => {
    rememberVisualForTest(bandsVisual('t1', 60, 150, (t) => (t < 30 ? [0.9, 0, 0] : [0, 0, 0.9])));
    // the status says PAUSED (since 500 ms), the packets have moved on for 20 ms — a PLAY not told yet: the last one, 10 ms old, put it at 29.9
    useDeckSync.setState({ snap: snap([deck({ player: 1, playing: false, positionSec: 29.9, positionAgeMs: 10, moving: true, motionAgeMs: 20, playChangeAgeMs: 500 })], false) as never, snapAt: 1000, following: 1 });
    expect(deckPlayhead('f', 1200)!.pos).toBeCloseTo(29.9, 6);                // DECK· stands where its status says
    expect(deckSourceVal('deck:f:low', 1200)).toBe(0);                         // and is silent
    expect(decksPlaying()).toBe(false);
    expect(deckPlayhead('f', 1200)!.clock).toEqual({ playing: true, pos: expect.closeTo(30.11, 6), aheadSec: 0, audible: true });   // the clock runs on from the packet
    // the status says PLAYING (since 500 ms; DECK SYNC's word ran the packet on 50 ms), the packets stand since 50 ms — a CUE back to 29.9 not told yet
    useDeckSync.setState({ snap: snap([deck({ player: 1, playing: true, positionSec: 29.95, positionAgeMs: 50, moving: false, motionAgeMs: 50, playChangeAgeMs: 500 })], false) as never, snapAt: 1000 });
    expect(deckPlayhead('f', 2000)!.pos).toBeCloseTo(30.95, 6);               // DECK· runs on, as its status says
    expect(deckSourceVal('deck:f:high', 2000)).toBeCloseTo(0.9, 6);
    expect(decksPlaying()).toBe(true);
    expect(deckPlayhead('f', 2000)!.clock).toEqual({ playing: false, pos: expect.closeTo(29.9, 6), aheadSec: 0, audible: false });
  });

  it('BEAT GATES\' deck clock on a CDJ-3000: the newer of its status\'s change and its packets\' wins, a told jump\'s own packet keeps it stopped, an older host plays it as its packets say [0.42.0]', () => {
    const d = (o: Partial<DjDeck>) => deck({ player: 1, positionAgeMs: 10, jump: { seq: 0, fromSec: 0, toSec: 0, ageMs: null }, ...o });
    expect(deckClockPlays(d({ playing: false, playChangeAgeMs: 5, moving: true, motionAgeMs: 900 }))).toBe(false);    // a PAUSE told at once
    expect(deckClockPlays(d({ playing: false, playChangeAgeMs: 400, moving: true, motionAgeMs: 20 }))).toBe(true);    // a PLAY not told yet
    expect(deckClockPlays(d({ playing: true, playChangeAgeMs: 400, moving: false, motionAgeMs: 20 }))).toBe(false);   // a CUE, a PAUSE not told yet
    expect(deckClockPlays(d({ playing: true, playChangeAgeMs: 5, moving: false, motionAgeMs: 900 }))).toBe(true);     // a PLAY told at once
    expect(deckClockPlays(d({ playing: true, playChangeAgeMs: null, moving: false, motionAgeMs: 20 }))).toBe(false);  // no change since it was heard
    expect(deckClockPlays(d({ playing: false, moving: true, motionAgeMs: 900 }))).toBe(true);                         // an older host: its packets
    // a told jump whose packet is the newest keeps it stopped, whatever both say — the packet after it tells
    const jumped = { playing: true, playChangeAgeMs: 900, moving: true, motionAgeMs: 900 };
    expect(deckClockPlays(d({ ...jumped, positionAgeMs: 10, jump: { seq: 3, fromSec: 6.5, toSec: 6.0, ageMs: 10 } }))).toBe(false);
    expect(deckClockPlays(d({ ...jumped, positionAgeMs: 5, jump: { seq: 3, fromSec: 6.5, toSec: 6.0, ageMs: 35 } }))).toBe(true);
    expect(deckClockPlays(d({ precise: false, playing: true, moving: null, motionAgeMs: null }))).toBe(true);           // no position packets: its status
  });

  it('with FOLLOW off, DECK· is the deck FOLLOW would pick; off air (a DJM says so) or paused is silent', () => {
    rememberVisualForTest(bandsVisual('t1', 60, 150, () => [0.5, 0.5, 0.5]));
    rememberVisualForTest(bandsVisual('t2', 60, 150, () => [0.8, 0.8, 0.8]));
    const decks = [deck({ player: 1, onAir: false, positionSec: 5, onAirForMs: 9000 }), deck({ player: 2, onAir: true, positionSec: 5, onAirForMs: 3000 })];
    useDeckSync.setState({ snap: snap(decks) as never, snapAt: 0, following: 0 });
    expect(deckSourceVal('deck:f:level', 0)).toBeCloseTo(0.8, 6);         // ON AIR: deck 2
    expect(deckSourceVal('deck:1:level', 0)).toBe(0);                      // deck 1 is off air
    useDeckSync.setState({ snap: snap(decks, false) as never });
    expect(deckSourceVal('deck:1:level', 0)).toBeCloseTo(0.5, 6);         // no DJM: nothing says it is off air
    useDeckSync.setState({ snap: snap([deck({ player: 2, playing: false, positionSec: 5 })]) as never });
    expect(deckSourceVal('deck:2:level', 0)).toBe(0);
  });

  it('with FOLLOW off, DECK· holds its deck through a blend as FOLLOW does: the incoming deck takes over when the outgoing one stops or fades out [0.34.3]', () => {
    const at = (d1: Partial<DjDeck>, d2: Partial<DjDeck>) => {
      useDeckSync.setState({ snap: snap([deck({ player: 1, onAirForMs: 60000, ...d1 }), deck({ player: 2, ...d2 })]) as never, following: 0 });
      return deckForSel('f')?.player;
    };
    expect(at({ onAir: true }, { onAir: false, playing: false })).toBe(1);                   // deck 1 alone on air
    expect(at({ onAir: true }, { onAir: false, playing: true })).toBe(1);                    // deck 2 cued, fader down
    expect(at({ onAir: true }, { onAir: true, playing: true, onAirForMs: 500 })).toBe(1);    // the blend: deck 2's fader opens - DECK· stays on 1 (0.34.2 jumped to 2)
    expect(at({ onAir: true }, { onAir: true, playing: true, onAirForMs: 8000 })).toBe(1);
    expect(at({ onAir: false }, { onAir: true, playing: true, onAirForMs: 9000 })).toBe(2);  // deck 1's fader closes: deck 2 takes over
    expect(at({ onAir: true, onAirForMs: 200 }, { onAir: true, playing: true, onAirForMs: 9500 })).toBe(2);  // and holds when deck 1 comes back in
    // FOLLOW on: DECK· is the deck FOLLOW follows, and keeps it when FOLLOW goes off again
    useDeckSync.setState({ following: 1 });
    expect(deckForSel('f')?.player).toBe(1);
    useDeckSync.setState({ following: 0 });
    expect(deckForSel('f')?.player).toBe(1);
  });

  it('a MIX deck (Serato, Traktor, turntables — heard) reads its song’s analysis waveform', () => {
    useApp.setState({ songs: [] });
    const i = useApp.getState().addSong({ name: 'Heard', dur: 60, bpm: 128, nEv: 0, source: '' });
    const id = useApp.getState().songs[i].id;
    rememberVisualForTest({ ...bandsVisual(`song:${id}`, 60, 30, () => [0.3, 0.6, 0.9], [0, 0.5, 1]), source: 'strukture', style: 'bands' });
    const mix = deck({ player: MIX_PLAYER, positionSec: 0.25, track: {} as DjDeck['track'], mix: { songId: id, score: 0.9, margin: 0.3, lead: true } });
    useDeckSync.setState({ snap: snap([mix], false) as never, snapAt: 0, following: MIX_PLAYER });
    expect(deckSourceVal('deck:f:high', 0)).toBeCloseTo(0.9, 6);
    expect(deckSourceVal(`deck:${MIX_PLAYER}:beat`, 0)).toBeCloseTo(0.5, 9);
  });

  it('ROUTING lists DECK· always and each deck on the network, and reads them like any source', () => {
    rememberVisualForTest(bandsVisual('t3', 60, 150, () => [0.4, 0.4, 0.4]));
    expect(routeSources().filter((s) => s.group === 'deck waveform').map((s) => s.name)).toEqual(['DECK·LOW', 'DECK·MID', 'DECK·HIGH', 'DECK·LEVEL', 'DECK·HIT', 'DECK·BEAT', 'DECK·BAR']);
    useDeckSync.setState({ snap: snap([deck({ player: 3, positionSec: 4 })]) as never, snapAt: performance.now(), following: 3 });
    expect(deckRouteSources().map((s) => s.name)).toContain('DECK 3·HIT');
    expect(routeVal('deck:3:level', 0, 0)).toBeCloseTo(0.4, 6);
    expect(routeVal('deck:f:low', 0, 0)).toBeCloseTo(0.4, 6);
  });
});
