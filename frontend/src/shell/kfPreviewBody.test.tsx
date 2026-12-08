/**
 * 0.25.0 — LANE › PREVIEW EXPORT (and PARAMETER › PREVIEW EXPORT): the body runs the preview as it opens and says, per
 * lane and target, what EXPORT would make of it — the value line, a refusal with its time and bar and a JUMP to it, a
 * CHOICE row's switches with an enum collision, the ESTIMATE sentence, the moods and routes — then this song and the
 * show against the 2,000,000 one EXPORT ALL takes. RUN AGAIN and CANCEL act on the run. The bakes are stubbed
 * (runLanePreviews); the targets, the hash and the estimates are the real ones.
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/engine/lightactPreview', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/engine/lightactPreview')>();
  return { ...real, runLanePreviews: vi.fn() };
});

import { KfPreviewBody, clockText } from './KfPreviewBody';
import { cancelPreview, useKfPreview } from '@/engine/kfPreview';
import { laneHash, laneTargets, previewSnapshot, PREVIEW_ESTIMATE_WHY, PREVIEW_NOT_BOUND_WHY, runLanePreviews, type LanePreviewResult, type LaneTarget } from '@/engine/lightactPreview';
import type { BakeEachOutcome, ValueSummary } from '@/engine/lightactBakeEach';
import { float32 } from '@/engine/lightactBake';
import { newPreset } from '@/engine/lightactExport';
import { HelperError } from '@/engine/lightactJob';
import { useLightAct } from '@/engine/lightactStore';
import { estimateNativeKeys, formatCost } from '@/engine/kfGen/cost';
import { kfFrameBeats } from '@/engine/kfView';
import { useMoods, type Mood } from '@/engine/moods';
import { useRouting } from '@/engine/routing';
import { songBarCounter } from '@/engine/tempoMap';
import { E, setActiveSong, songDataFor, type KfTrack } from '@/engine/state';
import { useApp } from '@/store/app';
import type { Analysis } from '@/engine/analysis';
import type { LaBindingRow, LaCatalog, LaVariable, LightActExportPreset } from '@/engine/lightactTypes';

const D1 = float32(8);
const MAPPINGS = [{ id: 7001, name: 'Stage centre' }, { id: 7002, name: 'IMAG left' }];
const BLENDS = Array.from({ length: 21 }, (_, i) => ({ id: i, name: String(i) }));
const variable = (id: number, name: string, o: Partial<LaVariable> = {}): LaVariable => ({ id, name, variable_group_id: 102, variable_group_name: 'Notch', native_type: 1, curves: [{ id: id + 1, index: 0, native_type: 1 }], import_supported: true, unsupported_reason: null, ...o });
const catalog = (): LaCatalog => ({
  schema: 'lightact.curve-targets.v1', project_path: 'C:/Show/Show.la', project_sha256: 'f'.repeat(64), lightact_version: '4.16.0', writer_version: '4.16.0', notes: [],
  groups: [{ id: 1, name: 'Show', timelines: [{ id: 10, name: 'Fathom', tracks: [
    { id: 12, name: 'Track 1', index: 0, layers: [{ id: 100, name: 'Notch', start_seconds: 0, duration_seconds: 8, runtime_duration_seconds: D1, variables: [
      variable(1001, 'Opacity'), variable(1003, 'Gamma'), variable(1007, 'Contrast'), variable(1011, 'Red'), variable(1013, 'Green'),
      variable(1005, 'Mapping', { native_type: 89, import_supported: false, unsupported_reason: 'a reference', reference: { options: MAPPINGS, current: 7001, keyed: false } }),
      variable(2003, 'Blend', { native_type: 2, import_supported: false, unsupported_reason: 'a numbered choice', reference: { kind: 'enum', options: BLENDS, current: 0, keyed: false, min: 0, max: 20 } }),
    ] }] },
  ] }] }],
});
const row = (id: string, sourceTrackId: string, variableId: number, variableName: string, o: Partial<LaBindingRow> = {}): LaBindingRow => ({ id, sourceTrackId, variableId, curveId: variableId + 1, variableName, layerId: 100, ...o });
const preset = (rows: LaBindingRow[], o: Partial<LightActExportPreset> = {}): LightActExportPreset => ({ ...newPreset('C:/Show/Show.la', 'lp1'), destination: { groupId: 1, timelineId: 10, trackId: 12, layerId: 100 }, holdToLayerEnd: true, errorTarget: 2e-4, stepRampMs: 1, rows, ...o });
const ROWS = {
  a: row('r1', 'a', 1001, 'Opacity'),
  b: row('r5', 'b', 2003, 'Blend', { choices: [{ id: 0, name: '0' }, { id: 17, name: '17' }] }),
  e: row('r6', 'e', 1007, 'Contrast', { choices: [{ id: 7001, name: 'Stage centre' }] }),              // choices on a value control: refused
  x: row('r7', 'x', 1011, 'Red'), y: row('r8', 'y', 1013, 'Green'),
};

const lane = (id: string, name: string, keys: KfTrack['keys']): KfTrack => ({ id, name, addr: '', color: '#fff', smooth: true, keys });
const wave = (n: number): KfTrack['keys'] => Array.from({ length: n + 1 }, (_, i) => [i / 4, i % 2 ? 0.95 : 0.05, 'smooth']);

let songId = '';
function addSong(name: string, lanes: KfTrack[], o: { analysis?: boolean; presets?: LightActExportPreset[] } = {}): string {
  const i = useApp.getState().addSong({ name, dur: 400, bpm: 120, nEv: 0, source: '' });
  const id = useApp.getState().songs[i].id;
  const d = songDataFor(id);
  if (o.analysis !== false) d.analysis = { dur: 400, beatDur: 0.5, bpm: 120, totalBeats: 800 } as Analysis;
  d.kfTracks = lanes;
  d.paramGroups = [];
  d.lightactPresets = o.presets ?? [];
  return id;
}
const bind = (...rows: LaBindingRow[]) => useLightAct.setState((s) => ({ catalog: catalog(), songId, preset: preset(rows), reports: {}, sessions: {}, rev: s.rev + 1 }));

const summary = (o: Partial<ValueSummary> = {}): ValueSummary => ({
  name: 'x', sourceKeyCount: 3, nativeKeyCount: 60_481, modes: [], tolerance: 1e-4, maxErrorInitial: 8.7e-5, maxErrorAfterOneSave: 9.1e-5, modelSamples: 0, modelMaxDifference: 0,
  attempts: 1, constant: false, steps: 0, stepRampSeconds: 0.001, maxStepArrivalError: 0, timedChords: 0, timingSeconds: 0, keysAfterEnd: 0, mergedJumps: 0, stepWindows: [], mergedAt: [], ...o,
});
let outcomes: Record<string, (id: string, t: LaneTarget) => BakeEachOutcome> = {};
let ms = 148;
function answer(song: string, ids: readonly string[]): LanePreviewResult[] {
  const snap = previewSnapshot(song, ids)!;
  return ids.map((trackId) => {
    const info = laneTargets(song, trackId);
    return {
      songId: song, trackId, hash: laneHash(snap, trackId, info.targets), estimate: info.estimate, sourceKeys: 3, ms,
      targets: info.targets.map((t) => ({ target: t, outcome: (outcomes[trackId] ?? ((id: string) => ({ id, ok: true, kind: 'value', summary: summary(), ticks: new Float64Array([0, 8]) })))(`${trackId}|${t.id}`, t) })),
    };
  });
}
const run = vi.mocked(runLanePreviews);

let root: Root | undefined;
let host: HTMLDivElement | undefined;
let closed = 0;
async function open(trackIds: string[], back?: () => void): Promise<HTMLDivElement> {
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host);
  await act(async () => { root!.render(<KfPreviewBody trackIds={trackIds} close={() => { closed++; }} back={back} />); });
  return host;
}
/** The lines of one lane (the JUMP chip's own text left out). */
const linesOf = (h: HTMLElement, id?: string) => [...(id ? h.querySelector(`[data-kfpv-lane="${id}"]`)! : h).querySelectorAll('.kfpv-line')].map((l) => l.firstChild?.textContent ?? '');
const chip = (h: HTMLElement, text: string) => [...h.querySelectorAll('.kfm-chip')].find((c) => c.textContent === text) as HTMLElement;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  useApp.setState({ songs: [], activeSong: 0 });
  useMoods.setState({ moods: [], rev: 0 });
  useRouting.setState({ mappings: [], rev: 0 });
  songId = addSong('Fathom', [lane('a', 'fade', [[0, 0.1], [4, 0.9, 'easeout'], [8, 0.2]]), lane('b', 'blend', [[0, 0, 'stepped'], [4, 1, 'stepped'], [8, 0.2]]), lane('c', 'loose', [[0, 0.3], [6, 0.7]]), lane('e', 'contrast', [[0, 0.2], [8, 0.6]]),
    lane('x', 'red', wave(400)), lane('y', 'green', [[0, 0.2], [8, 0.4]]), lane('z', 'blue', [[0, 0.5]])]);
  setActiveSong(songId);
  useLightAct.setState({ catalog: null, preset: null, reports: {}, sessions: {}, songId: null, skipped: [], rev: 0 });
  outcomes = {}; ms = 148; closed = 0;
  run.mockReset();
  run.mockImplementation((song, ids) => Promise.resolve(answer(song, ids)));
});
afterEach(() => {
  if (root) act(() => { root!.unmount(); });
  root = undefined; host?.remove(); host = undefined;
  cancelPreview();
  vi.unstubAllGlobals();
});

