/**
 * MIDI NOTE routes [0.42.0] — a MIDI route addressed `MIDI NOTE 36 · ch 10` plays one note per GATE opening: note-on as
 * it opens (velocity from the value), note-off as it closes (D6). This module keeps the sounding notes — who owns each
 * (`gate:<routeId>` an opening, `ovr:<routeId>` an OVERRIDE) and the port object it went to — so every note-off goes where
 * its note-on went, a note-off always comes before the same note starts again, and stop, PANIC, BLACKOUT, an output change
 * or a page unload can let go of everything. Notes go only to Settings › MIDI › Output device by its exact name: never to
 * the first port while that is None (R9 for notes; MIDI CC keeps its first-port fallback). The address grammar is
 * routeGate.ts's (one rule for routing, the engine and here).
 *
 * The port notePort hands out is a held port (BACKUP [0.43.0], backupGate.heldMidiPort): on a STANDBY computer it sends
 * nothing but the note-offs of notes it really sounded, and never throws — so noteOn keeps its record as the LIVE
 * computer does, and a note's off goes out on time after a takeover.
 */
import { initMidi, midiAccessReady, midiOutputExact, midiStarted } from './midi';
import { useSettings } from '@/settings/settings';
import { clearLogOnce, logOnce } from '@/log/log';
import { formatMidiNoteAddr, isMidiNoteAddr, parseMidiNoteAddr, type MidiNoteAddr } from './routeGate';
import { heldMidiPort } from './backupGate';
import type { Mapping } from './routing';

export { isMidiNoteAddr, parseMidiNoteAddr, type MidiNoteAddr };

export interface MidiSendPort { readonly name: string; send(data: number[]): void }
export const NOTE_DEFAULT_CH1 = 10;                                 // DEFAULT_MIDI_CHANS KICK (midi.ts)
export const NOTE_DEFAULT_NOTE = 36;                                // DRUM_NOTES KICK (midiFile.ts)

/** `MIDI NOTE ${note} · ch ${ch1}` */
export function midiNoteAddr(note: number, ch1: number): string {
  return formatMidiNoteAddr(note, ch1);
}

/** next note no other MIDI NOTE route uses on channel ch0, from `from` up to 127, then 0 up; all taken → from */
export function nextFreeNote(others: readonly Pick<Mapping, 'kind' | 'addr'>[], ch0: number, from = NOTE_DEFAULT_NOTE): number {
  const start = Math.max(0, Math.min(127, Math.round(from)));
  const used = new Set<number>();
  for (const o of others) {
    if (o.kind !== 'MIDI') continue;
    const p = parseMidiNoteAddr(o.addr);
    if (p && p.ch === ch0) used.add(p.note);
  }
  for (let k = 0; k < 128; k++) { const n = (start + k) % 128; if (!used.has(n)) return n; }
  return start;
}

const NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
/** 60 = C3: 36 → 'C1', 37 → 'C#1' */
export function noteName(n: number): string {
  return `${NAMES[((n % 12) + 12) % 12]}${Math.floor(n / 12) - 2}`;
}

/** value → velocity: ≤ 0 or not finite → 0 (no note); else clamp(round(v·127), 1, 127) (N6) */
export function noteVelocity(v: number): number {
  if (!Number.isFinite(v) || v <= 0) return 0;
  return Math.max(1, Math.min(127, Math.round(v * 127)));
}

// ---------- the output ----------

let testPort: MidiSendPort | null | undefined;
/** the wrapper per Web MIDI port object: the same port gives the same MidiSendPort (close-where-opened compares objects) */
const wrappers = new WeakMap<object, MidiSendPort>();

/**
 * Settings › MIDI › Output device by EXACT name. null for None / '' / not connected / Web MIDI not started (it starts it).
 * Never the first port. A LOG line once while None or a name not connected (not while MIDI is still opening).
 */
