/**
 * P9 [0.25.0] — a MOODS fader (setMoodWeight, the call a MIDI CC drives, many times a second) costs the UI thread
 * nothing per message: the EXPORT COST chips keep their last answer until the moods — like the keys, the bindings, the
 * tempo map and the sections — have been still for COST_DEBOUNCE_MS, then count once; a chip never estimates a lane no
 * value row binds; and the GENERATOR's cost line is its own component, which follows the moods once they are still —
 * the panel itself does not re-render per message, nor re-read the target's keys when they did not change. The bakes are
 * never run here; the estimate, the check and the keys' fingerprint are the real ones, watched.
 */
import { act, Profiler, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/engine/kfGen/cost', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/engine/kfGen/cost')>();
  return { ...real, estimateNativeKeys: vi.fn(real.estimateNativeKeys) };
});
vi.mock('@/engine/lightactExport', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/engine/lightactExport')>();
  return { ...real, checkTimeline: vi.fn(real.checkTimeline) };
});
vi.mock('@/engine/kfGen/util', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/engine/kfGen/util')>();
  return { ...real, keysSig: vi.fn(real.keysSig) };
});

import { KfCostChip } from './KfCostChip';
import { GeneratorPanel } from '@/panels/Generator';
import { cancelPreview, COST_DEBOUNCE_MS } from '@/engine/kfPreview';
import { estimateNativeKeys } from '@/engine/kfGen/cost';
import { keysSig } from '@/engine/kfGen/util';
import { checkTimeline, newPreset } from '@/engine/lightactExport';
import { float32 } from '@/engine/lightactBake';
import { useLightAct } from '@/engine/lightactStore';
import { setMoodWeight, useMoods, type Mood } from '@/engine/moods';
import { useTempo } from '@/engine/tempo';
import { useSections } from '@/engine/sections';
import { DEFAULT_BEHAVIOR, DEFAULT_DRUMS, DEFAULT_SHAPE, useGenerator } from '@/engine/generator';
import { setKfRange, useKfSelection } from '@/engine/drawKf';
import { useGenGallery } from '@/engine/kfGen/gallery';
import { useTransport } from '@/engine/clock';
import { E, setActiveSong, songDataFor, type KfPoint, type KfTrack } from '@/engine/state';
import { setKfPrefs } from '@/persist/prefs';
import { useApp } from '@/store/app';
import type { Analysis } from '@/engine/analysis';
import type { LaBindingRow, LaCatalog, LaVariable, LightActExportPreset } from '@/engine/lightactTypes';

const estimates = vi.mocked(estimateNativeKeys);
const checks = vi.mocked(checkTimeline);
const sigs = vi.mocked(keysSig);
/** The lanes estimateNativeKeys was asked about since the spies were cleared, by id. */
const estimated = () => estimates.mock.calls.map((c) => c[0].id);

