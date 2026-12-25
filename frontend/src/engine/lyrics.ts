import { secondsToBeat } from './tempoMap';
/**
 * LYRICS — word-timed transcription of the song's vocal stem. Only the
 * separated vocals go to the engine (faster-whisper in the managed stem
 * environment, offline, through the native timed-transcript job), which is
 * what keeps the words accurate against a full mix. Results live with the
 * song (project + library record + `Songs\<slug>\Lyrics\`), feed a routing
 * source (word pulses), the GENERATOR, and export as CSV for other software.
 */
import { create } from 'zustand';
import { E, songDataFor, type KfTrack } from './state';
import { lyricsTimed, lyricsVoiceTiming, sameLines, wordsSignature, type Lyrics, type LyricLine, type LyricWord } from './lyricsTypes';
import { pickAligner, pickLyricsModel, pickSecondLyricsModel, useStemEngine } from './stemEngine';
import { markDirty } from './tick';
import { markProjectDirty } from './projectStore';
import { jobSong, keepInLibrary, recordFor, rowOfJob, songDirFor, writeSongRecord, type JobSong } from './libraryStore';
import { hooks as backupHooks } from './backupHooks';
import { heardStampAt, now, seekTo, useTransport } from './clock';
import { addCue } from './cues';
import { addNote, bumpNotes } from './notes';
import { applyKeys, updateGenerator, useGenerator, wordKeys } from './generator';
import { WHOLE_SONG, alignLyricsToText, alignSpans, applyAlignedWords, type AlignedWord } from './lyricsAlign';
import { fs, join, safeFileName } from '@/persist/fs';
import { usePrefs } from '@/persist/prefs';
import { invoke, isNative } from '@/bridge/juce';
import { useApp, type Song } from '@/store/app';
import { fmt, smpte, tcFps } from '@/time/smpte';
import { useSettings } from '@/settings/settings';
import { log } from '@/log/log';
// the lyric visualizer's readers [0.47.0] and ready visualizers [0.47.1], written beside "<song> words.csv"
import notchLyricsJs from '../../../notch/StruKture Lyrics.js?raw';
import notchLyricsScene from '../../../notch/examples/lyric_visualizer/scene.js?raw';
import tdLyricsPy from '../../../touchdesigner/Struks_TD_kit/kit/strukture_lyrics/strukture_lyrics.py?raw';
import { LYRICS_TOE_BASE64 } from './lyricsToe';
import { LYRIC_VISUALIZER_DFX, lyricDfxAudio, writeLyricDfx } from './lyricsDfx';

export type { Lyrics, LyricLine, LyricWord };
export { lyricsTimed };

interface LyricsState {
  busy: boolean; progress: number; message: string; jobId: string; query: string;
  /** selection = word indices [a, b] into allWords (inclusive), or null */
  sel: [number, number] | null;
  /** per-song decoding hint (title · artist · known words) fed to the engine as a prompt */
  hints: Record<string, string>;
  /** per-song language the user picked ('' = find it from the song) */
  langs: Record<string, string>;
  rev: number;
}
export const useLyrics = create<LyricsState>(() => ({ busy: false, progress: 0, message: '', jobId: '', query: '', sel: null, hints: {}, langs: {}, rev: 0 }));
const bump = () => useLyrics.setState((s) => ({ rev: s.rev + 1 }));

export function songLyrics(id: string | null = E.songId): Lyrics | undefined {
  return id ? songDataFor(id).lyrics : undefined;
}

export function setQuery(q: string): void {
  useLyrics.setState((s) => ({ query: q, rev: s.rev + 1 }));
}

/**
 * Optional per-song hint (artist · words you KNOW are sung). Deliberately empty by
 * default: a title-shaped hint made whisper echo it over non-vocal parts at 0–5 %
 * confidence, so hints are only what the user typed.
 */
export function lyricsHint(songId: string | null = E.songId): string {
  if (!songId) return '';
  return useLyrics.getState().hints[songId] ?? '';
}

export function setLyricsHint(songId: string, hint: string): void {
  useLyrics.setState((s) => ({ hints: { ...s.hints, [songId]: hint }, rev: s.rev + 1 }));
}

/** The languages the LYRICS panel offers, by whisper's code. */
export const LYRICS_LANGUAGES: readonly (readonly [string, string])[] = [
  ['en', 'English'], ['es', 'Spanish'], ['fr', 'French'], ['pt', 'Portuguese'], ['de', 'German'], ['it', 'Italian'], ['nl', 'Dutch'],
  ['ar', 'Arabic'], ['zh', 'Chinese'], ['hr', 'Croatian'], ['cs', 'Czech'], ['da', 'Danish'], ['fi', 'Finnish'], ['el', 'Greek'],
  ['he', 'Hebrew'], ['hi', 'Hindi'], ['hu', 'Hungarian'], ['is', 'Icelandic'], ['id', 'Indonesian'], ['ja', 'Japanese'], ['ko', 'Korean'],
  ['no', 'Norwegian'], ['fa', 'Persian'], ['pl', 'Polish'], ['pa', 'Punjabi'], ['ro', 'Romanian'], ['ru', 'Russian'], ['sr', 'Serbian'],
  ['sw', 'Swahili'], ['sv', 'Swedish'], ['tl', 'Tagalog'], ['ta', 'Tamil'], ['th', 'Thai'], ['tr', 'Turkish'], ['uk', 'Ukrainian'],
  ['ur', 'Urdu'], ['vi', 'Vietnamese'], ['yo', 'Yoruba'],
];

/**
 * The language the user says this song is sung in; '' = GET LYRICS finds it. A French song whose first half minute alone
 * sounds French to the model came back as English words [0.66.0]. Kept with the lyrics, so a RE-SCAN uses it again.
 */
export function lyricsLanguage(songId: string | null = E.songId): string {
  if (!songId) return '';
  const l = songLyrics(songId);
  return useLyrics.getState().langs[songId] ?? (l?.langSet ? l.lang : '');
}

export function setLyricsLanguage(songId: string, code: string): void {
  useLyrics.setState((s) => ({ langs: { ...s.langs, [songId]: code }, rev: s.rev + 1 }));
}

// ---------- selection · fast travel · quick mapping ----------

export function setSelection(sel: [number, number] | null): void {
  useLyrics.setState((s) => ({ sel: sel ? [Math.min(sel[0], sel[1]), Math.max(sel[0], sel[1])] : null, rev: s.rev + 1 }));
}

/** Click = select one word; shift = extend from the anchor; ctrl = extend by one. */
export function selectWord(i: number, extend = false): void {
  const cur = useLyrics.getState().sel;
  if (extend && cur) setSelection([cur[0] <= i ? cur[0] : cur[1], i]);
  else setSelection([i, i]);
}

export interface WordRange { from: number; to: number; s: number; e: number; words: LyricWord[]; text: string }

export function selectedRange(l: Lyrics | undefined = songLyrics()): WordRange | null {
  const sel = useLyrics.getState().sel;
  if (!l || !sel) return null;
  const all = allWords(l);
  const a = Math.max(0, Math.min(all.length - 1, sel[0]));
  const b = Math.max(a, Math.min(all.length - 1, sel[1]));
  const words = all.slice(a, b + 1);
  if (!words.length) return null;
  return { from: a, to: b, s: words[0].s, e: words[words.length - 1].e, words, text: words.map((w) => w.w).join(' ') };
}

