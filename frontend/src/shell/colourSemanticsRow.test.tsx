import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { KfMenu } from './KfMenus';
import { useApp } from '@/store/app';
import { E, setActiveSong, songDataFor, type KfTrack, type ParameterGroup } from '@/engine/state';
import type { Analysis } from '@/engine/analysis';
import { refreshKeyframes } from '@/engine/keyframes';
import { undo, undoDepth } from '@/engine/notes';
import { checkExport, newPreset } from '@/engine/lightactExport';
import { float32 } from '@/engine/lightactBake';
import type { LaCatalog, LaVariable } from '@/engine/lightactTypes';

/*
 * 0.23.1 — a colour parameter could never be exported: the check refused it until its colour
 * semantics were stated, and nothing in the app could state them. The PARAMETER right-click dialog
 * of a colour now has a COLOUR row, and the refusal says where it is.
 */
const BUILD = '4.16.0-0-geeb329161';
const variable = (id: number, name: string): LaVariable => ({ id, name, variable_group_id: 102, variable_group_name: 'Notch', native_type: 1, curves: [{ id: id + 1, index: 0, native_type: 1 }], import_supported: true, unsupported_reason: null } as LaVariable);
const catalog = (): LaCatalog => ({
  schema: 'lightact.curve-targets.v1', project_sha256: 'f'.repeat(64), lightact_version: BUILD, writer_version: BUILD, notes: [],
  groups: [{ id: 1, name: 'Show', timelines: [{ id: 10, name: 'Fathom', tracks: [{ id: 12, name: 'Track 1', index: 0, layers: [{ id: 100, name: 'Notch', start_seconds: 0, duration_seconds: 8, runtime_duration_seconds: float32(8),
    variables: [variable(1001, 'tint_r'), variable(1003, 'tint_g'), variable(1005, 'tint_b'), variable(1007, 'tint_a')] }] }] }] }],
} as LaCatalog);
const lane = (id: string, name: string): KfTrack => ({ id, name, addr: '', color: '#fff', smooth: true, keys: [[0, 0.2], [8, 0.8]] });
const tint = (): ParameterGroup => ({ id: 'gc', label: 'Tint', kind: 'color', linkKeyEdits: false,
  components: ['tr', 'tg', 'tb', 'ta'].map((t, i) => ({ id: 'cc' + i, label: 'RGBA'[i], scalarTrackId: t, units: '', authoredRange: [0, 1] as [number, number], constantValue: 0 })) });
const check = (groups: ParameterGroup[]) => checkExport({
  catalog: catalog(), report: null, tracks: E.kfTracks, groups, songDurationSeconds: 8,
  preset: { ...newPreset('C:/Show/Show.la', 'lp1'), destination: { groupId: 1, timelineId: 10, trackId: 12, layerId: 100 },
    rows: ['tr', 'tg', 'tb', 'ta'].map((t, i) => ({ id: `r${i}`, sourceTrackId: t, variableId: 1001 + 2 * i, curveId: 1002 + 2 * i, variableName: `tint_${'rgba'[i]}` })) },
});

let root: Root | undefined;
let host: HTMLDivElement | undefined;
const click = (el: Element) => act(() => { (el as HTMLElement).click(); });
function chip(label: string): HTMLElement {
  const found = [...document.querySelectorAll<HTMLElement>('.kfmenu .kfm-chip')].find((c) => c.textContent === label);
  if (!found) throw new Error(`no chip "${label}" in the dialog`);
  return found;
}
const caps = () => [...document.querySelectorAll('.kfmenu .kfm-rcap')].map((c) => c.textContent ?? '');
const group = () => E.paramGroups.find((g) => g.id === 'gc');

