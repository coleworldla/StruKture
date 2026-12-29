/**
 * LIGHTACT BRIDGE › CREATE LANES [0.59.2] on screen: LightAct's params under their track and layer, tick, CREATE LANES —
 * the way UNREAL BRIDGE and DISGUISE BRIDGE make lanes from theirs. The helper is scripted (a catalog, no keys read).
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { LightActCreateLanes } from './LightActCreateLanes';
import { chooseDestination, closeLightActExport, openLightActExport, readProject, selectSong, setLightActRunner, unbindRow, useLightAct } from '@/engine/lightactStore';
import { float32 } from '@/engine/lightactBake';
import { E, setActiveSong, songDataFor } from '@/engine/state';
import { useApp } from '@/store/app';
import type { Analysis } from '@/engine/analysis';
import type { LaCatalog, LaVariable } from '@/engine/lightactTypes';
import type { HelperRunner } from '@/engine/lightactJob';

const SHA = '5'.repeat(64);
const LA = 'C:/Show/PixelmapTest.la';
const v = (id: number, group: string, name: string, current: number, o: Partial<LaVariable> = {}): LaVariable =>
  ({ id, name, variable_group_id: 1, variable_group_name: group, native_type: 1, curves: [{ id: id + 1, index: 0, native_type: 1 }], import_supported: true, unsupported_reason: null, current_value: current, lightact_keys: { keys: 2, plays: false, varies: false }, ...o } as LaVariable);
const layer = (id: number, name: string, variables: LaVariable[]) => ({ id, name, start_seconds: 0, duration_seconds: 8, runtime_duration_seconds: float32(8), variables });
// the shape of Cole's PixelmapTest.la: a timeline named like the song, a layer a track, no control keyed in LightAct
const catalog = (): LaCatalog => ({
  schema: 'lightact.curve-targets.v1', project_path: LA, project_sha256: SHA, lightact_version: '4.16.5', writer_version: '4.16.5', notes: [],
  groups: [{ id: 1, name: 'Group 1', timelines: [{ id: 2, name: 'pixelmap', tracks: [
    { id: 10, name: 'Track 3', index: 2, layers: [layer(3420, 'Pixel map chaser', [v(3501, 'Chase', 'Opacity', 1), v(3502, 'State', 'S1 level', 0), v(3503, 'Tempo', 'BPM', 120, { import_supported: false, unsupported_reason: 'Only the measured 0..1 Float range is supported.' })])] },
    { id: 11, name: 'Track 4', index: 3, layers: [layer(5266, 'Pixel map strobe', [v(5301, 'Strobe', 'Opacity', 0), v(5302, 'Strobe', 'Flash length', 0.5),
      // a Mapping: points at one of the project's mapping objects, NATIVE_OUTPUT2 now [0.59.3]
      v(5303, 'Render', 'Mapping', 0, { native_type: 89, import_supported: false, unsupported_reason: 'Only existing Float variables are validated.', current_value: null, lightact_keys: null, reference: { options: [{ id: 71, name: 'NATIVE_OUTPUT1' }, { id: 72, name: 'NATIVE_OUTPUT2' }], current: 72 } })])] },
  ] }] }],
} as LaCatalog);
const runner: HelperRunner = {
  available: async () => ({ ok: true }),
  readText: async () => '',
  run: async <T,>(request: Record<string, unknown>) => (request.command === 'catalog' ? catalog()
    : { schema: 'strukture.lightact-bindings-set.v1', project_sha256: SHA, reports: ((request.layer_ids as number[]) ?? [request.layer_id]).map((layer_id) => ({ schema: 'strukture.lightact-bindings.v1', project_sha256: SHA, layer_id, warnings: [], notch_nodes: [], variables: [] })) }) as T,
} as HelperRunner;

let host: HTMLDivElement;
let root: Root;
const song = (name: string) => {
  const i = useApp.getState().addSong({ name, dur: 8, bpm: 120, nEv: 0, source: '' });
  const id = useApp.getState().songs[i].id;
  const d = songDataFor(id);
  d.analysis = { dur: 8, beatDur: 0.5, bpm: 120 } as Analysis;
  d.kfTracks = []; d.paramGroups = []; d.lightactPresets = [];
  return id;
};
beforeEach(async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  setLightActRunner(runner);
  closeLightActExport();
  useLightAct.setState({ sessions: {}, songId: null, skipped: [], catalog: null, preset: null, check: null, error: '' });
  useApp.setState({ songs: [], activeSong: 0 });
  setActiveSong(song('pixelmap'));
  openLightActExport();
  await readProject(LA);
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); });

const render = () => act(async () => root.render(<LightActCreateLanes running={false} />));
const rows = () => [...host.querySelectorAll('.lcl-param')].map((r) => `${r.querySelector('.lcl-pname')!.textContent}${r.classList.contains('off') ? ' (no curve)' : ''}${r.classList.contains('bound') ? ' (bound)' : ''}`);
const button = (text: RegExp) => [...host.querySelectorAll<HTMLElement>('.cbtn')].find((b) => text.test(b.textContent ?? ''))!;
const click = (el: Element) => act(async () => { el.dispatchEvent(new MouseEvent('click', { bubbles: true })); });

describe('CREATE LANES in LIGHTACT BRIDGE', () => {
  it('lists the params under track › layer — what can take a curve; the rest on request, greyed with the reason', async () => {
    await render();
    expect([...host.querySelectorAll('.lcl-layer')].map((l) => `${l.querySelector('.lcl-track')!.textContent} ${l.querySelector('.lcl-lname')!.textContent}`)).toEqual(['T3 Pixel map chaser', 'T4 Pixel map strobe']);
    expect(rows()).toEqual(['Chase › Opacity', 'State › S1 level', 'Strobe › Opacity', 'Strobe › Flash length', 'Render › Mapping']);
    await click(host.querySelector('.lcl-all input')!);
    expect(rows()).toContain('Tempo › BPM (no curve)');
    expect(host.textContent).toContain('Only the measured 0..1 Float range is supported.');
  });

  it('tick, CREATE LANES: one lane per ticked param, named Layer › Param, bound to it — none of them keyed in LightAct', async () => {
    await render();
    expect(button(/^CREATE LANES/).classList.contains('off')).toBe(true);           // nothing ticked yet
    const param = (name: string) => [...host.querySelectorAll('.lcl-param')].find((r) => r.querySelector('.lcl-pname')!.textContent === name)!;
    await click(param('Chase › Opacity'));
    await click(param('Strobe › Flash length'));
    expect(button(/^CREATE LANES/).textContent).toBe('CREATE LANES (2)');
    await click(button(/^CREATE LANES/));
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    expect(E.kfTracks.map((t) => t.name)).toEqual(['Pixel map chaser › Opacity', 'Pixel map strobe › Flash length']);
    expect(useLightAct.getState().preset!.rows.map((r) => r.variableId)).toEqual([3501, 5302]);
    expect(host.querySelector('.lcl-made')!.textContent).toContain('2 lanes made');
    expect(rows()).toEqual(['Chase › Opacity (bound)', 'State › S1 level', 'Strobe › Opacity', 'Strobe › Flash length (bound)', 'Render › Mapping']);
    expect(button(/^CREATE LANES/).textContent).toBe('CREATE LANES');
  });

  it('a Mapping becomes a CHOICE lane: every mapping the project has, the lane on the one it uses now', async () => {
    await render();
    const mapping = [...host.querySelectorAll('.lcl-param')].find((r) => r.querySelector('.lcl-pname')!.textContent === 'Render › Mapping')!;
    expect(mapping.querySelector('.lcl-pval')!.textContent).toBe('NATIVE_OUTPUT2');
    expect(mapping.querySelector('.lcl-chip.choice')!.textContent).toBe('CHOICE · 2');
    expect(mapping.querySelector('.lcl-chip.choice')!.getAttribute('title')).toBe('a CHOICE between NATIVE_OUTPUT1 · NATIVE_OUTPUT2');
    await click(mapping);
    await click(button(/^CREATE LANES/));
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    const lane = E.kfTracks.find((t) => t.name === 'Pixel map strobe › Mapping')!;
    expect(lane).toBeTruthy();
    // two bands, 0–0.5 and 0.5–1: the lane sits in the middle of NATIVE_OUTPUT2's
    expect(E.paramGroups.find((g) => g.label === lane.name)!.components[0].constantValue).toBe(0.75);
    const row = useLightAct.getState().preset!.rows.find((r) => r.sourceTrackId === lane.id)!;
    expect([row.variableId, row.choices]).toEqual([5303, [{ id: 71, name: 'NATIVE_OUTPUT1' }, { id: 72, name: 'NATIVE_OUTPUT2' }]]);
    expect(useLightAct.getState().check!.rows.find((r) => r.row.id === row.id)!.verdict).toBe('choice');
  });

  it('a wide slider shows its real value and range; a colour is one row with its colour, and says which of its values have a lane [0.71.0]', async () => {
    const chaser = useLightAct.getState().catalog!.groups[0].timelines[0].tracks[0].layers[0];
    const value = (id: number, label: string, index: number, current: number) => v(id, 'Look', `Colour ${label}`, current, { curves: [{ id, index: 0, native_type: 1 }], component_of: { variable_id: 3600, name: 'Colour', kind: 'color', label, index, count: 3 } });
    chaser.variables.push(v(3510, 'Look', 'Orbit', 90, { range: { min: -180, max: 180, whole: false } }), value(3601, 'R', 0, 1), value(3602, 'G', 1, 0.5), value(3603, 'B', 2, 0));
    await render();
    const row = (name: string) => [...host.querySelectorAll('.lcl-param')].find((r) => r.querySelector('.lcl-pname')!.textContent === name)!;
    expect([row('Look › Orbit').querySelector('.lcl-pval')!.textContent, row('Look › Orbit').querySelector('.lcl-chip.range')!.textContent]).toEqual(['90', '-180 to 180']);
    expect(row('Look › Colour').querySelector('.lcl-pval')!.textContent).toBe('#ff8000');
    expect((row('Look › Colour').querySelector('.lcl-swatch') as HTMLElement).style.background).toBe('rgb(255, 128, 0)');
    expect(row('Look › Colour').querySelector('.lcl-chip.color')!.textContent).toBe('COLOR · R G B');
    await click(row('Look › Colour'));
    expect(button(/^CREATE LANES/).textContent).toBe('CREATE LANES (3)');
    await click(button(/^CREATE LANES/));
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    expect(E.kfTracks.map((t) => t.name)).toEqual(['Pixel map chaser › Colour R', 'Pixel map chaser › Colour G', 'Pixel map chaser › Colour B']);
    expect(rows()).toContain('Look › Colour (bound)');
    await act(async () => { unbindRow(useLightAct.getState().preset!.rows[1].id); });
    expect(row('Look › Colour').textContent).toContain('G has no lane');
  });

  it('two ticks before the list re-renders both count', async () => {
    await render();
    const param = (name: string) => [...host.querySelectorAll('.lcl-param')].find((r) => r.querySelector('.lcl-pname')!.textContent === name)!;
    await act(async () => { param('Strobe › Opacity').dispatchEvent(new MouseEvent('click', { bubbles: true })); param('Strobe › Flash length').dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    expect(button(/^CREATE LANES/).textContent).toBe('CREATE LANES (2)');
  });

  it('a song in view that is not the open one: CREATE LANES waits, and OPEN <song> is offered', async () => {
    const other = song('encore');
    await selectSong(other);
    // no timeline carries its name: pick the pixelmap one, as the DESTINATION row does
    await chooseDestination({ ...useLightAct.getState().preset!.destination, groupId: 1, timelineId: 2 });
    await render();
    expect(rows()).toHaveLength(5);
    expect(button(/^OPEN ENCORE$/)).toBeTruthy();
    const create = button(/^CREATE LANES/);
    expect(create.classList.contains('off')).toBe(true);
    expect(create.getAttribute('data-help-disabled')).toContain('OPEN encore first');
  });
});