const D1 = float32(8);
const MAPPINGS = [{ id: 7001, name: 'Stage centre' }, { id: 7002, name: 'IMAG left' }];
const variable = (id: number, name: string, o: Partial<LaVariable> = {}): LaVariable => ({ id, name, variable_group_id: 102, variable_group_name: 'Notch', native_type: 1, curves: [{ id: id + 1, index: 0, native_type: 1 }], import_supported: true, unsupported_reason: null, ...o });
const catalog = (): LaCatalog => ({
  schema: 'lightact.curve-targets.v1', project_path: 'C:/Show/Show.la', project_sha256: 'f'.repeat(64), lightact_version: '4.16.0', writer_version: '4.16.0', notes: [],
  groups: [{ id: 1, name: 'Show', timelines: [{ id: 10, name: 'Fathom', tracks: [
    { id: 12, name: 'Track 1', index: 0, layers: [{ id: 100, name: 'Notch', start_seconds: 0, duration_seconds: 8, runtime_duration_seconds: D1, variables: [
      variable(1001, 'Opacity'), variable(1002, 'Gamma'), variable(1004, 'Size'),
      variable(1005, 'Mapping', { native_type: 89, import_supported: false, unsupported_reason: 'a reference', reference: { options: MAPPINGS, current: 7001, keyed: false } }),
    ] }] },
  ] }] }],
});
const row = (id: string, sourceTrackId: string, variableId: number, variableName: string, o: Partial<LaBindingRow> = {}): LaBindingRow => ({ id, sourceTrackId, variableId, curveId: variableId + 1, variableName, layerId: 100, ...o });
const preset = (rows: LaBindingRow[]): LightActExportPreset => ({ ...newPreset('C:/Show/Show.la', 'lp1'), destination: { groupId: 1, timelineId: 10, trackId: 12, layerId: 100 }, holdToLayerEnd: true, errorTarget: 1e-4, stepRampMs: 1, rows });
const lane = (id: string, name: string, keys: KfTrack['keys']): KfTrack => ({ id, name, addr: '', color: '#fff', smooth: true, keys });
const wave = (n: number): KfTrack['keys'] => Array.from({ length: n + 1 }, (_, i) => [i / 4, i % 2 ? 0.95 : 0.05, 'smooth']);
/** DROP: one mood reaching every lane of both songs below */
const drop = (weight: number): Mood => ({ id: 'm1', name: 'DROP', color: '#f00', weight, mods: Object.fromEntries(['soft', 'mid', 'light', 'free', 'look', 'beam'].map((n) => [`name:${n}`, { gain: 0.5, offset: 0.1, invert: false }])) } as Mood);

