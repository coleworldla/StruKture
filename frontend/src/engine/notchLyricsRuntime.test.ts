/**
 * Notch's lyric visualizer [0.47.0] — notch/StruKture Lyrics.js, the script StruKture writes beside a song's words CSV —
 * on a simulated Notch: a CSV resource, Text nodes, exposed properties, the layer's time. It is held to the same
 * expectations as the Struks TD kit's strukture_lyrics.py (touchdesigner/Struks_TD_kit/tests/fixtures), and to them
 * whichever way Notch's CSV reader treats a quoted field: understood, split at every comma, or left in its quotes.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { lyricsCsv } from './lyrics';
import type { Lyrics } from './lyricsTypes';

const ROOT = resolve(process.cwd(), '..');
const SCRIPT = readFileSync(resolve(ROOT, 'notch', 'StruKture Lyrics.js'), 'utf8');
const FIXTURES = resolve(ROOT, 'touchdesigner', 'Struks_TD_kit', 'tests', 'fixtures');
const CSV = readFileSync(resolve(FIXTURES, 'lyrics_words.csv'), 'utf8');
const EXPECT = JSON.parse(readFileSync(resolve(FIXTURES, 'lyrics_expected.json'), 'utf8')) as {
  preroll: number; hold: number;
  states: { t: number; why: string; line: number; word: number; line_text: string; line_so_far: string; word_text: string; next_text: string; word_progress: number; line_progress: number; sung: number; live_text: string; live: number }[];
};

/** Three CSV readers Notch's GetCSVFileContents2D could be. */
const READERS: Record<string, (text: string) => string[][]> = {
  rfc: (text) => {
    const out: string[][] = [[]]; let cell = '', q = false;
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (q) { if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') q = false; else cell += c; }
      else if (c === '"') q = true;
      else if (c === ',') { out[out.length - 1].push(cell); cell = ''; }
      else if (c === '\n') { out[out.length - 1].push(cell); cell = ''; out.push([]); }
      else cell += c;
    }
    out[out.length - 1].push(cell);
    return out;
  },
  'splits at every comma': (text) => text.split('\n').map((l) => l.split(',')),
  'keeps the quotes': (text) => {
    const out: string[][] = [[]]; let cell = '', q = false;
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (c === '"') { q = !q; cell += c; }
      else if (c === ',' && !q) { out[out.length - 1].push(cell); cell = ''; }
      else if (c === '\n' && !q) { out[out.length - 1].push(cell); cell = ''; out.push([]); }
      else cell += c;
    }
    out[out.length - 1].push(cell);
    return out;
  },
};

type G = Record<string, unknown>;
const g = globalThis as unknown as G;
const NAMES = ['Log', 'Document', 'UpdateContext', 'STKLyrics', 'Init', 'Update', 'LYRICS_CSV', 'OFFSET', 'LINE_MODE', 'PREROLL', 'HOLD', 'NODES', 'TEXT_PROPERTY', 'EXPOSED', 'RELOAD_EVERY'];

let csvText: string;
let reader: (text: string) => string[][];
let texts: Record<string, string>, sets: number, exposed: Record<string, number>, logs: string[], reloads: number, present: boolean;

function installNotch(): void {
  texts = {}; sets = 0; exposed = {}; logs = []; reloads = 0; present = true;
  const resource = { GetCSVFileContents2D: () => reader(csvText), ReloadResource: () => { reloads++; return true; } };
  g.Log = (m: string) => { logs.push(m); };
  g.Document = {
    FindResourceByName: (name: string) => (present && name === 'Low Tide words.csv' ? resource : undefined),
    SetExposedPropertyValue: (uid: string, v: number) => { exposed[uid] = v; },
  };
  const nodes: Record<string, unknown> = Object.fromEntries(['LYRIC LINE', 'LYRIC WORD', 'LYRIC NEXT', 'LYRIC LIVE'].map((n) => [n, { SetString: (p: string, v: string) => { expect(p).toBe('Attributes.Text String'); texts[n] = v; sets++; return undefined; },   // as Notch: undefined
    GetString: (p: string) => (p === 'Attributes.Text String' ? texts[n] ?? '' : undefined) }]));
  // a composition the length of the song (Builder's own new one is 30 s: notchLyricsExample.test.ts)
  g.UpdateContext = { Layer: { FindNode: (n: string) => nodes[n], GetName: () => 'Comp', GetStartTime: () => 0, GetEndTime: () => 263 * 6000 }, LocalTime: 0 };
  (0, eval)(SCRIPT);
  g.LYRICS_CSV = 'Low Tide words.csv';
  (g.Init as () => void)();
}
function frameAt(t: number): Record<string, number | string> {
  (g.UpdateContext as { LocalTime: number }).LocalTime = t;
  (g.Update as () => void)();
  return (g.STKLyrics as { state: { state: Record<string, number | string> } }).state.state;
}

beforeEach(() => { csvText = CSV; reader = READERS.rfc; });
afterEach(() => { for (const n of NAMES) delete g[n]; });

