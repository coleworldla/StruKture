/**
 * 0.25.0 — EXPORT COST on the KEYFRAMES lanes (spec 7.5, 7.7): the panel puts a chip on each lane row after its name and
 * N badge, and one on each vector's header (its densest component) — only for lanes a saved value row binds, OUTLINED
 * '≈ 484k' while it is an estimate, SOLID with the exact count once PREVIEW EXPORT counted the lane; VIEW ▾ EXPORT COST
 * switches them off and on (remembered on this device) and leaves the music strip alone. The panel also mounts the export
 * preview's scheduler: a lane bound to a CHOICE row gets its named blocks drawn on its row 600 ms after the panel opens,
 * with no dialog opened — and nothing is baked while the song plays. The bakes are stubbed (runLanePreviews); the
 * targets, the hash, the estimate and the marks are the real ones.
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// drawKf first (before state): the mock below must be the drawKf every module of the cycle gets
vi.mock('@/engine/drawKf', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/engine/drawKf')>();
  return { ...real, setKfLaneMarksMany: vi.fn(real.setKfLaneMarksMany) };
});
vi.mock('@/engine/lightactPreview', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/engine/lightactPreview')>();
  return { ...real, runLanePreviews: vi.fn() };
});

import { kfGeom, kfUi, setKfLaneMarksMany, type KfLaneMarks } from '@/engine/drawKf';
import { KeyframesPanel } from '@/panels/Keyframes';
import { cancelPreview, previewLanes } from '@/engine/kfPreview';
import { laneHash, laneTargets, previewSnapshot, runLanePreviews, type LanePreviewResult, type LaneTarget } from '@/engine/lightactPreview';
import type { BakeEachOutcome, ValueSummary } from '@/engine/lightactBakeEach';
import { float32 } from '@/engine/lightactBake';
import { newPreset } from '@/engine/lightactExport';
import { useLightAct } from '@/engine/lightactStore';
import { useMoods } from '@/engine/moods';
import { useKeyframes, refreshKeyframes } from '@/engine/keyframes';
import { E, setActiveSong, songDataFor, type KfTrack, type ParameterGroup } from '@/engine/state';
import { pause, seekTo, useTransport } from '@/engine/clock';
import { DEFAULT_ENGINES, useTimecode } from '@/engine/timecode';
import { useSettings } from '@/settings/settings';
import { setKfPrefs, usePrefs } from '@/persist/prefs';
import { LS } from '@/persist/local';
import { useApp } from '@/store/app';
import type { Analysis } from '@/engine/analysis';
import type { LaBindingRow, LaCatalog, LaVariable, LightActExportPreset } from '@/engine/lightactTypes';

// ---------- the song, its lanes and what a saved preset binds ----------

const D1 = float32(8);
const MAPPINGS = [{ id: 7001, name: 'Stage centre' }, { id: 7002, name: 'IMAG left' }];
const variable = (id: number, name: string, o: Partial<LaVariable> = {}): LaVariable => ({ id, name, variable_group_id: 102, variable_group_name: 'Notch', native_type: 1, curves: [{ id: id + 1, index: 0, native_type: 1 }], import_supported: true, unsupported_reason: null, ...o });
const catalog = (): LaCatalog => ({
  schema: 'lightact.curve-targets.v1', project_path: 'C:/Show/Show.la', project_sha256: 'f'.repeat(64), lightact_version: '4.16.0', writer_version: '4.16.0', notes: [],
  groups: [{ id: 1, name: 'Show', timelines: [{ id: 10, name: 'Fathom', tracks: [
    { id: 12, name: 'Track 1', index: 0, layers: [{ id: 100, name: 'Notch', start_seconds: 0, duration_seconds: 8, runtime_duration_seconds: D1, variables: [
      variable(1001, 'Opacity'), variable(1002, 'Gamma'), variable(1003, 'Hue'), variable(1004, 'Size'),
      variable(1005, 'Mapping', { native_type: 89, import_supported: false, unsupported_reason: 'a reference', reference: { options: MAPPINGS, current: 7001, keyed: false } }),
      variable(1011, 'Pos X'), variable(1013, 'Pos Y'), variable(1015, 'Pos Z'),
    ] }] },
  ] }] }],
});
const row = (id: string, sourceTrackId: string, variableId: number, variableName: string, o: Partial<LaBindingRow> = {}): LaBindingRow => ({ id, sourceTrackId, variableId, curveId: variableId + 1, variableName, layerId: 100, ...o });
const ROWS: LaBindingRow[] = [
  row('r1', 's61', 1001, 'Opacity'), row('r2', 's242', 1002, 'Gamma'), row('r3', 's484', 1003, 'Hue'), row('r4', 'light', 1004, 'Size'),
  row('r5', 'm', 1005, 'Mapping', { choices: MAPPINGS }),
  row('r6', 'px', 1011, 'Pos X'), row('r7', 'py', 1013, 'Pos Y'), row('r8', 'pz', 1015, 'Pos Z'),
];
const preset = (rows: LaBindingRow[]): LightActExportPreset => ({ ...newPreset('C:/Show/Show.la', 'lp1'), destination: { groupId: 1, timelineId: 10, trackId: 12, layerId: 100 }, holdToLayerEnd: true, errorTarget: 1e-4, stepRampMs: 1, rows });

const lane = (id: string, name: string, keys: KfTrack['keys']): KfTrack => ({ id, name, addr: '', color: '#fff', smooth: true, keys });
/** n eased quarter-beat segments 0.05 ↔ 0.95: at an error target of 1e-4, wave(496) ≈ 61k native keys, wave(1968) ≈ 242k, wave(3935) ≈ 484k */
const wave = (n: number): KfTrack['keys'] => Array.from({ length: n + 1 }, (_, i) => [i / 4, i % 2 ? 0.95 : 0.05, 'smooth']);
const lanes = (): KfTrack[] => [
  lane('s61', 'soft', wave(496)), lane('s242', 'mid', wave(1968)), lane('s484', 'fast', wave(3935)), lane('light', 'light', wave(100)),
  lane('free', 'free', wave(3935)), lane('m', 'look', [[0, 0, 'stepped'], [4, 1, 'stepped'], [8, 0]]),
  lane('px', 'pos x', wave(496)), lane('py', 'pos y', wave(3935)), lane('pz', 'pos z', wave(100)),
];
/** POS: a vec3 over px · py · pz */
const pos = (collapsed = false): ParameterGroup => ({
  id: 'pg-pos', label: 'POS', kind: 'vec3', linkKeyEdits: false, ...(collapsed ? { collapsed } : {}),
  components: ['px', 'py', 'pz'].map((id, i) => ({ id: `pc-${id}`, label: 'XYZ'[i], scalarTrackId: id, units: '', authoredRange: [0, 1] as [number, number], constantValue: 0 })),
});

