/**
 * MIDI where the page has no Web MIDI [0.65.0]: WebKit, the Mac's WebView, never had navigator.requestMIDIAccess. The host
 * opens the ports there (cpp/juce_app/src/MidiPortService) and this gives the page the object Web MIDI would — ports in
 * maps by id, `onmidimessage`, `send`, `onstatechange` — so learn, the CC and NOTE routes and the cue notes are the same
 * code on both. Where there is Web MIDI (Windows, a browser), Web MIDI it is.
 */
import { emitNative, hasNativeFunction, invoke, isNative, onNativeEvent } from '@/bridge/juce';
import { log } from '@/log/log';

type MidiEvent = { data: Uint8Array | null; timeStamp?: number };
type Handler = ((ev: MidiEvent) => void) | null;
interface PortInfo { id: string; name: string }

export interface NativeMidiInput { readonly id: string; readonly name: string; readonly type: 'input'; state: 'connected' | 'disconnected'; onmidimessage: Handler }
export interface NativeMidiOutput { readonly id: string; readonly name: string; readonly type: 'output'; state: 'connected' | 'disconnected'; send(data: ArrayLike<number>, at?: number): void }
export interface NativeMidiAccess { readonly inputs: Map<string, NativeMidiInput>; readonly outputs: Map<string, NativeMidiOutput>; onstatechange: (() => void) | null }

/** several calls in one task: once, after it */
function once(fn: () => void): () => void {
  let asked = false;
  return () => {
    if (asked) return;
    asked = true;
    queueMicrotask(() => { asked = false; fn(); });
  };
}

async function open(): Promise<NativeMidiAccess> {
  // every port seen this session by id: one plugged in again is the same object, with the handler it had
  const knownIn = new Map<string, NativeMidiInput>(), knownOut = new Map<string, NativeMidiOutput>();
  const access: NativeMidiAccess = { inputs: new Map(), outputs: new Map(), onstatechange: null };

  let failed = '';
  const listen = once(() => {
    const ids = [...access.inputs.values()].filter((p) => p.onmidimessage).map((p) => p.id);
    invoke<{ missing?: string[] }>('midiListen', [ids]).then((r) => {
      const names = (r?.missing ?? []).map((id) => knownIn.get(id)?.name ?? id).join(', ');
      if (names && names !== failed) log('warn', 'midi', `${names} did not open — another program may hold it`);
      failed = names;
    }, (e) => log('warn', 'midi', `MIDI inputs · ${(e as Error).message}`));
  });

  let out: (string | number)[][] = [];
  const flush = once(() => { const messages = out; out = []; emitNative('strukture_midi_out', messages); });
  const post = (id: string, data: ArrayLike<number>) => { out.push([id, ...Array.from(data, (b) => b & 0xff)]); flush(); };

  const input = ({ id, name }: PortInfo): NativeMidiInput => {
    let handler: Handler = null;
    return {
      id, name, type: 'input', state: 'connected',
      get onmidimessage() { return handler; },
      set onmidimessage(fn: Handler) { const was = !!handler; handler = fn; if (was !== !!fn) listen(); },
    };
  };
  const output = ({ id, name }: PortInfo): NativeMidiOutput => ({
    id, name, type: 'output', state: 'connected',
    send(data, at) {
      if (!data.length) return;
      const wait = at === undefined ? 0 : at - performance.now();
      if (wait > 1) { const later = Array.from(data); setTimeout(() => post(id, later), wait); } else post(id, data);
    },
  });

  function put<P extends { state: string }>(now: Map<string, P>, known: Map<string, P>, list: PortInfo[] | undefined, make: (p: PortInfo) => P) {
    for (const p of now.values()) p.state = 'disconnected';
    now.clear();
    for (const p of list ?? []) {
      const port = known.get(p.id) ?? make(p);
      known.set(p.id, port);
      port.state = 'connected';
      now.set(p.id, port);
    }
  }
  const read = async () => {
    const r = await invoke<{ inputs?: PortInfo[]; outputs?: PortInfo[] }>('midiPorts');
    put(access.inputs, knownIn, r?.inputs, input);
    put(access.outputs, knownOut, r?.outputs, output);
  };

  onNativeEvent('strukture_midi', (payload) => {
    const now = performance.now();
    for (const [id, age, status, d1, d2] of (Array.isArray(payload) ? payload : []) as [string, number, number, number, number][]) {
      const two = (status & 0xe0) === 0xc0;   // program change, channel pressure
      access.inputs.get(id)?.onmidimessage?.({ data: Uint8Array.from(two ? [status, d1] : [status, d1, d2]), timeStamp: now - age });
    }
  });
  onNativeEvent('strukture_midi_ports', () => { void read().then(() => access.onstatechange?.(), () => undefined); });
  await read();
  return access;
}

let opened: Promise<NativeMidiAccess> | null = null;

/** tests: forget the ports */
export function resetNativeMidiForTest(): void { opened = null; }

/**
 * How this page asks for MIDI: Web MIDI where there is one, else the host's ports, else null (a browser without it).
 * The host's are asked for once: everyone gets the same object.
 */
export function midiRequest<T>(): ((o?: { sysex: boolean }) => Promise<T>) | null {
  const nav = navigator as Navigator & { requestMIDIAccess?: (o?: { sysex: boolean }) => Promise<unknown> };
  if (typeof nav.requestMIDIAccess === 'function') return (o) => (o ? nav.requestMIDIAccess!(o) : nav.requestMIDIAccess!()) as Promise<T>;
  if (!isNative() || !hasNativeFunction('midiPorts')) return null;
  return () => {
    opened ??= open().catch((e) => { opened = null; throw e; });
    return opened as Promise<unknown> as Promise<T>;
  };
}
