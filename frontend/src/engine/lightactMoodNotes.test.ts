import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { bakedMoods, bindRow, closeLightActExport, prepareAll, readProject, refreshChecks, selectSong, setLightActRunner, useLightAct } from './lightactStore';
import { exportLanes, moodIssues } from './lightactExport';
import { float32 } from './lightactBake';
import { useMoods, type Mood } from './moods';
import { setActiveSong, songDataFor, type KfTrack } from './state';
import { useApp } from '@/store/app';
import { BakedMoodsLine } from '@/panels/LightActExport';
import type { Analysis } from './analysis';
import type { LaBindingReport, LaCatalog, LaVariable } from './lightactTypes';
import type { HelperRunner } from './lightactJob';

/*
 * 0.23.1 — the live mood faders are baked into every LightAct export (what goes out is what StruKture
 * plays), and nothing on screen said so. A mood left at 30 % on a MIDI fader after a rehearsal went into
 * every song of EXPORT ALL. The check now names each mood that is up, its amount and the lanes it
 * reshapes, per song; the LIGHTACT BRIDGE panel says it in one line before anything is exported.
 */
const BUILD = '4.16.0-0-geeb329161';
const SHA = '1'.repeat(64);
const LA = 'C:/Show/Show.la';
const variable = (id: number, name: string): LaVariable => ({ id, name, variable_group_id: 102, variable_group_name: 'Notch', native_type: 1, curves: [{ id: id + 1, index: 0, native_type: 1 }], import_supported: true, unsupported_reason: null } as LaVariable);
const layer = (id: number, variables: LaVariable[]) => ({ id, name: 'Notch', start_seconds: 0, duration_seconds: 8, runtime_duration_seconds: float32(8), variables });
const catalog = (project: string): LaCatalog => ({
  schema: 'lightact.curve-targets.v1', project_path: project, project_sha256: SHA, lightact_version: BUILD, writer_version: BUILD, notes: [],
  groups: [{ id: 1, name: 'Show', timelines: [
    { id: 10, name: 'Fathom', tracks: [{ id: 12, name: 'Track 1', index: 0, layers: [layer(100, [variable(1001, 'cut_threshold'), variable(1003, 'block_a_opacity')])] }] },
    { id: 20, name: 'Strata', tracks: [{ id: 22, name: 'Track 1', index: 0, layers: [layer(300, [variable(4001, 'Opacity')])] }] },
  ] }],
} as LaCatalog);
// the Fathom layer's two controls are wired straight into Notch inputs (they AUTO-LINK by name); the Strata layer's graph says nothing
const report = (layerId: number): LaBindingReport => ({
  schema: 'strukture.lightact-bindings.v1', project_sha256: SHA, layer_id: layerId, warnings: [], notch_nodes: [],
  variables: layerId !== 100 ? [] : [[1001, 'cut_threshold'], [1003, 'block_a_opacity']].map(([id, name]) => ({ variable_id: id as number, variable_name: name as string, status: 'direct' as const, targets: [{ node_id: 150, attribute_id: `A::${name}`, input_name: name as string }], evidence: '' })),
} as LaBindingReport);
const scripted: HelperRunner = {
  available: async () => ({ ok: true }),
  run: async <T,>(request: Record<string, unknown>) => (request.command === 'catalog' ? catalog(String(request.project)) : { reports: (request.layer_ids as number[]).map(report) }) as T,
} as HelperRunner;

const lane = (id: string, name: string): KfTrack => ({ id, name, addr: '', color: '#fff', smooth: true, keys: [[0, 0.2], [8, 0.8]] });
const chaos = (weight: number): Mood => ({
  id: 'm1', name: 'Chaos', color: '#f36f7c', weight,
  mods: {
    'name:cut_threshold': { gain: 0.5, offset: 0.2, invert: false },
    'name:opacity': { gain: 1, offset: 0, invert: true },
    'name:block_a_opacity': { gain: 1, offset: 0, invert: false },          // a row left as a new mood makes it: reshapes nothing
  },
});
const setChaos = (weight: number) => act(() => { useMoods.setState((s) => ({ moods: [chaos(weight)], rev: s.rev + 1 })); });
const ids: Record<string, string> = {};
const moodNotes = (issues: { message: string }[] | undefined) => (issues ?? []).filter((i) => i.message.startsWith('The mood')).map((i) => i.message);

let root: Root | undefined;
let host: HTMLDivElement | undefined;

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  setLightActRunner(scripted);
  closeLightActExport();
  useLightAct.setState({ sessions: {}, songId: null, skipped: [], catalog: null, preset: null, check: null });
  useMoods.setState({ moods: [chaos(0.3)], rev: 0 });
  useApp.setState({ songs: [], activeSong: 0 });
  for (const [name, lanes] of [['Fathom', [lane('cut', 'cut_threshold'), lane('aop', 'block_a_opacity')]], ['Strata', [lane('op', 'Opacity')]]] as const) {
    const i = useApp.getState().addSong({ name, dur: 8, bpm: 120, nEv: 0, source: '' });
    const id = useApp.getState().songs[i].id;
    ids[name] = id;
    const d = songDataFor(id);
    d.analysis = { dur: 8, beatDur: 0.5, bpm: 120 } as Analysis;
    d.kfTracks = [...lanes];
    d.paramGroups = [];
    d.lightactPresets = [];
  }
  setActiveSong(ids.Fathom);
  await readProject(LA);                                      // Fathom: its two controls AUTO-LINK by name
  await selectSong(ids.Strata);
  bindRow('op', 4001);                                        // Strata: its lane sent to Opacity by hand
  await selectSong(ids.Fathom);
  await prepareAll();
});
afterEach(() => {
  if (root) act(() => { root!.unmount(); });
  root = undefined; host?.remove(); host = undefined;
  useMoods.setState({ moods: [], rev: 0 });
  vi.unstubAllGlobals();
});