/** `[` / `]`: seek to the previous / next word start (lines with shift). */
export function jumpWord(dir: -1 | 1, byLine = false, t = now(), l: Lyrics | undefined = songLyrics()): number | null {
  if (!l) return null;
  // line jumps land LINE_PREROLL seconds before the first word so the operator sees it coming
  const starts = byLine ? l.lines.map((ln) => Math.max(0, ln.s - LINE_PREROLL)) : allWords(l).map((w) => w.s);
  if (!starts.length) return null;
  const eps = 0.05;
  const target = dir > 0 ? starts.find((s) => s > t + eps) : [...starts].reverse().find((s) => s < t - 0.3);
  if (target == null) return null;
  seekTo(target);
  return target;
}

/** Seconds a line jump (line number, ⇤ ⇥, shift + [ ]) lands before the first sung word. */
export const LINE_PREROLL = 1.0;

/** Correct a word in place (the record and project pick it up through setLyrics). */
export async function editWord(songId: string, index: number, text: string): Promise<void> {
  const l = songLyrics(songId);
  if (!l) return;
  const all = allWords(l);
  const w = all[index];
  if (!w) return;
  const next = text.trim();
  const lines = l.lines.map((ln) => {
    if (!ln.words.includes(w)) return ln;
    const words = next ? ln.words.map((x) => (x === w ? { ...x, w: next, p: 1 } : x)) : ln.words.filter((x) => x !== w);
    return { ...ln, words, text: words.map((x) => x.w).join(' ') };
  }).filter((ln) => ln.words.length);
  await setLyrics(songId, { ...l, lines });
  log('info', 'lyrics', next ? `word ${index + 1} → "${next}"` : `word ${index + 1} removed`);
}

/** → CUE: a cue at the first selected word, named after the words. */
export function rangeToCue(r: WordRange, dept = 'general'): void {
  addCue(r.s, { name: r.text.length > 40 ? r.text.slice(0, 40) + '…' : r.text, dept, notes: `lyric · ${fmt(r.s)}–${fmt(r.e)}` });
  log('info', 'lyrics', `cue "${r.text.slice(0, 40)}" @ ${fmt(r.s)}`);
}

/** → NOTE: a signal note on `lane` spanning the selected words (label = the words). */
export function rangeToNote(r: WordRange, lane: number): void {
  const A = E.A;
  if (!A) return;
  const start = Math.round((secondsToBeat(A, r.s)) * 4) / 4;
  const dur = Math.max(0.5, Math.round(((secondsToBeat(A, r.e) - secondsToBeat(A, r.s))) * 4) / 4);
  const nn = addNote(lane, start, dur);
  nn.label = r.text.length > 24 ? r.text.slice(0, 24) + '…' : r.text;
  nn.velocity = Math.max(0.3, Math.min(1, r.words.reduce((m, w) => m + (w.p ?? 0.8), 0) / r.words.length));
  bumpNotes();
  log('info', 'lyrics', `note "${nn.label}" on lane ${E.lanes[lane]?.name ?? lane} · ${dur} beats`);
}

/** → KEYS: one envelope per selected word into a keyframe track (GENERATOR's drum shaping). */
export function rangeToKeys(r: WordRange, tr: KfTrack): number {
  const A = E.A;
  if (!A) return 0;
  const st = useGenerator.getState();
  const sub: Lyrics = { ...songLyrics()!, lines: [{ s: r.s, e: r.e, text: r.text, words: r.words }] };
  const range = { from: Math.floor(secondsToBeat(A, r.s)), to: Math.ceil((secondsToBeat(A, r.e) + st.drums.release)) };
  const keys = wordKeys(sub, st.drums, range, A);
  const n = applyKeys(tr, keys, range, st.blend);
  log('info', 'lyrics', `${r.words.length} word${r.words.length === 1 ? '' : 's'} → ${tr.name.trim() || 'track'} · ${n} keys`);
  return n;
}

/** → RANGE: the GENERATOR's custom range = the selected words (then APPLY any shape over them). */
export function rangeToGenerator(r: WordRange): void {
  const A = E.A;
  if (!A) return;
  updateGenerator({ rangeMode: 'custom', custom: { from: Math.floor((secondsToBeat(A, r.s)) * 2) / 2, to: Math.ceil((secondsToBeat(A, r.e)) * 2) / 2 } });
  log('info', 'lyrics', `GENERATOR range → beats ${Math.floor((secondsToBeat(A, r.s)) * 2) / 2}–${Math.ceil((secondsToBeat(A, r.e)) * 2) / 2}`);
}

// ---------- transcript → lyrics ----------

/**
 * Worker rows (`strukture.timed_transcript.v1`): `startSec` / `endSec` /
 * `text` / `confidence`. The raw faster-whisper shape (`start` / `end` /
 * `word` / `probability`) is accepted too.
 */
interface TranscriptWord { text?: string; word?: string; startSec?: number; endSec?: number; start?: number; end?: number; confidence?: number | null; probability?: number | null }
interface TranscriptSegment { startSec?: number; endSec?: number; start?: number; end?: number; text?: string; words?: TranscriptWord[]
  avgLogprob?: number; noSpeechProb?: number; compressionRatio?: number; temperature?: number;
  /** [0.66.0] put together from several listeners that agreed on it (the worker's vote) */
  agreed?: boolean;
}
export interface Transcript {
  language?: string; languageProbability?: number | null; engine?: string; engineVersion?: string; createdAt?: string;
  model?: { path?: string; sha256?: string }; source?: { stem?: string; path?: string; sha256?: string };
  segments?: TranscriptSegment[];
  /** worker extras: how the stem was segmented, which passes ran, the vocal energy gate, the hint used, a note ("no vocals detected") */
  segmentation?: string; passes?: string[]; hint?: string; note?: string;
  /** [0.66.0] how many readings were put together, the second model, and passes that could not run (card too small) */
  listeners?: number; secondModel?: string; skippedPasses?: string[];
  vocal?: { durationSec?: number; activeSec?: number; keptSec?: number; regions?: number; peakDb?: number } | null;
}

const r3 = (v: number) => Math.round(v * 1000) / 1000;
const num = (...vals: unknown[]): number | null => { for (const v of vals) { const n = Number(v); if (v != null && v !== '' && Number.isFinite(n)) return n; } return null; };

// subtitle credits and sign-offs whisper learned from videos, in the languages it says them in; the worker has the same list
const HALLUCINATION = new RegExp(`^(${[
  "thank(s| you)( (so much )?for watching)?[.!]?", 'subtitles? by .*', 'closed captioning .*', 'see you (in the )?next (time|video)[.!]?',
  "we'll see you next time[.!]?", 'bye[.!]?', 'the end[.!]?', "i'm sorry[.!]?", '.*amara\\.org.*', '.*transcript.*',
  "sous-titrage\\b.*", "sous-titres (r[ée]alis[ée]s|par|fait).*", "merci d['’]avoir regard[ée].*", 'untertitel(ung)?\\b.*', 'vielen dank f[üu]rs zuschauen.*',
  'subt[íi]tulos (por|realizados|creados).*', 'gracias por ver.*', 'legendas (por|pela|pelo).*', 'obrigad[oa] por assistir.*', 'sottotitoli .*',
  'ondertitel(s|d|ing)\\b.*', 'субтитры .*', 'редактор субтитров.*', 'продолжение следует.*', 'спасибо за просмотр.*', 'дякую за перегляд.*',
  'ご視聴ありがとうございました.*', '(시청해|봐)\\s?주셔서 감사합니다.*', '字幕.*', '请不吝点赞.*', '[^\\p{L}\\p{N}]*',
].join('|')})$`, 'iu');
const norm = (v: string) => v.toLowerCase().replace(/[^\p{L}\p{N}\p{M} ]+/gu, ' ').split(/\s+/).filter(Boolean);

