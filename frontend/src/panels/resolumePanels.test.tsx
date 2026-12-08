import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ResolumeBrowserPanel, RESOLUME_SOURCE_MIME } from './ResolumeBrowser';
import { ResolumeTimelinePanel } from './ResolumeTimeline';
import { E, setActiveSong, songDataFor } from '@/engine/state';
import type { Analysis } from '@/engine/analysis';
import { addClipPlacement, addEffectWindow, addRow, getTimeline, setResolumeCatalogForTesting, setResolumeTimelineSelection, useResolumeTimeline } from '@/engine/resolumeTimeline';
import type { ResolumeCatalog, ResolumeClipPlacement } from '@/engine/resolumeTimelineTypes';
import { clearHistory, undo } from '@/engine/notes';
import { useApp } from '@/store/app';
import { useTransport } from '@/engine/clock';

const bridge = vi.hoisted(() => ({ invoke: vi.fn(async (_name: string, _args?: unknown[]) => ({ ok: true, status: 404, body: '' })) }));
vi.mock('@/bridge/juce', async (actual) => ({ ...await actual<object>(), invoke: bridge.invoke, isNative: () => false }));

let root: Root;
let host: HTMLDivElement;
const analysis = { dur: 60, bpm: 120, beatDur: .5, totalBeats: 120, sections: [{ name: 'VERSE', start: 0, end: 30, color: '#7dd8ff' }], tempoMap: undefined } as Analysis;
function catalog(): ResolumeCatalog {
  return {
    compositionId: 'composition', name: 'Test show', deckId: 'deck', deckName: 'Main deck', decks: [{ id: 'deck', name: 'Main deck', selected: true }], fetchedAt: 0,
    layers: [{ id: 'layer2', name: 'Background', index: 2, parameterIds: [], effectIds: ['layerfx'] }], columns: [{ id: 'col4', name: 'Chorus', index: 4 }],
    clips: [{ id: 'clip', name: 'Prism tunnel', index: 4, deckId: 'deck', layerId: 'layer2', columnId: 'col4', layerName: 'Background', columnName: 'Chorus', layerIndex: 2, columnIndex: 4, durationSec: 8, transportType: 'Timeline', schedulable: true, parameterIds: ['opacity', 'animated'], effectIds: [] }],
    effects: [{ id: 'compfx', name: 'Exposure', index: 1, ownerKind: 'composition', ownerId: 'composition', path: 'video/effects/exposure', parameterIds: ['exposure'], bypassParameterId: 'bypass' }, { id: 'layerfx', name: 'Layer blur', index: 1, ownerKind: 'layer', ownerId: 'layer2', path: 'video/effects/blur', parameterIds: [] }],
    parameters: [{ id: 'opacity', name: 'opacity', label: 'Opacity', valueType: 'ParamRange', value: .65, min: 0, max: 1, units: '', static: true, supported: true, owner: { kind: 'clip', id: 'clip' }, propertyPath: 'video/opacity' }, { id: 'animated', name: 'scale', label: 'Scale', valueType: 'ParamRange', value: .5, min: 0, max: 1, static: false, supported: false, unavailableReason: 'Animated in Arena — switch to Static', owner: { kind: 'clip', id: 'clip' }, propertyPath: 'video/scale' }, { id: 'exposure', name: 'amount', label: 'Exposure amount', valueType: 'ParamRange', value: .2, min: 0, max: 1, static: true, supported: true, owner: { kind: 'effect', id: 'compfx' }, propertyPath: 'amount' }],
  };
}
function mount(node = <><ResolumeBrowserPanel /><ResolumeTimelinePanel /></>) { act(() => root.render(node)); }
function button(text: string): HTMLButtonElement { const result = [...host.querySelectorAll('button')].find((b) => b.textContent === text); if (!result) throw new Error(`Missing button ${text}`); return result; }
function click(el: HTMLElement) { act(() => el.click()); }
function drag(el: Element, payload?: object, kind = 'drop') {
  const values = new Map<string, string>();
  if (payload) values.set(RESOLUME_SOURCE_MIME, JSON.stringify(payload));
  const event = new MouseEvent(kind, { bubbles: true, cancelable: true, clientX: 200 });
  const transfer = { types: [...values.keys()], effectAllowed: '', getData: (key: string) => values.get(key) || '', setData: (key: string, value: string) => values.set(key, value) };
  Object.defineProperty(event, 'dataTransfer', { value: transfer });
  act(() => el.dispatchEvent(event));
  return values;
}
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host);
  songDataFor('resolume-ui').analysis = analysis; setActiveSong('resolume-ui'); E.A = analysis;
  E.kfTracks = []; E.paramGroups = []; songDataFor('resolume-ui').kfTracks = E.kfTracks; songDataFor('resolume-ui').paramGroups = E.paramGroups; songDataFor('resolume-ui').resolume = undefined;
  useApp.setState({ ready: true }); useTransport.setState({ playing: false, dur: 60 });
  useResolumeTimeline.setState({ host: '127.0.0.1', port: 8080, live: false, busy: false, status: null, error: '', selectedRowId: null, selectedClipId: null, selectedLayerId: null, selectedPlacementId: null, selectedEffectId: null, selectedWindowId: null, selectedParameterId: null });
  setResolumeCatalogForTesting(catalog()); bridge.invoke.mockReset();
  bridge.invoke.mockImplementation(async (name, args) => {
    if (name !== 'httpRequest') return { ok: true, status: 404, body: '' };
    const request = args?.[0] as { method?: string; url?: string } | undefined;
    if (request?.method !== 'GET') throw new Error('Resolume UI tests permit read-only HTTP requests only.');
    const path = new URL(request.url!).pathname;
    if (/^\/api\/v1\/parameter\/by-id\/[^/]+\/phase-source$/.test(path)) return { ok: true, status: 200, body: '{"phase_source":"static"}' };
    const match = /^\/api\/v1\/parameter\/by-id\/([^/]+)$/.exec(path);
    const parameter = match && useResolumeTimeline.getState().catalog?.parameters.find((p) => p.id === decodeURIComponent(match[1]));
    return parameter ? { ok: true, status: 200, body: JSON.stringify({ id: parameter.id, valuetype: parameter.valueType, value: parameter.value, min: parameter.min, max: parameter.max }) } : { ok: true, status: 404, body: '' };
  });
  clearHistory();
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ left: 0, right: 600, top: 0, bottom: 50, width: 600, height: 50, x: 0, y: 0, toJSON() {} });
});
afterEach(() => { act(() => root.unmount()); host.remove(); clearHistory(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('separate Resolume dock panels', () => {
  it('shows native clip coordinates, keeps LIVE off and never mounts another keyframe editor', () => {
    mount();
    expect(host.textContent).toContain('LAYER 2 · COLUMN 4 · Chorus');
    expect(host.querySelector('.kf-body')).toBeNull();
    expect(button('LIVE OFF').disabled).toBe(true);
    expect(useResolumeTimeline.getState().live).toBe(false);
    expect(bridge.invoke).not.toHaveBeenCalled();
  });

  it('BACKUP [0.43.0] X7: the CONNECT form passes the STANDBY guard (read-only), the rest of the panel does not', () => {
    mount();
    const form = host.querySelector('form.rzb-connect');
    expect(form?.hasAttribute('data-standby-ok')).toBe(true);
    expect(host.querySelectorAll('[data-standby-ok]')).toHaveLength(1);
  });

  it('transfers the selected repeated clip placement into ordinary independent KEYFRAMES lanes', async () => {
    const row = addRow('Visuals')!;
    const first = addClipPlacement('clip', row, 4)!;
    const second = addClipPlacement('clip', row, 20)!;
    setResolumeTimelineSelection({ selectedPlacementId: second, selectedClipId: 'clip', selectedParameterId: 'opacity' });
    mount();
    await act(async () => { button('TRANSFER PARAMETER TO KEYFRAME').click(); });
    expect(getTimeline().bindings).toHaveLength(1);
    expect(getTimeline().bindings[0].scopeId).toBe(second);
    expect(E.kfTracks).toHaveLength(1);
    expect(useApp.getState().kfSel).toBe(E.kfTracks[0].id);
    await act(async () => { button('TRANSFER PARAMETER TO KEYFRAME').click(); });
    expect(E.kfTracks).toHaveLength(1);
    act(() => setResolumeTimelineSelection({ selectedPlacementId: first, selectedParameterId: 'opacity' }));
    await act(async () => { button('TRANSFER PARAMETER TO KEYFRAME').click(); });
    expect(getTimeline().bindings.map((b) => b.scopeId)).toEqual([second, first]);
    expect(E.kfTracks).toHaveLength(2);
  });

  it('explains missing placement and non-static ownership before transfer', () => {
    setResolumeTimelineSelection({ selectedClipId: 'clip', selectedParameterId: 'opacity' }); mount();
    expect(button('TRANSFER PARAMETER TO KEYFRAME').disabled).toBe(true);
    expect(host.textContent).toContain('Place this clip on the timeline');
    act(() => setResolumeTimelineSelection({ selectedParameterId: 'animated' }));
    expect(button('TRANSFER PARAMETER TO KEYFRAME').disabled).toBe(true);
    expect(host.textContent).toContain('Animated in Arena — switch to Static');
    expect(bridge.invoke).not.toHaveBeenCalled();
  });

  it('puts composition effects in the all-layers row and refuses drops on clip rows', () => {
    const row = addRow('Visuals')!; mount();
    const localTrack = host.querySelector(`[data-row-id="${row}"]`)!;
    drag(localTrack, { kind: 'effect', id: 'compfx' });
    expect(getTimeline().effectWindows).toHaveLength(0);
    expect(host.textContent).toContain('affect all layers');
    drag(host.querySelector('.rzt-row.composition .rzt-row-track')!, { kind: 'effect', id: 'compfx' });
    expect(getTimeline().effectWindows).toHaveLength(1);
    expect(host.querySelector('.rzt-block.effect')?.textContent).toContain('ALL LAYERS');
    expect(bridge.invoke).not.toHaveBeenCalled();
  });

  it('uses identity-based source drags and local row deletion is one undoable edit', () => {
    const row = addRow('Visuals')!, placement = addClipPlacement('clip', row, 4)!; mount();
    const source = host.querySelector('.rzb-source')!;
    const values = drag(source, undefined, 'dragstart');
    expect(JSON.parse(values.get(RESOLUME_SOURCE_MIME)!)).toEqual({ kind: 'clip', id: 'clip' });
    act(() => setResolumeTimelineSelection({ selectedRowId: row }));
    click(button('DELETE LAYER'));
    expect(getTimeline().rows).toHaveLength(0);
    expect(getTimeline().placements).toHaveLength(0);
    act(() => undo());
    expect(getTimeline().rows[0].id).toBe(row);
    expect((getTimeline().placements[0] as ResolumeClipPlacement).id).toBe(placement);
    expect(bridge.invoke).not.toHaveBeenCalled();
  });

  it('allows only gated composition effects to drag, while layer effects remain browsable', () => {
    mount(); click([...host.querySelectorAll<HTMLButtonElement>('[role=tab]')].find((b) => b.textContent?.startsWith('EFFECTS'))!);
    const cards = [...host.querySelectorAll<HTMLButtonElement>('.rzb-source.effect')];
    expect(cards.find((b) => b.textContent?.includes('Exposure'))?.draggable).toBe(true);
    expect(cards.find((b) => b.textContent?.includes('Layer blur'))?.draggable).toBe(false);
    expect(host.textContent).toContain('COMPOSITION FX · ALL LAYERS');
  });

  it('browses native layer controls and transfers them without requiring a clip placement', async () => {
    const c = catalog(); c.layers[0].parameterIds.push('layerOpacity');
    c.parameters.push({ ...c.parameters[0], id: 'layerOpacity', label: 'Layer 2 › opacity', owner: { kind: 'layer', id: 'layer2' } });
    setResolumeCatalogForTesting(c); mount(); click(host.querySelector<HTMLElement>('.rzb-layer')!);
    expect(host.querySelector('.rzb-param-name')?.textContent).toBe('video › opacity');
    click(host.querySelector<HTMLElement>('.rzb-param')!);
    expect(button('TRANSFER PARAMETER TO KEYFRAME').disabled).toBe(false);
    await act(async () => { button('TRANSFER PARAMETER TO KEYFRAME').click(); });
    expect(getTimeline().bindings[0].scopeId).toBe('layer:layer2');
    expect(getTimeline().placements).toHaveLength(0);
  });

  it('reports rejected transfers without claiming success or creating lanes', async () => {
    const row = addRow('Visuals')!, placement = addClipPlacement('clip', row, 4)!;
    setResolumeTimelineSelection({ selectedPlacementId: placement, selectedClipId: 'clip', selectedParameterId: 'opacity' });
    bridge.invoke.mockResolvedValueOnce({ ok: true, status: 404, body: '' }); mount();
    await act(async () => { button('TRANSFER PARAMETER TO KEYFRAME').click(); });
    expect(host.textContent).toContain('Set the parameter phase source to Static');
    expect(host.textContent).not.toContain('Parameter transferred —');
    expect(E.kfTracks).toHaveLength(0);
  });

  it('shares composition FX height across nonoverlapping effects and stacks overlapping windows', () => {
    const c = catalog(); c.effects.push({ ...c.effects[0], id: 'compfx2', name: 'Colorize', bypassParameterId: 'bypass2' });
    setResolumeCatalogForTesting(c);
    addEffectWindow('compfx', 10, 4); addEffectWindow('compfx2', 20, 4); addEffectWindow('compfx2', 12, 4);
    mount();
    const blocks = [...host.querySelectorAll<HTMLElement>('.rzt-block.effect')];
    expect(blocks).toHaveLength(3);
    expect(blocks[0].style.top).toBe(blocks[1].style.top);
    expect(blocks[2].style.top).not.toBe(blocks[0].style.top);
  });

  it('updates live source coordinates by clip identity after Arena reorders slots', () => {
    const row = addRow('Visuals')!, placement = addClipPlacement('clip', row, 4)!;
    useResolumeTimeline.setState({ status: { connected: true, connecting: false, armed: false, generation: 1, positionSec: 0, playing: false, error: '' } });
    mount(); expect(host.querySelector('.rzt-block.clip')?.textContent).toContain('LAYER 2 · COLUMN 4');
    const c = catalog(); c.clips[0] = { ...c.clips[0], layerIndex: 3, columnIndex: 7, layerName: 'Backdrop', columnName: 'Drop' };
    act(() => setResolumeCatalogForTesting(c));
    expect(host.querySelector('.rzt-block.clip')?.textContent).toContain('LAYER 3 · COLUMN 7');
    expect(host.querySelector('.rzt-block.clip')?.getAttribute('title')).toContain('Backdrop › Drop');
    expect(getTimeline().placements[0].id).toBe(placement);
    expect(getTimeline().placements[0].columnIndex).toBe(4);
    c.clips = []; act(() => setResolumeCatalogForTesting(c));
    expect(host.querySelector('.rzt-block.clip')?.textContent).toContain('UNRESOLVED');
    expect(getTimeline().placements[0].clipId).toBe('clip');
  });

  it('displays Arena percent view units while retaining raw native values', () => {
    const c = catalog(); c.parameters[0] = { ...c.parameters[0], units: '%', displayMultiplier: 100 };
    setResolumeCatalogForTesting(c); setResolumeTimelineSelection({ selectedClipId: 'clip', selectedParameterId: 'opacity' }); mount();
    const parameter = host.querySelector('.rzb-param')!;
    expect(parameter.querySelector('.rzb-param-value')?.textContent).toBe('65%');
    expect(parameter.querySelector('.rzb-param-range')?.textContent).toBe('0–100%');
    expect(parameter.getAttribute('title')).toContain('native value 0.65');
    expect(useResolumeTimeline.getState().catalog?.parameters[0].value).toBe(.65);
  });
});

describe('RESOLUME BROWSER search', () => {
  function type(el: HTMLInputElement, text: string) {
    act(() => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, text); el.dispatchEvent(new Event('input', { bubbles: true })); });
  }
  const search = () => host.querySelector<HTMLInputElement>('input[aria-label="Search loaded Resolume sources"]')!;
  const hits = () => [...host.querySelectorAll<HTMLButtonElement>('.rzb-param-hit')];

  it('finds a parameter anywhere in the composition and selects it, with a placement of its clip, ready to transfer', () => {
    const c = catalog(); c.parameters[0].label = 'Layer 2 › Column 4 · Chorus › Prism tunnel › video › opacity';
    setResolumeCatalogForTesting(c);
    const placed = addClipPlacement('clip', addRow('Visuals')!, 4)!;
    mount();
    type(search(), 'opac');
    expect(hits().map((h) => [h.querySelector('strong')!.textContent, h.querySelector('span')!.textContent])).toEqual([['video › opacity', 'Layer 2 › Column 4 · Chorus › Prism tunnel']]);
    click(hits()[0]);
    expect(useResolumeTimeline.getState()).toMatchObject({ selectedClipId: 'clip', selectedParameterId: 'opacity', selectedPlacementId: placed, selectedEffectId: null });
    expect(button('TRANSFER PARAMETER TO KEYFRAME').disabled).toBe(false);
    type(search(), 'o');
    expect(hits()).toHaveLength(0);
  });

  it('matches every word, selects an effect parameter with its effect and reaches the composition’s own controls', () => {
    const c = catalog();
    c.parameters.push({ ...c.parameters[0], id: 'master', label: 'Test show › video › opacity', owner: { kind: 'composition', id: 'composition' }, propertyPath: 'video/opacity' });
    setResolumeCatalogForTesting(c); mount();
    type(search(), 'exposure amount');
    expect(hits()).toHaveLength(1);
    click(hits()[0]);
    expect(useResolumeTimeline.getState()).toMatchObject({ selectedEffectId: 'compfx', selectedParameterId: 'exposure', selectedClipId: null });
    type(search(), 'test show opacity');
    click(hits()[0]);
    expect(host.querySelector('.rzb-parameter-head')!.textContent).toContain('Test show · COMPOSITION');
    expect(host.querySelector('.rzb-param.selected .rzb-param-name')!.textContent).toBe('video › opacity');
    expect(button('TRANSFER PARAMETER TO KEYFRAME').disabled).toBe(false);
  });

  it('filters the selected source’s parameters and says the transition blend mode only acts in a crossfade', () => {
    const c = catalog(); c.clips[0].parameterIds.push('tblend', 'mblend');
    c.parameters.push(
      { ...c.parameters[0], id: 'tblend', name: 'blend_mode', label: 'Prism tunnel › transition › blend_mode', valueType: 'ParamChoice', value: 'Alpha', options: ['Alpha', 'Add'], propertyPath: 'transition/blend_mode' },
      { ...c.parameters[0], id: 'mblend', name: 'Blend Mode', label: 'Prism tunnel › video › mixer › Blend Mode', valueType: 'ParamChoice', value: 'Layer Determined', options: ['Layer Determined', 'Add'], propertyPath: 'video/mixer/Blend Mode' });
    setResolumeCatalogForTesting(c);
    const placed = addClipPlacement('clip', addRow('Visuals')!, 4)!;
    setResolumeTimelineSelection({ selectedClipId: 'clip', selectedPlacementId: placed }); mount();
    const filter = host.querySelector<HTMLInputElement>('input[aria-label="Filter these parameters"]')!;
    type(filter, 'blend');
    expect([...host.querySelectorAll('.rzb-param-name')].map((e) => e.textContent)).toEqual(['transition › blend_mode CROSSFADE ONLY', 'video › mixer › Blend Mode']);
    click(host.querySelector<HTMLElement>('.rzb-param')!);
    expect(host.querySelector('.rzb-transfer [role="status"]')!.textContent).toContain('used only while Arena crossfades');
    click(host.querySelectorAll<HTMLElement>('.rzb-param')[1]);
    expect(host.querySelector('.rzb-transfer [role="status"]')!.textContent).toContain('Layer Determined follows its layer');
    type(filter, 'zzz');
    expect(host.textContent).toContain('No parameter here matches “zzz”');
  });
});
