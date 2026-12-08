/**
 * Test-only: BEAT GATES and LIVE OVERRIDE [0.42.0] — what their tests share. The wire as a test sees it (the juce bridge's
 * OSC batches and Art-Net frames, a MIDI port's bytes, in one ordered log), an analysed song on the silent clock, routes,
 * a performance.now() the test steps, and the MIDI NOTE invariant: never two note-ons of one key without a note-off
 * between them.
 *
 * A test file mocks the bridge with this kit's invoke (vi.mock is hoisted, so the factory imports the kit itself):
 *
 *   vi.mock('@/bridge/juce', async (orig) => ({ ...(await orig<typeof import('@/bridge/juce')>()), isNative: () => true,
 *     invoke: (await import('@/test/gateTestKit')).fakeInvoke }));
 */
import { vi } from 'vitest';
import type { Analysis } from '@/engine/analysis';
import type { Mapping, OscPacket } from '@/engine/routing';
import type { MidiSendPort } from '@/engine/noteOut';
import { heldMidiPort, setPageHolds, type HeldPath } from '@/engine/backupGate';

export interface DmxPacket { host: string; port: number; universe: number; data: number[] }
export type WireEvent =
  | { kind: 'osc'; batch: OscPacket[] }
  | { kind: 'dmx'; frames: DmxPacket[] }
  | { kind: 'midi'; port: string; bytes: number[] };

/** everything that left, in order */
export const wire: { events: WireEvent[] } = { events: [] };
export function resetWire(): void {
  wire.events.length = 0;
}
export const oscBatches = (): OscPacket[][] => wire.events.flatMap((e) => (e.kind === 'osc' ? [e.batch] : []));
export const oscPackets = (): OscPacket[] => oscBatches().flat();
export const dmxFrames = (): DmxPacket[][] => wire.events.flatMap((e) => (e.kind === 'dmx' ? [e.frames] : []));
export const midiBytes = (port?: string): number[][] => wire.events.flatMap((e) => (e.kind === 'midi' && (!port || e.port === port) ? [e.bytes] : []));
/** a DMX channel's value in a frame (U1 · Ch 1 = universe 1, ch 1; the native side counts universes from 0) */
export const dmxChannel = (frames: DmxPacket[], universe: number, ch: number): number => frames.find((f) => f.universe === universe - 1)?.data[ch - 1] ?? 0;

/** the juce bridge's invoke: oscBatch and artnetDmx are recorded, every call answers ok */
export async function fakeInvoke(name: string, args: unknown[]): Promise<unknown> {
  if (name === 'oscBatch') wire.events.push({ kind: 'osc', batch: args[0] as OscPacket[] });
  if (name === 'artnetDmx') wire.events.push({ kind: 'dmx', frames: args[0] as DmxPacket[] });
  return { ok: true, sent: 1 };
}

/**
 * a MIDI output that records what it is sent (setNotePortForTest for notes; a midiOutput mock for CC). `held` (BACKUP
 * [0.43.0]): the port as notePort and ROUTING hand it on — through backupGate.heldMidiPort, so a page role applies to it.
 */
export function fakeMidiPort(name = 'Test MIDI Out', o: { held?: boolean } = {}): MidiSendPort & { sent: number[][] } {
  const sent: number[][] = [];
  const port = { name, sent, send: (d: number[]) => { sent.push([...d]); wire.events.push({ kind: 'midi', port: name, bytes: [...d] }); } };
  return o.held ? heldMidiPort(port) : port;
}

/**
 * BACKUP [0.43.0]: the page in a role, as the host's boot script and inbox set it (backupGate) — `standby` holds every
 * page path (OSC, DMX, MIDI, audio), `live` opens them with BACKUP on, `off` is a computer without BACKUP (the default:
 * call it to put a test back). `holds` sets single paths otherwise (a DMX tail: `{ dmx: false }`).
 */
export function pageRole(role: 'standby' | 'live' | 'off', holds: Partial<Record<HeldPath, boolean>> = {}): void {
  const held = role === 'standby';
  window.__STRUKTURE_BACKUP_BOOT__ = role === 'off' ? { enabled: false } : { enabled: true, holds: { osc: held, dmx: held, midi: held, audio: held } };
  setPageHolds({ osc: held, dmx: held, midi: held, audio: held, ...holds }, role, 0);
}

/** D6: no key (port, channel, note) gets a second note-on before its note-off. Returns the first offence, '' when none. */
export function noteInvariant(): string {
  const on = new Set<string>();
  for (const e of wire.events) {
    if (e.kind !== 'midi') continue;
    const [st, note, vel] = e.bytes, type = st & 0xf0, key = `${e.port}|${st & 0x0f}|${note}`;
    if (type === 0x90 && vel > 0) { if (on.has(key)) return `two note-ons of ${key} without a note-off`; on.add(key); }
    else if (type === 0x80 || (type === 0x90 && vel === 0)) on.delete(key);
  }
  return '';
}

/** A 120 BPM song with no BPM / BEAT GRID: the detected beats at a 0.137 s phase, a downbeat every 4, two sections. */
export function gateAnalysis(dur = 30): Analysis {
  const n = Math.round(dur * 30);
  const c = new Float32Array(n).fill(0.5);
  const beats = Array.from({ length: Math.floor((dur - 0.137) / 0.5) + 1 }, (_, i) => 0.137 + i * 0.5);
  return { dur, sr: 44100, bpm: 120, beatDur: 0.5, totalBeats: beats.length, beats, downbeats: beats.filter((_, i) => i % 4 === 0),
    C: { full: c, low: c, bass: c, mid: c, high: c, pitch: c, energy: c, brightness: c, vocal: c, density: c }, flux: c, wpk: c, pitchData: c,
    events: { KICK: [], SNARE: [], HAT: [] }, allEvents: [], sections: [{ start: 0, end: dur / 2, name: 'A', e: 0.5, color: '#fff' }, { start: dur / 2, end: dur, name: 'B', e: 0.5, color: '#fff' }], bassNotes: [] } as unknown as Analysis;
}

/** A route on, for every song: OSC AN·ENERGY to TouchDesigner at /g/<id> unless overridden. */
export function gateRoute(id: string, over: Partial<Mapping> = {}): Mapping {
  return { id, src: 'AN·ENERGY', curve: 'energy', color: '#fff', target: 'TouchDesigner', addr: `/g/${id}`, kind: 'OSC', on: true, songId: null, ...over };
}

/** performance.now() under the test's hand: `at(ms)` sets it, `step(ms)` moves it on; `restore()` gives the real one back. */
export function perfClock(startMs = 1000): { now(): number; at(ms: number): number; step(ms: number): number; restore(): void } {
  let ms = startMs;
  const spy = vi.spyOn(performance, 'now').mockImplementation(() => ms);
  return { now: () => ms, at: (v) => (ms = v), step: (d) => (ms += d), restore: () => spy.mockRestore() };
}
