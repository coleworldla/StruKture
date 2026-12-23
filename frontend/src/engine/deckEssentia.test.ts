/**
 * ESSENTIA on the decks [0.35.1, 0.35.5]: each deck gives its Essentia features at that deck's own playhead — the
 * followed deck's (held through a blend, FOLLOW on or off) and each deck's — silent when the deck is paused or faded out
 * except for what belongs to the track; ROUTING streams while a deck plays. An analysed set-list song gives ESSENTIA's
 * analysis; any other track, with PLAYER FALLBACK on, what the player tells (rekordbox's hits, grid, tempo and key, its
 * waveform's level and bands).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { useSettings } from '@/settings/settings';
import { DECK_SYNC_DEFAULTS } from '@/settings/deckSyncConfig';
import { ESSENTIA_DEFAULTS } from '@/settings/essentiaConfig';
import { useApp } from '@/store/app';
import { useDeckSync } from './deckSync';
import { MIX_PLAYER, type DjDeck } from './deckMatch';
import { resetHeldDeckForTest } from './deckWave';
import { clearDeckVisuals, rememberVisualForTest, type DeckVisual } from './deckVisual';
import { routeSources, routeVal, routingStreaming, sourceSlug } from './routing';
import { resetEssentiaForTest, setEssSongForTest, songFromFile, type EssSongFile } from './essentia';
import { deckEssFeatures, deckEssKey, deckEssMeter, deckEssName, deckEssReadout, deckEssRouteSources, deckEssSlug, deckEssState, deckEssVal, parseDeckEss, parseTrackKey } from './deckEssentia';

const deck = (o: Partial<DjDeck> & { player: number }): DjDeck => ({
  name: `CDJ-3000 ${o.player}`, ip: '', playing: true, playState: 3, onAir: true, onAirFromMixer: true, master: false, synced: false, pitchPercent: 0,
  trackBpm: 128, effectiveBpm: 128, beat: 1, beatInBar: 1, positionSec: 0, positionKnown: true, seenAgeMs: 0, precise: true, gridTimed: true,
  trackLengthSec: 60, playingForMs: 0, onAirForMs: 60000, statusAgeMs: 0, track: { trackKey: `t${o.player}`, waveform: '3band' } as DjDeck['track'], ...o,
});
const snap = (decks: DjDeck[], mixerPresent = true) => ({ ok: true, enabled: true, running: true, state: 'on', message: '', error: '', joined: true, ourDevice: 5, interfaceIp: '', interfaceName: '',
  mixerPresent, mixerName: 'DJM', lastPacketAgeMs: 0, statusPackets: 1, beatPackets: 1, positionPackets: 1, devices: [], decks });

/** a song whose momentary loudness ramps −60 → 0 LUFS over 10 s, with onsets at 1 s and 5 s, in `key` */
const file = (key: string, scale: 'major' | 'minor'): EssSongFile => ({
  format: 'strukture-essentia', version: 1, essentia: '2.1-beta6-dev', tag: '', settings: {},
  source: { path: 'x.wav', channel: 'stereo', sampleRate: 44100, duration: 10 },
  bpm: 128, bpmConfidence: 0.9, beats: [0.5, 1], onsets: [1, 5], key, scale, keyStrength: 0.8,
  loudness: { integrated: -12, range: 5, peak: 0.9 },
  curves: { fps: 10, names: ['momentary'], values: [Array.from({ length: 100 }, (_, i) => -60 + (60 * (i + 1)) / 100)] },
});

beforeEach(() => {
  resetEssentiaForTest();
  resetHeldDeckForTest();
  useSettings.getState().update('deckSync', { ...DECK_SYNC_DEFAULTS });
  useSettings.getState().update('essentia', { ...ESSENTIA_DEFAULTS });
  clearDeckVisuals();
  useApp.setState({ songs: [], activeSong: 0 });
  for (const name of ['Night Drive', 'Glow']) useApp.getState().addSong({ name, dur: 10, bpm: 128, nEv: 0, source: `C:\\Show\\${name}.wav` });
  const [a, b] = useApp.getState().songs;
  setEssSongForTest(a.id, songFromFile(file('A', 'minor')));
  setEssSongForTest(b.id, songFromFile(file('D', 'major')));
  useDeckSync.setState({ snap: null, snapAt: 0, following: 0, matches: {} });
});
afterEach(() => resetEssentiaForTest());

