/**
 * Song time [0.24.0] — the four ways KEYFRAMES writes and reads a position, and the grammars its fields take.
 *
 * A key's position is a beat: the continuous coordinate the evaluator, the export and MCP's get_keyframes use. The
 * formats only name it — BEATS (the coordinate itself, 130.5), BAR.BEAT (33.2.500: the bar, its beat 1–4 and the
 * thousandths of a beat after that line), SECONDS (m:ss.mmm of the song) and TC (exactly the transport's SMPTE
 * readout). BAR.BEAT is defined on the counters 0.23.1 gave the rulers, never on a third count: the bar is
 * songBarCounter's, the beat is the phase of the whole line on its tempo range's own grid (where the ruler draws that
 * range's downbeats), so a drawn downbeat always reads its ruler number .1.000, and a drawn beat line its phase .000
 * but in the heads below. Bars are 4/4 by construction — a TempoRange has no meter — and a bar cut short by a marker
 * is a bar of its own (bar 9 has beats 1–2). Bar 0 is the pickup.
 *
 * A label names a KEY, a 1/1000-beat position: a line's key is r3 of the line, and a key reads the last line whose key
 * is at or before it, so a key snapped onto a line always reads .000 of it — above it or below it [0.24.0 fix]. A
 * range's first key is r3 of its start, even when that rounds DOWN: Beat 1 on a marker at 21.33333 is keyed at 21.333,
 * which reads 7.1.000, the ruler's bar 7, and not the range before's 6.2.333 (half the markers with Beat 1 on them).
 *
 * A bar has 4000 labels, and each position in it should have its own. Where a range starts inside a bar it did not
 * begin — a re-phased range under half a beat with no downbeat, which the count folds into the running bar — its own
 * grid can name lines the bar has already used (21.8 on a grid whose Beat 1 is 21.7 read 6.1.100, as 20.1 does), so a
 * range's HEAD (the part before its first downbeat) reads its own grid only while its labels come after the bar's
 * before it and leave the rest of the bar room, and otherwise carries on the grid of the bar's part before it (21.8
 * reads 6.2.800) — a beat line drawn in such a head then reads that grid's line and thousandths. The pickup counts the
 * same way back from bar 1's downbeat: a pickup split by a marker reads on the grid that leads into bar 1, unless its
 * own lines give labels of their own. Every bar of at most four beats with one downbeat then gives each position its
 * own label, and a label is shared only where the count leaves a bar more positions than labels — a shared label
 * means the LATER position, and typed back, the earlier one moves there:
 *   (a) a bar the ruler draws two downbeats in — Beat 1 on a marker a few ms late draws the downbeat twice, both read
 *       6.1.000, and the stub from the first to the second reads as the positions as far after the second;
 *   (b) a bar longer than four beats — a head under half a beat that is its first downbeat's bar (it reads beat 4 of
 *       that bar, and so does the bar's own beat 4), a stub under half a beat and the partial bar after it (Beat 1 a
 *       hair before a late marker: bar 6 runs 4.006 beats), a pickup longer than four beats split by a marker (its
 *       first positions read as the four beats before bar 1 do), or a range that carries on the phase of a re-phased
 *       sliver before it (the bar runs from the downbeat before the sliver to that range's first downbeat).
 * Nothing is committed unless typed, so a label on screen never moves a key by itself.
 *
 * Pure: it imports ./tempoMap and ../time/smpte only (engine/workerPurity.test.ts holds it to that).
 */
import type { Analysis } from './analysis';
import { beatToSeconds, secondsToBeat, songBarCounter, tempoGridSpans } from './tempoMap';
import { parseTc, smpte } from '../time/smpte';

export type TimeFormat = 'beats' | 'barbeat' | 'seconds' | 'tc';

/** The formats in menu order: the TIME ▾ label and the label of a field that takes a time. */
export const TIME_FORMATS: readonly { fmt: TimeFormat; label: 'BEATS' | 'BAR.BEAT' | 'SECONDS' | 'TC'; field: 'BEAT' | 'BAR.BEAT' | 'TIME' | 'TC' }[] = [
  { fmt: 'beats', label: 'BEATS', field: 'BEAT' },
  { fmt: 'barbeat', label: 'BAR.BEAT', field: 'BAR.BEAT' },
  { fmt: 'seconds', label: 'SECONDS', field: 'TIME' },
  { fmt: 'tc', label: 'TC', field: 'TC' },
];

