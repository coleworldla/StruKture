import type { Analysis } from './analysis';

/** A tempo holds from start (audio seconds) until the next change or song end. */
export interface TempoRange { start: number; bpm: number; /** Beat 1 reference in audio seconds; may precede or follow this range. Absent in legacy maps. */ anchor?: number }
type Timing = Pick<Analysis, 'beatDur'> & { tempoMap?: TempoRange[] };

export function validateTempoMap(map: TempoRange[], dur: number): TempoRange[] {
  if (!map.length || map.length > 512) throw new Error('Use 1–512 tempo ranges.');
  const sorted = map.map((r) => ({ start: r.start, bpm: r.bpm, ...(r.anchor !== undefined ? { anchor: r.anchor } : {}) })).sort((a, b) => a.start - b.start);
  if (sorted[0].start !== 0) throw new Error('The first tempo range must start at 0.');
  sorted.forEach((r, i) => {
    if (!Number.isFinite(r.start) || r.start < 0 || r.start >= dur) throw new Error('Range starts must be inside the song.');
    if (!Number.isFinite(r.bpm) || r.bpm < 30 || r.bpm > 300) throw new Error('BPM must be between 30 and 300.');
    if (i && r.start - sorted[i - 1].start < 0.01) throw new Error('Tempo changes must be at least 0.01 seconds apart.');
    if (r.anchor !== undefined && (!Number.isFinite(r.anchor) || Math.abs(r.anchor) > 1e9)) throw new Error('Beat 1 reference must be a finite time within ±1,000,000,000 seconds.');
  });
  return sorted;
}

/**
 * A tempo map fitted to a song `dur` seconds long — one made for another length (Relink audio… to a shorter cut, a
 * library record restored onto that cut): validateTempoMap's map with the ranges that start past the end left out,
 * or undefined when that is still no valid map (validateTempoMap's own rules). Never throws, so a map that does not
 * fit is dropped or clipped where it is read rather than stopping whatever reads it half-way.
 */
export function fitTempoMap(map: TempoRange[] | undefined, dur: number): TempoRange[] | undefined {
  if (!map?.length) return undefined;
  try { return validateTempoMap(map, dur); } catch { /* clipped below */ }
  try { return validateTempoMap(map.filter((r) => r.start < dur), dur); } catch { return undefined; }
}

/** Continuous beat coordinates; old projects retain their original zero-based timing. */
export function secondsToBeat(A: Timing, seconds: number): number {
  const map = A.tempoMap;
  if (!map?.length) return seconds / A.beatDur;
  let beat = 0;
  for (let i = 0; i < map.length; i++) {
    const r = map[i];
    const end = map[i + 1]?.start ?? Infinity;
    if (seconds < end) return beat + (seconds - r.start) * r.bpm / 60;
    beat += (end - r.start) * r.bpm / 60;
  }
  return beat;
}

export function beatToSeconds(A: Timing, beat: number): number {
  const map = A.tempoMap;
  if (!map?.length) return beat * A.beatDur;
  let base = 0;
  for (let i = 0; i < map.length; i++) {
    const r = map[i];
    const span = ((map[i + 1]?.start ?? Infinity) - r.start) * r.bpm / 60;
    if (beat < base + span) return r.start + (beat - base) * 60 / r.bpm;
    base += span;
  }
  return 0;
}

/**
 * secondsToBeat as a clock for one timing, built once: the first beat of every range summed once — the same sum, in the
 * same order, with the same operations — and a time's range found by bisection over the ranges' ends, so every beat it
 * returns is secondsToBeat's own, bit for bit (a time on a range's end is the next range's: the same `<`). secondsToBeat
 * walks the map from its start for every call: a 200k-key lane re-timed on a 200-range map was forty million steps. The
 * timing is read as it is now (map, BPMs, beatDur): build another after it changes. A map whose ends do not rise (an
 * unsorted import, a NaN) gives no bisection its answer, and the clock asks secondsToBeat itself.
 */
