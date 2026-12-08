/**
 * The device's ★ curve presets survive opening a project (0.23.1).
 *
 * The ★ presets live on the device (localStorage strukture-curve-presets-v1) and a project carries the ones it was
 * saved with. Opening a project used to REPLACE the store's list with the project's without reading the device,
 * and + SAVE / delete then wrote that list over the device: a device with ★ A and ★ B opens a show saved with ★ C,
 * saves ★ D — and the device holds [C, D]. A and B are gone, from every project.
 *
 * Now the device library is only ever written by the user's own + SAVE and delete; CURVE LAB shows the device's
 * presets and then the open project's that the device does not have (each shape once), and a save still writes
 * every preset shown into the project. A project's own preset stays the project's: it is not copied onto the device.
 *
 * Every case boots the app afresh (the store reads the device at start, as the app does).
 */
import { describe, expect, it, vi } from 'vitest';
import type { CurvePreset } from './curves';
import type { ProjectFile } from './project';

const KEY = 'strukture-curve-presets-v1';
const A: CurvePreset = { name: 'A', kind: 'note', curve: 'snap', kf: null };
const B: CurvePreset = { name: 'B', kind: 'lane', easing: 'easeInCubic', bez: [0.25, 0.1, 0.75, 0.9], manual: [[0, 0.2, 'smooth'], [1, 0.8]] };
const C: CurvePreset = { name: 'C', kind: 'lane', easing: 'CUSTOM', bez: null, manual: [[0, 0, 'linear'], [0.5, 1, 'linear'], [1, 0]] };
const D: CurvePreset = { name: 'D', kind: 'note', curve: 'pluck', kf: [[0, 0, 'smooth'], [1, 1]] };
const E2: CurvePreset = { name: 'E', kind: 'note', curve: 'hold', kf: null };

const names = (list: readonly CurvePreset[]) => list.map((p) => p.name);
const device = (): CurvePreset[] => JSON.parse(localStorage.getItem(KEY) || '[]') as CurvePreset[];

/** A fresh app on a device holding `onDevice` (null: a device that never saved one). */
async function boot(onDevice: CurvePreset[] | null) {
  localStorage.clear();
  if (onDevice) localStorage.setItem(KEY, JSON.stringify(onDevice));
  vi.resetModules();
  const { setFileStore } = await import('@/persist/fs');
  const { MemoryFileStore } = await import('@/persist/fsMemory');
  setFileStore(new MemoryFileStore());
  const project = await import('./project');
  const curves = await import('./curves');
  const { useTimecode } = await import('./timecode');
  const { defaultSettings } = await import('@/settings/settings');
  /** a show saved elsewhere, carrying `presets` (undefined: a file from before presets travelled) */
  const show = (name: string, presets?: CurvePreset[]): ProjectFile => JSON.parse(JSON.stringify({
    version: 1, name, smpteRate: '30', setlist: [], cues: [], mappings: [],
    strukture: {
      schema: 4, savedAt: '2026-09-20T00:00:00Z', songs: [], activeSongId: null, lanes: [], laneCfg: {},
      notes: [], keyframeTracks: [], cues: [], mappings: [], bands: [], timecode: { engines: useTimecode.getState().engines },
      layouts: { active: 'STUDIO', user: {} }, curvePresets: presets, settings: defaultSettings(),
    },
  })) as ProjectFile;
  const shown = () => curves.useCurvePresets.getState().presets;
  return { ...project, ...curves, show, shown };
}

