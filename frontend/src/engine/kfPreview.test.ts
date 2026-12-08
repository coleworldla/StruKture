/**
 * 0.25.0 — KEYFRAMES' side of the export preview (engine/kfPreview): a hand preview keeps each lane's result under its
 * hash and draws its marks in beats (ONE burst of lane marks per run), a second preview lets the first go, the scheduler
 * re-runs the lanes due — 600 ms after a change, in ONE request, never while playing, never past the 1,000,000 budget
 * (those turn STALE) — and a song switch lets everything go. laneCost says what a chip shows. The bakes themselves are
 * lightactPreview's (runLanePreviews, stubbed here: every other part of it is the real one — the targets, the snapshot,
 * the hash).
 */
import { createElement } from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// drawKf first (before state): the mock below must be the drawKf every module of the cycle gets
vi.mock('./drawKf', async (importOriginal) => {
  const real = await importOriginal<typeof import('./drawKf')>();
  return { ...real, setKfLaneMarksMany: vi.fn(real.setKfLaneMarksMany) };
});
vi.mock('./lightactPreview', async (importOriginal) => {
  const real = await importOriginal<typeof import('./lightactPreview')>();
  return { ...real, runLanePreviews: vi.fn() };
});

import { kfUi, setKfLaneMarksMany, type KfLaneMarks } from './drawKf';
import { AUTO_PREVIEW_MAX_NATIVE, cancelPreview, laneCost, previewLanes, useKfPreview, useKfPreviewScheduler } from './kfPreview';
import { laneHash, laneTargets, previewSnapshot, runLanePreviews, type LanePreviewResult, type LaneTarget } from './lightactPreview';
import type { BakeEachOutcome, ValueSummary } from './lightactBakeEach';
import { float32 } from './lightactBake';
import { newPreset } from './lightactExport';
import { HelperError } from './lightactJob';
import { useLightAct } from './lightactStore';
import { COST_NEAR, estimateNativeKeys } from './kfGen/cost';
import { useKeyframes } from './keyframes';
import { useMoods, type Mood } from './moods';
import { useTempo } from './tempo';
import { useTransport } from './clock';
import { DEFAULT_ENGINES, tcChasing, useTimecode, type NativeEngineState } from './timecode';
import { E, setActiveSong, songDataFor, type KfTrack } from './state';
import { useApp } from '@/store/app';
import { useSettings } from '@/settings/settings';
import { logEntries } from '@/log/log';
import type { Analysis } from './analysis';
import type { LaBindingRow, LaCatalog, LaVariable, LightActExportPreset } from './lightactTypes';

const D1 = float32(8);
const MAPPINGS = [{ id: 7001, name: 'Stage centre' }, { id: 7002, name: 'IMAG left' }];
const variable = (id: number, name: string, o: Partial<LaVariable> = {}): LaVariable => ({ id, name, variable_group_id: 102, variable_group_name: 'Notch', native_type: 1, curves: [{ id: id + 1, index: 0, native_type: 1 }], import_supported: true, unsupported_reason: null, ...o });
const catalog = (): LaCatalog => ({
  schema: 'lightact.curve-targets.v1', project_path: 'C:/Show/Show.la', project_sha256: 'f'.repeat(64), lightact_version: '4.16.0', writer_version: '4.16.0', notes: [],
  groups: [{ id: 1, name: 'Show', timelines: [{ id: 10, name: 'Fathom', tracks: [
    { id: 12, name: 'Track 1', index: 0, layers: [{ id: 100, name: 'Notch', start_seconds: 0, duration_seconds: 8, runtime_duration_seconds: D1, variables: [
      variable(1001, 'Opacity'), variable(1003, 'Gamma'), variable(1009, 'Hue'),
      variable(1005, 'Mapping', { native_type: 89, import_supported: false, unsupported_reason: 'a reference', reference: { options: MAPPINGS, current: 7001, keyed: false } }),
    ] }] },
  ] }] }],
});
const row = (id: string, sourceTrackId: string, variableId: number, variableName: string, o: Partial<LaBindingRow> = {}): LaBindingRow => ({ id, sourceTrackId, variableId, curveId: variableId + 1, variableName, layerId: 100, ...o });
const ROWS = {
  a: row('r1', 'a', 1001, 'Opacity'),
  big: row('r3', 'big', 1003, 'Gamma'),
  huge: row('r5', 'huge', 1009, 'Hue'),
  m: row('r4', 'm', 1005, 'Mapping', { choices: MAPPINGS }),
};
const preset = (rows: LaBindingRow[]): LightActExportPreset => ({ ...newPreset('C:/Show/Show.la', 'lp1'), destination: { groupId: 1, timelineId: 10, trackId: 12, layerId: 100 }, holdToLayerEnd: true, errorTarget: 2e-4, stepRampMs: 5, rows });