export function makeSecondsToBeat(A: Timing): (seconds: number) => number {
  const map = A.tempoMap, beatDur = A.beatDur;
  if (!map?.length) return (seconds) => seconds / beatDur;
  const n = map.length, ends = new Float64Array(n), base = new Float64Array(n + 1);
  let beat = 0, sorted = true;
  for (let i = 0; i < n; i++) {
    const r = map[i];
    const end = map[i + 1]?.start ?? Infinity;
    ends[i] = end; base[i] = beat;
    if (i && !(ends[i - 1] <= ends[i])) sorted = false;
    beat += (end - r.start) * r.bpm / 60;
  }
  base[n] = beat;
  if (!sorted) { const timing = { beatDur, tempoMap: map }; return (seconds) => secondsToBeat(timing, seconds); }
  return (seconds) => {
    // the first range the time is before the end of (none: past the last end, Infinity or NaN — every range's beats)
    if (!(seconds < ends[n - 1])) return base[n];
    let lo = 0, hi = n - 1;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (seconds < ends[mid]) hi = mid; else lo = mid + 1; }
    const r = map[lo];
    return base[lo] + (seconds - r.start) * r.bpm / 60;
  };
}

/**
 * beatToSeconds as a clock for one timing, built once — makeSecondsToBeat's way: each range's first beat summed as
 * beatToSeconds sums it (its `base + span` is the next range's base, the one addition), a beat's range found by
 * bisection, the seconds it returns beatToSeconds' own, bit for bit. Bases that do not rise (a range with a NaN or
 * negative span) give no bisection its answer, and the clock asks beatToSeconds itself.
 */
export function makeBeatToSeconds(A: Timing): (beat: number) => number {
  const map = A.tempoMap, beatDur = A.beatDur;
  if (!map?.length) return (beat) => beat * beatDur;
  const n = map.length, base = new Float64Array(n + 1);
  let acc = 0, sorted = true;
  for (let i = 0; i < n; i++) {
    const r = map[i];
    const span = ((map[i + 1]?.start ?? Infinity) - r.start) * r.bpm / 60;
    base[i] = acc;
    acc += span;
    if (!(base[i] <= acc)) sorted = false;
  }
  base[n] = acc;
  if (!sorted) { const timing = { beatDur, tempoMap: map }; return (beat) => beatToSeconds(timing, beat); }
  return (beat) => {
    // the first range whose end (the next one's base) the beat is before (none: past them all, or NaN — 0, as beatToSeconds)
    if (!(beat < base[n])) return 0;
    let lo = 0, hi = n - 1;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (beat < base[mid + 1]) hi = mid; else lo = mid + 1; }
    const r = map[lo];
    return r.start + (beat - base[lo]) * 60 / r.bpm;
  };
}

export function bpmAt(A: Timing, seconds: number): number {
  const map = A.tempoMap;
  if (!map?.length) return 60 / A.beatDur;
  for (let i = map.length - 1; i >= 0; i--) if (seconds >= map[i].start) return map[i].bpm;
  return map[0].bpm;
}

/** Meter phase preserves the detected first beat for legacy, constant-tempo songs. */
export function gridBeatAt(A: Analysis, seconds: number): number {
  if (!A.tempoMap?.length) return (seconds - (A.beats[0] || 0)) / A.beatDur;
  let r = A.tempoMap[0];
  for (let i = A.tempoMap.length - 1; i >= 0; i--) if (A.tempoMap[i].start <= seconds) { r = A.tempoMap[i]; break; }
  const beat = r.anchor === undefined ? secondsToBeat(A, seconds) : (seconds - r.anchor) * r.bpm / 60;
  return Math.abs(beat - Math.round(beat)) < 1e-9 ? Math.round(beat) : beat;
}

/**
 * The meter beat that BARS count from [0.31.0]: 0 on a downbeat, 4 on the next. A song with a BPM / BEAT GRID counts from
 * its Beat-1 reference (gridBeatAt — its downbeats are its own grid lines every 4); a song without one counts from the
 * analysis' first DOWNBEAT, not its first beat: PHASE·BAR, the BAR / BEAT dots and the phrase number used beat index 0,
 * so on a song whose detected downbeats sit on beats 1, 5, 9 … every bar started a beat late. The beat phase is the same
 * as gridBeatAt's (a downbeat is a beat).
 */
export function gridBarBeatAt(A: Analysis, seconds: number): number {
  if (A.tempoMap?.length) return gridBeatAt(A, seconds);
  const beat = (seconds - (A.downbeats[0] ?? A.beats[0] ?? 0)) / A.beatDur;
  return Math.abs(beat - Math.round(beat)) < 1e-9 ? Math.round(beat) : beat;
}

/** One tempo range's grid: where the range runs in song beats (`from` … `to`) and the beat its own count starts from. */
export interface TempoGridSpan { from: number; to: number; origin: number }

