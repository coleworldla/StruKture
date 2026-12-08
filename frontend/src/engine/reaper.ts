/**
 * REAPER round trip [0.40.0] — REAPER's own files read and written: a project (.rpp), the marker / region CSV of
 * REAPER's Region/Marker Manager, and (through midiRead.ts / midiFile.ts) the marker and cue-point events of a .mid.
 * Pure: no stores. What the reading turns into cues and sections is engine/reaperPlan.ts; applying it,
 * engine/reaperImport.ts.
 *
 * Where the syntax comes from (checked 2026-10-20; Cole has not sent real files yet — the build report lists what is
 * still unverified, marked (R) below):
 *  - Tokens: WDL's LineParser (github.com/justinfrankel/WDL, WDL/lineparse.h) — whitespace-separated; a token that
 *    starts with ", ' or a backtick runs to the next same quote, the quotes dropped; no escapes.
 *  - The header line `<REAPER_PROJECT 0.1 "7.20/win64" 1724271990`, `TEMPO 120 4 4`, a `<TEMPOENVEX` chunk
 *    (ACT, VIS, LANEHEIGHT, ARM, DEFSHAPE) and a marker line with trailing tokens
 *    `MARKER 1 12 =END 8 0 1 R {GUID} 0`: a project saved by REAPER 7.20 (pastebin.com/dunCegjs).
 *  - A region is two MARKER lines with the same index and the region flag set, its start then its end:
 *    `MARKER 1 0.017 "beginning" 1` / `MARKER 1 1200.0 "" 1` (Cockos forum, forums.cockos.com/showthread.php?t=17453).
 *  - Colours: "0 (default color), or ColorToNative(r,g,b)|0x1000000" (REAPER's ReaScript API, AddProjectMarker2);
 *    ColorToNative is the OS's RGB(): r | g<<8 | b<<16 on Windows, r<<16 | g<<8 | b in SWELL on macOS / Linux
 *    (WDL/swell/swell-types.h, "the byte ordering of RGB() etc is different than on win32").
 *  - Item fields: D_STARTOFFS "start offset in source media, in seconds", D_PLAYRATE, I_CHANMODE "0=normal,
 *    1=reverse stereo, 2=downmix, 3=left, 4=right" (ReaScript API) — written as SOFFS, PLAYRATE, CHANMODE.
 *  - The CSV: `#,Name,Start,End,Length` with `M1,MarkerName,0:03.500` and `R1,RegionName,0:07.000,0:11.000,0:04.000`
 *    (gist.github.com/X-Raym/509dbbf06a32819f2dbda085a54f3d45); a Color column is added by some versions, and one
 *    REAPER 5.18 on Windows wrote its R and B swapped (Cockos forum t=176421).
 */
import type { TempoRange } from './tempoMap';
import { parseTc, tcFps } from '@/time/smpte';
import { readMidi, ReaperFileError } from './midiRead';

export { ReaperFileError } from './midiRead';

export type ReaperFormat = 'rpp' | 'csv' | 'mid';
export interface ReaperMark { num?: number; name: string; pos: number; color?: string }
/** end = Infinity: to the song end (a region with no end line, a .mid marker with none after it) */
export interface ReaperRegion { num?: number; name: string; start: number; end: number; color?: string }
export interface ReaperItem { file: string; position: number; length: number; soffs: number; playrate: number; startpos: number }
export interface ReaperFile {
  format: ReaperFormat;
  markers: ReaperMark[];
  regions: ReaperRegion[];
  bpm?: number;
  items: ReaperItem[];
  platform?: 'win' | 'swell';
  /** how the file's times are read — said in the LOG line */
  timing: string;
  /** the times are already song times (a CSV in Hours:Minutes:Seconds:Frames read against the song's TC offset) */
  songTime?: boolean;
  fps?: string;
  textEvents?: number;
  notes: string[];
}

/** REAPER's render-bound markers: they mark where a render starts and ends, never a cue */
const RENDER_BOUND = /^=(START|END)$/i;
const boundNote = (name: string) => `REAPER's ${name.toUpperCase()} marker (where a render starts or ends) is not a cue — left out`;

// ---------- .rpp ----------

