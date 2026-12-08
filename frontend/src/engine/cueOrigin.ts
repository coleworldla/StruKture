/**
 * Where an adopted or imported cue came from [0.40.0] — ADOPT CUES (rekordbox) or the REAPER round trip. Pure: type-only
 * imports, so the planners (deckCuePlan.ts, reaperPlan.ts) stay pure; cues.ts re-exports everything here.
 */
import type { Cue, CueOrigin } from './state';

/** a REAPER export link: the number an export gave the user's own cue (a REAPER src without ms) */
const isExportLink = (s: CueOrigin | undefined): boolean => s?.kind === 'reaper' && s.ms == null;

/**
 * The user's own cue that a REAPER export numbered — an export link, or one an import has paired with its marker since
 * (src.own). Whatever round trips it goes through it stays theirs: never removed, never REAPER's.
 */
export function reaperLinked(c: Pick<Cue, 'src'>): boolean {
  return c.src?.kind === 'reaper' && (c.src.ms == null || c.src.own === true);
}

/** where a cue came from as the user sees it: an export link (a REAPER src without ms, or src.own) is the user's own cue */
export function cueFrom(c: Pick<Cue, 'src'>): 'rb' | 'reaper' | 'ableton' | null {
  return c.src?.kind === 'rb' ? 'rb' : c.src?.kind === 'ableton' ? 'ableton' : c.src?.kind === 'reaper' && !reaperLinked(c) ? 'reaper' : null;
}

/**
 * The cues an undo, a redo or a transaction's restore puts back, with the export links the cues carry now [0.40.0]: an
 * export numbers cues outside the history (no step), so a step taken before it has none — putting that step back must
 * keep the numbers the written file has, or importing that file back brings its markers in as new cues. A cue that is an
 * export link now passes it on to the same cue restored with no origin or with an older link; an imported cue the export
 * numbered (`src.link`: a repeated number, a .mid cue point) passes its number on to the same cue restored with the same
 * key; anything else is put back as it was. The same array when nothing is carried.
 */
export function keepExportLinks(restored: Cue[], now: readonly Cue[]): Cue[] {
  const links = new Map<string, CueOrigin>();
  for (const c of now) if (isExportLink(c.src) || (c.src?.kind === 'reaper' && c.src.link != null)) links.set(c.id, c.src!);
  if (!links.size) return restored;
  let out: Cue[] | null = null;
  for (let i = 0; i < restored.length; i++) {
    const c = restored[i];
    const link = links.get(c.id);
    if (!link) continue;
    let src: CueOrigin | null = null;
    if (isExportLink(link)) { if ((!c.src || isExportLink(c.src)) && JSON.stringify(c.src) !== JSON.stringify(link)) src = { ...link }; }
    else if (c.src?.kind === 'reaper' && c.src.ms != null && c.src.key === link.key && c.src.link !== link.link) src = { ...c.src, link: link.link };
    if (!src) continue;
    if (!out) out = restored.slice();
    out[i] = { ...c, src };
  }
  return out ?? restored;
}

/** the user gave this adopted / imported cue something of their own: notes, another department, another name */
export function cueOwnedByUser(c: Cue): boolean {
  return !!c.notes.trim() || c.dept !== (c.src?.dept ?? 'general') || (c.src?.name != null && c.name !== c.src.name);
}

/** 1st · 2nd · 3rd · 4th · 11th · 12th · 13th · 21st … */
function ordinal(k: number): string {
  const t = k % 100;
  if (t >= 11 && t <= 13) return 'th';
  return k % 10 === 1 ? 'st' : k % 10 === 2 ? 'nd' : k % 10 === 3 ? 'rd' : 'th';
}

/** 'hot cue A' · 'memory point' · 'memory loop' · 'marker M3' · 'marker M3 (its 2nd use in the file)' · 'cue point "Gerbs"' · '' */
export function cueOriginWhat(c: Pick<Cue, 'src'>): string {
  const from = cueFrom(c);
  // (a number an export gave it is the marker the written file has for it)
  const key = c.src?.link ?? c.src?.key ?? '';
  if (from === 'rb') {
    if (key.startsWith('hot:')) return `hot cue ${key.slice(4)}`;
    if (key.startsWith('memloop:')) return 'memory loop';
    if (key.startsWith('mem:')) return 'memory point';
    return '';
  }
  if (from === 'reaper') {
    const m = /^m(\d+)(?:\.(\d+))?$/.exec(key);
    if (m) return m[2] ? `marker M${m[1]} (its ${m[2]}${ordinal(Number(m[2]))} use in the file)` : `marker M${m[1]}`;
    if (key.startsWith('n:')) {
      // 'n:<name>' · 'n:<name>.<k>' — the name itself may hold dots, the count is the last one when it is a number
      const rest = key.slice(2);
      const k = /^(.*)\.(\d+)$/.exec(rest);
      return `cue point "${k ? k[1] : rest}"`;
    }
    return '';
  }
  // a Live Set's locator [0.53.0]: named by the name the set gave it
  if (from === 'ableton') return c.src?.name ? `locator "${c.src.name}"` : 'a locator';
  return '';
}

/** id → show number, as cueList numbers them (sorted by time, stable) */
export function cueNumbers(list: readonly Cue[]): Map<string, number> {
  const sorted = list.map((c, i) => ({ c, i })).sort((a, b) => a.c.t - b.c.t || a.i - b.i);
  return new Map(sorted.map(({ c }, i) => [c.id, i + 1]));
}

const two = (n: number) => String(n).padStart(2, '0');

/**
 * '' when no cue that was there before got another number; else 'cue 05 is now 08 — export the CSV again for the crew'
 * or 'cues 05–23 are now 08–32 — export the CSV again for the crew' (the first and last renumbered cue, old → new) (X47)
 */
export function renumberNote(before: Map<string, number>, after: Map<string, number>): string {
  const moved: { from: number; to: number }[] = [];
  for (const [id, from] of before) {
    const to = after.get(id);
    if (to != null && to !== from) moved.push({ from, to });
  }
  if (!moved.length) return '';
  moved.sort((a, b) => a.from - b.from);
  const first = moved[0];
  const last = moved[moved.length - 1];
  if (moved.length === 1) return `cue ${two(first.from)} is now ${two(first.to)} — export the CSV again for the crew`;
  return `cues ${two(first.from)}–${two(last.from)} are now ${two(first.to)}–${two(last.to)} — export the CSV again for the crew`;
}
