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

/** A word as it is compared: no case, accents or punctuation. Letters of every script count: until 0.66.0 only a-z did. */
export const normToken = (s: string): string => s.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^\p{L}\p{N}\p{M}]+/gu, '');

/** A heading, not a sung line: "Chorus", "Verse 2:", "Pre-Chorus". */
const HEADING = /^(verse|chorus|bridge|intro|outro|hook|pre-chorus|refrain|instrumental)\b[\s\d:]*$/i;
/** A bracketed note about the song: "(Verse 1: Mara Vell)", or a line made only of the words such notes are made of. */
const PART = /^(verse|chorus|bridge|intro|outro|hook|pre-?\s?chorus|post-?\s?chorus|refrain|interlude|instrumental|breakdown)\b[\s\d]*(:.*)?$/i;
const NOTE_WORDS = new Set('verse chorus bridge intro outro hook pre post prechorus postchorus refrain interlude instrumental break breakdown build buildup drop solo tag coda repeat repeats fade fades spoken whispered ad lib adlib adlibs beat bass drum drums guitar piano synth sax strings vocal vocals'.split(' '));
/** Words that make no note by themselves: "(again and again)" is sung, "(Fade out)", "(Repeat the chorus)", "(2 times)" are notes. */
const NOTE_FILL = new Set('the a in out up and to again time times twice'.split(' '));
/** On a line of its own without brackets "Drop" or "Repeat" may be sung; in brackets it is a note. */
function isNote(inner: string): boolean {
  if (PART.test(inner)) return true;
  const words = inner.toLowerCase().split(/[^\p{L}\p{N}\p{M}×]+/u).filter((w) => w && w !== 'x' && w !== '×');
  const count = words.filter((w) => /^[x×]?\d+[x×]?$/.test(w)).length;
  const known = words.filter((w) => NOTE_WORDS.has(w)).length;
  return words.every((w) => /\d/.test(w) || NOTE_WORDS.has(w) || NOTE_FILL.has(w))
    && (known > 0 || !words.length || count === words.length || (count > 0 && words.every((w) => /\d|^times?$/.test(w))));
}

/**
 * Lines of the pasted text: blank lines and headings ([Chorus], Verse 2:, (Bridge), (x2)) dropped, words keep their
 * punctuation for display. A sung line written in brackets — a backing vocal, an echo — is a line like any other
 * (until 0.66.0 every line in round brackets was dropped).
 */