/** What song time reads of an analysis: its tempo map and its length. */
export type TimingA = Pick<Analysis, 'beatDur' | 'dur' | 'tempoMap' | 'totalBeats'>;
/** The song's timing, the frame rate (Settings' fps) and the song's TC offset — what the transport's readout uses. */
export interface TimeCtx { A: TimingA; fps: string; tcOffset?: string | null }
export interface BarBeat { bar: number; beat: number; thou: number }

const TOL = 1e-8;                                                     // tempoGridLines' own tolerance at a range's ends
const r3 = (b: number) => Math.round(b * 1000) / 1000;
const pad = (n: number, w: number) => String(n).padStart(w, '0');
const LABELS = 4000;                                                  // the labels a bar has: beats 1–4 of 1000 thousandths each

/**
 * A tempo range's grid as song time reads it: where it runs, its origin (0 for a range whose origin is not finite), its
 * first key (r3 of its start — a key at or after it is this range's, even when it rounds down), the index of its first
 * downbeat line on its own grid (the keys before that line's key are its head) and the origin its head is read on: its
 * own, or the grid of the part of the bar before it (placeHeads).
 */
interface Row { from: number; to: number; origin: number; key: number; down: number; head: number }
/** A whole line a label can name: where it lies, whose range it is, its bar and its phase 1–4. */
interface Line { L: number; i: number; bar: number; phase: number }
interface Grid {
  map: unknown; dur: number; beatDur: number;
  rows: Row[];
  bar: (beat: number) => number;
  /** every line a label can name, by bar (built on the first parse) */
  lines?: Map<number, Line[]>;
}

const grids = new WeakMap<object, Grid>();

/** The song's ranges and bar counter, cached per analysis and built again when its tempo map is replaced (applyTempoMap, undo). */
function gridOf(A: TimingA): Grid {
  const hit = grids.get(A);
  if (hit && hit.map === A.tempoMap && hit.dur === A.dur && hit.beatDur === A.beatDur) return hit;
  const rows: Row[] = [];
  for (const s of tempoGridSpans(A)) {
    if (!Number.isFinite(s.from)) continue;
    const origin = Number.isFinite(s.origin) ? s.origin : 0;
    // its first downbeat: songBarCounter's own (a downbeat within TOL before the start is the start's)
    rows.push({ from: s.from, to: Number.isFinite(s.to) ? s.to : s.from, origin, key: r3(s.from), down: 4 * Math.ceil((s.from - TOL - origin) / 4), head: origin });
  }
  if (!rows.length) rows.push({ from: 0, to: Number.isFinite(A.totalBeats) ? A.totalBeats : 0, origin: 0, key: 0, down: 0, head: 0 });
  const g: Grid = { map: A.tempoMap, dur: A.dur, beatDur: A.beatDur, rows, bar: songBarCounter(A) };
  placeHeads(g);
  grids.set(A, g);
  return g;
}

/**
 * The range a key is in: the last whose first key is at or before it, else the first. A key half a thousandth below a
 * range's start — r3 of a start that rounds down — is that range's [0.24.0 fix]: Beat 1 on a marker at 21.33333 is
 * keyed at 21.333, and read in the range before, it named that range's last line plus 333 thousandths.
 */
function rowOf(g: Grid, kb: number): number {
  let lo = 0, hi = g.rows.length - 1;
  while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (g.rows[mid].key <= kb) lo = mid; else hi = mid - 1; }
  return lo;
}

/** Whether the key p lies in range i as rowOf reads it (the last range runs on past the song's end: the caller clamps). */
function inRow(g: Grid, i: number, p: number): boolean {
  return p >= g.rows[i].key && (i === g.rows.length - 1 || p < g.rows[i + 1].key);
}

/** Range i's last key: the one before the next range's first, or the song's end. */
const lastKey = (g: Grid, i: number) => (i < g.rows.length - 1 ? r3(g.rows[i + 1].key - 0.001) : r3(g.rows[i].to));
/** The last key of range i's head, the keys before its first downbeat's key — it has none when this is before its first key. */
const headEnd = (g: Grid, i: number) => Math.min(lastKey(g, i), r3(r3(g.rows[i].origin + g.rows[i].down) - 0.001));
/** The keys a … b, both counted. */
const keysIn = (a: number, b: number) => Math.round((b - a) * 1000) + 1;

