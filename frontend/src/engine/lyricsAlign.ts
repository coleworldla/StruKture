/**
 * Pasted lyrics → timed words. The user's text is always the right words;
 * the engine's transcript supplies the timing. A global sequence alignment
 * (Needleman–Wunsch on normalised tokens with fuzzy matches) pairs pasted
 * words with transcribed words; matched words take the transcript's time,
 * the rest are interpolated between their timed neighbours. Lines follow the
 * pasted text, so verse / chorus structure survives. Pure and import-free
 * apart from the types.
 */
import type { LyricLine, LyricWord, Lyrics } from './lyricsTypes';

export interface AlignReport {
  /** pasted words that found a transcribed word */
  matched: number;
  total: number;
  /** transcript words left unmatched (typically hallucinations or missed lines) */
  unmatchedTranscript: number;
}

export const normToken = (s: string): string => s.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '');

/** Lines of the pasted text: blank lines and [Chorus]-style headers dropped, words keep their punctuation for display. */
export function pasteLines(text: string): string[][] {
  return text.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !/^\[.*\]$/.test(l) && !/^\(.*\)$/.test(l) && !/^(verse|chorus|bridge|intro|outro|hook|pre-chorus|refrain|instrumental)\b[\s\d:]*$/i.test(l))
    .map((l) => l.split(/\s+/).filter((w) => normToken(w).length > 0));
}

function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  let prev = new Array<number>(b.length + 1); let cur = new Array<number>(b.length + 1);
  for (let j = 0; j <= b.length; j++) prev[j] = j;
  for (let i = 1; i <= a.length; i++) {
    cur[0] = i;
    for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    [prev, cur] = [cur, prev];
  }
  return prev[b.length];
}

/** 0–1 token similarity; short tokens need an exact match, longer ones tolerate a spelling or two. */
export function tokenSim(a: string, b: string): number {
  if (a === b) return 1;
  const L = Math.max(a.length, b.length);
  if (L < 3) return 0;
  if (a.startsWith(b) || b.startsWith(a)) return Math.max(0.6, Math.min(a.length, b.length) / L);
  return 1 - levenshtein(a, b) / L;
}

const MATCH = 0.62;

/**
 * Align pasted tokens (rows) with transcript tokens (cols). Returns for every
 * pasted token the index of its transcript twin or -1.
 */
export function alignTokens(paste: string[], transcript: string[]): number[] {
  const n = paste.length; const m = transcript.length;
  const GAP = -0.6; const MISS = -1.2;
  const W = m + 1;
  const score = new Float32Array((n + 1) * W);
  const move = new Uint8Array((n + 1) * W); // 1 diag · 2 up (skip paste) · 3 left (skip transcript)
  for (let i = 1; i <= n; i++) { score[i * W] = i * GAP; move[i * W] = 2; }
  for (let j = 1; j <= m; j++) { score[j] = j * GAP; move[j] = 3; }
  for (let i = 1; i <= n; i++) {
    const a = paste[i - 1];
    for (let j = 1; j <= m; j++) {
      const s = tokenSim(a, transcript[j - 1]);
      const diag = score[(i - 1) * W + (j - 1)] + (s >= MATCH ? 1 + 2 * s : MISS);
      const up = score[(i - 1) * W + j] + GAP;
      const left = score[i * W + (j - 1)] + GAP;
      let best = diag; let mv = 1;
      if (up > best) { best = up; mv = 2; }
      if (left > best) { best = left; mv = 3; }
      score[i * W + j] = best; move[i * W + j] = mv;
    }
  }
  const out = new Array<number>(n).fill(-1);
  let i = n; let j = m;
  while (i > 0 || j > 0) {
    const mv = i === 0 ? 3 : j === 0 ? 2 : move[i * W + j];
    if (mv === 1) { if (tokenSim(paste[i - 1], transcript[j - 1]) >= MATCH) out[i - 1] = j - 1; i--; j--; }
    else if (mv === 2) i--;
    else j--;
  }
  return out;
}