const at = (decks: DjDeck[], matches: Record<number, number | null>, snapAt = performance.now(), mixerPresent = true) =>
  useDeckSync.setState({
    snap: snap(decks, mixerPresent) as never, snapAt,
    matches: Object.fromEntries(Object.entries(matches).map(([p, i]) => [p, i == null ? null : { i, score: 1, how: 'linked' as const }])),
  });

describe('the decks\' Essentia sources', () => {
  it('have names and addresses of their own, beside the waveform\'s', () => {
    expect(deckEssKey('f', 'key')).toBe('deckess:f:key');
    expect(parseDeckEss('deckess:2:onset')).toEqual({ sel: 2, id: 'onset' });
    expect(parseDeckEss('deckess:2:beat')).toEqual({ sel: 2, id: 'beat' });
    expect(parseDeckEss('deckess:2:nope')).toBeNull();
    expect(parseDeckEss('deck:2:low')).toBeNull();
    expect([deckEssName('f', 'key'), deckEssName(2, 'momentary'), deckEssName(MIX_PLAYER, 'onsetStrength'), deckEssName(22, 'chroma1')])
      .toEqual(['DECK·KEY', 'DECK 2·MOMENTARY', 'MIX·ONSET STRENGTH', 'MIX 2·CHROMA C#']);
    expect([deckEssSlug('deckess:f:key'), deckEssSlug('deckess:2:shortTerm'), deckEssSlug(`deckess:${MIX_PLAYER}:chroma1`)]).toEqual(['deck_key', 'deck2_short_term', 'deck_mix_chroma_cs']);
    expect(sourceSlug('deckess:3:centroid', 'DECK 3·CENTROID')).toBe('deck3_centroid');
    expect(deckEssFeatures().some((f) => f.id === 'bpm')).toBe(true);
    // BEAT has a name of its own beside the waveform's DECK·BEAT (the grid's phase there)
    expect([deckEssName('f', 'beat'), deckEssName(2, 'beat'), deckEssSlug('deckess:2:beat'), deckEssName(2, 'beatPhase')]).toEqual(['DECK·BEAT PULSE', 'DECK 2·BEAT PULSE', 'deck2_beat_pulse', 'DECK 2·BEAT PHASE']);
  });

  it('read each deck\'s song at that deck\'s own playhead — both tracks of a blend at once', () => {
    at([deck({ player: 1, positionSec: 2.5 }), deck({ player: 2, positionSec: 7.5 })], { 1: 0, 2: 1 });
    expect(deckEssVal('deckess:1:momentary')).toBeCloseTo(0.25, 1);             // −45 LUFS at 2.5 s
    expect(deckEssVal('deckess:2:momentary')).toBeCloseTo(0.75, 1);             // −15 LUFS at 7.5 s
    expect(deckEssVal('deckess:1:key')).toBeCloseTo(9 / 11, 5);                  // A
    expect(deckEssVal('deckess:2:key')).toBeCloseTo(2 / 11, 5);                  // D
    expect(deckEssVal('deckess:1:scale')).toBe(1);
    expect(deckEssVal('deckess:2:scale')).toBe(0);
    expect(routeVal('deckess:2:momentary', 0, 0)).toBeCloseTo(0.75, 1);
    expect(deckEssState(useDeckSync.getState().snap!.decks[0])).toMatchObject({ analysed: true });
  });

  it('run on at the deck\'s pitch between snapshots, and pulse on the song\'s onsets', () => {
    const t0 = 1000;
    at([deck({ player: 1, positionSec: 0.9, pitchPercent: 0 })], { 1: 0 }, t0);
    expect(deckEssVal('deckess:1:onset', t0)).toBe(0);
    expect(deckEssVal('deckess:1:onset', t0 + 100)).toBe(1);                      // at 1.0 s
    expect(deckEssVal('deckess:1:onset', t0 + 175)).toBeCloseTo(0.5, 2);
  });

  it('go quiet when the deck pauses or its fader closes — the track\'s key and loudness stay', () => {
    at([deck({ player: 1, positionSec: 5, playing: false })], { 1: 0 });
    expect(deckEssVal('deckess:1:momentary')).toBe(0);
    expect(deckEssVal('deckess:1:key')).toBeCloseTo(9 / 11, 5);
    expect(deckEssVal('deckess:1:integrated')).toBeCloseTo(0.8, 5);
    at([deck({ player: 1, positionSec: 5, onAir: false })], { 1: 0 });
    expect(deckEssVal('deckess:1:momentary')).toBe(0);
    at([deck({ player: 1, positionSec: 5, onAir: false })], { 1: 0 }, performance.now(), false);   // no mixer to say: heard
    expect(deckEssVal('deckess:1:momentary')).toBeGreaterThan(0);
  });

  it('read 0 for a deck that plays no analysed set-list song and has nothing from the player', () => {
    at([deck({ player: 1, positionSec: 5 }), deck({ player: 2, positionSec: 5 })], { 1: null, 2: 0 });
    expect(deckEssVal('deckess:1:momentary')).toBe(0);
    expect(deckEssState(useDeckSync.getState().snap!.decks[0])).toBeNull();
    setEssSongForTest(useApp.getState().songs[0].id, null);
    expect(deckEssVal('deckess:2:momentary')).toBe(0);
  });

  it('DECK· follows the deck DECK SYNC follows, held through a blend with FOLLOW off', () => {
    at([deck({ player: 1, positionSec: 2.5 }), deck({ player: 2, positionSec: 7.5, onAir: false })], { 1: 0, 2: 1 });
    expect(deckEssVal('deckess:f:key')).toBeCloseTo(9 / 11, 5);                  // deck 1 alone on air
    at([deck({ player: 1, positionSec: 2.6 }), deck({ player: 2, positionSec: 7.6, onAirForMs: 500 })], { 1: 0, 2: 1 });
    expect(deckEssVal('deckess:f:key')).toBeCloseTo(9 / 11, 5);                  // the blend: deck 2's fader opens, DECK· stays on 1
    useDeckSync.setState({ following: 2 });
    expect(deckEssVal('deckess:f:key')).toBeCloseTo(2 / 11, 5);
  });

  it('are listed for the followed deck and each deck on the network', () => {
    expect(deckEssRouteSources()).toHaveLength(deckEssFeatures().length);
    at([deck({ player: 1 }), deck({ player: 2 })], {});
    const src = deckEssRouteSources();
    expect(src).toHaveLength(deckEssFeatures().length * 3);
    expect(src.find((s) => s.v === 'deckess:2:key')).toMatchObject({ name: 'DECK 2·KEY', group: 'deck essentia' });
    expect(routeSources().some((s) => s.v === 'deckess:f:onset')).toBe(true);
  });

  it('ROUTING streams while a deck plays, with StruKture\'s own transport stopped', () => {
    expect(routingStreaming(false)).toBe(false);
    at([deck({ player: 1, playing: true })], {});
    expect(routingStreaming(false)).toBe(true);
    at([deck({ player: 1, playing: false })], {});
    expect(routingStreaming(false)).toBe(false);
    at([deck({ player: 1, playing: true, seenAgeMs: 5000 })], {});                 // a deck not heard for 5 s
    expect(routingStreaming(false)).toBe(false);
  });

  it('read ESSENTIA\'s analysis of an analysed song first — the player\'s own key and waveform do not replace it', () => {
    rememberVisualForTest(visual('t1'));
    at([deck({ player: 1, positionSec: 2.5, track: { trackKey: 't1', waveform: '3band', key: '3B', title: 'Night Drive' } as DjDeck['track'] })], { 1: 0 });
    expect(deckEssVal('deckess:1:key')).toBeCloseTo(9 / 11, 5);                  // A, not 3B's D♭
    expect(deckEssVal('deckess:1:momentary')).toBeCloseTo(0.25, 1);
    expect(deckEssMeter(useDeckSync.getState().snap!.decks[0], 'momentary').source).toBe('essentia');
    expect(deckEssReadout(useDeckSync.getState().snap!.decks[0])).toMatchObject({ source: 'essentia', key: 'A minor', bpm: '128.0' });
  });

  it('give ESSENTIA\'s tempo at the deck\'s pitch', () => {
    at([deck({ player: 1, positionSec: 2.5, pitchPercent: 5, effectiveBpm: 134.4 })], { 1: 0 });
    expect(deckEssVal('deckess:1:bpm', useDeckSync.getState().snapAt)).toBeCloseTo((128 * 1.05 - 60) / 140, 5);
  });
});