/**
 * The line of the grid at origin o that the key kb reads, as its index from the origin: the last whose key (r3 of the
 * line) is at or before kb. A key snapped onto a line is r3 of it, above or below — half a thousandth at most — and
 * reads it, .000.
 */
function lineAt(o: number, kb: number): number {
  let k = Math.floor(kb - o + 0.0005);
  if (!Number.isSafeInteger(k)) return k;
  for (let n = 0; n < 3 && r3(o + k) > kb; n++) k--;
  for (let n = 0; n < 3 && r3(o + k + 1) <= kb; n++) k++;
  return k;
}

const phaseOf = (k: number) => (((k % 4) + 4) % 4) + 1;

/** A key read on the grid at origin o: the line it reads and the thousandths past that line's key, with r3(line's key + thou/1000) the key again. */
function readOn(o: number, kb: number): { k: number; thou: number } {
  const k = lineAt(o, kb);
  const at = r3(o + k);
  let thou = Math.min(999, Math.max(0, Math.round((kb - at) * 1000)));
  if (r3(at + thou / 1000) !== kb) {
    for (const t of [thou - 1, thou + 1]) if (t >= 0 && t <= 999 && r3(at + t / 1000) === kb) { thou = t; break; }
  }
  return { k, thou };
}

/** A key's label as a number within its bar's LABELS: (beat − 1) · 1000 + thousandths, read on the grid at origin o. */
function labelOn(o: number, kb: number): number {
  const { k, thou } = readOn(o, kb);
  return (phaseOf(k) - 1) * 1000 + thou;
}

/**
 * The bar of range i's line at L: songBarCounter at the line, or at the range's start for a line in its head. A line on
 * or past the range's end (the song's last line, on its very end) is no line songBarCounter counts: it closes the bar
 * before it, and on a downbeat it is the next bar's first beat — else the song's end would read the last bar's beat 1.
 */
function lineBar(g: Grid, i: number, L: number, phase: number): number {
  const R = g.rows[i];
  const at = Math.max(L, R.from);
  if (at < R.to - TOL) return g.bar(at);
  const before = g.bar(Math.max(R.from, R.to - 1e-6));
  return phase === 1 ? before + 1 : before;
}

/** The bar of range i's head: its first key's (songBarCounter at the range's start — one bar to the first downbeat). */
function headBar(g: Grid, i: number): number {
  const R = g.rows[i];
  const k = lineAt(R.origin, R.key);
  return lineBar(g, i, R.origin + k, phaseOf(k));
}

/**
 * The grid each range's head is read on [0.24.0 fix]. The song is laid out in parts — each range's head, then each of
 * its downbeats to the next — and a bar's labels are handed out part by part. A part that begins a bar reads its own
 * grid, and so does a downbeat always (it reads .1.000). A head that carries on a bar begun before it — a re-phased
 * range under half a beat with no downbeat, which songBarCounter folds into the running bar, or a range less than half
 * a beat after its bar's downbeat — reads its own grid while that gives it labels after every label the bar has used
 * (its first past the last) and still leaves the rest of the bar a label for each of its positions, and otherwise
 * carries on the grid the bar's part before it reads: its labels follow on from the last. So every bar of at most four
 * beats with one downbeat gives each position a label of its own. A bar with no room left is longer than four beats,
 * or the ruler draws two downbeats in it (the header's (a) and (b)): the head keeps its own grid there, and the later
 * of two positions that share a label is the one it means. The pickup is laid the other way, back from bar 1's
 * downbeat: its last range's head reads its own grid, each range before it its own while that gives labels before
 * every label after it and leaves the part before it room, and otherwise the grid of the part after it — past four
 * beats too, so a pickup longer than four beats shares only the labels of its first positions, with the four beats
 * before bar 1.
 */
