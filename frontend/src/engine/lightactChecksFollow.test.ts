import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { batchSongs, bindRow, closeLightActExport, openLightActExport, prepareAll, readProject, refreshChecks, selectSong, setLightActRunner, useLightAct } from './lightactStore';
import { patchGroup } from './parameterGroups';
import { float32 } from './lightactBake';
import { undo } from './notes';
import { useMoods } from './moods';
import { setActiveSong, songDataFor, type KfTrack, type ParameterGroup } from './state';
import { useApp } from '@/store/app';
import { LightActExportPanel } from '@/panels/LightActExport';
import type { Analysis } from './analysis';
import type { LaBindingReport, LaCatalog, LaVariable } from './lightactTypes';
import type { HelperRunner } from './lightactJob';

/*
 * 0.23.1 — the LIGHTACT BRIDGE check follows the lanes and parameters it checks. A colour is refused
 * until its COLOUR is stated (right-click the parameter › COLOUR); the user did what the refusal said
 * and nothing moved: the check was made when the song was read and made again only from the panel's
 * own buttons, so THIS SONG ONLY and EXPORT ALL stayed off, and every other song with a colour stayed
 * blocked until it was clicked. The panel now makes every song's check again when the lanes or the
 * parameters change (the keyframes rev), as it already did when a mood fader moved.
 */
const BUILD = '4.16.0-0-geeb329161';
const SHA = '3'.repeat(64);
const LA = 'C:/Show/Show.la';
const variable = (id: number, name: string): LaVariable => ({ id, name, variable_group_id: 102, variable_group_name: 'Notch', native_type: 1, curves: [{ id: id + 1, index: 0, native_type: 1 }], import_supported: true, unsupported_reason: null } as LaVariable);
const layer = (id: number, names: string[], first: number) => ({ id, name: 'Notch', start_seconds: 0, duration_seconds: 8, runtime_duration_seconds: float32(8), variables: names.map((n, i) => variable(first + 2 * i, n)) });
const catalog = (project: string): LaCatalog => ({
  schema: 'lightact.curve-targets.v1', project_path: project, project_sha256: SHA, lightact_version: BUILD, writer_version: BUILD, notes: [],
  groups: [{ id: 1, name: 'Show', timelines: [
    { id: 10, name: 'Fathom', tracks: [{ id: 12, name: 'Track 1', index: 0, layers: [layer(100, ['tint_r', 'tint_g', 'tint_b', 'tint_a'], 1001)] }] },
    { id: 20, name: 'Strata', tracks: [{ id: 22, name: 'Track 1', index: 0, layers: [layer(300, ['glow_r', 'glow_g', 'glow_b', 'glow_a'], 4001)] }] },
  ] }],
} as LaCatalog);
const report = (layerId: number): LaBindingReport => ({ schema: 'strukture.lightact-bindings.v1', project_sha256: SHA, layer_id: layerId, warnings: [], notch_nodes: [], variables: [] } as LaBindingReport);
const scripted: HelperRunner = {
  available: async () => ({ ok: true }),
  run: async <T,>(request: Record<string, unknown>) => (request.command === 'catalog' ? catalog(String(request.project)) : { reports: (request.layer_ids as number[]).map(report) }) as T,
} as HelperRunner;

const lane = (id: string, name: string): KfTrack => ({ id, name, addr: '', color: '#fff', smooth: true, keys: [[0, 0.2], [8, 0.8]] });
const colour = (id: string, label: string, tracks: string[]): ParameterGroup => ({ id, label, kind: 'color', linkKeyEdits: false,
  components: tracks.map((t, i) => ({ id: `${id}_${i}`, label: 'RGBA'[i], scalarTrackId: t, units: '', authoredRange: [0, 1] as [number, number], constantValue: 0 })) });
const STATED = { space: 'sRGB', alpha: 'straight' } as const;
const ids: Record<string, string> = {};
const errorCodes = (id?: string) => {
  const s = useLightAct.getState();
  const check = !id || id === s.songId ? s.check : s.sessions[id]?.check;
  return (check?.issues ?? []).filter((i) => i.severity === 'error').map((i) => i.code);
};
const ready = () => batchSongs().map((x) => x.id);

