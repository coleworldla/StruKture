/**
 * Make a route from a live value [0.42.0] (D10) — what the route menu (fe/shell/RouteFromValueMenu.tsx) offers when a
 * value that is a ROUTING source is right-clicked: REALTIME's lanes and dots, a KEYFRAMES or SIGNAL NOTES lane, ESSENTIA's
 * meters, a DECK VIEWER deck, a LIVE ANALYSIS band, ROUTING's own readout. A plan says what + ROUTE would make of the
 * source as OSC, MIDI CC, MIDI NOTE or DMX — the automatic address, the destination, the scope, and for a MIDI NOTE route
 * from a source nothing opens the GATE draft (every beat, ½ beat) — before anything is made; addRouteFrom then makes it
 * with addMapping (its one LOG line ends `(from REALTIME)`) and flashes it in ROUTING.
 *
 * Scope: a source that lives only now — the decks, the REALTIME capture and plugin lanes, LIVE ANALYSIS's bands, ESSENTIA
 * while LISTEN hears — and the ON· sources follow whatever song plays: ALL. A song's own (its lanes, its analysis): SONG.
 * No song active: ALL.
 */
import type { RouteMenuFrom } from '@/shell/routeMenuStore';
import { addMapping, autoAddressFor, defaultTarget, mappings, ON_PREFIX, parseDmxAddr, parseMidiAddr, routeSources, type Mapping, type RouteKindChoice, type RouteSource } from './routing';
import { compileGate, newGateDraft, opensWords, type RouteGate } from './routeGate';
import { midiNoteAddr, nextFreeNote, NOTE_DEFAULT_CH1, NOTE_DEFAULT_NOTE } from './noteOut';
import { DECK_PREFIX } from './deckWave';
import { DECK_ESS_PREFIX } from './deckEssentia';
import { EXT_PREFIX } from './analyzers';
import { ESS_PREFIX, essLive } from './essentia';
import { E } from './state';
import { showInApp } from './mcpView';
import { useApp } from '@/store/app';   // read inside functions only

export type RouteFromKind = RouteKindChoice;
/** the menu's four kinds, in its order */
export const ROUTE_FROM_KINDS: readonly RouteFromKind[] = ['OSC', 'MIDI CC', 'MIDI NOTE', 'DMX'];

/** A source that lives only now (the decks, RT· and plugin lanes, LIVE ANALYSIS's bands, ESSENTIA while LISTEN hears). */
export function routeFromLive(src: Pick<RouteSource, 'v'>, from: RouteMenuFrom): boolean {
  const v = src.v;
  return v.startsWith(DECK_PREFIX) || v.startsWith(DECK_ESS_PREFIX) || v.startsWith('rt:') || v.startsWith(EXT_PREFIX)
    || (v.startsWith('an:') && from === 'LIVE ANALYSIS') || (v.startsWith(ESS_PREFIX) && essLive());
}

/** ALL for live-only sources (deck:, deckess:, rt:, ext:, an: from LIVE ANALYSIS, ess: while essLive()), for on:, and with no song; else SONG */
export function routeFromScope(src: Pick<RouteSource, 'v'>, from: RouteMenuFrom): 'song' | 'all' {
  return !E.songId || routeFromLive(src, from) || src.v.startsWith(ON_PREFIX) ? 'all' : 'song';
}

export interface RouteFromPlan {
  addr: string;
  target: string;
  scope: 'song' | 'all';
  /** a MIDI NOTE route from a source that opens no GATE of its own: the editor's draft (every beat, ½ beat); else null */
  gate: RouteGate | null;
  /** the menu item: `OSC · TouchDesigner · every song`, `MIDI NOTE 36 · ch 10 · each kick` … */
  text: string;
  /** the item's hover help */
  help: string;
}