export function notePort(): MidiSendPort | null {
  if (testPort !== undefined) return testPort;
  const name = useSettings.getState().set.midiOut;
  if (!name || name === 'None') {
    logOnce('warn', 'midi', 'note-no-output', 'MIDI NOTE routes send nothing: Settings › MIDI › Output device is None — notes never go to a port you did not choose');
    return null;
  }
  if (!midiStarted()) { initMidi(); return null; }
  if (!midiAccessReady()) return null;
  const p = midiOutputExact(name);
  if (!p || typeof p.send !== 'function') {
    logOnce('warn', 'midi', 'note-no-output', `MIDI NOTE routes send nothing: "${name}" is not connected`);
    return null;
  }
  clearLogOnce('note-no-output');
  let w = wrappers.get(p);
  if (!w) {
    const send = p.send.bind(p);
    w = heldMidiPort({ name: p.name || name, send: (d: number[]) => send(d) });
    wrappers.set(p, w);
  }
  return w;
}

/**
 * Web MIDI opened ahead of the first note (gateRuntime, every frame while a MIDI NOTE route plays): the GATE opening that
 * would have started it is never the one lost. Nothing while the Output device is None.
 */
export function openNoteOutput(): void {
  if (testPort !== undefined || midiStarted()) return;
  const name = useSettings.getState().set.midiOut;
  if (name && name !== 'None') initMidi();
}

// ---------- the sounding notes ----------

export interface SoundingNote { owner: string; port: MidiSendPort; ch: number; note: number }
const sounding = new Map<string, SoundingNote>();
const keyOf = (port: MidiSendPort, ch: number, note: number) => `${port.name}|${ch}|${note}`;

function sendOff(n: SoundingNote): void {
  try { n.port.send([0x80 | n.ch, n.note, 0]); } catch { /* the device is gone: the note went with it */ }
}

/**
 * velocity 0 → nothing sent, false. A key (port name|ch|note) already sounding (any owner): its note-off first, then the
 * note-on; the new caller owns it. Bytes [0x90|ch, note, vel]. A send that throws drops the record.
 */
export function noteOn(owner: string, port: MidiSendPort, ch: number, note: number, velocity: number): boolean {
  if (!(velocity > 0)) return false;
  const key = keyOf(port, ch, note);
  const cur = sounding.get(key);
  if (cur) { sounding.delete(key); sendOff(cur); }
  try { port.send([0x90 | ch, note, Math.max(1, Math.min(127, Math.round(velocity)))]); } catch { return false; }
  sounding.set(key, { owner, port, ch, note });
  return true;
}

/** only the owner's note: [0x80|ch, note, 0] to the port object the note-on went to; else nothing (false) */
export function noteOff(owner: string, port: MidiSendPort, ch: number, note: number): boolean {
  let key = keyOf(port, ch, note);
  let cur = sounding.get(key);
  if (!cur || cur.owner !== owner) {
    // the output changed since: the owner's note on that channel and note, wherever it went
    key = '';
    for (const [k, n] of sounding) if (n.owner === owner && n.ch === ch && n.note === note) { key = k; cur = n; break; }
    if (!key) return false;
  }
  sounding.delete(key);
  sendOff(cur!);
  return true;
}

/** every sounding note the filter picks, off to where it went; how many */
export function notesOffWhere(filter: (n: SoundingNote) => boolean): number {
  let n = 0;
  for (const [k, s] of [...sounding]) {
    if (!filter(s)) continue;
    sounding.delete(k);
    sendOff(s);
    n++;
  }
  return n;
}

/** every sounding note off; cc123 → then [0xB0|ch, 123, 0] on the 16 channels of each port that had one */
export function allNotesOff(opts: { cc123: boolean }): number {
  const ports = new Set<MidiSendPort>();
  for (const s of sounding.values()) ports.add(s.port);
  const n = notesOffWhere(() => true);
  if (opts.cc123) for (const p of ports) for (let ch = 0; ch < 16; ch++) { try { p.send([0xb0 | ch, 123, 0]); } catch { /* gone */ } }
  return n;
}

export function soundingNotes(): SoundingNote[] {
  return [...sounding.values()];
}

/** undefined = the real lookup */
export function setNotePortForTest(p: MidiSendPort | null | undefined): void {
  testPort = p;
}
export function resetNotesForTest(): void {
  sounding.clear();
  testPort = undefined;
}
