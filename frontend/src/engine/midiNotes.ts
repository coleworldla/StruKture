/**
 * The song's MIDI → SIGNAL NOTES, and SIGNAL NOTES → KEYFRAMES lanes.
 *
 * The song's MIDI is what the MIDI panel shows and Extract MIDI writes: the analysis's bass notes and its KICK / SNARE /
 * HAT hits, on the same beats and with the same note lengths as the .mid (a drum hit ends at its length or 0.25 s,
 * whichever is shorter). Each becomes a note on its own `MIDI·` lane, every one of them the same plain linear ramp —
 * from 0 at note-on straight up to the note's velocity at note-off — so no note carries a shape of its own. A re-run replaces the notes it made before; notes placed by hand stay.
 *
 * A SIGNAL NOTES lane → a KEYFRAMES lane: keys that play exactly what the lane sends — 0 between notes, each note's
 * curve times its velocity while it lasts, a cut at each edge. The KEYFRAMES lane remembers the notes lane it came from,
 * so sending that lane again replaces its keys instead of adding another lane.
 */
import { secondsToBeat, type TempoRange } from './tempoMap';
import { snCurveVal } from './curveMath';
import { traceKeys } from './kfGen/util';
import { fitDur } from './lanesToNotes';
import { snLegal, pushUndo, bumpNotes, newNoteId } from './notes';
import { bumpKeyframes, newTrackId } from './keyframes';
import { E, setNotes, type KfPoint, type KfTrack, type SigNote, type SnLane } from './state';
import { refuseLocked } from './kfGroups';
import type { Analysis } from './analysis';
import { log } from '@/log/log';

export const MIDI_LANE_PREFIX = 'MIDI·';
/** Every generated note's curve: one linear segment, a ramp from 0 to the note's velocity (as CURVE LAB draws "linear"). */
export const LINEAR_NOTE_CURVE = 'linear';
export const linearNoteKf = (): KfPoint[] => [[0, 0, 'linear'], [1, 1]];

/** The MIDI streams in the order their lanes are made, with the MIDI panel's colours. */
const STREAMS = [
  { key: 'KICK', color: '#ff5c33' },
  { key: 'SNARE', color: '#ffc94d' },
  { key: 'HAT', color: '#7dd8ff' },
  { key: 'BASS', color: '#ff8a3d' },
] as const;
type Stream = (typeof STREAMS)[number]['key'];
const NN = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const noteName = (midi: number) => NN[((Math.round(midi) % 12) + 12) % 12] + (Math.floor(Math.round(midi) / 12) - 1);
const r3 = (x: number) => Math.round(x * 1000) / 1000;
const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));

export interface MidiTiming { beatDur: number; tempoMap?: TempoRange[]; totalBeats: number }
type MidiSource = Pick<Analysis, 'bassNotes' | 'events'> & MidiTiming;

export interface MidiToNotesResult {
  notes: SigNote[];
  /** the lane list after the conversion (new lanes appended) */
  lanes: SnLane[];
  made: number;
  skipped: number;
  lanesAdded: number;
  perLane: Record<string, number>;
}

/**
 * The song's MIDI as notes (pure: `existing` is not mutated). Every note is `linear` with the linear ramp's points, its
 * velocity the MIDI velocity / 127 (a drum hit's analysed strength, as the .mid writes it). Notes never overlap on a
 * lane: a note shortens to end before the next one, and one whose legal slot is more than its length away is skipped.
 */
