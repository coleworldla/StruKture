/**
 * Z1 [0.25.0] — PREVIEW EXPORT open under a MOODS fader (setMoodWeight, the call a MIDI CC drives, many times a second)
 * or an export's progress (every LIGHTACT BRIDGE set() bumps its rev): the body's totals — this song and the show — and
 * its lanes' lines keep their last answer until the moods and LIGHTACT BRIDGE have been still for COST_DEBOUNCE_MS, the
 * EXPORT COST chips' rule, then count once. The bakes never answer here; the estimate and the check are the real ones,
 * watched.
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/engine/lightactPreview', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/engine/lightactPreview')>();
  return { ...real, runLanePreviews: vi.fn(() => new Promise(() => {})) };
});
vi.mock('@/engine/kfGen/cost', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/engine/kfGen/cost')>();
  return { ...real, estimateNativeKeys: vi.fn(real.estimateNativeKeys) };
});
vi.mock('@/engine/lightactExport', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/engine/lightactExport')>();
  return { ...real, checkTimeline: vi.fn(real.checkTimeline) };
});

import { KfPreviewBody } from './KfPreviewBody';
import { cancelPreview, COST_DEBOUNCE_MS, songNativeEstimate, useKfPreview } from '@/engine/kfPreview';
import { PREVIEW_NOT_BOUND_WHY, showNativeEstimate } from '@/engine/lightactPreview';
import { EXPORT_NATIVE_KEY_LIMIT, estimateNativeKeys, formatCost } from '@/engine/kfGen/cost';
import { checkTimeline, newPreset } from '@/engine/lightactExport';
import { float32 } from '@/engine/lightactBake';
import { useLightAct } from '@/engine/lightactStore';
import { setMoodWeight, useMoods, type Mood } from '@/engine/moods';
import { useRouting } from '@/engine/routing';
import { setActiveSong, songDataFor, type KfTrack } from '@/engine/state';
import { useApp } from '@/store/app';
import type { Analysis } from '@/engine/analysis';
import type { LaBindingRow, LaCatalog, LaVariable, LightActExportPreset } from '@/engine/lightactTypes';

const estimates = vi.mocked(estimateNativeKeys);
const checks = vi.mocked(checkTimeline);
/** The lanes estimateNativeKeys was asked about since the spies were cleared, by id, sorted. */
const estimated = () => estimates.mock.calls.map((c) => c[0].id).sort();

const D1 = float32(8);
const variable = (id: number, name: string): LaVariable => ({ id, name, variable_group_id: 102, variable_group_name: 'Notch', native_type: 1, curves: [{ id: id + 1, index: 0, native_type: 1 }], import_supported: true, unsupported_reason: null });
const catalog = (): LaCatalog => ({
  schema: 'lightact.curve-targets.v1', project_path: 'C:/Show/Show.la', project_sha256: 'f'.repeat(64), lightact_version: '4.16.0', writer_version: '4.16.0', notes: [],
  groups: [{ id: 1, name: 'Show', timelines: [{ id: 10, name: 'Fathom', tracks: [
    { id: 12, name: 'Track 1', index: 0, layers: [{ id: 100, name: 'Notch', start_seconds: 0, duration_seconds: 8, runtime_duration_seconds: D1, variables: [variable(1001, 'Opacity'), variable(1003, 'Gamma'), variable(1007, 'Contrast')] }] },
  ] }] }],
});
const row = (id: string, sourceTrackId: string, variableId: number, variableName: string): LaBindingRow => ({ id, sourceTrackId, variableId, curveId: variableId + 1, variableName, layerId: 100 });
const preset = (rows: LaBindingRow[]): LightActExportPreset => ({ ...newPreset('C:/Show/Show.la', 'lp1'), destination: { groupId: 1, timelineId: 10, trackId: 12, layerId: 100 }, holdToLayerEnd: true, errorTarget: 1e-4, stepRampMs: 1, rows });
const lane = (id: string, name: string, keys: KfTrack['keys']): KfTrack => ({ id, name, addr: '', color: '#fff', smooth: true, keys });
const wave = (n: number): KfTrack['keys'] => Array.from({ length: n + 1 }, (_, i) => [i / 4, i % 2 ? 0.95 : 0.05, 'smooth']);
/** DROP: one mood reaching both bound lanes */
const drop = (weight: number): Mood => ({ id: 'm1', name: 'DROP', color: '#f00', weight, mods: { 'name:fade': { gain: 0.5, offset: 0.1, invert: false }, 'name:glow': { gain: 0.5, offset: 0.1, invert: false } } } as Mood);