let mounted: { root: Root; host: HTMLDivElement }[] = [];
function render(el: ReactNode): HTMLDivElement {
  const host = document.createElement('div'); document.body.appendChild(host);
  const root = createRoot(host);
  mounted.push({ root, host });
  act(() => { root.render(el); });
  return host;
}
/** A MIDI fader: n messages, `every` ms apart. */
function ride(n: number, every: number): void {
  for (let i = 0; i < n; i++) {
    act(() => { setMoodWeight('m1', 0.5 + (i + 1) / 100); });
    act(() => { vi.advanceTimersByTime(every); });
  }
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  setKfPrefs({ kfCostChips: true });
  useApp.setState({ songs: [], activeSong: 0 });
  useMoods.setState({ moods: [drop(0.5)], rev: 0 });
  useLightAct.setState({ catalog: null, preset: null, reports: {}, sessions: {}, songId: null, rev: 0 });
});
afterEach(() => {
  for (const m of mounted) { act(() => { m.root.unmount(); }); m.host.remove(); }
  mounted = [];
  cancelPreview();
  setKfRange(null);
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('the EXPORT COST chips under a MOODS fader', () => {
  let songId = '';
  const LANES = ['s61', 's242', 'light', 'free', 'm'];
  beforeEach(() => {
    const i = useApp.getState().addSong({ name: 'Fathom', dur: 1000, bpm: 120, nEv: 0, source: '' });
    songId = useApp.getState().songs[i].id;
    const d = songDataFor(songId);
    d.analysis = { dur: 1000, beatDur: 0.5, bpm: 120, totalBeats: 2000 } as Analysis;
    d.kfTracks = [lane('s61', 'soft', wave(496)), lane('s242', 'mid', wave(1968)), lane('light', 'light', wave(100)), lane('free', 'free', wave(3935)), lane('m', 'look', [[0, 0, 'stepped'], [4, 1, 'stepped'], [8, 0]])];
    d.paramGroups = [];
    d.lightactPresets = [];
    setActiveSong(songId);
    useLightAct.setState((s) => ({ catalog: catalog(), songId, preset: preset([row('r1', 's61', 1001, 'Opacity'), row('r2', 's242', 1002, 'Gamma'), row('r4', 'light', 1004, 'Size'), row('r5', 'm', 1005, 'Mapping', { choices: MAPPINGS })]), reports: {}, sessions: {}, rev: s.rev + 1 }));
    estimates.mockClear(); checks.mockClear();
  });

  it('a chip never estimates a lane no value row binds — nor one bound to a CHOICE row alone', () => {
    const h = render(<>{LANES.map((id) => <KfCostChip key={id} trackId={id} />)}</>);
    expect([...h.querySelectorAll('.kf-cost')].map((c) => c.textContent)).toEqual(['≈ 53k', '≈ 211k']);
    expect(new Set(estimated())).toEqual(new Set(['s61', 's242', 'light']));
    expect(estimated()).not.toContain('free');                                                       // as costly as a lane gets, and bound to nothing
    expect(estimated()).not.toContain('m');
  });

  it('N setMoodWeight messages: no recount — no estimate, no check — until COST_DEBOUNCE_MS after the last one, then one', () => {
    expect(COST_DEBOUNCE_MS).toBe(300);
    const h = render(<>{LANES.map((id) => <KfCostChip key={id} trackId={id} />)}</>);
    const before = [...h.querySelectorAll('.kf-cost')].map((c) => c.textContent);
    act(() => { vi.advanceTimersByTime(1000); });
    estimates.mockClear(); checks.mockClear();
    ride(40, 20);                                                                                     // 40 messages over 800 ms
    expect([estimates.mock.calls.length, checks.mock.calls.length]).toEqual([0, 0]);
    expect([...h.querySelectorAll('.kf-cost')].map((c) => c.textContent)).toEqual(before);          // the last answer, kept
    act(() => { vi.advanceTimersByTime(COST_DEBOUNCE_MS - 21); });                                   // 299 ms after the last message
    expect([estimates.mock.calls.length, checks.mock.calls.length]).toEqual([0, 0]);
    act(() => { vi.advanceTimersByTime(3); });
    expect(checks).toHaveBeenCalledTimes(1);                                                          // the song's targets, once
    expect(new Set(estimated())).toEqual(new Set(['s61', 's242', 'light']));                          // each bound value lane, once
    expect(estimated()).toHaveLength(3);
  });

  it('a binding, a tempo or a section change is held the same way — the chips keep their answer while it moves', () => {
    render(<>{LANES.map((id) => <KfCostChip key={id} trackId={id} />)}</>);
    act(() => { vi.advanceTimersByTime(1000); });
    estimates.mockClear(); checks.mockClear();
    // (LIGHTACT BRIDGE bumps its rev on every progress step of an export)
    const bumps = [() => useLightAct.setState((s) => ({ rev: s.rev + 1 })), () => useTempo.setState((s) => ({ rev: s.rev + 1 })), () => useSections.setState((s) => ({ rev: s.rev + 1 }))];
    for (let i = 0; i < 12; i++) { act(() => { bumps[i % 3](); }); act(() => { vi.advanceTimersByTime(20); }); }
    expect([estimates.mock.calls.length, checks.mock.calls.length]).toEqual([0, 0]);
    act(() => { vi.advanceTimersByTime(COST_DEBOUNCE_MS); });
    expect(checks).toHaveBeenCalledTimes(1);
    expect(estimated()).toHaveLength(3);
  });
});

describe('the GENERATOR cost line under a MOODS fader', () => {
  function analysis(): Analysis {
    const n = 7200;
    const energy = new Float32Array(n).map((_, i) => i / n);
    const C = { full: energy, low: energy, bass: energy, mid: energy, high: energy, pitch: energy, energy, brightness: energy, vocal: energy, density: energy };
    const beats = Array.from({ length: 480 }, (_, i) => i * 0.5);
    return {
      dur: 240, sr: 44100, C, pitchData: new Float32Array(0), wpk: new Float32Array(0), flux: new Float32Array(n), bpm: 120, beatDur: 0.5, beats, downbeats: beats.filter((_, i) => i % 4 === 0),
      events: { KICK: [], SNARE: [], HAT: [] }, allEvents: [],
      sections: [{ start: 0, end: 64, e: 0.2, name: 'VERSE', color: '#7dd8ff' }, { start: 64, end: 240, e: 0.5, name: 'OUTRO', color: '#fff' }],
      bassNotes: [], totalBeats: 480,
    } as unknown as Analysis;
  }
  let commits = 0;
  beforeEach(() => {
    try { localStorage.clear(); } catch { /* none */ }
    useGenGallery.setState({ recent: [], favs: [] });
    const i = useApp.getState().addSong({ name: 'Cost', dur: 240, bpm: 120, nEv: 0, source: '' });
    const song = useApp.getState().songs[i];
    const d = songDataFor(song.id);
    d.analysis = analysis();
    d.kfTracks = [
      { id: 'kt1', name: 'Beam', addr: '', color: '#ff4d8f', smooth: true, keys: [[0, 0.5, 'linear'], [480, 0.5]] as KfPoint[] },
      { id: 'kt2', name: 'Wash', addr: '', color: '#7dd8ff', smooth: true, keys: [[0, 0.5, 'linear'], [480, 0.5]] as KfPoint[] },
    ];
    d.cues = [];
    d.lightactPresets = [{ ...newPreset('C:/Show/Show.la', 'lp1'), destination: { groupId: 1, timelineId: 10, trackId: 12, layerId: 100 }, rows: [{ id: 'r1', sourceTrackId: 'kt1', variableId: 1001, curveId: 1002, variableName: 'Opacity', layerId: 100 }], updatedAt: '2026-09-20T10:00:00.000Z' }];
    setActiveSong(song.id);
    useApp.setState({ kfSel: 'kt1', secIdx: 0 });
    useTransport.setState({ loopA: null, loopB: null });
    useGenerator.setState({ source: 'shape', shape: { ...DEFAULT_SHAPE(), wave: 'sine', cycleBeats: 4 }, drums: DEFAULT_DRUMS(), analysis: { lane: 'ENERGY', everyBeats: 2 }, behavior: DEFAULT_BEHAVIOR(), rangeMode: 'song', custom: { from: 0, to: 16 }, blend: 'replace', gen: null, params: {}, mods: [], modsBy: {} });
    commits = 0;
  });
  const mountPanel = () => render(<div data-panel-key="generator"><Profiler id="gen" onRender={() => { commits++; }}><GeneratorPanel /></Profiler></div>);

  it('the panel does not re-render per message; the line counts once the fader has been still for COST_DEBOUNCE_MS', () => {
    const h = mountPanel();
    const line = () => h.querySelector('.gn-cost')!.textContent;
    const first = line();
    expect(first).toMatch(/^≈ \d+k native keys$/);
    act(() => { vi.advanceTimersByTime(1000); });
    estimates.mockClear(); commits = 0;
    ride(40, 20);
    expect(commits).toBe(0);                                                                          // nothing of the panel ran
    expect(estimates).not.toHaveBeenCalled();
    act(() => { vi.advanceTimersByTime(COST_DEBOUNCE_MS - 21); });
    expect([commits, estimates.mock.calls.length]).toEqual([0, 0]);
    act(() => { vi.advanceTimersByTime(3); });
    expect(estimates).toHaveBeenCalledTimes(1);                                                      // the line, counted again with the moods as they are
    const target = E.kfTracks[0];
    const again = estimates.mock.calls[0];
    expect(again[0].id).toBe(target.id);
    expect(again[2]).toBe(useMoods.getState().moods);
    expect(commits).toBeGreaterThan(0);
  });

  it('a re-render that is no key edit does not re-read the keys of the target lane', () => {
    mountPanel();
    const target = E.kfTracks[0];
    sigs.mockClear(); commits = 0;
    act(() => { useKfSelection.setState((s) => ({ rev: s.rev + 1 })); });
    expect(commits).toBeGreaterThan(0);                                                               // the panel did re-render
    expect(sigs.mock.calls.filter((c) => c[0] === target.keys)).toEqual([]);
  });
});