describe('what PREVIEW EXPORT says, lane by lane', () => {
  it('runs as it opens; a value control\'s line is the §7.6 line', async () => {
    bind(ROWS.a);
    const back = vi.fn();
    outcomes = { a: (id) => ({ id, ok: true, kind: 'value', summary: summary({ steps: 12, mergedJumps: 1, keysAfterEnd: 3 }), ticks: new Float64Array([0, 8]) }) };
    const h = await open(['a'], back);
    expect(run.mock.calls.map((c) => [c[0], [...c[1]]])).toEqual([[songId, ['a']]]);
    expect(h.querySelector('.cap')!.textContent).toBe('PREVIEW EXPORT · FADE');
    expect(linesOf(h, 'a')).toEqual(['Track 1 › Notch · Opacity — 60,481 native keys · max 8.7e-5 as written · 9.1e-5 after one Save · 12 steps (1 ms ramps) · 1 merged jump · 3 keys after the layer\'s end · 148 ms']);
    // ‹ back
    const item = h.querySelector('.item')!;
    expect(item.textContent).toBe('‹back');
    act(() => { (item as HTMLElement).click(); });
    expect(back).toHaveBeenCalledTimes(1);
  });

  it('a lane driving two controls of its layer: the line says the count goes out twice, and the totals count both', async () => {
    // P8: one lane → Opacity and Gamma of layer 100 — EXPORT writes the lane's keys once per control
    bind(ROWS.a, row('r9', 'a', 1003, 'Gamma'));
    outcomes = { a: (id) => ({ id, ok: true, kind: 'value', summary: summary({ nativeKeyCount: 422 }), ticks: new Float64Array([0, 8]) }) };
    const h = await open(['a']);
    expect(linesOf(h, 'a')).toEqual(['Track 1 › Notch · Opacity · Gamma — 422 native keys × 2 controls · max 8.7e-5 as written · 9.1e-5 after one Save · 148 ms']);
    const est = estimateNativeKeys({ id: 'a', name: 'fade', smooth: true, keys: [[0, 0.1], [4, 0.9, 'easeout'], [8, 0.2]] }, { beatDur: 0.5 }, [], { errorTarget: 2e-4 });
    expect(h.querySelector('.kfpv-total')!.textContent).toMatch(new RegExp(`^this song ${formatCost(2 * est, false)} · `));
    // one control: the line as it always was
    act(() => { root!.unmount(); }); host!.remove(); root = undefined;
    bind(ROWS.a);
    expect(linesOf(await open(['a']), 'a')[0]).toMatch(/^Track 1 › Notch · Opacity — 422 native keys · max/);
  });

  it('a refusal says where — its song time and bar — and JUMP frames two beats either side of it', async () => {
    bind(ROWS.a);
    outcomes = { a: (id) => ({ id, ok: false, code: 'RESOURCE_LIMIT', message: 'fade: the lane needs more than 400,000 native keys — a slower rate or a straighter shape', atSeconds: 151.4 }) };
    const h = await open(['a']);
    const beat = 151.4 / 0.5;
    const bar = songBarCounter(E.A!)(beat);
    expect(bar).toBe(76);
    expect(clockText(151.4)).toBe('2:31.4');
    expect(linesOf(h, 'a')).toEqual(['Track 1 › Notch · Opacity — RESOURCE_LIMIT at 2:31.4 (bar 76) — fade: the lane needs more than 400,000 native keys — a slower rate or a straighter shape']);
    E.kfZoom = 1; E.kfOff = 0;
    act(() => { chip(h, 'JUMP').click(); });
    const got = { zoom: E.kfZoom, off: E.kfOff };
    E.kfZoom = 1; E.kfOff = 0;
    act(() => { kfFrameBeats(beat - 2, beat + 2); });
    expect(got).toEqual({ zoom: E.kfZoom, off: E.kfOff });
    expect(got.zoom).toBeGreaterThan(1);
    expect(closed).toBe(1);                                                                           // the dialog makes way for the lane
  });

  it('a CHOICE row: its entries and switches, what each entry is set, and the enum collision with a JUMP', async () => {
    bind(ROWS.b);
    outcomes = { b: (id) => ({ id, ok: true, kind: 'choice', switches: [{ seconds: 0, band: 0 }, { seconds: 2, band: 1 }, { seconds: 3, band: 0 }], nativeKeys: 6, nativeExact: false,
      enumError: { code: 'TIME_QUANTIZATION_COLLISION', message: 'blend: two switches land too close on LightAct\'s time grid (3.00000 s) — move them apart', atSeconds: 3 } }) };
    const h = await open(['b']);
    expect(linesOf(h, 'b')).toEqual([
      'Track 1 › Notch · Blend · 2 entries — 3 switches · blocks drawn on the lane · 148 ms',
      'Blend 0 ×2 · Blend 17 ×1',
      'TIME_QUANTIZATION_COLLISION at 0:03.0 (bar 2) — blend: two switches land too close on LightAct\'s time grid (3.00000 s) — move them apart',
    ]);
    expect(h.querySelector('[data-kfpv-lane="b"] .kfpv-line.bad .kfm-chip')!.textContent).toBe('JUMP');
  });

  it('an ESTIMATE says so; a lane bound to nothing is baked as a value control, and says that; binding issues, moods and routes follow', async () => {
    // no project read: the newest saved preset stands in
    songDataFor(songId).lightactPresets = [{ ...preset([ROWS.a, ROWS.e]), updatedAt: '2026-09-20T10:00:00.000Z' }];
    useMoods.setState({ moods: [{ id: 'm1', name: 'Drop', color: '#f00', weight: 0.4, mods: { 'name:fade': { gain: 1.5, offset: 0, invert: false } } } as Mood], rev: 1 });
    useRouting.setState({ mappings: [{ id: 'map1', src: 'KEY·fade', curve: 'kf:a', color: '#fff', target: 'LightAct', addr: '/la/fade', kind: 'OSC', on: true, songId }], rev: 1 });
    ms = 7;
    const h = await open(['a', 'c']);
    expect(h.querySelector('.cap')!.textContent).toBe('PREVIEW EXPORT · FADE · LOOSE');
    expect(linesOf(h, 'a')).toEqual([
      'Opacity — 60,481 native keys · max 8.7e-5 as written · 9.1e-5 after one Save · 7 ms',
      PREVIEW_ESTIMATE_WHY,
      'moods baked in: Drop 40 %',
      'ROUTING sends it live: /la/fade FLOAT',
    ]);
    expect(h.querySelector('[data-kfpv-lane="a"] .kfpv-line')!.className).toBe('kfpv-line dim');   // an estimate's line is dimmed
    expect(linesOf(h, 'c')).toEqual(['not bound — as a value control — 60,481 native keys · max 8.7e-5 as written · 9.1e-5 after one Save · 7 ms', PREVIEW_NOT_BOUND_WHY]);
    expect(h.querySelector('[data-kfpv-lane="c"] .kfm-rcap')!.textContent).toBe('LOOSE');
  });

  it('a lane whose every row is refused: nothing to bake, and the check\'s issue', async () => {
    bind(ROWS.e);
    const h = await open(['e']);
    const lines = linesOf(h, 'e');
    expect(lines[0]).toBe('nothing of this lane can be baked: every row binding it is refused (below)');
    expect(lines.slice(1).some((l) => /Contrast/.test(l))).toBe(true);
    expect(h.querySelector('[data-kfpv-lane="e"] .kfpv-line.bad')).not.toBeNull();
  });

  it('the two totals: this song and the show against the 2,000,000 one EXPORT ALL takes — a song whose timing is unknown is named, not counted', async () => {
    const saved = [{ ...preset([ROWS.a, ROWS.x, ROWS.b]), updatedAt: '2026-09-20T10:00:00.000Z' }];
    songDataFor(songId).lightactPresets = saved;
    addSong('Strata', [lane('a', 'fade', wave(200))], { presets: [{ ...preset([ROWS.a]), updatedAt: '2026-09-20T10:00:00.000Z' }] });
    addSong('Blind', [lane('a', 'fade', wave(8))], { analysis: false, presets: saved });
    const est = (keys: KfTrack['keys']) => estimateNativeKeys({ id: 'a', name: 'fade', smooth: true, keys }, { beatDur: 0.5 }, [], { errorTarget: 2e-4 });
    const mine = est([[0, 0.1], [4, 0.9, 'easeout'], [8, 0.2]]) + est(wave(400));                  // the Blend (a CHOICE) is not counted
    const show = mine + est(wave(200));
    const h = await open(['a']);
    const totals = [...h.querySelectorAll('.kfpv-total')].map((t) => t.textContent);
    expect(totals).toEqual([
      `this song ${formatCost(mine, false)} · the show ${formatCost(show, false)} of the 2,000,000 one EXPORT ALL takes`,
      'not counted: Blind — a song\'s beat length is known once it has been opened',
    ]);
    expect(show).toBeGreaterThan(20_000);
  });
});