/** What addRouteFrom would make of `src` as `kind` now — the address addMapping gives it, before it is made. */
export function routeFromPlan(src: RouteSource, kind: RouteFromKind, from: RouteMenuFrom): RouteFromPlan {
  const scope = routeFromScope(src, from);
  const target = defaultTarget();
  const taken = mappings();
  // addMapping's own address: a SONG route carries its song's segment, an every-song one its destination's ALL LEVEL
  const row = { curve: src.v, src: src.name, target, songId: scope === 'song' ? E.songId : null };
  const addr = kind === 'MIDI NOTE'
    ? midiNoteAddr(nextFreeNote(taken, NOTE_DEFAULT_CH1 - 1, NOTE_DEFAULT_NOTE), NOTE_DEFAULT_CH1)
    : autoAddressFor({ ...row, kind: kind === 'MIDI CC' ? 'MIDI' : kind }, taken);
  // a MIDI NOTE route plays one note per GATE opening: a level source opens nothing of its own, so it gets the draft
  const note = { curve: src.v, src: src.name, kind: 'MIDI' as const, addr };
  const gate = kind === 'MIDI NOTE' && !compileGate(note)?.trigger ? newGateDraft(note) : null;
  const song = scope === 'song' ? useApp.getState().songs.find((s) => s.id === E.songId)?.name ?? 'the active song' : '';
  const scopeText = scope === 'song' ? `for ${song} only` : routeFromLive(src, from) ? 'for every song (a live source)' : 'for every song';
  const scopeWord = scope === 'song' ? 'this song only' : 'every song';
  const name = src.name;
  if (kind === 'OSC') {
    return { addr, target, scope, gate, text: `OSC · ${target} · ${scopeWord}`,
      help: `Add an OSC route from ${name} to ${target} at its automatic address, ${scopeText}. It flashes in ROUTING.` };
  }
  if (kind === 'MIDI CC') {
    return { addr, target, scope, gate, text: `${addr} · ${scopeWord}`,
      help: `Add a MIDI CC route from ${name}: its value as CC ${parseMidiAddr(addr)?.cc ?? '?'} on channel 1, ${scopeText}. It flashes in ROUTING.` };
  }
  if (kind === 'MIDI NOTE') {
    const opens = opensWords(compileGate({ ...note, ...(gate ? { gate } : {}) })?.trigger ?? null);
    return { addr, target, scope, gate, text: `${addr} · ${opens}`,
      help: `Add a MIDI NOTE route from ${name}: a note at each GATE opening (${opens}), velocity from the value, ${scopeText}. Notes are never sent while Settings › MIDI › Output device is None.` };
  }
  const slot = parseDmxAddr(addr);
  return { addr, target, scope, gate, text: `DMX · ${addr} · ${scopeWord}`,
    help: `Add a DMX route from ${name} on Art-Net U${slot?.universe ?? 1} · Ch ${slot?.ch ?? 1}, ${scopeText}. It broadcasts Art-Net as soon as it is on.` };
}

/** addMapping(E.songId, { source, kind, gate, all, by: `from ${from}` }), then the new route flashes in ROUTING. */
export function addRouteFrom(src: RouteSource, kind: RouteFromKind, from: RouteMenuFrom): Mapping {
  const plan = routeFromPlan(src, kind, from);
  const m = addMapping(E.songId, { source: src, kind, ...(plan.gate ? { gate: plan.gate } : {}), all: plan.scope === 'all', by: `from ${from}` });
  void showInApp({ route: m.id });
  return m;
}

/** The routable source with this key, as ROUTING's picker lists it; null when it is not listed (now). */
export function sourceForKey(key: string): RouteSource | null {
  return routeSources().find((s) => s.v === key) ?? null;
}

/**
 * The sources a right-clicked value offers, in the order given — those not listed now (a deck gone, a plugin off) left
 * out — and which of them the menu starts on (`pickKey`, else the first).
 */
export function routeMenuSources(keys: readonly string[], pickKey?: string): { sources: RouteSource[]; pick: number } {
  const all = routeSources();
  const sources = keys.map((k) => all.find((s) => s.v === k)).filter((s): s is RouteSource => !!s);
  const pick = pickKey ? Math.max(0, sources.findIndex((s) => s.v === pickKey)) : 0;
  return { sources, pick };
}
