/**
 * A project's ★ presets are the project's work, and they leave with it (0.23.1).
 *
 * A save writes every preset CURVE LAB shows into the .struk — the device's and the project's own — so a change to that
 * list is a change to the project. Deleting a project preset (or the project's copy of a deleted ★) changed the list
 * and marked nothing: `dirty` stayed false, autosave never ran, and the preset came back the next time the show was
 * opened. + SAVE the same — the next save writes the new preset into the project, so the project has changed.
 *
 * And closing a project kept its presets: resetWorkspace (File › New, the start screen's CREATE, the start of every
 * open) cleared the songs and the moods but not the project's presets, so the previous show's own ☆ presets stayed
 * shown as the project's and createProject wrote them into a brand-new show.
 *
 * Every case boots the app afresh (the store reads the device at start, as the app does).
 */
import { describe, expect, it, vi } from 'vitest';
import type { CurvePreset } from './curves';
import type { ProjectFile } from './project';

const KEY = 'strukture-curve-presets-v1';
const HOME = '/Users/test/Documents/StruKture';
const A: CurvePreset = { name: 'A', kind: 'note', curve: 'snap', kf: null };
const C: CurvePreset = { name: 'C', kind: 'lane', easing: 'CUSTOM', bez: null, manual: [[0, 0, 'linear'], [0.5, 1, 'linear'], [1, 0]] };
const D: CurvePreset = { name: 'D', kind: 'note', curve: 'pluck', kf: [[0, 0, 'smooth'], [1, 1]] };

const names = (list: readonly CurvePreset[] | undefined) => (list ?? []).map((p) => p.name);
const device = (): CurvePreset[] => JSON.parse(localStorage.getItem(KEY) || '[]') as CurvePreset[];

/** A fresh app on a device holding `onDevice`, with an empty file store and a home folder. */
async function boot(onDevice: CurvePreset[]) {
  localStorage.clear();
  localStorage.setItem(KEY, JSON.stringify(onDevice));
  vi.resetModules();
  const files = await import('@/persist/fs');
  const { MemoryFileStore } = await import('@/persist/fsMemory');
  files.setFileStore(new MemoryFileStore());
  const { usePrefs } = await import('@/persist/prefs');
  usePrefs.setState({ home: HOME, recent: [], lastProject: '' });
  const project = await import('./project');
  const curves = await import('./curves');
  const { useTimecode } = await import('./timecode');
  const { defaultSettings } = await import('@/settings/settings');
  /** show `name` saved on another device with `presets`, written to disk and opened the way File › Open does */
  const open = async (name: string, presets: CurvePreset[]): Promise<string> => {
    const file = {
      version: 1, name, smpteRate: '30', setlist: [], cues: [], mappings: [],
      strukture: {
        schema: 5, savedAt: '2026-09-20T00:00:00Z', name, songs: [], activeSongId: null, lanes: [], laneCfg: {},
        notes: [], keyframeTracks: [], cues: [], mappings: [], bands: [], timecode: { engines: useTimecode.getState().engines },
        layouts: { active: 'STUDIO', user: {} }, curvePresets: presets, settings: defaultSettings(),
      },
    };
    const path = `${HOME}/Projects/${name}/${name}.struk`;
    await files.fs().writeText(path, JSON.stringify(file));
    expect(await project.openProjectPath(path)).toBe(true);
    return path;
  };
  /** the presets the .struk on disk carries */
  const onDisk = async (path: string) => (JSON.parse(await files.fs().readText(path)) as ProjectFile).strukture.curvePresets;
  const store = () => curves.useCurvePresets.getState();
  const dirty = () => project.useProject.getState().dirty;
  return { ...project, ...curves, open, onDisk, store, dirty };
}