export function midiToNotes(A: MidiSource, existing: { notes: SigNote[]; lanes: SnLane[] }, newId: () => string = newNoteId): MidiToNotesResult {
  const tb = A.totalBeats;
  const lanes: SnLane[] = existing.lanes.map((l) => ({ ...l }));
  let notes: SigNote[] = existing.notes.map((n) => ({ ...n }));
  const perLane: Record<string, number> = {};
  let made = 0, skipped = 0, lanesAdded = 0;
  const beat = (sec: number) => secondsToBeat(A, Math.max(0, sec));

  for (const { key, color } of STREAMS) {
    // what the .mid holds for this stream: start / end in song seconds and a 1–127 velocity
    const src: { t0: number; t1: number; vel: number; label: string }[] = key === 'BASS'
      ? A.bassNotes.map((n) => ({ t0: n.t, t1: n.t + n.dur, vel: clamp(Math.round(n.vel), 1, 127), label: noteName(n.midi) }))
      : A.events[key as Exclude<Stream, 'BASS'>].map((e, i) => ({ t0: e.t, t1: e.t + Math.min(e.dur, 0.25), vel: clamp(Math.round(e.intensity * 127), 1, 127), label: `${key} ${i + 1}` }));
    if (!src.length) continue;
    const title = `${MIDI_LANE_PREFIX}${key}`;
    let idx = lanes.findIndex((l) => l.name.toLowerCase() === title.toLowerCase());
    if (idx < 0) { lanes.push({ name: title, color }); idx = lanes.length - 1; lanesAdded++; }
    // the notes this made before on the lane go; hand-placed notes (no auto flag) stay
    notes = notes.filter((n) => !(n.lane === idx && n.auto));
    const laneNotes = notes.filter((n) => n.lane === idx);
    const sorted = [...src].sort((a, b) => a.t0 - b.t0);
    const starts = sorted.map((s) => beat(s.t0));
    let count = 0;
    sorted.forEach((s, i) => {
      const want = starts[i];
      if (want < 0 || want >= tb) { skipped++; return; }
      const full = Math.max(1 / 64, beat(s.t1) - want);
      const dur = Math.min(fitDur(full, i + 1 < starts.length ? starts[i + 1] - want : Infinity), Math.max(1 / 64, tb - want));
      const start = snLegal(idx, '', want, dur, laneNotes, tb);
      if (Math.abs(start - want) > dur) { skipped++; return; }
      const nn: SigNote = { id: newId(), lane: idx, start: r3(start), dur: r3(dur), label: s.label, velocity: Math.round((s.vel / 127) * 100) / 100, curve: LINEAR_NOTE_CURVE, kf: linearNoteKf(), auto: true };
      notes.push(nn); laneNotes.push(nn); made++; count++;
    });
    perLane[title] = count;
  }
  return { notes, lanes, made, skipped, lanesAdded, perLane };
}

