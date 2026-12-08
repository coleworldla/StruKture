/**
 * 0.24.0 — Z and PgUp / PgDn in KEYFRAMES (engine/kfView.ts). Z frames the selected keys (at least four beats and four
 * GRID divisions, padded 10 % on each side), else the loop, else the section under the playhead, else the whole song.
 * PgDn / PgUp go section to section on the bar lines the ruler draws (a section the analysis starts 30 ms early goes
 * to its bar line): paused, the PLAYHEAD moves there (the view pages when it is off screen); playing, or with a
 * timecode engine chasing, only the VIEW moves — a stray PageDown from a clicker never seeks the rig or breaks a chase.
 * Neither takes an undo step or marks the project unsaved: the view is never saved.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { kfFrameBeats, kfFrameSelection, kfJumpSection, sectionStarts } from './kfView';
import { E, setActiveSong, songDataFor, type KfPoint } from './state';
import type { Analysis, Section } from './analysis';
import { kfUi } from './drawKf';
import { clearHistory, undoDepth } from './notes';
import { now, pause, play, seekTo, useTransport } from './clock';
import { DEFAULT_ENGINES, tcChasing, useTimecode } from './timecode';
import { useProject } from './projectStore';
import { applyTempoMap, songBarCounter, tempoGridLines, type TempoRange } from './tempoMap';
import { barBeatOf, formatBarBeat } from './songTime';
import { useSettings } from '@/settings/settings';
import { setKfPrefs } from '@/persist/prefs';
import { logEntries } from '@/log/log';

const sec = (name: string, start: number, end: number): Section => ({ name, start, end, e: 0.5, color: '#fff' });
/** 120 BPM, 30 s, 60 beats; a bar is 2 s. VERSE and CHORUS 2 start 30 ms before their bar lines (beats 16 and 32). */
function analysis(sections: Section[] = [sec('INTRO', 0, 7.97), sec('VERSE', 7.97, 15.97), sec('CHORUS 2', 15.97, 23.97), sec('OUTRO', 23.97, 30)]): Analysis {
  const f = new Float32Array(900).fill(0.5);
  return { dur: 30, sr: 44100, bpm: 120, beatDur: 0.5, totalBeats: 60, beats: [0], downbeats: [0],
    C: { full: f, low: f, bass: f, mid: f, high: f, pitch: f, energy: f, brightness: f, vocal: f, density: f },
    flux: f, wpk: f, pitchData: f, events: { KICK: [], SNARE: [], HAT: [] }, allEvents: [], bassNotes: [], sections } as Analysis;
}
const lastLogId = () => logEntries().at(-1)?.id ?? 0;
const logSince = (mark: number) => logEntries().filter((e) => e.id > mark);
const msgsSince = (mark: number) => logSince(mark).map((e) => e.msg);
const dim = () => E.kfTracks[0];

function load(A: Analysis = analysis()) {
  songDataFor('kf-frame-jump').analysis = A;
  setActiveSong('kf-frame-jump');
  E.kfZoom = 1; E.kfOff = 0; E.kfScrollY = 0; E.kfSolo = null;     // (the song's saved view comes back on a re-activation)
}

beforeEach(() => {
  clearHistory();
  load();
  E.kfTracks = [{ id: 'dim', name: 'Dimmer', addr: '/dim', color: '#ff4d8f', smooth: false, keys: [[6, 0.2, 'linear'], [12, 0.8, 'linear'], [18, 0.4, 'linear'], [30, 0.6, 'linear']] as KfPoint[] }];
  songDataFor('kf-frame-jump').kfTracks = E.kfTracks;
  E.paramGroups = [];
  kfUi.multi = new Set(); kfUi.keySel = null;
  setKfPrefs({ kfGrid: '1/2', kfFollow: false });
  useTransport.setState({ playing: false, dur: 30, loopA: null, loopB: null, loopOn: false });
  seekTo(0);
  useProject.setState({ dirty: false });
});
afterEach(() => {
  pause();
  useTimecode.setState({ engines: DEFAULT_ENGINES() });
  useSettings.setState((s) => ({ set: { ...s.set, tcAutoPlay: false } }));
});

