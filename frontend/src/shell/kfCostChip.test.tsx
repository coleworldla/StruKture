/**
 * 0.25.0 — the EXPORT COST chips: only on a lane a saved value row binds; OUTLINED '≈ 61k' while it is an estimate from
 * the keys (grey, amber from 200,000, red past 400,000 — never solid on a guess) and only from 20,000 up; SOLID with the
 * exact count once PREVIEW EXPORT counted the lane as it is; '12 switches' for a lane bound to a CHOICE row alone; the
 * parameter header's chip shows its densest component. A click previews the lane. The bakes are stubbed
 * (runLanePreviews); the targets, the hash and the estimate are the real ones.
 */
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/engine/lightactPreview', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/engine/lightactPreview')>();
  return { ...real, runLanePreviews: vi.fn() };
});

import { COST_CHIP_TITLE, KfCostChip, KfGroupCostChip } from './KfCostChip';
import { cancelPreview, previewLanes } from '@/engine/kfPreview';
import { laneHash, laneTargets, previewSnapshot, runLanePreviews, type LanePreviewResult, type LaneTarget } from '@/engine/lightactPreview';
import type { BakeEachOutcome, ValueSummary } from '@/engine/lightactBakeEach';
import { float32 } from '@/engine/lightactBake';
import { newPreset } from '@/engine/lightactExport';
import { useLightAct } from '@/engine/lightactStore';
import { estimateNativeKeys } from '@/engine/kfGen/cost';
import { useMoods } from '@/engine/moods';
import { setActiveSong, songDataFor, type KfTrack } from '@/engine/state';
import { setKfPrefs } from '@/persist/prefs';
import { useApp } from '@/store/app';
import type { Analysis } from '@/engine/analysis';
import type { LaBindingRow, LaCatalog, LaVariable, LightActExportPreset } from '@/engine/lightactTypes';

const D1 = float32(8);
const MAPPINGS = [{ id: 7001, name: 'Stage centre' }, { id: 7002, name: 'IMAG left' }];
const variable = (id: number, name: string, o: Partial<LaVariable> = {}): LaVariable => ({ id, name, variable_group_id: 102, variable_group_name: 'Notch', native_type: 1, curves: [{ id: id + 1, index: 0, native_type: 1 }], import_supported: true, unsupported_reason: null, ...o });
const catalog = (): LaCatalog => ({
  schema: 'lightact.curve-targets.v1', project_path: 'C:/Show/Show.la', project_sha256: 'f'.repeat(64), lightact_version: '4.16.0', writer_version: '4.16.0', notes: [],
  groups: [{ id: 1, name: 'Show', timelines: [{ id: 10, name: 'Fathom', tracks: [
    { id: 12, name: 'Track 1', index: 0, layers: [{ id: 100, name: 'Notch', start_seconds: 0, duration_seconds: 8, runtime_duration_seconds: D1, variables: [
      variable(1001, 'Opacity'), variable(1002, 'Gamma'), variable(1003, 'Hue'), variable(1004, 'Size'),
      variable(1005, 'Mapping', { native_type: 89, import_supported: false, unsupported_reason: 'a reference', reference: { options: MAPPINGS, current: 7001, keyed: false } }),
    ] }] },
  ] }] }],
});
const row = (id: string, sourceTrackId: string, variableId: number, variableName: string, o: Partial<LaBindingRow> = {}): LaBindingRow => ({ id, sourceTrackId, variableId, curveId: variableId + 1, variableName, layerId: 100, ...o });
const preset = (rows: LaBindingRow[]): LightActExportPreset => ({ ...newPreset('C:/Show/Show.la', 'lp1'), destination: { groupId: 1, timelineId: 10, trackId: 12, layerId: 100 }, holdToLayerEnd: true, errorTarget: 1e-4, stepRampMs: 1, rows });

const lane = (id: string, name: string, keys: KfTrack['keys']): KfTrack => ({ id, name, addr: '', color: '#fff', smooth: true, keys });
/** n eased segments 0.05 ↔ 0.95: 123 native keys each at an error target of 1e-4, and the layer's two ends */
const wave = (n: number): KfTrack['keys'] => Array.from({ length: n + 1 }, (_, i) => [i / 4, i % 2 ? 0.95 : 0.05, 'smooth']);

