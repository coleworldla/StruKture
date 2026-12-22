/**
 * BACKUP STRUKTURE [0.43.0] — H1, the Web MIDI hold, covers every MIDI byte the page can send: a source scan pins that
 * every `.send(` in the app's code is one of the eight known sites (and the held port's own), and that every port those
 * sites send to was handed out by backupGate.heldMidiPort — ROUTING's CC output (both ways ensureMidi finds it) and the
 * MIDI NOTE port (notePort). Then the same ports, as the app hands them out, on a STANDBY: nothing leaves.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
// ROUTING first: it must bind the mocked Web MIDI below, which an import of it from inside midi.ts's own load would not
import { midiCcOut } from './routing';
import { notePort, resetNotesForTest } from './noteOut';
import { useSettings } from '@/settings/settings';
import { fakeMidiPort, pageRole } from '@/test/gateTestKit';

const midi = vi.hoisted(() => ({ ports: new Map<string, { name: string; send: (d: number[]) => void }>() }));
vi.mock('./midi', async (orig) => {
  const m = await orig<typeof import('./midi')>();
  return {
    ...m,
    midiStarted: () => true,
    initMidi: () => undefined,
    midiAccessReady: () => true,
    midiOutputExact: (name: string) => midi.ports.get(name) ?? null,
    midiOutput: (name: string) => midi.ports.get(name) ?? null,
  };
});

const SRC = resolve(__dirname, '..');
function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    if (statSync(p).isDirectory()) return f === 'test' ? [] : sources(p);
    return /\.(ts|tsx)$/.test(f) && !/\.test\.(ts|tsx)$/.test(f) ? [p] : [];
  });
}
const rel = (p: string) => relative(SRC, p).split('\\').join('/');
/** what each `.send(` is called on, per file: `midiCcOut()?`, `n.port`, `midiOut` … */
function sendSites(): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const f of sources(SRC)) {
    const text = readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
    const got = [...text.matchAll(/([\w$.]+(?:\(\))?\??)\.send\(/g)].map((m) => m[1]);
    if (got.length) out[rel(f)] = got;
  }
  return out;
}
const read = (file: string) => readFileSync(join(SRC, file), 'utf8');

const settings0 = useSettings.getState().set;
afterEach(() => { pageRole('off'); resetNotesForTest(); midi.ports.clear(); useSettings.setState({ set: settings0 }); });

describe('every MIDI send goes through a held port', () => {
  it('the eight sites and the held port\'s own — nothing else in the app calls .send(', () => {
    expect(sendSites()).toEqual({
      'engine/backupGate.ts': ['target', 'target', 'target', 'target'],
      'engine/gateRuntime.ts': ['midiCcOut()?', 'midiCcOut()?'],
      'engine/noteOut.ts': ['n.port', 'port', 'p'],
      'engine/routing.ts': ['midiOut', 'midiOut', 'midiOut'],
    });
  });

  it('every port reaching them comes from heldMidiPort: ensureMidi both ways, notePort\'s wrapper, the NOTE wires', () => {
    const routing = read('engine/routing.ts');
    // [0.45.0] one assignment, in setCcPort, which every way to the CC port goes through
    const assigns = [...routing.matchAll(/\bmidiOut = (?!null\b)([^;]*);/g)].map((m) => m[1]);
    expect(assigns).toHaveLength(1);
    for (const a of assigns) expect(a).toMatch(/^port \? heldMidiPort\(/);
    expect([...routing.matchAll(/\bsetCcPort\(/g)].length).toBe(3);   // its definition and the two ways ensureMidi picks
    const noteOut = read('engine/noteOut.ts');
    expect(noteOut).toMatch(/w = heldMidiPort\(\{ name: p\.name \|\| name, send: \(d: number\[\]\) => send\(d\) \}\);/);
    // a NOTE wire's port is notePort()'s, and noteOn / noteOff / notesOffWhere / allNotesOff send only to the ports of wires
    const runtime = read('engine/gateRuntime.ts');
    expect(runtime).toMatch(/const port = p \? notePort\(\) : null;/);
    const callers = sources(SRC).filter((f) => !f.endsWith('noteOut.ts') && /\bnoteOn\(/.test(readFileSync(f, 'utf8'))).map(rel);
    expect(callers).toEqual(['engine/cueOut.ts', 'engine/gateRuntime.ts']);
    expect([...runtime.matchAll(/noteOn\(([^)]*)\)/g)].map((m) => m[1].split(',')[1].trim())).toEqual(['w.port', 'w.port']);
    // CUE OUT's notes [0.64.0]: notePort()'s port too
    const cueOut = read('engine/cueOut.ts');
    expect(cueOut).toMatch(/const port = notePort\(/);
    expect([...cueOut.matchAll(/\bnoteOn\(([^)]*)\)/g)].map((m) => m[1].split(',')[1].trim())).toEqual(['port']);
  });
});

describe('the ports as the app hands them out, on a STANDBY', () => {
  it('ROUTING\'s CC output and the MIDI NOTE port send nothing; LIVE, both do', () => {
    const port = fakeMidiPort('Desk');
    midi.ports.set('Desk', port);
    useSettings.setState({ set: { ...settings0, midiOut: 'Desk' } });
    pageRole('standby');
    midiCcOut()!.send([0xb0, 20, 64]);
    notePort()!.send([0x90, 36, 100]);
    expect(port.sent).toEqual([]);
    pageRole('live');
    midiCcOut()!.send([0xb0, 20, 64]);
    notePort()!.send([0x90, 36, 100]);
    expect(port.sent).toEqual([[0xb0, 20, 64], [0x90, 36, 100]]);
  });
});