/**
 * Whisper's fillers ("Thank you for watching", subtitle credits), prompt echoes,
 * digit runs, caption-style sound descriptions and near-zero confidence are not
 * lyrics. Mirrors the worker's judge so old transcripts get the same treatment.
 * Returns [keep, mean word confidence].
 */
export function judgeSegment(text: string, probs: (number | null | undefined)[], noSpeech = 0, hint = ''): [boolean, number] {
  const ps = probs.filter((x): x is number => x != null && Number.isFinite(x));
  const meanp = ps.length ? ps.reduce((a, b) => a + b, 0) / ps.length : 0;
  const clean = text.trim();
  const tokens = clean.replace(/-/g, ' ').split(/\s+/).filter(Boolean);
  const n = probs.length;
  if (!tokens.length || !n) return [false, meanp];
  if (HALLUCINATION.test(clean) || /[\ufffd\u266a\u266b]/.test(clean)) return [false, meanp];
  if (tokens.filter((tk) => /\d/.test(tk)).length * 2 >= tokens.length) return [false, meanp];
  if (/^[[(].*[\])]$/.test(clean)) return [false, meanp];
  const counts = new Map<string, number>(); for (const tk of norm(clean)) counts.set(tk, (counts.get(tk) || 0) + 1);
  if (tokens.length >= 8 && Math.max(...counts.values()) / tokens.length >= 0.7) return [false, meanp]; // a decoding loop, not a chorus
  if (!ps.length) return [true, meanp]; // an engine without confidences: text rules only
  if (meanp < 0.3) return [false, meanp];
  if (n <= 3 && meanp < 0.75 && noSpeech > 0.5) return [false, meanp];
  if (n <= 2 && meanp < 0.5) return [false, meanp];
  if (noSpeech > 0.6 && meanp < 0.6) return [false, meanp];
  const letters = clean.replace(/[^A-Za-z]/g, '');
  if (letters.length >= 4 && letters === letters.toUpperCase() && meanp < 0.8) return [false, meanp];
  if (hint) {
    const h = new Set(norm(hint)); const tk = norm(clean);
    if (h.size && tk.length && meanp < 0.5 && tk.filter((x) => h.has(x)).length * 3 >= tk.length * 2) return [false, meanp];
  }
  return [true, meanp];
}

/**
 * Smallest period 1–6 with which a long, low-variety token list repeats (0 = not
 * a loop): whisper turns a 30 s vocal chop into "a problem a problem …" at four
 * words a second, which the single-token rule in judgeSegment misses.
 */
export function loopPeriod(tokens: string[]): number {
  const n = tokens.length;
  if (n < 16 || new Set(tokens).size * 4 > n) return 0;
  for (let p = 1; p <= 6; p++) {
    if (n - p < 8) break;
    let same = 0;
    for (let i = 0; i < n - p; i++) if (tokens[i] === tokens[i + p]) same++;
    if (same >= 0.9 * (n - p)) return p;
  }
  return 0;
}

/** Words a looped segment keeps: two cycles of the hook (≤ 8 words) at their real time. */
export function loopKeep(words: { w: string }[]): number {
  const p = loopPeriod(words.map((w) => norm(w.w).join('')).filter(Boolean));
  return p ? Math.min(words.length, Math.max(2, 2 * p), 8) : words.length;
}

/** Segments with word timings → lines of words (monotonic, trimmed, hallucinations judged out). */
export function normalizeTranscript(t: Transcript, opts: { hint?: string; judge?: boolean } = {}): Lyrics {
  const lines: LyricLine[] = [];
  let cursor = 0;
  const hint = opts.hint ?? t.hint ?? '';
  for (const seg of t.segments || []) {
    // [0.66.0] a line several listeners agreed on is not judged again: "do do do do" they all heard is the song's
    const agreed = seg.agreed === true;
    if (opts.judge !== false && !agreed) {
      const probs = (seg.words || []).map((w) => num(w.confidence, w.probability));
      const text = String(seg.text ?? '').trim() || (seg.words || []).map((w) => String(w.text ?? w.word ?? '').trim()).join(' ');
      if (!judgeSegment(text, probs, seg.noSpeechProb ?? 0, hint)[0]) continue;
    }
    const s0 = Math.max(cursor, num(seg.startSec, seg.start) ?? 0);
    const e0 = Math.max(s0, num(seg.endSec, seg.end) ?? s0);
    const words: LyricWord[] = [];
    for (const w of seg.words || []) {
      const text = String(w.text ?? w.word ?? '').trim();
      if (!text) continue;
      const s = Math.max(cursor, num(w.startSec, w.start) ?? s0);
      const e = Math.max(s + 0.02, num(w.endSec, w.end) ?? s);
      const p = num(w.confidence, w.probability);
      words.push({ w: text, s: r3(s), e: r3(e), p: p == null ? undefined : Math.max(0, Math.min(1, p)) });
      cursor = s;
    }
    // a decoded loop keeps two cycles of its hook (the worker trims too; older transcripts get it here)
    const before = words.length;
    const keep = opts.judge !== false && !agreed ? loopKeep(words) : before;
    if (keep < before) { words.length = keep; cursor = words[keep - 1].s; }
    const text = keep < before ? words.map((w) => w.w).join(' ') : (String(seg.text ?? '').trim() || words.map((w) => w.w).join(' '));
    if (!words.length && text) words.push({ w: text, s: r3(s0), e: r3(Math.max(s0 + 0.02, e0)) });
    if (!words.length) continue;
    // a line spans its words, not whisper's window: segments often start many seconds before the first word
    lines.push({ s: r3(words[0].s), e: r3(Math.max(words[words.length - 1].e, words[0].s + 0.02)), text, words });
  }
  const model = t.model?.path ? t.model.path.replace(/^.*[\\/]/, '') : 'unknown';
  const engineName = t.engine || 'faster-whisper';
  const engine = t.engineVersion ? (t.engineVersion.startsWith(engineName) ? t.engineVersion : `${engineName} ${t.engineVersion}`) : engineName;
  const out: Lyrics = {
    v: 1, lang: t.language || '', langProb: t.languageProbability ?? null, engine,
    model, createdAt: t.createdAt || new Date().toISOString(), source: { stem: t.source?.stem || 'vocals', path: t.source?.path || '', sha256: t.source?.sha256 || '' }, lines,
  };
  const v = t.vocal;
  if (v && v.durationSec != null && v.activeSec != null) out.vocal = { coverage: v.durationSec > 0 ? Math.min(1, v.activeSec / v.durationSec) : 0, activeSec: v.activeSec, durationSec: v.durationSec };
  return out;
}

const flatCache = new WeakMap<Lyrics, LyricWord[]>();

export function allWords(l: Lyrics): LyricWord[] {
  let f = flatCache.get(l);
  if (!f) { f = l.lines.flatMap((ln) => ln.words); flatCache.set(l, f); }
  return f;
}

/**
 * The song time being HEARD now: the lyric readers light a word as it comes out of
 * the speakers, not when it is rendered one output latency earlier.
 */
export function heardNow(): number {
  return useTransport.getState().playing ? heardStampAt(performance.now()) : now();
}

