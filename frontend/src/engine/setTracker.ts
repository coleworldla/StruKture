/**
 * SET TRACKER — the set list against the show clock. Pure: given the songs,
 * the incoming show time (the followed timecode engine, when locked) and the
 * transport, every song gets a status and a progress value. The panel
 * (panels/SetTracker.tsx) renders these rows; FOLLOW (tcFollow.ts) uses the
 * same TC ranges to pick what plays, so the tracker shows exactly what the
 * chase will do next.
 */
import { tcRanges } from './tcFollow';

/** 'filler' / 'filling' [0.58.0]: a FILLER slot, and the one running — no TC, never NEXT, not counted in the set */
export type TrackerStatus = 'done' | 'playing' | 'active' | 'next' | 'queued' | 'unset' | 'missing' | 'filler' | 'filling';

export interface TrackerSong { name: string; tcOffset: string; dur: number | null; missing?: boolean; filler?: boolean }

export interface TrackerRow {
  i: number;
  name: string;
  /** the song's TC offset as written */
  tc: string;
  /** show-clock range (real seconds); end is Infinity for the last song without a duration */
  start: number;
  end: number;
  dur: number | null;
  status: TrackerStatus;
  /** 0..1 through the song, null when not playing / unknown */
  progress: number | null;
  /** seconds into the song, null when not playing */
  local: number | null;
  /** seconds until the song's TC starts (queued / next only) */
  startsIn: number | null;
}

export interface TrackerInput {
  songs: TrackerSong[];
  /** incoming show time (real seconds) when a followed engine is locked or stopped, else null */
  showSec: number | null;
  fpsSel: string;
  activeSong: number;
  playing: boolean;
  /** transport position of the active song (s) */
  pos: number;
  /** FILLER [0.58.0]: the set-list index of the filler running now, -1 (or absent) when none runs */
  fillerRunning?: number;
}

/** One row per set-list song, in set order. */
export function trackerRows(inp: TrackerInput): TrackerRow[] {
  const ranges = tcRanges(inp.songs, inp.fpsSel);
  const t = inp.showSec;
  const rows: TrackerRow[] = inp.songs.map((s, i) => {
    const r = ranges[i];
    const base: TrackerRow = { i, name: s.name, tc: s.tcOffset, start: r.start, end: r.end, dur: s.dur, status: 'queued', progress: null, local: null, startsIn: null };
    if (s.filler) return { ...base, status: i === inp.fillerRunning ? 'filling' : 'filler' };
    if (s.missing) return { ...base, status: 'missing' };
    if (t != null && !r.unset) {
      if (t >= r.end) return { ...base, status: 'done', progress: 1 };
      if (t >= r.start) {
        const local = t - r.start;
        const span = Number.isFinite(r.end) ? r.end - r.start : s.dur;
        return { ...base, status: 'playing', local, progress: span && span > 0 ? Math.min(1, local / span) : null };
      }
      return { ...base, status: 'queued', startsIn: r.start - t };
    }
    if (r.unset) {
      // no TC offset: it only plays by hand (or as FOLLOW's fallback when nothing else matches)
      if (i === inp.activeSong) return { ...base, status: inp.playing ? 'playing' : 'active', local: inp.pos, progress: s.dur ? Math.min(1, inp.pos / s.dur) : null };
      return { ...base, status: 'unset' };
    }
    // timecode not running: the transport says what is playing
    if (i === inp.activeSong) return { ...base, status: inp.playing ? 'playing' : 'active', local: inp.pos, progress: s.dur ? Math.min(1, inp.pos / s.dur) : null };
    return base;
  });
  // the first queued song by TC start is NEXT
  let next: TrackerRow | null = null;
  for (const row of rows) if (row.status === 'queued' && row.startsIn != null && (!next || row.startsIn < (next.startsIn ?? Infinity))) next = row;
  if (next) next.status = 'next';
  return rows;
}

/**
 * How much of the set is left [0.59.0]: what remains of the song that plays, plus every song after it in the set list
 * that has a length (fillers and songs with no audio have none). Nothing playing: the songs not done yet. null when no
 * song has a length to count.
 */
export function setRemainingSec(rows: readonly TrackerRow[]): number | null {
  const counts = (r: TrackerRow) => r.status !== 'missing' && r.status !== 'filler' && r.status !== 'filling' && r.dur != null;
  const at = rows.findIndex((r) => r.status === 'playing' || r.status === 'active');
  if (at < 0) {
    const left = rows.filter((r) => counts(r) && r.status !== 'done');
    return left.length ? left.reduce((a, r) => a + (r.dur ?? 0), 0) : null;
  }
  const cur = rows[at];
  let sec = counts(cur) ? Math.max(0, (cur.dur ?? 0) - (cur.local ?? 0)) : 0;
  for (const r of rows.slice(at + 1)) if (counts(r)) sec += r.dur ?? 0;
  return sec;
}

/** the time of day `sec` from `now`, as HH:MM — when the set ends */
export function clockAfter(sec: number, now = new Date()): string {
  const d = new Date(now.getTime() + sec * 1000);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

/** "3 / 22 · NEXT in 2:14" for the panel caption. */
export function trackerSummary(rows: TrackerRow[]): string {
  const total = rows.filter((r) => r.status !== 'missing' && r.status !== 'filler' && r.status !== 'filling').length;
  const done = rows.filter((r) => r.status === 'done').length;
  const playing = rows.find((r) => r.status === 'playing');
  const filling = rows.find((r) => r.status === 'filling');
  const next = rows.find((r) => r.status === 'next');
  const parts = [`${done + (playing ? 1 : 0)} / ${total}`];
  if (filling) parts.push(`FILLER ${filling.name}`);
  if (playing) parts.push(`PLAYING ${playing.name}`);
  if (next && next.startsIn != null) parts.push(`NEXT in ${fmtSpan(next.startsIn)}`);
  return parts.join(' · ');
}

/** m:ss (or h:mm:ss) for spans and countdowns. */
export function fmtSpan(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}` : `${m}:${String(r).padStart(2, '0')}`;
}