/**
 * Each tempo range's grid, in order: its span in song beats and its origin — the beat its Beat-1
 * anchor puts line 0 on (0 for a range without one, so the grid runs on unbroken from the song's
 * start). The very numbers tempoGridLines lays its lines from; the rulers' song-wide bar count and
 * the GENERATOR's swing read them too, so all three agree on where a bar and a beat begin.
 *
 * Built once per tempo map (by the array's identity — applyTempoMap, undo and a project load all put a new
 * array in place, nothing edits one in place) and song length, frozen and shared: the rulers ask for it on
 * every frame (tempoGridLines, songBarCounter, songBeatCounter, snapTempoBeat), and each build was
 * secondsToBeat from the map's start for every range, 2 ms a call at 512 ranges. The numbers are the
 * uncached ones exactly: the same secondsToBeat, as its clock (makeSecondsToBeat).
 */
const gridSpanCache = new WeakMap<readonly TempoRange[], { dur: number; beatDur: number; spans: readonly TempoGridSpan[] }>();
export function tempoGridSpans(A: Pick<Analysis, 'beatDur' | 'dur' | 'tempoMap'>): readonly TempoGridSpan[] {
  const key = A.tempoMap?.length ? A.tempoMap : null;
  const hit = key && gridSpanCache.get(key);
  if (hit && Object.is(hit.dur, A.dur) && Object.is(hit.beatDur, A.beatDur)) return hit.spans;
  const map: readonly TempoRange[] = key ?? [{ start: 0, bpm: 60 / A.beatDur }];
  const beat = makeSecondsToBeat(A);
  const spans = Object.freeze(map.map((r, i) => {
    const from = beat(r.start);
    const to = beat(map[i + 1]?.start ?? A.dur);
    const origin = r.anchor === undefined ? 0 : from + (r.anchor - r.start) * r.bpm / 60;
    return Object.freeze({ from, to, origin });
  }));
  if (key) gridSpanCache.set(key, { dur: A.dur, beatDur: A.beatDur, spans });
  return spans;
}

/** Grid coordinates stay continuous while each explicit anchor resets beat/bar phase. */
export function tempoGridLines(A: Analysis, fromBeat: number, toBeat: number, division = 1): { beat: number; index: number; downbeat: boolean }[] {
  if (!Number.isFinite(fromBeat + toBeat + division) || division <= 0 || toBeat < fromBeat) return [];
  const out: { beat: number; index: number; downbeat: boolean }[] = [];
  for (const span of tempoGridSpans(A)) {
    const lo = Math.max(fromBeat, span.from);
    const end = span.to;
    const hi = Math.min(toBeat, end);
    const origin = span.origin;
    const first = Math.ceil((lo - origin) / division - 1e-8);
    const count = Math.ceil((hi - lo) / division) + 2;
    // Imported or partially edited timing must never trap the render loop at
    // an infinite/unsafe index. A visible grid cannot use millions of lines.
    if (!Number.isFinite(origin) || !Number.isSafeInteger(first) || !Number.isSafeInteger(count) || count < 1 || count > 1_000_000) continue;
    let previousBeat = -Infinity;
    for (let step = 0; step < count; step++) {
      const n = first + step;
      if (!Number.isSafeInteger(n)) break;
      const index = n * division, beat = origin + index;
      if (!Number.isFinite(beat) || beat <= previousBeat) break;
      previousBeat = beat;
      if (beat > hi + 1e-8 || beat >= end - 1e-8) break;
      if (beat < lo - 1e-8) continue;
      out.push({ beat, index, downbeat: Math.abs(index / 4 - Math.round(index / 4)) < 1e-8 });
    }
  }
  return out;
}

/**
 * The shortest bar (in beats) songBarCounter numbers as a bar of its own — the partial bar a range starts with,
 * the stub of a bar a range's end leaves, the stretch from one downbeat to the next across a marker — and the
 * nearest two beat lines songBeatCounter counts as two beats (in one bar or in two).
 */
export const PARTIAL_BAR_MIN = 0.5;

