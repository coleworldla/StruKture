/**
 * The decks' album art [0.37.0]: the cover rekordbox keeps with each track (240 × 240 where it has it), asked of the
 * player once per track as a deck loads it, for DECK VIEWER and DECK HISTORY. Kept by the track's key, so a track
 * moved to another deck — or played again later — shows its art at once.
 */
import { create } from 'zustand';
import { invoke, isNative } from '@/bridge/juce';
import type { DjDeck } from './deckMatch';
import { useDeckSync } from './deckSync';

interface ArtReply { ok?: boolean; key?: string; mime?: string; data?: string }

const art = new Map<string, string>();
const inFlight = new Set<string>();
const tried = new Map<string, number>();
const MAX_ART = 64;

export const useDeckArt = create<{ rev: number }>(() => ({ rev: 0 }));

/** A track's art as a data URL (null: none, or not fetched yet). */
export function artFor(key: string | null | undefined): string | null { return key ? art.get(key) ?? null : null; }

function remember(key: string, url: string): void {
  art.set(key, url);
  while (art.size > MAX_ART) art.delete(art.keys().next().value as string);
  useDeckArt.setState((s) => ({ rev: s.rev + 1 }));
}

/** Ask the host for a player's art (once per track; a miss is not asked again for 30 s). */
export async function loadDeckArt(player: number, key: string, nowMs = Date.now()): Promise<void> {
  if (!key || art.has(key) || inFlight.has(key) || !isNative()) return;
  if (nowMs - (tried.get(key) ?? -Infinity) < 30_000) return;
  tried.set(key, nowMs);
  inFlight.add(key);
  try {
    const r = await invoke<ArtReply>('djLinkTrackArt', [player]);
    // the deck may have loaded another track meanwhile: keep the art only for the track it belongs to
    if (r?.ok && r.data && r.key === key) remember(key, `data:${r.mime || 'image/jpeg'};base64,${r.data}`);
  } catch { /* an older host, or the deck went away */ }
  inFlight.delete(key);
}

/** Fetch the art of every deck that has some. */
export function ensureDeckArt(decks: readonly DjDeck[]): void {
  for (const d of decks) if (d.track?.hasArt && d.track.trackKey) void loadDeckArt(d.player, d.track.trackKey);
}

/** A small copy of a cover for DECK HISTORY (kept with the history): `size` px JPEG, or the cover itself without a canvas. */
export async function artThumb(dataUrl: string, size = 96): Promise<string> {
  if (typeof document === 'undefined' || typeof Image === 'undefined') return dataUrl;
  try {
    const img = new Image();
    img.src = dataUrl;
    await img.decode();
    const c = document.createElement('canvas');
    c.width = c.height = size;
    const g = c.getContext('2d');
    if (!g) return dataUrl;
    g.drawImage(img, 0, 0, size, size);
    return c.toDataURL('image/jpeg', 0.82);
  } catch {
    return dataUrl;
  }
}

/** test hooks */
export function rememberArtForTest(key: string, url: string): void { remember(key, url); }
export function clearDeckArtForTest(): void { art.clear(); inFlight.clear(); tried.clear(); }

// the art follows the decks whether or not DECK VIEWER is open (DECK HISTORY keeps it)
useDeckSync.subscribe((s, p) => { if (s.snap && s.snap !== p.snap) ensureDeckArt(s.snap.decks ?? []); });