/**
 * Build word-timed lyrics from pasted text and a transcript. `songDur`
 * clamps the extrapolated ends. Words without a twin are marked `x: 1`
 * (estimated timing) and get confidence 0.3.
 */
export function alignLyricsToText(text: string, transcript: Lyrics, songDur = Infinity): { lyrics: Lyrics; report: AlignReport } {
  const lines = pasteLines(text);
  const flatPaste: { w: string; line: number }[] = [];
  lines.forEach((ws, li) => ws.forEach((w) => flatPaste.push({ w, line: li })));
  const engineLines = transcript.raw ?? transcript.lines;
  const tWords: LyricWord[] = [];
  for (const ln of engineLines) for (const w of ln.words) tWords.push(w);
  const map = alignTokens(flatPaste.map((p) => normToken(p.w)), tWords.map((w) => normToken(w.w)));
  const n = flatPaste.length;
  const s = new Float64Array(n); const e = new Float64Array(n); const est = new Uint8Array(n);
  let matched = 0;
  for (let i = 0; i < n; i++) {
    const k = map[i];
    if (k >= 0) { s[i] = tWords[k].s; e[i] = tWords[k].e; matched++; } else est[i] = 1;
  }
  // interpolate the unmatched runs between their timed neighbours (weights = characters)
  const AVG = 0.35;
  let i = 0;
  while (i < n) {
    if (!est[i]) { i++; continue; }
    let j = i; while (j < n && est[j]) j++;
    const prevEnd = i > 0 ? e[i - 1] : null;
    const nextStart = j < n ? s[j] : null;
    const chars = flatPaste.slice(i, j).map((p) => Math.max(1, normToken(p.w).length));
    const totalChars = chars.reduce((a, b) => a + b, 0);
    let from: number; let to: number;
    if (prevEnd != null && nextStart != null) { from = prevEnd; to = Math.max(nextStart, prevEnd + 0.05 * (j - i)); }
    else if (prevEnd != null) { from = prevEnd; to = Math.min(songDur, prevEnd + AVG * (j - i)); }
    else if (nextStart != null) { to = nextStart; from = Math.max(0, nextStart - AVG * (j - i)); }
    else { from = 0; to = Math.min(songDur, AVG * (j - i)); }
    let t = from;
    for (let k = i; k < j; k++) {
      const d = (to - from) * (chars[k - i] / totalChars);
      s[k] = t; e[k] = Math.max(t + 0.02, t + d * 0.9); t += d;
    }
    i = j;
  }
  // monotonic safety
  for (let k = 1; k < n; k++) if (s[k] < s[k - 1]) { s[k] = s[k - 1]; e[k] = Math.max(e[k], s[k] + 0.02); }
  const outLines: LyricLine[] = lines.map((ws, li) => {
    const words: LyricWord[] = [];
    for (let k = 0; k < n; k++) {
      if (flatPaste[k].line !== li) continue;
      const w: LyricWord = { w: flatPaste[k].w, s: r3(s[k]), e: r3(e[k]), p: est[k] ? 0.3 : (tWords[map[k]].p ?? 1) };
      if (est[k]) w.x = 1;
      words.push(w);
    }
    return { s: words[0]?.s ?? 0, e: words[words.length - 1]?.e ?? 0, text: ws.join(' '), words };
  }).filter((ln) => ln.words.length > 0);
  const lyrics: Lyrics = {
    ...transcript, lines: outLines, raw: engineLines, pasted: text, engine: `${transcript.engine.replace(/ · aligned.*$/, '')} · aligned to pasted lyrics`,
    aligned: { matched, total: n }, createdAt: new Date().toISOString(),
  };
  return { lyrics, report: { matched, total: n, unmatchedTranscript: tWords.length - matched } };
}

const r3 = (v: number) => Math.round(v * 1000) / 1000;

export interface AlignSpan { text: string; start: number; end: number; lines: number[] }

