/**
 * ESSENTIA on the decks [0.35.1, 0.35.5]: every DJ deck gives Essentia's features at its own playhead and pitch —
 * DECK·KEY, DECK·MOMENTARY, DECK·BEAT PHASE, DECK 2·ONSET, MIX·CENTROID … — with FOLLOW on or off, both tracks of a
 * blend at once, and for any track the DJ loads, in the set list or not.
 *
 * Where each value comes from:
 * - ESSENTIA's own analysis first: a set-list song ESSENTIA has analysed (ANALYZE SONG / ALL) gives every feature
 *   from its audio, at the deck's playhead — its tempo at the deck's pitch;
 * - the player only as a fallback (PLAYER FALLBACK, on unless switched off) [0.35.5], for a track ESSENTIA has no audio of (not in the set list, or not analysed
 *   yet), and only what the player can tell: ONSET from rekordbox's waveform hits, BEAT PULSE / BEAT PHASE from its
 *   beat grid, BPM the deck's tempo, KEY / MINOR from rekordbox's key (8A, Am …), the loudness — RMS, MOMENTARY
 *   (400 ms), SHORT-TERM (3 s), INTEGRATED (the whole track), RANGE (how far the track's loudness moves) — from its
 *   waveform's level against the track's loud parts, and CENTROID from its bands' balance (a brightness). The rest (pitch, chroma, dissonance …) needs the
 *   audio and reads 0 until the song is analysed.
 *
 * The same rules as the DECK· waveform sources (deckWave.ts): DECK· is the deck DECK SYNC follows (held through a blend
 * with FOLLOW off), a number is that player, AHEAD reads ahead of the playhead, and a deck that is paused or faded out
 * goes quiet — but its key, loudness over the track, beat phase and tempo stay: they belong to the track, not the moment.
 */
import { useSettings } from '@/settings/settings';
import { normalizeDeckSync } from '@/settings/deckSyncConfig';
import { normalizeEssentia } from '@/settings/essentiaConfig';
import { deckLabel, isMixPlayer, type DeckMatch, type DjDeck } from './deckMatch';
import { useDeckSync } from './deckSync';
import { visualFor, type DeckVisual } from './deckVisual';
import { deckForSel, deckPositionNow, deckSongId, deckVisualKey, gridPhase, hitPulse, sampleWave, waveHits, type DeckClockReading, type DeckRouteSource, type DeckSel } from './deckWave';
import { NO_EVENTS, deckHitEvents, timeEvents, type EventList } from './gateEvents';
import { ESS_FEATURES, NOTE_NAMES, ensureEssSong, essFeature, essNorm, essSmooth, essSong, essSourceKey, essSourceSlug, songValue, type EssFeature, type EssSong } from './essentia';

export const DECK_ESS_PREFIX = 'deckess:';

/** the fallback: what the player gives for a track ESSENTIA has no audio of */
const PLAYER_GIVES = new Set(['onset', 'onsetStrength', 'beat', 'beatPhase', 'bpm', 'beatConfidence', 'key', 'scale', 'keyStrength', 'rms', 'momentary', 'shortTerm', 'integrated', 'range', 'centroid']);
/** the track's, not the moment's: they stay while the deck is paused or faded out */
const STAYS = new Set(['key', 'scale', 'keyStrength', 'integrated', 'range', 'beatPhase', 'bpm', 'beatConfidence']);
/** a name of its own where the waveform sources already have one (DECK·BEAT is the beat's phase there) */
const LABELS: Record<string, string> = { beat: 'BEAT PULSE' };

let ids: Set<string> | null = null;
/** the Essentia features a deck gives (all of them) — read on first use, never at load: routing.ts imports this
 * module, and essentia.ts can be mid-load when routing is reached through an import cycle */
export function deckEssFeatures(): EssFeature[] { return ESS_FEATURES; }
const isDeckFeature = (id: string) => (ids ??= new Set(deckEssFeatures().map((f) => f.id))).has(id);
export const deckEssLabel = (id: string): string => LABELS[id] ?? essFeature(id)?.label ?? id.toUpperCase();

export const deckEssKey = (sel: DeckSel, id: string): string => `${DECK_ESS_PREFIX}${sel}:${id}`;

