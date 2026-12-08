/**
 * DECK VIEWER data: each deck's waveform and beat grid, in one drawable form whatever it came from —
 * the player itself (CDJ-3000 3-band, NXS2 colour or mono columns, 150 a second, read by the native
 * Pro DJ Link service from the player's database server) or, when the player sent none, StruKture's own
 * analysis of the set-list song the deck is playing (low / mid / high, 30 frames a second).
 */
import { create } from 'zustand';
import { invoke, isNative } from '@/bridge/juce';
import type { Analysis } from './analysis';
import { phrasesFrom, type DeckPhrase, type PhraseReply } from './deckPhrases';

export type WaveStyle = '3band' | 'color' | 'mono' | 'bands';

export interface DeckVisual {
  key: string;
  source: 'player' | 'strukture';
  style: WaveStyle;
  perSecond: number;
  n: number;
  /** 0–1 per column: the column's height */
  height: Float32Array;
  /** 3band / bands: the three frequency bands, 0–1 */
  low?: Float32Array;
  mid?: Float32Array;
  high?: Float32Array;
  /** color / mono: the column's colour, 0–1 */
  r?: Float32Array;
  g?: Float32Array;
  b?: Float32Array;
  /** beat times (s) and the bar starts among them */
  beats: number[];
  bars: number[];
  durationSec: number;
  /** rekordbox's phrases (Intro, Up, Chorus …) along the grid [0.37.0]; empty when the player sent none */
  phrases?: DeckPhrase[];
}

export interface TrackVisualReply {
  ok?: boolean;
  key?: string;
  durationSec?: number;
  style?: string;
  perSecond?: number;
  entryBytes?: number;
  data?: string;
  beats?: number[];
  beatInBar?: number[];
  /** rekordbox's phrase analysis [0.37.0] */
  phrases?: PhraseReply | null;
  filePath?: string;
  hasArt?: boolean;
}

function base64Bytes(text: string): Uint8Array {
  const bin = atob(text);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function barsOf(beats: number[], inBar: number[] | undefined): number[] {
  if (!inBar?.length) return beats.filter((_, i) => i % 4 === 0);
  return beats.filter((_, i) => inBar[i] === 1);
}

/** The player's columns (base64) as a drawable visual; null when there are none. */
export function decodePlayerVisual(reply: TrackVisualReply): DeckVisual | null {
  const style = reply.style as WaveStyle | undefined;
  if (!reply.data || !style || !['3band', 'color', 'mono'].includes(style)) return null;
  const bytes = base64Bytes(reply.data);
  const eb = reply.entryBytes || (style === '3band' ? 3 : style === 'color' ? 2 : 1);
  const n = Math.floor(bytes.length / eb);
  if (!n) return null;
  const height = new Float32Array(n);
  const beats = (reply.beats ?? []).filter(Number.isFinite);
  const base = { key: reply.key || '', source: 'player' as const, style, perSecond: reply.perSecond || 150, n, height, beats, bars: barsOf(beats, reply.beatInBar) };
  const durationSec = reply.durationSec || n / base.perSecond;
  const phrases = phrasesFrom(reply.phrases, beats, durationSec);
  if (phrases.length) Object.assign(base, { phrases });
  if (style === '3band') {
    const low = new Float32Array(n), mid = new Float32Array(n), high = new Float32Array(n);
    let max = 1;
    for (let i = 0; i < bytes.length; i++) if (bytes[i] > max) max = bytes[i];
    for (let i = 0; i < n; i++) {
      // the entries are low, mid, high [0.35.4]. Until 0.35.3 they were read as mid, high, low (as notes on the format
      // have it), which put the hi-hats in the low band and the bass in the mids: on real CDJ-3000 tracks the third
      // byte fires on every off-beat and dies within a 16th (the hats), the first is the loud sustained band with the
      // kick's long body (the lows), the second the kick's sharp attack (the mids).
      low[i] = bytes[i * 3] / max;
      mid[i] = bytes[i * 3 + 1] / max;
      high[i] = bytes[i * 3 + 2] / max;
      height[i] = Math.max(low[i], mid[i], high[i]);
    }
    return { ...base, durationSec, low, mid, high };
  }
  const r = new Float32Array(n), g = new Float32Array(n), b = new Float32Array(n);
  if (style === 'color') {
    for (let i = 0; i < n; i++) {
      const v = (bytes[i * 2] << 8) | bytes[i * 2 + 1];
      r[i] = ((v >> 13) & 7) / 7;
      g[i] = ((v >> 10) & 7) / 7;
      b[i] = ((v >> 7) & 7) / 7;
      height[i] = ((v >> 2) & 31) / 31;
    }
  } else {
    for (let i = 0; i < n; i++) {
      // three bits of whiteness over a dark blue, five bits of height
      const w = (bytes[i] >> 5) / 7;
      r[i] = 0.12 + 0.88 * w;
      g[i] = 0.36 + 0.64 * w;
      b[i] = 1;
      height[i] = (bytes[i] & 31) / 31;
    }
  }
  return { ...base, durationSec, r, g, b };
}

/** StruKture's own analysis of a set-list song as a 3-band visual (30 columns a second). */
export function analysisVisual(key: string, A: Pick<Analysis, 'C' | 'beats' | 'downbeats' | 'dur'>, perSecond = 30): DeckVisual | null {
  const lowC = A.C?.low, midC = A.C?.mid, highC = A.C?.high;
  if (!lowC?.length || !midC?.length || !highC?.length) return null;
  const n = Math.min(lowC.length, midC.length, highC.length);
  const peak = (a: Float32Array) => { let m = 1e-9; for (let i = 0; i < n; i++) if (a[i] > m) m = a[i]; return m; };
  const pl = peak(lowC), pm = peak(midC), ph = peak(highC);
  const low = new Float32Array(n), mid = new Float32Array(n), high = new Float32Array(n), height = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    low[i] = lowC[i] / pl;
    mid[i] = midC[i] / pm;
    high[i] = highC[i] / ph;
    height[i] = Math.max(low[i], mid[i], high[i]);
  }
  return { key, source: 'strukture', style: 'bands', perSecond, n, height, low, mid, high, beats: [...A.beats], bars: [...A.downbeats], durationSec: A.dur };
}