/**
 * The song's bars numbered as a musician counts them: bar 1 at the song's first downbeat, then one
 * more at every downbeat after it, whatever tempo ranges lie between — a range's Beat-1 anchor
 * re-phases the grid, it never starts the count again (the rulers used to number every anchored
 * range from 1, and the tempo editor gives every marker an anchor). A range that starts mid-bar on a
 * grid of its own phase begins with a partial bar, and that bar counts when it is at least half a beat
 * long (PARTIAL_BAR_MIN); shorter, it is no bar — a Beat 1 set a few ms after its marker (BEAT 1 HERE,
 * tempo detection) made a bar of 0.02 beat, every later number one too many, and the same downbeat one
 * lower with the anchor exactly on the marker — and the range starts on its downbeat as far as counting
 * goes: the sliver before it is that downbeat's bar. A range whose grid runs on in the phase of the one
 * before it (no anchor, or an anchor on the same bar lines) carries on the bar it starts in. Before the
 * first downbeat is the pickup: bar 0.
 *
 * The same half beat holds across a marker [0.23.1]: no numbered bar starts less than half a beat after
 * the one before it. A marker set a few ms late with Beat 1 on the true downbeat (ADD MARKER, then BEAT 1
 * a hair before it) leaves the range before it a last downbeat 0.02 beat before the marker — that stub
 * and the partial bar the new range starts with are ONE bar, the stub's downbeat's number, and the new
 * range's first downbeat the next (it was one more: a bar skipped between two drawn downbeats, and SIGNAL
 * NOTES, which labels every other bar, labelled the other half from there on). With Beat 1 on the late
 * marker itself the grid draws two downbeats 0.02 beat apart: the later one is the earlier one moved and
 * takes its number — both are drawn, both read the one number (nothing is left unlabelled: the rulers
 * write what the count says, and a label on each of two lines that close is one label to the eye).
 *
 * Returns a lookup, beat → the number of the bar that holds it, built once for the whole song (a
 * ruler asks it for every downbeat it draws). The positions are tempoGridSpans' own — tempoGridLines
 * draws exactly these downbeats; only the numbering is song-wide.
 */
export function songBarCounter(A: Pick<Analysis, 'beatDur' | 'dur' | 'tempoMap'>): (beat: number) => number {
  const TOL = 1e-8;                                                  // tempoGridLines' own tolerance at a range's ends
  const MIN = PARTIAL_BAR_MIN - TOL;
  const samePhase = (a: number, b: number) => { const q = (a - b) / 4; return Math.abs(q - Math.round(q)) < 1e-8; };
  // per range: where it starts, its origin, its first downbeat and the first that is the next range's
  // (in bars from the origin), the number its first downbeat's bar follows (startBar) and the number of
  // what lies before that downbeat (lead: the bar it starts in, or the first downbeat's own after a sliver)
  const rows: { from: number; origin: number; first: number; end: number; startBar: number; lead: number }[] = [];
  let bars = 0;
  let prev = NaN;
  let at = -Infinity;                                                // where bar `bars` began: its downbeat, or the range start of its partial bar
  for (const s of tempoGridSpans(A)) {
    const first = Math.ceil((s.from - TOL - s.origin) / 4);
    const end = Math.ceil((s.to - TOL - s.origin) / 4);
    if (!Number.isFinite(s.from) || !Number.isSafeInteger(first) || !Number.isSafeInteger(end)) {
      // a range tempoGridLines cannot draw (non-finite timing) adds no bar: the count carries on past it
      rows.push({ from: Number.isFinite(s.from) ? s.from : rows[rows.length - 1]?.from ?? 0, origin: NaN, first: 0, end: 0, startBar: bars, lead: bars });
      prev = NaN;
      continue;
    }
    const down = s.origin + 4 * first;                               // its first downbeat (past its end when it has none)
    const has = end > first;
    const onDownbeat = down <= s.from + TOL;
    const ownPhase = bars > 0 && !onDownbeat && !samePhase(s.origin, prev);
    // the partial bar it starts with runs to its first downbeat — or to its end, when it has none
    const head = Math.min(down, s.to) - s.from;
    // it starts a bar when it is half a beat long or has a downbeat after it (a sliver is that downbeat's bar) — and
    // when the bar before it has run half a beat: shorter, that stub and this partial bar are one bar, numbered as the stub
    let n = bars;
    if (ownPhase && (has || head >= MIN) && s.from - at >= MIN) { n += 1; at = s.from; }
    // its first downbeat starts the next bar — unless the bar it would close is under half a beat: then it is that
    // bar's start moved (the sliver's own downbeat, or the downbeat of the range before a few ms back) and has its number
    const again = has && down - at < MIN ? 1 : 0;
    rows.push({ from: s.from, origin: s.origin, first, end, startBar: n - again, lead: n });
    bars = has ? n - again + (end - first) : n;
    if (end - first > again) at = s.origin + 4 * (end - 1);
    prev = s.origin;
  }
  return (beat) => {
    if (!rows.length || !Number.isFinite(beat)) return 0;
    // the last range that has begun (a line within TOL of a range's start is that range's, as tempoGridLines draws it)
    let lo = 0, hi = rows.length - 1;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (rows[mid].from - TOL <= beat) lo = mid; else hi = mid - 1; }
    const r = rows[lo];
    if (!Number.isFinite(r.origin)) return r.startBar;
    const k = Math.min(r.end - 1, Math.floor((beat + TOL - r.origin) / 4));
    return k >= r.first ? r.startBar + (k - r.first) + 1 : r.lead;
  };
}