/** One .rpp line's tokens, as WDL's LineParser splits them (lineparse.h): quotes removed, no escapes. */
export function tokenizeRppLine(line: string): string[] {
  const out: string[] = [];
  let i = 0;
  const n = line.length;
  while (i < n) {
    while (i < n && (line[i] === ' ' || line[i] === '\t')) i++;
    if (i >= n) break;
    const q = line[i];
    if (q === '"' || q === "'" || q === '`') {
      const close = line.indexOf(q, i + 1);
      // an unterminated quote runs to the end of the line (LineParser refuses the line; one name is not worth that)
      const stop = close < 0 ? n : close;
      out.push(line.slice(i + 1, stop));
      i = stop + 1;
    } else {
      let j = i;
      while (j < n && line[j] !== ' ' && line[j] !== '\t') j++;
      out.push(line.slice(i, j));
      i = j;
    }
  }
  return out;
}

/** A REAPER colour → '#rrggbb' (undefined when it is 0 or has no 0x1000000 "custom colour" bit). */
export function reaperColorToHex(v: number, platform: 'win' | 'swell' = 'win'): string | undefined {
  if (!Number.isFinite(v) || !(v & 0x1000000)) return undefined;
  const x = v >>> 0;
  const [r, g, b] = platform === 'win' ? [x & 255, (x >>> 8) & 255, (x >>> 16) & 255] : [(x >>> 16) & 255, (x >>> 8) & 255, x & 255];
  return '#' + [r, g, b].map((c) => c.toString(16).padStart(2, '0')).join('');
}

/** '#rrggbb' → the colour REAPER on that system stores (0 for anything else): '#ff0000' → 16777471 (win), 33488896 (swell) */
export function hexToReaperColor(hex: string | undefined, platform: 'win' | 'swell' = 'win'): number {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex ?? '');
  if (!m) return 0;
  const [r, g, b] = [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16)];
  return (platform === 'win' ? r | (g << 8) | (b << 16) : (r << 16) | (g << 8) | b) + 0x1000000;
}

const firstWord = (line: string) => { const t = line.trimStart(); const k = t.search(/[ \t]/); return k < 0 ? t : t.slice(0, k); };
const num = (s: string | undefined) => { const v = Number(s); return Number.isFinite(v) ? v : NaN; };