const lane = (id: string, name: string, keys: KfTrack['keys']): KfTrack => ({ id, name, addr: '', color: '#fff', smooth: true, keys });
/** n eased segments of a quarter beat, 0.05 ↔ 0.95: ~87 native keys each at an error target of 2e-4 */
const wave = (n: number): KfTrack['keys'] => Array.from({ length: n + 1 }, (_, i) => [i / 4, i % 2 ? 0.95 : 0.05, 'smooth']);
const FADE: KfTrack['keys'] = [[0, 0.1], [4, 0.9, 'easeout'], [8, 0.2]];

let songId = '';
function addSong(name: string, lanes: KfTrack[], tempoMap?: Analysis['tempoMap']): string {
  const i = useApp.getState().addSong({ name, dur: 400, bpm: 120, nEv: 0, source: '' });
  const id = useApp.getState().songs[i].id;
  const d = songDataFor(id);
  d.analysis = { dur: 400, beatDur: 0.5, bpm: 120, totalBeats: 800, ...(tempoMap ? { tempoMap } : {}) } as Analysis;
  d.kfTracks = lanes;
  d.paramGroups = [];
  d.lightactPresets = [];
  return id;
}
/** The song's LIGHTACT BRIDGE session with the catalog read: the exact targets, as EXPORT picks them. */
function bind(...rows: LaBindingRow[]): void {
  useLightAct.setState((s) => ({ catalog: catalog(), songId, preset: preset(rows), reports: {}, sessions: {}, rev: s.rev + 1 }));
}
const bumpKeys = () => useKeyframes.setState((s) => ({ rev: s.rev + 1 }));
const track = (id: string) => E.kfTracks.find((t) => t.id === id)!;

const summary = (o: Partial<ValueSummary> = {}): ValueSummary => ({
  name: 'x', sourceKeyCount: 3, nativeKeyCount: 60_481, modes: [], tolerance: 1e-4, maxErrorInitial: 8.7e-5, maxErrorAfterOneSave: 9.1e-5, modelSamples: 0, modelMaxDifference: 0,
  attempts: 1, constant: false, steps: 0, stepRampSeconds: 0.005, maxStepArrivalError: 0, timedChords: 0, timingSeconds: 0, keysAfterEnd: 0, mergedJumps: 0, stepWindows: [], mergedAt: [], ...o,
});
/** What each target of a lane comes back as, by the lane's id (a value target, else a CHOICE one). */
let outcomes: Record<string, (id: string, t: LaneTarget) => BakeEachOutcome> = {};
const valueOk = (o: Partial<ValueSummary> = {}, ticks = [0, 8]) => (id: string): BakeEachOutcome => ({ id, ok: true, kind: 'value', summary: summary(o), ticks: new Float64Array(ticks) });
const choiceOk = (switches: { seconds: number; band: number }[]) => (id: string): BakeEachOutcome => ({ id, ok: true, kind: 'choice', switches, nativeKeys: switches.length + 1, nativeExact: true });
/** The worker's answer as lightactPreview gives it: per lane, its real targets and hash, each target's outcome from `outcomes`. */
function answer(song: string, ids: readonly string[]): LanePreviewResult[] {
  const snap = previewSnapshot(song, ids)!;
  return ids.map((trackId) => {
    const info = laneTargets(song, trackId);
    return {
      songId: song, trackId, hash: laneHash(snap, trackId, info.targets), estimate: info.estimate, sourceKeys: track(trackId).keys.length, ms: 12,
      targets: info.targets.map((t) => ({ target: t, outcome: (outcomes[trackId] ?? valueOk())(`${trackId}|${t.id}`, t) })),
    };
  });
}
const run = vi.mocked(runLanePreviews);
const marksSet = vi.mocked(setKfLaneMarksMany);
const asked = () => run.mock.calls.map((c) => [...c[1]]);