/**
 * The song's beats counted the way its bars are: every whole line of the grid (tempoGridLines at
 * division 1 — exactly those lines, where they are) is one beat more, song-wide, and beat 1 is the song's
 * first downbeat (bar 1's) — the lines of a pickup before it count 0, −1 … SIGNAL NOTES labels its bars
 * with it: it wrote 4 · (bar − 1) + 1, the number of the bar's first beat if every bar had four, and after
 * a partial bar or a range cut short that number matched no beat (113 at beat 113, then 129 at beat 124.3,
 * eleven lines on). In a song without anchors the grid starts on a downbeat at beat 0 and the count is the
 * line's index + 1, exactly the label it always had.
 *
 * One exception, the bars' own [0.23.1]: a range's first line less than half a beat (PARTIAL_BAR_MIN) after the
 * last line before it is that line moved — the same beat, whatever bar either is in. With Beat 1 on a marker set a
 * few ms late the grid draws the downbeat twice, 0.02 beat apart; counted as two beats every label after it read one
 * more than the same song with the marker on time (26 on bar 7 where the bars before it hold 24). It held only when
 * songBarCounter put both lines in one bar, and after a bar cut short (a 2/4 bar, then the late marker) the line the
 * range before it draws on the true downbeat is a mid-bar beat of ITS bar and the new range's first line begins the
 * next: two lines 0.02 beat apart, two beats, every later label one too high while the bar numbers were right. Two
 * lines that close are never two beats; half a beat apart or more they always are.
 *
 * Returns a lookup, beat → the count of the last line at or before it, built once for the whole song.
 */
export function songBeatCounter(A: Pick<Analysis, 'beatDur' | 'dur' | 'tempoMap'>): (beat: number) => number {
  const TOL = 1e-8;                                                  // tempoGridLines' own tolerance at a range's ends
  // per range: where it starts, its origin, its first line and the first that is the next range's (in beats
  // from the origin), the song-wide place (from 0) of its first line and of the last line before it
  const rows: { from: number; origin: number; first: number; end: number; base: number; lead: number }[] = [];
  let lines = 0;                                                     // the places laid so far
  let last = NaN;                                                    // where the last line laid is, in song beats
  let down = NaN;                                                    // the song-wide place (from 0) of the first downbeat line
  for (const s of tempoGridSpans(A)) {
    const first = Math.ceil(s.from - s.origin - TOL);
    const end = Math.ceil(s.to - TOL - s.origin);
    if (!Number.isFinite(s.from) || !Number.isFinite(s.origin) || !Number.isSafeInteger(first) || !Number.isSafeInteger(end)) {
      // a range tempoGridLines cannot draw (non-finite timing) lays no line: the count carries on past it
      rows.push({ from: Number.isFinite(s.from) ? s.from : rows[rows.length - 1]?.from ?? 0, origin: NaN, first: 0, end: 0, base: lines, lead: lines - 1 });
      continue;
    }
    const n = Math.max(0, end - first);
    const line = s.origin + first;                                   // its first line
    // (under half a beat after the last line laid: that line moved, the same beat — a downbeat, a mid-bar line, either bar)
    const again = n > 0 && line - last < PARTIAL_BAR_MIN - TOL ? 1 : 0;
    const base = lines - again;
    const d = Math.ceil(first / 4) * 4;                              // its first downbeat line
    if (Number.isNaN(down) && d < end) down = base + (d - first);
    rows.push({ from: s.from, origin: s.origin, first, end, base, lead: lines - 1 });
    lines = base + n;
    if (n > 0) last = s.origin + end - 1;
  }
  const one = Number.isNaN(down) ? 0 : down;
  return (beat) => {
    if (!rows.length || !Number.isFinite(beat)) return 0;
    // the last range that has begun (a line within TOL of a range's start is that range's, as tempoGridLines draws it)
    let lo = 0, hi = rows.length - 1;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (rows[mid].from - TOL <= beat) lo = mid; else hi = mid - 1; }
    const r = rows[lo];
    // (before its first line: the last line of the ranges before it)
    const k = Number.isFinite(r.origin) ? Math.min(r.end - 1, Math.floor(beat + TOL - r.origin)) : r.first - 1;
    return (k >= r.first ? r.base + (k - r.first) : r.lead) - one + 1;
  };
}