/** A REAPER project's markers, regions, tempo and audio items. Throws R1 when the text is not a REAPER project. */
export function parseRpp(text: string): ReaperFile {
  const lines = text.replace(/^﻿/, '').split(/\r?\n/);
  const head = lines.findIndex((l) => l.trim() !== '');
  if (head < 0 || !lines[head].trim().startsWith('<REAPER_PROJECT')) throw new ReaperFileError('R1', 'it is not a REAPER project — its first line is not <REAPER_PROJECT');
  // the 3rd token names the build, "7.20/win64" · "6.0/macOS-arm64" · "7.0/linux-x86_64" (R: the non-Windows names)
  const platform: 'win' | 'swell' = /win/i.test(tokenizeRppLine(lines[head].trim())[2] ?? '') ? 'win' : 'swell';
  const notes: string[] = [];
  const markers: ReaperMark[] = [];
  type Ordered = ReaperRegion & { order: number };
  const regions: Ordered[] = [];
  const open = new Map<number, Ordered>();
  const items: ReaperItem[] = [];
  let bpm: number | undefined;
  // the chunk stack, the project itself first
  const stack: string[] = [];
  interface Take { soffs?: number; playrate?: number; file: string; fileDepth: number; startpos: number; sel: boolean }
  let item: { position: number; length: number; takes: Take[]; depth: number } | null = null;
  let sectionDepth = -1;
  let regionOrder = 0;

  for (let k = head; k < lines.length; k++) {
    const raw = lines[k];
    const w = firstWord(raw);
    if (!w) continue;
    if (w.startsWith('<')) {
      const name = w.slice(1).toUpperCase();
      stack.push(name);
      if (name === 'ITEM' && stack.includes('TRACK') && !item) item = { position: 0, length: 0, takes: [{ file: '', fileDepth: -1, startpos: 0, sel: false }], depth: stack.length };
      if (name === 'SOURCE' && item && /^SECTION$/i.test(tokenizeRppLine(raw.trim())[1] ?? '')) sectionDepth = stack.length;
      continue;
    }
    if (raw.trim() === '>') {
      if (item && stack.length === item.depth) {
        const take = item.takes.find((t) => t.sel) ?? item.takes[0];
        const soffs = take.soffs ?? item.takes[0].soffs ?? 0;
        items.push({ file: take.file, position: item.position, length: item.length, soffs, playrate: take.playrate ?? item.takes[0].playrate ?? 1, startpos: take.startpos });
        item = null;
      }
      if (stack.length === sectionDepth) sectionDepth = -1;
      stack.pop();
      continue;
    }
    if (stack.length === 1) {
      if (w === 'TEMPO' && bpm === undefined) { const v = num(tokenizeRppLine(raw.trim())[1]); if (v > 0) bpm = v; }
      else if (w === 'MARKER') {
        // MARKER idx pos name flags color … — tokens 1-5 only; the ones after (a GUID among them) are not read (R)
        const t = tokenizeRppLine(raw.trim());
        const idx = num(t[1]);
        const pos = num(t[2]);
        if (!Number.isFinite(pos)) continue;
        const name = t[3] ?? '';
        const flags = num(t[4]) || 0;
        const color = reaperColorToHex(num(t[5]) || 0, platform);
        const n = Number.isInteger(idx) ? idx : undefined;
        if (!(flags & 1)) {
          if (RENDER_BOUND.test(name.trim())) { notes.push(boundNote(name.trim())); continue; }
          markers.push({ ...(n !== undefined && { num: n }), name, pos, ...(color && { color }) });
          continue;
        }
        // a region: its first line opens it, the next line of that index closes it, whatever order REAPER wrote them in
        const key = n ?? -1;
        const was = open.get(key);
        if (!was) { open.set(key, { ...(n !== undefined && { num: n }), name, start: pos, end: Infinity, ...(color && { color }), order: regionOrder++ }); continue; }
        open.delete(key);
        // the line at the earlier time is the start; its name and colour first (REAPER leaves the end line's empty)
        const here = { name, color, pos };
        const there = { name: was.name, color: was.color, pos: was.start };
        const [first, second] = pos < was.start ? [here, there] : [there, here];
        const rColor = first.color ?? second.color;
        regions.push({ ...(was.num !== undefined && { num: was.num }), name: first.name || second.name, start: first.pos, end: second.pos, ...(rColor && { color: rColor }), order: was.order });
      }
      continue;
    }
    if (!item) continue;
    const top = stack.length;
    const take = item.takes[item.takes.length - 1];
    if (top === item.depth) {
      if (w === 'POSITION') item.position = num(tokenizeRppLine(raw.trim())[1]) || 0;
      else if (w === 'LENGTH') item.length = num(tokenizeRppLine(raw.trim())[1]) || 0;
      else if (w === 'SOFFS') { const v = num(tokenizeRppLine(raw.trim())[1]); if (Number.isFinite(v)) take.soffs = v; }
      else if (w === 'PLAYRATE') { const v = num(tokenizeRppLine(raw.trim())[1]); if (v > 0) take.playrate = v; }
      else if (w === 'TAKE') item.takes.push({ file: '', fileDepth: -1, startpos: 0, sel: /\bSEL\b/i.test(raw.trim().slice(4)) });
    } else if (stack[item.depth] === 'SOURCE') {
      // the innermost FILE of the take's source (a SECTION source wraps the real one)
      if (w === 'FILE' && top >= take.fileDepth) { take.file = tokenizeRppLine(raw.trim())[1] ?? ''; take.fileDepth = top; }
      else if (w === 'STARTPOS' && top === sectionDepth) take.startpos += num(tokenizeRppLine(raw.trim())[1]) || 0;
    }
  }
  for (const r of open.values()) {
    regions.push(r);
    notes.push(`region R${r.num ?? '?'} "${r.name}" has no end — it runs to the next region`);
  }
  // in the order their first lines came
  const inOrder: ReaperRegion[] = regions.sort((a, b) => a.order - b.order).map((r) => {
    const { order, ...rest } = r;
    void order;
    return rest;
  });
  return { format: 'rpp', markers, regions: inOrder, ...(bpm !== undefined && { bpm }), items, platform, timing: 'the project timeline', notes };
}

// ---------- REAPER's marker / region CSV ----------

/** One CSV line's cells — the separator is the one given, else a tab, else ';' (with no ','), else ','. Quotes as RFC 4180. */
export function splitCsvLine(line: string, sep = csvSeparator(line)): string[] {
  const cells: string[] = [];
  let cur = '';
  let q = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (q) {
      if (ch === '"' && line[i + 1] === '"') { cur += '"'; i++; }
      else if (ch === '"') q = false;
      else cur += ch;
    } else if (ch === '"') q = true;
    else if (ch === sep) { cells.push(cur); cur = ''; }
    else cur += ch;
  }
  cells.push(cur);
  return cells;
}

export function csvSeparator(line: string): string {
  return line.includes('\t') ? '\t' : line.includes(';') && !line.includes(',') ? ';' : ',';
}