/** Index (into allWords) of the word sung at t, else -1. */
export function wordIndexAt(l: Lyrics, t: number): number {
  const w = allWords(l);
  let lo = 0;
  let hi = w.length - 1;
  let best = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (w[mid].s <= t) { best = mid; lo = mid + 1; } else hi = mid - 1;
  }
  return best >= 0 && t < w[best].e ? best : -1;
}

/** Routing source LYRIC·WORD: 1 at each word onset, gone 300 ms later. */
export function lyricPulse(t: number, l: Lyrics | undefined = songLyrics()): number {
  if (!l) return 0;
  const w = allWords(l);
  let lo = 0;
  let hi = w.length - 1;
  let best = -1;
  while (lo <= hi) { const mid = (lo + hi) >> 1; if (w[mid].s <= t) { best = mid; lo = mid + 1; } else hi = mid - 1; }
  if (best < 0) return 0;
  const dt = t - w[best].s;
  return dt < 0.3 ? 1 - dt / 0.3 : 0;
}

export function lyricsSummary(l: Lyrics): string {
  const extra = (l.aligned ? (l.aligned.timed != null ? ` · ${l.aligned.timed}/${l.aligned.total} words timed by the aligner` : ` · ${l.aligned.matched}/${l.aligned.total} words matched the audio`) : '') + (l.vocal ? ` · voice ${Math.round(l.vocal.coverage * 100)}% of the song` : '');
  return `${allWords(l).length} words · ${l.lines.length} lines · ${l.lang || 'lang ?'} · ${l.engine}${extra}`;
}

// ---------- availability + transcription ----------

export function lyricsAvailability(song: Song | undefined, d = song ? songDataFor(song.id) : null): { ok: boolean; reason: string; vocalsPath?: string } {
  if (!song || !d) return { ok: false, reason: 'load a song' };
  const vocals = d.stems?.files?.vocals?.path;
  if (!vocals) return { ok: false, reason: 'create the real stems first (set list › ⋯ › Create stems) — the isolated vocal stem is what gets transcribed' };
  if (!isNative()) return { ok: false, reason: 'transcription runs in the desktop app', vocalsPath: vocals };
  const se = useStemEngine.getState();
  if (se.state !== 'ready') return { ok: false, reason: se.state === 'installing' ? `stem engine installing ${Math.round(se.progress * 100)}% · ${se.stage || se.message}` : `stem engine ${se.state} · Settings › MODELS`, vocalsPath: vocals };
  if (!se.lyricsVersion) return { ok: false, reason: 'lyrics engine missing · Settings › MODELS › REINSTALL STEM ENGINE adds faster-whisper and its models', vocalsPath: vocals };
  if (!pickLyricsModel(usePrefs.getState().lyricsModel)) return { ok: false, reason: 'no lyrics model installed · Settings › MODELS › REINSTALL STEM ENGINE', vocalsPath: vocals };
  return { ok: true, reason: '', vocalsPath: vocals };
}

/** What a run would use — for the panel caption. */
export function lyricsEngineLine(): string {
  const se = useStemEngine.getState();
  const m = pickLyricsModel(usePrefs.getState().lyricsModel);
  if (!se.lyricsVersion) return 'lyrics engine not installed';
  const second = pickSecondLyricsModel(m);
  return `${[m, second].flatMap((x) => (x ? [x.name.replace(/^faster-whisper-/, '')] : [])).join(' + ') || 'no model'} · ${se.lyricsCuda > 0 ? 'GPU' : 'CPU'}${pickAligner() ? ' · aligner' : ' · no aligner (REINSTALL STEM ENGINE adds it)'}`;
}

interface JobStatus {
  state?: string; progress?: number; progress01?: number; message?: string; stage?: string; processOutput?: string;
  result?: { result?: { transcriptPath?: string; alignedPath?: string }; error?: { code?: string; message?: string } };
}

/**
 * [0.48.2] A helper job is over when it failed, was cancelled or is gone (the service's states: queued, preparing, running,
 * processing, complete, failed, cancelled). The polls waited for 'error', a state it never sends: a job that failed — every
 * TIME TO VOICE did, its result check rejecting aligned words, so the page caught 'complete' only when a poll fell inside
 * the 0.4 s before — held the lyrics busy for 30 minutes.
 */
const jobFailed = (st: JobStatus): boolean => st.state === 'failed' || st.state === 'error' || st.state === 'cancelled' || st.state === 'missing';
const jobFailure = (st: JobStatus): string => {
  const tail = (st.processOutput || '').trim().split('\n').slice(-3).join(' · ');
  return `${st.result?.error?.message || st.message || st.state}${tail ? ` · ${tail}` : ''}`;
};
/** the service reports progress as progress01 */
const jobProgress = (st: JobStatus): number => Number(st.progress01 ?? st.progress) || 0;

/** Store lyrics for a song, write the sidecar in its library folder and refresh the record. */
export async function setLyrics(id: string, l: Lyrics | undefined, persist = true): Promise<void> {
  const d = songDataFor(id);
  // [0.48.2] when they changed: a show opened later takes the newer of its own copy and the library's (newerLyrics)
  const now = new Date().toISOString();
  if (l) l.editedAt = now;
  d.lyrics = l;
  // FORGET: a show remembers it, so another show's copy (through the song library) does not bring them back
  d.lyricsRemovedAt = l ? undefined : now;
  bump();
  markDirty();
  markProjectDirty('song');
  if (!persist) return;
  const song = useApp.getState().songs.find((s) => s.id === id);
  if (!song?.fingerprint) return;
  // BACKUP [0.43.0] (I10): a STANDBY never writes the sidecar into a song folder it had before the copy (the lyrics are
  // in the show); the record's own write waits in libraryStore's queue
  let w: 'write' | 'queue' | 'skip' = 'write';
  try { w = backupHooks.libraryWrite(id, 'record'); } catch { w = 'write'; }
  if (w === 'write') {
    try {
      const dir = await songDirFor(id, song.name);
      const ldir = join(dir, 'Lyrics');
      await fs().mkdir(ldir);
      if (l) await fs().writeText(join(ldir, 'lyrics.json'), JSON.stringify(l, null, 2));
    } catch (e) { log('warn', 'lyrics', `sidecar · ${(e as Error).message}`); }
  }
  void writeSongRecord(id);
}

// A transcription takes minutes [0.64.0]: its lyrics go to the song wherever it is by then (libraryStore.ts rowOfJob), and
// into its library record when the open show does not hold it — never into a song that left, nor the show that came.

/** The id the job's song has in the open show, null when it is not in it. */
const idOfJob = (job: JobSong): string | null => useApp.getState().songs[rowOfJob(job)]?.id ?? null;
function lyricsOfJob(job: JobSong): Lyrics | undefined {
  const id = idOfJob(job);
  return id ? songDataFor(id).lyrics : recordFor(job.id, job.sha)?.record.lyrics;
}
async function setLyricsOfJob(job: JobSong, l: Lyrics): Promise<void> {
  const id = idOfJob(job);
  if (id) return setLyrics(id, l);
  l.editedAt = new Date().toISOString();
  await keepInLibrary(job, 'the lyrics', { lyrics: l });
}