describe('sectionStarts: the section edges Z and PgUp / PgDn use', () => {
  it('each start sits on the bar line nearest it — a start 30 ms early goes to its downbeat — with its name and bar', () => {
    expect(sectionStarts(E.A!)).toEqual([
      { beat: 0, name: 'INTRO', bar: 1 },
      { beat: 16, name: 'VERSE', bar: 5 },
      { beat: 32, name: 'CHORUS 2', bar: 9 },
      { beat: 48, name: 'OUTRO', bar: 13 },
    ]);
  });

  it('sorted; two starts on one bar line are one edge, named after the later (the earlier is a sliver); an unnamed section reads "section"', () => {
    const A = analysis([sec('B', 16.02, 20), sec('', 3.98, 8), sec('A', 15.97, 16.02)]);
    expect(sectionStarts(A)).toEqual([{ beat: 8, name: 'section', bar: 3 }, { beat: 32, name: 'B', bar: 9 }]);
  });
});

describe('Z frames the selection, else the loop, else the section at the playhead, else the whole song', () => {
  it('three keys: their span padded 10 % on each side', () => {
    kfUi.multi = new Set(dim().keys.slice(0, 3));                        // beats 6, 12, 18
    const mark = lastLogId();
    const line = kfFrameSelection();
    expect(E.kfZoom).toBeCloseTo(60 / 14.4, 9);                          // 12 beats + 2 × 1.2
    expect(E.kfOff).toBeCloseTo(12 - 7.2, 9);
    expect(line).toBe('view · framed 3 keys · bars 2–5');
    expect(msgsSince(mark)).toEqual([line]);
  });

  it('one key: at least four beats, the key in the middle; a BAR grid frames four bars', () => {
    kfUi.keySel = { trId: 'dim', i: 3, key: dim().keys[3] };             // beat 30
    expect(kfFrameSelection()).toBe('view · framed 1 key · bar 8');
    expect(60 / E.kfZoom).toBeCloseTo(4.8, 9);
    expect(E.kfOff + 60 / E.kfZoom / 2).toBeCloseTo(30, 9);
    setKfPrefs({ kfGrid: '4' });
    kfFrameSelection();
    expect(60 / E.kfZoom).toBeCloseTo(16 * 1.2, 9);
    expect(E.kfOff).toBeCloseTo(30 - 9.6, 9);
  });

  it('no selection, a loop set: the loop', () => {
    useTransport.setState({ loopA: 4, loopB: 8 });                       // beats 8 … 16
    expect(kfFrameSelection()).toBe('view · framed the loop');
    expect(E.kfZoom).toBeCloseTo(60 / 9.6, 9);
    expect(E.kfOff).toBeCloseTo(12 - 4.8, 9);
  });

  it('no selection, no loop: the section under the playhead, bar line to bar line', () => {
    seekTo(20);                                                           // beat 40, in CHORUS 2 (32 … 48)
    expect(kfFrameSelection()).toBe('view · framed CHORUS 2 (bars 9–12)');
    expect(E.kfZoom).toBeCloseTo(60 / 19.2, 9);
    expect(E.kfOff).toBeCloseTo(40 - 9.6, 9);
    seekTo(29);                                                           // the last section runs to the song's end
    expect(kfFrameSelection()).toBe('view · framed OUTRO (bars 13–15)');
  });

  it('nothing to frame (no section in the song): the whole song', () => {
    load(analysis([]));
    E.kfZoom = 6; E.kfOff = 20;
    expect(kfFrameSelection()).toBe('view · the whole song');
    expect(E.kfZoom).toBe(1);
    expect(E.kfOff).toBe(0);
  });

  it('a view change only: no undo step, no unsaved mark, the keys untouched', () => {
    const before = JSON.stringify(E.kfTracks);
    kfUi.multi = new Set(dim().keys);
    kfFrameSelection();
    kfFrameBeats(40, 44);
    expect(undoDepth()).toBe(0);
    expect(useProject.getState().dirty).toBe(false);
    expect(JSON.stringify(E.kfTracks)).toBe(before);
  });

  it('a 200k-key selection frames without overflowing the call stack', () => {
    // (keys read their bar at their 1/1000-beat key, as BAR.BEAT does: the last, 57.99971, is 58.000 — bar 15)
    const keys = Array.from({ length: 200_000 }, (_, i) => [i * 0.00029, 0.5] as KfPoint);
    dim().keys = keys;
    kfUi.multi = new Set(keys);
    expect(kfFrameSelection()).toBe('view · framed 200000 keys · bars 1–15');   // beats 0 … 57.99971
    expect(E.kfZoom).toBe(1);                                                    // the whole song and then some: FIT
  });
});