/**
 * A REAPER Region/Marker Manager export: its first non-empty line has `#` first and Name and Start among the columns, and
 * a row is numbered `M<n>` or `R<n>` — or, with no rows at all, the header is REAPER's own (End and Length too). A running
 * order headed `#,Name,Start` with rows numbered 1, 2 … is a running order (the set-list parser has read it since before
 * 0.40.0), never a marker list.
 */
export function isReaperCsv(text: string): boolean {
  const lines = text.replace(/^﻿/, '').split(/\r?\n/).filter((l) => l.trim() !== '');
  const cells = reaperCsvHeader(lines[0]);
  if (!cells) return false;
  if (lines.length === 1) return cells.includes('end') && cells.includes('length');
  const sep = csvSeparator(lines[0]);
  return lines.slice(1).some((l) => /^[RM]\d+$/i.test((splitCsvLine(l, sep)[0] ?? '').trim()));
}

/** the header's cells, lower-cased, when it is the one of REAPER's list: `#` first, Name and Start among them */
function reaperCsvHeader(line: string | undefined): string[] | null {
  if (line == null) return null;
  const cells = splitCsvLine(line).map((c) => c.trim().toLowerCase());
  return cells[0] === '#' && cells.includes('name') && cells.includes('start') ? cells : null;
}

const MBT = 'its times are Measures.Beats, which StruKture cannot place without REAPER\'s tempo — in REAPER\'s Region/Marker Manager set the time format to Minutes:Seconds (or Hours:Minutes:Seconds:Frames) and export again';

type TimeKind = 'mbt' | 'hmsf' | 'ms' | 'sec' | 'int';
const KIND_RE: [TimeKind, RegExp][] = [
  ['mbt', /^\d+\.\d+\.\d+$/],
  ['hmsf', /^\d{1,2}[:;]\d{1,2}[:;]\d{1,2}[:;]\d{1,2}$/],
  ['ms', /^-?(?:(\d+):)?(\d+):(\d{1,2}(?:\.\d+)?)$/],
  ['sec', /^-?\d+\.\d+$/],
  ['int', /^-?\d+$/],
];
const kindOf = (cell: string): TimeKind | null => KIND_RE.find(([, re]) => re.test(cell))?.[0] ?? null;

function minSec(cell: string): number {
  const m = /^(-?)(?:(\d+):)?(\d+):(\d{1,2}(?:\.\d+)?)$/.exec(cell)!;
  const v = (m[2] ? Number(m[2]) * 3600 : 0) + Number(m[3]) * 60 + Number(m[4]);
  return m[1] ? -v : v;
}

/**
 * REAPER's marker / region CSV (Region/Marker Manager › Export). The time format must be Minutes:Seconds (optionally with
 * hours), plain seconds, or Hours:Minutes:Seconds:Frames — which REAPER writes with the project's own timecode offset,
 * so it is read against the song's TC offset at the frame rate of Settings › TIMECODE. Measures.Beats, seconds that
 * could all be Measures.Beats (17.1, 33.3) and samples / frames are refused with what to change in REAPER.
 */