/** Set list / LYRICS › TRANSCRIBE: run the timed transcript on the vocal stem and keep the words with the song. */
export async function transcribeLyrics(i: number): Promise<boolean> {
  const app = useApp.getState();
  const song = app.songs[i];
  if (!song) return false;
  const avail = lyricsAvailability(song);
  if (!avail.ok || !avail.vocalsPath) { log('warn', 'lyrics', `"${song.name}" · ${avail.reason}`); return false; }
  if (useLyrics.getState().busy) { log('warn', 'lyrics', 'a transcription is already running'); return false; }
  const mine = jobSong(song);
  const se = useStemEngine.getState();
  const model = pickLyricsModel(usePrefs.getState().lyricsModel)!;
  const second = pickSecondLyricsModel(model);
  const hint = lyricsHint(song.id).trim();
  const sungIn = lyricsLanguage(song.id);
  const opts = {
    pythonPath: se.pythonPath, modelPath: model.path, modelSha256: model.sha256, engineVersion: se.lyricsVersion,
    sourceStem: 'vocals', parentTrackId: song.id, language: sungIn,
    // GPU when CUDA is present (large-v3 in seconds), CPU otherwise; 'auto' lets ctranslate2 pick the fastest type
    device: se.lyricsCuda > 0 ? 'cuda' : 'cpu', computeType: 'auto', vadFilter: true, beamSize: 5,
    // song lyrics repeat — no context between windows stops whisper looping; the (optional) hint biases spelling and names
    conditionOnPreviousText: false, hotwords: hint,
    // the worker gates the stem by energy (speech VAD drops most singing), runs a VAD pass too and unions them
    segmentation: 'energy', noSpeechThreshold: 0.95, minRegionSec: 1.2,
    // [0.66.0] on the GPU the song is listened to several times, by another large model too when there is one, and every
    // word is put to the vote
    ...(second ? { secondModelPath: second.path, secondModelSha256: second.sha256 } : {}),
  };
  log('info', 'lyrics', `"${song.name}" · model ${model.name}${second ? ` + ${second.name}` : ''} · ${opts.device}${sungIn ? ` · sung in ${sungIn}` : ''}${hint ? ` · hint "${hint}"` : ''}`);
  useLyrics.setState({ busy: true, progress: 0, message: 'starting…', jobId: '', sel: null });
  bump();
  try {
    const job = await invoke<{ jobId?: string; error?: string }>('startTimedTranscript', [avail.vocalsPath, opts]);
    if (!job?.jobId) throw new Error(job?.error || 'could not start the transcription job');
    useLyrics.setState({ jobId: job.jobId });
    log('info', 'lyrics', `"${song.name}" · transcribing the vocal stem · job ${job.jobId}`);
    let lastMsg = '';
    for (let n = 0; n < 7200; n++) {
      await new Promise((r) => setTimeout(r, 700));
      const st = await invoke<JobStatus>('getTimedTranscriptStatus', [job.jobId]);
      const msg = `${st.stage || st.state || '…'} · ${st.message || ''}`;
      if (msg !== lastMsg) { lastMsg = msg; useLyrics.setState({ progress: jobProgress(st), message: msg }); bump(); }
      if (st.state === 'complete') {
        const path = st.result?.result?.transcriptPath;
        if (!path) throw new Error('the job finished without a transcript file');
        const text = await fs().readText(path);
        const raw = JSON.parse(text) as Transcript;
        let lyrics = normalizeTranscript(raw, { hint });
        if (sungIn) { lyrics.lang = sungIn; lyrics.langSet = 1; }
        const nWords = allWords(lyrics).length;
        if (!nWords) {
          const v = raw.vocal;
          const why = raw.note === 'no vocals detected' || (v && (v.activeSec ?? 0) < 1) ? 'no vocals detected in the stem — is this an instrumental?' : 'the engine found no words it trusted in the vocal stem';
          log('warn', 'lyrics', `"${song.name}" · ${why}`);
          useLyrics.setState({ busy: false, progress: 1, message: why });
          bump();
          return false;
        }
        const previous = lyricsOfJob(mine);
        let realign: Lyrics | null = null;
        if (previous?.pasted) {
          const a = alignLyricsToText(previous.pasted, lyrics, song.dur ?? Infinity);
          lyrics = a.lyrics; realign = a.lyrics;
          log('info', 'lyrics', `"${song.name}" · pasted lyrics re-matched · ${a.report.matched}/${a.report.total} words have an engine twin`);
        }
        await setLyricsOfJob(mine, lyrics);
        log('info', 'lyrics', `"${song.name}" · ${lyricsSummary(lyrics)}${raw.listeners ? ` · put together from ${raw.listeners} readings` : raw.passes ? ` · passes ${raw.passes.join('+')}` : ''}${raw.language ? ` · language ${raw.language}` : ''}`);
        if (raw.skippedPasses?.length) log('warn', 'lyrics', `"${song.name}" · ${raw.skippedPasses.length} reading${raw.skippedPasses.length === 1 ? '' : 's'} left out · ${raw.skippedPasses[0]}`);
        useLyrics.setState({ busy: false, progress: 1, message: 'done' });
        bump();
        // whisper's word starts run early (a word after a breath swallows the breath): the aligner times every word
        // to the vocal stem itself, transcribed or pasted [0.37.1]
        const at = idOfJob(mine);
        if (at) void acousticAlign(at, realign ?? lyrics);
        return true;
      }
      if (jobFailed(st)) throw new Error(jobFailure(st));
    }
    throw new Error('transcription timed out');
  } catch (e) {
    useLyrics.setState({ busy: false, message: (e as Error).message });
    bump();
    log('error', 'lyrics', `"${song.name}" · ${(e as Error).message}`);
    return false;
  }
}

export async function cancelTranscription(): Promise<void> {
  const id = useLyrics.getState().jobId;
  if (!id) return;
  try { await invoke('cancelTimedTranscript', [id]); } catch { /* ignore */ }
}

/**
 * One click from the LYRICS panel: separate the stems when the song has none yet
 * (Demucs, the vocal stem is what gets transcribed), then transcribe.
 */
export async function getLyrics(i: number): Promise<boolean> {
  const song = useApp.getState().songs[i];
  if (!song) return false;
  const avail = lyricsAvailability(song);
  const { stemsStale } = await import('./stems');
  const stale = !!avail.vocalsPath && stemsStale(song, songDataFor(song.id));
  if (!avail.vocalsPath || stale) {
    if (!isNative()) { log('warn', 'lyrics', 'stems and transcription run in the desktop app'); return false; }
    log('info', 'lyrics', stale ? `"${song.name}" · the stems came from the ${songDataFor(song.id).stems?.channel || 'stereo'} mix but the song now uses its ${song.channel} channel — separating again first` : `"${song.name}" · no vocal stem yet — creating the stems first`);
    useLyrics.setState({ busy: true, progress: 0, message: 'separating the stems (Demucs) — the vocal stem gets transcribed next…' });
    bump();
    const mine = jobSong(song);
    const { createStems } = await import('./jobs'); // dynamic: a static import here closes an init-order cycle (jobs → sections → notes → lyrics)
    try { await createStems(i); } finally { useLyrics.setState({ busy: false }); }
    const j = rowOfJob(mine);
    if (j < 0) { log('warn', 'lyrics', `"${song.name}" · not transcribed — it is no longer in the open show; GET LYRICS once it is`); bump(); return false; }
    if (!lyricsAvailability(useApp.getState().songs[j]).vocalsPath) { log('warn', 'lyrics', `"${song.name}" · stems did not produce a vocal stem`); bump(); return false; }
    if (stemsStale(useApp.getState().songs[j], songDataFor(useApp.getState().songs[j].id))) { log('warn', 'lyrics', `"${song.name}" · stems still use the previous music channel — re-scan stopped`); bump(); return false; }
    return transcribeLyrics(j);
  }
  return transcribeLyrics(i);
}

