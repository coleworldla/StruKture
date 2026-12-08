/**
 * NOTCH BRIDGE › BAKE › PRECISION [0.41.0]: the setting (STANDARD by default, kept on this device), the tolerance BAKE's
 * job hands the helper, the exact mode spelling BAKE sends (the live link keeps Notch's), notch_bake's precision
 * argument, and the panel's hover help — the first NOTCH BRIDGE render test.
 */
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { handleMcpRequest } from './mcp';
import { E, setActiveSong, songDataFor } from './state';
import { useApp } from '@/store/app';
import { usePrefs } from '@/persist/prefs';
import { LS, readJSON } from '@/persist/local';
import { useMoods } from './moods';
import type { Analysis } from './analysis';
import { NOTCH_PRECISION, notchLanesBody, type NotchInspect, type NotchProperty } from './notchBridge';
import { notchBakeJob, notchBindings, notchSong, notchStatus, pct, setNotchSettings, useNotch } from './notchStore';
import { NotchBridgePanel } from '@/panels/NotchBridge';
import { auditHoverHelp } from '@/shell/hoverHelpContent';

function fakeAnalysis(): Analysis {
  const n = 600;
  const flat = new Float32Array(n).fill(0.5);
  const C = { full: flat, low: flat, bass: flat, mid: flat, high: flat, pitch: flat, energy: flat, brightness: flat, vocal: flat, density: flat };
  return { dur: 20, sr: 44100, C, pitchData: new Float32Array(0), wpk: new Float32Array(0), flux: new Float32Array(n), bpm: 120, beatDur: 0.5, beats: [0], downbeats: [0], events: { KICK: [], SNARE: [], HAT: [] }, allEvents: [], sections: [], bassNotes: [], totalBeats: 40 } as unknown as Analysis;
}
const prop = (name: string, o: Partial<NotchProperty> = {}): NotchProperty => ({ group: 'Attributes', name, channels: 1, value: '0.500000', keys: 0, wholeNumber: false, ambiguous: false, exposed: null, range: [0, 1], rangeFrom: 'default 0..1', drivenBy: [], ...o });
const INSPECT: NotchInspect = {
  helper: 'test', project: 'C:\\Shows\\Main.dfx', build: '1.0.2.024', composition: 'Comp',
  compositions: [{
    name: 'Comp', lengthSeconds: 30, nodes: 1, root: { node: 'Root', backgroundColour: '0,0,0,1', compositionAlpha: '1.000000', opaque: true }, linkNodes: ['StruKture Link'],
    nodeList: [{ node: 'Orbit Camera', guid: 'E2', visible: true, properties: [prop('Camera Distance', { value: '10.000000', range: [16, 6], rangeFrom: 'exposed range' })] }],
  }],
};
const LANE = 'Orbit Camera \u203a Camera Distance [16..6]';

const call = async (name: string, args: Record<string, unknown> = {}) => {
  const r = (await handleMcpRequest('tools/call', { name, arguments: args })) as { content: { text: string }[]; isError: boolean };
  return { isError: r.isError, text: r.content[0].text };
};

beforeEach(() => {
  try { localStorage.removeItem(LS.notch); } catch { /* none */ }
  useApp.setState({ songs: [], activeSong: 0 });
  usePrefs.setState({ mcpFollow: false, mcpDev: false });
  useMoods.setState({ moods: [] });
  const i = useApp.getState().addSong({ name: 'Glow', dur: 20, bpm: 120, nEv: 0, source: 'C:\\Music\\glow.wav' });
  const song = useApp.getState().songs[i];
  const d = songDataFor(song.id);
  d.analysis = fakeAnalysis();
  d.kfTracks = [{ id: 'kt1', name: LANE, addr: '', color: '#fff', smooth: true, keys: [[0, 0.2, 'bend:0.12349999'], [8, 0.9, 'linear'], [16, 0.4]] }];
  d.paramGroups = [];
  setActiveSong(song.id);
  useNotch.setState({ project: INSPECT.project, composition: 'Comp', inspect: INSPECT, busy: null, reports: {}, picked: {}, confirm: null, error: '', precision: 'standard', fps: 30, detachDrivers: false });
});

describe('PRECISION, the setting', () => {
  it('is STANDARD by default and kept on this device', () => {
    expect(useNotch.getState().precision).toBe('standard');
    setNotchSettings({ precision: 'fine' });
    expect(useNotch.getState().precision).toBe('fine');
    expect(readJSON<{ precision?: string }>(LS.notch, {}).precision).toBe('fine');
    setNotchSettings({ fps: 25 });                              // another setting keeps it
    expect(readJSON<{ precision?: string }>(LS.notch, {}).precision).toBe('fine');
  });

  it('notch_status shows it with its tolerance', () => {
    const st = notchStatus() as { settings: { precision: string; tol: number } };
    expect(st.settings).toMatchObject({ precision: 'standard', tol: 0.002 });
    setNotchSettings({ precision: 'fine' });
    expect((notchStatus() as { settings: { precision: string; tol: number } }).settings).toMatchObject({ precision: 'fine', tol: 0.000001 });
  });
});