export function parseReaperCsv(text: string, o: { fps?: string; tcOffset?: string } = {}): ReaperFile {
  const lines = text.replace(/^﻿/, '').split(/\r?\n/);
  const headAt = lines.findIndex((l) => l.trim() !== '');
  // (the header decides: REAPER's header with no M / R rows is a list with no markers or regions — R9)
  if (!reaperCsvHeader(lines[headAt])) throw new ReaperFileError('R2', 'it is not a REAPER marker / region list — the first line must be #,Name,Start,End,Length');
  const sep = csvSeparator(lines[headAt]);
  const head = splitCsvLine(lines[headAt], sep).map((c) => c.trim().toLowerCase());
  const col = (...names: string[]) => head.findIndex((h) => names.includes(h));
  const iNum = col('#'), iName = col('name'), iStart = col('start'), iEnd = col('end'), iLen = col('length'), iColor = col('color', 'colour');
  const { fps: rate } = tcFps(o.fps);
  const nom = Math.round(rate);
  const fpsLabel = tcFps(o.fps).sel;
  const tc = o.tcOffset || '00:00:00:00';
  const notes: string[] = [];
  const rows: { line: number; kind: 'R' | 'M'; n: number; name: string; start: string; end: string; len: string; color: string }[] = [];
  let skipped = 0;
  for (let k = headAt + 1; k < lines.length; k++) {
    if (!lines[k].trim()) continue;
    const c = splitCsvLine(lines[k], sep);
    const m = /^([RM])(\d+)$/i.exec((c[iNum] ?? '').trim());
    if (!m) { skipped++; continue; }
    rows.push({ line: k + 1, kind: m[1].toUpperCase() as 'R' | 'M', n: Number(m[2]), name: (c[iName] ?? '').trim(), start: (c[iStart] ?? '').trim(), end: iEnd >= 0 ? (c[iEnd] ?? '').trim() : '', len: iLen >= 0 ? (c[iLen] ?? '').trim() : '', color: iColor >= 0 ? (c[iColor] ?? '').trim() : '' });
  }
  if (skipped) notes.push(`${skipped} row${skipped === 1 ? ' was not a marker or region' : 's were not markers or regions'}`);
  // a Measures.Beats cell anywhere (17.1.50) makes the whole list Measures.Beats: REAPER's "minimal" form drops a zero
  // beat fraction (R: unverified), so its on-beat cells (17.1) look like seconds — never a mix of formats (R5)
  if (rows.some((r) => [r.start, r.end, r.len].some((c) => kindOf(c) === 'mbt'))) throw new ReaperFileError('R3', MBT);
  // one time format for every Start cell
  let kind: TimeKind | null = null;
  for (const r of rows) {
    const k = kindOf(r.start);
    if (!k) throw new ReaperFileError('R6', `row ${r.line}: "${r.start}" is not a time`);
    if (kind && k !== kind) throw new ReaperFileError('R5', `its Start column mixes time formats (row ${r.line}: "${r.start}")`);
    kind = k;
  }
  // seconds that could all be bar.beat (17.1 · 33.3: Measures.Beats minimal on the beat) cannot be placed: refused, never
  // guessed (R: REAPER's Seconds format writes three decimals, 17.100 — unverified; a 0 after the dot, 17.0 or 3.05, or a
  // third decimal anywhere is no beat, so the list is seconds)
  const asBeats = /^(\d+)\.([1-9]\d?)$/.exec(rows[0]?.start ?? '');
  if (kind === 'sec' && asBeats && rows.every((r) => /^\d+\.[1-9]\d?$/.test(r.start))) {
    throw new ReaperFileError('R3', `its times could be seconds or Measures.Beats ("${rows[0].start}" is ${Number(rows[0].start)} s, or bar ${asBeats[1]} beat ${asBeats[2]}), and StruKture cannot tell which — in REAPER's Region/Marker Manager set the time format to Minutes:Seconds (or Hours:Minutes:Seconds:Frames) and export again`);
  }
  if (kind === 'int') throw new ReaperFileError('R4', 'its times are samples or frames — in REAPER\'s Region/Marker Manager set the time format to Minutes:Seconds (or Hours:Minutes:Seconds:Frames) and export again');
  /** a time cell → seconds (song time for Hours:Minutes:Seconds:Frames: negative before the song's TC offset) */
  const read = (cell: string, line: number, asLength = false): number => {
    if (kind === 'hmsf') {
      const f = /[:;](\d{1,2})$/.exec(cell);
      if (kindOf(cell) !== 'hmsf' || !f) throw new ReaperFileError('R6', `row ${line}: "${cell}" is not a time`);
      if (Number(f[1]) >= nom) throw new ReaperFileError('R6b', `row ${line}: "${cell}" has frame ${f[1]}, past the ${fpsLabel} fps of Settings › TIMECODE — export it at that frame rate, set the frame rate first, or import the .rpp`);
      const r = parseTc(cell, o.fps, asLength ? '00:00:00:00' : tc);
      if (r.ok) return r.seconds;
      if (/before the song/.test(r.reason)) {
        // before the song: how far before it (parseTc reads song time only), so a region's length still places its end
        const abs = parseTc(cell, o.fps, '00:00:00:00');
        const base = parseTc(tc, o.fps, '00:00:00:00');
        if (abs.ok && base.ok) return abs.seconds - base.seconds;
      }
      throw new ReaperFileError('R6', `row ${line}: "${cell}" is not a time`);
    }
    if (kindOf(cell) !== kind && !(kind === 'sec' && kindOf(cell) === 'int')) throw new ReaperFileError('R6', `row ${line}: "${cell}" is not a time`);
    return kind === 'ms' ? minSec(cell) : Number(cell);
  };
  const hex = (c: string) => (/^#?[0-9a-f]{6}$/i.test(c) ? '#' + c.replace('#', '').toLowerCase() : undefined);
  const markers: ReaperMark[] = [];
  const regions: ReaperRegion[] = [];
  for (const r of rows) {
    const start = read(r.start, r.line);
    const color = hex(r.color);
    if (r.kind === 'M') {
      if (RENDER_BOUND.test(r.name)) { notes.push(boundNote(r.name)); continue; }
      markers.push({ num: r.n, name: r.name, pos: start, ...(color && { color }) });
      continue;
    }
    let end = Infinity;
    if (r.end) end = read(r.end, r.line);
    else if (r.len) end = start + read(r.len, r.line, true);
    regions.push({ num: r.n, name: r.name, start, end, ...(color && { color }) });
  }
  const timing = kind === 'hmsf' ? `H:M:S:F at ${fpsLabel} fps against the TC offset ${tc}` : kind === 'sec' ? 'seconds' : 'Minutes:Seconds';
  return { format: 'csv', markers, regions, items: [], timing, ...(kind === 'hmsf' && { songTime: true, fps: fpsLabel }), notes };
}

// ---------- the dispatcher ----------

export const MAX_MARKERS = 2000;
export const MAX_REGIONS = 500;

/** A REAPER file by its extension: .rpp, a .csv / .txt marker list, a .mid / .midi. Refuses with ReaperFileError. */
export function parseReaperFile(fileName: string, data: string | Uint8Array, o: { fps?: string; tcOffset?: string } = {}): ReaperFile {
  const ext = (/\.([^.\\/]+)$/.exec(fileName)?.[1] ?? '').toLowerCase();
  const text = () => (typeof data === 'string' ? data : new TextDecoder('utf-8').decode(data));
  let file: ReaperFile;
  if (ext === 'rpp') file = parseRpp(text());
  else if (ext === 'csv' || ext === 'txt') file = parseReaperCsv(text(), o);
  else if (ext === 'mid' || ext === 'midi') {
    const m = readMidi(typeof data === 'string' ? new TextEncoder().encode(data) : data);
    const cues = m.metas.filter((x) => x.type === 0x07);
    const marks = m.metas.filter((x) => x.type === 0x06);
    // the file's tempo: its first, unless that one only holds a lead-in bar (one 4/4 bar long, then the song's tempo) —
    // how StruKture's export lines REAPER's bars up with the song's downbeats (reaperTempoPoints)
    const [t0, t1] = m.tempos;
    const leadIn = !!t0 && !!t1 && t0.sec <= 0.001 && Math.abs(t1.sec - 240 / t0.bpm) <= 0.005;
    file = {
      format: 'mid',
      markers: cues.map((c) => ({ name: c.text, pos: c.sec })),
      regions: marks.map((x, k) => ({ name: x.text, start: x.sec, end: marks[k + 1]?.sec ?? Infinity })),
      ...(t0 && { bpm: (leadIn ? t1 : t0).bpm }),
      items: [],
      timing: 'the file\'s own tempo map',
      textEvents: m.textEvents,
      notes: m.notes,
    };
    if (!file.markers.length && !file.regions.length && m.textEvents > 0) throw new ReaperFileError('R9b', `it has no marker or cue-point events (it has ${m.textEvents} text event${m.textEvents === 1 ? '' : 's'} — StruKture reads markers and cue points only)`);
  } else throw new ReaperFileError('R16', 'StruKture reads REAPER markers from a .rpp, a .csv / .txt or a .mid');
  if (!file.markers.length && !file.regions.length) throw new ReaperFileError('R9', 'it has no markers or regions');
  if (file.markers.length > MAX_MARKERS) throw new ReaperFileError('R10a', `it has ${file.markers.length} markers — at most ${MAX_MARKERS} go into one song`);
  if (file.regions.length > MAX_REGIONS) throw new ReaperFileError('R10b', `it has ${file.regions.length} regions — at most ${MAX_REGIONS} go into one song`);
  return file;
}

// ---------- writers ----------

const p2 = (v: number) => String(v).padStart(2, '0');

/** Seconds as REAPER's Minutes:Seconds, whole ms: 0 → '0:00.000', 83.4567 → '1:23.457', 3723.5 → '1:02:03.500' */
export function reaperTime(sec: number): string {
  const ms = Math.max(0, Math.round((Number.isFinite(sec) ? sec : 0) * 1000));
  const h = Math.floor(ms / 3600000);
  const m = Math.floor((ms % 3600000) / 60000);
  const s = Math.floor((ms % 60000) / 1000);
  const f = String(ms % 1000).padStart(3, '0');
  return h ? `${h}:${p2(m)}:${p2(s)}.${f}` : `${m}:${p2(s)}.${f}`;
}

const rnum = (x: number) => String(Number(x.toFixed(6)));

/**
 * The tempo a REAPER export writes: the song's tempo map (else one range at the analysis BPM), with a lead-in bar so
 * REAPER's bars meet the song's downbeats from bar 2 — REAPER's bar 1 starts at 0:00, the song's first downbeat
 * rarely does. No tempo at all: 120 BPM and `bpm: null`.
 */
export function reaperTempoPoints(o: { tempoMap?: readonly TempoRange[] | null; beatDur?: number | null; firstDownbeat?: number | null }): { points: { t: number; bpm: number }[]; bpm: number | null; leadIn: number | null } {
  const map = o.tempoMap?.length ? o.tempoMap : null;
  const ranges = map ? map.map((r) => ({ start: r.start, bpm: r.bpm })) : o.beatDur && o.beatDur > 0 ? [{ start: 0, bpm: 60 / o.beatDur }] : null;
  if (!ranges) return { points: [{ t: 0, bpm: 120 }], bpm: null, leadIn: null };
  const fix = (x: number) => Number(x.toFixed(6));
  const bpm0 = ranges[0].bpm;
  const plain = ranges.map((r) => ({ t: fix(r.start), bpm: fix(r.bpm) }));
  // where beat 1 of a bar falls: the map's own anchor (0 for a map without one — its grid starts at 0), else the analysis' first downbeat
  const d0 = map ? (map[0].anchor ?? 0) : (o.firstDownbeat ?? 0);
  const barLen = 240 / bpm0;
  const d = ((d0 % barLen) + barLen) % barLen;
  if (d < 0.002 || barLen - d < 0.002) return { points: plain, bpm: fix(bpm0), leadIn: null };
  const L = d < barLen / 2 ? d + barLen : d;
  if (ranges[1] && ranges[1].start <= L + 0.01) return { points: plain, bpm: fix(bpm0), leadIn: null };
  return { points: [{ t: 0, bpm: fix(240 / L) }, { t: fix(L), bpm: fix(bpm0) }, ...plain.slice(1)], bpm: fix(bpm0), leadIn: fix(L) };
}

/** A string token as REAPER writes it: "…", else '…', else `…`, else backticks turned into ' inside `…` (R: the last two) */
export function rppQuote(s: string): string {
  const v = s.replace(/\r?\n|\r/g, ' ');
  if (!v.includes('"')) return `"${v}"`;
  if (!v.includes("'")) return `'${v}'`;
  if (!v.includes('`')) return `\`${v}\``;
  return `\`${v.replace(/`/g, "'")}\``;
}

