/**
 * KEYS FROM LIGHTACT [0.57.0] in the store: + LANE FROM A CONTROL… starts the lane from the keys LightAct plays on the
 * control, ⇣ KEYS FROM LIGHTACT puts them on a bound lane — each one undo step, each said in the LOG, nothing written to
 * LightAct. The helper is scripted: its `curve-keys` answers as scripts/lightact/la_curve_keys.py does.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { bindRow, closeLightActExport, createLaneFromControl, createLightActLanes, keysFromLightAct, lightActParams, openLightActExport, readProject, setLightActRunner, useLightAct } from './lightactStore';
import { float32 } from './lightactBake';
import { E, setActiveSong, songDataFor, type KfTrack } from './state';
import { undo } from './notes';
import { useApp } from '@/store/app';
import { clearLog, logEntries } from '@/log/log';
import type { Analysis } from './analysis';
import type { LaCatalog, LaVariable } from './lightactTypes';
import { HelperError, type HelperRunner } from './lightactJob';
import type { LaControlKeys } from './lightactKeys';

const BUILD = '4.16.5-0-g99f45723d';
const SHA = '5'.repeat(64);
const LA = 'C:/Show/Show.la';
// Render › Opacity keyed by hand in LightAct: endpoints mode 0, a Linear key, a Stepped key — and played (InputSource 3)
const HAND: [number, number, number][] = [[0, 0.5, 0], [0.25, 0.8, 1], [0.5, 0.2, 2], [1, 0.9, 0]];

const variable = (id: number, name: string, keys: LaVariable['lightact_keys'], current = 0.3): LaVariable =>
  ({ id, name, variable_group_id: 102, variable_group_name: 'Render', native_type: 1, curves: [{ id: id + 1, index: 0, native_type: 1 }], import_supported: true, unsupported_reason: null, current_value: current, lightact_keys: keys });
const catalog = (): LaCatalog => ({
  schema: 'lightact.curve-targets.v1', project_path: LA, project_sha256: SHA, lightact_version: BUILD, writer_version: BUILD, notes: [],
  groups: [{ id: 749, name: 'Show', timelines: [{ id: 763, name: 'Anchor', tracks: [{ id: 7630, name: 'Track 1', index: 0, layers: [{
    id: 7631, name: 'Clip', start_seconds: 0, duration_seconds: 8, runtime_duration_seconds: float32(8),
    variables: [{ ...variable(7001, 'Opacity', { keys: 4, plays: true, varies: true }), import_supported: supported, unsupported_reason: supported ? null : 'Curve timing on layers with nonzero start has not been validated.' }, variable(7003, 'Volume', { keys: 2, plays: false, varies: false }, 0.65)],
  }] }, { id: 7640, name: 'Track 2', index: 1, layers: [{
    id: 7641, name: 'Logo', start_seconds: 0, duration_seconds: 8, runtime_duration_seconds: float32(8),
    variables: [variable(7005, 'Opacity', { keys: 2, plays: true, varies: true })],
  }] }] }] }],
} as LaCatalog);

let keysAsked: unknown[] = [];
let stale = false;
let layerStart: number | null = 0;
let supported = true;
const scripted: HelperRunner = {
  available: async () => ({ ok: true }),
  readText: async () => '',
  run: async <T,>(request: Record<string, unknown>) => {
    if (request.command === 'catalog') return catalog() as T;
    if (request.command === 'curve-keys') {
      keysAsked.push(request);
      if (stale) throw new HelperError('STALE_PROJECT', 'Show.la was saved again since it was read - REFRESH, then read the keys.');
      const controls: LaControlKeys[] = (request.variable_ids as number[]).map((id) => ({ variable_id: id, curve_id: id + 1, layer_id: id === 7005 ? 7641 : 7631, layer_start_seconds: layerStart, layer_seconds: 8, plays: true, keys: id === 7005 ? [[0, 0, 0], [1, 1, 0]] : HAND, unmeasured_modes: [] }));
      return { schema: 'strukture.lightact-curve-keys.v1', project_sha256: SHA, controls } as T;
    }
    return { schema: 'strukture.lightact-bindings-set.v1', project_sha256: SHA, reports: ((request.layer_ids as number[]) ?? [request.layer_id]).map((layer_id) => ({ schema: 'strukture.lightact-bindings.v1', project_sha256: SHA, layer_id, warnings: [], notch_nodes: [], variables: [] })) } as T;
  },
} as HelperRunner;

const msgs = () => logEntries().filter((e) => e.src === 'keyframes').map((e) => e.msg);
const laneOf = (id: string) => E.kfTracks.find((t) => t.id === id);
const OWN: KfTrack = { id: 'own', name: 'fade', addr: '', color: '#fff', smooth: true, keys: [[0, 0.2], [8, 0.8]] };
// 120 BPM, an 8 s layer: 0.25 → 2 s → beat 4, 0.5 → beat 8, 1 → beat 16
const AS_LANE = [[0, 0.5, 'linear'], [4, 0.8, 'linear'], [8, 0.2, 'stepped'], [16, 0.9, 'linear']];

beforeEach(async () => {
  setLightActRunner(scripted);
  closeLightActExport();
  useLightAct.setState({ sessions: {}, songId: null, skipped: [], catalog: null, preset: null, check: null, error: '' });
  clearLog();
  keysAsked = [];
  stale = false;
  layerStart = 0;
  supported = true;
  useApp.setState({ songs: [], activeSong: 0 });
  const i = useApp.getState().addSong({ name: 'Anchor', dur: 8, bpm: 120, nEv: 0, source: '' });
  const id = useApp.getState().songs[i].id;
  const d = songDataFor(id);
  d.analysis = { dur: 8, beatDur: 0.5, bpm: 120 } as Analysis;
  d.kfTracks = [{ ...OWN, keys: OWN.keys.map((k) => [...k] as typeof k) }];
  d.paramGroups = [];
  d.lightactPresets = [];
  setActiveSong(id);
  openLightActExport();
  await readProject(LA);
});

describe('+ LANE FROM A CONTROL… with LightAct\'s keys', () => {
  it('a control LightAct plays a curve on: the lane takes its keys, on the song\'s beats, bound — one undo step', async () => {
    const before = E.kfTracks.length;
    const lane = await createLaneFromControl(7001);
    expect(lane).toBeTruthy();
    expect(keysAsked).toEqual([{ command: 'curve-keys', project: LA, variable_ids: [7001], expected_sha256: SHA }]);
    expect(laneOf(lane!)!.keys).toEqual(AS_LANE);
    expect(useLightAct.getState().preset!.rows.some((r) => r.sourceTrackId === lane && r.variableId === 7001)).toBe(true);
    expect(msgs().some((m) => m.includes('with the keys LightAct plays on it · 4 keys · 1 stepped'))).toBe(true);
    // Ctrl+Z: the lane goes, keys and all
    expect(undo()).toBe(true);
    expect(laneOf(lane!)).toBeUndefined();
    expect(E.kfTracks.length).toBe(before);
  });

  it('a control whose curve LightAct does not play: the lane starts at the saved value, and no keys are read', async () => {
    const lane = await createLaneFromControl(7003);
    expect(keysAsked).toEqual([]);
    expect(laneOf(lane!)!.keys).toEqual([]);
    expect(msgs().some((m) => m.includes('constant 0.650 until it is keyed'))).toBe(true);
  });

  it('the project saved again since it was read: the lane starts at the saved value, and the LOG says why', async () => {
    stale = true;
    const lane = await createLaneFromControl(7001);
    expect(laneOf(lane!)!.keys).toEqual([]);
    expect(msgs().some((m) => m.includes('LightAct keys of Opacity not read') && m.includes('REFRESH'))).toBe(true);
    expect(useLightAct.getState().error).toContain('saved again');
  });
});

describe('⇣ KEYS FROM LIGHTACT on a bound lane', () => {
  it('replaces the lane\'s keys with LightAct\'s — one undo step puts them back', async () => {
    bindRow('own', 7001);
    const row = useLightAct.getState().preset!.rows.find((r) => r.sourceTrackId === 'own')!;
    expect(await keysFromLightAct(row.id)).toBe(true);
    expect(laneOf('own')!.keys).toEqual(AS_LANE);
    expect(msgs().some((m) => m.includes('"fade" takes the keys LightAct plays on Render › Opacity (id 7001)') && m.includes('the 2 keys it had replaced'))).toBe(true);
    expect(undo()).toBe(true);
    expect(laneOf('own')!.keys).toEqual(OWN.keys);
  });

  it('a control LightAct plays no curve on offers nothing to read', async () => {
    bindRow('own', 7003);
    const row = useLightAct.getState().preset!.rows.find((r) => r.sourceTrackId === 'own')!;
    expect(await keysFromLightAct(row.id)).toBe(false);
    expect(keysAsked).toEqual([]);
    expect(laneOf('own')!.keys).toEqual(OWN.keys);
  });

  it('a stale project leaves the lane as it was', async () => {
    bindRow('own', 7001);
    const row = useLightAct.getState().preset!.rows.find((r) => r.sourceTrackId === 'own')!;
    stale = true;
    expect(await keysFromLightAct(row.id)).toBe(false);
    expect(laneOf('own')!.keys).toEqual(OWN.keys);
    expect(msgs().some((m) => m.includes('the lane is left as it was'))).toBe(true);
  });
});

describe('only what the export can write back', () => {
  it('a layer moved off the timeline\'s start since the bindings were made: its keys are not placed early on the song', async () => {
    bindRow('own', 7001);
    const row = useLightAct.getState().preset!.rows.find((r) => r.sourceTrackId === 'own')!;
    layerStart = 12;
    expect(await keysFromLightAct(row.id)).toBe(false);
    expect(laneOf('own')!.keys).toEqual(OWN.keys);
    expect(msgs().some((m) => m.includes('its layer starts 12 s into the timeline'))).toBe(true);
  });

  it('a control the export cannot write (the catalog says so) is never read', async () => {
    supported = false;
    await readProject(LA);
    bindRow('own', 7001);
    const row = useLightAct.getState().preset!.rows.find((r) => r.sourceTrackId === 'own');
    if (row) expect(await keysFromLightAct(row.id)).toBe(false);
    expect(await createLaneFromControl(7001)).toBeNull();
    expect(keysAsked).toEqual([]);
    expect(laneOf('own')!.keys).toEqual(OWN.keys);
  });

  it('a project read at the same time waits its turn: the lane is made and stays bound', async () => {
    const [, lane] = await Promise.all([readProject(LA), createLaneFromControl(7001)]);
    expect(lane).toBeTruthy();
    expect(laneOf(lane!)!.keys).toEqual(AS_LANE);
    expect(useLightAct.getState().preset!.rows.some((r) => r.sourceTrackId === lane && r.variableId === 7001)).toBe(true);
    expect(useLightAct.getState().busy).toBe('');
  });
});

/**
 * CREATE LANES [0.59.2]: LightAct's params listed under their track and layer, as UNREAL and DISGUISE list theirs; the
 * ticked ones become lanes — keyed or not. It replaced ⇣ LANES FROM LIGHTACT, which only took controls LightAct already
 * played keys on (in Cole's PixelmapTest.la: none of 40, so it stayed grey) and + LANE FROM A CONTROL… (one a click).
 */
