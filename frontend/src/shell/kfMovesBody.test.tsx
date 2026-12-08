/**
 * 0.25.0 — the REPEAT… / LOOP… / STUTTER ×N… / CHASE… body (shell/KfMovesBody.tsx): each kind's rows, a summary that
 * follows the options (planned again 80 ms after a change), the options kept as the device's habits across a remount,
 * the ghost of the plan on the hover layer (its spans the placements) taken away when the body goes, the button that
 * writes ONE undo step and closes, a refusal that turns the button off and says why, and the native-key estimate only
 * on a lane a LightAct preset binds.
 */
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { KfMovesBody, type MoveKind } from './KfMovesBody';
import type { MoveSource } from '@/engine/kfMoves';
import { kfUi, setKfRange } from '@/engine/drawKf';
import { clearHistory, undoDepth } from '@/engine/notes';
import { allSongData, E, setActiveSong, songDataFor, type KfPoint, type KfTrack, type ParameterGroup } from '@/engine/state';
import { newPreset } from '@/engine/lightactExport';
import { useLightAct } from '@/engine/lightactStore';
import { useMoods } from '@/engine/moods';
import type { Analysis, Section } from '@/engine/analysis';
import type { LightActExportPreset } from '@/engine/lightactTypes';
import { useApp } from '@/store/app';
import { DEFAULT_KF_MOVES, usePrefs } from '@/persist/prefs';
import { clearLog } from '@/log/log';

const sec = (name: string, from: number, to: number): Section => ({ name, start: from / 2, end: to / 2, e: 0.5, color: '#fff' });
function analysis(): Analysis {
  const f = new Float32Array(10).fill(0.5);
  return {
    dur: 80, sr: 44100, bpm: 120, beatDur: 0.5, totalBeats: 160, beats: [0], downbeats: [0],
    C: { full: f, low: f, bass: f, mid: f, high: f, pitch: f, energy: f, brightness: f, vocal: f, density: f },
    flux: f, wpk: f, pitchData: f, events: { KICK: [], SNARE: [], HAT: [] }, allEvents: [], bassNotes: [],
    sections: [sec('INTRO', 0, 16), sec('CHORUS', 16, 48), sec('VERSE', 48, 64), sec('CHORUS 2', 64, 96), sec('CHORUS 3', 96, 120), sec('OUTRO', 120, 160)],
  } as Analysis;
}
const lin = (ks: [number, number][]): KfPoint[] => ks.map(([b, v], i): KfPoint => (i < ks.length - 1 ? [b, v, 'linear'] : [b, v]));
const lane = (id: string, keys: KfPoint[]): KfTrack => ({ id, name: id.toUpperCase(), addr: '', color: '#fff', smooth: false, keys });
const vec2: ParameterGroup = {
  id: 'g', label: 'POS', kind: 'vec2', linkKeyEdits: true,
  components: [{ id: 'cx', label: 'X', scalarTrackId: 'x', units: '', authoredRange: [0, 1], constantValue: 0 }, { id: 'cy', label: 'Y', scalarTrackId: 'y', units: '', authoredRange: [0, 1], constantValue: 0 }],
};
let songId = '';
function load() {
  clearHistory();
  clearLog();
  allSongData().clear();
  useApp.setState({ songs: [], activeSong: 0, kfSnap: true });
  useLightAct.setState({ catalog: null, preset: null, reports: {}, sessions: {}, songId: null, rev: 0 });
  useMoods.setState({ moods: [], rev: 0 });
  usePrefs.setState({ kfMoves: DEFAULT_KF_MOVES });
  const i = useApp.getState().addSong({ name: 'Fathom', dur: 80, bpm: 120, nEv: 0, source: '' });
  songId = useApp.getState().songs[i].id;
  const d = songDataFor(songId);
  d.analysis = analysis();
  d.kfTracks = [
    lane('a', lin([[0, 0.1], [16, 0.2], [24, 0.9], [32, 0.3], [40, 0.7], [48, 0.4], [64, 0.5], [80, 0.2], [96, 0.6], [120, 0.3], [160, 0.5]])),
    lane('b', lin([[0, 0.5], [16, 0.5], [20, 0.8], [28, 0.2], [36, 0.9], [44, 0.1], [48, 0.6], [70, 0.4], [100, 0.9], [160, 0.2]])),
    lane('x', lin([[0, 0.3], [16, 0.4], [32, 0.8], [48, 0.2], [96, 0.5], [160, 0.1]])),
    lane('y', lin([[0, 0.6], [16, 0.1], [40, 0.9], [48, 0.3], [100, 0.4], [160, 0.7]])),
  ];
  d.paramGroups = [vec2];
  d.lightactPresets = [];
  setActiveSong(songId);
  E.kfSolo = null;
  kfUi.multi = new Set(); kfUi.keySel = null; kfUi.range = null; kfUi.ghost = null;
}
const byId = (id: string) => E.kfTracks.find((t) => t.id === id)!;
const selectOn = (id: string, from: number, to: number) => { kfUi.keySel = null; kfUi.multi = new Set(byId(id).keys.filter((k) => k[0] >= from && k[0] <= to)); };