describe('PgDn / PgUp paused: the playhead goes to the next / previous section', () => {
  it('PgDn seeks to the next section\'s bar line (the start 30 ms early goes to its downbeat) and pages the view to it', () => {
    E.kfZoom = 8;                                                         // 7.5 beats in view, 0 … 7.5
    const mark = lastLogId();
    expect(kfJumpSection(1)).toBe(true);
    expect(now()).toBeCloseTo(8, 9);                                      // beat 16, not the section's own 7.97 s
    expect(E.kfOff).toBeCloseTo(16 - 0.75, 9);                            // the playhead 10 % in
    expect(msgsSince(mark)).toContain('playhead › VERSE · bar 5');
  });

  it('a playhead exactly on a section start goes to the following one; PgUp from inside a section goes to its start', () => {
    seekTo(8);                                                            // beat 16, on VERSE
    kfJumpSection(1);
    expect(now()).toBeCloseTo(16, 9);                                     // CHORUS 2 (beat 32)
    kfJumpSection(-1);
    expect(now()).toBeCloseTo(8, 9);                                      // back to VERSE (from ON CHORUS 2's start)
    seekTo(10);                                                           // beat 20, inside VERSE
    kfJumpSection(-1);
    expect(now()).toBeCloseTo(8, 9);
    kfJumpSection(-1);
    expect(now()).toBe(0);                                                // INTRO
  });

  it('a target already in view leaves the view where it is', () => {
    E.kfZoom = 1;
    kfJumpSection(1);
    expect(now()).toBeCloseTo(8, 9);
    expect(E.kfOff).toBe(0);
  });

  it('past the last section: nothing moves and the log says why', () => {
    seekTo(25);                                                           // beat 50, in OUTRO
    const mark = lastLogId();
    expect(kfJumpSection(1)).toBe(false);
    expect(now()).toBe(25);
    expect(msgsSince(mark)).toEqual(['no section after this']);
    seekTo(0);
    expect(kfJumpSection(-1)).toBe(false);
    expect(msgsSince(mark)).toContain('no section before this');
  });

  it('a song with no section: the song\'s start is the one edge', () => {
    load(analysis([]));
    seekTo(12);
    expect(kfJumpSection(-1)).toBe(true);
    expect(now()).toBe(0);
    expect(kfJumpSection(1)).toBe(false);
  });

  it('no undo step and no unsaved mark', () => {
    E.kfZoom = 8;
    kfJumpSection(1); kfJumpSection(1); kfJumpSection(-1);
    expect(undoDepth()).toBe(0);
    expect(useProject.getState().dirty).toBe(false);
  });
});