function analysis(): Analysis {
  const f = new Float32Array(10).fill(0.5);
  return {
    dur: 1000, sr: 44100, bpm: 120, beatDur: 0.5, totalBeats: 2000, beats: [0], downbeats: [0],
    C: { full: f, low: f, bass: f, mid: f, high: f, pitch: f, energy: f, brightness: f, vocal: f, density: f },
    flux: f, wpk: f, pitchData: f, events: { KICK: [], SNARE: [], HAT: [] }, allEvents: [], bassNotes: [], sections: [],
  } as Analysis;
}

// ---------- the stubbed bakes ----------

const summary = (o: Partial<ValueSummary> = {}): ValueSummary => ({
  name: 'x', sourceKeyCount: 3, nativeKeyCount: 60_481, modes: [], tolerance: 1e-4, maxErrorInitial: 8.7e-5, maxErrorAfterOneSave: 9.1e-5, modelSamples: 0, modelMaxDifference: 0,
  attempts: 1, constant: false, steps: 0, stepRampSeconds: 0.001, maxStepArrivalError: 0, timedChords: 0, timingSeconds: 0, keysAfterEnd: 0, mergedJumps: 0, stepWindows: [], mergedAt: [], ...o,
});
/** What each lane's targets come back as (a value outcome by default). */
let outcomes: Record<string, (id: string, t: LaneTarget) => BakeEachOutcome> = {};
const valueOk = (n: number) => (id: string): BakeEachOutcome => ({ id, ok: true, kind: 'value', summary: summary({ nativeKeyCount: n }), ticks: new Float64Array([0, 8]) });
/** The worker's answer as lightactPreview gives it: per lane, its real targets and hash, each target's outcome from `outcomes`. */
function answer(song: string, ids: readonly string[]): LanePreviewResult[] {
  const snap = previewSnapshot(song, ids)!;
  return ids.map((trackId) => {
    const info = laneTargets(song, trackId);
    return {
      songId: song, trackId, hash: laneHash(snap, trackId, info.targets), estimate: info.estimate, sourceKeys: 3, ms: 9,
      targets: info.targets.map((t) => ({ target: t, outcome: (outcomes[trackId] ?? valueOk(60_481))(`${trackId}|${t.id}`, t) })),
    };
  });
}
const run = vi.mocked(runLanePreviews);
const marksSet = vi.mocked(setKfLaneMarksMany);
const asked = () => run.mock.calls.map((c) => [...c[1]]);