describe('a change to the project\'s ★ presets is a change to the project', () => {
  it('device [A], show X saved with [C]: removing C marks the project dirty, the save drops it and reopening X does not bring it back', async () => {
    const app = await boot([A]);
    const x = await app.open('X', [C]);
    expect(names(app.store().presets)).toEqual(['A', 'C']);
    expect(app.store().fromProject).toEqual([false, true]);
    expect(app.dirty()).toBe(false);
    app.store().remove(1);                                                  // CURVE LAB › right-click ☆ C › remove it from the project
    expect(names(app.store().presets)).toEqual(['A']);
    expect(app.dirty()).toBe(true);                                         // it stayed false: nothing was ever saved
    await app.flushAutosave();
    expect(app.dirty()).toBe(false);
    expect(names(await app.onDisk(x))).toEqual(['A']);
    expect(await app.openProjectPath(x)).toBe(true);
    expect(names(app.store().presets)).toEqual(['A']);                     // C was back
    expect(names(device())).toEqual(['A']);                                // and the device was never touched
  });

  it('deleting a ★ the project also carries takes it out of the next save', async () => {
    const app = await boot([A, D]);
    const x = await app.open('X', [JSON.parse(JSON.stringify(D)) as CurvePreset, C]);
    expect(names(app.store().presets)).toEqual(['A', 'D', 'C']);
    app.store().remove(1);                                                  // ★ D: off the device, and the project's copy with it
    expect(names(device())).toEqual(['A']);
    expect(app.dirty()).toBe(true);
    await app.flushAutosave();
    expect(names(await app.onDisk(x))).toEqual(['A', 'C']);
    await app.openProjectPath(x);
    expect(names(app.store().presets)).toEqual(['A', 'C']);
  });

  it('+ SAVE marks the project dirty: the next save writes the new preset into the project', async () => {
    const app = await boot([A]);
    const x = await app.open('X', [C]);
    app.store().add(D);
    expect(app.dirty()).toBe(true);
    await app.flushAutosave();
    expect(names(await app.onDisk(x))).toEqual(['A', 'D', 'C']);
  });

  it('nothing that leaves the saved list as it was marks the project: a click past the end, and keeping a project preset on this device', async () => {
    const app = await boot([A]);
    await app.open('X', [C]);
    app.store().remove(7);
    expect(app.dirty()).toBe(false);
    app.store().add(JSON.parse(JSON.stringify(C)) as CurvePreset);          // ☆ C › keep on this computer: now the device's
    expect(names(device())).toEqual(['A', 'C']);
    expect(names(app.store().presets)).toEqual(['A', 'C']);
    expect(app.store().fromProject).toEqual([false, false]);
    expect(app.dirty()).toBe(false);                                        // the file would say exactly what it says
  });
});

describe('keeping a project preset on this computer changes no order (0.23.1 H3 X3)', () => {
  // add() put the kept preset into the device block: [A, C, D] became [A, D, C] — the tile jumped, and the list a save
  // writes was no longer the list it was, so the project was marked dirty and autosaved reordered
  it('device [A], show [C, D]: keeping D leaves [A, C, D] where it was, D the device\'s, and marks nothing', async () => {
    const app = await boot([A]);
    const x = await app.open('X', [C, D]);
    expect(names(app.store().presets)).toEqual(['A', 'C', 'D']);
    expect(app.dirty()).toBe(false);
    app.store().add(JSON.parse(JSON.stringify(D)) as CurvePreset);          // ☆ D › keep on this computer
    expect(names(device())).toEqual(['A', 'D']);
    expect(names(app.store().presets)).toEqual(['A', 'C', 'D']);            // it read [A, D, C]
    expect(app.store().fromProject).toEqual([false, true, false]);
    expect(app.dirty()).toBe(false);                                        // it was true
    expect(names(await app.onDisk(x))).toEqual(['C', 'D']);                 // nothing was written
    // and the project's list is still what it carries: removing ☆ C afterwards writes [A, D] (D is kept by the device)
    app.store().remove(1);
    expect(names(app.store().presets)).toEqual(['A', 'D']);
    expect(app.dirty()).toBe(true);
    await app.flushAutosave();
    expect(names(await app.onDisk(x))).toEqual(['A', 'D']);
    expect(names(device())).toEqual(['A', 'D']);
  });

  it('+ SAVE of a new preset still goes after the device\'s own, before the project\'s', async () => {
    const app = await boot([A]);
    await app.open('X', [C]);
    app.store().add(D);
    expect(names(app.store().presets)).toEqual(['A', 'D', 'C']);
    expect(app.store().fromProject).toEqual([false, false, true]);
  });
});

describe('closing a project takes its ★ presets with it', () => {
  it('File › New: CURVE LAB shows the device\'s presets only', async () => {
    const app = await boot([A]);
    await app.open('X', [C]);
    expect(names(app.store().presets)).toEqual(['A', 'C']);
    await app.newProject();
    expect(names(app.store().presets)).toEqual(['A']);                     // it still showed ☆ C as the project's
    expect(app.store().fromProject).toEqual([false]);
    expect(app.store().project).toEqual([]);
    expect(names(device())).toEqual(['A']);
  });

  it('the start screen\'s CREATE after a show was open: the new show carries the device\'s presets, not the old show\'s', async () => {
    const app = await boot([A]);
    await app.open('X', [C]);
    const r = await app.createProject('Fresh');
    expect(r.ok).toBe(true);
    expect(names(await app.onDisk(r.path!))).toEqual(['A']);               // it was [A, C]
    expect(names(app.store().presets)).toEqual(['A']);
    expect(app.dirty()).toBe(false);
  });

  it('File › New, then CREATE: the same', async () => {
    const app = await boot([A]);
    await app.open('X', [C]);
    await app.newProject();
    const r = await app.createProject('Fresh');
    expect(names(await app.onDisk(r.path!))).toEqual(['A']);
  });

  it('opening a show still shows its own presets beside the device\'s after the reset', async () => {
    const app = await boot([A]);
    await app.open('X', [C]);
    await app.open('Y', [D]);
    expect(names(app.store().presets)).toEqual(['A', 'D']);
    expect(app.store().fromProject).toEqual([false, true]);
  });
});