describe('RUN AGAIN, CANCEL, and a PARAMETER\'s components', () => {
  it('CANCEL lets the run go (its signal aborted, the lanes back as they were); RUN AGAIN runs the lanes again', async () => {
    bind(ROWS.a);
    const signals: AbortSignal[] = [];
    let go: (() => void) | null = null;
    run.mockImplementation((song, ids, o) => new Promise((resolve, reject) => {
      signals.push(o!.signal!);
      o!.signal!.addEventListener('abort', () => reject(new HelperError('CANCELLED', 'the export preview was cancelled')));
      go = () => resolve(answer(song, ids));
    }));
    const h = await open(['a']);
    expect(run).toHaveBeenCalledTimes(1);
    expect(h.querySelector('.kfpv-spin')).not.toBeNull();
    expect(linesOf(h, 'a')).toEqual(['baking…']);
    expect(chip(h, 'RUN AGAIN').className).toContain('off');
    await act(async () => { chip(h, 'CANCEL').click(); });
    expect(signals[0].aborted).toBe(true);
    expect(useKfPreview.getState().lanes.a.status).toBe('idle');
    expect(h.querySelector('.kfpv-spin')).toBeNull();
    expect(chip(h, 'CANCEL').className).toContain('off');
    // RUN AGAIN: a new run, answered this time
    await act(async () => { chip(h, 'RUN AGAIN').click(); });
    expect(run).toHaveBeenCalledTimes(2);
    expect(signals[1].aborted).toBe(false);
    await act(async () => { go!(); });
    expect(useKfPreview.getState().lanes.a.status).toBe('done');
    expect(linesOf(h, 'a')[0]).toMatch(/^Track 1 › Notch · Opacity — 60,481 native keys/);
  });

  it('a PARAMETER\'s trackIds: every component is previewed in one run and listed', async () => {
    bind(ROWS.x, ROWS.y);
    const h = await open(['x', 'y', 'z']);
    expect(run.mock.calls.map((c) => [...c[1]])).toEqual([['x', 'y', 'z']]);
    expect(h.querySelector('.cap')!.textContent).toBe('PREVIEW EXPORT · RED · GREEN · BLUE');
    expect([...h.querySelectorAll('[data-kfpv-lane] .kfm-rcap')].map((c) => c.textContent)).toEqual(['RED', 'GREEN', 'BLUE']);
    expect(linesOf(h, 'x')[0]).toMatch(/^Track 1 › Notch · Red — /);
    expect(linesOf(h, 'y')[0]).toMatch(/^Track 1 › Notch · Green — /);
    expect(linesOf(h, 'z')[0]).toMatch(/^not bound — as a value control — /);
  });
});