describe('BAKE\'s job', () => {
  it('hands the helper PRECISION\'s tolerance', () => {
    expect(notchBakeJob().tol).toBe(0.002);
    setNotchSettings({ precision: 'fine' });
    expect(notchBakeJob().tol).toBe(0.000001);
    expect(NOTCH_PRECISION.fine.tol).toBe(1e-6);
    const job = notchBakeJob();
    expect(job).toMatchObject({ project: INSPECT.project, composition: 'Comp', replace: true, fps: 30, detachDrivers: false });
    expect(String(job.out)).toMatch(/Main_BAKED\.dfx$/);
  });

  it('spells a bend in full digits for BAKE, while the live link keeps Notch\'s three decimals', () => {
    const job = notchBakeJob() as { lanes: { id: string; keys: [number, number, string][] }[] };
    expect(job.lanes).toHaveLength(1);
    expect(job.lanes[0].keys[0][2]).toBe('bend:0.12349999');
    expect(job.lanes[0].keys[2][2]).toBe('smooth');                        // a key without a mode: the lane default
    const { body } = notchLanesBody(notchSong()!, E.kfTracks, notchBindings().bindings, useMoods.getState().moods);
    expect((JSON.parse(body) as { lanes: { keys: [number, number, string][] }[] }).lanes[0].keys[0][2]).toBe('bend:0.123');
  });

  it('reports the worst difference readably at either precision', () => {
    expect(pct(0)).toBe('0 %');
    expect(pct(2.4e-9)).toBe('2.4e-7 %');
    expect(pct(3.5e-6)).toBe('0.00035 %');
    expect(pct(1.574e-4)).toBe('0.0157 %');
    expect(pct(0.0123)).toBe('1.23 %');
  });
});

describe('notch_bake { precision }', () => {
  it('takes standard or fine (and sets it before baking), and refuses anything else', async () => {
    const r = await call('notch_bake', { precision: 'fine' });
    expect(r.isError).toBe(true);                                         // no helper in the browser
    expect(useNotch.getState().precision).toBe('fine');
    const bad = await call('notch_bake', { precision: 'x' });
    expect(bad.isError).toBe(true);
    expect(bad.text).toContain('precision must be standard or fine');
    expect(useNotch.getState().precision).toBe('fine');
    const tools = (await handleMcpRequest('tools/list', {})) as { tools: { name: string; description: string; inputSchema: { properties: Record<string, { enum?: string[] }> } }[] };
    const bake = tools.tools.find((t) => t.name === 'notch_bake')!;
    expect(bake.inputSchema.properties.precision.enum).toEqual(['standard', 'fine']);
    expect(bake.description).toContain('precision: standard (the default) or fine');
  });
});

describe('the NOTCH BRIDGE panel', () => {
  let host: HTMLDivElement;
  let root: Root;
  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
  });
  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  });

  it('has PRECISION beside FPS, and every control says what it does', () => {
    act(() => root.render(createElement(NotchBridgePanel)));
    const select = [...host.querySelectorAll('label')].find((l) => l.textContent?.startsWith('PRECISION'))?.querySelector('select') as HTMLSelectElement;
    expect(select).toBeTruthy();
    expect([...select.options].map((o) => o.textContent)).toEqual(['STANDARD', 'FINE']);
    expect(select.closest('label')?.getAttribute('data-help')).toContain('millionth of the range');
    act(() => { select.value = 'fine'; select.dispatchEvent(new Event('change', { bubbles: true })); });
    expect(useNotch.getState().precision).toBe('fine');
    expect(auditHoverHelp(host)).toEqual([]);
  });
});

// last in the file: it reloads notchStore, after which the module the other cases hold is no longer the one tools load
describe('PRECISION at a fresh start', () => {
  it('reads back what was kept, and anything else as STANDARD', async () => {
    setNotchSettings({ precision: 'fine' });
    vi.resetModules();
    expect((await import('./notchStore')).useNotch.getState().precision).toBe('fine');
    for (const garbage of ['ultra', 1, null, 'FINE']) {
      localStorage.setItem(LS.notch, JSON.stringify({ precision: garbage }));
      vi.resetModules();
      expect((await import('./notchStore')).useNotch.getState().precision, String(garbage)).toBe('standard');
    }
  });
});