describe('PgDn / PgUp playing or chasing timecode: only the view moves', () => {
  it('playing: kfOff pages to the next section, the playhead plays on (no seek — no stop / play in the log)', () => {
    seekTo(1);
    play();
    E.kfZoom = 8; E.kfOff = 0;                                            // the view's 10 % mark at beat 0.75
    const mark = lastLogId();
    expect(kfJumpSection(1)).toBe(true);
    expect(E.kfOff).toBeCloseTo(16 - 0.75, 9);
    expect(logSince(mark).filter((e) => e.src === 'transport')).toEqual([]);
    expect(now()).toBeLessThan(2);
    expect(msgsSince(mark)).toContain('view › VERSE · bar 5 (the playhead plays on)');
    kfJumpSection(1);
    expect(E.kfOff).toBeCloseTo(32 - 0.75, 9);                            // the next one from the view, not from the playhead
    kfJumpSection(-1);
    expect(E.kfOff).toBeCloseTo(16 - 0.75, 9);
  });

  it('playing with the view at the song\'s end (or showing the whole song): no jump, and the log says why', () => {
    play();
    E.kfZoom = 8; E.kfOff = 52.5;                                         // the last page
    const mark = lastLogId();
    expect(kfJumpSection(1)).toBe(false);
    expect(E.kfOff).toBe(52.5);
    expect(msgsSince(mark)).toContain('no section after this');
    E.kfZoom = 1; E.kfOff = 0;
    expect(kfJumpSection(1)).toBe(false);
    expect(msgsSince(mark).at(-1)).toMatch(/^the whole song is in view/);
  });

  it('paused with a timecode engine chasing: the view only — the playhead stays and no seek is made', () => {
    useTimecode.setState({ engines: [{ on: true, src: 'LTC (audio in)', rate: '25', follow: true }, ...DEFAULT_ENGINES().slice(1)] });
    expect(tcChasing()).toBe(true);
    seekTo(1);
    const rev = useTransport.getState().posRev;
    E.kfZoom = 8; E.kfOff = 0;
    expect(kfJumpSection(1)).toBe(true);
    expect(now()).toBe(1);
    expect(useTransport.getState().posRev).toBe(rev);
    expect(E.kfOff).toBeCloseTo(15.25, 9);
  });
});

describe('tcChasing: an engine chases incoming timecode (tcChaseLine\'s condition)', () => {
  it('none by default; an input engine with FOLLOW, or any switched-on input engine under Auto-play; never the Generator', () => {
    expect(tcChasing()).toBe(false);
    useTimecode.setState({ engines: [{ on: true, src: 'Generator', rate: '25', follow: true }, ...DEFAULT_ENGINES().slice(1)] });
    expect(tcChasing()).toBe(false);
    useTimecode.setState({ engines: [{ on: true, src: 'MTC (MIDI device)', rate: '25', follow: false }, ...DEFAULT_ENGINES().slice(1)] });
    expect(tcChasing()).toBe(false);
    useSettings.setState((s) => ({ set: { ...s.set, tcAutoPlay: true } }));
    expect(tcChasing()).toBe(true);
    useSettings.setState((s) => ({ set: { ...s.set, tcAutoPlay: false } }));
    useTimecode.setState({ engines: [{ on: false, src: 'LTC (audio in)', rate: '25', follow: true }, ...DEFAULT_ENGINES().slice(1)] });
    expect(tcChasing()).toBe(false);
  });
});