let root: Root | undefined;
let host: HTMLDivElement | undefined;
let songId = '';
function open(trackIds: string[]): HTMLDivElement {
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host);
  act(() => { root!.render(<KfPreviewBody trackIds={trackIds} close={() => {}} />); });
  return host;
}
/** The lines of one lane, and the totals line. */
const linesOf = (h: HTMLElement, id: string) => [...h.querySelector(`[data-kfpv-lane="${id}"]`)!.querySelectorAll('.kfpv-line')].map((l) => l.firstChild?.textContent ?? '');
const totalOf = (h: HTMLElement) => h.querySelector('.kfpv-total')!.textContent;
/** What the totals line says with the stores as they are now. */
const totalNow = () => `this song ${formatCost(songNativeEstimate(songId), false)} · the show ${formatCost(showNativeEstimate().total, false)} of the ${formatCost(EXPORT_NATIVE_KEY_LIMIT, true)} one EXPORT ALL takes`;
/**
 * A MIDI fader: n messages, `every` ms apart, the last one at weight 0.9 — and every 15th the preview's rev moves as
 * well (with KEYFRAMES open, the EXPORT COST chips holding their answer ask for a recount every COST_DEBOUNCE_MS), so
 * the body re-renders mid-ride.
 */
function ride(n: number, every: number): void {
  for (let i = 0; i < n; i++) {
    act(() => { setMoodWeight('m1', 0.9 - (n - 1 - i) / 100); });
    if (i % 15 === 14) act(() => { useKfPreview.setState((s) => ({ rev: s.rev + 1 })); });
    act(() => { vi.advanceTimersByTime(every); });
  }
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  useApp.setState({ songs: [], activeSong: 0 });
  useMoods.setState({ moods: [drop(0.5)], rev: 0 });
  useRouting.setState({ mappings: [], rev: 0 });
  const i = useApp.getState().addSong({ name: 'Fathom', dur: 400, bpm: 120, nEv: 0, source: '' });
  songId = useApp.getState().songs[i].id;
  const d = songDataFor(songId);
  d.analysis = { dur: 400, beatDur: 0.5, bpm: 120, totalBeats: 800 } as Analysis;
  d.kfTracks = [lane('a', 'fade', wave(400)), lane('b', 'glow', wave(120)), lane('c', 'loose', [[0, 0.3], [6, 0.7]])];
  d.paramGroups = [];
  d.lightactPresets = [];
  setActiveSong(songId);
  // LIGHTACT BRIDGE has read the project and its check passes: the song is one EXPORT ALL takes (the show counts it too)
  const p = preset([row('r1', 'a', 1001, 'Opacity'), row('r2', 'b', 1003, 'Gamma')]);
  const check = checkTimeline({ catalog: catalog(), reports: new Map(), preset: p, tracks: d.kfTracks.slice(0, 2), groups: [], songDurationSeconds: 400 });
  expect(check.ok).toBe(true);
  useLightAct.setState((s) => ({ catalog: catalog(), songId, preset: p, reports: {}, check, sessions: {}, skipped: [], rev: s.rev + 1 }));
});
afterEach(() => {
  if (root) act(() => { root!.unmount(); });
  root = undefined; host?.remove(); host = undefined;
  cancelPreview();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('PREVIEW EXPORT open while the moods or LIGHTACT BRIDGE move', () => {
  it('N setMoodWeight messages: no recount — no estimate, no check — until COST_DEBOUNCE_MS after the last one, then one; the totals and the lines keep their last answer', () => {
    expect(COST_DEBOUNCE_MS).toBe(300);
    const h = open(['a', 'c']);
    act(() => { vi.advanceTimersByTime(1000); });
    const total = totalOf(h);
    const lines = linesOf(h, 'a');
    expect(lines).toContain('moods baked in: DROP 50 %');
    estimates.mockClear(); checks.mockClear();
    ride(40, 20);                                                                                     // 40 messages over 800 ms
    expect([estimates.mock.calls.length, checks.mock.calls.length]).toEqual([0, 0]);
    expect(totalOf(h)).toBe(total);                                                                   // the last answer, kept
    expect(linesOf(h, 'a')).toEqual(lines);
    act(() => { vi.advanceTimersByTime(COST_DEBOUNCE_MS - 21); });                                   // 299 ms after the last message
    expect([estimates.mock.calls.length, checks.mock.calls.length]).toEqual([0, 0]);
    expect(linesOf(h, 'a')).toEqual(lines);
    act(() => { vi.advanceTimersByTime(3); });
    // one recount: the song's targets checked once, each bound value lane estimated once for this song and once for the show
    expect(checks).toHaveBeenCalledTimes(1);
    expect(estimated()).toEqual(['a', 'a', 'b', 'b']);
    expect(linesOf(h, 'a')).toContain('moods baked in: DROP 90 %');
    expect(totalOf(h)).toBe(totalNow());
    expect(totalOf(h)).not.toBe(total);                                                               // (the moods do change the count)
    // and nothing more once it is still
    estimates.mockClear(); checks.mockClear();
    act(() => { vi.advanceTimersByTime(5000); });
    expect([estimates.mock.calls.length, checks.mock.calls.length]).toEqual([0, 0]);
  });

  it('LIGHTACT BRIDGE\'s rev (an export\'s every progress step) is held the same way', () => {
    const h = open(['a']);
    act(() => { vi.advanceTimersByTime(1000); });
    const total = totalOf(h);
    estimates.mockClear(); checks.mockClear();
    for (let i = 0; i < 12; i++) {
      act(() => { useLightAct.setState((s) => ({ rev: s.rev + 1 })); });
      act(() => { vi.advanceTimersByTime(40); });
    }
    expect([estimates.mock.calls.length, checks.mock.calls.length]).toEqual([0, 0]);
    expect(totalOf(h)).toBe(total);
    act(() => { vi.advanceTimersByTime(COST_DEBOUNCE_MS - 41); });
    expect([estimates.mock.calls.length, checks.mock.calls.length]).toEqual([0, 0]);
    act(() => { vi.advanceTimersByTime(2); });
    expect(checks).toHaveBeenCalledTimes(1);
    expect(estimated()).toEqual(['a', 'a', 'b', 'b']);
  });

  it('a binding read while the moods move shows once both are still — the lane\'s lines follow it', () => {
    const h = open(['c']);
    act(() => { vi.advanceTimersByTime(1000); });
    const before = linesOf(h, 'c');
    expect(before).toContain(PREVIEW_NOT_BOUND_WHY);                                                // bound to nothing: the ESTIMATE sentence
    act(() => { setMoodWeight('m1', 0.7); });
    act(() => { vi.advanceTimersByTime(100); });
    act(() => { useLightAct.setState((s) => ({ preset: preset([row('r1', 'a', 1001, 'Opacity'), row('r2', 'b', 1003, 'Gamma'), row('r3', 'c', 1007, 'Contrast')]), rev: s.rev + 1 })); });
    act(() => { vi.advanceTimersByTime(COST_DEBOUNCE_MS - 1); });
    expect(linesOf(h, 'c')).toEqual(before);
    act(() => { vi.advanceTimersByTime(2); });
    expect(linesOf(h, 'c')).toEqual(['baking…']);                                                     // bound now: no ESTIMATE sentence
  });
});