export function pasteLines(text: string): string[][] {
  return text.split(/\r?\n/).map((l) => l.trim()).filter((l) => {
    if (!l || /^\[.*\]$/.test(l) || HEADING.test(l)) return false;
    const inner = /^\((.*)\)$/.exec(l);
    return !inner || !isNote(inner[1].trim());
  }).map((l) => l.split(/\s+/).filter((w) => normToken(w).length > 0)).filter((ws) => ws.length > 0);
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
 * alignTokens for lines of words [0.66.0]. "Hold the lantern low / (hold it low)" heard once: which "low" was it? The
 * letters cannot tell, the lines can — a stretch nobody heard is a whole line far more often than the end of one and the
 * start of the next. So each unheard stretch slides, as far as its own words repeat, to where it starts and ends with a
 * line (what a diff does with a blank line it could draw in two places).
 */
export function alignLines(lines: string[][], heard: string[]): number[] {
  const words = lines.flat();
  const map = alignTokens(words, heard);
  const starts = new Set<number>(); let at = 0;
  for (const l of lines) { starts.add(at); at += l.length; }
  starts.add(at);
  const fit = (from: number, to: number): number => (starts.has(from) ? 1 : 0) + (starts.has(to) ? 1 : 0);
  const n = words.length;
  for (let i = 0; i < n; i++) {
    if (map[i] >= 0) continue;
    let j = i; while (j < n && map[j] < 0) j++;
    let best = 0; let score = fit(i, j);
    for (let d = 1; j + d - 1 < n && map[j + d - 1] >= 0 && words[i + d - 1] === words[j + d - 1]; d++) if (fit(i + d, j + d) > score) { score = fit(i + d, j + d); best = d; }
    for (let d = 1; i - d >= 0 && map[i - d] >= 0 && words[i - d] === words[j - d]; d++) if (fit(i - d, j - d) > score) { score = fit(i - d, j - d); best = -d; }
    for (let k = 0; k < best; k++) { map[i + k] = map[j + k]; map[j + k] = -1; }
    for (let k = 1; k <= -best; k++) { map[j - k] = map[i - k]; map[i - k] = -1; }
    i = Math.max(i, j + best) - 1;
    while (i + 1 < n && map[i + 1] < 0) i++;
  }
  return map;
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
  const map = alignLines(lines.map((ws) => ws.map(normToken)), tWords.map((w) => normToken(w.w)));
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

/** `hold` [0.66.0]: per word of the text, the song time the transcript heard it at, or -1 when it did not (heardTimes) */
export interface AlignSpan { text: string; start: number; end: number; lines: number[]; hold?: number[] }

export interface AlignSpanOptions {
  /** a vocal gap (s, between anchored lines) at least this long starts a new passage */
  gap?: number;
  /** audio kept before a passage's first and after its last anchored word (s) */
  pad?: number;
  /** send the times the transcript heard the words at along, so a passage can be the whole song (WHOLE_SONG) */
  hold?: boolean;
  /** a passage's text stays under this many characters (the native job takes 4000 a span) */
  maxChars?: number;
  /** and its audio under this many seconds: the aligner's path over an hour-long mix does not fit in memory */
  maxSec?: number;
}

/** One window over the whole song, its words held to where they were heard [0.66.0]. */
export const WHOLE_SONG: AlignSpanOptions = { gap: Infinity, pad: Infinity, maxChars: 3900, maxSec: 1200, hold: true };

/**
 * The time each word was heard at, for the aligner to start from, or null for a word it has to find by itself [0.66.0].
 * A transcribed word was heard where it stands. A pasted word was heard when it has an engine twin that can be trusted:
 * one with a neighbour that matches too, and not in a run of the same word ("no, no, no") that the engine heard longer
 * or shorter — there nobody knows which "no" is which.
 */
export function heardTimes(l: Lyrics): (number | null)[] {
  const words = l.lines.flatMap((ln) => ln.words);
  if (!l.pasted || !l.raw) return words.map((w) => (w.x ? null : w.s));
  const heard = l.raw.flatMap((ln) => ln.words);
  const a = words.map((w) => normToken(w.w)); const b = heard.map((w) => normToken(w.w));
  const twin = alignLines(l.lines.map((ln) => ln.words.map((w) => normToken(w.w))), b);
  const run = (t: string[], i: number): number => {
    let from = i; let to = i;
    while (from > 0 && t[from - 1] === t[i]) from--;
    while (to + 1 < t.length && t[to + 1] === t[i]) to++;
    return to - from;
  };
  return words.map((_, i) => {
    const k = twin[i];
    if (k < 0) return null;
    const near = (i > 0 && twin[i - 1] === k - 1 && k > 0) || (i + 1 < words.length && twin[i + 1] === k + 1);
    return near && run(a, i) === run(b, k) ? heard[k].s : null;
  });
}

/** How many words of the text a lyric word is (a segment that came without word times is one word, "all of it"). */
const tokensOf = (w: string): number => Math.max(1, w.trim().split(/\s+/).length);

/**
 * Audio windows for the acoustic aligner: one per PASSAGE — the lines sung
 * without a long gap between them — so each window holds every word sung in
 * it. Windows never overlap; neighbouring passages split the gap between them.
 * (Until 0.37.1 every line had its own padded window, and the first word of a
 * line was free to land on the previous line's last words.) A line without
 * engine twins (`x` words only) rides with its neighbours: no passage breaks
 * next to it. The aligner then places every word of a span inside its window.
 * With WHOLE_SONG [0.66.0] there is one window: a passage's window closed 3 s
 * after its last HEARD line, so a pasted line the engine had missed was squeezed
 * in before it. The words' heard times keep the lines in place instead; a text
 * too long for one job is cut at its longest rest.
 */
export function alignSpans(aligned: Lyrics, songDur: number, opts: AlignSpanOptions = {}): AlignSpan[] {
  const gap = opts.gap ?? 4;
  const maxChars = opts.maxChars ?? 3000;
  const maxSec = opts.maxSec ?? Infinity;
  const lines = aligned.lines;
  const dur = Number.isFinite(songDur) && songDur > 0 ? songDur : Math.max(1, ...lines.map((l) => l.e + 5));
  const pad = dur > maxSec ? Math.min(opts.pad ?? 3, 60) : opts.pad ?? 3;
  const anchored = lines.map((ln) => {
    const w = ln.words.filter((x) => !x.x);
    return w.length ? { s: Math.min(...w.map((x) => x.s)), e: Math.max(...w.map((x) => x.e)) } : null;
  });
  const text = lines.map((ln) => ln.words.map((w) => w.w).join(' '));
  const groups: number[][] = [];
  let lastEnd: number | null = null;
  let chars = 0;
  // where a passage's anchored words begin, for its length
  const since = (g: number[]): number => { for (const k of g) if (anchored[k]) return anchored[k]!.s; return Infinity; };
  // the rest before each line: from the last anchored word ahead of it to its own first one
  const rest = new Array<number>(lines.length).fill(-1);
  lines.forEach((ln, i) => {
    if (!ln.words.length) return;
    const a = anchored[i];
    let cur = groups[groups.length - 1];
    if (a && lastEnd != null) rest[i] = a.s - lastEnd;
    const full = () => chars + text[i].length + 1 > maxChars || (!!a && !!cur && a.e - since(cur) > maxSec);
    if (cur && full() && opts.hold && cur.length > 1) {
      // cut at the longest rest in the second half of the text so far, not wherever the limit fell
      let used = 0; let cut = -1;
      cur.forEach((k, n) => { if (n && used * 2 >= chars && (cut < 0 || rest[k] > rest[cur[cut]])) cut = n; used += text[k].length + 1; });
      if (cut > 0 && rest[i] < rest[cur[cut]]) { groups.push(cur.splice(cut)); cur = groups[groups.length - 1]; chars = cur.reduce((n, k) => n + text[k].length + 1, 0); }
    }
    if (!cur || (a && lastEnd != null && a.s - lastEnd >= gap) || full()) { groups.push([i]); chars = 0; } else cur.push(i);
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
  const spans: AlignSpan[] = groups.map((g, n) => ({ text: g.map((i) => text[i]).join('\n'), start: bounds[n].start, end: Math.max(bounds[n].start, bounds[n].end), lines: g }));
  if (opts.hold) {
    const heard = heardTimes(aligned);
    const first: number[] = []; let at = 0;
    for (const ln of lines) { first.push(at); at += ln.words.length; }
    for (const sp of spans) {
      sp.hold = sp.lines.flatMap((i) => lines[i].words.flatMap((w, j) => {
        const t = heard[first[i] + j];
        return [t == null ? -1 : t, ...new Array<number>(tokensOf(w.w) - 1).fill(-1)];
      }));
    }
  }
  return spans;
}

/**
 * `snapped` [0.48.2]: the aligner started it where the voice comes in after a pause (snap_voice_entries). `held` [0.66.0]:
 * placed by the path that knows where the transcript heard the words (held_path), so its time needs no second opinion.
 */
export interface AlignedWord { text: string; startSec: number; endSec: number; confidence: number; span: number; snapped?: boolean; held?: boolean }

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
 * a word with neither stays an estimate (`x`). A `held` time already weighed the
 * twin against the voice: it is taken, and only a word the engine never heard
 * whose letters the aligner barely found stays an estimate.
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
    let cursor = 0; let nth = 0;
    for (const li of sp.lines) {
      for (const w of lines[li].words) {
        const twin = twins[nth++];
        const size = tokensOf(w.w);
        const last = got[cursor + size - 1];
        let a = got[cursor]; cursor += size;
        if (a && last && size > 1) a = { ...a, endSec: Math.max(a.endSec, last.endSec) };
        if (!a) { if (w.x) unsure++; else engine++; continue; }
        if (a.confidence >= minConf || (!w.x && a.confidence > 0 && (a.held || fitsTwin(a, twin, twins[nth] ?? twin)))) {
          w.s = r3(a.startSec); w.e = r3(Math.max(a.endSec, a.startSec + 0.02)); w.p = Math.max(0.3, Math.min(1, a.confidence)); delete w.x; timed++; if (a.snapped) snapped++;
        } else if (!w.x) {
          engine++; // keep whisper's twin time
        } else if (!(a.confidence > 0)) {
          unsure++; // nothing the aligner can spell (another script, a number): its place between the words around it stands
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