describe('opening a project never overwrites the device\'s ★ presets', () => {
  it('device [A, B], a show saved with [C], + SAVE D: the device holds A, B and D — CURVE LAB shows all four', async () => {
    const app = await boot([A, B]);
    expect(names(app.shown())).toEqual(['A', 'B']);
    await app.loadProject(app.show('Other show', [C]));
    expect(names(device())).toEqual(['A', 'B']);                          // opening wrote nothing
    app.useCurvePresets.getState().add(D);
    expect(names(device())).toEqual(['A', 'B', 'D']);                     // it was [C, D]
    expect(names(app.shown())).toEqual(['A', 'B', 'D', 'C']);
    // which ones are the project's own (the tile says so)
    expect(app.useCurvePresets.getState().fromProject).toEqual([false, false, false, true]);
  });

  it('a save carries every preset shown — the project keeps its own, and takes the device\'s', async () => {
    const app = await boot([A, B]);
    await app.loadProject(app.show('Other show', [C]));
    app.useCurvePresets.getState().add(D);
    const saved = app.serializeProject().strukture.curvePresets;
    expect(names(saved)).toEqual(['A', 'B', 'D', 'C']);
    expect(saved.find((p) => p.name === 'C')).toEqual(C);                  // its points, unchanged
    // and that file opened on a device that has none of them shows them all, and writes none to it
    const other = await boot(null);
    await other.loadProject(JSON.parse(JSON.stringify(app.serializeProject())) as ProjectFile);
    expect(names(other.shown())).toEqual(['A', 'B', 'D', 'C']);
    expect(localStorage.getItem(KEY)).toBeNull();
  });

  it('a preset the device and the project both hold is shown once; deleting it takes it out of both', async () => {
    const app = await boot([A, B]);
    await app.loadProject(app.show('Same presets', [JSON.parse(JSON.stringify(B)) as CurvePreset, C]));
    expect(names(app.shown())).toEqual(['A', 'B', 'C']);
    app.useCurvePresets.getState().remove(1);                                // B
    expect(names(device())).toEqual(['A']);
    expect(names(app.shown())).toEqual(['A', 'C']);                          // the project's copy does not come back
    expect(names(app.serializeProject().strukture.curvePresets)).toEqual(['A', 'C']);
  });

  it('a same-named preset with another shape is a different preset: both are shown, neither is lost', async () => {
    const app = await boot([A]);
    const otherA: CurvePreset = { ...A, curve: 'bounce' };
    await app.loadProject(app.show('Other A', [otherA]));
    expect(app.shown()).toEqual([A, otherA]);
    expect(app.useCurvePresets.getState().fromProject).toEqual([false, true]);
  });

  it('deleting the project\'s own preset leaves the device alone and drops it from the next save', async () => {
    const app = await boot([A, B]);
    await app.loadProject(app.show('Other show', [C]));
    app.useCurvePresets.getState().remove(2);                                // C
    expect(names(device())).toEqual(['A', 'B']);
    expect(names(app.shown())).toEqual(['A', 'B']);
    expect(names(app.serializeProject().strukture.curvePresets)).toEqual(['A', 'B']);
  });

  it('opening another project swaps the project\'s presets; the device\'s stay, and a file without presets shows just the device\'s', async () => {
    const app = await boot([A, B]);
    await app.loadProject(app.show('First', [C]));
    app.useCurvePresets.getState().add(D);
    await app.loadProject(app.show('Second', [E2]));
    expect(names(app.shown())).toEqual(['A', 'B', 'D', 'E']);
    await app.loadProject(app.show('Before presets travelled'));
    expect(names(app.shown())).toEqual(['A', 'B', 'D']);
    expect(names(device())).toEqual(['A', 'B', 'D']);
  });

  it('what the device holds is read afresh when writing: a list written since boot is kept, and garbage there is not fatal', async () => {
    const app = await boot([A]);
    localStorage.setItem(KEY, JSON.stringify([A, B]));                       // written after boot (another window)
    app.useCurvePresets.getState().add(D);
    expect(names(device())).toEqual(['A', 'B', 'D']);
    localStorage.setItem(KEY, '{"not":"a list"}');
    app.useCurvePresets.getState().add(E2);
    expect(names(device())).toEqual(['E']);
    const bad = await boot(null);
    localStorage.setItem(KEY, '[null, 3, {"name": "ok", "kind": "note", "curve": "snap"}]');
    await bad.loadProject(bad.show('Garbage', [null as unknown as CurvePreset, C]));
    expect(names(bad.shown())).toEqual(['ok', 'C']);
  });
});