function openParameter(groupId = 'gc') {
  act(() => { useApp.getState().setKfMenu({ x: 10, y: 10, trId: E.paramGroups.find((g) => g.id === groupId)!.components[0].scalarTrackId, groupId, target: 'parameter', from: 'list' }); });
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  songDataFor('colour-row').analysis = { dur: 8, beatDur: 0.5, bpm: 120, totalBeats: 16, sections: [] } as unknown as Analysis;
  setActiveSong('colour-row');
  E.kfTracks = [lane('tr', 'tint R'), lane('tg', 'tint G'), lane('tb', 'tint B'), lane('ta', 'tint A'), lane('v0', 'v0'), lane('v1', 'v1'), lane('v2', 'v2'), lane('v3', 'v3')];
  songDataFor('colour-row').kfTracks = E.kfTracks;
  E.paramGroups = [tint(), { id: 'gv', label: 'Corners', kind: 'vec4', linkKeyEdits: false, components: ['v0', 'v1', 'v2', 'v3'].map((t, i) => ({ id: 'cv' + i, label: 'XYZW'[i], scalarTrackId: t, units: '', authoredRange: [0, 1] as [number, number], constantValue: 0 })) }];
  songDataFor('colour-row').paramGroups = E.paramGroups;
  useApp.setState({ ready: true, kfMenu: null });
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host);
  act(() => { root!.render(<KfMenu />); });
  act(() => { refreshKeyframes(); });
});
afterEach(() => {
  act(() => { useApp.getState().setKfMenu(null); });
  if (root) act(() => { root!.unmount(); });
  root = undefined; host?.remove(); host = undefined;
  vi.restoreAllMocks(); vi.unstubAllGlobals();
});

describe('a colour parameter can be exported: its COLOUR is stated where the refusal says [0.23.1]', () => {
  it('the refusal says where to state it, and no longer asks for a channel order it has no field for', () => {
    const c = check(E.paramGroups);
    expect(c.ok).toBe(false);
    const refusal = c.issues.find((i) => i.severity === 'error')!;
    expect(refusal.code).toBe('UNSUPPORTED_NATIVE_TYPE');
    expect(refusal.message).toMatch(/right-click the parameter in KEYFRAMES › COLOUR/);
    expect(refusal.message).toMatch(/SPACE \(sRGB or LINEAR\).*ALPHA \(STRAIGHT or PREMULTIPLIED\)/);
    expect(refusal.message).toMatch(/in the order of its lanes: R G B A/);
    expect(refusal.message).not.toMatch(/channel order|do not say RGBA/);
  });

  it('the PARAMETER dialog of a colour has a COLOUR row: SPACE and ALPHA chips, the channel order read-only', () => {
    openParameter();
    expect(caps()).toContain('COLOUR · NOT STATED — THE LIGHTACT BRIDGE WAITS FOR IT');
    for (const label of ['sRGB', 'LINEAR', 'STRAIGHT', 'PREMULTIPLIED']) expect(chip(label).classList.contains('on')).toBe(false);
    expect(document.querySelector('.kfmenu .kfm-rnote')!.textContent).toBe('channels: R G B A — the order of the four lanes');
  });

  it('half a statement writes nothing; the pair is ONE undo step; a chip already on is none; each change after is one', () => {
    openParameter();
    const depth = undoDepth();
    click(chip('sRGB'));
    expect(group()!.colorSemantics).toBeUndefined();                // the alpha is not said yet: nothing is assumed
    expect(undoDepth()).toBe(depth);
    expect(chip('sRGB').classList.contains('on')).toBe(true);       // … but the half that was picked stays lit
    expect(caps()).toContain('COLOUR · NOT STATED — THE LIGHTACT BRIDGE WAITS FOR ITS ALPHA');
    click(chip('STRAIGHT'));
    expect(group()!.colorSemantics).toEqual({ space: 'sRGB', alpha: 'straight' });
    expect(undoDepth()).toBe(depth + 1);
    expect(caps()).toContain('COLOUR · sRGB · STRAIGHT ALPHA');
    expect(check(E.paramGroups).ok).toBe(true);                     // and the export takes it
    click(chip('STRAIGHT'));                                        // already so: no edit
    expect(undoDepth()).toBe(depth + 1);
    click(chip('LINEAR'));
    expect(group()!.colorSemantics).toEqual({ space: 'linear', alpha: 'straight' });
    expect(undoDepth()).toBe(depth + 2);
    act(() => { undo(); });
    expect(group()!.colorSemantics).toEqual({ space: 'sRGB', alpha: 'straight' });
    act(() => { undo(); });
    expect(group()!.colorSemantics).toBeUndefined();
    expect(check(E.paramGroups).ok).toBe(false);
  });

  it('a vec4 is not a colour: no COLOUR row', () => {
    openParameter('gv');
    expect(caps().some((c) => c.startsWith('COLOUR'))).toBe(false);
    expect(document.querySelector('.kfmenu .kfm-rnote')).toBeNull();
  });
});
