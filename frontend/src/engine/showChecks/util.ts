/**
 * Small pure helpers the SHOW CHECK area files share [0.39.0]: name lists, plurals, subjects and the
 * "stop the transport first" texts, so every finding reads the same way.
 */
import { parseTc, tcFps } from '@/time/smpte';
import type { ShowFix, ShowSubject } from '../showCheckStore';
import type { RawFinding, ShowRoute, ShowSong, Skip } from './types';

export function isSkip(r: RawFinding | Skip | null): r is Skip {
  return !!r && typeof (r as Skip).skip === 'string';
}

/** NOT CHECKED with this "why". */
export function skip(why: string, fix?: ShowFix): Skip {
  return fix ? { skip: why, fix } : { skip: why };
}

/**
 * Why a typed TC offset is not a timecode at `rate` (parseTc's reason), or null when StruKture reads it as meant. A
 * 29.97 DF label on a frame drop-frame skips — 00 or 01 at the top of a minute that is not a tenth, 01:05:00:00 — is
 * not wrong for the show: the song's start is read as typed (tcToSec, the way tcRanges and the Generator read every
 * offset), two frames before the house clock's first frame of that minute, so FOLLOW starts it there and timecode out
 * runs from it.
 */
export function offsetProblem(label: string, rate: string): string | null {
  const r = parseTc(label, rate);
  if (r.ok) return null;
  const m = /^(\d{1,2})[:;](\d{1,2})[:;](\d{1,2})[:;](\d{1,2})$/.exec(String(label ?? '').trim());
  const [h, mm, ss, ff] = m ? m.slice(1).map(Number) : [];
  const dropped = !!m && tcFps(rate).df && h < 24 && mm < 60 && ss === 0 && ff < 2 && mm % 10 !== 0;
  return dropped ? null : r.reason;
}

/** "1 song" / "3 songs"; `many` for an irregular plural. */
export function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

/** "A", "A and B", "A, B (+3 more)" — at most `max` names, the rest counted. */
export function nameList(names: readonly string[], max = 2): string {
  if (names.length <= 1) return names[0] ?? '';
  if (names.length === 2 && max >= 2) return `${names[0]} and ${names[1]}`;
  const shown = names.slice(0, max);
  const more = names.length - shown.length;
  return more > 0 ? `${shown.join(', ')} (+${more} more)` : `${shown.slice(0, -1).join(', ')} and ${shown[shown.length - 1]}`;
}

/** Why a fix button waits for the transport to stop (its data-help-disabled). */
export const STOP_FIRST = {
  music: 'Stop the transport first — it restarts the music.',
  song: 'Stop the transport first — it makes that song the active one.',
  djnet: 'Stop the transport first — it re-opens the DJ network.',
  heavy: 'Stop the transport first — it is a heavy job.',
} as const;

/** A song as a finding's subject (its chip runs `fix` when given). */
export function songSubject(s: Pick<ShowSong, 'id' | 'name'>, fix?: ShowFix, label = s.name): ShowSubject {
  return fix ? { id: `song:${s.id}`, label, songId: s.id, fix } : { id: `song:${s.id}`, label, songId: s.id };
}

/** OPEN IN SET LIST: the SET LIST with that song's ⋯ menu open (`why` says what to change there). */
export function inSetList(s: Pick<ShowSong, 'id' | 'name'>, why?: string): ShowFix {
  return { label: 'OPEN IN SET LIST', help: why ? `Open ${s.name} in SET LIST with its ⋯ menu — ${why}.` : `Open ${s.name} in SET LIST with its ⋯ menu.`, show: { setList: s.id } };
}

/** A route as a finding's subject. */
export function routeSubject(r: Pick<ShowRoute, 'id' | 'src' | 'addr'>, fix?: ShowFix, label = `${r.src} → ${r.addr || '(no address)'}`): ShowSubject {
  return fix ? { id: `route:${r.id}`, label, routeId: r.id, fix } : { id: `route:${r.id}`, label, routeId: r.id };
}

/**
 * How often a Generator output re-seeks to catch up at transport rate r (s) [0.40.0]: the Generator runs at ×1.00 and
 * the 2 s drift check jumps it once the error passes 40 ms — so every 2 s from ±1 % on, every 4 s at ×0.99 … ×0.995.
 * Infinity at ×1.00. One formula for pb-tempo-off, tc-out-deck-pitch and the TIMECODE OUT dots (X13).
 */
export function tcStepEverySec(rate: number): number { const d = Math.abs(rate - 1); return d < 0.0005 ? Infinity : 2 * Math.ceil(0.02 / d); }

/** How often DECK SYNC re-seeks a ×1.00 transport onto a deck playing at `pitchPercent` (s): DECK_DRIFT 40 ms, cooldown 0.5 s (deckFollow.ts) [0.40.0] */
export function deckReseekEverySec(pitchPercent: number): number { const d = Math.abs(pitchPercent) / 100; return d < 0.0005 ? Infinity : Math.max(0.5, Math.round((0.04 / d) * 10) / 10); }

/** A transport rate as the transport bar shows it, without the ×: '1.02' · '0.97' · '1.015' — two decimals when r·100 is whole, three otherwise [0.40.0] */
export function fmtRate(r: number): string {
  const c = r * 100;
  return Math.abs(c - Math.round(c)) < 1e-6 ? r.toFixed(2) : r.toFixed(3);
}

/** Anything else a finding is about (an engine, a port, a destination): `kind:key`. */
export function subject(kind: string, key: string | number, label: string, fix?: ShowFix): ShowSubject {
  return fix ? { id: `${kind}:${key}`, label, fix } : { id: `${kind}:${key}`, label };
}
