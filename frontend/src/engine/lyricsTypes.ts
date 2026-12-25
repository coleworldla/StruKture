/** Word-timed lyrics (LYRICS panel) — kept import-free so state.ts can type its slot. */

export interface LyricWord {
  /** the word as sung */
  w: string;
  /** start / end in song seconds */
  s: number;
  e: number;
  /** confidence 0–1 when the engine reports one */
  p?: number;
  /** 1 = estimated timing (word came from pasted text and found no transcribed twin) */
  x?: 1;
}

export interface LyricLine {
  s: number;
  e: number;
  text: string;
  words: LyricWord[];
}

export interface Lyrics {
  v: 1;
  lang: string;
  langProb?: number | null;
  /** [0.66.0] 1 = the user said which language is sung (LYRICS panel), so a RE-SCAN keeps it */
  langSet?: 1;
  engine: string;
  model: string;
  createdAt: string;
  /** what was transcribed: the vocal stem file and its fingerprint */
  source: { stem: string; path: string; sha256: string };
  lines: LyricLine[];
  /** lyrics the user pasted; the words come from here, the timing from the engine */
  pasted?: string;
  /** pasted-lyrics alignment: words with an engine twin, total pasted words, words timed by the acoustic aligner */
  aligned?: { matched: number; total: number; timed?: number };
  /** the engine's own lines, kept while pasted lyrics are shown so they can be re-aligned or restored */
  raw?: LyricLine[];
  /** how much of the vocal stem carries voice (0–1) and the sung seconds, from the engine's energy gate */
  vocal?: { coverage: number; activeSec: number; durationSec: number };
  /** [0.48.2] when these lyrics last changed (setLyrics stamps it): of a show's copy and the library's, the later wins */
  editedAt?: string;
  /** [0.48.2] TIME TO VOICE timed them: when, and the words it timed (wordsSignature) — a word changed since shows */
  voiceTimed?: { at: string; words: string; snapped?: number };
}

/** A transcript is usable when its words carry real timing (a 0.6.0 bug stored every word at 0:00). */
export function lyricsTimed(l: Lyrics | undefined | null): l is Lyrics {
  if (!l || !Array.isArray(l.lines) || !l.lines.length) return false;
  return l.lines.some((ln) => Array.isArray(ln.words) && ln.words.some((w) => w.e > 0));
}

/** The words as sung, in order, as a short hash: whether the words changed (not their timing). */
export function wordsSignature(l: Lyrics): string {
  let h = 0x811c9dc5;
  const text = l.lines.map((ln) => ln.words.map((w) => w.w).join(' ')).join('\n');
  for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return `${l.lines.reduce((n, ln) => n + ln.words.length, 0)}:${(h >>> 0).toString(16)}`;
}

/**
 * [0.48.2] Whether lyrics are timed to the voice: 'timed' when the forced aligner (TIME TO VOICE, or GET LYRICS with the
 * aligner) timed them and no word changed since; 'edited' when words changed after it; 'untimed' when it never ran — the
 * words sit where the transcriber guessed, often a tenth of a second or more from the voice. Lyrics aligned before
 * 0.48.2 carry only `aligned.timed`, and count as timed.
 */
export function lyricsVoiceTiming(l: Lyrics): 'timed' | 'edited' | 'untimed' {
  if (!((l.aligned?.timed ?? 0) > 0)) return 'untimed';
  if (l.voiceTimed && l.voiceTimed.words !== wordsSignature(l)) return 'edited';
  return 'timed';
}

/** The same words at the same times (and the same pasted text). */
export const sameLines = (a: Lyrics, b: Lyrics): boolean => JSON.stringify(a.lines) === JSON.stringify(b.lines) && (a.pasted ?? '') === (b.pasted ?? '');

/**
 * [0.48.2] Which copy of a song's lyrics a show opens with: a show file carries its own, and until 0.48.2 it always won —
 * so a show saved before TIME TO VOICE put the old timing back into the song library the moment its song was clicked.
 * The later `editedAt` wins. Neither stamped (lyrics from before 0.48.2 — and the library then holds whichever show's
 * copy was activated last, not the newest edit): the one timed to the voice over one that is not, else the show's, as
 * before. A show without lyrics takes the library's, unless FORGET removed them there (`showRemovedAt`) after the
 * library's last change.
 */
export function newerLyrics(show: Lyrics | undefined, library: Lyrics | undefined, showRemovedAt?: string): 'show' | 'library' {
  if (!lyricsTimed(library)) return 'show';
  if (!lyricsTimed(show)) return showRemovedAt && !((library.editedAt ?? '') > showRemovedAt) ? 'show' : 'library';
  if (sameLines(show, library)) return 'show';
  const a = show.editedAt ?? '', b = library.editedAt ?? '';
  if (a || b) return b > a ? 'library' : 'show';
  const timed = (l: Lyrics) => (l.aligned?.timed ?? 0) > 0;
  return timed(library) && !timed(show) ? 'library' : 'show';
}
