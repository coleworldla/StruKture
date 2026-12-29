/**
 * EVERY CONTROL TAKES A LANE [0.71.0]: a slider of any range, a whole number, each value of a colour or a size. A lane
 * stays 0 to 1; what LightAct makes of it is the control's own range, shown wherever the control is.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { laneValueOf, rangeText, valueText } from './lightactExport';
import { bindRow, closeLightActExport, createLightActLanes, lightActParams, openLightActExport, readProject, setLightActRunner, unbindRow, useLightAct } from './lightactStore';
import { handleMcpRequest } from './mcp';
import { float32 } from './lightactBake';
import { hasStrip } from './parameterGroups';
import { undo } from './notes';
import { E, setActiveSong, songDataFor } from './state';
import { useApp } from '@/store/app';
import { clearLog, logEntries } from '@/log/log';
import type { Analysis } from './analysis';
import type { LaCatalog, LaVariable } from './lightactTypes';
import type { HelperRunner } from './lightactJob';

const SHA = '8'.repeat(64);
const LA = 'C:/Show/Northline.la';
const v = (id: number, name: string, current: number, o: Partial<LaVariable> = {}): LaVariable =>
  ({ id, name, variable_group_id: 1, variable_group_name: 'TD Looks', native_type: 1, curves: [{ id: id + 1, index: 0, native_type: 1 }], import_supported: true, unsupported_reason: null, current_value: current, lightact_keys: { keys: 2, plays: false, varies: false }, ...o });
/** one value of a colour or a size, as the helper lists it: its id is its curve's */
const part = (id: number, of: number, name: string, label: string, index: number, count: number, current: number, o: Partial<LaVariable> = {}): LaVariable =>
  v(id, `${name} ${label}`, current, { curves: [{ id, index: 0, native_type: 1 }], component_of: { variable_id: of, name, kind: 'RGBA'.includes(label) ? 'color' : 'vector', label, index, count }, ...o });
const whole = { min: 1, max: 30720, whole: true };
const variables = (): LaVariable[] => [
  v(100, 'Orbit', 90, { range: { min: -180, max: 180, whole: false } }),
  v(110, 'Width', 1920, { native_type: 2, range: { min: 256, max: 3840, whole: true } }),
  part(121, 120, 'Colour', 'R', 0, 3, 0.25), part(122, 120, 'Colour', 'G', 1, 3, 0.5), part(123, 120, 'Colour', 'B', 2, 3, 1),
  part(131, 130, 'Tint', 'R', 0, 4, 0.1), part(132, 130, 'Tint', 'G', 1, 4, 0.2), part(133, 130, 'Tint', 'B', 2, 4, 0.3), part(134, 130, 'Tint', 'A', 3, 4, 1),
  part(141, 140, 'Resolution', 'X', 0, 2, 1920, { range: whole }), part(142, 140, 'Resolution', 'Y', 1, 2, 1080, { range: whole }),
];
const catalog = (): LaCatalog => ({
  schema: 'lightact.curve-targets.v1', project_path: LA, project_sha256: SHA, lightact_version: '4.18.0', writer_version: '4.18.0', notes: [],
  groups: [{ id: 1, name: 'Songs', timelines: [{ id: 2, name: 'glass harbor', tracks: [{ id: 10, name: 'Track 1', index: 0,
    layers: [{ id: 400, name: 'Looks', start_seconds: 0, duration_seconds: 8, runtime_duration_seconds: float32(8), variables: variables() }] }] }] }],
} as LaCatalog);
let keys: Record<number, [number, number, number][]> = {};
const runner: HelperRunner = {
  available: async () => ({ ok: true }),
  readText: async () => '',
  run: async <T,>(request: Record<string, unknown>) => {
    if (request.command === 'catalog') return catalog() as T;
    if (request.command === 'curve-keys') return { controls: (request.variable_ids as number[]).map((id) => ({ variable_id: id, curve_id: id, layer_id: 400, layer_start_seconds: 0, layer_seconds: 8, plays: true, keys: keys[id] ?? [], unmeasured_modes: [] })) } as T;
    return { schema: 'strukture.lightact-bindings-set.v1', project_sha256: SHA, reports: ((request.layer_ids as number[]) ?? [request.layer_id]).map((layer_id) => ({ schema: 'strukture.lightact-bindings.v1', project_sha256: SHA, layer_id, warnings: [], notch_nodes: [], variables: [] })) } as T;
  },
} as HelperRunner;