let songId = '';
const summary = (o: Partial<ValueSummary> = {}): ValueSummary => ({
  name: 'x', sourceKeyCount: 3, nativeKeyCount: 60_481, modes: [], tolerance: 1e-4, maxErrorInitial: 8.7e-5, maxErrorAfterOneSave: 9.1e-5, modelSamples: 0, modelMaxDifference: 0,
  attempts: 1, constant: false, steps: 0, stepRampSeconds: 0.001, maxStepArrivalError: 0, timedChords: 0, timingSeconds: 0, keysAfterEnd: 0, mergedJumps: 0, stepWindows: [], mergedAt: [], ...o,
});
let outcomes: Record<string, (id: string, t: LaneTarget) => BakeEachOutcome> = {};
function answer(song: string, ids: readonly string[]): LanePreviewResult[] {
  const snap = previewSnapshot(song, ids)!;
  return ids.map((trackId) => {
    const info = laneTargets(song, trackId);
    return {
      songId: song, trackId, hash: laneHash(snap, trackId, info.targets), estimate: info.estimate, sourceKeys: 3, ms: 9,
      targets: info.targets.map((t) => ({ target: t, outcome: (outcomes[trackId] ?? ((id: string) => ({ id, ok: true, kind: 'value', summary: summary(), ticks: new Float64Array([0, 8]) })))(`${trackId}|${t.id}`, t) })),
    };
  });
}
const run = vi.mocked(runLanePreviews);

let mounted: { root: Root; host: HTMLDivElement }[] = [];
function render(el: ReactNode): HTMLDivElement {
  const host = document.createElement('div'); document.body.appendChild(host);
  const root = createRoot(host);
  mounted.push({ root, host });
  act(() => { root.render(el); });
  return host;
}
function unmountAll(): void {
  for (const m of mounted) { act(() => { m.root.unmount(); }); m.host.remove(); }
  mounted = [];
}
const chipOf = (h: HTMLElement) => h.querySelector('.kf-cost') as HTMLElement | null;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  setKfPrefs({ kfCostChips: true });
  useApp.setState({ songs: [], activeSong: 0 });
  useMoods.setState({ moods: [], rev: 0 });
  const i = useApp.getState().addSong({ name: 'Fathom', dur: 1000, bpm: 120, nEv: 0, source: '' });
  songId = useApp.getState().songs[i].id;
  const d = songDataFor(songId);
  d.analysis = { dur: 1000, beatDur: 0.5, bpm: 120, totalBeats: 2000 } as Analysis;
  d.kfTracks = [lane('s61', 'soft', wave(496)), lane('s242', 'mid', wave(1968)), lane('s484', 'fast', wave(3935)), lane('light', 'light', wave(100)), lane('free', 'free', wave(3935)), lane('m', 'look', [[0, 0, 'stepped'], [4, 1, 'stepped'], [8, 0]])];
  d.paramGroups = [];
  d.lightactPresets = [];
  setActiveSong(songId);
  useLightAct.setState((s) => ({ catalog: catalog(), songId, preset: preset([row('r1', 's61', 1001, 'Opacity'), row('r2', 's242', 1002, 'Gamma'), row('r3', 's484', 1003, 'Hue'), row('r4', 'light', 1004, 'Size'), row('r5', 'm', 1005, 'Mapping', { choices: MAPPINGS })]), reports: {}, sessions: {}, rev: s.rev + 1 }));
  outcomes = {};
  run.mockReset();
  run.mockImplementation((song, ids) => Promise.resolve(answer(song, ids)));
});
afterEach(() => {
  unmountAll();
  cancelPreview();
  vi.unstubAllGlobals();
});

