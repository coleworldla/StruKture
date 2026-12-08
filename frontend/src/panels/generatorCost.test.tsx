/**
 * 0.25.0 — the GENERATOR's footer says what LightAct would get for the target lane after APPLY (spec §9, §7.5): the
 * native-key estimate of the lane as APPLY leaves it, beside the key count — ONLY for a lane a saved preset's value
 * row binds. Grey under 200,000, amber near the 400,000 a LightAct lane takes, red over it; APPLY stays allowed and
 * KEY_WARN keeps its own line. And the RANGE chip: GENERATOR › RANGE writes into the KEYFRAMES range, named on the
 * info line.
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GeneratorPanel } from './Generator';
import { DEFAULT_BEHAVIOR, DEFAULT_DRUMS, DEFAULT_SHAPE, NO_KF_RANGE, useGenerator } from '@/engine/generator';
import { setKfRange } from '@/engine/drawKf';
import { newPreset } from '@/engine/lightactExport';
import { useLightAct } from '@/engine/lightactStore';
import { useMoods } from '@/engine/moods';
import { useGenGallery } from '@/engine/kfGen/gallery';
import { E, setActiveSong, songDataFor, type KfPoint } from '@/engine/state';
import { useApp } from '@/store/app';
import { useTransport } from '@/engine/clock';
import type { Analysis } from '@/engine/analysis';
import type { LightActExportPreset } from '@/engine/lightactTypes';

let root: Root | undefined;
let host: HTMLDivElement | undefined;

/** The estimate's calibration song: 120 BPM, 480 beats (4 minutes). */
function analysis(): Analysis {
  const n = 7200;
  const energy = new Float32Array(n).map((_, i) => i / n);
  const C = { full: energy, low: energy, bass: energy, mid: energy, high: energy, pitch: energy, energy, brightness: energy, vocal: energy, density: energy };
  const beats = Array.from({ length: 480 }, (_, i) => i * 0.5);
  return {
    dur: 240, sr: 44100, C, pitchData: new Float32Array(0), wpk: new Float32Array(0), flux: new Float32Array(n), bpm: 120, beatDur: 0.5, beats, downbeats: beats.filter((_, i) => i % 4 === 0),
    events: { KICK: [], SNARE: [], HAT: [] }, allEvents: [],
    sections: [{ start: 0, end: 64, e: 0.2, name: 'VERSE', color: '#7dd8ff' }, { start: 64, end: 80, e: 0.8, name: 'CHORUS 2', color: '#ff4d8f' }, { start: 80, end: 240, e: 0.5, name: 'OUTRO', color: '#fff' }],
    bassNotes: [], totalBeats: 480,
  } as unknown as Analysis;
}

/** A saved preset (no project read this session: the ESTIMATE path) with one value row binding the lane `bound`. */
const preset = (bound: string): LightActExportPreset => ({
  ...newPreset('C:/Show/Show.la', 'lp1'), destination: { groupId: 1, timelineId: 10, trackId: 12, layerId: 100 },
  rows: [{ id: 'r1', sourceTrackId: bound, variableId: 1001, curveId: 1002, variableName: 'Opacity', layerId: 100 }],
  updatedAt: '2026-09-20T10:00:00.000Z',
});

function mount() {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => { root!.render(<div data-panel-key="generator"><GeneratorPanel /></div>); });
}
const $ = <T extends Element = HTMLElement>(sel: string) => host!.querySelector<T>(sel);
const $$ = (sel: string) => [...host!.querySelectorAll<HTMLElement>(sel)];
const chip = (label: string) => $$('.seg > div, .gn-chip').find((c) => c.textContent === label)!;
const sine = (cycleBeats: number) => act(() => { useGenerator.setState({ gen: null, source: 'shape', shape: { ...DEFAULT_SHAPE(), wave: 'sine', cycleBeats } }); });

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  try { localStorage.clear(); } catch { /* none */ }
  useGenGallery.setState({ recent: [], favs: [] });
  useLightAct.setState({ catalog: null, preset: null, reports: {}, sessions: {}, songId: null, rev: 0 });
  useMoods.setState({ moods: [], rev: 0 });
  const i = useApp.getState().addSong({ name: 'Cost', dur: 240, bpm: 120, nEv: 0, source: '' });
  const song = useApp.getState().songs[i];
  const d = songDataFor(song.id);
  d.analysis = analysis();
  d.kfTracks = [
    { id: 'kt1', name: 'Beam', addr: '', color: '#ff4d8f', smooth: true, keys: [[0, 0.5, 'linear'], [480, 0.5]] as KfPoint[] },
    { id: 'kt2', name: 'Wash', addr: '', color: '#7dd8ff', smooth: true, keys: [[0, 0.5, 'linear'], [480, 0.5]] as KfPoint[] },
  ];
  d.cues = [];
  d.lightactPresets = [preset('kt1')];
  setActiveSong(song.id);
  useApp.setState({ kfSel: 'kt1', secIdx: 0 });
  useTransport.setState({ loopA: null, loopB: null });
  useGenerator.setState({ source: 'shape', shape: DEFAULT_SHAPE(), drums: DEFAULT_DRUMS(), analysis: { lane: 'ENERGY', everyBeats: 2 }, behavior: DEFAULT_BEHAVIOR(), rangeMode: 'song', custom: { from: 0, to: 16 }, blend: 'replace', gen: null, params: {}, mods: [], modsBy: {} });
});

