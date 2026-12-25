import { beforeEach, describe, expect, it } from 'vitest';
import { allWords, lyricPulse, lyricsAvailability, lyricsCsv, lyricsCsvName, lyricsLinesCsv, lyricsVisualizerFiles, lyricsTimed, normalizeTranscript, wordIndexAt, loopPeriod } from './lyrics';
import { wordKeys, DEFAULT_DRUMS } from './generator';
import { sampleKeys } from './keyframes';
import { routeSources, routeVal } from './routing';
import { setActiveSong, songDataFor } from './state';
import { useApp } from '@/store/app';

const transcript = {
  language: 'en', languageProbability: 0.97, engine: 'faster-whisper', engineVersion: '1.1.0', createdAt: '2026-09-05T00:00:00Z',
  model: { path: 'C:/x/models/faster-whisper-base', sha256: 'a'.repeat(64) }, source: { stem: 'vocals', path: 'C:/x/vocals.wav', sha256: 'b'.repeat(64) },
  segments: [
    // worker rows (startSec / endSec / text / confidence) — one raw faster-whisper word (start / end / word / probability) mixed in
    { startSec: 10, endSec: 12.5, text: "Something's got a hold on me", words: [{ text: " Something's", startSec: 10, endSec: 10.6, confidence: 0.9 }, { text: ' got', startSec: 10.6, endSec: 10.8, confidence: 0.8 }, { text: ' a', startSec: 10.8, endSec: 10.9 }, { word: ' hold', start: 10.9, end: 11.3, probability: 0.4 }, { text: ' on', startSec: 11.3, endSec: 11.5 }, { text: ' me', startSec: 11.5, endSec: 12.4 }] },
    { startSec: 12.4, endSec: 13, text: '', words: [] },                                    // empty → dropped
    { startSec: 13, endSec: 14, text: 'lately', words: [{ text: 'lately', startSec: 12.5, endSec: 13.8 }] },   // starts before the cursor → clamped
  ],
};

