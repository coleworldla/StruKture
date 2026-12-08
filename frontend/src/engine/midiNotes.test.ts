import { beforeEach, describe, expect, it } from 'vitest';
import { linearNoteKf, midiToNotes, notesLanesToKeyframes, notesToKeys, songMidiToNotes } from './midiNotes';
import { allSongData, E, setActiveSong, songDataFor, type SigNote, type SnLane } from './state';
import { snCurveVal } from './curveMath';
import { sampleKeys } from './parameterEvaluation';
import { clearHistory, undo } from './notes';
import type { Analysis, AnEvent, BassNote } from './analysis';

// 120 BPM: a beat is half a second
const hit = (t: number, intensity: number, dur = 0.12): AnEvent => ({ t, dur, intensity, curve: [] });
const bass = (t: number, midi: number, vel: number, dur = 0.45): BassNote => ({ t, midi, vel, dur, conf: 1 });
function analysis(over: Partial<Analysis> = {}): Analysis {
  return {
    dur: 30, bpm: 120, beatDur: 0.5, totalBeats: 60, tempoMap: [{ start: 0, bpm: 120 }], beats: [], downbeats: [], sections: [],
    events: { KICK: [hit(1, 0.9), hit(2, 0.5)], SNARE: [hit(1.5, 1, 0.4)], HAT: [] }, bassNotes: [bass(1, 40, 127), bass(1.5, 43, 64)],
    ...over,
  } as unknown as Analysis;
}
const lanesOf = (r: { lanes: SnLane[] }) => r.lanes.map((l) => l.name);
let seq = 0;
const id = () => `n${seq++}`;

describe('the song’s MIDI → SIGNAL NOTES', () => {
  it('one MIDI· lane per stream, every note the same linear ramp up to its MIDI velocity, on the .mid’s beats and lengths', () => {
    const r = midiToNotes(analysis(), { notes: [], lanes: [{ name: 'Drums', color: '#fff' }] }, id);
    expect(lanesOf(r)).toEqual(['Drums', 'MIDI·KICK', 'MIDI·SNARE', 'MIDI·BASS']);
    expect([r.made, r.lanesAdded, r.skipped]).toEqual([5, 3, 0]);
    for (const n of r.notes) {
      expect(n.curve).toBe('linear');
      expect(n.kf).toEqual(linearNoteKf());
      expect(n.auto).toBe(true);
    }
    // the ramp: 0 at note-on, halfway at the middle, the full velocity at note-off
    const one = r.notes[0];
    expect([0, 0.5, 1].map((u) => snCurveVal(one.curve, u, one))).toEqual([0, 0.5, 1]);
    const kick = r.notes.filter((n) => n.lane === 1);
    // KICK at 1 s and 2 s = beats 2 and 4; a hit is held for its length (0.12 s = 0.24 beat), velocity round(0.9·127)/127
    expect(kick.map((n) => [n.start, n.dur, n.velocity])).toEqual([[2, 0.24, 0.9], [4, 0.24, 0.5]]);
    // a drum note ends at 0.25 s at the most, as Extract MIDI writes it
    expect(r.notes.find((n) => n.lane === 2)!.dur).toBe(0.5);
    // bass: named by pitch, velocity / 127
    expect(r.notes.filter((n) => n.lane === 3).map((n) => [n.label, n.start, n.velocity])).toEqual([['E2', 2, 1], ['G2', 3, 0.5]]);
  });

  it('a re-run replaces what it made and keeps notes placed by hand; dense hits shorten instead of overlapping', () => {
    const first = midiToNotes(analysis(), { notes: [], lanes: [] }, id);
    const kickLane = first.lanes.findIndex((l) => l.name === 'MIDI·KICK');
    const hand: SigNote = { id: 'hand', lane: kickLane, start: 20, dur: 1, label: 'mine', velocity: 1, curve: 'pluck' };
    const again = midiToNotes(analysis(), { notes: [...first.notes, hand], lanes: first.lanes }, id);
    expect(again.lanesAdded).toBe(0);
    expect(again.notes.filter((n) => n.lane === kickLane).map((n) => n.start)).toEqual([20, 2, 4]);
    // hi-hats 0.05 s apart: each ends before the next
    const dense = midiToNotes(analysis({ events: { KICK: [], SNARE: [], HAT: [hit(1, 1), hit(1.1, 1), hit(1.2, 1)] }, bassNotes: [] } as Partial<Analysis>), { notes: [], lanes: [] }, id);
    const hats = dense.notes.sort((a, b) => a.start - b.start);
    for (let i = 1; i < hats.length; i++) expect(hats[i - 1].start + hats[i - 1].dur).toBeLessThanOrEqual(hats[i].start + 1e-9);
  });

  it('CURVE LAB’s linear tile is a straight line now, not the sine hump an unknown name falls back to', () => {
    expect(snCurveVal('linear', 0.25)).toBeCloseTo(0.25 * 0.92, 6);
    expect(snCurveVal('linear', 0.75)).toBeCloseTo(0.75 * 0.92, 6);
  });
});