/** a 10 s player waveform, 10 columns a second: loud (0.5) for 5 s, then half as loud; all bass, one hit at 3 s */
const visual = (key: string): DeckVisual => {
  const n = 100;
  const height = Float32Array.from({ length: n }, (_, i) => (i < 50 ? 0.5 : 0.25));
  const low = Float32Array.from({ length: n }, (_, i) => (i === 30 ? 1 : 0.1));
  return { key, source: 'player', style: '3band', perSecond: 10, n, height, low, mid: new Float32Array(n), high: new Float32Array(n),
    beats: Array.from({ length: 20 }, (_, i) => i * 0.5), bars: [0, 2, 4, 6, 8], durationSec: 10 };
};

describe('PLAYER FALLBACK: a track ESSENTIA has no audio of', () => {
  const play = (o: Partial<DjDeck> = {}) => {
    rememberVisualForTest(visual('t1'));
    // a fixed start, not the clock's: at some readings (now + 1000) − now is a hair under 1000, and a hit at 3 s is not there yet
    at([deck({ player: 1, positionSec: 2, track: { trackKey: 't1', waveform: '3band', key: '8A', title: 'Not In The Set' } as DjDeck['track'], ...o })], { 1: null }, 10000);
    return useDeckSync.getState().snapAt;
  };

  it('reads rekordbox\'s key — Camelot, classic or Open Key', () => {
    expect(parseTrackKey('8A')).toEqual({ key: 9, scale: 1 });                     // A minor
    expect(parseTrackKey('8B')).toEqual({ key: 0, scale: 0 });                     // C major
    expect(parseTrackKey('4A')).toEqual({ key: 5, scale: 1 });                     // F minor
    expect(parseTrackKey('12B')).toEqual({ key: 4, scale: 0 });                    // E major
    expect(parseTrackKey('Am')).toEqual({ key: 9, scale: 1 });
    expect(parseTrackKey('F#')).toEqual({ key: 6, scale: 0 });
    expect(parseTrackKey('Bbm')).toEqual({ key: 10, scale: 1 });
    expect(parseTrackKey('D♭ minor')).toEqual({ key: 1, scale: 1 });
    expect(parseTrackKey('CM')).toEqual({ key: 0, scale: 0 });
    expect(parseTrackKey('1m')).toEqual({ key: 9, scale: 1 });                     // Open Key: A minor
    expect(parseTrackKey('2d')).toEqual({ key: 7, scale: 0 });                     // G major
    expect([parseTrackKey(''), parseTrackKey('13A'), parseTrackKey('H'), parseTrackKey(undefined)]).toEqual([null, null, null, null]);
  });

  it('gives the key, the tempo, the grid and the hits from the player', () => {
    const t0 = play();
    const d = useDeckSync.getState().snap!.decks[0];
    expect(deckEssState(d)).toBeNull();
    expect(deckEssVal('deckess:1:key', t0)).toBeCloseTo(9 / 11, 5);               // 8A: A minor
    expect(deckEssVal('deckess:1:scale', t0)).toBe(1);
    expect(deckEssVal('deckess:1:keyStrength', t0)).toBe(1);
    expect(deckEssVal('deckess:1:bpm', t0)).toBeCloseTo((128 - 60) / 140, 5);      // the deck's tempo
    expect(deckEssVal('deckess:1:beatPhase', t0 + 250)).toBeCloseTo(0.5, 2);       // 2.25 s: halfway to the next beat
    expect(deckEssVal('deckess:1:beat', t0 + 50)).toBeCloseTo(0.5, 2);             // 50 ms after the beat at 2 s
    expect(deckEssVal('deckess:1:beatConfidence', t0)).toBe(1);
    expect(deckEssVal('deckess:1:onset', t0)).toBe(0);
    expect(deckEssVal('deckess:1:onset', t0 + 1000)).toBe(1);                      // the hit at 3 s
    expect(deckEssVal('deckess:1:onset', t0 + 1075)).toBeCloseTo(0.5, 2);
    expect(deckEssReadout(d)).toEqual({ source: 'player', key: 'A minor · 8A', bpm: '128.0' });
  });

  it('gives the loudness from the waveform\'s level against the track\'s loud parts, and the bands\' balance as CENTROID', () => {
    const t0 = play();
    expect(deckEssVal('deckess:1:rms', t0)).toBeCloseTo(1, 5);                     // 2 s: at the track's loud level
    expect(deckEssVal('deckess:1:momentary', t0)).toBeCloseTo(1, 5);
    expect(deckEssVal('deckess:1:integrated', t0)).toBeCloseTo(0.75, 5);           // the whole track: 0.375 of 0.5
    expect(deckEssVal('deckess:1:rms', t0 + 5000)).toBeCloseTo(0.5, 5);            // 7 s: half as loud
    expect(deckEssVal('deckess:1:shortTerm', t0 + 4000)).toBeCloseTo(5 / 6, 2);    // 3–6 s: two loud seconds, one quiet
    expect(deckEssVal('deckess:1:range', t0)).toBeCloseTo(0.5, 2);                  // the track: loud to half as loud
    expect(deckEssVal('deckess:1:centroid', t0)).toBeCloseTo(0.1, 5);              // all bass: dark
  });

  it('a playhead a float error past a column\'s edge reads the same window (snapAt + 4000 − snapAt is 4000.0000000000073 here)', () => {
    rememberVisualForTest(visual('t1'));
    const t0 = 63809.687243292945;   // (t0 + 4000) − t0 !== 4000 in doubles
    expect((t0 + 4000) - t0).not.toBe(4000);
    at([deck({ player: 1, positionSec: 2, track: { trackKey: 't1', waveform: '3band', key: '8A', title: 'Not In The Set' } as DjDeck['track'] })], { 1: null }, t0);
    expect(deckEssVal('deckess:1:shortTerm', t0 + 4000)).toBeCloseTo(5 / 6, 5);    // 3–6 s, never the column at 6 s too
  });

  it('reads 0 for what needs the audio, and for everything when PLAYER FALLBACK is off', () => {
    const t0 = play();
    const d = useDeckSync.getState().snap!.decks[0];
    expect(deckEssVal('deckess:1:pitch', t0)).toBe(0);
    expect(deckEssMeter(d, 'chroma3').source).toBeNull();
    expect(deckEssMeter(d, 'momentary').source).toBe('player');
    useSettings.getState().update('essentia', { ...ESSENTIA_DEFAULTS, deckFallback: false });
    for (const id of ['key', 'bpm', 'momentary', 'onset', 'beatPhase']) expect(deckEssVal(`deckess:1:${id}`, t0)).toBe(0);
    expect(deckEssReadout(d)).toEqual({ source: 'none', key: '—', bpm: '—' });
  });

  it('goes quiet when the deck pauses — its key, loudness over the track, beat phase and tempo stay', () => {
    const t0 = play({ playing: false });
    expect(deckEssVal('deckess:1:momentary', t0)).toBe(0);
    expect(deckEssVal('deckess:1:onset', t0 + 1000)).toBe(0);
    expect(deckEssVal('deckess:1:key', t0)).toBeCloseTo(9 / 11, 5);
    expect(deckEssVal('deckess:1:integrated', t0)).toBeCloseTo(0.75, 5);
    expect(deckEssVal('deckess:1:bpm', t0)).toBeGreaterThan(0);
  });
});
