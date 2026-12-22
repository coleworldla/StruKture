/**
 * SECTIONS — user-editable song structure. The analysis seeds the sections
 * (INTRO / BUILD / DROP …); every edit mutates the active song's `A.sections`
 * in place, keeps them contiguous and sorted, and is remembered per song so
 * the .struk file and undo carry them. Every consumer (timeline strip,
 * waveform, mini map, PERFORM cue queue, cue generation, tick) reads
 * `E.A.sections`, so a bump is all they need.
 */
import { create } from 'zustand';
import { E, songDataFor } from './state';
import { buildSections, FPS, SECCOLORS, type Analysis, type Section } from './analysis';
import { markDirty } from './tick';
import { markProjectDirty } from './projectStore';
import { pushUndo, setSectionsRestorer } from './notes';
import { now } from './clock';
import { log } from '@/log/log';
import { fmt } from '@/time/smpte';

export const useSections = create<{ rev: number }>(() => ({ rev: 0 }));

/** Shortest section the editor allows (seconds): two beats, at least half a second. */
export function minSectionLen(A: Analysis): number {
  return Math.max(0.5, A.beatDur * 2);
}

function remember() {
  if (E.songId && E.A) { const d = songDataFor(E.songId); d.sections = E.A.sections; d.sectionsEdited = true; }
}

export function bumpSections(): void {
  remember();
  useSections.setState((s) => ({ rev: s.rev + 1 }));
  markDirty();
  markProjectDirty('song');
}

/** Mean analysis energy over a range (the `e` field the namer uses). */
export function energyOver(A: Analysis, start: number, end: number): number {
  const a = Math.max(0, Math.round(start * FPS));
  const b = Math.min(A.C.energy.length, Math.round(end * FPS));
  let s = 0;
  for (let i = a; i < b; i++) s += A.C.energy[i];
  return b > a ? s / (b - a) : 0;
}

/** Sort + make contiguous (each section ends where the next starts; last ends at dur). */
export function normalizeSections(secs: Section[], dur: number): Section[] {
  const out = secs.filter((s) => Number.isFinite(s.start)).sort((a, b) => a.start - b.start);
  if (!out.length) return out;
  out[0].start = 0;
  for (let i = 0; i < out.length; i++) out[i].end = i < out.length - 1 ? out[i + 1].start : dur;
  return out.filter((s) => s.end > s.start);
}

export function sectionAt(t: number): number {
  const A = E.A;
  if (!A) return -1;
  return A.sections.findIndex((s) => t >= s.start && t < s.end);
}

export function renameSection(i: number, name: string): void {
  const A = E.A;
  const s = A?.sections[i];
  if (!A || !s) return;
  const nm = name.trim() || s.name;
  if (nm === s.name) return;
  pushUndo();
  s.name = nm;
  bumpSections();
}

export function setSectionColor(i: number, color: string): void {
  const s = E.A?.sections[i];
  if (!s || s.color === color) return;
  pushUndo();
  s.color = color;
  bumpSections();
}

export function cycleSectionColor(i: number): void {
  const s = E.A?.sections[i];
  if (!s) return;
  const k = SECCOLORS.indexOf(s.color as (typeof SECCOLORS)[number]);
  setSectionColor(i, SECCOLORS[(k + 1) % SECCOLORS.length]);
}

/**
 * Move the boundary at the start of section `i` (i ≥ 1) to time `t`,
 * clamped so both neighbours keep the minimum length. Returns the time used.
 */
export function moveBoundary(i: number, t: number, undo = true): number {
  const A = E.A;
  if (!A || !Number.isInteger(i) || i <= 0 || i >= A.sections.length) return t;
  const prev = A.sections[i - 1];
  const cur = A.sections[i];
  if (!Number.isFinite(t)) return cur.start;
  const min = minSectionLen(A);
  // Analysis or a loaded project can contain shorter sections. Keep their existing
  // length available instead of letting an inverted minimum range cross an edge.
  const lo = Math.min(cur.start, prev.start + min);
  const hi = Math.max(cur.start, cur.end - min);
  const nt = Math.max(lo, Math.min(hi, t));
  if (nt === cur.start) return nt;
  if (undo) pushUndo();
  prev.end = nt;
  cur.start = nt;
  prev.e = energyOver(A, prev.start, prev.end);
  cur.e = energyOver(A, cur.start, cur.end);
  bumpSections();
  return nt;
}

/**
 * Slide an interior section to `start` without changing its duration. Its neighbours
 * absorb the move; their outer edges and the song endpoints stay pinned. Returns
 * the start actually used. A caller can take one undo step for a whole gesture by
 * leaving `undo` true until its first change, then passing false.
 */
export function moveSection(i: number, start: number, undo = true): number {
  const A = E.A;
  if (!A || !Number.isInteger(i) || !A.sections[i]) return start;
  const cur = A.sections[i];
  if (i === 0 || i === A.sections.length - 1 || !Number.isFinite(start)) return cur.start;
  const prev = A.sections[i - 1];
  const next = A.sections[i + 1];
  const len = cur.end - cur.start;
  const min = minSectionLen(A);
  const lo = Math.min(cur.start, prev.start + min);
  const hi = Math.max(cur.start, next.end - min - len);
  const nt = Math.max(lo, Math.min(hi, start));
  if (nt === cur.start) return nt;
  if (undo) pushUndo();
  prev.end = cur.start = nt;
  cur.end = next.start = nt + len;
  prev.e = energyOver(A, prev.start, prev.end);
  cur.e = energyOver(A, cur.start, cur.end);
  next.e = energyOver(A, next.start, next.end);
  bumpSections();
  return nt;
}