export interface AlignSpanOptions {
  /** a vocal gap (s, between anchored lines) at least this long starts a new passage */
  gap?: number;
  /** audio kept before a passage's first and after its last anchored word (s) */
  pad?: number;
  /** a passage's text stays under this many characters (the native job takes 4000 a span) */
  maxChars?: number;
}

/**
 * Audio windows for the acoustic aligner: one per PASSAGE — the lines sung
 * without a long gap between them — so each window holds every word sung in
 * it. Windows never overlap; neighbouring passages split the gap between them.
 * (Until 0.37.1 every line had its own padded window, and the first word of a
 * line was free to land on the previous line's last words.) A line without
 * engine twins (`x` words only) rides with its neighbours: no passage breaks
 * next to it. The aligner then places every word of a span inside its window.
 */
export function alignSpans(aligned: Lyrics, songDur: number, opts: AlignSpanOptions = {}): AlignSpan[] {
  const gap = opts.gap ?? 4;
  const pad = opts.pad ?? 3;
  const maxChars = opts.maxChars ?? 3000;
  const lines = aligned.lines;
  const dur = Number.isFinite(songDur) && songDur > 0 ? songDur : Math.max(1, ...lines.map((l) => l.e + 5));
  const anchored = lines.map((ln) => {
    const w = ln.words.filter((x) => !x.x);
    return w.length ? { s: Math.min(...w.map((x) => x.s)), e: Math.max(...w.map((x) => x.e)) } : null;
  });
  const text = lines.map((ln) => ln.words.map((w) => w.w).join(' '));
  const groups: number[][] = [];
  let lastEnd: number | null = null;
  let chars = 0;
  lines.forEach((ln, i) => {
    if (!ln.words.length) return;
    const a = anchored[i];
    const cur = groups[groups.length - 1];
    if (!cur || (a && lastEnd != null && a.s - lastEnd >= gap) || chars + text[i].length + 1 > maxChars) { groups.push([i]); chars = 0; } else cur.push(i);
    chars += text[i].length + 1;
    if (a) lastEnd = Math.max(lastEnd ?? 0, a.e);
  });
  // the anchored time nearest a passage edge, looking outwards from it (a line's own times when nothing is anchored)
  const endBefore = (k: number): number => { for (let i = k; i >= 0; i--) if (anchored[i]) return anchored[i]!.e; return lines[k].e; };
  const startFrom = (k: number): number => { for (let i = k; i < lines.length; i++) if (anchored[i]) return anchored[i]!.s; return lines[k].s; };
  const bounds = groups.map(() => ({ start: 0, end: dur }));
  groups.forEach((g, n) => {
    if (n === 0) bounds[n].start = anchored[g[0]] ? Math.max(0, anchored[g[0]]!.s - pad) : 0;
    if (n === groups.length - 1) { const last = g[g.length - 1]; bounds[n].end = anchored[last] ? Math.min(dur, anchored[last]!.e + pad) : dur; return; }
    const left = endBefore(g[g.length - 1]);
    const right = startFrom(groups[n + 1][0]);
    const mid = (left + right) / 2;
    bounds[n].end = Math.min(dur, Math.max(left, Math.min(mid, left + pad)));
    bounds[n + 1].start = Math.max(0, Math.min(right, Math.max(mid, right - pad)));
  });
  return groups.map((g, n) => ({ text: g.map((i) => text[i]).join('\n'), start: bounds[n].start, end: Math.max(bounds[n].start, bounds[n].end), lines: g }));
}

/** `snapped` [0.48.2]: the aligner started it where the voice comes in after a pause (snap_voice_entries) */
export interface AlignedWord { text: string; startSec: number; endSec: number; confidence: number; span: number; snapped?: boolean }

/** A gap between two sung words shorter than this (s) is a consonant, not a breath: the first word bridges it. */
const BRIDGE = 0.25;

