import { beatToSeconds, secondsToBeat } from './tempoMap';
/**
 * CUE SHEET — departmental cues per song `{id, t, name, dept, notes}`.
 */
import { create } from 'zustand';
import { E, songDataFor, type Cue } from './state';
import { pushUndo } from './notes';
import { markDirty } from './tick';
import { markProjectDirty } from './projectStore';
import { allDepts, BUILT_IN_DEPTS, deptColorOf, deptNameOf } from './cueTypes';
import { fmt, fmtShort, smpte } from '@/time/smpte';
import { log, logRepeat } from '@/log/log';
import { invoke, isNative } from '@/bridge/juce';
import { useSettings } from '@/settings/settings';
import { sendsOverApi } from '@/settings/transportPresets';
import { useApp } from '@/store/app';
import { useTransport } from './clock';
import { deckSyncEngaged } from './deckSyncState';
import { cueFrom, cueOriginWhat } from './cueOrigin';

export * from './cueOrigin';

/** the eight departments every show has (CAMERA from 0.61.5). The show's own cue types come after them: allDepts() [0.59.0] */
export const DEPTS: [string, string, string][] = BUILT_IN_DEPTS;
export { allDepts };

export const useCues = create<{ rev: number }>(() => ({ rev: 0 }));
export function bumpCues(): void {
  useCues.setState((s) => ({ rev: s.rev + 1 }));
  markDirty();
  markProjectDirty('song');
}

export function cueColor(dept: string): string {
  return deptColorOf(dept);
}

/** the colour a cue is drawn in: the source's own (rekordbox / REAPER), else its department's [0.40.0] */
export function cueTint(c: Pick<Cue, 'dept' | 'color'>): string { return c.color ?? cueColor(c.dept); }

/** the CUE SHEET row's hover sentence for an adopted / imported cue (appended to the row's help), '' for any other [0.40.0] */
export function cueOriginHelp(c: Cue): string {
  const from = cueFrom(c);
  const what = cueOriginWhat(c);
  if (from === 'rb') return ` From rekordbox (${what}) — ADOPT CUES again moves it with rekordbox and takes rekordbox's name and colour; a name, department or notes you gave it stay yours.`;
  if (from === 'reaper') return ` From REAPER (${what}) — importing the file again updates it; a name, department or notes you gave it stay yours.`;
  if (from === 'ableton') return ` From an Ableton Live Set (${what}) — importing the set again updates it; a name, department or notes you gave it stay yours.`;
  return '';
}

/**
 * Read only [0.40.0]: every LightAct cue trigger of the song at a moved cue's old time (±0.01 s) with its name (or no
 * name) — a trigger copies a cue's time and name, not its id (settings/LightactSongDetail.tsx), so it stays where the cue was:
 * 'LightAct cue trigger 83.69.67 still fires at 1:02.40 — "D · Drop" moved to 2:31.10 (Settings › TRANSPORT › LightAct › PER-SONG)'
 * A cue the source renamed as it moved it (`was`: its name before) is found by either name — the trigger copied the old
 * one: '… — "Drop" (now "Big Drop") moved to 0:11.50 …'.
 */
export function lightactTriggerTwins(songId: string, moved: readonly { name: string; from: number; to: number; was?: string }[]): string[] {
  const out: string[] = [];
  if (!songId || !moved.length) return out;
  for (const app of useSettings.getState().set.transportApps || []) {
    const trigs = app.songCues?.[songId];
    if (!trigs?.length) continue;
    for (const tr of trigs) {
      const m = moved.find((x) => Math.abs(tr.at - x.from) <= 0.01 + 1e-9 && (!tr.name || tr.name === x.name || (x.was != null && tr.name === x.was)));
      if (!m) continue;
      const what = m.was != null && m.was !== m.name ? `"${m.was}" (now "${m.name}")` : `"${m.name}"`;
      out.push(`LightAct cue trigger ${tr.cue || '(no cue id)'} still fires at ${fmt(tr.at)} — ${what} moved to ${fmt(m.to)} (Settings › TRANSPORT › ${app.name} › ${sendsOverApi(app) ? '▾ SONGS' : 'PER-SONG'})`);
    }
  }
  return out;
}