export function parseDeckEss(key: string): { sel: DeckSel; id: string } | null {
  if (!key.startsWith(DECK_ESS_PREFIX)) return null;
  const [sel, id] = key.slice(DECK_ESS_PREFIX.length).split(':');
  if (!isDeckFeature(id)) return null;
  if (sel === 'f') return { sel: 'f', id };
  const n = Number(sel);
  return Number.isInteger(n) && n > 0 ? { sel: n, id } : null;
}

/** DECK·KEY for the followed deck; DECK 2·KEY, MIX·KEY, MIX 2·KEY for one deck. */
export function deckEssName(sel: DeckSel, id: string): string {
  const label = deckEssLabel(id);
  if (sel === 'f') return `DECK·${label}`;
  return isMixPlayer(sel) ? `${deckLabel(sel)}·${label}` : `DECK ${sel}·${label}`;
}

/** The address part of an automatic route: deck_key, deck2_onset_strength, deck_mix_momentary, deck_beat_pulse. */
export function deckEssSlug(key: string): string {
  const p = parseDeckEss(key);
  if (!p) return 'deck';
  const who = p.sel === 'f' ? '' : isMixPlayer(p.sel) ? `_${deckLabel(p.sel).toLowerCase().replace(/\s+/g, '')}` : String(p.sel);
  const part = LABELS[p.id] ? LABELS[p.id].toLowerCase().replace(/[^a-z0-9]+/g, '_') : essSourceSlug(essSourceKey(p.id)).replace(/^ess_/, '');
  return `deck${who}_${part}`;
}

// ---------- the key rekordbox gives

// Camelot: 1A = A♭ minor … 12A = D♭ minor; 1B = B major … 12B = E major (pitch classes, C = 0)
const CAMELOT_MINOR = [8, 3, 10, 5, 0, 7, 2, 9, 4, 11, 6, 1];
const CAMELOT_MAJOR = [11, 6, 1, 8, 3, 10, 5, 0, 7, 2, 9, 4];
const LETTERS: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };

/**
 * A track key as the player shows it — rekordbox's Camelot (8A, 11B), classic (Am, F#, Bbm, D♭ minor) or Open Key
 * (1m = A minor, 1d = C major) — as a pitch class (C = 0) and a scale (0 major, 1 minor); null when it is none of these.
 */