// ---------- the panel ----------

const rect = { left: 0, top: 0, width: 400, height: 216, right: 400, bottom: 216, x: 0, y: 0, toJSON: () => ({}) };
let root: Root | undefined;
let host: HTMLDivElement | undefined;
let songId = '';

function mount(groups: ParameterGroup[] = [pos()]): void {
  const d = songDataFor(songId);
  d.kfTracks = lanes();
  d.paramGroups = groups;
  setActiveSong(songId);
  useLightAct.setState((s) => ({ catalog: catalog(), songId, preset: preset(ROWS), reports: {}, sessions: {}, rev: s.rev + 1 }));
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host);
  act(() => { root!.render(<div data-panel-key="keyframes"><KeyframesPanel /></div>); });
  act(() => { refreshKeyframes(); });
}
/** The chip on a lane's row (null: none), and the row itself. */
const laneRow = (id: string) => host!.querySelector<HTMLElement>(`[data-kf-lane="${id}"]`);
const chipOn = (id: string) => laneRow(id)?.querySelector<HTMLElement>('.kf-trow .kf-cost') ?? null;
const headerChip = () => host!.querySelector<HTMLElement>('.kf-group .kf-cost');
const chips = () => [...host!.querySelectorAll<HTMLElement>('.kf-cost')];

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.spyOn(HTMLCanvasElement.prototype, 'getBoundingClientRect').mockReturnValue(rect as DOMRect);
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  setKfPrefs({ kfCostChips: true, kfFollow: false, kfLayers: { waveform: true, hits: false, cues: false } });
  usePrefs.setState((s) => ({ editorVisibility: { ...s.editorVisibility, keyframes: { ...s.editorVisibility.keyframes, tempo: false, sections: true } }, rev: s.rev + 1 }));
  useApp.setState({ songs: [], activeSong: 0, ready: true, kfSnap: true, kfSel: 's61', kfMenu: null, kfDraw: false, settingsOpen: false });
  useMoods.setState({ moods: [], rev: 0 });
  useTransport.setState({ playing: false, dur: 1000, loopA: null, loopB: null, loopOn: false });
  useTimecode.setState({ engines: DEFAULT_ENGINES(), native: [null, null, null, null] });
  useSettings.setState((s) => ({ set: { ...s.set, tcAutoPlay: false } }));
  const i = useApp.getState().addSong({ name: 'Fathom', dur: 1000, bpm: 120, nEv: 0, source: '' });
  songId = useApp.getState().songs[i].id;
  const d = songDataFor(songId);
  d.analysis = analysis();
  d.lightactPresets = [];
  E.kfZoom = 1; E.kfOff = 0; E.kfScrollY = 0; E.kfSolo = null;
  kfUi.multi = new Set(); kfUi.keySel = null; kfUi.range = null; kfUi.rangePaint = null; kfUi.laneMarks = new Map();
  seekTo(0);
  outcomes = {};
  run.mockReset();
  run.mockImplementation((song, ids) => Promise.resolve(answer(song, ids)));
  marksSet.mockClear();
});
afterEach(() => {
  act(() => { useTransport.setState({ playing: false }); pause(); });
  if (root) act(() => { root!.unmount(); });
  root = undefined; host?.remove(); host = undefined;
  document.querySelectorAll('.editor-view-menu').forEach((el) => el.remove());
  cancelPreview();
  vi.useRealTimers();
  vi.restoreAllMocks(); vi.unstubAllGlobals();
});

