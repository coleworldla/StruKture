import { describe, expect, it } from 'vitest';
import { alignLyricsToText, alignTokens, normToken, pasteLines, tokenSim } from './lyricsAlign';
import type { Lyrics } from './lyricsTypes';

const W = (w: string, s: number, e: number, p = 0.9) => ({ w, s, e, p });
const transcript: Lyrics = {
  v: 1, lang: 'en', engine: 'faster-whisper 1.2.1', model: 'faster-whisper-large-v3', createdAt: 'x',
  source: { stem: 'vocals', path: '', sha256: '' },
  lines: [
    // engine heard "prostrate boy" and "runnin" and hallucinated a trailer
    { s: 2.0, e: 4.2, text: '', words: [W("I'm", 2.0, 2.3), W('so', 2.4, 2.7), W('prostrate', 2.9, 3.5, 0.4), W('boy', 3.6, 4.2)] },
    { s: 6.0, e: 8.5, text: '', words: [W('I', 6.0, 6.2), W('know', 6.3, 6.7), W('you', 6.8, 7.1), W('runnin', 7.3, 8.5, 0.5)] },
    { s: 20.0, e: 21.0, text: '', words: [W('Thanks', 20.0, 20.5, 0.5), W('for', 20.5, 20.7, 0.5), W('watching', 20.7, 21.0, 0.5)] },
  ],
};

describe('lyrics alignment', () => {
  it('normalises tokens and splits pasted lines (headers dropped)', () => {
    expect(normToken("Runnin',")).toBe('runnin');
    expect(normToken('Élan')).toBe('elan');
    expect(pasteLines('[Chorus]\n\nI\'m so Paper Boy\n(x2)\nVerse 2\nwe think we goin\' wild\n')).toEqual([["I'm", 'so', 'Paper', 'Boy'], ['we', 'think', 'we', "goin'", 'wild']]);
  });

  it('token similarity tolerates spellings on longer words only', () => {
    expect(tokenSim('runnin', 'running')).toBeGreaterThan(0.8);
    expect(tokenSim('paper', 'prostrate')).toBeLessThan(0.62);
    expect(tokenSim('im', 'in')).toBe(0);
    expect(tokenSim('goin', 'going')).toBeGreaterThan(0.75);
  });

  it('aligns pasted tokens to the transcript with gaps on both sides', () => {
    const map = alignTokens(['im', 'so', 'paper', 'boy', 'i', 'know', 'you', 'running'], ['im', 'so', 'prostrate', 'boy', 'i', 'know', 'you', 'runnin', 'thanks', 'for', 'watching']);
    expect(map).toEqual([0, 1, -1, 3, 4, 5, 6, 7]);
  });

  it('builds lines from the pasted text with engine timing, interpolating the unmatched words', () => {
    const { lyrics, report } = alignLyricsToText("I'm so Paper Boy\nI know you running, running", transcript, 30);
    expect(report.total).toBe(9);
    expect(report.matched).toBe(7); // paper ≠ prostrate, second 'running' has no twin
    expect(report.unmatchedTranscript).toBe(4); // prostrate + the hallucinated trailer never land in the lyrics
    expect(lyrics.lines.length).toBe(2);
    expect(lyrics.lines[0].words.map((w) => w.w)).toEqual(["I'm", 'so', 'Paper', 'Boy']);
    const paper = lyrics.lines[0].words[2];
    expect(paper.x).toBe(1);
    expect(paper.s).toBeGreaterThanOrEqual(2.7);
    expect(paper.e).toBeLessThanOrEqual(3.6);
    expect(lyrics.lines[0].words[3]).toMatchObject({ w: 'Boy', s: 3.6, e: 4.2 });
    const last = lyrics.lines[1].words[4];
    expect(last.w).toBe('running');
    expect(last.x).toBe(1);
    expect(last.s).toBeGreaterThanOrEqual(8.5); // after the matched "running," (8.5)
    expect(lyrics.lines[1].s).toBe(6.0);
    expect(lyrics.pasted).toContain('Paper Boy');
    expect(lyrics.aligned).toEqual({ matched: 7, total: 9 });
    expect(lyrics.engine).toBe('faster-whisper 1.2.1 · aligned to pasted lyrics');
    for (let i = 1; i < lyrics.lines[1].words.length; i++) expect(lyrics.lines[1].words[i].s).toBeGreaterThanOrEqual(lyrics.lines[1].words[i - 1].s);
  });

  it('keeps every pasted word when the transcript is empty (evenly spaced estimates)', () => {
    const empty: Lyrics = { ...transcript, lines: [] };
    const { lyrics, report } = alignLyricsToText('one two three', empty, 30);
    expect(report.matched).toBe(0);
    expect(lyrics.lines[0].words.every((w) => w.x === 1)).toBe(true);
    expect(lyrics.lines[0].words[2].s).toBeGreaterThan(lyrics.lines[0].words[0].s);
  });
});