/** ♪ MIDI → NOTES on the active song: one undo step, one LOG line. */
export function songMidiToNotes(): MidiToNotesResult | null {
  const A = E.A;
  if (!A) { log('warn', 'notes', 'MIDI → NOTES: the song has no analysis yet — its MIDI comes from the analysis'); return null; }
  if (!A.bassNotes.length && !A.events.KICK.length && !A.events.SNARE.length && !A.events.HAT.length) { log('warn', 'notes', 'MIDI → NOTES: the analysis found no bass notes or drum hits in this song'); return null; }
  pushUndo({ label: 'MIDI → NOTES' });
  const res = midiToNotes(A, { notes: E.notes, lanes: E.lanes });
  E.lanes.push(...res.lanes.slice(E.lanes.length));
  setNotes(res.notes);
  bumpNotes();
  const lanesTxt = Object.entries(res.perLane).map(([k, n]) => `${k} ${n}`).join(' · ');
  log('info', 'notes', `MIDI → NOTES: ${res.made} notes on ${Object.keys(res.perLane).length} MIDI· lanes (${res.lanesAdded} new), each a linear curve at its MIDI velocity${res.skipped ? ` · ${res.skipped} skipped (past the song's end, or a hand note in the way)` : ''}`, lanesTxt);
  return res;
}

/**
 * The keys that play a lane's notes (pure). Between notes the value is 0, as the lane sends it; each note's curve —
 * its drawn points, or its preset traced into keys — is scaled by its velocity and laid over the note's beats, with a
 * cut at each edge (two keys on one beat). Two notes that touch cut straight from one to the other.
 */
export function notesToKeys(notes: readonly SigNote[], totalBeats: number): KfPoint[] {
  const keys: KfPoint[] = [];
  // a key on the beat and value of the one before it says nothing more: it takes that key's place (and its mode)
  const put = (k: KfPoint) => {
    const last = keys[keys.length - 1];
    if (last && Math.abs(last[0] - k[0]) < 1e-6 && Math.abs(last[1] - k[1]) < 1e-6) keys[keys.length - 1] = k; else keys.push(k);
  };
  const sorted = [...notes].filter((n) => n.dur > 0).sort((a, b) => a.start - b.start);
  let lastEnd = -1;
  for (const n of sorted) {
    const s = clamp(n.start, 0, totalBeats), e = clamp(n.start + n.dur, 0, totalBeats);
    if (!(e > s) || s < lastEnd - 1e-6) continue;
    const shape: KfPoint[] = n.kf && n.kf.length > 1
      ? n.kf.map((p) => [p[0], p[1], p[2] ?? 'linear'] as KfPoint)
      : traceKeys((u) => snCurveVal(n.curve, u, null), 0, 1, 1 / 64, 0.004);
    const pts = shape.map(([u, v, m], i) => [r3(s + clamp(u, 0, 1) * (e - s)), r3(clamp(v, 0, 1) * n.velocity), i < shape.length - 1 ? (m ?? 'linear') : 'linear'] as KfPoint);
    // touching the note before: its closing 0 goes, so the two cut straight from one to the other
    if (Math.abs(s - lastEnd) < 1e-6) keys.pop();
    // otherwise the gap holds 0 up to the note, which opens with a cut
    else put([r3(s), 0, 'linear']);
    for (const p of pts) put(p);
    // and closes with a cut back to 0
    put([r3(e), 0, 'linear']);
    lastEnd = e;
  }
  return keys;
}

/**
 * SIGNAL NOTES lanes → KEYFRAMES lanes on the active song, one undo step: a lane made from that notes lane before
 * (`fromNotes`) gets its keys replaced; otherwise a new lane named like the notes lane (made unique) is added.
 */
export function notesLanesToKeyframes(laneIdxs: number[]): { made: number; replaced: number; lanes: KfTrack[] } | null {
  const A = E.A;
  if (!A) { log('warn', 'notes', 'NOTES → KEYFRAMES: the song has no analysis yet'); return null; }
  const wanted = [...new Set(laneIdxs)].filter((i) => E.lanes[i] && E.notes.some((n) => n.lane === i));
  if (!wanted.length) { log('warn', 'notes', 'NOTES → KEYFRAMES: no notes on that lane in this song'); return null; }
  // a lane it would replace that sits in a LOCKED KEYFRAMES group [0.49.0]: nothing is sent (the LOG names it)
  const again = wanted.map((i) => E.kfTracks.find((t) => t.fromNotes === E.lanes[i].name)).filter((t): t is KfTrack => !!t);
  if (refuseLocked(again, 'NOTES → KEYFRAMES')) return null;
  pushUndo({ label: 'NOTES → KEYFRAMES' });
  const tb = A.totalBeats;
  const taken = new Set(E.kfTracks.map((t) => t.name.trim().toLowerCase()));
  let made = 0, replaced = 0;
  const lanes: KfTrack[] = [];
  const lines: string[] = [];
  for (const i of wanted) {
    const lane = E.lanes[i];
    const keys = notesToKeys(E.notes.filter((n) => n.lane === i), tb);
    const count = E.notes.filter((n) => n.lane === i).length;
    let tr = E.kfTracks.find((t) => t.fromNotes === lane.name);
    if (tr) { tr.keys = keys; replaced++; }
    else {
      let name = lane.name, seq = 2;
      while (taken.has(name.trim().toLowerCase())) name = `${lane.name} ${seq++}`;
      taken.add(name.trim().toLowerCase());
      tr = { id: newTrackId(), name, addr: '', color: lane.color, smooth: false, keys, fromNotes: lane.name };
      E.kfTracks.push(tr);
      made++;
    }
    lanes.push(tr);
    lines.push(`${lane.name} → ${tr.name} (${count} note${count === 1 ? '' : 's'}, ${keys.length} keys)`);
  }
  bumpKeyframes();
  bumpNotes();
  log('info', 'notes', `NOTES → KEYFRAMES: ${wanted.length} lane${wanted.length === 1 ? '' : 's'} — ${made} new KEYFRAMES lane${made === 1 ? '' : 's'}${replaced ? `, ${replaced} updated` : ''}`, lines.join(' · '));
  return { made, replaced, lanes };
}
