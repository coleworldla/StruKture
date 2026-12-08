/**
 * 0.25.0 final-review fixes in the REPEAT… / LOOP… / STUTTER ×N… / CHASE… body (shell/KfMovesBody.tsx): the CHASE ghost
 * draws each target inside its own delayed phrase only, never inside another target's stretch (M2), and a typed CHASE
 * step is kept as typed — 0.0625 is the 1/16 chip's step, its delays r3(rank · 0.0625) — never rounded to 0.063 (M5).
 */
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { KfMovesBody, type MoveKind } from './KfMovesBody';
import type { MoveSource } from '@/engine/kfMoves';
import { kfUi, setKfRange } from '@/engine/drawKf';
import { clearHistory } from '@/engine/notes';
import { allSongData, E, setActiveSong, songDataFor, type KfPoint, type KfTrack } from '@/engine/state';
import { useLightAct } from '@/engine/lightactStore';
import { useMoods } from '@/engine/moods';
import type { Analysis, Section } from '@/engine/analysis';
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
    sections: [sec('INTRO', 0, 16), sec('CHORUS', 16, 48), sec('VERSE', 48, 64), sec('CHORUS 2', 64, 96), sec('OUTRO', 96, 160)],
  } as Analysis;
}
const lin = (ks: [number, number][]): KfPoint[] => ks.map(([b, v], i): KfPoint => (i < ks.length - 1 ? [b, v, 'linear'] : [b, v]));
const lane = (id: string, keys: KfPoint[]): KfTrack => ({ id, name: id.toUpperCase(), addr: '', color: '#fff', smooth: false, keys });
function load() {
  clearHistory();
  clearLog();
  allSongData().clear();
  useApp.setState({ songs: [], activeSong: 0, kfSnap: true });
  useLightAct.setState({ catalog: null, preset: null, reports: {}, sessions: {}, songId: null, rev: 0 });
  useMoods.setState({ moods: [], rev: 0 });
  usePrefs.setState({ kfMoves: DEFAULT_KF_MOVES });
  const i = useApp.getState().addSong({ name: 'Fathom', dur: 80, bpm: 120, nEv: 0, source: '' });
  const d = songDataFor(useApp.getState().songs[i].id);
  d.analysis = analysis();
  // DIM, then three lanes to chase it (straight, keyed on whole beats: no edge widens)
  d.kfTracks = [
    lane('a', lin([[0, 0.1], [16, 0.2], [24, 0.9], [32, 0.3], [36, 0.8], [40, 0.7], [44, 0.2], [48, 0.4], [96, 0.6], [160, 0.5]])),
    lane('b', lin([[0, 0.5], [30, 0.4], [60, 0.8], [160, 0.2]])),
    lane('c', lin([[0, 0.6], [30, 0.3], [60, 0.7], [160, 0.3]])),
    lane('d', lin([[0, 0.4], [30, 0.6], [60, 0.2], [160, 0.4]])),
  ];
  d.paramGroups = [];
  d.lightactPresets = [];
  setActiveSong(useApp.getState().songs[i].id);
  E.kfSolo = null;
  kfUi.multi = new Set(); kfUi.keySel = null; kfUi.range = null; kfUi.ghost = null;
}

let root: Root | undefined;
let host: HTMLDivElement | undefined;
function render(el: ReactNode): HTMLDivElement {
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host);
  act(() => { root!.render(el); });
  return host;
}
function unmount() { if (root) act(() => { root!.unmount(); }); root = undefined; host?.remove(); host = undefined; }
const body = (kind: MoveKind, source: MoveSource) => render(<KfMovesBody kind={kind} source={source} close={vi.fn()} />);
const chip = (h: HTMLElement, text: string) => [...h.querySelectorAll('.kfm-chip')].find((e) => e.textContent === text) as HTMLElement | undefined;
const settle = () => act(() => { vi.advanceTimersByTime(100); });
const summary = (h: HTMLElement) => h.querySelector('.kfmv-sum')?.textContent ?? '';
/** Type into a field one character at a time, as a hand does: each prefix is an input event. */
function type(input: HTMLInputElement, text: string) {
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  act(() => { set.call(input, ''); input.dispatchEvent(new Event('input', { bubbles: true })); });
  for (let i = 1; i <= text.length; i++) act(() => { set.call(input, text.slice(0, i)); input.dispatchEvent(new Event('input', { bubbles: true })); });
}

beforeEach(() => { vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); vi.useFakeTimers(); load(); });
afterEach(() => { unmount(); vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('M2 — the CHASE ghost draws each target inside its own stretch', () => {
  it('a range 32–48 over DIM and three lanes, step 2: B inside 34–50, C inside 36–52, D inside 38–54 — each alone', () => {
    usePrefs.setState({ kfMoves: { ...DEFAULT_KF_MOVES, chaseStep: 2 } });
    setKfRange({ from: 32, to: 48, label: '', source: 'section' });
    body('chase', { kind: 'range' });
    const g = kfUi.ghost!;
    expect(g.label).toBe('CHASE ×3');
    expect(g.spans).toEqual([{ from: 34, to: 50 }, { from: 36, to: 52 }, { from: 38, to: 54 }]);
    expect(g.edits.map((e) => [e.trId, e.spans])).toEqual([['b', [{ from: 34, to: 50 }]], ['c', [{ from: 36, to: 52 }]], ['d', [{ from: 38, to: 54 }]]]);
  });

  it('REPEAT: every lane inside the placements it was written over', () => {
    setKfRange({ from: 16, to: 48, label: 'CHORUS', source: 'section' });
    body('repeat', { kind: 'range' });
    const g = kfUi.ghost!;
    expect(g.spans).toEqual([{ from: 64, to: 96 }]);
    for (const e of g.edits) expect(e.spans, e.trId).toEqual([{ from: 64, to: 96 }]);
  });
});

describe('M5 — a typed CHASE step is kept as typed', () => {
  beforeEach(() => {
    for (const id of ['a', 'b', 'c', 'd']) for (const k of E.kfTracks.find((t) => t.id === id)!.keys.filter((k) => k[0] >= 16 && k[0] <= 48)) kfUi.multi.add(k);
  });

  it('0.0625 typed is the 1/16 chip\'s step: the field keeps it, the chip lights, the delays are r3(rank · 0.0625)', () => {
    const h = body('chase', { kind: 'selection' });
    const field = h.querySelector('.kfm-num input') as HTMLInputElement;
    type(field, '0.0625');
    expect(usePrefs.getState().kfMoves.chaseStep).toBe(0.0625);
    expect(field.value).toBe('0.0625');
    expect(chip(h, '1/16')!.className).toContain('on');
    settle();
    expect(summary(h)).toMatch(/^CHASE ×3 · step 1\/16 · 3 lanes/);
    // B, C and D a 1/16, an 1/8 and a 3/16 beat after A — each delay rounded once, not 0.063, 0.126, 0.189
    expect(kfUi.ghost!.spans.map((s) => s.from)).toEqual([16.063, 16.125, 16.188]);
  });

  it('a triplet step typed as 0.1667 is saved as typed', () => {
    const h = body('chase', { kind: 'selection' });
    const field = h.querySelector('.kfm-num input') as HTMLInputElement;
    type(field, '0.1667');
    expect(usePrefs.getState().kfMoves.chaseStep).toBe(0.1667);
    expect(field.value).toBe('0.1667');
    settle();
    expect(kfUi.ghost!.spans.map((s) => s.from)).toEqual([16.167, 16.333, 16.5]);
  });
});