describe('lyrics', () => {
  it('normalises segments into monotonic lines of words and finds the sung word', () => {
    const l = normalizeTranscript(transcript);
    expect(l.lines).toHaveLength(2);
    expect(l.lines[0].words.map((w) => w.w)).toEqual(["Something's", 'got', 'a', 'hold', 'on', 'me']);
    expect(l.lines[1].words[0].s).toBeGreaterThanOrEqual(11.5);        // never earlier than the previous word
    expect(l.lang).toBe('en');
    expect(l.engine).toBe('faster-whisper 1.1.0');
    expect(l.model).toBe('faster-whisper-base');
    expect(allWords(l)).toHaveLength(7);
    expect(wordIndexAt(l, 10.7)).toBe(1);                              // "got"
    expect(wordIndexAt(l, 12.45)).toBe(-1);                            // gap between "me" and "lately"
    expect(wordIndexAt(l, 5)).toBe(-1);
    expect(lyricsTimed(l)).toBe(true);
    expect(lyricsTimed({ ...l, lines: l.lines.map((ln) => ({ ...ln, words: ln.words.map((w) => ({ ...w, s: 0, e: 0 })) })) })).toBe(false);   // the 0.6.0 zero-timing bug
    expect(lyricPulse(10.0, l)).toBe(1);                               // onset of the first word
    expect(lyricPulse(10.15, l)).toBeCloseTo(0.5);
    expect(lyricPulse(10.5, l)).toBe(0);
  });

  it('exports CSV per word (seconds, timecode, confidence, line) and per line', () => {
    const l = normalizeTranscript(transcript);
    const csv = lyricsCsv(l, '30', '01:00:00:00');
    const rows = csv.split('\n');
    // [0.47.0] the 0.37 columns first, the visualizer's after them; numbers bare
    expect(rows[0]).toBe('line,word_index,word,start_s,end_s,duration_s,start_tc,end_tc,confidence,estimated,line_text,number,start_frame,end_frame,words_in_line,line_start_s,line_end_s,line_so_far');
    expect(rows[1]).toMatch(/^1,1,Something's,10\.000,10\.600,0\.600,01:00:10:00,01:00:10:18,0\.90,0,Something's got a hold on me,1,300,318,6,10\.000,\d+\.\d{3},Something's$/);
    expect(rows[4].split(',').at(-1)).toBe("Something's got a hold");      // line_so_far: the line up to "hold"
    expect(rows[7].split(',').slice(0, 3)).toEqual(['2', '1', 'lately']);
    expect(rows[7].split(',')[11]).toBe('7');                               // number runs through the song
    expect(rows).toHaveLength(8);
    const lines = lyricsLinesCsv(l, '30', '00:00:00:00').split('\n');
    expect(lines[0]).toBe('line,start_s,end_s,start_tc,end_tc,text,duration_s,start_frame,end_frame,words,gap_after_s,next_text');
    expect(lines).toHaveLength(3);
    expect(lines[1].split(',').slice(-3)).toEqual(['6', expect.stringMatching(/^\d+\.\d{3}$/), 'lately']);
    expect(lines[2]).toMatch(/,lately,[\d.]+,\d+,\d+,1,,$/);                // the last line: no gap, no next line
  });

  it('hands Notch its reader and ready scene with the song’s own words CSV, TouchDesigner its reader and ready project', () => {
    const [notch, scene, td, toe] = lyricsVisualizerFiles('Low Tide 26 6.1');
    expect(notch.name).toBe('StruKture Lyrics.js');
    expect(notch.text).toMatch(/^var LYRICS_CSV = "Low Tide 26 6\.1 words\.csv";/m);
    expect(notch.text).toContain('function Update() { STKLyrics.update(); }');
    expect(scene.name).toBe('StruKture Lyrics Scene.js');
    expect(scene.text).toMatch(/^var LYRICS_CSV = "Low Tide 26 6\.1 words\.csv";/m);
    expect(scene.text).toContain('{ type: "3D::Text", name: "LYRIC LINE"');
    expect(scene.text!.match(/^function (Init|Update)\(/gm)).toEqual(['function Init(', 'function Update(']);   // the scene's, not the reader's
    expect(scene.text).toContain('Drag "Low Tide 26 6.1 words.csv" and this file into the Resources panel');
    expect(scene.text).toContain('add a Javascript Node (Scripting > Javascript Node) and set its Javascript File to this script');
    expect(td.name).toBe('strukture_lyrics.py');
    expect(td.text).toContain('def onCook(scriptOp):');
    expect(toe.name).toBe('Lyric Visualizer.toe');                     // [0.47.2] plain: TouchDesigner numbers its saves
    expect(toe.once).toBe(true);
    expect(Array.from(toe.bytes!.slice(0, 4))).toEqual([0x31, 0x30, 0, 0]);   // TouchDesigner's "10\0\0" container
    expect(toe.bytes!.length).toBeGreaterThan(3000);
    expect(lyricsCsvName('Low Tide 26 6.1', 'lines')).toBe('Low Tide 26 6.1 lines.csv');
    // [0.47.3] the song's length, for the warning when the composition is shorter than the lyrics
    expect(notch.text).toMatch(/^var SONG_LENGTH_S = 0;/m);
    const [withLength, sceneWithLength] = lyricsVisualizerFiles('Low Tide 26 6.1', 262.15385487528346);
    expect(withLength.text).toMatch(/^var SONG_LENGTH_S = 262\.154;/m);
    expect(sceneWithLength.text).toMatch(/^var SONG_LENGTH_S = 262\.154;/m);
    expect(sceneWithLength.text).toContain('// 2. Make the composition as long as the song (at least 04:23:00): select its Root, Edit > Node/Composition Settings');
    expect(sceneWithLength.text).toContain('function __stkRoot(layer)');
  });

  it('quotes CSV text only when it holds a comma, a quote, a line break or edge spaces, and reads back cell for cell', () => {
    const word = (w: string, s: number) => ({ w, s, e: s + 0.4 });
    const l = normalizeTranscript(transcript);
    l.lines = [
      { s: 1, e: 2.2, text: 'Say "hi", now', words: [word('Say', 1), word('"hi",', 1.4), word('now', 1.8)] },
      { s: 3, e: 3.4, text: ' edge ', words: [word('edge', 3)] },
    ];
    const csv = lyricsCsv(l, '25');
    expect(csv.split('\n')[1]).toContain(',"Say ""hi"", now",');
    expect(csv.split('\n')[2]).toContain(',"""hi"",",');                     // the word itself, quotes doubled
    expect(csv.split('\n')[4]).toContain(',,0," edge ",4,');                  // no confidence, not estimated, edge spaces kept
    // an RFC 4180 reader gets every row as wide as the header
    const parse = (text: string): string[][] => {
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
    };
    const t = parse(csv);
    expect(t.every((r) => r.length === t[0].length)).toBe(true);
    expect(t[2][2]).toBe('"hi",');
    expect(t[3][17]).toBe('Say "hi", now');
    const lt = parse(lyricsLinesCsv(l, '25'));
    expect(lt.every((r) => r.length === lt[0].length)).toBe(true);
    expect(lt[1][11]).toBe(' edge ');
    expect(lt[1][10]).toBe('0.800');                                         // gap after line 1
  });

  it('feeds the generator and routing once a song carries lyrics', () => {
    useApp.setState({ songs: [], activeSong: 0 });
    const i = useApp.getState().addSong({ name: 'L', dur: 20, bpm: 120, nEv: 0, source: '' });
    const song = useApp.getState().songs[i];
    const d = songDataFor(song.id);
    d.lyrics = normalizeTranscript(transcript);
    setActiveSong(song.id);
    expect(routeSources().some((s) => s.v === 'lyric:word')).toBe(true);
    expect(routeVal('lyric:word', 10.0, 300)).toBe(1);                 // word pulse needs no analysis
    // envelope per word: beatDur 0.5 → "got" at 10.6 s = beat 21.2 → peak there, released a beat later
    const keys = wordKeys(d.lyrics, { ...DEFAULT_DRUMS(), hold: 0, release: 1, byIntensity: false }, { from: 0, to: 40 }, 0.5);
    expect(sampleKeys(keys, 21.2, false)).toBeCloseTo(1, 1);
    expect(sampleKeys(keys, 5, false)).toBe(0);
    expect(lyricsAvailability(song, d).ok).toBe(false);                // no vocal stem in the test song
    expect(lyricsAvailability(song, d).reason).toMatch(/Create stems/);
  });
});

beforeEach(() => { /* each test seeds its own song */ });

describe('fast travel and quick mapping', () => {
  it('selects word ranges, jumps word by word, and maps a range to a cue, a note, keys and the generator range', async () => {
    const { rangeToCue, rangeToGenerator, rangeToKeys, rangeToNote, selectedRange, selectWord, setSelection, editWord } = await import('./lyrics');
    const { useGenerator } = await import('./generator');
    const { seekTo, useTransport } = await import('./clock');
    const { E } = await import('./state');
    useApp.setState({ songs: [], activeSong: 0 });
    const i = useApp.getState().addSong({ name: 'PAPER MOONS REMIX (Official Video)', dur: 20, bpm: 120, nEv: 0, source: '' });
    const song = useApp.getState().songs[i];
    const d = songDataFor(song.id);
    d.lyrics = normalizeTranscript(transcript);
    const n = 600;
    const flat = new Float32Array(n).fill(0.5);
    d.analysis = { dur: 20, sr: 44100, C: { full: flat, low: flat, bass: flat, mid: flat, high: flat, pitch: flat, energy: flat, brightness: flat, vocal: flat, density: flat }, pitchData: new Float32Array(0), wpk: new Float32Array(0), flux: new Float32Array(n), bpm: 120, beatDur: 0.5, beats: [0], downbeats: [0], events: { KICK: [], SNARE: [], HAT: [] }, allEvents: [], sections: [], bassNotes: [], totalBeats: 40 } as never;
    d.kfTracks = [{ id: 'kt1', name: 'Beam', addr: '', color: '#fff', smooth: true, keys: [] }];
    setActiveSong(song.id);
    selectWord(1); selectWord(3, true);
    const r = selectedRange()!;
    expect(r.text).toBe('got a hold');
    expect([r.s, r.e]).toEqual([10.6, 11.3]);
    // jumps: from 10.7 the next word start is "hold" (10.9), the previous is "Something's" (10.0)
    const { jumpWord } = await import('./lyrics');
    expect(jumpWord(1, false, 10.7)).toBe(10.8);                     // "a" starts at 10.8
    expect(jumpWord(-1, false, 10.7)).toBe(10.0);
    expect(jumpWord(1, true, 10.7)).toBe(11.5); // one second before the next line (12.5)                      // next line
    expect(useTransport.getState().posRev).toBeGreaterThan(0);
    seekTo(0);
    rangeToCue(r, 'lighting');
    expect(E.cues[E.cues.length - 1]).toMatchObject({ name: 'got a hold', dept: 'lighting', t: 10.6 });
    rangeToNote(r, 0);
    const nn = E.notes[E.notes.length - 1];
    expect(nn.label).toBe('got a hold');
    expect(nn.start).toBeCloseTo(21.25, 2);                           // 10.6 s / 0.5 beats, quarter-beat grid
    expect(nn.dur).toBeGreaterThanOrEqual(1);
    const keys = rangeToKeys(r, d.kfTracks[0]);
    expect(keys).toBeGreaterThan(3);
    expect(d.kfTracks[0].keys.some((k) => k[1] > 0.9)).toBe(true);
    rangeToGenerator(r);
    expect(useGenerator.getState()).toMatchObject({ rangeMode: 'custom', custom: { from: 21, to: 23 } });
    await editWord(song.id, 3, 'hole');
    expect(allWords(songLyricsOf(song.id))[3].w).toBe('hole');
    expect(songLyricsOf(song.id).lines[0].text).toBe("Something's got a hole on me");
    await editWord(song.id, 3, '');
    expect(allWords(songLyricsOf(song.id))).toHaveLength(6);
    setSelection(null);
    expect(selectedRange()).toBeNull();
  });
});

function songLyricsOf(id: string) { return songDataFor(id).lyrics!; }

describe('decoding loops', () => {
  it('keeps two cycles of a looped hook at its real time and leaves real choruses alone', () => {
    expect(loopPeriod(Array(20).fill('na'))).toBe(1);
    expect(loopPeriod(Array.from({ length: 60 }, (_, k) => (k % 2 ? 'problem' : 'a')))).toBe(2);
    expect(loopPeriod('the quick brown fox jumps over the lazy dog again and again tonight my love'.split(' '))).toBe(0);
    expect(loopPeriod(Array(10).fill('na'))).toBe(0);                          // too short to call it a loop
    const words = Array.from({ length: 60 }, (_, k) => ({ text: k % 2 ? 'problem' : 'a', startSec: 100 + k * 0.5, endSec: 100.4 + k * 0.5, confidence: 0.9 }));
    const t = { schema: 'x', segments: [{ startSec: 100, endSec: 130, text: words.map((w) => w.text).join(' '), words, noSpeechProb: 0.1 }] } as never;
    const l = normalizeTranscript(t);
    expect(l.lines).toHaveLength(1);
    expect(l.lines[0].words.map((w) => w.w)).toEqual(['a', 'problem', 'a', 'problem']);
    expect(l.lines[0].e).toBeCloseTo(101.9, 2);
    expect(l.lines[0].text).toBe('a problem a problem');
  });

  it('keeps every repeat of a line several listeners agreed on [0.66.0]', () => {
    const words = Array.from({ length: 24 }, (_, k) => ({ text: 'na', startSec: 10 + k * 0.4, endSec: 10.3 + k * 0.4, confidence: 0.3 }));
    const seg = { startSec: 10, endSec: 20, text: words.map((w) => w.text).join(' '), words, noSpeechProb: 0 };
    expect(normalizeTranscript({ segments: [seg] } as never).lines).toHaveLength(0);      // one listener: a decoding loop
    expect(normalizeTranscript({ segments: [{ ...seg, agreed: true }] } as never).lines[0].words).toHaveLength(24);
  });
});

describe('hallucination judge and worker extras', () => {
  it('drops whisper fillers, prompt echoes, digit runs, captions and near-zero confidence but keeps unsure real lines', async () => {
    const { judgeSegment } = await import('./lyrics');
    const p = (...v: number[]) => v;
    expect(judgeSegment('Thank you.', p(0.6, 0.6), 0.9)[0]).toBe(false);
    expect(judgeSegment('Thank you for watching!', p(0.7, 0.7, 0.7, 0.7), 0)[0]).toBe(false);
    expect(judgeSegment('Subtitles by the Amara.org community', p(0.9, 0.9, 0.9, 0.9, 0.9), 0)[0]).toBe(false);
    expect(judgeSegment('Giant Love Parade v2', p(0.03, 0.03, 0.03, 0.03), 0)[0]).toBe(false);
    expect(judgeSegment('2A 3.30', p(0.7, 0.7, 0.8), 0.94)[0]).toBe(false);
    expect(judgeSegment('SIREN BLARES', p(0.48, 0.5), 0.33)[0]).toBe(false);
    expect(judgeSegment('[Music]', p(0.9), 0.1)[0]).toBe(false);
    expect(judgeSegment('Oh!', p(0.19), 0.85)[0]).toBe(false);
    expect(judgeSegment('For your unquiet love', p(0.7, 0.75, 0.7, 0.77), 0.76)[0]).toBe(true);
    // [0.66.0] a line in another script is a line (until then it counted as "no letters" and was dropped) …
    for (const line of ['Тихое море зовёт', 'ήσυχη θάλασσα απόψε', '静かな 海 が', '고요한 바다 위에', 'البحر هادئ الليلة']) expect(judgeSegment(line, p(0.9, 0.9, 0.9), 0)[0]).toBe(true);
    expect(judgeSegment('… — !', p(0.9, 0.9, 0.9), 0)[0]).toBe(false);
    // … and the subtitle credits of other languages are none
    for (const line of ["Sous-titrage ST' 501", 'Untertitelung des ZDF, 2020', 'Gracias por ver el video.', 'Продолжение следует...', 'ご視聴ありがとうございました']) expect(judgeSegment(line, p(0.95, 0.95, 0.95), 0)[0]).toBe(false);
    expect(judgeSegment('Got it right.', p(0.36, 0.36, 0.36), 0.44)[0]).toBe(true);
    expect(judgeSegment('I know you runnin, but you fuckin got it', p(...Array(9).fill(0.77)), 0.62)[0]).toBe(true);
    // a hint echo: mostly hint words at low confidence
    expect(judgeSegment('paper moons paper', p(0.4, 0.4, 0.4), 0.1, 'PAPER MOONS')[0]).toBe(false);
    expect(judgeSegment('paper moons paper', p(0.9, 0.9, 0.9), 0.1, 'PAPER MOONS')[0]).toBe(true);
    // no confidences at all (another engine): text rules only
    expect(judgeSegment('lately', [undefined], 0)[0]).toBe(true);
  });

  it('normalizes worker extras: filtered segments, vocal coverage, de-duplicated engine string', () => {
    const t = {
      ...transcript,
      engine: 'faster-whisper', engineVersion: 'faster-whisper 1.2.1',
      vocal: { durationSec: 100, activeSec: 25, keptSec: 30, regions: 3, peakDb: -12 },
      hint: 'PAPER MOONS',
      segments: [
        ...(transcript.segments || []),
        { startSec: 20, endSec: 21, text: 'Thank you for watching.', noSpeechProb: 0.8, words: [{ text: 'Thank', startSec: 20, endSec: 20.3, confidence: 0.5 }, { text: 'you', startSec: 20.3, endSec: 20.5, confidence: 0.5 }, { text: 'for', startSec: 20.5, endSec: 20.7, confidence: 0.5 }, { text: 'watching.', startSec: 20.7, endSec: 21, confidence: 0.5 }] },
        { startSec: 30, endSec: 31, text: 'PAPER MOONS', noSpeechProb: 0.0, words: [{ text: 'PAPER', startSec: 30, endSec: 30.5, confidence: 0.02 }, { text: 'MOONS', startSec: 30.5, endSec: 31, confidence: 0.03 }] },
      ],
    };
    const l = normalizeTranscript(t);
    expect(l.lines.length).toBe(2); // the two real lines survive, the filler and the echo do not
    expect(l.engine).toBe('faster-whisper 1.2.1');
    expect(l.vocal).toEqual({ coverage: 0.25, activeSec: 25, durationSec: 100 });
    const { lyricsSummary } = { lyricsSummary: (x: typeof l) => `${x.lines.length}` };
    expect(lyricsSummary(l)).toBe('2');
    expect(normalizeTranscript(t, { judge: false }).lines.length).toBe(4);
  });
});