describe('Z names the bar a key reads as BAR.BEAT, also on a marker downbeat off the 1/1000 grid', () => {
  /** A song of `dur` seconds on `map`; no sections. */
  function mapped(dur: number, map: TempoRange[]): Analysis {
    const A = analysis([]);
    const f = new Float32Array(Math.ceil(dur * 30)).fill(0.5);
    Object.assign(A, { dur, totalBeats: dur * 2, C: { full: f, low: f, bass: f, mid: f, high: f, pitch: f, energy: f, brightness: f, vocal: f, density: f }, flux: f, wpk: f, pitchData: f });
    applyTempoMap(A, map);
    return A;
  }
  // 128 BPM then 100 BPM from 10 s: the marker's Beat 1 is drawn at 21.3333 (the ruler's bar 7) and keyed at 21.333 —
  // rounded DOWN, just before the range it starts; 120 then 100 BPM from 12.3456 s: drawn at 24.6912, keyed at 24.691
  const cases: [string, number, TempoRange[], number][] = [
    ['OFF_128', 60, [{ start: 0, bpm: 128, anchor: 0 }, { start: 10, bpm: 100, anchor: 10 }], 7],
    ['OFF_3456', 30, [{ start: 0, bpm: 120, anchor: 0 }, { start: 12.3456, bpm: 100, anchor: 12.3456 }], 8],
  ];
  for (const [name, dur, map, bar] of cases) {
    it(`${name}: Z on the key keyed onto the marker's downbeat logs bar ${bar}, as the ruler and the BAR.BEAT readout read it`, () => {
      const A = mapped(dur, map);
      load(A);
      const marker = tempoGridLines(A, 0, A.totalBeats, 1).find((l) => l.downbeat && Math.abs(l.beat * 1000 - Math.round(l.beat * 1000)) > 1e-6)!;
      const keyBeat = Math.round(marker.beat * 1000) / 1000;
      expect(keyBeat).toBeLessThan(marker.beat);                           // (the key sits just before the range it starts)
      expect(songBarCounter(A)(marker.beat)).toBe(bar);                    // the ruler
      expect(formatBarBeat(A, keyBeat)).toBe(`${bar}.1.000`);             // the TIME readout
      E.kfTracks = [{ id: 'dim', name: 'Dimmer', addr: '/dim', color: '#f00', smooth: false, keys: [[keyBeat, 0.5, 'linear'], [keyBeat + 8, 0.2, 'linear']] as KfPoint[] }];
      songDataFor('kf-frame-jump').kfTracks = E.kfTracks;
      kfUi.keySel = { trId: 'dim', i: 0, key: dim().keys[0] };
      expect(kfFrameSelection()).toBe(`view · framed 1 key · bar ${bar}`);
      // both keys: the first reads the marker's bar, the last its own
      kfUi.keySel = null;
      kfUi.multi = new Set(dim().keys);
      expect(kfFrameSelection()).toBe(`view · framed 2 keys · bars ${bar}–${barBeatOf(A, keyBeat + 8).bar}`);
    });
  }
});

describe('Z and PgUp / PgDn under a held pointer gesture: the view stays', () => {
  afterEach(() => { kfUi.drag = null; kfUi.marquee = null; kfUi.stroke = null; kfUi.bend = null; kfUi.boxDrag = null; });
  const HELD = 'view stays while the pointer holds a gesture';
  const hold: [string, () => void][] = [
    ['a DRAW stroke', () => { kfUi.stroke = { trId: 'dim' }; }],
    ['a marquee', () => { kfUi.marquee = { x0: 0, y0: 0, x1: 10, y1: 10 }; }],
    ['a key drag', () => { kfUi.drag = {} as unknown as typeof kfUi.drag; }],
    ['a bend', () => { kfUi.bend = { key: dim().keys[0] }; }],
    ['a box stretch', () => { kfUi.boxDrag = 'r'; }],
  ];
  for (const [what, set] of hold) {
    it(`${what}: Z frames nothing, PgDn moves neither the playhead nor the view — each says why`, () => {
      kfUi.multi = new Set(dim().keys);
      E.kfZoom = 6; E.kfOff = 3;
      set();
      const mark = lastLogId();
      expect(kfFrameSelection()).toBe(HELD);
      expect(kfJumpSection(1)).toBe(false);
      expect(E.kfZoom).toBe(6);
      expect(E.kfOff).toBe(3);
      expect(now()).toBe(0);
      expect(msgsSince(mark)).toEqual([HELD, HELD]);
    });
  }
});