/** REAPER's item source type by the audio file's extension (R: MP3 / VORBIS / VIDEO — WAVE and FLAC are seen in saved projects) */
export function rppSourceType(file: string): string {
  const ext = (/\.([^.\\/]+)$/.exec(file)?.[1] ?? '').toLowerCase();
  if (['wav', 'wave', 'aif', 'aiff', 'aifc'].includes(ext)) return 'WAVE';
  if (ext === 'mp3') return 'MP3';
  if (ext === 'flac') return 'FLAC';
  if (ext === 'ogg' || ext === 'oga') return 'VORBIS';
  if (['m4a', 'mp4', 'aac'].includes(ext)) return 'VIDEO';
  return 'WAVE';
}

export interface RppWrite {
  songName: string;
  /** the audio file's name and its path (REAPER shows the item offline when the path is not there) */
  audioName: string;
  audioPath: string;
  dur: number;
  /** the song's music channel: the item plays that side only */
  channel?: 'left' | 'right';
  tempo: { points: { t: number; bpm: number }[]; bpm: number | null };
  markers: { num: number; t: number; name: string; color?: string }[];
  regions: { num: number; start: number; end: number; name: string; color?: string }[];
  platform: 'win' | 'swell';
  /** unix seconds for the header (tests pass one) */
  now?: number;
}

