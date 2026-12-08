/**
 * Where a song sits in the Ableton Live Set it was imported from [0.56.0] — kept with the song (its library record and
 * the project), so a later import can lay its sections on the set's timeline (abletonPlan.ts sectionsFromSongs). Its
 * own module, importing nothing but types: the song library's codec and the project's read it.
 */
import type { AlsSet } from './ableton';

/** where a song sits in the Live Set it was imported from — kept with the song (its record and the project) */
export interface AbletonOrigin {
  /** the .als's file name */
  set: string;
  /** the set's arrangement as a signature (setSignature): the clips and where they are. A copy with locators added, or
   *  the set saved again with another tempo, is the same set; another show at the same tempo is not */
  sig: string;
  startBeat: number;
  startSec: number;
  /** 'locator': the song starts at one — one of the set's own songs · 'beat': it was cut elsewhere */
  at: 'locator' | 'beat';
  locator?: string;
}

const fnv = (text: string): string => {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return h.toString(16).padStart(8, '0');
};

/**
 * The set's arrangement as a short signature: every clip that plays (its file or name, where it starts and ends, in
 * beats), sorted — locators, the tempo and track names left out. Two sets that share it are one set: a song's place in
 * one is its place in the other.
 */
export function setSignature(set: Pick<AlsSet, 'tracks'>): string {
  const clips: string[] = [];
  for (const t of set.tracks) {
    for (const c of t.audioClips) if (!c.disabled) clips.push(`a:${c.rel || c.file || c.name}@${c.start.toFixed(3)}-${c.end.toFixed(3)}`);
    for (const c of t.midiClips) if (!c.disabled) clips.push(`m:${c.name}@${c.start.toFixed(3)}-${c.end.toFixed(3)}:${c.notes.length}`);
  }
  clips.sort();
  return `${fnv(clips.join('|'))}-${clips.length}`;
}

/** the set's tempo and time signature as a short signature (FNV-1a over the breakpoints) — its render changes with it */
export function tempoSignature(set: Pick<AlsSet, 'tempo' | 'meter'>): string {
  return `${fnv(`${set.meter.num}/${set.meter.den}|${set.tempo.map((p) => `${p.beat < -1e6 ? 'pre' : p.beat.toFixed(4)}:${p.bpm.toFixed(4)}`).join('|')}`)}-${set.tempo.length}`;
}

/** a song's origin is in this set: the same arrangement, or the same file (an MD's set delivered again, edited) */
export const originInSet = (o: Pick<AbletonOrigin, 'set' | 'sig'>, set: Pick<AlsSet, 'tracks'>, fileName: string): boolean =>
  o.sig === setSignature(set) || (!!fileName && o.set.toLowerCase() === fileName.toLowerCase());

/** an origin read from a file: what it should be, else nothing */
export function sanitizeAbletonOrigin(x: unknown): AbletonOrigin | undefined {
  const o = x as Partial<AbletonOrigin> | null | undefined;
  if (!o || typeof o !== 'object' || typeof o.set !== 'string' || typeof o.sig !== 'string' || !Number.isFinite(o.startBeat) || !Number.isFinite(o.startSec)) return undefined;
  return { set: o.set, sig: o.sig, startBeat: Number(o.startBeat), startSec: Number(o.startSec), at: o.at === 'locator' ? 'locator' : 'beat', ...(typeof o.locator === 'string' && o.locator ? { locator: o.locator } : {}) };
}
