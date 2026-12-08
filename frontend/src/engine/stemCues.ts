/**
 * STEMS › → CUES [0.59.0] — where a separated stem comes in and goes out, as cues: "VOCALS IN" at the start of each
 * stretch it plays, "VOCALS OUT" at its end, in the stem's colour, department GENERAL. One undo step.
 *
 * Doing it again for the same stem replaces the cues it made (they carry `stem`) — but one you renamed, gave a
 * department or notes to is yours: it stays where it is, and no new cue is laid on the same moment.
 */
import { E, type Cue } from './state';
import { cueRefusedForFiller, setCues } from './cues';
import { pushUndo } from './notes';
import { log } from '@/log/log';
import { stemRows, type StemRegion } from './stems';

/** the IN / OUT moments of a stem's stretches: no OUT for one that plays to the song's end */
export function stemCueMoments(name: string, regions: readonly StemRegion[], dur: number): { t: number; name: string }[] {
  const out: { t: number; name: string }[] = [];
  for (const r of regions) {
    out.push({ t: Math.max(0, r.start), name: `${name} IN` });
    if (r.end < dur - 0.25) out.push({ t: r.end, name: `${name} OUT` });
  }
  return out;
}

/** a stem cue as → CUES made it: nothing of the user's on it */
function untouched(c: Cue): boolean {
  return !!c.stem && (c.name === `${c.stem} IN` || c.name === `${c.stem} OUT`) && c.dept === 'general' && !c.notes;
}

/**
 * Write a stem's IN / OUT cues into the active song. Returns how many cues it wrote: 0 when the stem has no separated
 * audio (nothing to read), a filler is the active entry, or nothing would change.
 */
export function stemsToCues(name: string): number {
  if (cueRefusedForFiller()) return 0;
  const A = E.A;
  const row = A ? stemRows(A).find((r) => r.name === name) : undefined;
  if (!A || !row || !row.regions.length) { log('warn', 'stems', `${name} → CUES · nothing to place: it needs this song's separated stems (CREATE STEMS)`); return 0; }
  const kept = E.cues.filter((c) => c.stem !== name || !untouched(c));
  const mine = kept.filter((c) => c.stem === name);
  const made: Cue[] = stemCueMoments(name, row.regions, A.dur)
    .filter((m) => !mine.some((c) => Math.abs(c.t - m.t) < 0.05))
    .map((m) => ({ id: 'cue' + Math.round(Math.random() * 1e6), t: m.t, name: m.name, dept: 'general', notes: '', color: row.color, stem: name }));
  const before = E.cues.filter((c) => c.stem === name && untouched(c));
  if (before.length === made.length && before.every((c, i) => Math.abs(c.t - made[i].t) < 1e-6 && c.name === made[i].name)) {
    log('info', 'stems', `${name} → CUES · its ${made.length} cues are already there`);
    return 0;
  }
  pushUndo();
  setCues([...kept, ...made]);
  const ins = made.filter((c) => c.name.endsWith(' IN')).length;
  log('info', 'stems', `${name} → CUES · ${made.length} cues (${ins} IN, ${made.length - ins} OUT)${before.length ? ` · replaced the ${before.length} it made before` : ''}${mine.length ? ` · ${mine.length} you edited stay` : ''}`);
  return made.length;
}