describe('a lane\'s EXPORT COST chip', () => {
  it('an estimate is OUTLINED in its level\'s colour — grey, amber from 200k, red past 400k — never solid', () => {
    const est = (keys: KfTrack['keys']) => estimateNativeKeys({ id: 'x', name: 'x', smooth: true, keys }, { beatDur: 0.5 }, [], { errorTarget: 1e-4 });
    expect([est(wave(496)), est(wave(1968)), est(wave(3935))]).toEqual([61_010, 242_066, 484_007]);
    const cases: [string, string, string][] = [['s61', '≈ 61k', 'ok'], ['s242', '≈ 242k', 'near'], ['s484', '≈ 484k', 'over']];
    for (const [id, text, level] of cases) {
      const h = render(<KfCostChip trackId={id} />);
      const c = chipOf(h)!;
      expect(c.textContent).toBe(text);
      expect(c.className).toBe(`kf-cost est ${level}`);                                             // outlined: 'est', never 'exact'
      expect(c.title).toBe(`${COST_CHIP_TITLE} · click: PREVIEW EXPORT`);
      unmountAll();
    }
    expect(COST_CHIP_TITLE).toBe('native keys LightAct will get for this lane — ≈ is an estimate from the keys, PREVIEW EXPORT gives the exact count; a lane takes at most 400,000, one EXPORT ALL at most 2,000,000 over the whole show');
  });

  it('an exact count once PREVIEW EXPORT counted the lane as it is: SOLID, in full — a click is that preview', async () => {
    outcomes = { s61: (id) => ({ id, ok: true, kind: 'value', summary: summary({ nativeKeyCount: 60_481 }), ticks: new Float64Array([0, 8]) }) };
    const h = render(<KfCostChip trackId="s61" />);
    expect(chipOf(h)!.textContent).toBe('≈ 61k');
    await act(async () => { chipOf(h)!.click(); });
    expect(run.mock.calls.map((c) => [c[0], [...c[1]]])).toEqual([[songId, ['s61']]]);
    expect(chipOf(h)!.textContent).toBe('60,481');
    expect(chipOf(h)!.className).toBe('kf-cost exact ok');
    // an exact count past the lane's limit is solid red
    outcomes = { s484: (id) => ({ id, ok: true, kind: 'value', summary: summary({ nativeKeyCount: 483_953 }), ticks: new Float64Array([0, 8]) }) };
    await act(async () => { await previewLanes(['s484']); });
    const r = render(<KfCostChip trackId="s484" />);
    expect([chipOf(r)!.textContent, chipOf(r)!.className]).toEqual(['483,953', 'kf-cost exact over']);
  });

  it('under 20,000 with no result: no chip; with one, its exact count', async () => {
    const h = render(<KfCostChip trackId="light" />);
    expect(chipOf(h)).toBeNull();
    outcomes = { light: (id) => ({ id, ok: true, kind: 'value', summary: summary({ nativeKeyCount: 12_345 }), ticks: new Float64Array([0, 8]) }) };
    await act(async () => { await previewLanes(['light']); });
    expect(chipOf(h)!.textContent).toBe('12,345');
  });

  it('a lane no row binds: nothing, whatever its estimate — and nothing while VIEW ▾ EXPORT COST is off', () => {
    const h = render(<><KfCostChip trackId="free" /><KfCostChip trackId="s484" /></>);
    expect([...h.querySelectorAll('.kf-cost')].map((c) => c.textContent)).toEqual(['≈ 484k']);           // 'free' is as costly, and bound to nothing
    act(() => { setKfPrefs({ kfCostChips: false }); });
    expect(h.querySelector('.kf-cost')).toBeNull();
  });

  it('a lane driving two controls of its layer says so in its title — the count is of one control, EXPORT writes it twice', async () => {
    // P8: one lane → Opacity and Gamma of layer 100 (LIGHTACT BRIDGE's '+ CONTROL')
    act(() => { useLightAct.setState((s) => ({ preset: preset([row('r1', 's61', 1001, 'Opacity'), row('r2', 's61', 1002, 'Gamma'), row('r3', 's242', 1003, 'Hue')]), rev: s.rev + 1 })); });
    const h = render(<KfCostChip trackId="s61" />);
    expect([chipOf(h)!.textContent, chipOf(h)!.className]).toEqual(['≈ 61k', 'kf-cost est ok']);
    expect(chipOf(h)!.title).toBe(`${COST_CHIP_TITLE} · ≈ 61k native keys × 2 controls · click: PREVIEW EXPORT`);
    outcomes = { s61: (id) => ({ id, ok: true, kind: 'value', summary: summary({ nativeKeyCount: 422 }), ticks: new Float64Array([0, 8]) }) };
    await act(async () => { await previewLanes(['s61']); });
    expect([chipOf(h)!.textContent, chipOf(h)!.className]).toEqual(['422', 'kf-cost exact ok']);
    expect(chipOf(h)!.title).toBe(`${COST_CHIP_TITLE} · 422 native keys × 2 controls · click: PREVIEW EXPORT`);
    // a lane driving one control: no such words
    const one = render(<KfCostChip trackId="s242" />);
    expect(chipOf(one)!.title).toBe(`${COST_CHIP_TITLE} · click: PREVIEW EXPORT`);
    // the header's chip says it of its densest component
    const g = render(<KfGroupCostChip trackIds={['s61', 'light']} />);
    expect(chipOf(g)!.title).toMatch(/^densest component: soft — native keys LightAct will get .* · 422 native keys × 2 controls · click: PREVIEW EXPORT of every component$/);
  });

  it('a previewed ESTIMATE stays OUTLINED and marked ≈ — only a preview of the own targets of the batch (the project read) is solid', async () => {
    // P10: LIGHTACT BRIDGE has not read the project this session — the song's newest saved preset stands in
    vi.useFakeTimers();
    try {
      act(() => { useLightAct.setState((s) => ({ catalog: null, preset: null, songId: null, sessions: {}, rev: s.rev + 1 })); });
      songDataFor(songId).lightactPresets = [{ ...preset([row('r1', 's61', 1001, 'Opacity')]), updatedAt: '2026-09-20T10:00:00.000Z' }];
      act(() => { useLightAct.setState((s) => ({ rev: s.rev + 1 })); });
      const h = render(<KfCostChip trackId="s61" />);
      expect([chipOf(h)!.textContent, chipOf(h)!.className]).toEqual(['≈ 61k', 'kf-cost est ok']);
      expect(laneTargets(songId, 's61')).toMatchObject({ bound: true, estimate: true, targets: [{ id: 'v:100:s61', estimate: true, durationSeconds: 1000 }] });
      outcomes = { s61: (id) => ({ id, ok: true, kind: 'value', summary: summary({ nativeKeyCount: 60_481 }), ticks: new Float64Array([0, 8]) }) };
      await act(async () => { await previewLanes(['s61']); });
      expect(run).toHaveBeenCalledTimes(1);
      expect([chipOf(h)!.textContent, chipOf(h)!.className]).toEqual(['≈ 60k', 'kf-cost est ok']);   // the bake of an estimate: still a guess
      // the project read: the batch's own targets — the lane's result is of another target now, then counted exactly
      act(() => { useLightAct.setState((s) => ({ catalog: catalog(), songId, preset: preset([row('r1', 's61', 1001, 'Opacity')]), reports: {}, sessions: {}, rev: s.rev + 1 })); });
      act(() => { vi.advanceTimersByTime(301); });
      expect([chipOf(h)!.textContent, chipOf(h)!.className]).toEqual(['≈ 61k', 'kf-cost est ok']);
      await act(async () => { await previewLanes(['s61']); });
      expect([chipOf(h)!.textContent, chipOf(h)!.className]).toEqual(['60,481', 'kf-cost exact ok']);
    } finally { vi.useRealTimers(); }
  });

  it('a lane bound to a CHOICE row alone: its switches once previewed, grey', async () => {
    const h = render(<KfCostChip trackId="m" />);
    expect(chipOf(h)).toBeNull();
    const switches = Array.from({ length: 12 }, (_, i) => ({ seconds: i * 0.5, band: i % 2 }));
    outcomes = { m: (id) => ({ id, ok: true, kind: 'choice', switches, nativeKeys: 13, nativeExact: true }) };
    await act(async () => { await previewLanes(['m']); });
    expect([chipOf(h)!.textContent, chipOf(h)!.className]).toEqual(['12 switches', 'kf-cost switches']);
  });
});