afterEach(() => {
  act(() => { root?.unmount(); });
  host?.remove();
  root = undefined;
  host = undefined;
  setKfRange(null);
  vi.unstubAllGlobals();
});

describe('GENERATOR footer: the export cost of a bound lane (0.25.0)', () => {
  it('a ½-beat SINE over 480 beats on a bound lane is red — over the 400,000 a lane takes — while KEY_WARN stays silent (7,681 keys)', () => {
    sine(0.5);
    mount();
    const count = $('.gn-count')!;
    expect(count.textContent).toBe('7,681 keys');
    expect(count.classList.contains('warn')).toBe(false);
    const cost = $('.gn-cost')!;
    expect(cost.classList.contains('over')).toBe(true);
    expect(cost.textContent).toMatch(/^≈ 4\d\dk native keys — over the 400,000 a LightAct lane takes: a slower rate or a straighter shape$/);
    expect(cost.title).toMatch(/PREVIEW EXPORT gives the exact count/);
    // APPLY stays allowed
    expect($('.gn-apply')!.classList.contains('off')).toBe(false);
  });

  it('a 4-beat SINE is grey, ≈ 6xk; a 1-beat one amber, near the limit', () => {
    sine(4);
    mount();
    expect($('.gn-cost')!.textContent).toMatch(/^≈ 6\dk native keys$/);
    expect($('.gn-cost')!.classList.contains('ok')).toBe(true);
    sine(1);
    expect($('.gn-cost')!.textContent).toMatch(/^≈ 2\d\dk native keys — near the 400,000 a LightAct lane takes$/);
    expect($('.gn-cost')!.classList.contains('near')).toBe(true);
  });

  it('the same SINE on a lane no value row binds shows no cost line', () => {
    sine(0.5);
    act(() => { useApp.setState({ kfSel: 'kt2' }); });
    mount();
    expect($('.gn-count')!.textContent).toBe('7,681 keys');
    expect($('.gn-cost')).toBeNull();
    // bind it (a newer preset): the line follows the binding
    act(() => { songDataFor(E.songId!).lightactPresets = [{ ...preset('kt2'), updatedAt: '2026-09-21T10:00:00.000Z' }]; useLightAct.setState((s) => ({ rev: s.rev + 1 })); });
    expect($('.gn-cost')!.classList.contains('over')).toBe(true);
  });
});

describe('GENERATOR › RANGE chip (0.25.0)', () => {
  it('selects the mode; with no KEYFRAMES range nothing is previewed and APPLY is off; a range is named on the info line', () => {
    sine(4);
    mount();
    expect($$('.gn-range > div').map((c) => c.textContent)).toEqual(['SONG', 'LOOP', 'SECTION', 'RANGE', 'SELECTION', 'VIEW', 'CUSTOM']);
    act(() => { chip('RANGE').click(); });
    expect(useGenerator.getState().rangeMode).toBe('range');
    expect(chip('RANGE').classList.contains('on')).toBe(true);
    expect($('.gn-rangeinfo')!.textContent).toBe(NO_KF_RANGE);
    expect($('.gn-count')!.textContent).toBe('0 keys');
    expect($('.gn-apply')!.classList.contains('off')).toBe(true);
    expect($('.gn-cost')).toBeNull();
    act(() => { setKfRange({ from: 128, to: 160, label: 'CHORUS 2', source: 'section' }); });
    expect($('.gn-rangeinfo')!.textContent).toBe('RANGE · CHORUS 2 · bars 33–40 · beats 128 → 160 · 8 bars');
    expect($('.gn-apply')!.classList.contains('off')).toBe(false);
    expect($('.gn-cost')!.textContent).toMatch(/native keys$/);
    // APPLY writes into the range and leaves it there
    act(() => { $('.gn-apply')!.click(); });
    const tr = E.kfTracks[0];
    expect(tr.keys.filter((k) => k[0] > 0 && k[0] < 128)).toEqual([]);
    expect(tr.keys.filter((k) => k[0] > 128 && k[0] < 160).length).toBeGreaterThan(4);
    expect($('.gn-rangeinfo')!.textContent).toContain('RANGE · CHORUS 2');
  });
});