/** A REAPER project: the song's audio at 0:00 on one track, its tempo, the cues as markers and the sections as regions. */
export function writeRpp(o: RppWrite): string {
  const L: string[] = [];
  const build = o.platform === 'win' ? '6.0/win64' : '6.0/macOS-arm64';
  L.push(`<REAPER_PROJECT 0.1 "${build}" ${Math.round(o.now ?? Date.now() / 1000)}`);
  L.push('  RIPPLE 0');
  L.push(`  TEMPO ${rnum(o.tempo.bpm ?? o.tempo.points[0]?.bpm ?? 120)} 4 4`);
  if (o.tempo.points.length > 1) {
    // (R) PT <time> <bpm> <shape>: shape 1 = square, a step at each point as the song's own tempo ranges change
    L.push('  <TEMPOENVEX', '    ACT 1 -1', '    VIS 1 0 1', '    LANEHEIGHT 0 0', '    ARM 0', '    DEFSHAPE 1 -1 -1');
    for (const p of o.tempo.points) L.push(`    PT ${rnum(p.t)} ${rnum(p.bpm)} 1`);
    L.push('  >');
  }
  const color = (c?: string) => hexToReaperColor(c, o.platform);
  type Entry = { at: number; region: boolean; lines: string[] };
  const entries: Entry[] = [
    ...o.regions.map((r) => ({ at: r.start, region: true, lines: [`  MARKER ${r.num} ${rnum(r.start)} ${rppQuote(r.name)} 1 ${color(r.color)}`, `  MARKER ${r.num} ${rnum(r.end)} "" 1`] })),
    ...o.markers.map((m) => ({ at: m.t, region: false, lines: [`  MARKER ${m.num} ${rnum(m.t)} ${rppQuote(m.name)} 0 ${color(m.color)}`] })),
  ];
  entries.sort((a, b) => a.at - b.at || Number(b.region) - Number(a.region));
  for (const e of entries) L.push(...e.lines);
  L.push('  <TRACK', `    NAME ${rppQuote(o.songName)}`, '    <ITEM', '      POSITION 0', `      LENGTH ${rnum(o.dur)}`, '      LOOP 0', `      NAME ${rppQuote(o.audioName)}`, '      SOFFS 0', '      PLAYRATE 1 1 0 -1 0 0.0025');
  if (o.channel === 'left' || o.channel === 'right') L.push(`      CHANMODE ${o.channel === 'left' ? 3 : 4}`);
  L.push(`      <SOURCE ${rppSourceType(o.audioPath || o.audioName)}`, `        FILE ${rppQuote(o.audioPath || o.audioName)}`, '      >', '    >', '  >', '>');
  return L.join('\n') + '\n';
}