beforeEach(async () => {
  clearLog();
  keys = {};
  setLightActRunner(runner);
  closeLightActExport();
  useLightAct.setState({ sessions: {}, songId: null, skipped: [], catalog: null, preset: null, check: null, error: '' });
  useApp.setState({ songs: [], activeSong: 0 });
  const i = useApp.getState().addSong({ name: 'glass harbor', dur: 8, bpm: 120, nEv: 0, source: '' });
  const id = useApp.getState().songs[i].id;
  const d = songDataFor(id);
  d.analysis = { dur: 8, beatDur: 0.5, bpm: 120, beats: [0], downbeats: [0], sections: [], totalBeats: 16 } as unknown as Analysis;
  d.kfTracks = []; d.paramGroups = []; d.lightactPresets = [];
  setActiveSong(id);
  openLightActExport();
  await readProject(LA);
});

const constants = () => E.paramGroups.map((g) => [g.label, g.kind, g.components.map((c) => Number(c.constantValue.toFixed(4)))]);
const bound = () => useLightAct.getState().preset!.rows.map((r) => [E.kfTracks.find((t) => t.id === r.sourceTrackId)?.name, r.variableId, r.curveId]);
const param = (name: string) => lightActParams().find((p) => p.v.name === name)!;

describe('a control\'s range', () => {
  it('a lane holds a share of it; the panel shows the real value and the range', () => {
    const orbit = variables()[0], width = variables()[1], plain = v(1, 'Opacity', 0.35);
    expect([laneValueOf(orbit), laneValueOf(width), laneValueOf(plain)]).toEqual([0.75, (1920 - 256) / (3840 - 256), 0.35]);
    expect([valueText(orbit), valueText(width), valueText(plain)]).toEqual(['90', '1920', '0.35']);
    expect([rangeText(orbit), rangeText(width), rangeText(plain)]).toEqual(['-180 to 180', '256 to 3840', '']);
    expect(laneValueOf(v(1, 'x', 500, { range: { min: 0, max: 100, whole: false } }))).toBe(1);           // held inside it
    expect(valueText(v(1, 'x', 0.123456, { range: { min: 0, max: 4, whole: false } }))).toBe('0.123');
  });
});

describe('CREATE LANES', () => {
  it('lists a colour once, with its values', () => {
    expect(lightActParams().map((p) => [p.name, p.v.id, p.parts.map((x) => x.v.id)])).toEqual([
      ['Looks › Orbit', 100, [100]], ['Looks › Width', 110, [110]], ['Looks › Colour', 120, [121, 122, 123]], ['Looks › Tint', 130, [131, 132, 133, 134]], ['Looks › Resolution', 140, [141, 142]]]);
  });

  it('a wide slider and a whole number start where the show has them, as a share of the range', async () => {
    expect(await createLightActLanes([100, 110])).toBe(2);
    expect(constants()).toEqual([['Looks › Orbit', 'float', [0.75]], ['Looks › Width', 'float', [0.4643]]]);
    expect(bound()).toEqual([['Looks › Orbit', 100, 101], ['Looks › Width', 110, 111]]);
    expect(logEntries().some((e) => e.msg.includes('"Looks › Orbit" at 90'))).toBe(true);
  });

  it('a colour is one parameter with its colour strip on, and a lane for each of its values', async () => {
    expect(await createLightActLanes([120, 130, 140])).toBe(9);
    expect(constants()).toEqual([['Looks › Colour', 'vec3', [0.25, 0.5, 1]], ['Looks › Tint', 'color', [0.1, 0.2, 0.3, 1]], ['Looks › Resolution', 'vec2', [0.0625, 0.0351]]]);
    expect(E.paramGroups.map(hasStrip)).toEqual([true, true, false]);
    expect(E.kfTracks.map((t) => t.name)).toEqual(['Looks › Colour R', 'Looks › Colour G', 'Looks › Colour B', 'Looks › Tint R', 'Looks › Tint G', 'Looks › Tint B', 'Looks › Tint A', 'Looks › Resolution X', 'Looks › Resolution Y']);
    expect(bound().map((b) => b[1])).toEqual([121, 122, 123, 131, 132, 133, 134, 141, 142]);
    expect(useLightAct.getState().check!.issues.filter((i) => i.severity === 'error')).toEqual([]);         // nothing to state before it goes out
    expect(lightActParams().filter((p) => p.lane).map((p) => p.name)).toEqual(['Looks › Colour', 'Looks › Tint', 'Looks › Resolution']);
    undo();
    expect(E.kfTracks).toEqual([]);                                                                             // one step
  });

  it('one value of a colour can be made alone, and the rest later', async () => {
    expect(await createLightActLanes([122])).toBe(1);
    expect(constants()).toEqual([['Looks › Colour G', 'float', [0.5]]]);
    expect(param('Colour').lane).toBeNull();
    expect(param('Colour').parts.map((x) => x.lane)).toEqual([null, 'Looks › Colour G', null]);
    expect(await createLightActLanes([120])).toBe(2);
    expect(bound().map((b) => b.slice(0, 2))).toEqual([['Looks › Colour G', 122], ['Looks › Colour R', 121], ['Looks › Colour B', 123]]);
    expect(param('Colour').lane).toBe('Looks › Colour R, Looks › Colour G, Looks › Colour B');
  });

  it('brings the keys LightAct plays on each value', async () => {
    keys = { 121: [[0, 0, 1], [1, 1, 0]] };
    useLightAct.getState().catalog!.groups[0].timelines[0].tracks[0].layers[0].variables.find((x) => x.id === 121)!.lightact_keys = { keys: 2, plays: true, varies: true };
    expect(param('Colour').keys).toBe(2);
    await createLightActLanes([120]);
    expect(E.kfTracks.map((t) => t.keys.length)).toEqual([2, 0, 0]);
  });
});