/**
 * Whether an unsure aligner time still fits the engine's word. Whisper starts
 * a word the moment the word before it ends, so after a breath the next word —
 * or the one after it — swallows the breath and begins early by all of it. The
 * true onset lies between the twin's start and the end of the word after it:
 * [s − 0.5, next.e + 0.75] keeps that and drops the aligner's guesses where the
 * text is missing sung repeats and it ran on into later audio.
 */
export function fitsTwin(a: { startSec: number }, w: { s: number; e: number }, next: { e: number } = w): boolean {
  return a.startSec >= w.s - 0.5 && a.startSec <= Math.max(w.e, next.e) + 0.75;
}

/**
 * Merge the aligner's times into the words, span by span, in order. The aligner
 * (a speech model) is only sure about part of sung words, so: a confident
 * aligner time wins, and so does an unsure one that fits the engine twin's span
 * (`fitsTwin`); otherwise a word keeps its engine twin's time when it has one;
 * a word with neither stays an estimate (`x`).
 */
export function applyAlignedWords(aligned: Lyrics, spans: AlignSpan[], words: AlignedWord[], minConf = 0.2): { lyrics: Lyrics; timed: number; engine: number; unsure: number; snapped: number } {
  const bySpan = new Map<number, AlignedWord[]>();
  for (const w of words) { const arr = bySpan.get(w.span) || []; arr.push(w); bySpan.set(w.span, arr); }
  const lines = aligned.lines.map((ln) => ({ ...ln, words: ln.words.map((w) => ({ ...w })) }));
  let timed = 0; let engine = 0; let unsure = 0; let snapped = 0;
  spans.forEach((sp, k) => {
    const got = bySpan.get(k) || [];
    // the engine's own times, in span order, for the fit test (the copies above change as they are timed)
    const twins = sp.lines.flatMap((li) => aligned.lines[li]?.words ?? []);
    let cursor = 0;
    for (const li of sp.lines) {
      for (const w of lines[li].words) {
        const twin = twins[cursor];
        const a = got[cursor++];
        if (!a) { if (w.x) unsure++; else engine++; continue; }
        if (a.confidence >= minConf || (!w.x && a.confidence > 0 && fitsTwin(a, twin, twins[cursor] ?? twin))) {
          w.s = r3(a.startSec); w.e = r3(Math.max(a.endSec, a.startSec + 0.02)); w.p = Math.max(0.3, Math.min(1, a.confidence)); delete w.x; timed++; if (a.snapped) snapped++;
        } else if (!w.x) {
          engine++; // keep whisper's twin time
        } else {
          w.s = r3(a.startSec); w.e = r3(Math.max(a.endSec, a.startSec + 0.02)); w.p = 0.3; w.x = 1; unsure++;
        }
      }
    }
  });
  // monotonic safety after mixing two timing sources: a word that would start before the one sung ahead of it
  // starts where that one ends; then no word runs on past the start of the next, and a word stays lit across a
  // consonant's dip into the next (under BRIDGE s) — only a breath or a rest leaves the reader dark
  const flat = lines.flatMap((ln) => ln.words);
  for (let i = 1; i < flat.length; i++) {
    const p = flat[i - 1]; const w = flat[i];
    if (w.s < p.s) { w.s = r3(Math.max(p.e, p.s + 0.02)); w.e = r3(Math.max(w.e, w.s + 0.02)); }
  }
  for (let i = 0; i + 1 < flat.length; i++) {
    const w = flat[i]; const n = flat[i + 1];
    if ((w.e > n.s || n.s - w.e < BRIDGE) && n.s > w.s) w.e = n.s;
  }
  for (const ln of lines) { if (ln.words.length) { ln.s = ln.words[0].s; ln.e = Math.max(ln.words[ln.words.length - 1].e, ln.s + 0.02); } }
  return { lyrics: { ...aligned, lines, aligned: aligned.aligned ? { ...aligned.aligned, timed } : { matched: 0, total: words.length, timed } }, timed, engine, unsure, snapped };
}
