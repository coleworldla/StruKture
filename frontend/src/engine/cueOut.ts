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
 * cueCaller.ts stays free of this module: it calls a hook, set here when the app starts.
 */
import { useSettings, type Settings } from '@/settings/settings';
import { isNative } from '@/bridge/juce';
import { sendOscBatch } from './oscSend';
import { noteOutgoing } from './oscOutgoing';
import { setCueGoHook } from './cueCaller';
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

/** A cue was called GO: send it. */
export function sendCueOut(c: Cue, n: number): void {
  const packets = cueOutPackets(c, n, useSettings.getState().set);
  if (!packets.length) return;
  noteOutgoing(packets, 'transport');                      // OSC COMMANDS › OUTGOING shows it
  if (sender) { sender(packets); return; }
  if (isNative()) sendOscBatch(packets);
}

/** App start: CUE CALLER's GO calls sendCueOut. Returns the stop. */
export function startCueOut(): () => void {
  setCueGoHook(sendCueOut);
  return () => setCueGoHook(null);
}