export function parseTrackKey(text: string | undefined | null): { key: number; scale: 0 | 1 } | null {
  const s = (text ?? '').trim();
  const camelot = /^(\d{1,2})\s*([AB])$/i.exec(s);
  if (camelot) {
    const n = Number(camelot[1]);
    if (n < 1 || n > 12) return null;
    const minor = camelot[2].toUpperCase() === 'A';
    return { key: (minor ? CAMELOT_MINOR : CAMELOT_MAJOR)[n - 1], scale: minor ? 1 : 0 };
  }
  const open = /^(\d{1,2})\s*([md])$/i.exec(s);
  if (open) {
    const n = Number(open[1]);
    if (n < 1 || n > 12) return null;
    const minor = open[2].toLowerCase() === 'm';
    return { key: ((minor ? 9 : 0) + 7 * (n - 1)) % 12, scale: minor ? 1 : 0 };
  }
  const classic = /^([A-G])\s*([#♯b♭]?)\s*(m|min|minor|maj|major)?$/i.exec(s);
  if (!classic) return null;
  let pc = LETTERS[classic[1].toUpperCase()];
  if (classic[2] === '#' || classic[2] === '♯') pc += 1;
  if (classic[2] === 'b' || classic[2] === '♭') pc -= 1;
  // m / min / minor is minor; M, maj, major and no suffix major
  const minor = !!classic[3] && classic[3] !== 'M' && /^m(in(or)?)?$/i.test(classic[3]);
  return { key: ((pc % 12) + 12) % 12, scale: minor ? 1 : 0 };
}

// ---------- the player's waveform as levels

interface LevelStats { loud: number; whole: number; range: number }
const levelStats = new WeakMap<DeckVisual, LevelStats>();

/**
 * The track's loud level (98th percentile of its non-silent columns) and, against it, its mean level (INTEGRATED) and
 * how far its loudness moves (RANGE — as EBU's loudness range: the 10th to the 95th percentile of its 3 s levels).
 */
function statsOf(v: DeckVisual): LevelStats {
  let s = levelStats.get(v);
  if (!s) {
    const step = Math.max(1, Math.floor(v.n / 4000));
    const vals: number[] = [];
    let sum = 0, cnt = 0;
    for (let i = 0; i < v.n; i += step) { const h = v.height[i]; if (h > 0.01) { vals.push(h); sum += h; cnt++; } }
    vals.sort((a, b) => a - b);
    const loud = vals.length ? Math.max(0.05, vals[Math.min(vals.length - 1, Math.floor(vals.length * 0.98))]) : 1;
    const short: number[] = [];
    const dur = v.n / v.perSecond;
    for (let t = Math.min(3, dur); t <= dur; t += 1) { const m = meanLevel(v, t - 3, t); if (m > 0.01) short.push(m); }
    short.sort((a, b) => a - b);
    const at = (p: number) => short[Math.min(short.length - 1, Math.floor(short.length * p))];
    s = { loud, whole: cnt ? Math.min(1, sum / cnt / loud) : 0, range: short.length > 1 ? Math.min(1, (at(0.95) - at(0.1)) / loud) : 0 };
    levelStats.set(v, s);
  }
  return s;
}

/** A time as a column position; within a millionth of a column of a whole one it is that column, so a playhead a float
 *  error past a column's edge (6.000000000000007 s from a snapAt + 4000 − snapAt) does not take in the next column. */
function columnAt(t: number, perSecond: number): number {
  const x = t * perSecond;
  const r = Math.round(x);
  return Math.abs(x - r) < 1e-6 ? r : x;
}

/** The mean height over [t0, t1). */
function meanLevel(v: DeckVisual, t0: number, t1: number): number {
  const a = Math.max(0, Math.floor(columnAt(t0, v.perSecond))), z = Math.min(v.n, Math.ceil(columnAt(t1, v.perSecond)));
  if (z <= a) return 0;
  let s = 0;
  for (let i = a; i < z; i++) s += v.height[i];
  return s / (z - a);
}

const clamp01 = (x: number) => (Number.isFinite(x) ? Math.min(1, Math.max(0, x)) : 0);

/** A feature from the player at `pos` (0–1), or null when the player has nothing for it. */
export function playerValue(id: string, d: Pick<DjDeck, 'effectiveBpm' | 'track'>, v: DeckVisual | null, pos: number): number | null {
  if (id === 'key' || id === 'scale' || id === 'keyStrength') {
    const k = parseTrackKey(d.track?.key);
    if (!k) return null;
    return id === 'key' ? essNorm('key', k.key) : id === 'scale' ? k.scale : 1;
  }
  if (id === 'bpm') return d.effectiveBpm > 0 ? essNorm('bpm', d.effectiveBpm) : null;
  if (!v) return null;
  const { loud, whole, range } = statsOf(v);
  switch (id) {
    case 'onset': return hitPulse(waveHits(v), pos, 0.15);
    case 'onsetStrength': {
      const rise = sampleWave(v, pos).level - meanLevel(v, pos - 0.1, pos - 0.02);
      return clamp01((rise / loud) * 2);
    }
    case 'beat': {
      const last = lastAtOrBefore(v.beats, pos);
      return last === null ? 0 : clamp01(1 - (pos - last) / 0.1);
    }
    case 'beatPhase': return gridPhase(v.beats, pos);
    case 'beatConfidence': return v.beats.length > 4 ? 1 : 0;
    case 'rms': return clamp01(sampleWave(v, pos).level / loud);
    case 'momentary': return clamp01(meanLevel(v, pos - 0.4, pos) / loud);
    case 'shortTerm': return clamp01(meanLevel(v, pos - 3, pos) / loud);
    case 'integrated': return whole;
    case 'range': return range;
    case 'centroid': {
      // the bands' balance as a brightness: all lows 0.1, all mids 0.45, all highs 1
      const w = sampleWave(v, pos, 0.05);
      const tot = w.low + w.mid + w.high;
      return tot > 1e-4 ? clamp01((0.1 * w.low + 0.45 * w.mid + 1 * w.high) / tot) : 0;
    }
    default: return null;
  }
}

function lastAtOrBefore(xs: readonly number[], t: number): number | null {
  let lo = 0, hi = xs.length;
  while (lo < hi) { const m = (lo + hi) >> 1; if (xs[m] <= t) lo = m + 1; else hi = m; }
  return lo > 0 ? xs[lo - 1] : null;
}

// ---------- a deck

export type DeckEssSource = 'essentia' | 'player' | null;

interface DeckNow { d: DjDeck; song: EssSong | null; v: DeckVisual | null; pos: number; audible: boolean }

function deckNow(d: DjDeck, nowMs: number): DeckNow {
  const { snap, snapAt, matches } = useDeckSync.getState();
  const songId = deckSongId(d, matches[d.player]);
  const song = songId ? essSong(songId) : null;
  if (songId && !song) void ensureEssSong(songId);
  const vKey = deckVisualKey(d, songId);
  const v = vKey ? visualFor(vKey) : null;
  const aheadSec = d.playing ? normalizeDeckSync(useSettings.getState().set.deckSync).waveAheadMs / 1000 : 0;
  return { d, song, v, pos: deckPositionNow(d, snapAt, nowMs) + aheadSec, audible: d.playing && (!!d.mix || !snap?.mixerPresent || d.onAir) };
}

/** Where a deck's feature comes from now: its ESSENTIA analysis, else the player's fallback, else nowhere (it reads 0). */
export function deckEssSourceOf(id: string, n: Pick<DeckNow, 'song' | 'v' | 'd'>): DeckEssSource {
  if (n.song) return 'essentia';
  if (!PLAYER_GIVES.has(id) || !playerFallback()) return null;
  if (id === 'key' || id === 'scale' || id === 'keyStrength') return parseTrackKey(n.d.track?.key) ? 'player' : null;
  if (id === 'bpm') return n.d.effectiveBpm > 0 ? 'player' : null;
  return n.v ? 'player' : null;
}

/** PLAYER FALLBACK (ESSENTIA's setting) */
const playerFallback = (): boolean => normalizeEssentia(useSettings.getState().set.essentia).deckFallback;

/** The deck's tempo: ESSENTIA's of the song at the deck's pitch, else the player's. */
function deckBpm(n: Pick<DeckNow, 'song' | 'd'>): number {
  const essBpm = n.song?.file.bpm ?? 0;
  return essBpm > 0 ? essBpm * (1 + n.d.pitchPercent / 100) : n.d.effectiveBpm;
}

function valueNow(id: string, n: DeckNow): number {
  if (!n.audible && !STAYS.has(id)) return 0;
  const src = deckEssSourceOf(id, n);
  if (id === 'bpm' && src) return essNorm('bpm', deckBpm(n));
  if (src === 'essentia') return songValue(n.song!, id, n.pos);
  if (src === 'player') return playerValue(id, n.d, n.v, n.pos) ?? 0;
  return 0;
}

/**
 * A deck's ESSENTIA source as BEAT GATES' deck clock has the deck [0.45.0] — what an opening of a DECK n·RMS (…) route on
 * its own deck's grid carries: at the clock's playhead, heard as the clock plays the deck. A CDJ-3000's status can tell a
 * PLAY up to 200 ms after its packets do: read at the status, the beat the PLAY opens would carry 0 and an EDGES or NOTE
 * route would send nothing for it (the DECK· fix of 0.42.0, deckSourceValOn). Raw, not smoothed: the meters' smoother is
 * left alone. null when `key` is no ESSENTIA source of that deck.
 */
export function deckEssValOn(key: string, c: DeckClockReading, nowMs = performance.now()): number | null {
  const p = parseDeckEss(key);
  if (!p || p.sel !== c.sel) return null;
  const d = deckForSel(p.sel);
  if (!d) return null;
  const n = deckNow(d, nowMs);
  return valueNow(p.id, { ...n, v: c.v ?? n.v, pos: c.pos, audible: c.audible });
}

/**
 * The beats or onsets a DECK n·BEAT PULSE / ONSET GATE opens on [0.45.0]: ESSENTIA's lists of the song the deck plays,
 * else (PLAYER FALLBACK) the player's beat grid or the waveform's hits — in the deck's track seconds, as the deck clock
 * counts. NO_EVENTS while neither is there.
 */
export function deckEssEvents(sel: DeckSel, what: 'beat' | 'onset', visual: DeckVisual | null): EventList {
  const d = deckForSel(sel);
  if (!d) return NO_EVENTS;
  const n = deckNow(d, performance.now());
  const v = visual ?? n.v;
  const src = deckEssSourceOf(what, { ...n, v });
  if (src === 'essentia') return timeEvents(what === 'beat' ? n.song!.file.beats : n.song!.file.onsets, `ess-${what}`);
  if (src === 'player' && v) return what === 'beat' ? timeEvents(v.beats, 'grid-beat') : deckHitEvents(v);
  return NO_EVENTS;
}

/** A deck's Essentia source now, 0–1. */
export function deckEssVal(key: string, nowMs = performance.now()): number {
  const p = parseDeckEss(key);
  if (!p) return 0;
  const d = deckForSel(p.sel);
  if (!d) return 0;
  return essSmooth(key, p.id, valueNow(p.id, deckNow(d, nowMs)), nowMs);
}

/** What the ESSENTIA panel and essentia_status show of a deck: where its values come from, its key and tempo as text. */
export function deckEssReadout(d: DjDeck): { source: 'essentia' | 'player' | 'none'; key: string; bpm: string } {
  const n = deckNow(d, performance.now());
  const t = parseTrackKey(d.track?.key);
  const fallback = !n.song && playerFallback();
  const key = n.song
    ? n.song.keyIndex >= 0 ? `${NOTE_NAMES[n.song.keyIndex]} ${n.song.file.scale}` : '—'
    : fallback && t ? `${NOTE_NAMES[t.key]} ${t.scale ? 'minor' : 'major'} · ${d.track.key}` : '—';
  const bpm = n.song || fallback ? deckBpm(n) : 0;
  return { source: n.song ? 'essentia' : fallback && (n.v || t || d.effectiveBpm > 0) ? 'player' : 'none', key, bpm: bpm > 0 ? bpm.toFixed(1) : '—' };
}

/** A deck's feature now (0–1) and where it comes from, for the panel's meters. */
export function deckEssMeter(d: DjDeck, id: string, nowMs = performance.now()): { value: number; source: DeckEssSource } {
  const n = deckNow(d, nowMs);
  return { value: valueNow(id, n), source: deckEssSourceOf(id, n) };
}

/** ROUTING's per-deck Essentia sources: the followed deck's always, each deck DECK SYNC sees now under its own name. */
export function deckEssRouteSources(): DeckRouteSource[] {
  const sels: DeckSel[] = ['f', ...(useDeckSync.getState().snap?.decks ?? []).map((d) => d.player)];
  return sels.flatMap((sel) => deckEssFeatures().map((f) => ({ v: deckEssKey(sel, f.id), name: deckEssName(sel, f.id), color: f.color, group: 'deck essentia' })));
}

/** The set-list song a deck plays and whether ESSENTIA has analysed it (null: the deck plays no set-list song). */
export function deckEssState(d: DjDeck): { songId: string; analysed: boolean } | null {
  const songId = deckSongId(d, useDeckSync.getState().matches[d.player]);
  return songId ? { songId, analysed: !!essSong(songId) } : null;
}

/** Load the ESSENTIA analysis of every song on a deck (once each; ANALYZE SONG / ALL loads it fresh). */
export function ensureDeckEssentia(decks: readonly DjDeck[], matches: Record<number, DeckMatch | null>): void {
  for (const d of decks) {
    const songId = deckSongId(d, matches[d.player]);
    if (songId && !essSong(songId)) void ensureEssSong(songId);
  }
}

useDeckSync.subscribe((s, p) => { if (s.snap && (s.snap !== p.snap || s.matches !== p.matches)) ensureDeckEssentia(s.snap.decks ?? [], s.matches); });
