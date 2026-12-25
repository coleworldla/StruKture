import { describe, expect, it } from 'vitest';
import { applyAlignedWords, alignLines, alignLyricsToText, alignTokens, normToken, pasteLines, tokenSim } from './lyricsAlign';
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

  it('reads pasted lyrics in any script', () => {
    // only a-z counted as letters until 0.66.0: a Russian or Japanese paste came out empty
    expect(normToken('Привет,')).toBe('привет');
    expect(normToken('«Море»')).toBe('море');
    expect(pasteLines('Тихое море\n(тихое море)\n[Припев]\n静かな 海')).toEqual([['Тихое', 'море'], ['(тихое', 'море)'], ['静かな', '海']]);
    const heard: Lyrics = { ...transcript, lang: 'ru', lines: [{ s: 5, e: 8, text: '', words: [W('тихое', 5, 6), W('море', 6, 7), W('зовёт', 7, 8)] }] };
    const { lyrics, report } = alignLyricsToText('Тихое море зовёт', heard, 30);
    expect(report).toMatchObject({ matched: 3, total: 3 });
    expect(lyrics.lines[0].words.map((w) => w.s)).toEqual([5, 6, 7]);
  });

  it('a word the aligner cannot spell keeps its place', () => {
    const heard: Lyrics = { ...transcript, lang: 'ru', lines: [{ s: 5, e: 8, text: '', words: [W('тихое', 5, 6), W('зовёт', 7, 8)] }] };
    const pasted = alignLyricsToText('Тихое море зовёт', heard, 200).lyrics;
    const place = pasted.lines[0].words.map((w) => w.s);
    // the aligner knows A-Z only: it spreads what it cannot spell evenly over the whole song, sure of none of it
    const even = pasted.lines[0].words.map((w, i) => ({ span: 0, text: w.w, startSec: i * 66, endSec: i * 66 + 60, confidence: 0 }));
    const out = applyAlignedWords(pasted, [{ start: 0, end: 200, text: 'Тихое море зовёт', lines: [0] } as never], even as never);
    expect(out).toMatchObject({ timed: 0 });
    expect(out.lyrics.lines[0].words.map((w) => w.s)).toEqual(place);
  });

  it('keeps a sung line written in brackets and drops headings in any brackets', () => {
    // a backing vocal or an echo is sung like any other line (dropped whole until 0.66.0)
    expect(pasteLines('Hold the lantern low\n(Hold it low)\n(oh, oh)').map((l) => l.join(' '))).toEqual(['Hold the lantern low', '(Hold it low)', '(oh, oh)']);
    const headings = ['(Chorus)', '(Verse 2)', '(Pre-Chorus)', '(Drop)', '(x2)', '(2x)', '(Repeat x2)', '(Chorus x2)', '(Bass Solo)', '(Drum break)', '(Guitar solo)', '(Repeat the chorus)', '(Fade out)', '(Verse 1: Mara Vell)',
      '(Beat drop)', '(Spoken)', '(2 times)', '(×2)', '[Anything at all]', 'Bridge:', '()', '...'];
    expect(pasteLines(headings.join('\n'))).toEqual([]);
    // but a bracketed line with one word that is no such note is sung
    expect(pasteLines('(Repeat after me)\n(in the)\n(Drop it low)\n(again and again)\n(one more time)\n(2 hearts)')).toHaveLength(6);
    // the same words without brackets may be the lyric
    expect(pasteLines('Drop\nBreak\nrepeat').map((l) => l.join(' '))).toEqual(['Drop', 'Break', 'repeat']);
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

  it('an unheard stretch falls on whole lines when its words could go either way', () => {
    const lines = (...l: string[]) => l.map((x) => x.split(' '));
    // heard once, written twice: the echo is the one nobody heard, whichever way round the shared words sit
    expect(alignLines(lines('hold the lantern low', 'hold it low', 'paper moons'), 'hold the lantern low paper moons'.split(' '))).toEqual([0, 1, 2, 3, -1, -1, -1, 4, 5]);
    expect(alignLines(lines('low tide', 'low tide', 'come in'), 'low tide come in'.split(' ')).filter((k) => k >= 0)).toEqual([0, 1, 2, 3]);
    expect(alignLines(lines('come in', 'low tide', 'low lights'), 'come in low lights'.split(' '))).toEqual([0, 1, -1, -1, 2, 3]);
    // nothing repeats: nothing slides
    expect(alignLines(lines('one two', 'three four'), 'one four'.split(' '))).toEqual([0, -1, -1, 1]);
    expect(alignLines([], ['a'])).toEqual([]);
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

  it('one window over the whole song, each word with the time it was heard at [0.66.0]', async () => {
    const { WHOLE_SONG, alignSpans } = await import('./lyricsAlign');
    // the engine missed the pasted last line of the first verse: its passage used to close 3 s after "low"
    const heard: Lyrics = song([
      line([W('Hold', 10, 10.4), W('the', 10.4, 10.6), W('lantern', 10.6, 11.2), W('low', 11.2, 11.8)]),
      line([W('Paper', 40, 40.5), W('moons', 40.5, 41)]),
    ]);
    const { lyrics } = alignLyricsToText('Hold the lantern low\n(Hold it low)\nPaper moons', heard, 60);
    const spans = alignSpans(lyrics, 60, WHOLE_SONG);
    expect(spans).toHaveLength(1);
    expect([spans[0].start, spans[0].end]).toEqual([0, 60]);
    expect(spans[0].text).toBe('Hold the lantern low\n(Hold it low)\nPaper moons');
    expect(spans[0].hold).toEqual([10, 10.4, 10.6, 11.2, -1, -1, -1, 40, 40.5]);
    // transcribed lyrics: every word where it was heard; a segment without word times is one word of several
    const plain = alignSpans(song([line([W('Hold', 10, 10.4), W('the lantern low', 10.4, 11.8)])]), 60, WHOLE_SONG);
    expect(plain[0].hold).toEqual([10, 10.4, -1, -1]);
    expect(plain[0].hold).toHaveLength(plain[0].text.split(/\s+/).length);
  });

  it('trusts no twin that stands alone, and no run of one word heard longer or shorter', async () => {
    const { heardTimes } = await import('./lyricsAlign');
    const heard: Lyrics = song([line([W('low', 5, 5.3), W('low', 5.4, 5.7), W('low', 5.8, 6.1), W('tide', 6.2, 7), W('again', 20, 21), W('out', 30, 31), W('there', 31, 32)])]);
    const { lyrics } = alignLyricsToText('low low tide\ncome home again tonight\nout there', heard, 60);
    const times = heardTimes(lyrics);
    expect(times.slice(0, 2)).toEqual([null, null]);          // three "low" heard, two in the text: which two?
    expect(times[2]).toBe(6.2);                               // "tide" follows a match
    expect(times.slice(3, 7)).toEqual([null, null, null, null]); // "again" matched all by itself
    expect(times.slice(7)).toEqual([30, 31]);
  });

  it('cuts a text too long for one job at its longest rest', async () => {
    const { WHOLE_SONG, alignSpans } = await import('./lyricsAlign');
    const at = [0, 2, 4, 6, 20, 22, 24, 26];                  // a rest of 13 s before the fifth line
    const l = song(at.map((t) => line([W('paper', t, t + 0.5), W('moons', t + 0.5, t + 1)])));
    const spans = alignSpans(l, 30, { ...WHOLE_SONG, maxChars: 75 });
    expect(spans.map((s) => s.lines)).toEqual([[0, 1, 2, 3], [4, 5, 6, 7]]);
    expect(spans[0].end).toBe(spans[1].start);
    expect(spans[0].end).toBeGreaterThan(7); expect(spans[1].start).toBeLessThan(20);
    expect(spans.map((s) => s.hold?.length)).toEqual([8, 8]);
  });

  it('cuts an hour-long mix by time, and does not send its silence along', async () => {
    const { WHOLE_SONG, alignSpans } = await import('./lyricsAlign');
    const at = [300, 600, 900, 1500, 1800, 2100];             // the longest rest is before 1500 s
    const l = song(at.map((t) => line([W('paper', t, t + 0.5), W('moons', t + 0.5, t + 1)])));
    const spans = alignSpans(l, 3600, WHOLE_SONG);
    expect(spans.map((s) => s.lines)).toEqual([[0, 1, 2], [3, 4, 5]]);
    expect(spans.map((s) => [s.start, s.end])).toEqual([[240, 961], [1440, 2161]]);
    expect(alignSpans(l, 1100, WHOLE_SONG)[0].start).toBe(0);  // a song of normal length is one window over all of it
  });

  it('takes a held time as it is, and leaves only a word nobody heard or found an estimate', async () => {
    const { WHOLE_SONG, alignSpans, applyAlignedWords } = await import('./lyricsAlign');
    const heard: Lyrics = song([line([W('Paper', 10, 10.5), W('moons', 10.5, 11)]), line([W('all of it', 20, 22)])]);
    const { lyrics } = alignLyricsToText('Paper moons lantern', heard, 60);
    const held = (text: string, startSec: number, confidence: number) => ({ text, startSec, endSec: startSec + 0.1, confidence, span: 0, held: true });
    const res = applyAlignedWords(lyrics, alignSpans(lyrics, 60, WHOLE_SONG), [held('Paper', 9.2, 0.05), held('moons', 10.6, 0.9), held('lantern', 12, 0.05)]);
    const [paper, , lantern] = res.lyrics.lines[0].words;
    expect(paper.s).toBe(9.2);                                // 0.8 s before its twin, which fitsTwin would have refused
    expect(paper.x).toBeUndefined();
    expect(lantern).toMatchObject({ s: 12, x: 1 });
    expect([res.timed, res.engine, res.unsure]).toEqual([2, 0, 1]);
    // a word of several words takes the first one's start and the last one's end, and the words after it stay in step
    const l = song([line([W('all of it', 20, 22), W('now', 22, 23)])]);
    const more = applyAlignedWords(l, alignSpans(l, 60, WHOLE_SONG), [held('all', 20.2, 0.9), held('of', 20.6, 0.9), held('it', 21, 0.9), held('now', 22.4, 0.9)]);
    expect(more.lyrics.lines[0].words.map((w) => w.s)).toEqual([20.2, 22.4]);
    expect(more.lyrics.lines[0].words[0].e).toBeCloseTo(21.1, 5);
  });
});