/** the song plays now — the transport plays it, or DECK SYNC drives it: its cues and sections do not change mid-song [0.40.0] */
export function isPlayingSong(songId: string): boolean { return songId === E.songId && (useTransport.getState().playing || deckSyncEngaged()); }

/** The CUE SHEET note line [0.40.0]: the last ADOPT CUES / REAPER import note for a song (the LOG keeps every one). */
export interface CueNote { songId: string; text: string; warn: boolean; lines: string[] }
export const useCueNote = create<{ note: CueNote | null }>(() => ({ note: null }));
const CUE_NOTE_LINES = 12;
/** replaces the previous note (≤ 12 lines kept) */
export function setCueNote(n: CueNote): void { useCueNote.setState({ note: { ...n, lines: n.lines.slice(0, CUE_NOTE_LINES) } }); }
export function clearCueNote(): void { useCueNote.setState({ note: null }); }

export function deptName(dept: string): string {
  return deptNameOf(dept);
}

/** Sorted cues with 1-based numbers (prototype cueList). */
export function cueList(): Cue[] {
  E.cues.sort((a, b) => a.t - b.t);
  E.cues.forEach((c, i) => { c.num = i + 1; });
  return E.cues;
}

export function setCues(cues: Cue[]): void {
  E.cues = cues;
  if (E.songId) songDataFor(E.songId).cues = cues;
  bumpCues();
}

export function findCue(id: string | null): Cue | undefined {
  return id ? E.cues.find((c) => c.id === id) : undefined;
}

/**
 * FILLER [0.58.0]: why no cue goes in now — a filler is the active entry (running, or stopped by PANIC): it takes no cue,
 * CUE CALLER calls the songs'. Installed by engine/fillers.ts. (A `var` without an initializer, as clock.ts's transport
 * guard: cues.ts loads inside store/app.ts's imports, and importing fillers.ts here ran fillers.ts before the store in the
 * built bundle — its first line read the store's isFillerEntry before it existed, and the page never started.)
 */
// eslint-disable-next-line no-var
var fillerCueRefusal: (() => string | null) | null | undefined;
export function setFillerCueRefusal(fn: (() => string | null) | null): void { fillerCueRefusal = fn; }

/**
 * True, with the LOG line M gives (folded while it repeats), when a cue is refused for a filler: CUE SHEET's + MARK and
 * GENERATE, TIMELINE's double-click and a REAPER file's cues ask first (M asks fillers.ts itself, the MCP's add_cue
 * answers with the same sentence).
 */
export function cueRefusedForFiller(): boolean {
  const why = fillerCueRefusal?.() ?? null;
  if (!why) return false;
  logRepeat('info', 'cues', 'filler-cue', why);
  return true;
}

export function addCue(t: number, opts?: Partial<Cue>): Cue {
  pushUndo();
  const dur = E.A?.dur ?? 60;
  const c: Cue = { id: 'cue' + Math.round(Math.random() * 1e6), t: Math.max(0, Math.min(dur, t)), name: '', dept: 'general', notes: '', ...(opts || {}) };
  if (!c.name) c.name = `Cue ${E.cues.length + 1}`;
  E.cues.push(c);
  cueList();
  log('info', 'cues', `added "${c.name}" @ ${fmt(c.t)} · ${deptName(c.dept)}`);
  bumpCues();
  return c;
}

export function deleteCue(id: string): void {
  const i = E.cues.findIndex((c) => c.id === id);
  if (i < 0) return;
  pushUndo();
  const c = E.cues[i];
  E.cues.splice(i, 1);
  useApp.getState().closeCueCard(id);
  if (E.cueSel === id) E.cueSel = null;
  cueList();
  log('info', 'cues', `deleted "${c.name}"`);
  bumpCues();
}

/**
 * Seed cues from sections and the energy peak (prototype generateCues). False when nothing was generated: no analysis,
 * or a filler is the active entry (refused with the LOG line + MARK gives — its one LOOP section would get four cues).
 */
