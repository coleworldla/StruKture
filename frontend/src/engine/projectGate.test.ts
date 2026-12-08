/**
 * BEAT GATES [0.42.0] in the project file — schema 9: a route's GATE goes round the file, an invalid one is dropped with
 * a warning, a schema-8 file opens with its routes exactly as they were, and opening a project first lets go of the
 * closed show's gates, notes and OVERRIDEs (before the next show's route ids can repeat them).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { loadProject, PROJECT_SCHEMA, serializeProject, type ProjectFile } from './project';
import { mappings, setMappings, type Mapping } from './routing';
import { validateRouteGate } from './routeGate';
import { E } from './state';
import { setFileStore } from '@/persist/fs';
import { MemoryFileStore } from '@/persist/fsMemory';
import { useApp } from '@/store/app';
import { usePrefs } from '@/persist/prefs';
import { logEntries } from '@/log/log';

/** what the workspace had when resetRouteRuntime ran (`read` is set by the test: the mock factory cannot import the stores) */
const seen = vi.hoisted(() => ({ calls: [] as unknown[], read: null as null | (() => unknown) }));
vi.mock('./gateRuntime', async (orig) => {
  const m = await orig<typeof import('./gateRuntime')>();
  return { ...m, resetRouteRuntime: () => { seen.calls.push(seen.read?.()); m.resetRouteRuntime(); } };
});

const base: Mapping = { id: 'r1', src: 'ENERGY', curve: 'energy', color: '#fff', target: 'Custom', kind: 'OSC', addr: '/energy', on: true, songId: null, addrAuto: false };
const gate = () => { const r = validateRouteGate({ version: 1, enabled: true, length: { n: 2, unit: 'bar' }, repeat: { every: { n: 4, unit: 'bar' }, offsetBeats: 0 }, send: 'edges' }); if (!r.ok) throw new Error(r.error); return r.gate; };

beforeEach(() => {
  setFileStore(new MemoryFileStore());
  usePrefs.setState({ home: '/fixture', recent: [], lastProject: '' });
  useApp.setState({ songs: [], activeSong: 0 });
  setMappings([base]);
  seen.calls.length = 0;
  seen.read = () => ({ routes: mappings().map((r) => r.id), songs: useApp.getState().songs.length });
});

describe('schema 9', () => {
  it('is the schema (9 or later: 10 [0.49.0] adds KEYFRAMES groups on top)', () => {
    expect(PROJECT_SCHEMA).toBeGreaterThanOrEqual(9);
    expect(serializeProject().strukture.schema).toBe(PROJECT_SCHEMA);
  });

  it('a schema-8 project opens with its routes exactly as saved', async () => {
    setMappings([base, { ...base, id: 'r2', kind: 'MIDI', addr: 'MIDI CC 74 · ch 1', addrAuto: false }, { ...base, id: 'r3', kind: 'DMX', addr: 'Art-Net U1 · Ch 3', argType: 'f', on: false }]);
    const f = JSON.parse(JSON.stringify(serializeProject())) as ProjectFile;
    f.strukture.schema = 8;
    const rows = JSON.parse(JSON.stringify(f.strukture.mappings));
    const before = logEntries().length;
    await loadProject(f);
    expect(JSON.parse(JSON.stringify(serializeProject().strukture.mappings))).toEqual(rows);
    expect(mappings().every((m) => m.gate === undefined)).toBe(true);
    expect(logEntries().slice(before).some((e) => e.msg.includes(`schema 8 → ${PROJECT_SCHEMA} on next save`))).toBe(true);
  });

  it('a GATE goes round the file, frozen when it comes back', async () => {
    setMappings([{ ...base, gate: gate() }]);
    const f = JSON.parse(JSON.stringify(serializeProject())) as ProjectFile;
    expect(f.strukture.mappings[0].gate).toEqual(gate());
    await loadProject(f);
    expect(mappings()[0].gate).toEqual(gate());
    expect(Object.isFrozen(mappings()[0].gate)).toBe(true);
    expect(JSON.parse(JSON.stringify(serializeProject())).strukture.mappings[0].gate).toEqual(gate());
  });

  it('an invalid GATE is dropped with a warning; the route opens without it', async () => {
    const f = JSON.parse(JSON.stringify(serializeProject())) as ProjectFile;
    (f.strukture.mappings[0] as { gate?: unknown }).gate = { version: 1, enabled: true, length: { n: 1, unit: 'beat' }, repeat: null, send: 'loud' };
    const before = logEntries().length;
    await loadProject(f);
    expect(mappings()[0].gate).toBeUndefined();
    expect(mappings()[0].addr).toBe('/energy');
    expect(logEntries().slice(before).some((e) => e.level === 'warn' && e.src === 'project' && e.msg === 'ENERGY — invalid GATE removed: GATE SEND is stream or edges')).toBe(true);
  });

  it('opening a project lets go of the closed show\'s gates first — while its routes and songs are still there', async () => {
    useApp.getState().addSong({ id: 'old-song', name: 'Old', dur: 10, bpm: 120, nEv: 0, source: '' });
    setMappings([base, { ...base, id: 'r9' }]);
    const f = JSON.parse(JSON.stringify(serializeProject())) as ProjectFile;
    f.strukture.mappings = [{ ...base, id: 'new' }] as never;
    await loadProject(f);
    expect(seen.calls).toEqual([{ routes: ['r1', 'r9'], songs: 1 }]);
    expect(mappings().map((m) => m.id)).toEqual(['new']);
    expect(E.songId).toBeNull();
  });
});