describe('BINDINGS', () => {
  it('says what the lane\'s 0 to 1 is in LightAct', async () => {
    await createLightActLanes([100, 110]);
    expect(useLightAct.getState().check!.rows.map((r) => r.text.split(' · ').pop())).toEqual(['the lane\'s 0 to 1 is -180 to 180 there', 'the lane\'s 0 to 1 is 256 to 3840 there, in whole numbers']);
  });

  it('any lane can go to one value of a colour', async () => {
    await createLightActLanes([100]);
    unbindRow(useLightAct.getState().preset!.rows[0].id);
    bindRow(E.kfTracks[0].id, 134);
    expect(bound()).toEqual([['Looks › Orbit', 134, 134]]);
  });
});

describe('the models\' tools', () => {
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const r = (await handleMcpRequest('tools/call', { name, arguments: args })) as { content: { text: string }[]; isError: boolean };
    return r.isError ? r.content[0].text : JSON.parse(r.content[0].text);
  };
  it('list ranges, and a colour with each of its values', async () => {
    const list = (await call('lightact_inspect')).tracks[0].layers[0].params;
    expect(list[0]).toEqual({ id: 100, param: 'TD Looks › Orbit', laneName: 'Looks › Orbit', kind: 'value', value: 90, range: { min: -180, max: 180 }, lane: null, canMakeLane: true });
    expect(list[1].range).toEqual({ min: 256, max: 3840, wholeNumbers: true });
    expect(list[2]).toMatchObject({ id: 120, kind: 'color', canMakeLane: true, values: [{ id: 121, name: 'Colour R', value: 0.25, lane: null }, { id: 122, name: 'Colour G', value: 0.5, lane: null }, { id: 123, name: 'Colour B', value: 1, lane: null }] });
  });
  it('make a colour\'s lanes, one value\'s lane, and bind a lane to one value', async () => {
    expect((await call('lightact_create_lanes', { create: [{ param: 'Colour' }, { param: 'Tint A' }] })).created).toEqual(['Looks › Colour R', 'Looks › Colour G', 'Looks › Colour B', 'Looks › Tint A']);
    const r = await call('lightact_create_lanes', { links: [{ lane: 'Looks › Tint A', param: 'Tint' }, { lane: 'Looks › Tint A', param: 'Tint R' }] });
    expect(r.linked).toEqual(['Looks › Tint A → Looks › Tint R']);
    expect(r.problems).toEqual(['Looks › Tint holds 4 values and a lane drives one: name Tint R, Tint G, Tint B or Tint A']);
  });
});