describe('a parameter header\'s chip', () => {
  it('shows its densest component — and previews every component on a click', async () => {
    const h = render(<KfGroupCostChip trackIds={['s61', 's484', 'light', 'free']} />);
    const c = chipOf(h)!;
    expect([c.textContent, c.className]).toEqual(['≈ 484k', 'kf-cost est over']);
    expect(c.title).toMatch(/^densest component: fast — native keys LightAct will get/);
    // the densest by native keys, exact or not: an exact 60,481 stays under the 484k estimate
    await act(async () => { await previewLanes(['s61']); });
    expect(chipOf(h)!.textContent).toBe('≈ 484k');
    outcomes = { s484: (id) => ({ id, ok: true, kind: 'value', summary: summary({ nativeKeyCount: 483_953 }), ticks: new Float64Array([0, 8]) }) };
    await act(async () => { chipOf(h)!.click(); });
    expect(run.mock.calls.map((x) => [...x[1]])).toEqual([['s61'], ['s61', 's484', 'light', 'free']]);
    expect([chipOf(h)!.textContent, chipOf(h)!.className]).toEqual(['483,953', 'kf-cost exact over']);
    // one bound component among lanes that are not
    const g = render(<KfGroupCostChip trackIds={['light', 'nobody']} />);
    expect(chipOf(g)!.textContent).toBe('60,481');
  });

  it('nothing when no component is bound', () => {
    const h = render(<KfGroupCostChip trackIds={['free', 'nobody']} />);
    expect(chipOf(h)).toBeNull();
  });
});