export function generateCues(): boolean {
  if (cueRefusedForFiller()) return false;
  const A = E.A;
  if (!A) return false;
  pushUndo();
  const kept = E.cues.filter((c) => !c.gen);
  const secs = A.sections;
  const peak = secs.reduce((a, s) => (s.e > a.e ? s : a), secs[0]);
  const add = (t: number, name: string, dept: string, notes: string) => kept.push({ id: 'cue' + Math.round(Math.random() * 1e6), t, name, dept, notes, gen: true });
  add(0, 'VID · roll content', 'video', 'Auto-generated at song start');
  secs.forEach((s, i) => add(s.start, `LX · ${s.name}`, 'lighting', `Section ${i + 1} · look change · energy ${Math.round(s.e * 100)}%`));
  if (peak) add(peak.start, `PYRO · ${peak.name} hit`, 'pyro', 'Highest-energy section start · confirm safety hold');
  const outro = Math.max(0, beatToSeconds(A, secondsToBeat(A, A.dur) - 32));
  add(outro, 'AUD · outro fade', 'audio', '8 bars before end');
  setCues(kept);
  cueList();
  log('info', 'cues', `generated ${E.cues.filter((c) => c.gen).length} cues from analysis`);
  bumpCues();
  return true;
}

/**
 * Progress state of a cue at time t. The bar is a count-in: it loads from the
 * previous cue (or the song start) towards this cue and reads 100 % the moment
 * the playhead reaches it. Before the previous cue fires: ARMED; once this cue
 * has fired: DONE ✓.
 */
export function cueProgress(c: Cue, sorted: Cue[], i: number, t: number, _dur: number): { p: number; st: string; fg: string } {
  const start = i > 0 ? sorted[i - 1].t : 0;
  const span = Math.max(0.01, c.t - start);
  if (t >= c.t) return { p: 1, st: 'DONE ✓', fg: '#6ee7b7' };
  if (t >= start) {
    const p = Math.max(0, Math.min(1, (t - start) / span));
    return { p, st: `IN ${fmtShort(c.t - t)} · ${Math.round(p * 100)}%`, fg: cueTint(c) };
  }
  return { p: 0, st: 'ARMED', fg: '#575d6d' };
}

/** Apply the same selection to the panel and its CSV export. Keep show numbering. */
export function filterCues(cues: Cue[], dept: string | null = null, query = ''): Cue[] {
  const terms = query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
  return cues.filter((c) => {
    // an adopted / imported cue is found by where it came from too [0.40.0]
    const from = cueFrom(c);
    const text = `${c.name} ${c.notes || ''} ${deptName(c.dept)}${from === 'rb' ? ' rekordbox' : from === 'reaper' ? ' reaper' : from === 'ableton' ? ' ableton live' : ''}`.toLocaleLowerCase();
    return (!dept || c.dept === dept) && terms.every((term) => text.includes(term));
  });
}

export function cueCsv(cues: Cue[] = cueList()): string {
  const app = useApp.getState();
  const song = app.songs[app.activeSong];
  const fps = useSettings.getState().set.fps;
  const rows = [['#', 'TC', 'Time', 'Department', 'Name', 'Notes'], ...cues.map((c) => [String(c.num), smpte(c.t, fps, song?.tcOffset), fmt(c.t), deptName(c.dept), c.name, c.notes || ''])];
  const esc = (v: string) => '"' + String(v).replace(/"/g, '""') + '"';
  return rows.map((r) => r.map(esc).join(',')).join('\n');
}

export async function exportCueCsv(cues: Cue[] = cueList(), filtered = false): Promise<void> {
  const app = useApp.getState();
  const song = app.songs[app.activeSong];
  const txt = cueCsv(cues);
  const name = `cue-sheet-${(song?.name || 'song').replace(/[^\w-]+/g, '_')}${filtered ? '-filtered' : ''}.csv`;
  if (isNative()) {
    try { await invoke('saveTextFile', [name, txt, '*.csv']); } catch (e) { log('warn', 'cues', `export failed · ${(e as Error).message}`); return; }
  } else {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([txt], { type: 'text/csv' }));
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }
  log('info', 'cues', `exported cue sheet · ${cues.length} cues`);
}
