/**
 * CUE OUT [0.59.0] — a cue sends when it is called. The moment CUE CALLER calls a cue GO (the playhead ran into it while
 * the song plays; never a seek past it, never a skipped cue), one OSC message goes to every enabled destination of
 * Settings › OSC & NETWORK:
 *
 *   /strukture/cue/<type>  <number in the song: int>  <name: string>
 *
 * The address is a setting; `{dept}` is the cue's type (lighting, pyro, a show's own x-co2 …) and `{n}` its number in
 * the song. Off until switched on. A STANDBY computer sends nothing (oscSend holds it, as every OSC).
 *
 * MIDI [0.64.0], a switch of its own: the same GO plays one short note, one note a cue TYPE (cueMidi.ts), out of Settings
 * › MIDI › Output device — so a lighting desk fires the next cue of that type's sequence. The port is notePort's, held on
 * a STANDBY as a MIDI NOTE route's is; BLACKOUT holds neither, as neither carries a level: a cue is called or it is not.
 *
 * cueCaller.ts stays free of this module: it calls a hook, set here when the app starts.
 */
import { useSettings, type Settings } from '@/settings/settings';
import { isNative } from '@/bridge/juce';
import { sendOscBatch } from './oscSend';
import { noteOutgoing } from './oscOutgoing';
import { setCueGoHook } from './cueCaller';
import { cueMidiCh, cueNoteOf } from './cueMidi';
import { deptNameOf } from './cueTypes';
import { noteOff, noteOn, notePort, openNoteOutput } from './noteOut';
import { clearLogOnce, logOnce } from '@/log/log';
import type { Cue } from './state';
import type { OutPacket } from './transportOut';

export const CUE_OUT_ADDRESS = '/strukture/cue/{dept}';

/** The address a cue goes out on: the template with its type and number in; an unusable one falls back to the default's. */
export function cueOutAddress(template: string | undefined, c: Pick<Cue, 'dept'>, n: number): string {
  const fill = (t: string) => t.replace(/\{dept\}/g, c.dept.toLowerCase().replace(/[^a-z0-9_-]+/g, '_') || 'general').replace(/\{n\}/g, String(n));
  const a = fill((template ?? '').trim());
  return /^\/[^\s#*,?[\]{}]+$/.test(a) ? a : fill(CUE_OUT_ADDRESS);
}

/** One packet a destination that is switched on and has a host and a port: the cue's number in the song, then its name. */
export function cueOutPackets(c: Pick<Cue, 'dept' | 'name'>, n: number, S: Pick<Settings, 'cueOutOn' | 'cueOutAddr' | 'dests'>): OutPacket[] {
  if (!S.cueOutOn) return [];
  const address = cueOutAddress(S.cueOutAddr, c, n);
  const out: OutPacket[] = [];
  for (const d of S.dests || []) {
    const port = Number(d.port);
    if (!d.on || !d.host.trim() || !Number.isInteger(port) || port < 1 || port > 65535) continue;
    out.push({ host: d.host.trim(), port, address, args: [{ i: n }, c.name] });
  }
  return out;
}

type Sender = (packets: OutPacket[]) => void;
let sender: Sender | null = null;
/** Tests inject a sender; the app uses the native OSC batch. */
export function setCueOutSender(fn: Sender | null): void { sender = fn; }

/** How long a cue's note sounds: a desk fires on the note-on, the note-off only has to follow [0.64.0]. */
export const CUE_NOTE_MS = 100;
let notesPlayed = 0;

/**
 * The cue's note on, and off CUE_NOTE_MS later by a timer of its own — not the song's clock, so a stop or a song switch
 * in between leaves nothing sounding. Each note has its own owner: the same type called again inside that time is a second
 * press the first one's timer does not cut, and a PANIC in between leaves the timer nothing to end.
 */
function sendCueNote(c: Pick<Cue, 'dept'>): void {
  const S = useSettings.getState().set;
  if (!S.cueMidiOn) return;
  const note = cueNoteOf(c.dept, S);
  const key = `cue-note ${c.dept}`;
  if (note === null) {
    logOnce('warn', 'midi', key, `CUE OUT plays no MIDI note for ${deptNameOf(c.dept)}: its note is past 127, or the show has no such cue type — Settings › OSC & NETWORK › CUE OUT lists which type plays which note`);
    return;
  }
  clearLogOnce(key);
  const port = notePort('CUE OUT\'s MIDI notes');
  if (!port) return;
  const ch = cueMidiCh(S.cueMidiCh) - 1, owner = `cue:${++notesPlayed}`;
  if (noteOn(owner, port, ch, note, 127)) setTimeout(() => { noteOff(owner, port, ch, note); }, CUE_NOTE_MS);
}

/** A cue was called GO: send it. */
export function sendCueOut(c: Cue, n: number): void {
  sendCueNote(c);
  const packets = cueOutPackets(c, n, useSettings.getState().set);
  if (!packets.length) return;
  noteOutgoing(packets, 'transport');                      // OSC COMMANDS › OUTGOING shows it
  if (sender) { sender(packets); return; }
  if (isNative()) sendOscBatch(packets);
}

/**
 * App start: CUE CALLER's GO calls sendCueOut. While its MIDI notes are on, Web MIDI is opened ahead of the first one: the
 * cue that would have started it is never the one lost. Returns the stop.
 */
export function startCueOut(): () => void {
  setCueGoHook(sendCueOut);
  const open = () => { if (useSettings.getState().set.cueMidiOn) openNoteOutput(); };
  open();
  const off = useSettings.subscribe(open);
  return () => { off(); setCueGoHook(null); };
}