describe('LightAct export: the moods it bakes in are said [0.23.1]', () => {
  it('each song\'s check names the mood, its amount and the lanes it reshapes — the export itself is unchanged', () => {
    const s = useLightAct.getState();
    expect(s.check!.rows.map((r) => r.row.variableId).sort()).toEqual([1001, 1003]);
    expect(s.check!.ok).toBe(true);                                            // a warning, not a block
    expect(moodNotes(s.check!.issues)).toEqual(['The mood “Chaos” is up (30 %) and is baked into this export: it reshapes cut_threshold. What goes out is what StruKture plays now, not the keys alone — pull its fader to 0 first to export the keys as they are.']);
    // EXPORT ALL: the other song's own check says it about its own lanes
    const strata = s.sessions[ids.Strata].check!;
    expect(strata.ok).toBe(true);
    expect(moodNotes(strata.issues)).toEqual([expect.stringMatching(/^The mood “Chaos” is up \(30 %\) and is baked into this export: it reshapes Opacity\./)]);
    // and the panel's line, across the songs EXPORT ALL would take
    expect(bakedMoods()).toEqual([{ name: 'Chaos', amount: '30 %', lanes: 2, songs: ['Fathom', 'Strata'] }]);
  });

  it('a fader moved after the checks were made: every check follows it; at 0 nothing is said', () => {
    setChaos(0.45);
    refreshChecks();
    let s = useLightAct.getState();
    expect(moodNotes(s.check!.issues)).toEqual([expect.stringContaining('“Chaos” is up (45 %)')]);
    expect(moodNotes(s.sessions[ids.Strata].check!.issues)).toEqual([expect.stringContaining('“Chaos” is up (45 %)')]);
    setChaos(0);
    refreshChecks();
    s = useLightAct.getState();
    expect(moodNotes(s.check!.issues)).toEqual([]);
    expect(moodNotes(s.sessions[ids.Strata].check!.issues)).toEqual([]);
    expect(s.check!.issues).toEqual([]);
    expect(bakedMoods()).toEqual([]);
  });

  it('a check that would say the same is left as it was: a fader ridden inside one percent re-renders nothing', () => {
    const before = useLightAct.getState();
    setChaos(0.301);
    refreshChecks();
    const after = useLightAct.getState();
    expect(after.rev).toBe(before.rev);
    expect(after.check).toBe(before.check);
  });

  it('only what goes out counts: a mood on a lane left out, a row left as it started, a song left out of EXPORT ALL', () => {
    const lanes = exportLanes([lane('cut', 'cut_threshold'), lane('aop', 'block_a_opacity'), lane('x', 'unbound')], []);
    const bound = lanes.filter((l) => l.track.id !== 'x');
    expect(moodIssues([chaos(0.3)], bound).map((i) => i.severity)).toEqual(['warning']);
    expect(moodIssues([chaos(0)], bound)).toEqual([]);                                   // not up
    expect(moodIssues([chaos(0.3)], bound.filter((l) => l.track.id === 'aop'))).toEqual([]);   // its row changes nothing
    expect(moodIssues([{ ...chaos(0.3), mods: { 'name:unbound': { gain: 2, offset: 0, invert: false } } }], bound)).toEqual([]);   // reshapes a lane that does not go
    expect(moodIssues([chaos(0.004)], bound)[0].message).toContain('is up (under 1 %)');
    useLightAct.setState({ skipped: [ids.Strata] });
    expect(bakedMoods()).toEqual([{ name: 'Chaos', amount: '30 %', lanes: 1, songs: ['Fathom'] }]);
  });

  it('the LIGHTACT BRIDGE panel says it in one line before exporting, and keeps the checks in step with the fader', () => {
    host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host);
    act(() => { root!.render(createElement(BakedMoodsLine)); });
    expect(host.textContent).toBe('MOODS UP · baked into the export: Chaos 30 % — 2 lanes in 2 songs. What goes out is what StruKture plays now — pull a fader to 0 to export the keys alone.');
    setChaos(0.6);                                                                       // a MIDI fader: the line and the checks follow
    expect(host.textContent).toContain('Chaos 60 %');
    expect(moodNotes(useLightAct.getState().check!.issues)).toEqual([expect.stringContaining('(60 %)')]);
    setChaos(0);
    expect(host.textContent).toBe('');
    expect(useLightAct.getState().check!.issues).toEqual([]);
  });

  it('the song in view left out of EXPORT ALL: the line counts EXPORT ALL\'s songs and says THIS SONG ONLY apart (0.23.1 U2)', () => {
    host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host);
    act(() => { useLightAct.setState({ skipped: [ids.Fathom] }); });
    act(() => { root!.render(createElement(BakedMoodsLine)); });
    // it read '2 lanes in 2 songs' — Fathom's lane and Strata's, which no one export takes together
    expect(host.textContent).toBe('MOODS UP · baked into the export: Chaos 30 % — EXPORT ALL: 1 lane in Strata; THIS SONG ONLY: Fathom, 1 lane. What goes out is what StruKture plays now — pull a fader to 0 to export the keys alone.');
    expect(host.querySelector('.la-note')!.getAttribute('title')).toBe('Chaos at 30 %: Strata · THIS SONG ONLY — Fathom');
    act(() => { useLightAct.setState({ skipped: [ids.Fathom, ids.Strata] }); });
    expect(host.textContent).toContain('Chaos 30 % — THIS SONG ONLY: Fathom, 1 lane.');
    act(() => { useLightAct.setState({ skipped: [] }); });
    expect(host.textContent).toContain('Chaos 30 % — 2 lanes in 2 songs.');
  });
});