let root: Root | undefined;
function mountScheduler(): void {
  const host = document.createElement('div');
  root = createRoot(host);
  function Panel() { useKfPreviewScheduler(); return null; }
  act(() => { root!.render(createElement(Panel)); });
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  useApp.setState({ songs: [], activeSong: 0 });
  useMoods.setState({ moods: [], rev: 0 });
  useTransport.setState({ playing: false });
  useTimecode.setState({ engines: DEFAULT_ENGINES(), native: [null, null, null, null] });
  useSettings.setState((s) => ({ set: { ...s.set, tcAutoPlay: false } }));
  songId = addSong('Fathom', [lane('a', 'fade', FADE.map((k) => [...k] as KfTrack['keys'][number])), lane('m', 'look', [[0, 0, 'stepped'], [4, 1, 'stepped'], [8, 0.2]]), lane('c', 'loose', [[0, 0.3], [6, 0.7]]), lane('big', 'sweep', wave(3000)), lane('huge', 'storm', [[0, 0.5], [8, 0.5]])],
    [{ start: 0, bpm: 120 }, { start: 4, bpm: 60 }]);
  setActiveSong(songId);
  useLightAct.setState({ catalog: null, preset: null, reports: {}, sessions: {}, songId: null, rev: 0 });
  outcomes = {};
  run.mockReset();
  run.mockImplementation((song, ids) => Promise.resolve(answer(song, ids)));
  marksSet.mockClear();
});
afterEach(() => {
  if (root) act(() => { root!.unmount(); });
  root = undefined;
  cancelPreview();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('previewLanes: one request, the results kept, the marks in beats', () => {
  it('keeps each result under its hash and draws its marks — seconds turned into beats on the tempo map, all in ONE burst; an ESTIMATE is marked so', async () => {
    bind(ROWS.a, ROWS.m);
    // 120 BPM for 4 s (8 beats), then 60 BPM: a second is 2 beats, then 1
    outcomes = {
      a: valueOk({ stepWindows: [{ t0: 2, t1: 2.5, at: 2.5 }], mergedAt: [5.5, 4.5], keysAfterEnd: 3 }, [1, 3, 5, 6]),
      m: choiceOk([{ seconds: 0, band: 0 }, { seconds: 3, band: 1 }, { seconds: 6, band: 0 }]),
    };
    await previewLanes(['a', 'm', 'c']);
    expect(asked()).toEqual([['a', 'm', 'c']]);
    expect(run.mock.calls[0][0]).toBe(songId);
    // the results, under their hashes; the lanes are now previewed by hand (auto)
    const lanes = useKfPreview.getState().lanes;
    const snap = previewSnapshot(songId, ['a', 'm', 'c'])!;
    for (const id of ['a', 'm', 'c']) {
      expect(lanes[id]).toMatchObject({ status: 'done', auto: true, stale: false, hash: laneHash(snap, id, laneTargets(songId, id).targets) });
      expect(lanes[id].result!.trackId).toBe(id);
    }
    // ONE burst of marks for the three lanes
    expect(marksSet).toHaveBeenCalledTimes(1);
    const burst = marksSet.mock.calls[0][0] as Map<string, KfLaneMarks | null>;
    expect([...burst.keys()]).toEqual(['a', 'm', 'c']);
    const a = burst.get('a')!;
    expect(a.state).toBe('exact');
    expect(a.ticks).toBeInstanceOf(Float64Array);
    expect([...a.ticks!]).toEqual([2, 6, 9, 10]);
    expect(a.windows).toEqual([{ from: 4, to: 5 }]);
    expect(a.afterEnd).toBe(12);                                                                    // the layer's end: 8 s = beat 12
    expect(a.merged).toEqual([8.5, 9.5]);                                                           // sorted
    expect(a.blocks).toBeUndefined();
    expect(burst.get('m')).toEqual({ state: 'exact', blocks: [
      { from: 0, to: 6, band: 0, count: 2, label: 'Stage centre' },
      { from: 6, to: 10, band: 1, count: 2, label: 'IMAG left' },
      { from: 10, to: 12, band: 0, count: 2, label: 'Stage centre' },
    ] });
    // the lane no row binds is baked as an ESTIMATE: its marks say so
    expect(lanes.c.result!.estimate).toBe(true);
    expect(burst.get('c')).toMatchObject({ state: 'estimate' });
    expect(kfUi.laneMarks.get('a')).toBe(a);
    expect(logEntries().at(-1)?.msg).toBe('PREVIEW EXPORT · FADE · LOOK · LOOSE — 60,481 native keys on the densest (FADE)');
  });

  it('a second preview lets the first go: its signal is aborted (the worker cancelled), and only the second one\'s results land', async () => {
    bind(ROWS.a, ROWS.m);
    const pending: { ids: readonly string[]; signal?: AbortSignal; go: () => void }[] = [];
    run.mockImplementation((song, ids, o) => new Promise((resolve, reject) => {
      o?.signal?.addEventListener('abort', () => reject(new HelperError('CANCELLED', 'the export preview was cancelled')));
      pending.push({ ids, signal: o?.signal, go: () => resolve(answer(song, ids)) });
    }));
    const first = previewLanes(['a']);
    expect(useKfPreview.getState().lanes.a.status).toBe('running');
    const second = previewLanes(['a', 'm']);
    expect(pending.map((p) => [...p.ids])).toEqual([['a'], ['a', 'm']]);
    expect(pending[0].signal!.aborted).toBe(true);
    expect(pending[1].signal!.aborted).toBe(false);
    await first;
    expect(useKfPreview.getState().lanes.a.status).toBe('running');                                  // the second run holds it
    pending[1].go();
    await second;
    expect(useKfPreview.getState().lanes.a.status).toBe('done');
    expect(useKfPreview.getState().lanes.m.status).toBe('done');
    // CANCEL: the run under way is let go, its lanes back to idle — their last results kept
    const third = previewLanes(['a']);
    cancelPreview();
    expect(pending[2].signal!.aborted).toBe(true);
    expect(useKfPreview.getState().lanes.a).toMatchObject({ status: 'idle', auto: true });
    expect(useKfPreview.getState().lanes.a.result).toBeDefined();
    await third;
    expect(useKfPreview.getState().lanes.a.status).toBe('idle');
  });

  it('a run that fails keeps its text on the lanes', async () => {
    bind(ROWS.a);
    run.mockImplementation(() => Promise.reject(new Error('the export preview needs its worker — reload the app')));
    await previewLanes(['a', 'c']);
    expect(useKfPreview.getState().lanes.a).toMatchObject({ status: 'error', error: 'the export preview needs its worker — reload the app' });
    expect(useKfPreview.getState().lanes.c.status).toBe('error');
  });
});

describe('the scheduler: the lanes due re-run by themselves', () => {
  beforeEach(() => { vi.useFakeTimers(); });

  it('an auto lane re-runs 600 ms after a key edit — only when its hash changed and its estimate is within 1,000,000', async () => {
    bind(ROWS.a);
    mountScheduler();
    await vi.advanceTimersByTimeAsync(600);
    expect(run).not.toHaveBeenCalled();                                                             // a cheap lane nobody previewed: nothing
    await previewLanes(['a']);
    expect(asked()).toEqual([['a']]);
    // a rev with nothing changed in the lane: its hash is its result's
    bumpKeys();
    await vi.advanceTimersByTimeAsync(600);
    expect(run).toHaveBeenCalledTimes(1);
    // a key moved: 600 ms after the last change, and not before
    track('a').keys[1][1] = 0.8;
    bumpKeys();
    await vi.advanceTimersByTimeAsync(300);
    track('a').keys[1][1] = 0.7;
    bumpKeys();
    await vi.advanceTimersByTimeAsync(599);
    expect(run).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(asked()).toEqual([['a'], ['a']]);
    expect(useKfPreview.getState().lanes.a).toMatchObject({ status: 'done', stale: false });
  });

  it('a lane over the budget turns STALE and does not run — and its marks come back when the edit is undone', async () => {
    bind(ROWS.a);
    mountScheduler();
    await previewLanes(['a']);
    const exact = kfUi.laneMarks.get('a')!;
    expect(exact.state).toBe('exact');
    const before = track('a').keys;
    track('a').keys = wave(12_000);
    const est = estimateNativeKeys({ id: 'a', name: 'fade', smooth: true, keys: track('a').keys }, { beatDur: 0.5 }, [], { errorTarget: 2e-4 });
    expect(est).toBeGreaterThan(AUTO_PREVIEW_MAX_NATIVE);
    bumpKeys();
    marksSet.mockClear();
    await vi.advanceTimersByTimeAsync(600);
    expect(run).toHaveBeenCalledTimes(1);
    expect(useKfPreview.getState().lanes.a).toMatchObject({ status: 'done', stale: true });
    expect(kfUi.laneMarks.get('a')).toEqual({ ...exact, state: 'stale' });
    expect(marksSet).toHaveBeenCalledTimes(1);
    // still over the budget after the next edit: still stale, still not run
    bumpKeys();
    await vi.advanceTimersByTimeAsync(600);
    expect(run).toHaveBeenCalledTimes(1);
    // undone: the lane is its result again — the marks as they were, nothing baked
    track('a').keys = before;
    bumpKeys();
    await vi.advanceTimersByTimeAsync(600);
    expect(run).toHaveBeenCalledTimes(1);
    expect(useKfPreview.getState().lanes.a.stale).toBe(false);
    expect(kfUi.laneMarks.get('a')).toBe(exact);
  });

  it('a CHOICE-bound lane and a value lane estimated at 200k or more run without being asked — every due lane in ONE request', async () => {
    bind(ROWS.a, ROWS.big, ROWS.m);
    expect(estimateNativeKeys({ id: 'big', name: 'sweep', smooth: true, keys: track('big').keys }, { beatDur: 0.5 }, [], { errorTarget: 2e-4 })).toBeGreaterThanOrEqual(COST_NEAR);
    mountScheduler();
    await vi.advanceTimersByTimeAsync(599);
    expect(run).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(asked()).toEqual([['m', 'big']]);                                                          // the lanes' order; the cheap bound lane and the unbound one wait for a hand
    expect(useKfPreview.getState().lanes.m).toMatchObject({ status: 'done', auto: false });
    // both changed: one request for both
    track('m').keys[1][1] = 0.4;
    track('big').keys[5][1] = 0.9;
    bumpKeys();
    await vi.advanceTimersByTimeAsync(600);
    expect(asked()).toEqual([['m', 'big'], ['m', 'big']]);
  });

  it('a hand preview lets an automatic run go — and the scheduler takes those lanes up again once the hand run is over', async () => {
    bind(ROWS.a, ROWS.big, ROWS.m);
    const pending: (() => void)[] = [];
    run.mockImplementation((song, ids, o) => new Promise((resolve, reject) => {
      o?.signal?.addEventListener('abort', () => reject(new HelperError('CANCELLED', 'the export preview was cancelled')));
      pending.push(() => resolve(answer(song, ids)));
    }));
    mountScheduler();
    await vi.advanceTimersByTimeAsync(600);
    expect(asked()).toEqual([['m', 'big']]);
    const hand = previewLanes(['a']);
    expect(run.mock.calls[0][2]!.signal!.aborted).toBe(true);
    expect(useKfPreview.getState().lanes.m.status).toBe('idle');
    pending[1]();
    await hand;
    expect(useKfPreview.getState().lanes.a.status).toBe('done');
    expect(asked()).toEqual([['m', 'big'], ['a'], ['m', 'big']]);
  });

  it('nothing is baked while the song plays, but an edited lane turns STALE at once; what waited runs on stop', async () => {
    bind(ROWS.a);
    mountScheduler();
    await previewLanes(['a']);
    const exact = kfUi.laneMarks.get('a')!;
    useTransport.setState({ playing: true });
    track('a').keys[1][1] = 0.6;
    bumpKeys();
    await vi.advanceTimersByTimeAsync(600);
    expect(run).toHaveBeenCalledTimes(1);
    // the STALE pass does not wait for the stop — the lane is dashed and its warning up while it plays
    expect(useKfPreview.getState().lanes.a).toMatchObject({ status: 'done', stale: true });
    expect(kfUi.laneMarks.get('a')).toEqual({ ...exact, state: 'stale' });
    await vi.advanceTimersByTimeAsync(5000);
    expect(run).toHaveBeenCalledTimes(1);
    useTransport.setState({ playing: false });
    await vi.advanceTimersByTimeAsync(0);
    expect(asked()).toEqual([['a'], ['a']]);
    expect(useKfPreview.getState().lanes.a).toMatchObject({ status: 'done', stale: false });
    expect(kfUi.laneMarks.get('a')!.state).toBe('exact');
  });

  it('FOLLOW or Auto-play merely armed with no timecode arriving is no chase — an edited hand lane re-runs and a CHOICE lane gets its blocks', async () => {
    const engines = DEFAULT_ENGINES();
    engines[2] = { ...engines[2], on: true, follow: true };                                           // LTC with its FOLLOW chip, nothing locked
    useTimecode.setState({ engines });
    expect(tcChasing()).toBe(true);                                                                   // armed
    expect(useTransport.getState().playing).toBe(false);
    bind(ROWS.a, ROWS.m);
    outcomes = { m: choiceOk([{ seconds: 0, band: 0 }, { seconds: 3, band: 1 }]) };
    mountScheduler();
    await previewLanes(['a']);
    const exact = kfUi.laneMarks.get('a')!;
    track('a').keys[1][1] = 0.55;
    bumpKeys();
    await vi.advanceTimersByTimeAsync(600);
    expect(asked()).toEqual([['a'], ['a', 'm']]);
    expect(useKfPreview.getState().lanes.a).toMatchObject({ status: 'done', stale: false });
    expect(kfUi.laneMarks.get('a')).not.toBe(exact);
    expect(kfUi.laneMarks.get('m')!.blocks!.length).toBe(2);
    // Auto-play instead of the chip: still only armed
    engines[2] = { ...engines[2], follow: false };
    useTimecode.setState({ engines: [...engines] });
    useSettings.setState((s) => ({ set: { ...s.set, tcAutoPlay: true } }));
    expect(tcChasing()).toBe(true);
    track('a').keys[1][1] = 0.45;
    bumpKeys();
    await vi.advanceTimersByTimeAsync(600);
    expect(asked()).toEqual([['a'], ['a', 'm'], ['a']]);
  });

  it('while a chasing engine is locked the bakes wait — the edited lane turns STALE at once and re-runs when the lock drops', async () => {
    const engines = DEFAULT_ENGINES();
    engines[2] = { ...engines[2], on: true, follow: true };
    const locked: NativeEngineState = { inputLocked: true, sourceState: 'running', timecode: '01:00:04:00', currentSec: 3604, generatorRunning: false };
    // the operator paused by hand while the timecode runs (FOLLOW holds): the transport is stopped, the clock is still arriving
    useTimecode.setState({ engines, native: [null, null, locked, null] });
    bind(ROWS.a);
    mountScheduler();
    await previewLanes(['a']);                                                                        // a hand run goes out whatever the clock does
    const exact = kfUi.laneMarks.get('a')!;
    track('a').keys[1][1] = 0.55;
    bumpKeys();
    await vi.advanceTimersByTimeAsync(5000);
    expect(run).toHaveBeenCalledTimes(1);
    expect(useKfPreview.getState().lanes.a.stale).toBe(true);
    expect(kfUi.laneMarks.get('a')).toEqual({ ...exact, state: 'stale' });
    // a lock on an engine that does not chase holds nothing
    useTimecode.setState({ engines: DEFAULT_ENGINES().map((en, i) => (i === 2 ? { ...en, on: true } : en)) });
    await vi.advanceTimersByTimeAsync(0);
    expect(asked()).toEqual([['a'], ['a']]);
    expect(useKfPreview.getState().lanes.a).toMatchObject({ status: 'done', stale: false });
    // chasing again, locked: an edit waits; the source stops (the lock drops) and what waited runs
    useTimecode.setState({ engines });
    track('a').keys[1][1] = 0.35;
    bumpKeys();
    await vi.advanceTimersByTimeAsync(600);
    expect(run).toHaveBeenCalledTimes(2);
    expect(useKfPreview.getState().lanes.a.stale).toBe(true);
    useTimecode.setState({ native: [null, null, { ...locked, inputLocked: false, sourceState: 'stopped' }, null] });
    await vi.advanceTimersByTimeAsync(0);
    expect(asked()).toEqual([['a'], ['a'], ['a']]);
    expect(useKfPreview.getState().lanes.a.stale).toBe(false);
    expect(kfUi.laneMarks.get('a')!.state).toBe('exact');
  });

  it('a mood\'s fader re-runs a lane it reaches, after the debounce; a tempo edit re-runs it too', async () => {
    bind(ROWS.a);
    const mood = (weight: number): Mood => ({ id: 'm1', name: 'Drop', color: '#f00', weight, mods: { 'name:fade': { gain: 1.5, offset: 0, invert: false } } } as Mood);
    useMoods.setState({ moods: [mood(0.3)], rev: 1 });
    mountScheduler();
    await previewLanes(['a']);
    // a MIDI fader: many moves, one run after the last
    for (const w of [0.35, 0.4, 0.45]) { useMoods.setState((s) => ({ moods: [mood(w)], rev: s.rev + 1 })); await vi.advanceTimersByTimeAsync(200); }
    expect(run).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(400);
    expect(asked()).toEqual([['a'], ['a']]);
    // the tempo map: every key is another time
    E.A!.tempoMap = [{ start: 0, bpm: 120 }, { start: 4, bpm: 90 }];
    useTempo.setState((s) => ({ rev: s.rev + 1 }));
    await vi.advanceTimersByTimeAsync(600);
    expect(asked()).toEqual([['a'], ['a'], ['a']]);
  });

  it('a song switch lets every result and mark go', async () => {
    bind(ROWS.a, ROWS.m);
    outcomes = { m: choiceOk([{ seconds: 0, band: 0 }, { seconds: 2, band: 1 }]) };
    mountScheduler();
    await previewLanes(['a', 'm']);
    expect(Object.keys(useKfPreview.getState().lanes)).toEqual(['a', 'm']);
    expect(kfUi.laneMarks.size).toBe(2);
    const other = addSong('Strata', [lane('x', 'other', [[0, 0.2], [8, 0.4]])]);
    setActiveSong(other);
    expect(useKfPreview.getState().lanes).toEqual({});
    expect(kfUi.laneMarks.size).toBe(0);
    expect(laneCost('a')).toBeNull();
    await vi.advanceTimersByTimeAsync(600);
    expect(run).toHaveBeenCalledTimes(1);                                                             // nothing of the new song is due
  });

  it('a song switch away and back keeps the lanes previewed by hand in that song — they re-run by themselves, and again after an edit', async () => {
    bind(ROWS.a);
    mountScheduler();
    await previewLanes(['a']);
    expect(useKfPreview.getState().lanes.a.auto).toBe(true);
    const lines = () => logEntries().filter((e) => e.msg.startsWith('PREVIEW EXPORT')).length;
    const logged = lines();
    // the other song has a lane of the same id, never previewed there: it stays put
    const other = addSong('Strata', [lane('a', 'other', [[0, 0.2], [8, 0.4]])]);
    setActiveSong(other);
    await vi.advanceTimersByTimeAsync(600);
    expect(run).toHaveBeenCalledTimes(1);
    setActiveSong(songId);
    expect(useKfPreview.getState().lanes).toEqual({});                                               // the results and marks went with the switch
    expect(kfUi.laneMarks.has('a')).toBe(false);
    await vi.advanceTimersByTimeAsync(599);
    expect(run).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(asked()).toEqual([['a'], ['a']]);
    expect(run.mock.calls[1][0]).toBe(songId);
    expect(useKfPreview.getState().lanes.a).toMatchObject({ status: 'done', auto: true, stale: false });
    expect(kfUi.laneMarks.has('a')).toBe(true);
    expect(lines()).toBe(logged);                                                                     // an automatic run writes no LOG line
    track('a').keys[1][1] = 0.55;
    bumpKeys();
    await vi.advanceTimersByTimeAsync(600);
    expect(asked()).toEqual([['a'], ['a'], ['a']]);
  });
});

describe('laneCost: what a lane\'s chip shows', () => {
  beforeEach(() => { vi.useFakeTimers(); });

  it('null for a lane no row binds (and for a lane that is gone), whatever its estimate', () => {
    bind(ROWS.a);
    track('c').keys = wave(9000);
    expect(laneCost('c')).toBeNull();
    expect(laneCost('nope')).toBeNull();
  });

  it('the estimate until a preview of the lane as it is; the exact count then; the estimate again once an edit has been still for 300 ms', async () => {
    bind(ROWS.a, ROWS.big);
    const estimate = (id: string) => estimateNativeKeys({ id, name: track(id).name, smooth: true, keys: track(id).keys }, { beatDur: 0.5, tempoMap: E.A!.tempoMap }, [], { errorTarget: 2e-4 });
    expect(laneCost('big')).toEqual({ native: estimate('big'), exact: false, level: 'near', bound: true });
    outcomes = { big: valueOk({ nativeKeyCount: 242_424 }) };
    await previewLanes(['big']);
    expect(laneCost('big')).toEqual({ native: 242_424, exact: true, level: 'near', bound: true });
    // an edit: the last answer is kept while the keys move, the estimate once they are still
    track('big').keys[3][1] = 0.5;
    bumpKeys();
    expect(laneCost('big')!.exact).toBe(true);
    const bumped = useKfPreview.getState().rev;
    await vi.advanceTimersByTimeAsync(301);
    expect(useKfPreview.getState().rev).toBeGreaterThan(bumped);                                      // the chips are asked to count again
    expect(laneCost('big')).toEqual({ native: estimate('big'), exact: false, level: 'near', bound: true });
    // a CHOICE-only lane: nothing to count until it is previewed, then its switches
    bind(ROWS.m);
    expect(laneCost('m')).toEqual({ native: 0, exact: false, level: 'ok', bound: true });
    outcomes = { m: choiceOk([{ seconds: 0, band: 0 }, { seconds: 2, band: 1 }, { seconds: 3, band: 0 }]) };
    await previewLanes(['m']);
    expect(laneCost('m')).toEqual({ native: 4, exact: true, level: 'ok', bound: true, choiceSwitches: 3 });
  });
});