/** The visual's columns reduced to `cols` buckets (max of each), for the whole-track overview. */
export function overviewOf(v: DeckVisual, cols: number): DeckVisual {
  const n = Math.max(1, Math.min(cols, v.n));
  const pick = (src?: Float32Array) => {
    if (!src) return undefined;
    const out = new Float32Array(n);
    for (let c = 0; c < n; c++) {
      const a = Math.floor((c * v.n) / n), z = Math.max(a + 1, Math.floor(((c + 1) * v.n) / n));
      let m = 0;
      for (let i = a; i < z; i++) if (src[i] > m) m = src[i];
      out[c] = m;
    }
    return out;
  };
  // a colour is the loudest column's colour — the brightest red, green and blue of different columns would mix to pink
  const loudest = new Int32Array(n);
  for (let c = 0; c < n; c++) {
    const a = Math.floor((c * v.n) / n), z = Math.max(a + 1, Math.floor(((c + 1) * v.n) / n));
    let k = a;
    for (let i = a; i < z; i++) if (v.height[i] > v.height[k]) k = i;
    loudest[c] = k;
  }
  const colour = (src?: Float32Array) => (src ? Float32Array.from(loudest, (k) => src[k]) : undefined);
  return { ...v, n, perSecond: n / Math.max(1e-6, v.durationSec), height: pick(v.height)!, low: pick(v.low), mid: pick(v.mid), high: pick(v.high), r: colour(v.r), g: colour(v.g), b: colour(v.b) };
}

// ---- cache: one visual per track, fetched once

const visuals = new Map<string, DeckVisual>();
const overviews = new Map<string, DeckVisual>();
const inFlight = new Set<string>();
const MAX_VISUALS = 16;

export const useDeckVisuals = create<{ rev: number }>(() => ({ rev: 0 }));

function remember(v: DeckVisual): void {
  visuals.set(v.key, v);
  overviews.delete(v.key);
  while (visuals.size > MAX_VISUALS) {
    const oldest = visuals.keys().next().value as string;
    visuals.delete(oldest);
    overviews.delete(oldest);
  }
  useDeckVisuals.setState((s) => ({ rev: s.rev + 1 }));
}

export function visualFor(key: string): DeckVisual | null { return visuals.get(key) ?? null; }

export function overviewFor(key: string, cols = 600): DeckVisual | null {
  const v = visuals.get(key);
  if (!v) return null;
  const hit = overviews.get(key);
  if (hit) return hit;
  const o = overviewOf(v, cols);
  overviews.set(key, o);
  return o;
}

/** Ask the host for a player's waveform and grid (once per track). */
export async function loadPlayerVisual(player: number, key: string): Promise<void> {
  if (!key || visuals.has(key) || inFlight.has(key) || !isNative()) return;
  inFlight.add(key);
  try {
    const reply = await invoke<TrackVisualReply>('djLinkTrackVisual', [player]);
    // the deck may have loaded another track while the host answered: keep the columns only for the track they are of [0.40.0]
    const v = reply?.ok && reply.key === key ? decodePlayerVisual(reply) : null;
    if (v) remember(v);
  } catch { /* the deck changed or the host is older: the viewer keeps what it has */ }
  inFlight.delete(key);
}

/** StruKture's analysis of a set-list song as the deck's visual (the song is decoded or its analysis is cached). */
export async function loadSongVisual(songId: string): Promise<void> {
  const key = `song:${songId}`;
  if (visuals.has(key) || inFlight.has(key)) return;
  inFlight.add(key);
  try {
    const { analysisForSong } = await import('./songAnalysisLookup');
    const A = await analysisForSong(songId);
    const v = A ? analysisVisual(key, A) : null;
    if (v) remember(v);
  } catch { /* no analysis yet: the deck shows its position without a waveform */ }
  inFlight.delete(key);
}

/** test hook */
export function clearDeckVisuals(): void { visuals.clear(); overviews.clear(); inFlight.clear(); }
export function rememberVisualForTest(v: DeckVisual): void { remember(v); }