function placeHeads(g: Grid): void {
  const { rows } = g;
  // the song's parts in order: each range's head, then each of its downbeats to the next — their keys and bar
  const parts: { i: number; head: boolean; first: number; last: number; bar: number }[] = [];
  rows.forEach((R, i) => {
    const last = lastKey(g, i), end = headEnd(g, i);
    if (end >= R.key) parts.push({ i, head: true, first: R.key, last: end, bar: headBar(g, i) });
    const kHi = lineAt(R.origin, last);
    // a range the grid cannot lay (unsafe indices, millions of lines) has no parts past its head
    if (end >= last || !Number.isSafeInteger(R.down) || !Number.isSafeInteger(kHi) || kHi - R.down > 4_000_000) return;
    for (let m = R.down; m <= kHi; m += 4) {
      parts.push({ i, head: false, first: Math.max(R.key, r3(R.origin + m)), last: Math.min(last, r3(r3(R.origin + m + 4) - 0.001)), bar: lineBar(g, i, R.origin + m, 1) });
    }
  });
  // the keys of its bar still to come after each part
  const rest = parts.map(() => 0);
  for (let j = parts.length - 2; j >= 0; j--) if (parts[j + 1].bar === parts[j].bar) rest[j] = rest[j + 1] + keysIn(parts[j + 1].first, parts[j + 1].last);
  // the bar the parts so far end in: its number, its first label, the last label it has used (counted from the first)
  // and the grid its last part reads
  let open: { bar: number; v0: number; used: number; o: number } | null = null;
  const pickup: number[] = [];
  parts.forEach((p, j) => {
    const R = rows[p.i], n = keysIn(p.first, p.last);
    if (p.bar <= 0) { if (p.head) pickup.push(j); return; }
    const v = labelOn(R.origin, p.first);
    if (!open || open.bar !== p.bar) { open = { bar: p.bar, v0: v, used: n - 1, o: R.origin }; return; }
    const u = (v - open.v0 + LABELS) % LABELS;
    if (u > open.used && u + n + (p.head ? rest[j] : 0) <= LABELS) { open.used = u + n - 1; open.o = R.origin; }
    else if (!p.head) open = { bar: p.bar, v0: v, used: n - 1, o: R.origin };   // a moved downbeat repeats the bar's labels: count on from it
    else if (open.used + n + rest[j] < LABELS) { R.head = open.o; open.used += n; }
    else { open.used = LABELS; open.o = R.origin; }
  });
  // the pickup, back from bar 1's downbeat: the labels counted down from its last key's, and the grid its part after reads
  const start = pickup.length ? parts[pickup[0]].first : 0;
  let o = NaN, top = 0, used = 0;
  for (let j = pickup.length - 1; j >= 0; j--) {
    const p = parts[pickup[j]], R = rows[p.i], n = keysIn(p.first, p.last);
    if (Number.isNaN(o)) { o = R.origin; top = labelOn(o, p.last); used = n - 1; continue; }
    const w = (top - labelOn(R.origin, p.last) + LABELS) % LABELS;
    if (w > used && w + n + keysIn(start, p.first) - 1 <= LABELS) { o = R.origin; used = w + n - 1; } else { R.head = o; used += n; }
  }
}

/**
 * BAR.BEAT of a beat, read at its key (r3): the line of its range's grid it reads (the last whose key is at or before
 * it), that line's phase on the grid, the thousandths past the line's key, and songBarCounter's bar at the line (at the
 * range's start for a line in its head, before the range begins). A key in a range's head reads the grid its head is
 * read on (placeHeads) — its own unless that would repeat a label its bar has used. `thou` is picked so that
 * r3(line's key + thou/1000) is the key again.
 */
export function barBeatOf(A: TimingA, beat: number): BarBeat {
  const g = gridOf(A);
  const kb = r3(Number.isFinite(beat) ? beat : 0);
  const i = rowOf(g, kb);
  const R = g.rows[i];
  const own = lineAt(R.origin, kb);
  const { k, thou } = readOn(own < R.down ? R.head : R.origin, kb);
  return { bar: lineBar(g, i, R.origin + own, phaseOf(own)), beat: phaseOf(k), thou };
}

/**
 * Every line a label can name, by bar: the lines the keys of each range read — its head's on the grid its head is read
 * on, the rest on its own — from the line its first key reads to the one its last key reads. A line on a marker names
 * something only when a key before the marker reads it (a key rounded down onto it): a key at or after the marker is
 * the next range's, and the line the range before would draw there is not one of its own — bar 9 of a 2/4 bar has no
 * beat 3 at the marker. The last range's line on the song's end is the song's end.
 */