const line = (words: ReturnType<typeof W>[], est = false) => ({ s: words[0].s, e: words[words.length - 1].e, text: words.map((w) => w.w).join(' '), words: words.map((w) => (est ? { ...w, x: 1 as const } : w)) });
const song = (lines: Lyrics['lines']): Lyrics => ({ ...transcript, lines });
/** aligner output for a span: one word per token of its text, at the times given (or evenly from its start) */
const alignerWords = (text: string, span: number, times: [number, number][]) => text.split(/\s+/).map((t, j) => ({ text: t, startSec: times[j][0], endSec: times[j][0] + 0.04, confidence: times[j][1], span }));

describe('acoustic aligner spans', () => {
  it('groups the lines sung without a long gap into one passage, and passages never share audio', async () => {
    const { alignSpans } = await import('./lyricsAlign');
    const l = song([
      line([W('one', 10, 11), W('two', 11, 12)]),
      line([W('three', 12.5, 13), W('four', 13, 14)]),   // 0.5 s on: same passage
      line([W('five', 20, 21), W('six', 21, 22)]),        // 6 s gap: a new one
      line([W('seven', 22.5, 23), W('eight', 23, 23.5)], true), // no engine twins: rides with its neighbours
      line([W('nine', 30, 31)]),                          // 8 s after the last anchored word
    ]);
    const spans = alignSpans(l, 40);
    expect(spans.map((s) => s.lines)).toEqual([[0, 1], [2, 3], [4]]);
    expect(spans[0].text).toBe('one two\nthree four');
    expect(spans[0].start).toBeCloseTo(7, 5);  // 3 s before the first word
    expect(spans[0].end).toBeCloseTo(17, 5);   // the middle of the 14 → 20 gap (also 3 s after 14)
    expect(spans[1].start).toBeCloseTo(17, 5);
    expect(spans[1].end).toBeCloseTo(25, 5);   // 3 s after the last ANCHORED word (22), short of the 26 midpoint
    expect(spans[2].start).toBeCloseTo(27, 5); // 3 s before 30
    expect(spans[2].end).toBeCloseTo(34, 5);
    for (let k = 1; k < spans.length; k++) expect(spans[k].start).toBeGreaterThanOrEqual(spans[k - 1].end);
    // a passage's text stays under the native job's limit
    const short = alignSpans(l, 40, { maxChars: 20 });
    expect(short.every((s) => s.text.length <= 20)).toBe(true);
    expect(short.flatMap((s) => s.lines)).toEqual([0, 1, 2, 3, 4]);
    for (let k = 1; k < short.length; k++) expect(short[k].start).toBeGreaterThanOrEqual(short[k - 1].end);
  });

  it('times pasted words with no twin and keeps an unsure aligner word near its twin', async () => {
    const { alignSpans, applyAlignedWords } = await import('./lyricsAlign');
    const { lyrics } = alignLyricsToText("I'm so Paper Boy\nno twins in here at all\nI know you running", transcript, 30);
    const spans = alignSpans(lyrics, 30);
    expect(spans.length).toBe(1); // 2 → 8.5 s with no 4 s gap: one passage
    expect(spans[0].lines).toEqual([0, 1, 2]);
    expect(spans[0].start).toBeCloseTo(0, 5);
    const words = spans.flatMap((sp, k) => sp.text.split(/\s+/).map((t, j) => ({ text: t, startSec: 2 + 0.4 * j, endSec: 2 + 0.4 * j + 0.08, confidence: t === 'twins' ? 0.02 : 0.9, span: k })));
    const res = applyAlignedWords(lyrics, spans, words);
    expect(res.timed).toBe(words.length - 1);
    expect(res.unsure).toBe(1); // "twins": no engine twin and the aligner was unsure
    expect(res.engine).toBe(0);
    expect(res.lyrics.lines[1].words[1]).toMatchObject({ w: 'twins', x: 1 });
    expect(res.lyrics.lines[0].words[2].x).toBeUndefined(); // "Paper" now has a real time
    expect(res.lyrics.lines[0].words[2].s).toBeCloseTo(2.8, 5);
    expect(res.lyrics.aligned?.timed).toBe(words.length - 1);
    // an unsure aligner time far from the twin is dropped: the word keeps whisper's time
    const words2 = words.map((w) => (w.text === 'Boy' ? { ...w, startSec: 3.3, confidence: 0.05 } : w));
    expect(applyAlignedWords(lyrics, spans, words2).lyrics.lines[0].words[3].s).toBeCloseTo(3.3, 5); // 3.3 fits Boy (3.6–4.2)
    const words3 = words.map((w) => (w.text === 'Boy' ? { ...w, startSec: 7.5, confidence: 0.05 } : w)); // past the next word's end
    const res3 = applyAlignedWords(lyrics, spans, words3);
    expect(res3.engine).toBe(1);
    expect(res3.lyrics.lines[0].words[3]).toMatchObject({ w: 'Boy', s: 3.6 });
  });

  it('moves a word whisper started a breath early to where it is sung (the Low Tide case)', async () => {
    const { alignSpans, applyAlignedWords } = await import('./lyricsAlign');
    // whisper: "Tell" right after "and" and "me" swallowing the 2.4 s breath; the voice comes back at 135.61
    const l = song([
      line([W('open', 129.31, 131.95), W('up', 131.95, 132.43), W('and', 133.03, 133.23)]),
      line([W('Tell', 133.23, 134.19), W('me', 134.19, 135.83), W('who', 135.83, 135.99)]),
    ]);
    const spans = alignSpans(l, 262);
    expect(spans.length).toBe(1);
    const got = alignerWords(spans[0].text, 0, [[132.03, 0.77], [132.43, 0.02], [133.25, 0.55], [135.61, 0.1], [135.83, 0.9], [136.03, 0.9]]);
    const res = applyAlignedWords(l, spans, got);
    const at = (w: string) => res.lyrics.lines.flatMap((ln) => ln.words).find((x) => x.w === w)!;
    expect(at('open').s).toBeCloseTo(132.03, 5); // confident: 2.7 s later than whisper
    expect(at('Tell').s).toBeCloseTo(135.61, 5); // unsure, but inside "Tell me" as whisper heard it
    expect(res.lyrics.lines[1].s).toBeCloseTo(135.61, 5);
    expect(res.timed).toBe(6);
  });

  it('keeps words in order and ends each before the next starts after mixing the two sources', async () => {
    const { alignSpans, applyAlignedWords } = await import('./lyricsAlign');
    const l = song([line([W('a', 10, 10.5), W('b', 10.5, 11), W('c', 11, 11.5), W('d', 11.5, 12)])]);
    const spans = alignSpans(l, 60);
    // "b" confident at 11.2 held to 11.9; "c" unsure and far (keeps whisper's 11.0 — before "b"); "d" confident at 11.8
    const got = [
      { text: 'a', startSec: 10.1, endSec: 10.3, confidence: 0.9, span: 0 },
      { text: 'b', startSec: 11.2, endSec: 11.9, confidence: 0.9, span: 0 },
      { text: 'c', startSec: 14, endSec: 14.1, confidence: 0.05, span: 0 },
      { text: 'd', startSec: 11.8, endSec: 12.2, confidence: 0.9, span: 0 },
    ];
    const ws = applyAlignedWords(l, spans, got).lyrics.lines[0].words;
    expect(ws.map((w) => w.s)).toEqual([10.1, 11.2, 11.9, 11.92]); // "c" starts where "b" ends, "d" where "c" does
    for (let i = 1; i < ws.length; i++) expect(ws[i].s).toBeGreaterThanOrEqual(ws[i - 1].s);
    for (let i = 0; i + 1 < ws.length; i++) if (ws[i + 1].s > ws[i].s) expect(ws[i].e).toBeLessThanOrEqual(ws[i + 1].s);
  });

  it('keeps a word lit across a consonant into the next, never across a breath', async () => {
    const { alignSpans, applyAlignedWords } = await import('./lyricsAlign');
    const l = song([line([W('let', 10, 10.5), W('me', 10.5, 11), W('in', 11, 11.5)])]);
    const got = [
      { text: 'let', startSec: 10.0, endSec: 10.3, confidence: 0.9, span: 0 },
      { text: 'me', startSec: 10.42, endSec: 10.6, confidence: 0.9, span: 0 }, // 0.12 s dip: bridged
      { text: 'in', startSec: 11.4, endSec: 11.6, confidence: 0.9, span: 0 },  // 0.8 s breath: dark
    ];
    const ws = applyAlignedWords(l, alignSpans(l, 60), got).lyrics.lines[0].words;
    expect(ws.map((w) => [w.s, w.e])).toEqual([[10, 10.42], [10.42, 10.6], [11.4, 11.6]]);
  });
});