/** Choose an actual line, including across a marker with a different beat phase. */
export function snapTempoBeat(A: Analysis, beat: number, division: number): number {
  if (!Number.isFinite(beat + division) || division <= 0) return beat;
  if (!A.tempoMap?.some((r) => r.anchor !== undefined)) return Math.round(beat / division) * division;
  const candidates = tempoGridLines(A, Math.max(0, beat - division * 2), Math.min(A.totalBeats, beat + division * 2), division);
  return candidates.reduce((best, line) => Math.abs(line.beat - beat) <= Math.abs(best - beat) ? line.beat : best, candidates[0]?.beat ?? beat);
}

export function applyTempoMap(A: Analysis, ranges: TempoRange[]): void {
  const valid = validateTempoMap(ranges, A.dur);
  if (!A.baseGrid) A.baseGrid = { beats: [...A.beats], downbeats: [...A.downbeats], totalBeats: A.totalBeats };
  A.tempoMap = valid;
  A.totalBeats = secondsToBeat(A, A.dur);
  A.beats = []; A.downbeats = [];
  for (const line of tempoGridLines(A, 0, A.totalBeats)) {
    const t = beatToSeconds(A, line.beat);
    A.beats.push(t);
    if (line.downbeat) A.downbeats.push(t);
  }
}

/** An analysis without a tempo map: its own detected grid back, as it was before applyTempoMap. */
export function clearTempoMap(A: Analysis): void {
  if (!A.tempoMap) return;
  delete A.tempoMap;
  if (A.baseGrid) { A.beats = [...A.baseGrid.beats]; A.downbeats = [...A.baseGrid.downbeats]; A.totalBeats = A.baseGrid.totalBeats; }
}

/** Local autocorrelation with fractional lags, avoiding the old integer-lag BPM steps.
 * This is a suggestion, not a confidence-calibrated beat tracker. Silent spans return null.
 */
export function estimateRangeBpm(flux: Float32Array, fps: number, start: number, end: number, min = 60, max = 180): number | null {
  const lo = Math.max(0, Math.ceil(start * fps));
  const hi = Math.min(flux.length, Math.floor(end * fps));
  if (!Number.isFinite(lo + hi + min + max) || fps <= 0 || min < 30 || max > 300 || min >= max || hi - lo < fps * 4) return null;
  let power = 0, mean = 0;
  for (let i = lo; i < hi; i++) { power += flux[i] ** 2; mean += flux[i]; }
  mean /= hi - lo;
  if (power / (hi - lo) - mean ** 2 < 1e-6) return null;
  // Longer lags give finer BPM resolution; evaluate several beat separations.
  const score = (bpm: number) => {
    let sum = 0, weights = 0;
    for (const mult of [1, 2, 4, 8]) {
      const lag = fps * 60 * mult / bpm;
      const count = hi - lo - Math.ceil(lag);
      if (count < fps * 2) continue;
      let cross = 0, a2 = 0, b2 = 0;
      const whole = Math.floor(lag), frac = lag - whole;
      for (let i = lo; i < lo + count; i++) {
        const a = flux[i] - mean, b = flux[i + whole] * (1 - frac) + flux[i + whole + 1] * frac - mean;
        cross += a * b; a2 += a * a; b2 += b * b;
      }
      const weight = 1 / Math.sqrt(mult);
      sum += weight * cross / Math.sqrt(Math.max(1e-12, a2 * b2)); weights += weight;
    }
    return weights ? sum / weights : 0;
  };
  let bestBpm = min, best = 0;
  for (let bpm = min; bpm <= max; bpm += 0.5) { const s = score(bpm); if (s > best) { best = s; bestBpm = bpm; } }
  const coarse = bestBpm;
  for (let bpm = Math.max(min, coarse - 0.5); bpm <= Math.min(max, coarse + 0.5); bpm += 0.02) { const s = score(bpm); if (s > best) { best = s; bestBpm = bpm; } }
  return best < 0.12 ? null : Math.round(bestBpm * 100) / 100;
}