/** the first word of every line writeRpp writes */
const WRITTEN = new Set(['<REAPER_PROJECT', 'RIPPLE', 'TEMPO', '<TEMPOENVEX', 'ACT', 'VIS', 'LANEHEIGHT', 'ARM', 'DEFSHAPE', 'PT', '>', 'MARKER', '<TRACK', 'NAME', '<ITEM', 'POSITION', 'LENGTH', 'LOOP', 'SOFFS', 'PLAYRATE', 'CHANMODE', '<SOURCE', 'FILE']);

/**
 * A .rpp as StruKture's export writes it: its own header build ("6.0/win64" / "6.0/macOS-arm64") and only lines
 * writeRpp writes. A project REAPER saved has its own build and many more lines (tracks' FX, the view, the render
 * settings …) — that is the programmer's work, and an export again never writes over it.
 */
export function isStruKtureRpp(text: string): boolean {
  const lines = text.replace(/^﻿/, '').split(/\r?\n/).filter((l) => l.trim() !== '');
  if (!lines.length) return false;
  const head = tokenizeRppLine(lines[0].trim());
  if (head[0] !== '<REAPER_PROJECT' || !['6.0/win64', '6.0/macOS-arm64'].includes(head[2] ?? '')) return false;
  return lines.every((l) => WRITTEN.has(firstWord(l)));
}

/** REAPER's marker / region CSV (Region/Marker Manager › Import): regions first on a tie, Minutes:Seconds times. */
export function reaperCsv(o: { markers: { num: number; t: number; name: string }[]; regions: { num: number; start: number; end: number; name: string }[] }): string {
  const cell = (s: string) => { const v = s.replace(/\r?\n|\r/g, ' '); return /[",]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v; };
  const rows = [
    ...o.regions.map((r) => ({ at: r.start, region: true, text: `R${r.num},${cell(r.name)},${reaperTime(r.start)},${reaperTime(r.end)},${reaperTime(r.end - r.start)}` })),
    ...o.markers.map((m) => ({ at: m.t, region: false, text: `M${m.num},${cell(m.name)},${reaperTime(m.t)},,` })),
  ].sort((a, b) => a.at - b.at || Number(b.region) - Number(a.region));
  return ['#,Name,Start,End,Length', ...rows.map((r) => r.text)].join('\n') + '\n';
}