function linesOf(g: Grid): Map<number, Line[]> {
  if (g.lines) return g.lines;
  const out = new Map<number, Line[]>();
  const lay = (i: number, o: number, kLo: number, kHi: number, barOf: (L: number, phase: number) => number) => {
    // a range the grid cannot lay (unsafe indices, millions of lines) names nothing, as tempoGridLines draws nothing
    if (!Number.isSafeInteger(kLo) || !Number.isSafeInteger(kHi) || kHi - kLo > 1_000_000) return;
    for (let k = kLo; k <= kHi; k++) {
      const L = o + k, phase = phaseOf(k), bar = barOf(L, phase);
      const list = out.get(bar);
      if (list) list.push({ L, i, bar, phase }); else out.set(bar, [{ L, i, bar, phase }]);
    }
  };
  g.rows.forEach((R, i) => {
    const last = lastKey(g, i), end = headEnd(g, i);
    if (end >= R.key) { const bar = headBar(g, i); lay(i, R.head, lineAt(R.head, R.key), lineAt(R.head, end), () => bar); }
    if (end < last) lay(i, R.origin, Math.max(R.down, lineAt(R.origin, R.key)), lineAt(R.origin, last), (L, phase) => lineBar(g, i, L, phase));
  });
  g.lines = out;
  return out;
}

const songHas = (bars: number) => `the song has ${bars} bar${bars === 1 ? '' : 's'}`;

/** The phases a bar has, said as a musician would: 'bar 9 has beats 1–2', 'bar 33 starts on beat 3'. */
function beatsItHas(bar: number, lines: readonly Line[]): string {
  const has = [...new Set(lines.map((l) => l.phase))].sort((a, b) => a - b);
  const run = has.every((p, j) => j === 0 || p === has[j - 1] + 1);
  const [lo, hi] = [has[0], has[has.length - 1]];
  if (!run) return `bar ${bar} has beats ${has.join(', ')}`;
  if (lo === 1) return hi === 1 ? `bar ${bar} has beat 1 only` : `bar ${bar} has beats 1–${hi}`;
  if (hi === 4) return `bar ${bar} starts on beat ${lo}`;
  return `bar ${bar} has beats ${lo}–${hi}`;
}

/**
 * The beat a BAR.BEAT names — barBeatOf's inverse. Every line a label can name with that bar and phase is a candidate
 * (a range's head line before its start included); the position is the line's key + thou/1000, and it counts only when
 * it lies in that line's range and reads back as the same label. Two that do (a bar with more positions than labels,
 * the header's (a) and (b)) → the later. A position past the song's end in its last bar is returned as it is — the
 * caller clamps it and says so — but only when no position in the song has the label: a head under half a beat before
 * the last bar reads beat 4 of it, and so would the bar's own beat 4 had the song not ended first.
 */
export function beatOfBarBeat(A: TimingA, bb: { bar: number; beat: number; thou: number }): { ok: true; beat: number } | { ok: false; reason: string } {
  const { bar, beat, thou } = bb;
  if (!Number.isInteger(beat) || beat < 1 || beat > 4) return { ok: false, reason: 'a bar has beats 1–4' };
  if (!Number.isInteger(thou) || thou < 0 || thou > 999) return { ok: false, reason: 'the third field is thousandths of a beat, 0–999' };
  const g = gridOf(A);
  const byBar = linesOf(g);
  const inBar = Number.isInteger(bar) ? byBar.get(bar) : undefined;
  const last = g.rows[g.rows.length - 1];
  const bars = g.bar(Math.max(last.from, last.to - 1e-6));          // the song's last bar (its end on a downbeat is the next bar's beat 1)
  if (!inBar) {
    if (bar > bars) return { ok: false, reason: songHas(bars) };
    if (bar === 0) return { ok: false, reason: 'the song has no bar 0 — it starts on its first downbeat' };
    return { ok: false, reason: `the song has no bar ${bar}` };
  }
  const lines = inBar.filter((l) => l.phase === beat);
  if (!lines.length) return { ok: false, reason: bar > bars ? songHas(bars) : beatsItHas(bar, inBar) };
  const endKey = r3(last.to);
  let best: number | null = null, past: number | null = null;
  let early: Line | null = null, late: Line | null = null;
  for (const l of lines) {
    const p = r3(r3(l.L) + thou / 1000);
    if (!inRow(g, l.i, p)) { if (p < g.rows[l.i].key) early = l; else late = l; continue; }
    const got = barBeatOf(A, p);
    if (got.bar !== bar || got.beat !== beat || got.thou !== thou) continue;
    if (p > endKey) { if (past === null || p > past) past = p; } else if (best === null || p > best) best = p;
  }
  if (best !== null || past !== null) return { ok: true, beat: best ?? (past as number) };
  if (late) {
    const end = g.rows[late.i + 1]?.key ?? r3(g.rows[late.i].to);
    return { ok: false, reason: `beat ${beat} of bar ${bar} is only ${Math.max(0, end - r3(late.L)).toFixed(3)} beat long` };
  }
  if (early) return { ok: false, reason: `bar ${bar} begins at ${formatBarBeat(A, g.rows[early.i].key)}` };
  return { ok: false, reason: `bar ${bar} has no beat ${beat}.${pad(thou, 3)}` };
}