/**
 * The user's own lyrics text → timed words: the engine's transcript supplies the
 * timing (transcribing first when there is none), the pasted text the words and
 * the line structure. Empty text removes the pasted words and keeps the engine's.
 */
export async function alignPastedLyrics(songId: string, text: string): Promise<boolean> {
  const app = useApp.getState();
  const i = app.songs.findIndex((x) => x.id === songId);
  const song = app.songs[i];
  if (!song) return false;
  const mine = jobSong(song);
  let current = songDataFor(songId).lyrics;
  if (!text.trim()) {
    if (current?.pasted) {
      const engine = { ...current, lines: current.raw ?? current.lines, pasted: undefined, aligned: undefined, raw: undefined, engine: current.engine.replace(/ · aligned.*$/, '') };
      await setLyrics(songId, engine);
      log('info', 'lyrics', `"${song.name}" · pasted lyrics removed — back to the engine's words`);
    }
    return true;
  }
  if (!current) {
    const ok = await getLyrics(i);
    current = lyricsOfJob(mine);
    if (!ok || !current) {
      // no usable transcript: still lay the pasted words out over the song (evenly) so they can be nudged
      const empty: Lyrics = { v: 1, lang: '', engine: 'pasted', model: '', createdAt: new Date().toISOString(), source: { stem: 'vocals', path: '', sha256: '' }, lines: [] };
      current = empty;
    }
  }
  const { lyrics, report } = alignLyricsToText(text, current, song.dur ?? Infinity);
  await setLyricsOfJob(mine, lyrics);
  log('info', 'lyrics', `"${song.name}" · pasted lyrics matched to the transcript · ${report.matched}/${report.total} words have an engine twin`);
  // the acoustic aligner places every pasted word against the vocal stem itself (whisper's word times drift on singing)
  const at = idOfJob(mine);
  const timed = at ? await acousticAlign(at, lyrics) : null;
  if (timed == null) log('info', 'lyrics', `"${song.name}" · ${report.total - report.matched ? `${report.total - report.matched} words estimated (shown dashed)` : 'all words matched'}${isNative() ? ' · install the aligner (Settings › MODELS › REINSTALL STEM ENGINE) for exact timing of every word' : ''}`);
  return true;
}

/** Whether TIME TO VOICE can run for a song: lyrics, a vocal stem and the aligner — else why not. */
export function voiceTimingAvailability(songId: string | null = E.songId): { ok: boolean; reason: string } {
  const song = useApp.getState().songs.find((x) => x.id === songId);
  if (!song) return { ok: false, reason: 'load a song' };
  if (!songLyrics(song.id)?.lines.length) return { ok: false, reason: 'the song has no lyrics yet — GET LYRICS first' };
  if (!isNative()) return { ok: false, reason: 'timing runs in the desktop app' };
  if (!songDataFor(song.id).stems?.files?.vocals?.path) return { ok: false, reason: 'the song has no vocal stem — create the stems first' };
  if (!pickAligner()) return { ok: false, reason: 'the aligner is not installed — Settings › MODELS › REINSTALL STEM ENGINE adds it' };
  return { ok: true, reason: '' };
}

/**
 * LYRICS › TIME TO VOICE (and the MCP's time_lyrics): the song's lyrics as they
 * stand — transcribed, pasted or corrected by hand — timed word by word to the
 * vocal stem. For songs transcribed before 0.37.1, whose words kept whisper's
 * early starts.
 */
export async function timeLyricsToVoice(songId: string | null = E.songId): Promise<number | null> {
  const ready = voiceTimingAvailability(songId);
  const song = useApp.getState().songs.find((x) => x.id === songId);
  if (!ready.ok || !song) { log('warn', 'lyrics', `${song ? `"${song.name}" · ` : ''}time to voice · ${ready.reason}`); return null; }
  return acousticAlign(song.id, songLyrics(song.id)!);
}

/**
 * Forced alignment of the words against the vocal stem (wav2vec2 CTC in the stem
 * engine, offline), over the whole song at once, each word near where the
 * transcript heard it. Returns the number of words timed,
 * or null when the aligner is unavailable. Keeps the timing it had when anything fails.
 */
export async function acousticAlign(songId: string, aligned: Lyrics): Promise<number | null> {
  const app = useApp.getState();
  const song = app.songs.find((x) => x.id === songId);
  if (!song || !isNative()) return null;
  const avail = lyricsAvailability(song);
  const aligner = pickAligner();
  if (!avail.vocalsPath || !aligner) return null;
  if (useLyrics.getState().busy) { log('warn', 'lyrics', 'a transcription is already running'); return null; }
  const spans = alignSpans(aligned, song.dur ?? Infinity, WHOLE_SONG);
  if (!spans.length) return null;
  const mine = jobSong(song);
  const se = useStemEngine.getState();
  useLyrics.setState({ busy: true, progress: 0, message: 'timing every word to the vocal stem…', jobId: '' });
  bump();
  log('info', 'lyrics', `"${song.name}" · timing ${allWords(aligned).length} words to the vocal stem · ${spans.length} passage${spans.length === 1 ? '' : 's'}`);
  try {
    const opts = { pythonPath: se.pythonPath, modelPath: aligner.path, modelSha256: aligner.sha256, engineVersion: se.lyricsVersion, mode: 'align', sourceStem: 'vocals', parentTrackId: song.id, device: 'cpu', spans: spans.map((s) => ({ text: s.text, start: s.start, end: s.end, hold: s.hold })) };
    const job = await invoke<{ jobId?: string; error?: string }>('startTimedTranscript', [avail.vocalsPath, opts]);
    if (!job?.jobId) throw new Error(job?.error || 'could not start the alignment job');
    useLyrics.setState({ jobId: job.jobId });
    for (let n = 0; n < 3600; n++) {
      await new Promise((r) => setTimeout(r, 500));
      const st = await invoke<JobStatus>('getTimedTranscriptStatus', [job.jobId]);
      if (st.message) { useLyrics.setState({ progress: jobProgress(st), message: st.message }); bump(); }
      if (st.state === 'complete') {
        const path = st.result?.result?.alignedPath;
        if (!path) throw new Error('the aligner finished without a result file');
        const art = JSON.parse(await fs().readText(path)) as { words?: AlignedWord[] };
        // a word corrected, the lyrics forgotten or transcribed again while the job ran: those win, the timing is dropped
        // (the same words, not the same object: the song may be read from its library record, or from another show's file)
        const held = lyricsOfJob(mine);
        if (!held || !(held === aligned || sameLines(held, aligned))) {
          log('warn', 'lyrics', `"${song.name}" · the lyrics changed while they were being timed — kept the change; TIME TO VOICE times them again`);
          useLyrics.setState({ busy: false, progress: 1, message: 'the lyrics changed while timing — not applied' });
          bump();
          return null;
        }
        const res = applyAlignedWords(aligned, spans, art.words || []);
        // [0.48.2] timed to the voice, these words: SHOW CHECK and CSV WORDS tell lyrics that never were, or changed since
        // the snaps of the words it took (a low-confidence aligned word keeps the transcript's time, and is not counted)
        const { snapped } = res;
        res.lyrics.voiceTimed = { at: new Date().toISOString(), words: wordsSignature(res.lyrics), snapped };
        await setLyricsOfJob(mine, res.lyrics);
        log('info', 'lyrics', `"${song.name}" · ${res.timed} words timed to the voice${snapped ? ` (${snapped} started where the voice comes in after a pause)` : ''}, ${res.engine} kept the transcript's time${res.unsure ? `, ${res.unsure} unsure (dashed)` : ''} · ${allWords(res.lyrics).length} total`);
        useLyrics.setState({ busy: false, progress: 1, message: 'timed to the voice' });
        bump();
        return res.timed;
      }
      if (jobFailed(st)) throw new Error(jobFailure(st));
    }
    throw new Error('alignment timed out');
  } catch (e) {
    useLyrics.setState({ busy: false, message: (e as Error).message });
    bump();
    log('warn', 'lyrics', `"${song.name}" · aligner · ${(e as Error).message} — keeping the timing the words had`);
    return null;
  }
}