describe('StruKture Lyrics.js (Notch)', () => {
  it('reads the CSV the app writes: the shared fixture is lyricsCsv’s own output', () => {
    const w = (x: string, s: number, e: number, p?: number) => ({ w: x, s, e, ...(p != null && { p }) });
    const l: Lyrics = { v: 1, lang: 'en', engine: 'faster-whisper', model: 'base', createdAt: '', source: { stem: 'vocals', path: '', sha256: '' }, lines: [
      { s: 10, e: 12, text: 'Hello, world', words: [w('Hello,', 10, 10.5, 0.9), w('world', 10.6, 12, 0.8)] },
      { s: 13.5, e: 15, text: 'Say "hi" now', words: [w('Say', 13.5, 13.9), w('"hi"', 14, 14.4), w('now', 14.5, 15)] },
      { s: 20, e: 21, text: 'Last line', words: [w('Last', 20, 20.4), w('line', 20.5, 21)] },
    ] };
    expect(lyricsCsv(l, '30', '01:00:00:00')).toBe(CSV.replace(/\r\n/g, '\n'));
  });

  for (const name of Object.keys(READERS)) {
    it(`shows the line, the word and the next line at every song time — Notch's CSV reader ${name}`, () => {
      reader = READERS[name];
      installNotch();
      expect(logs).toEqual(['StruKture Lyrics: 7 words in 3 lines from "Low Tide words.csv"']);
      g.EXPOSED = { wordProgress: 'uid-word', lineProgress: 'uid-line', sung: 'uid-sung' };
      for (const c of EXPECT.states) {
        const st = frameAt(c.t);
        const got = { line: st.line, word: st.word, line_text: st.lineText, line_so_far: st.soFar, word_text: st.wordText, next_text: st.nextText, live_text: st.liveText };
        expect(got, `${c.t} s — ${c.why}`).toEqual({ line: c.line, word: c.word, line_text: c.line_text, line_so_far: c.line_so_far, word_text: c.word_text, next_text: c.next_text, live_text: c.live_text });
        expect(st.wordProgress).toBeCloseTo(c.word_progress, 6);
        expect(st.lineProgress).toBeCloseTo(c.line_progress, 6);
        expect(st.sung).toBe(c.sung);
        expect(texts).toEqual({ 'LYRIC LINE': c.line_text, 'LYRIC WORD': c.word_text, 'LYRIC NEXT': c.next_text, 'LYRIC LIVE': c.live_text });
        expect(exposed).toEqual({ 'uid-word': expect.closeTo(c.word_progress, 6), 'uid-line': expect.closeTo(c.line_progress, 6), 'uid-sung': c.sung });
      }
    });
  }

  it('LINE_MODE "sofar" reveals the line word by word; OFFSET shifts the layer time; a Text node is only set on a change', () => {
    installNotch();
    g.LINE_MODE = 'sofar';
    frameAt(9.5);
    expect(texts['LYRIC LINE']).toBe('');
    frameAt(10.25);
    expect(texts['LYRIC LINE']).toBe('Hello,');
    frameAt(11.3);
    expect(texts['LYRIC LINE']).toBe('Hello, world');
    const before = sets;
    frameAt(11.31);
    frameAt(11.32);
    expect(sets).toBe(before);                                   // the same text: no SetString
    g.OFFSET = 4;                                                // layer 10.2 s = song 14.2 s
    frameAt(10.2);
    expect(texts['LYRIC WORD']).toBe('"hi"');
  });

  it('says what is missing, and reads a new export again', () => {
    installNotch();
    present = false;
    g.RELOAD_EVERY = 0.001;
    const wait = Date.now() + 5; while (Date.now() < wait) { /* let RELOAD_EVERY pass */ }
    frameAt(10.25);
    expect(logs.at(-1)).toBe('StruKture Lyrics: no resource named "Low Tide words.csv" - drag StruKture\'s words CSV into Resources and set LYRICS_CSV');
    expect(texts['LYRIC LINE']).toBe('');                        // nothing on show without lyrics
    present = true;                                              // back, unchanged: read again all the same
    const wait1 = Date.now() + 5; while (Date.now() < wait1) { /* again */ }
    frameAt(10.25);
    expect(texts['LYRIC WORD']).toBe('Hello,');
    csvText = CSV.replace(/Hello,/g, 'Howdy,');
    const wait2 = Date.now() + 5; while (Date.now() < wait2) { /* again */ }
    frameAt(10.25);
    expect(texts['LYRIC WORD']).toBe('Howdy,');
    expect(texts['LYRIC LINE']).toBe('Howdy, world');
    csvText = 'time,name\n1,GO';
    const wait3 = Date.now() + 5; while (Date.now() < wait3) { /* again */ }
    frameAt(10.25);
    expect(logs.at(-1)).toBe('StruKture Lyrics: "Low Tide words.csv" is not StruKture\'s words CSV (no line, word, start_s, end_s columns)');
  });
});