/** '33.2.500': the bar, its beat 1–4 and the thousandths of a beat — always three fields. */
export function formatBarBeat(A: TimingA, beat: number): string {
  const { bar, beat: b, thou } = barBeatOf(A, beat);
  return `${bar}.${b}.${pad(thou, 3)}`;
}

/** 'm:ss.mmm' of the song (1:02.350). */
export function formatSeconds(sec: number): string {
  const ms = Math.round(Math.max(0, Number.isFinite(sec) ? sec : 0) * 1000);
  const m = Math.floor(ms / 60000);
  const rest = ms - m * 60000;
  return `${m}:${pad(Math.floor(rest / 1000), 2)}.${pad(rest % 1000, 3)}`;
}

/** A beat in a format: '130.5' | '33.2.500' | '1:02.350' | '00:01:02:10' (the transport's own readout at that instant). */
export function formatTime(beat: number, fmt: TimeFormat, ctx: TimeCtx): string {
  switch (fmt) {
    case 'barbeat': return formatBarBeat(ctx.A, beat);
    case 'seconds': return formatSeconds(beatToSeconds(ctx.A, beat));
    case 'tc': return smpte(beatToSeconds(ctx.A, beat), ctx.fps, ctx.tcOffset);
    default: return String(r3(beat));
  }
}

export type TimeEntry = { ok: true; kind: 'abs'; beat: number } | { ok: true; kind: 'rel'; delta: number } | { ok: false; reason: string };

const NUM = /^(?:\d+(?:\.\d*)?|\.\d+)$/;
const TIME_GRAMMAR = 'time takes a number, + or − beats, bar|beat, m:ss or a timecode';

/**
 * A typed time. `+x` / `-x` are beats to move by, in every format; `bar|beat` or `bar|beat.frac` (33|2, 33|2.5) is
 * BAR.BEAT in every format; `hh:mm:ss:ff` (`;ff` too) is a timecode, `m:ss[.xx…]` song seconds. A plain number is read
 * in the format on screen: a beat in BEATS; bar[.beat[.thousandths]] in BAR.BEAT (33 = bar 33 beat 1, 33.2.5 = 33.2.500);
 * seconds in SECONDS and TC. An absolute entry comes back as the raw beat: the caller rounds it to 1/1000 and clamps
 * it to the song, saying so.
 */
export function parseTimeEntry(text: string, fmt: TimeFormat, ctx: TimeCtx): TimeEntry {
  const t = String(text ?? '').trim().replace(/−/g, '-');
  const rel = /^([+-])\s*(\d+(?:\.\d*)?|\.\d+)$/.exec(t);
  if (rel) return { ok: true, kind: 'rel', delta: (rel[1] === '-' ? -1 : 1) * Number(rel[2]) };
  const bb = /^(\d+)\s*\|\s*(\d+)(?:\.(\d+))?$/.exec(t);
  if (bb) {
    const thou = bb[3] ? Math.min(999, Math.round(Number(`0.${bb[3]}`) * 1000)) : 0;
    return fromBarBeat(ctx.A, Number(bb[1]), Number(bb[2]), thou);
  }
  if (/^\d{1,2}[:;]\d{1,2}[:;]\d{1,2}[:;]\d{1,2}$/.test(t)) {
    const tc = parseTc(t, ctx.fps, ctx.tcOffset);
    return tc.ok ? { ok: true, kind: 'abs', beat: secondsToBeat(ctx.A, tc.seconds) } : tc;
  }
  if (/^\d+:\d+(?:\.\d+)?$/.test(t)) return { ok: true, kind: 'abs', beat: secondsToBeat(ctx.A, parseSeconds(t)) };
  if (fmt === 'barbeat' && /^[\d.]+$/.test(t)) {
    const m = /^(\d+)(?:\.(\d)(?:\.(\d{1,3}))?)?$/.exec(t);
    if (!m) return { ok: false, reason: 'BAR.BEAT reads 33, 33.2 or 33.2.500 — the bar, its beat 1–4, thousandths of a beat' };
    return fromBarBeat(ctx.A, Number(m[1]), m[2] ? Number(m[2]) : 1, m[3] ? Number(m[3].padEnd(3, '0')) : 0);
  }
  if (NUM.test(t)) {
    const n = Number(t);
    return { ok: true, kind: 'abs', beat: fmt === 'beats' ? n : secondsToBeat(ctx.A, n) };
  }
  return { ok: false, reason: TIME_GRAMMAR };
}