let root: Root | undefined;
let host: HTMLDivElement | undefined;
function render(el: ReactNode): HTMLDivElement {
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host);
  act(() => { root!.render(el); });
  return host;
}
function unmount() { if (root) act(() => { root!.unmount(); }); root = undefined; host?.remove(); host = undefined; }
const body = (kind: MoveKind, source: MoveSource, close = vi.fn()) => ({ h: render(<KfMovesBody kind={kind} source={source} close={close} />), close });
const caps = (h: HTMLElement) => [...h.querySelectorAll('.kfm-rcap')].map((e) => e.textContent);
const chip = (h: HTMLElement, text: string) => [...h.querySelectorAll('.kfm-chip')].find((e) => e.textContent === text) as HTMLElement | undefined;
const click = (el: Element | null | undefined) => { act(() => { (el as HTMLElement).click(); }); };
const settle = () => act(() => { vi.advanceTimersByTime(100); });
const summary = (h: HTMLElement) => h.querySelector('.kfmv-sum')?.textContent ?? '';
const button = (h: HTMLElement) => h.querySelector('.kfmv-go .kfm-chip') as HTMLElement;

beforeEach(() => { vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); vi.useFakeTimers(); load(); });
afterEach(() => { unmount(); vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('each kind: its rows, and a summary that follows the options', () => {
  it('REPEAT from a range: ON, FAMILY, IN, ALIGN, FIT (and MODE with LOOP) — no TILE for a range; unticking a member re-plans', () => {
    setKfRange({ from: 16, to: 48, label: 'CHORUS', source: 'section' });
    const { h } = body('repeat', { kind: 'range' });
    expect(h.querySelector('.cap')!.textContent).toBe('REPEAT · CHORUS · BARS 5–12 · 4 LANES');
    expect(caps(h)).toEqual(['ON', 'FAMILY', 'IN', 'ALIGN', 'FIT']);
    expect(chip(h, 'EVERY CHORUS')!.className).toContain('on');
    expect(chip(h, 'CHORUS 2')!.className).toContain('on');
    expect(chip(h, 'CHORUS')!.className).not.toContain('on');                    // (the phrase's own: not ticked)
    expect(summary(h)).toMatch(/^CHORUS ×2 · 4 lanes · \d+ keys$/);
    click(chip(h, 'CHORUS 3'));
    settle();
    expect(summary(h)).toMatch(/^CHORUS ×1 · 4 lanes · \d+ keys$/);
    click(chip(h, 'LOOP'));
    settle();
    expect(caps(h)).toEqual(['ON', 'FAMILY', 'IN', 'ALIGN', 'FIT', 'MODE']);
  });

  it('LOOP from a selection: MODE, UNTIL, LAST, TILE — SONG END instead of the section\'s end makes more copies', () => {
    selectOn('a', 24, 32);
    const { h } = body('loop', { kind: 'selection' });
    expect(caps(h)).toEqual(['MODE', 'UNTIL', 'LAST', 'TILE · 8 BEATS']);
    expect(chip(h, 'END OF CHORUS')!.className).toContain('on');
    expect(summary(h)).toMatch(/^LOOP ×2 · 1 lane · \d+ keys$/);
    click(chip(h, 'SONG END'));
    settle();
    expect(summary(h)).toMatch(/^LOOP ×16 · 1 lane · \d+ keys$/);
  });

  it('STUTTER: SLICE and TIMES; CHASE: STEP, ORDER and the tempo note', () => {
    selectOn('a', 24, 32);
    const s = body('stutter', { kind: 'selection' });
    expect(caps(s.h)).toEqual(['SLICE', 'TIMES']);
    expect(summary(s.h)).toMatch(/^STUTTER 1\/8 ×4 · 1 lane · \d+ keys$/);
    click(chip(s.h, '×8'));
    settle();
    expect(summary(s.h)).toMatch(/^STUTTER 1\/8 ×8 · 1 lane/);
    unmount();
    selectOn('a', 16, 48);
    for (const k of byId('b').keys.filter((k) => k[0] >= 16 && k[0] <= 48)) kfUi.multi.add(k);
    const c = body('chase', { kind: 'selection' });
    expect(caps(c.h)).toEqual(['STEP · BEATS', 'ORDER']);
    expect(c.h.textContent).toContain('a delay in beats follows the tempo — a tempo change moves it in seconds');
    expect(summary(c.h)).toMatch(/^CHASE ×1 · step 1\/4 · 1 lane · \d+ keys$/);
  });

  it('CHASE across a LINKed parameter\'s components says what LINK loses', () => {
    const { h } = body('chase', { kind: 'parameter', groupId: 'g' });
    expect(h.textContent).toContain('the components will no longer share key beats — a LINK drag afterwards pairs only keys that still do');
  });
});

describe('habits, the ghost, the button, a refusal and the cost', () => {
  it('the options are the device\'s habits: PING-PONG is still lit after the body is opened again', () => {
    selectOn('a', 24, 32);
    const first = body('loop', { kind: 'selection' });
    click(chip(first.h, 'PING-PONG'));
    expect(usePrefs.getState().kfMoves.loopMode).toBe('pingpong');
    unmount();
    const again = body('loop', { kind: 'selection' });
    expect(chip(again.h, 'PING-PONG')!.className).toContain('on');
    expect(chip(again.h, 'CYCLE')!.className).not.toContain('on');
  });

  it('the ghost shows the plan inside its placements, on the hover layer, and goes with the body', () => {
    setKfRange({ from: 16, to: 48, label: 'CHORUS', source: 'section' });
    body('repeat', { kind: 'range' });
    const g = kfUi.ghost!;
    expect(g.spans).toEqual([{ from: 64, to: 96 }, { from: 96, to: 120 }]);
    expect(g.edits.map((e) => e.trId)).toEqual(['a', 'b', 'x', 'y']);
    expect(g.label).toBe('REPEAT · CHORUS ×2');
    unmount();
    expect(kfUi.ghost).toBeNull();
  });

  it('the button writes ONE undo step from the lanes as they are then, and closes', () => {
    setKfRange({ from: 16, to: 48, label: 'CHORUS', source: 'section' });
    const { h, close } = body('repeat', { kind: 'range' });
    const depth = undoDepth();
    expect(button(h).textContent).toBe('REPEAT');
    expect(button(h).className).toContain('on');
    click(button(h));
    expect(undoDepth()).toBe(depth + 1);
    expect(close).toHaveBeenCalledTimes(1);
  });

  it('a refusal turns the button off and says why — nothing is written', () => {
    selectOn('a', 40, 64);                                                       // runs past CHORUS's end at 48
    const { h, close } = body('loop', { kind: 'selection' });
    expect(h.querySelector('.kfmv-refused')!.textContent).toBe('the phrase runs past the end of CHORUS — pick SONG END or N TIMES');
    expect(button(h).className).toContain('off');
    const depth = undoDepth();
    click(button(h));
    expect(undoDepth()).toBe(depth);
    expect(close).not.toHaveBeenCalled();
    unmount();
    const r = body('repeat', { kind: 'range' });
    expect(r.h.querySelector('.kfmv-refused')!.textContent).toBe('no range in KEYFRAMES — double-click a section in the band');
    expect(button(r.h).className).toContain('off');
  });

  it('an unbound lane shows no native-key estimate; a lane a saved preset binds does', () => {
    setKfRange({ from: 16, to: 48, label: 'CHORUS', source: 'section' });
    const unbound = body('repeat', { kind: 'range' });
    expect(summary(unbound.h)).not.toMatch(/native keys|≈/);
    unmount();
    const preset: LightActExportPreset = { ...newPreset('C:/Show/Show.la', 'lp1'), destination: { groupId: 1, timelineId: 10, trackId: 12, layerId: 100 }, errorTarget: 2e-4, rows: [{ id: 'r1', sourceTrackId: 'b', variableId: 1001, curveId: 1002, variableName: 'Opacity', layerId: 100 }] };
    songDataFor(songId).lightactPresets = [preset];
    useLightAct.setState((s) => ({ rev: s.rev + 1 }));                          // (as saving a preset does)
    const bound = body('repeat', { kind: 'range' });
    expect(summary(bound.h)).toMatch(/ · ≈ \d+ native keys \(densest B\)$/);
  });
});

describe('the words: beats said as the LOG says them (fix V4)', () => {
  it('the summary says the remainder left as the LOG does — the last 8 beats', () => {
    usePrefs.setState({ kfMoves: { ...DEFAULT_KF_MOVES, loopUntil: 'song', loopWhole: true, tile: 'exact' } });
    selectOn('a', 24, 40);
    const { h } = body('loop', { kind: 'selection' });
    expect(summary(h)).toMatch(/^LOOP ×7 · 1 lane · \d+ keys · the last 8 beats left as it was$/);
  });

  it('the STEP chips say a step of 2 beats in the plural, a quarter beat and 1 beat in the singular', () => {
    selectOn('a', 16, 48);
    for (const k of byId('b').keys.filter((k) => k[0] >= 16 && k[0] <= 48)) kfUi.multi.add(k);
    const { h } = body('chase', { kind: 'selection' });
    expect(['1/4', '1', '2'].map((t) => chip(h, t)!.title)).toEqual(['each lane 1/4 beat after the one before', 'each lane 1 beat after the one before', 'each lane 2 beats after the one before']);
  });
});