describe('the chips on the lane rows', () => {
  it('a bound lane estimated at 484k: an OUTLINED red ≈ 484k after its name; a light bound lane and an unbound one of 484k: none', () => {
    mount();
    const c = chipOn('s484')!;
    expect(c).not.toBeNull();
    expect([c.textContent, c.className]).toEqual(['≈ 484k', 'kf-cost est over']);           // outlined: never solid on a guess
    expect(c.previousElementSibling?.classList.contains('kf-name')).toBe(true);           // after the name (no N badge here)
    expect([chipOn('s61')!.textContent, chipOn('s61')!.className]).toEqual(['≈ 61k', 'kf-cost est ok']);
    expect([chipOn('s242')!.textContent, chipOn('s242')!.className]).toEqual(['≈ 242k', 'kf-cost est near']);
    expect(chipOn('light')).toBeNull();                                                 // bound, under 20,000
    expect(chipOn('free')).toBeNull();                                                  // as costly, bound to nothing
    expect(chipOn('m')).toBeNull();                                                     // a CHOICE lane: nothing until it has run
    // a mini row (a lane made small: its address and meter hidden) keeps its chip — compact, by CSS
    act(() => { E.kfTracks.find((t) => t.id === 's484')!.h = 0.5; refreshKeyframes(); });
    expect(laneRow('s484')!.classList.contains('mini')).toBe(true);
    expect(chipOn('s484')!.textContent).toBe('≈ 484k');
    // the chip's click is its own: the lane row under it is not selected by it
    expect(useApp.getState().kfSel).toBe('s61');
  });

  it('after a (stubbed) preview the chip is SOLID with the exact count — a click on the chip is that preview', async () => {
    mount();
    outcomes = { s484: valueOk(483_953), s61: valueOk(60_481) };
    await act(async () => { chipOn('s61')!.click(); });
    expect(asked()).toEqual([['s61']]);
    expect([chipOn('s61')!.textContent, chipOn('s61')!.className]).toEqual(['60,481', 'kf-cost exact ok']);
    expect(useApp.getState().kfSel).toBe('s61');
    await act(async () => { await previewLanes(['s484']); });
    expect([chipOn('s484')!.textContent, chipOn('s484')!.className]).toEqual(['483,953', 'kf-cost exact over']);
  });
});

describe('the chip on a vector\'s header', () => {
  it('shows its densest component, open or folded — folded it is the only one', () => {
    mount();
    const h = headerChip()!;
    expect([h.textContent, h.className]).toEqual(['≈ 484k', 'kf-cost est over']);
    expect(h.title).toMatch(/^densest component: pos y — native keys LightAct will get/);
    expect(chipOn('py')!.textContent).toBe('≈ 484k');                                   // its lanes carry their own
    act(() => { root!.unmount(); }); host!.remove(); root = undefined;
    mount([pos(true)]);
    expect(laneRow('py')).toBeNull();                                                   // folded: no lane rows
    expect(headerChip()!.textContent).toBe('≈ 484k');
  });
});