describe('CREATE LANES: the params of the timeline, ticked, become lanes', () => {
  it('lists every control under its track and layer — its lane name, the keys LightAct plays, the lane that drives it', () => {
    bindRow('own', 7003);
    expect(lightActParams().map((p) => [p.tl.trackNumber, p.name, p.keys, p.lane, p.why])).toEqual([
      [1, 'Clip › Opacity', 4, null, ''],
      [1, 'Clip › Volume', 0, 'fade', ''],
      [2, 'Logo › Opacity', 2, null, ''],
    ]);
  });

  it('a lane per ticked param — keyed ones with LightAct\'s keys, the others at the saved value — bound, in ONE undo step', async () => {
    const before = E.kfTracks.length;
    expect(await createLightActLanes([7001, 7003, 7005])).toBe(3);
    // only the params LightAct plays keys on are read, in one helper call
    expect(keysAsked).toEqual([{ command: 'curve-keys', project: LA, variable_ids: [7001, 7005], expected_sha256: SHA }]);
    const lane = (name: string) => E.kfTracks.find((t) => t.name === name)!;
    expect(lane('Clip › Opacity').keys).toEqual(AS_LANE);
    expect(lane('Logo › Opacity').keys).toEqual([[0, 0, 'linear'], [16, 1, 'linear']]);
    expect(lane('Clip › Volume').keys).toEqual([]);                                   // no curve in LightAct: its saved 0.65, constant
    expect(E.paramGroups.find((g) => g.label === 'Clip › Volume')!.components[0].constantValue).toBe(0.65);
    const rows = useLightAct.getState().preset!.rows;
    expect(['Clip › Opacity', 'Clip › Volume', 'Logo › Opacity'].map((n) => rows.find((r) => r.sourceTrackId === lane(n).id)?.variableId)).toEqual([7001, 7003, 7005]);
    expect(lightActParams().every((p) => p.lane === p.name)).toBe(true);             // each param now shows its lane
    expect(msgs().some((m) => m.startsWith('CREATE LANES: 3 lanes made from') && m.includes('"Clip › Opacity" 4 keys') && m.includes('"Clip › Volume" at 0.65') && m.includes('one undo step'))).toBe(true);
    // Ctrl+Z: all three go at once
    expect(undo()).toBe(true);
    expect(E.kfTracks.length).toBe(before);
  });

  it('a param LightAct plays no keys on needs no helper call: CREATE LANES works on a show never keyed in LightAct', async () => {
    expect(await createLightActLanes([7003])).toBe(1);
    expect(keysAsked).toEqual([]);
    expect(E.kfTracks.some((t) => t.name === 'Clip › Volume')).toBe(true);
  });

  it('a param a lane drives already, or one the export cannot write, is left out and said — the rest are made', async () => {
    bindRow('own', 7001);
    expect(await createLightActLanes([7001, 7005])).toBe(1);
    expect(keysAsked).toEqual([{ command: 'curve-keys', project: LA, variable_ids: [7005], expected_sha256: SHA }]);
    expect(laneOf('own')!.keys).toEqual(OWN.keys);
    expect(msgs().some((m) => m.includes('left out: Clip › Opacity (fade drives it already)'))).toBe(true);
    supported = false;
    await readProject(LA);
    useLightAct.getState().preset!.rows.length = 0;                                  // nothing bound: only the writer's no is left
    expect(lightActParams().find((p) => p.v.id === 7001)!.why).toContain('nonzero start');
    expect(await createLightActLanes([7001])).toBe(0);
    expect(msgs().at(-1)).toContain('CREATE LANES: no lane made — Clip › Opacity (Curve timing on layers with nonzero start');
  });

  it('a name a lane of the song has already takes the param\'s id', async () => {
    E.kfTracks.push({ id: 'taken', name: 'Clip › Volume', addr: '', color: '#fff', smooth: true, keys: [] });
    expect(await createLightActLanes([7003])).toBe(1);
    expect(E.kfTracks.some((t) => t.name === 'Clip › Volume 7003')).toBe(true);
  });

  it('the project saved again since it was read: no lane, and the LOG says why', async () => {
    stale = true;
    const before = E.kfTracks.length;
    expect(await createLightActLanes([7001, 7003])).toBe(0);
    expect(E.kfTracks.length).toBe(before);
    expect(msgs().some((m) => m.startsWith('CREATE LANES: the keys LightAct plays were not read') && m.includes('REFRESH'))).toBe(true);
  });
});