function fromBarBeat(A: TimingA, bar: number, beat: number, thou: number): TimeEntry {
  const r = beatOfBarBeat(A, { bar, beat, thou });
  return r.ok ? { ok: true, kind: 'abs', beat: r.beat } : r;
}

export type ValueOp = 'set' | 'add' | 'mul' | 'div' | 'invert';
export type ValueEntry = { ok: true; op: ValueOp; x: number; relative: boolean } | { ok: false; reason: string };

const VALUE_GRAMMAR = 'a value takes a number 0–1 (or 50%), =n, + or − n, *n, /n, or i to invert';

/**
 * A typed value: `n` or `=n` sets it, `+x` / `-x` add, `*x` / `/x` scale it about 0, `i` or `inv` inverts it (1 − v).
 * A trailing `%` is hundredths in any form (50% = 0.5, +10% = +0.1). Dividing by 0 and a negative multiplier or
 * divisor (every value below 0) are refused.
 */
export function parseValueEntry(text: string): ValueEntry {
  const t = String(text ?? '').trim().replace(/−/g, '-');
  if (/^(?:i|inv)$/i.test(t)) return { ok: true, op: 'invert', x: 0, relative: true };
  const m = /^([=+\-*/]?)\s*(-?)\s*(\d+(?:\.\d*)?|\.\d+)\s*(%?)$/.exec(t);
  if (!m) return { ok: false, reason: VALUE_GRAMMAR };
  const [, sign, neg, num, pct] = m;
  const x = Number(num) / (pct ? 100 : 1);
  if (neg && sign !== '*' && sign !== '/') return { ok: false, reason: VALUE_GRAMMAR };
  if (sign === '*' || sign === '/') {
    if (neg && x !== 0) return { ok: false, reason: `a negative ${sign === '*' ? 'multiplier' : 'divisor'} would put every value below 0 — values run 0–1` };
    if (sign === '/' && x === 0) return { ok: false, reason: '/0 divides by zero — /x takes a number above 0' };
    return { ok: true, op: sign === '*' ? 'mul' : 'div', x, relative: true };
  }
  if (sign === '+' || sign === '-') return { ok: true, op: 'add', x: sign === '-' ? -x : x, relative: true };
  return { ok: true, op: 'set', x, relative: false };
}

/** A value entry applied to a value: clamped to 0–1 and on the 1/1000 grid. */
export function applyValueEntry(v: number, e: Extract<ValueEntry, { ok: true }>): number {
  let out: number;
  switch (e.op) {
    case 'set': out = e.x; break;
    case 'add': out = v + e.x; break;
    case 'mul': out = v * e.x; break;
    case 'div': out = v / e.x; break;
    default: out = 1 - v;
  }
  if (!Number.isFinite(out)) out = v;
  return r3(Math.min(1, Math.max(0, out)));
}

/** 'm:ss' / 'm:ss.xx' / 'ss' → seconds (NaN when it is neither) — a copy of sections.parseTime, which song time may not import. */
export function parseSeconds(text: string): number {
  const m = /^\s*(?:(\d+):)?(\d+(?:\.\d+)?)\s*$/.exec(text);
  if (!m) return NaN;
  return (m[1] ? Number(m[1]) * 60 : 0) + Number(m[2]);
}