describe('VIEW ▾ EXPORT COST', () => {
  it('off hides every chip and is remembered; the music strip and the lanes stay as they were; on brings them back', () => {
    mount();
    const canvas = host!.querySelector('canvas')!;
    const spacer = host!.querySelector<HTMLElement>('.kf-tracks > [aria-hidden="true"]')!;
    const ty = kfGeom(canvas)!.TY, head = spacer.style.height;
    expect(ty).toBeGreaterThan(16);                                                     // (the waveform strip is on)
    expect(chips().length).toBeGreaterThan(0);
    act(() => { host!.querySelector<HTMLButtonElement>('[aria-label="Keyframes visibility"]')!.click(); });
    const toggle = document.body.querySelector<HTMLButtonElement>('.editor-view-menu button[role="checkbox"]')!;
    expect(toggle.textContent).toContain('EXPORT COST');
    act(() => { toggle.click(); });
    expect(chips()).toEqual([]);
    expect(usePrefs.getState().kfCostChips).toBe(false);
    expect(JSON.parse(localStorage.getItem(LS.prefs)!).kfCostChips).toBe(false);
    expect(usePrefs.getState().kfLayers).toEqual({ waveform: true, hits: false, cues: false });
    expect(kfGeom(canvas)!.TY).toBe(ty);
    expect(spacer.style.height).toBe(head);
    act(() => { toggle.click(); });
    expect(usePrefs.getState().kfCostChips).toBe(true);
    expect(chipOn('s484')!.textContent).toBe('≈ 484k');
    expect(kfGeom(canvas)!.TY).toBe(ty);
  });
});

describe('the export preview\'s scheduler, mounted by the panel', () => {
  it('a lane bound to a CHOICE row gets its named blocks drawn once the panel is open — no dialog opened', async () => {
    outcomes = { m: (id) => ({ id, ok: true, kind: 'choice', switches: [{ seconds: 0, band: 0 }, { seconds: 2, band: 1 }], nativeKeys: 3, nativeExact: true }) };
    mount();
    await act(async () => { await vi.advanceTimersByTimeAsync(599); });
    expect(run).not.toHaveBeenCalled();
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    // ONE request: the CHOICE lane and the value lanes estimated at 200,000 or more — in the lanes' order
    expect(asked()).toEqual([['s242', 's484', 'm', 'py']]);
    expect(useApp.getState().kfMenu).toBeNull();
    const burst = marksSet.mock.calls.at(-1)![0] as ReadonlyMap<string, KfLaneMarks | null>;
    expect(burst.get('m')).toEqual({ state: 'exact', blocks: [
      { from: 0, to: 4, band: 0, count: 2, label: 'Stage centre' },
      { from: 4, to: 16, band: 1, count: 2, label: 'IMAG left' },
    ] });
    expect(kfUi.laneMarks.get('m')?.blocks?.map((b) => b.label)).toEqual(['Stage centre', 'IMAG left']);
    // its chip: the switches, now that it has run
    expect(chipOn('m')!.textContent).toBe('2 switches');
  });

  it('nothing runs by itself while the song plays — what waited runs on the stop', async () => {
    mount();
    act(() => { useTransport.setState({ playing: true }); });
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    expect(run).not.toHaveBeenCalled();
    // an edit while playing: still nothing
    act(() => { E.kfTracks.find((t) => t.id === 's61')!.keys[3][1] = 0.5; useKeyframes.setState((s) => ({ rev: s.rev + 1 })); });
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    expect(run).not.toHaveBeenCalled();
    act(() => { useTransport.setState({ playing: false }); });
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(asked()).toEqual([['s242', 's484', 'm', 'py']]);
  });
});
