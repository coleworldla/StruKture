/**
 * BEAT GATES [0.42.0] — the events that open a GATE of their own: the kicks, the sung words, a deck's hits and a NOTE·
 * lane's notes, sorted, with the level each opening carries; a lane's signature that a drag or a length edit changes and a
 * velocity ride does not; and an event's rank at a time.
 */
import { describe, expect, it } from 'vitest';
import { NO_EVENTS, deckHitEvents, eventIndexAt, kickEvents, laneEvents, laneSig, wordEvents } from './gateEvents';
import { waveHits } from './deckWave';
import { applyTempoMap } from './tempoMap';
import type { SigNote } from './state';
import type { DeckVisual } from './deckVisual';
import { gateAnalysis } from '@/test/gateTestKit';

const note = (id: string, start: number, dur: number, velocity = 0.8, lane = 0): SigNote => ({ id, lane, start, dur, label: '', velocity, curve: 'flat' });

describe('the lists', () => {
  it('AN·KICK: the kicks by time, each carrying its intensity — the same list while the kicks are the same', () => {
    const A = gateAnalysis(30);
    A.events.KICK = [{ t: 3, dur: 0.1, intensity: 0.4, curve: [] }, { t: 1, dur: 0.1, intensity: 0.7, curve: [] }];
    const k = kickEvents(A);
    expect([...k.at]).toEqual([1, 3]);
    expect([k.level(0), k.level(1)]).toEqual([0.7, 0.4]);
    expect(k.end).toBeNull();
    expect(kickEvents(A)).toBe(k);
    A.events.KICK = [...A.events.KICK];
    expect(kickEvents(A).key).not.toBe(k.key);
  });

  it('LYRIC·WORD: each sung word at its start, level 1 — a new list when the words change', () => {
    const words = [{ s: 2.5 }, { s: 1.0 }, { s: 4 }];
    const w = wordEvents(words);
    expect([...w.at]).toEqual([1, 2.5, 4]);
    expect(w.level(2)).toBe(1);
    expect(wordEvents(words)).toBe(w);
    words.push({ s: 6 });
    expect(wordEvents(words).key).not.toBe(w.key);
  });

  it('DECK·HIT: the hits waveHits finds, each with its weight', () => {
    const n = 300, low = new Float32Array(n);
    for (const at of [50, 150, 250]) for (let i = at; i < at + 10; i++) low[i] = 0.9;
    const v = { key: 'h', source: 'player', style: '3band', perSecond: 100, n, height: low, low, mid: low, high: low, beats: [], bars: [], durationSec: 3 } as unknown as DeckVisual;
    const list = deckHitEvents(v);
    const hits = waveHits(v);
    expect(hits.length).toBe(3);
    expect([...list.at]).toEqual(hits.map((h) => h.t));
    expect(list.level(1)).toBeCloseTo(hits[1].w, 6);
    expect(deckHitEvents(v)).toBe(list);
  });

  it('a NOTE· lane: its notes by start (ties by id), each ending where it is drawn — the tempo map\'s seconds', () => {
    const A = gateAnalysis(30);                                   // 120 BPM, no map: a beat is 0.5 s
    const notes = [note('b', 4, 1, 0.5), note('a', 4, 2, 0.9), note('x', 2, 0.5, 0.3, 1), note('c', 1, 1, 0.6)];
    const l = laneEvents(A, notes, 0);
    expect([...l.at]).toEqual([0.5, 2, 2]);
    expect([...l.end!]).toEqual([1, 3, 2.5]);                     // c 1–2 beats, a 4–6, b 4–5
    expect([l.level(0), l.level(1), l.level(2)]).toEqual([0.6, 0.9, 0.5]);
    applyTempoMap(A, [{ start: 0, bpm: 60, anchor: 0 }]);
    const m = laneEvents(A, notes, 0);
    expect(m.key).not.toBe(l.key);
    expect([...m.at]).toEqual([1, 4, 4]);
  });
});

describe('a lane\'s signature (rebuilt on an edit, never on a velocity ride)', () => {
  it('changes on a push, a splice, a drag in place and a length edit; not on a velocity edit', () => {
    const notes = [note('a', 1, 1), note('b', 3, 1)];
    const sig = () => laneSig(notes, 0);
    const s0 = sig();
    notes[1].velocity = 0.2;
    expect(sig()).toBe(s0);
    notes.push(note('c', 5, 1));
    const s1 = sig();
    expect(s1).not.toBe(s0);
    notes[2].start = 5.25;                                        // dragged in place
    const s2 = sig();
    expect(s2).not.toBe(s1);
    notes[2].dur = 2;
    const s3 = sig();
    expect(s3).not.toBe(s2);
    notes.splice(0, 1);
    expect(sig()).not.toBe(s3);
    expect(laneSig(notes, 1)).toBe(laneSig([], 1));               // another lane's notes do not count
  });

  it('the level reads the velocity live; the list keeps its key through a ride and an undo that brings back equal notes', () => {
    const A = gateAnalysis(30);
    const notes = [note('a', 1, 1, 0.5)];
    const l = laneEvents(A, notes, 0);
    notes[0].velocity = 0.95;
    expect(laneEvents(A, notes, 0)).toBe(l);
    expect(l.level(0)).toBe(0.95);
    const restored = notes.map((n) => ({ ...n, velocity: 0.4 }));   // an undo: new objects, same ids, starts and lengths
    const r = laneEvents(A, restored, 0);
    expect(r.key).toBe(l.key);
    expect(r.level(0)).toBe(0.4);
  });
});

describe('eventIndexAt', () => {
  it('the 1-based rank of the last event at or before the time, an event exactly at it included; 0 before the first', () => {
    const w = wordEvents([{ s: 1 }, { s: 2 }, { s: 2 }, { s: 3 }]);
    expect(eventIndexAt(w, 0.5)).toBe(0);
    expect(eventIndexAt(w, 1)).toBe(1);
    expect(eventIndexAt(w, 1.9999)).toBe(1);
    expect(eventIndexAt(w, 2)).toBe(3);
    expect(eventIndexAt(w, 3)).toBe(4);
    expect(eventIndexAt(w, 99)).toBe(4);
    expect(eventIndexAt(NO_EVENTS, 5)).toBe(0);
  });
});