describe('SIGNAL NOTES → KEYFRAMES keys', () => {
  const note = (start: number, dur: number, velocity: number, curve = 'linear', kf: SigNote['kf'] = linearNoteKf()): SigNote => ({ id: id(), lane: 0, start, dur, label: '', velocity, curve, ...(kf ? { kf } : {}) });
  /** what the lane sends at a beat: the note there's curve × velocity, 0 outside (routing's sn: value, linear in beats) */
  const sends = (notes: SigNote[], b: number) => { const n = notes.find((x) => b >= x.start && b < x.start + x.dur); return n ? snCurveVal(n.curve, (b - n.start) / n.dur, n) * n.velocity : 0; };

  const flat = (s: number, d: number, v: number) => note(s, d, v, 'gate', [[0, 1, 'linear'], [1, 1]]);

  it('a MIDI note’s linear ramp is three keys: 0 at note-on, its velocity at note-off, a cut back to 0', () => {
    expect(notesToKeys([note(2, 1, 0.8), note(5, 0.5, 0.4)], 60)).toEqual([[2, 0, 'linear'], [3, 0.8, 'linear'], [3, 0, 'linear'], [5, 0, 'linear'], [5.5, 0.4, 'linear'], [5.5, 0, 'linear']]);
  });

  it('a flat note is a gate: a cut up to its velocity, held, a cut back to 0', () => {
    expect(notesToKeys([flat(2, 1, 0.8)], 60)).toEqual([[2, 0, 'linear'], [2, 0.8, 'linear'], [3, 0.8, 'linear'], [3, 0, 'linear']]);
  });

  it('touching notes cut straight from one to the next — never more than two keys on a beat', () => {
    expect(notesToKeys([flat(2, 1, 0.8), flat(3, 1, 0.3)], 60)).toEqual([[2, 0, 'linear'], [2, 0.8, 'linear'], [3, 0.8, 'linear'], [3, 0.3, 'linear'], [4, 0.3, 'linear'], [4, 0, 'linear']]);
    // ramps that touch: the first ends at its velocity, the second starts again from 0 — one cut on the beat
    expect(notesToKeys([note(2, 1, 0.8), note(3, 1, 0.3)], 60)).toEqual([[2, 0, 'linear'], [3, 0.8, 'linear'], [3, 0, 'linear'], [4, 0.3, 'linear'], [4, 0, 'linear']]);
  });

  it('plays what the lane sends — drawn points, presets and curves that start or end at 0 alike', () => {
    const notes = [note(1, 2, 1, 'ramp', undefined), note(4, 1, 0.6, 'pluck', undefined), note(6, 2, 0.9, 'custom', [[0, 0, 'smooth'], [0.5, 1, 'linear'], [1, 0.2]]), note(9, 1, 0.5)];
    const keys = notesToKeys(notes, 60);
    const perBeat = new Map<number, number>();
    for (const k of keys) perBeat.set(k[0], (perBeat.get(k[0]) ?? 0) + 1);
    expect(Math.max(...perBeat.values())).toBeLessThanOrEqual(2);
    for (let b = 0; b < 11; b += 0.05) {
      // (a hair inside the edges: on an edge the cut's two keys are both right)
      if (notes.some((n) => Math.abs(b - n.start) < 1e-6 || Math.abs(b - n.start - n.dur) < 1e-6)) continue;
      expect(Math.abs(sampleKeys(keys, b, false) - sends(notes, b))).toBeLessThan(0.01);
    }
  });
});

describe('NOTES → KEYFRAMES on the song', () => {
  beforeEach(() => {
    clearHistory(); allSongData().clear();
    const d = songDataFor('mn');
    d.analysis = analysis(); d.kfTracks = []; d.paramGroups = []; d.notes = [];
    setActiveSong('mn');
    E.lanes.length = 0; E.lanes.push({ name: 'Drums', color: '#fff' });
  });

  it('♪ MIDI → NOTES, then a lane → a KEYFRAMES lane that remembers it: sending again replaces its keys — each one undo step', () => {
    expect(songMidiToNotes()!.made).toBe(5);
    const kick = E.lanes.findIndex((l) => l.name === 'MIDI·KICK');
    const r = notesLanesToKeyframes([kick])!;
    expect([r.made, r.replaced]).toEqual([1, 0]);
    const lane = E.kfTracks.find((t) => t.fromNotes === 'MIDI·KICK')!;
    expect([lane.name, lane.smooth, lane.keys.length]).toEqual(['MIDI·KICK', false, 6]);
    // a moved note, sent again: the same lane, new keys
    E.notes.find((n) => n.lane === kick)!.start = 10;
    expect(notesLanesToKeyframes([kick])!.replaced).toBe(1);
    expect(E.kfTracks.filter((t) => t.fromNotes === 'MIDI·KICK')).toHaveLength(1);
    expect(lane.keys[0][0]).toBe(4);
    expect(undo()).toBe(true);
    expect(E.kfTracks.find((t) => t.fromNotes === 'MIDI·KICK')!.keys[0][0]).toBe(2);
    expect(undo()).toBe(true);
    expect(E.kfTracks.some((t) => t.fromNotes)).toBe(false);
    expect(undo()).toBe(true);
    expect(E.lanes.map((l) => l.name)).toEqual(['Drums']);
    expect(E.notes).toEqual([]);
  });

  it('a KEYFRAMES lane already named like the notes lane is left alone: the new lane gets its own name', () => {
    songMidiToNotes();
    E.kfTracks.push({ id: 'mine', name: 'MIDI·BASS', addr: '', color: '#fff', smooth: true, keys: [[0, 0.5]] });
    notesLanesToKeyframes([E.lanes.findIndex((l) => l.name === 'MIDI·BASS')]);
    expect(E.kfTracks.map((t) => t.name)).toEqual(['MIDI·BASS', 'MIDI·BASS 2']);
    expect(E.kfTracks[0].keys).toEqual([[0, 0.5]]);
  });
});