// ---------- export ----------
// [0.47.0] The CSVs are made for lyric visualizers (Notch's StruKture Lyrics script, the Struks TD kit's lyrics module,
// any CSV reader): numbers bare, text quoted only when it holds a comma, a quote, a line break or edge spaces (RFC
// 4180), the 0.37 columns first and the visualizer's after them, times in song seconds — the clock the StruKture
// Link (Notch) and the Struks Link (TouchDesigner) follow — with frames at the project fps and show timecode beside.

const csvField = (v: unknown): string => {
  const s = String(v ?? '');
  return /[",\r\n]/.test(s) || s !== s.trim() ? '"' + s.replace(/"/g, '""') + '"' : s;
};
const csvRows = (rows: (string | number)[][]): string => rows.map((r) => r.map(csvField).join(',')).join('\n');

/** CSV for other software: one row per word with seconds, timecode and frames, plus the line it belongs to and the
 *  line up to that word (a karaoke reveal: show line_so_far while the word sounds). */
export function lyricsCsv(l: Lyrics, fps = useSettings.getState().set.fps, tcOffset = '00:00:00:00'): string {
  const rate = tcFps(fps).fps;
  const frame = (t: number) => Math.max(0, Math.round(t * rate));
  const rows: (string | number)[][] = [['line', 'word_index', 'word', 'start_s', 'end_s', 'duration_s', 'start_tc', 'end_tc', 'confidence', 'estimated', 'line_text',
    'number', 'start_frame', 'end_frame', 'words_in_line', 'line_start_s', 'line_end_s', 'line_so_far']];
  let n = 0;
  l.lines.forEach((ln, li) => {
    ln.words.forEach((w, wi) => {
      rows.push([li + 1, wi + 1, w.w, w.s.toFixed(3), w.e.toFixed(3), (w.e - w.s).toFixed(3), smpte(w.s, fps, tcOffset), smpte(w.e, fps, tcOffset), w.p == null ? '' : w.p.toFixed(2), w.x ? 1 : 0, ln.text,
        ++n, frame(w.s), frame(w.e), ln.words.length, ln.s.toFixed(3), ln.e.toFixed(3), ln.words.slice(0, wi + 1).map((x) => x.w).join(' ')]);
    });
  });
  return csvRows(rows);
}

/** Lines only (one row per line) — for subtitle-style cue lists, with the next line's text for a preview. */
export function lyricsLinesCsv(l: Lyrics, fps = useSettings.getState().set.fps, tcOffset = '00:00:00:00'): string {
  const rate = tcFps(fps).fps;
  const frame = (t: number) => Math.max(0, Math.round(t * rate));
  const rows: (string | number)[][] = [['line', 'start_s', 'end_s', 'start_tc', 'end_tc', 'text', 'duration_s', 'start_frame', 'end_frame', 'words', 'gap_after_s', 'next_text']];
  l.lines.forEach((ln, li) => {
    const next = l.lines[li + 1];
    rows.push([li + 1, ln.s.toFixed(3), ln.e.toFixed(3), smpte(ln.s, fps, tcOffset), smpte(ln.e, fps, tcOffset), ln.text,
      (ln.e - ln.s).toFixed(3), frame(ln.s), frame(ln.e), ln.words.length, next ? Math.max(0, next.s - ln.e).toFixed(3) : '', next?.text ?? '']);
  });
  return csvRows(rows);
}

export type LyricsCsvMode = 'words' | 'lines';

/** The lyrics CSVs of a song: "<song> words.csv" / "<song> lines.csv", in the song folder's Lyric Visualizer. */
export const lyricsCsvName = (songName: string, mode: LyricsCsvMode): string => `${safeFileName(songName, 'song')} ${mode}.csv`;

/** [0.47.1] Each song keeps its lyric visualizer in a folder of its own: Songs › <song> › Lyric Visualizer. */
export const LYRIC_VISUALIZER_DIR = 'Lyric Visualizer';

const NOTCH_SCENE_HEADER = (csv: string, length: string) => `// StruKture Lyrics Scene - a lyric scene for Notch, built and played from StruKture's lyrics CSV.
//
// 1. In Notch Builder: File > New Project (or a new layer).
// 2. Make the composition as long as the song${length}: select its Root, Edit > Node/Composition Settings, Composition
//    Time (MM:SS:FF). A new composition is 30 s long; the Log says so when it is shorter than the lyrics.
// 3. Drag ${csv} and this file into the Resources panel.
// 4. In the Nodegraph add a Javascript Node (Scripting > Javascript Node) and set its Javascript File to this script.
//    It runs at once: it makes Lyrics Renderer, Lyrics Camera, Lyrics Light and the Text nodes LYRIC WORD, LYRIC LINE
//    and LYRIC NEXT, centred, under the composition's root. View > Log Window shows what it did, and anything that went
//    wrong.
// 5. Set the root's Current Camera to Lyrics Camera to see the scene framed (Orbit View is the editor's camera), and
//    press play. Save the project to keep the scene, then style the Text nodes as you like.
// It follows the layer's time as song seconds: with the StruKture Link node in the same composition and NOTCH BRIDGE >
// TEST LIVE on, Notch follows StruKture. For a scene of your own use StruKture Lyrics.js instead: it only writes text.
`;
const compositionTime = (sec: number): string => {
  const t = Math.ceil(sec), m = Math.floor(t / 60);
  return `${String(m).padStart(2, '0')}:${String(t - m * 60).padStart(2, '0')}:00`;
};

/** What a song's Lyric Visualizer folder gets with "<song> words.csv": Notch's reader (StruKture Lyrics.js) and its
 *  ready scene (StruKture Lyrics Scene.js: the reader plus notch/examples/lyric_visualizer/scene.js), both with
 *  LYRICS_CSV already that file's name; TouchDesigner's reader (strukture_lyrics.py) and its ready project
 *  (LYRIC_VISUALIZER_TOE, the same for every song: it finds the CSV beside it and the audio in ../song.json). The
 *  project is only written into a folder with no .toe at all — it is the user's to change and save, and
 *  TouchDesigner saves under a new number each time ("Lyric Visualizer.1.toe", …, the last in Backup) [0.47.2]. */
export function lyricsVisualizerFiles(songName: string, songSeconds = 0): { name: string; text?: string; bytes?: Uint8Array; once?: true }[] {
  const csvName = lyricsCsvName(songName, 'words');
  // [0.47.3] the song's length too: the scripts say what to type into Composition Time when the composition is short
  const seconds = Number.isFinite(songSeconds) && songSeconds > 0 ? Math.round(songSeconds * 1000) / 1000 : 0;
  const reader = notchLyricsJs.replace(/^var LYRICS_CSV = ".*?";/m, () => `var LYRICS_CSV = ${JSON.stringify(csvName)};`)
    .replace(/^var SONG_LENGTH_S = [\d.]+;/m, () => `var SONG_LENGTH_S = ${seconds};`);
  const scene = NOTCH_SCENE_HEADER(JSON.stringify(csvName), seconds ? ` (at least ${compositionTime(seconds)})` : '') + '\n'
    + reader.replace('function Init() { STKLyrics.load(true); }\nfunction Update() { STKLyrics.update(); }\n', '') + notchLyricsScene;
  const toe = Uint8Array.from(atob(LYRICS_TOE_BASE64), (c) => c.charCodeAt(0));
  return [
    { name: 'StruKture Lyrics.js', text: reader },
    { name: 'StruKture Lyrics Scene.js', text: scene },
    { name: 'strukture_lyrics.py', text: tdLyricsPy },
    { name: LYRIC_VISUALIZER_TOE, bytes: toe, once: true },
  ];
}

/** [0.47.2] The TouchDesigner project's name: plain, so TouchDesigner's numbered saves stay readable (0.47.1's
 *  "<song> lyrics.toe" became "…26 6.2 lyrics.toe" for a song called "… 26 6.1"). */
export const LYRIC_VISUALIZER_TOE = 'Lyric Visualizer.toe';

/** Write a song's lyrics CSVs into its Lyric Visualizer folder (native app, a song with a library folder), and with the
 *  words CSV the Notch and TouchDesigner readers and ready visualizers: the paths written, and the project kept where
 *  one was there. Throws with the reason when it cannot — no lyrics, a browser, no song folder. One LOG line. */
export async function writeLyricsCsv(songId: string, modes: LyricsCsvMode[] = ['words', 'lines']): Promise<{ folder: string; paths: string[]; readers: string[]; kept: string[]; words: number; lines: number; voiceTiming: 'timed' | 'edited' | 'untimed' }> {
  const song = useApp.getState().songs.find((s) => s.id === songId);
  if (!song) throw new Error('no such song');
  const l = songDataFor(song.id).lyrics;
  if (!l?.lines.length) throw new Error(`"${song.name}" has no lyrics yet — GET LYRICS in LYRICS makes them`);
  if (!isNative()) throw new Error('the lyrics CSVs are written by the desktop app');
  if (!song.fingerprint) throw new Error(`"${song.name}" has no song folder yet — let its analysis finish first`);
  const fps = useSettings.getState().set.fps;
  const folder = join(await songDirFor(song.id, song.name), LYRIC_VISUALIZER_DIR);
  await fs().mkdir(folder);
  const paths: string[] = [];
  for (const mode of modes) {
    const path = join(folder, lyricsCsvName(song.name, mode));
    await fs().writeText(path, mode === 'lines' ? lyricsLinesCsv(l, fps, song.tcOffset) : lyricsCsv(l, fps, song.tcOffset));
    paths.push(path);
  }
  const readers: string[] = [], kept: string[] = [];
  let notch = '';
  if (modes.includes('words')) {
    // any project already here is the user's, whatever TouchDesigner named it when saving
    const here = (await fs().list(folder)).filter((e) => !e.isDir);
    const projects = here.filter((e) => /\.toe$/i.test(e.name)).map((e) => join(folder, e.name));
    for (const f of lyricsVisualizerFiles(song.name, song.dur ?? song.fingerprint?.durationSec ?? 0)) {
      const path = join(folder, f.name);
      if (f.once && projects.length) { kept.push(...projects); continue; }
      if (f.bytes) await fs().writeBinary(path, f.bytes); else await fs().writeText(path, f.text ?? '');
      readers.push(path);
    }
    // [0.48.0] and the Notch project, the same way: a .dfx here is the user's (Notch saves over the one it opened)
    const dfx = here.filter((e) => /\.dfx$/i.test(e.name)).map((e) => join(folder, e.name));
    if (dfx.length) kept.push(...dfx);
    else notch = await notchProject(song, folder, readers);
  }
  const words = allWords(l).length;
  // [0.48.2] a lyric visualizer shows each word where its timing says: say so when that is the transcriber's guess
  const voiceTiming = lyricsVoiceTiming(l);
  if (voiceTiming !== 'timed') {
    log('warn', 'lyrics', `"${song.name}" · ${voiceTiming === 'edited' ? 'words changed after TIME TO VOICE are not timed to the voice' : 'these lyrics are not timed to the voice: the words sit where the transcriber guessed, often a tenth of a second or more off'} — ♪ TIME TO VOICE, then CSV WORDS again`);
  }
  const what = readers.length ? ' + the Notch and TouchDesigner visualizers' : '';
  const keep = kept.length ? ` (kept your ${kept.map((p) => p.replace(/^.*[\\/]/, '')).join(', ')})` : '';
  log('info', 'lyrics', `"${song.name}" · CSV (${modes.join(' + ')}: ${words} words, ${l.lines.length} lines)${what}${notch}${keep} → ${folder}`);
  return { folder, paths, readers, kept, words, lines: l.lines.length, voiceTiming };
}

/** [0.48.0] The song's Lyric Visualizer.dfx (lyricsDfx.ts), after its words CSV and Scene script are written: its path
 *  goes into `readers`. What the LOG line says about it — the size, or why there is none. */
async function notchProject(song: Song, folder: string, readers: string[]): Promise<string> {
  const seconds = song.fingerprint?.durationSec ?? song.dur ?? 0;
  if (!(seconds > 0)) return ' (no Notch project: the song\'s length is not known yet)';
  const audio = await lyricDfxAudio(song);
  if ('why' in audio) return ` (no Notch project: ${audio.why})`;
  const A = song.id === E.songId && E.A ? E.A : songDataFor(song.id).analysis;
  try {
    const { path, bytes } = await writeLyricDfx(folder, {
      title: song.name, seconds, audioPath: audio.path, channels: audio.channels, sampleRate: A?.sr || 44100,
      csvPath: join(folder, lyricsCsvName(song.name, 'words')), scenePath: join(folder, 'StruKture Lyrics Scene.js'),
    });
    readers.push(path);
    return ` + ${LYRIC_VISUALIZER_DFX} (${Math.max(1, Math.round(bytes / 1048576))} MB)`;
  } catch (e) {
    log('warn', 'lyrics', `"${song.name}" · ${LYRIC_VISUALIZER_DFX} not written · ${(e as Error).message}`);
    return ` (no Notch project: ${(e as Error).message})`;
  }
}

export async function exportLyricsCsv(i: number, mode: LyricsCsvMode = 'words'): Promise<void> {
  const song = useApp.getState().songs[i];
  const l = song ? songDataFor(song.id).lyrics : undefined;
  if (!song || !l) { log('warn', 'lyrics', 'nothing to export yet — transcribe the vocal stem first'); return; }
  const fps = useSettings.getState().set.fps;
  const csv = mode === 'lines' ? lyricsLinesCsv(l, fps, song.tcOffset) : lyricsCsv(l, fps, song.tcOffset);
  const name = lyricsCsvName(song.name, mode);
  if (isNative() && song.fingerprint) {
    try {
      const { folder } = await writeLyricsCsv(song.id, [mode]);
      void invoke('revealPath', [folder]).catch(() => undefined);
      return;
    } catch (e) { log('warn', 'lyrics', `csv into the song folder · ${(e as Error).message}`); }
  }
  if (isNative()) {
    try { await invoke('saveTextFile', [name, csv, '*.csv']); } catch (e) { log('warn', 'lyrics', `export failed · ${(e as Error).message}`); }
    return;
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  log('info', 'lyrics', `"${song.name}" · CSV → ${name} (download) · ${fmt(l.lines[l.lines.length - 1]?.e ?? 0)} of words`);
}