let root: Root | undefined;
let host: HTMLDivElement | undefined;

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  setLightActRunner(scripted);
  closeLightActExport();
  useLightAct.setState({ sessions: {}, songId: null, skipped: [], catalog: null, preset: null, check: null });
  useMoods.setState({ moods: [], rev: 0 });
  useApp.setState({ songs: [], activeSong: 0 });
  for (const [name, group, tracks] of [['Fathom', 'gc', ['tr', 'tg', 'tb', 'ta']], ['Strata', 'gs', ['sr', 'sg', 'sb', 'sa']]] as const) {
    const i = useApp.getState().addSong({ name, dur: 8, bpm: 120, nEv: 0, source: '' });
    const id = useApp.getState().songs[i].id;
    ids[name] = id;
    const d = songDataFor(id);
    d.analysis = { dur: 8, beatDur: 0.5, bpm: 120 } as Analysis;
    d.kfTracks = tracks.map((t, k) => lane(t, `${name} ${'RGBA'[k]}`));
    d.paramGroups = [colour(group, name === 'Fathom' ? 'Tint' : 'Glow', [...tracks])];
    d.lightactPresets = [];
  }
  setActiveSong(ids.Fathom);
  openLightActExport();
  await readProject(LA);
  for (const [k, t] of ['tr', 'tg', 'tb', 'ta'].entries()) bindRow(t, 1001 + 2 * k);     // Fathom: its colour sent to tint_r … tint_a
  await selectSong(ids.Strata);
  for (const [k, t] of ['sr', 'sg', 'sb', 'sa'].entries()) bindRow(t, 4001 + 2 * k);     // Strata: its own colour, to glow_r … glow_a
  await selectSong(ids.Fathom);
  await prepareAll();
});
afterEach(() => {
  if (root) act(() => { root!.unmount(); });
  root = undefined; host?.remove(); host = undefined;
  vi.unstubAllGlobals();
});

async function renderPanel() {
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host);
  await act(async () => { root!.render(createElement(LightActExportPanel)); });
}

describe('LIGHTACT BRIDGE: the check follows the lanes and parameters it checks [0.23.1]', () => {
  it('starts refused: both colours are bound, neither says what its values are', () => {
    expect(useLightAct.getState().songId).toBe(ids.Fathom);
    expect(errorCodes()).toEqual(['UNSUPPORTED_NATIVE_TYPE', 'UNSUPPORTED_NATIVE_TYPE', 'UNSUPPORTED_NATIVE_TYPE', 'UNSUPPORTED_NATIVE_TYPE']);
    expect(errorCodes(ids.Strata)).toHaveLength(4);
    expect(ready()).toEqual([]);
  });

  it('the COLOUR stated with the panel open: the song in view is ready at once — no click on the song, no second read', async () => {
    await renderPanel();
    await act(async () => { patchGroup('gc', { colorSemantics: STATED }); });
    expect(errorCodes()).toEqual([]);
    expect(useLightAct.getState().check!.ok).toBe(true);
    expect(ready()).toEqual([ids.Fathom]);                                       // THIS SONG ONLY and EXPORT ALL are on
    expect(errorCodes(ids.Strata)).toHaveLength(4);                                // the other colour still says nothing: still refused
    await act(async () => { undo(); });                                            // and an undo takes it back
    expect(errorCodes()).toHaveLength(4);
    expect(ready()).toEqual([]);
  });

  it('another song\'s colour stated in KEYFRAMES: its check in EXPORT ALL follows without the song being visited in the panel', async () => {
    await renderPanel();
    await act(async () => { patchGroup('gc', { colorSemantics: STATED }); });
    await act(async () => { setActiveSong(ids.Strata); patchGroup('gs', { colorSemantics: STATED }); });
    expect(useLightAct.getState().songId).toBe(ids.Fathom);                       // the panel still shows Fathom
    expect(errorCodes(ids.Strata)).toEqual([]);
    expect(ready()).toEqual([ids.Fathom, ids.Strata]);
  });

  it('refreshChecks makes every check again and replaces only the ones that changed', () => {
    const before = useLightAct.getState();
    refreshChecks();                                                               // nothing changed: nothing is replaced, nothing re-renders
    expect(useLightAct.getState().rev).toBe(before.rev);
    patchGroup('gc', { colorSemantics: STATED });
    refreshChecks();
    const after = useLightAct.getState();
    expect(after.check).not.toBe(before.check);
    expect(after.check!.ok).toBe(true);
    expect(after.sessions[ids.Strata]).toBe(before.sessions[ids.Strata]);          // Strata's check says what it said: the same object
  });
});
