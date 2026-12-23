/**
 * MIDI on a page without Web MIDI (a Mac) [0.66.0]: the host's ports behind the object Web MIDI would give, used by the
 * same learn and routing code. Where there is Web MIDI the host is never asked.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Listener = (payload: unknown) => void;
const host = vi.hoisted(() => ({
  native: true, has: true, listeners: new Map<string, (p: unknown) => void>(), calls: [] as [string, unknown[]][], sent: [] as unknown[],
  ports: { inputs: [] as { id: string; name: string }[], outputs: [] as { id: string; name: string }[] }, missing: [] as string[], fail: false,
}));
vi.mock('@/bridge/juce', async (orig) => ({
  ...(await orig<typeof import('@/bridge/juce')>()),
  isNative: () => host.native,
  hasNativeFunction: (n: string) => host.has && n === 'midiPorts',
  invoke: (name: string, args: unknown[] = []) => {
    host.calls.push([name, args]);
    if (host.fail) return Promise.reject(new Error('no answer'));
    return Promise.resolve(name === 'midiPorts' ? structuredClone({ supported: true, ...host.ports }) : { missing: host.missing });
  },
  emitNative: (name: string, payload: unknown) => { host.sent.push([name, payload]); },
  onNativeEvent: (name: string, cb: Listener) => { host.listeners.set(name, cb); return () => undefined; },
}));

import { midiRequest, resetNativeMidiForTest, type NativeMidiAccess } from './nativeMidi';

const flush = async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); };
const listens = () => host.calls.filter(([n]) => n === 'midiListen').map(([, a]) => a[0]);
const open = async () => (await midiRequest<NativeMidiAccess>()!()) as NativeMidiAccess;

beforeEach(() => {
  resetNativeMidiForTest();
  Object.assign(host, { native: true, has: true, calls: [], sent: [], missing: [], fail: false });
  host.listeners.clear();
  host.ports = { inputs: [{ id: 'i1', name: 'Pads' }, { id: 'i2', name: 'Pads' }], outputs: [{ id: 'o1', name: 'Desk' }] };
});
afterEach(() => { delete (navigator as { requestMIDIAccess?: unknown }).requestMIDIAccess; });

describe('the host\'s MIDI ports as Web MIDI', () => {
  it('Web MIDI is used where there is one; a plain browser without it has none', async () => {
    const web = vi.fn(() => Promise.resolve('web'));
    Object.defineProperty(navigator, 'requestMIDIAccess', { value: web, configurable: true });
    expect(await midiRequest<string>()!({ sysex: false })).toBe('web');
    expect(web).toHaveBeenCalledWith({ sysex: false });
    expect(host.calls).toEqual([]);
    delete (navigator as { requestMIDIAccess?: unknown }).requestMIDIAccess;
    host.native = false;
    expect(midiRequest()).toBeNull();
    host.native = true; host.has = false;          // an older host
    expect(midiRequest()).toBeNull();
  });

  it('asks the host once, whoever asks; a failed ask can be tried again', async () => {
    host.fail = true;
    await expect(open()).rejects.toThrow('no answer');
    host.fail = false;
    const a = await open(), b = await open();
    expect(a).toBe(b);
    expect([...a.inputs.values()].map((p) => [p.id, p.name])).toEqual([['i1', 'Pads'], ['i2', 'Pads']]);
    expect([...a.outputs.values()].map((p) => p.name)).toEqual(['Desk']);
    expect(listens()).toEqual([]);                 // nothing is opened until something listens
  });

  it('listens to the inputs with a handler, once a task, and hands each its own messages with their time', async () => {
    const a = await open();
    const got: [string, number[], number][] = [];
    const [one, two] = [...a.inputs.values()];
    const on = (n: string) => (ev: { data: Uint8Array | null; timeStamp?: number }) => { got.push([n, [...ev.data!], ev.timeStamp!]); };
    one.onmidimessage = null;
    one.onmidimessage = on('one'); two.onmidimessage = on('two');
    await flush();
    expect(listens()).toEqual([['i1', 'i2']]);
    const t = performance.now();
    host.listeners.get('strukture_midi')!([['i2', 12, 0xb0, 74, 127], ['i1', 0, 0xc3, 5, 0], ['gone', 0, 0x90, 1, 1]]);
    expect(got.map(([n, d]) => [n, d])).toEqual([['two', [0xb0, 74, 127]], ['one', [0xc3, 5]]]);
    expect(got[0][2]).toBeGreaterThan(t - 13);
    expect(got[0][2]).toBeLessThanOrEqual(performance.now() - 12);
    one.onmidimessage = on('again');               // still heard: nothing to tell the host
    await flush();
    expect(listens()).toHaveLength(1);
    two.onmidimessage = null;
    await flush();
    expect(listens()[1]).toEqual(['i1']);
  });

  it('one task\'s messages go out together, in order; a later one waits for its time', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    try {
      const desk = [...(await open()).outputs.values()][0];
      desk.send([0xb0, 1, 300]); desk.send(new Uint8Array([0x90, 60, 100])); desk.send([]);
      desk.send([0x80, 60, 0], performance.now() + 50);
      await flush();
      expect(host.sent).toEqual([['strukture_midi_out', [['o1', 0xb0, 1, 44], ['o1', 0x90, 60, 100]]]]);
      vi.advanceTimersByTime(60);
      await flush();
      expect(host.sent[1]).toEqual(['strukture_midi_out', [['o1', 0x80, 60, 0]]]);
    } finally { vi.useRealTimers(); }
  });

  it('a port taken away and plugged in again is the same port, still heard', async () => {
    const a = await open();
    const seen: number[] = [];
    const port = a.inputs.get('i1')!;
    port.onmidimessage = (ev) => { seen.push(ev.data![2]); };
    await flush();
    const changed = vi.fn();
    a.onstatechange = changed;
    const both = host.ports.inputs;
    host.ports.inputs = [both[1]];
    host.listeners.get('strukture_midi_ports')!(null);
    await flush();
    expect(changed).toHaveBeenCalledTimes(1);
    expect([...a.inputs.keys()]).toEqual(['i2']);
    expect(port.state).toBe('disconnected');
    host.ports.inputs = both;
    host.listeners.get('strukture_midi_ports')!(null);
    await flush();
    expect(a.inputs.get('i1')).toBe(port);
    expect(port.state).toBe('connected');
    host.listeners.get('strukture_midi')!([['i1', 0, 0xb0, 1, 9]]);
    expect(seen).toEqual([9]);
  });
});

describe('the app\'s own MIDI over it', () => {
  it('learns a knob and sends a CC with no Web MIDI on the page', async () => {
    const { initMidi, useMidi, midiOutputNames } = await import('./midi');
    const { midiCcOut } = await import('./routing');
    const { useApp } = await import('@/store/app');
    initMidi();
    await flush();
    expect(useMidi.getState().inputs).toEqual(['Pads', 'Pads']);
    expect(midiOutputNames()).toEqual(['Desk']);
    useApp.getState().setMidiLearn('blend');
    const { useSettings } = await import('@/settings/settings');
    useSettings.setState((s) => ({ set: { ...s.set, midiIn: 'Pads' } }));
    (await import('./midi')).rehookMidi();
    await flush();
    host.listeners.get('strukture_midi')!([['i1', 0, 0xb2, 21, 64]]);
    expect(useMidi.getState().map.blend).toEqual({ type: 'cc', ch: 2, cc: 21 });
    midiCcOut();
    await flush();
    midiCcOut()?.send([0xb0, 7, 99]);
    await flush();
    expect(host.sent).toContainEqual(['strukture_midi_out', [['o1', 0xb0, 7, 99]]]);
  });
});
