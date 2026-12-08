/**
 * [0.48.2] Which copy of a song's lyrics a show opens with (newerLyrics), and whether lyrics are timed to the voice
 * (lyricsVoiceTiming). Found on 2026-10-28: a show saved before TIME TO VOICE put the old timing back into the song
 * library the moment its song was clicked, and 34 of 35 songs had never been timed to the voice.
 */
import { describe, expect, it } from 'vitest';
import { lyricsVoiceTiming, newerLyrics, wordsSignature, type Lyrics } from './lyricsTypes';

const lyrics = (starts: number[], over: Partial<Lyrics> = {}): Lyrics => ({
  v: 1, lang: 'en', engine: 'faster-whisper 1.2.1', model: 'large-v3', createdAt: '2026-09-08T03:02:13Z',
  source: { stem: 'vocals', path: 'C:/s/vocals.wav', sha256: 'abc' },
  lines: [{ s: starts[0], e: starts[starts.length - 1] + 0.3, text: starts.map((_, i) => `w${i}`).join(' '), words: starts.map((s, i) => ({ w: `w${i}`, s, e: s + 0.3 })) }],
  ...over,
});

describe('newerLyrics: the show\'s copy or the song library\'s', () => {
  it("lyrics from before 0.48.2 (no stamp on either): the one timed to the voice — FATHOM's library over the show's September copy", () => {
    const show = lyrics([2.35, 2.9]);                                   // FATHOM as Mara Vell_Northline Tour held it (September)
    const library = lyrics([2.41, 2.95], { aligned: { matched: 0, total: 2, timed: 2 } });
    expect(newerLyrics(show, library)).toBe('library');
    expect(newerLyrics(library, show)).toBe('show');                    // the show's is the voice-timed one: it stays
  });

  it("no stamps and nothing to tell them apart: the show's, as before — the library holds whichever show was clicked last", () => {
    const corrected = lyrics([1, 2], { pasted: 'my corrected words' }), other = lyrics([1.1, 2.1]);
    expect(newerLyrics(corrected, other)).toBe('show');
    const t = { aligned: { matched: 0, total: 2, timed: 2 } };
    expect(newerLyrics(lyrics([1, 2], t), lyrics([1.1, 2.1], t))).toBe('show');
  });

  it("FORGET in this show keeps it empty — unless the library's lyrics were changed after", () => {
    const lib = lyrics([1, 2], { editedAt: '2026-10-29T10:00:00.000Z' });
    expect(newerLyrics(undefined, lib, '2026-10-29T12:00:00.000Z')).toBe('show');      // forgotten after the library's edit
    expect(newerLyrics(undefined, lyrics([1, 2]), '2026-10-29T12:00:00.000Z')).toBe('show');   // an unstamped copy from another show
    expect(newerLyrics(undefined, lib, '2026-10-29T09:00:00.000Z')).toBe('library');   // re-timed after it was forgotten here
  });

  it('stamped: the later edit wins, either way', () => {
    const a = lyrics([1, 2], { editedAt: '2026-10-28T21:44:00.000Z' });
    const b = lyrics([1.1, 2.1], { editedAt: '2026-10-29T10:00:00.000Z' });
    expect(newerLyrics(a, b)).toBe('library');
    expect(newerLyrics(b, a)).toBe('show');
    expect(newerLyrics(a, lyrics([1.2, 2]))).toBe('show');            // only the show's is stamped: it was edited since
    expect(newerLyrics(lyrics([1.2, 2]), a)).toBe('library');
  });

  it('the same lyrics, or a library without any, keep the show\'s; a show without any takes the library\'s', () => {
    const l = lyrics([1, 2]);
    expect(newerLyrics(l, { ...l, editedAt: '2027-01-01T00:00:00Z' })).toBe('show');
    expect(newerLyrics(l, undefined)).toBe('show');
    expect(newerLyrics(undefined, l)).toBe('library');               // before, the record lost its lyrics on activation
    expect(newerLyrics(lyrics([0, 0], { lines: [{ s: 0, e: 0, text: 'x', words: [{ w: 'x', s: 0, e: 0 }] }] }), l)).toBe('library');   // untimed 0.6.0
  });
});

describe('lyricsVoiceTiming', () => {
  it('untimed until the aligner timed them; timed after, also from before 0.48.2 (aligned.timed only)', () => {
    expect(lyricsVoiceTiming(lyrics([1, 2]))).toBe('untimed');
    expect(lyricsVoiceTiming(lyrics([1, 2], { aligned: { matched: 2, total: 2 } }))).toBe('untimed');   // pasted, matched, never voice-timed
    expect(lyricsVoiceTiming(lyrics([1, 2], { aligned: { matched: 0, total: 2, timed: 2 } }))).toBe('timed');
  });

  it('edited when a word changed after TIME TO VOICE — a word, not its timing', () => {
    const t = lyrics([1, 2], { aligned: { matched: 0, total: 2, timed: 2 } });
    t.voiceTimed = { at: '2026-10-29T10:00:00Z', words: wordsSignature(t) };
    const nudged = { ...t, lines: [{ ...t.lines[0], words: t.lines[0].words.map((w) => ({ ...w, s: w.s + 0.05 })) }] };
    expect(lyricsVoiceTiming(nudged)).toBe('timed');
    const corrected = { ...t, lines: [{ ...t.lines[0], words: [{ ...t.lines[0].words[0], w: 'hello' }, t.lines[0].words[1]] }] };
    expect(lyricsVoiceTiming(corrected)).toBe('edited');
  });
});