/** Split the section containing `t` in two; the new right half gets the next palette colour. */
export function splitSectionAt(t: number): boolean {
  const A = E.A;
  if (!A) return false;
  const i = sectionAt(t);
  const s = A.sections[i];
  if (!s) return false;
  const min = minSectionLen(A);
  if (t - s.start < min || s.end - t < min) { log('warn', 'sections', `split at ${fmt(t)} · too close to a boundary`); return false; }
  pushUndo();
  const right: Section = { start: t, end: s.end, e: energyOver(A, t, s.end), name: `${s.name} B`, color: SECCOLORS[(SECCOLORS.indexOf(s.color as (typeof SECCOLORS)[number]) + 1 + A.sections.length) % SECCOLORS.length] };
  s.end = t;
  s.e = energyOver(A, s.start, s.end);
  A.sections.splice(i + 1, 0, right);
  log('info', 'sections', `split "${s.name}" at ${fmt(t)}`);
  bumpSections();
  return true;
}

export function mergeWithNext(i: number): boolean {
  const A = E.A;
  if (!A || i < 0 || i >= A.sections.length - 1) return false;
  pushUndo();
  const s = A.sections[i];
  const n = A.sections[i + 1];
  s.end = n.end;
  s.e = energyOver(A, s.start, s.end);
  A.sections.splice(i + 1, 1);
  log('info', 'sections', `merged "${n.name}" into "${s.name}"`);
  bumpSections();
  return true;
}

/** Remove a section; its range goes to the previous section (or the next one for the first). */
export function deleteSection(i: number): boolean {
  const A = E.A;
  if (!A || A.sections.length <= 1 || !A.sections[i]) return false;
  pushUndo();
  const [gone] = A.sections.splice(i, 1);
  if (i > 0) { const p = A.sections[i - 1]; p.end = gone.end; p.e = energyOver(A, p.start, p.end); }
  else { const n = A.sections[0]; n.start = 0; n.e = energyOver(A, n.start, n.end); }
  log('info', 'sections', `removed "${gone.name}"`);
  bumpSections();
  return true;
}

export function addSectionAtPlayhead(): boolean {
  return splitSectionAt(now());
}

/**
 * The active song changed: React consumers re-read `E.A.sections` (no
 * remember — nothing was edited, the other song's structure just stops showing).
 */
export function refreshSections(): void {
  useSections.setState((s) => ({ rev: s.rev + 1 }));
  markDirty();
}

/**
 * Start over: one section spanning the whole song, so the structure can be
 * split by hand from scratch (Ctrl-Z brings the previous structure back).
 */
export function clearSections(): void {
  const A = E.A;
  if (!A) return;
  pushUndo();
  A.sections.length = 0;
  A.sections.push({ start: 0, end: A.dur, e: energyOver(A, 0, A.dur), name: 'SONG', color: SECCOLORS[0] });
  remember();
  log('info', 'sections', 'cleared · one section over the whole song — split at the playhead to build the structure');
  useSections.setState((s) => ({ rev: s.rev + 1 }));
  markDirty();
  markProjectDirty('song');
}

/** Re-derive the structure from the analysis, dropping the user's edits. */
export function resetSections(): void {
  const A = E.A;
  if (!A) return;
  pushUndo();
  const fresh = buildSections(A.C.energy, A.C.energy.length, A.dur, A.beatDur);
  A.sections.length = 0;
  A.sections.push(...fresh);
  if (E.songId) { const d = songDataFor(E.songId); d.sections = A.sections; d.sectionsEdited = false; }
  log('info', 'sections', `re-analysed · ${fresh.length} sections from the analysis`);
  useSections.setState((s) => ({ rev: s.rev + 1 }));
  markDirty();
  markProjectDirty('song');
}

/** Replace the active song's sections wholesale (undo and redo, with whether they were edited by hand then). */
export function setSections(secs: Section[], edited = true): void {
  const A = E.A;
  if (!A) return;
  const norm = normalizeSections(secs.map((s) => ({ ...s })), A.dur);
  A.sections.length = 0;
  A.sections.push(...norm);
  if (E.songId) { const d = songDataFor(E.songId); d.sections = A.sections; d.sectionsEdited = edited; }
  useSections.setState((s) => ({ rev: s.rev + 1 }));
  markDirty();
}

/** "1:23.4" · "83.4" · "1:23" → seconds (NaN when unparsable). */
export function parseTime(s: string): number {
  const m = /^\s*(?:(\d+):)?(\d+(?:\.\d+)?)\s*$/.exec(s);
  if (!m) return NaN;
  return (m[1] ? Number(m[1]) * 60 : 0) + Number(m[2]);
}

setSectionsRestorer(setSections);
