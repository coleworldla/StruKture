/**
 * CURVE LAB's ★ tiles (0.23.1): a preset saved while the lane is CUSTOM draws and drags as its own points (it drew
 * and dragged as a sine hump), and a preset only the open project carries is shown as the project's (☆) — its
 * delete takes it out of the project and leaves the device's library alone.
 *
 * Its right-click is a menu [0.23.1 round 2]: Keep on this computer adds it to the device as it is (it becomes a ★ —
 * the tooltip used to send the user to + SAVE, whose name prompt offers "<LANE> curve", so the copy was another preset
 * and the ☆ stayed), or Remove from this project (confirmed, as the delete was).
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CurveLabPanel } from './CurveLab';
import { cfg, sampleShape, useCurvePresets, type CurvePreset } from '@/engine/curves';
import { curveFn } from '@/engine/curveTypes';
import { E, setActiveSong, setNotes, songDataFor, type KfPoint, type SigNote } from '@/engine/state';
import { undo, undoDepth } from '@/engine/notes';
import { useApp } from '@/store/app';
import { cancelCurveDrag, useCurveDrag } from '@/shell/curveDrag';
import type { Analysis } from '@/engine/analysis';

const KEY = 'strukture-curve-presets-v1';
let root: Root | undefined;
let host: HTMLDivElement | undefined;

function analysis(): Analysis {
  const f = new Float32Array(900).fill(0.5);
  return { dur: 30, sr: 44100, bpm: 120, beatDur: 0.5, totalBeats: 60, beats: [0], downbeats: [0],
    C: { full: f, low: f, bass: f, mid: f, high: f, pitch: f, energy: f, brightness: f, vocal: f, density: f },
    flux: f, wpk: f, pitchData: f, events: { KICK: [], SNARE: [], HAT: [] }, allEvents: [], bassNotes: [],
    sections: [{ start: 0, end: 30, name: 'Verse', color: '#abcdef', e: 0.5 }] } as Analysis;
}

function mount() {
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host);
  act(() => { root!.render(<div data-panel-key="curves"><CurveLabPanel /></div>); });
}
function fire(el: EventTarget, type: string, x: number, y: number, init: MouseEventInit = {}) {
  act(() => { el.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, ...init })); });
}
/** A click as a hand makes one: the press, then the click (a press gives back the click a drag's end swallows — shell/curveDrag.ts). */
function click(el: EventTarget) { fire(el, 'pointerdown', 0, 0); fire(el, 'click', 0, 0); }
const tiles = () => [...document.querySelectorAll<HTMLElement>('.cl-tile')];
function tile(name: string): HTMLElement {
  const t = tiles().find((el) => el.querySelector('.cl-tilename')?.textContent === name);
  if (!t) throw new Error(`no CURVE LAB tile "${name}" (have: ${tiles().map((el) => el.querySelector('.cl-tilename')?.textContent).join(', ')})`);
  return t;
}
/** The thumbnail's values, read back from its path (CurveLab.tsx pathFor: 25 points at u = i / 24, y = 20 − 18 v to 0.1 px). */
function thumbnail(el: HTMLElement): { u: number; v: number }[] {
  const d = el.querySelector('path')!.getAttribute('d')!;
  return d.slice(1).split(' L').map((pt, i) => ({ u: i / 24, v: (20 - Number(pt.split(',')[1])) / 18 }));
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  localStorage.clear();
  useCurvePresets.getState().setProject([]);                      // the device (now empty) and no project
  songDataFor('star-presets').analysis = analysis();
  setActiveSong('star-presets');
  E.laneCfg = {};
  useApp.setState({ ready: true, selLane: 'ENERGY', snSel: null, edMenu: null });
});

afterEach(() => {
  act(() => { cancelCurveDrag(); });
  if (root) act(() => { root!.unmount(); });
  root = undefined; host?.remove(); host = undefined;
  vi.restoreAllMocks(); vi.unstubAllGlobals();
});

describe('a ★ preset saved while the lane is CUSTOM', () => {
  const POINTS: KfPoint[] = [[0, 0.1, 'linear'], [0.3, 0.95, 'linear'], [0.6, 0.35, 'stepped'], [0.85, 0.7, 'linear'], [1, 0.2]];

  it('draws its own points and drags as them — not a sine hump', () => {
    mount();
    fire(tile('CUSTOM'), 'click', 0, 0);
    expect(cfg('ENERGY').easing).toBe('CUSTOM');
    act(() => { cfg('ENERGY').manual = JSON.parse(JSON.stringify(POINTS)) as KfPoint[]; useApp.getState().bumpCurves(); });
    vi.spyOn(window, 'prompt').mockReturnValue('my custom');
    fire([...document.querySelectorAll<HTMLElement>('.cl-save')][0], 'click', 0, 0);
    expect(useCurvePresets.getState().presets).toEqual([expect.objectContaining({ name: 'my custom', kind: 'lane', easing: 'CUSTOM' })]);

    // the thumbnail follows the points (to its path's 0.1 px)
    const star = tile('★ my custom');
    const drawn = thumbnail(star);
    expect(drawn).toHaveLength(25);
    for (const { u, v } of drawn) expect(Math.abs(v - sampleShape(POINTS, u)), `u ${u.toFixed(3)}`).toBeLessThan(0.003);
    // (the sine hump it drew starts at 0 and is 1 mid-way; these points start at 0.1, are 0.55 mid-way and hold 0.35 at ⅔)
    expect(drawn[0].v).toBeCloseTo(0.1, 2);
    expect(drawn[12].v).toBeCloseTo(0.55, 2);
    expect(drawn[16].v).toBeCloseTo(0.35, 2);

    // dragging it: the payload a drop would write is the same shape
    fire(star, 'pointerdown', 100, 100);
    fire(window, 'pointermove', 140, 100);
    const payload = useCurveDrag.getState().payload;
    expect(payload).toMatchObject({ kind: 'preset', preset: { name: 'my custom', easing: 'CUSTOM' } });
    const f = curveFn(payload!)!;
    for (let i = 0; i <= 40; i++) expect(f(i / 40), `u ${i / 40}`).toBeCloseTo(sampleShape(POINTS, i / 40), 9);
  });
});

describe('picking a ★ / ☆ tile takes an undo step only when it changes a note (0.23.1 H3 X4)', () => {
  // the pick pushed a step first, whatever it then did: on a lane the change goes to the lane's CURVE LAB config (no
  // part of an undo step — the RECIPES and EASINGS tiles take none there), and in NOTE mode with no note selected it
  // changed nothing at all; either way Ctrl+Z then popped a step that gave nothing back
  const LANE: CurvePreset = { name: 'L', kind: 'lane', easing: 'easeInQuad', bez: null, manual: null };
  const NOTE: CurvePreset = { name: 'N', kind: 'note', curve: 'snap', kf: null };
  const note = (): SigNote => ({ id: 'n1', lane: 0, start: 4, dur: 2, label: 'Hit', velocity: 0.8, curve: 'pluck' });

  it('on a lane: the lane takes the preset and no step is taken', () => {
    localStorage.setItem(KEY, JSON.stringify([LANE, NOTE]));
    useCurvePresets.getState().setProject([]);
    mount();
    const depth = undoDepth();
    click(tile('★ L'));
    expect(cfg('ENERGY').easing).toBe('easeInQuad');
    expect(undoDepth()).toBe(depth);                                         // it took one, and Ctrl+Z gave nothing back
    click(tile('★ N'));                                                      // a note preset on a lane: its keys as the lane's envelope
    expect(cfg('ENERGY').easing).toBe('MANUAL');
    expect(undoDepth()).toBe(depth);
  });

  it('in NOTE mode with no note selected: nothing changes and no step is taken', () => {
    localStorage.setItem(KEY, JSON.stringify([LANE, NOTE]));
    useCurvePresets.getState().setProject([]);
    setNotes([note()]);
    useApp.setState({ selLane: 'NOTE', snSel: null });
    mount();
    const depth = undoDepth();
    click(tile('★ N'));
    click(tile('★ L'));
    expect(undoDepth()).toBe(depth);
    expect(E.notes[0].curve).toBe('pluck');
  });

  it('in NOTE mode on a note: one step, and Ctrl+Z gives the note its curve back', () => {
    localStorage.setItem(KEY, JSON.stringify([LANE, NOTE]));
    useCurvePresets.getState().setProject([]);
    setNotes([note()]);
    useApp.setState({ selLane: 'NOTE', snSel: 'n1' });
    mount();
    const depth = undoDepth();
    click(tile('★ N'));
    expect(E.notes[0].curve).toBe('snap');
    expect(undoDepth()).toBe(depth + 1);
    act(() => { expect(undo()).toBe(true); });
    expect(E.notes[0].curve).toBe('pluck');
    expect(undoDepth()).toBe(depth);
  });
});

describe('a preset only the open project carries', () => {
  const A: CurvePreset = { name: 'A', kind: 'note', curve: 'snap', kf: null };
  const C: CurvePreset = { name: 'C', kind: 'lane', easing: 'CUSTOM', bez: null, manual: [[0, 0.2, 'linear'], [0.4, 0.9, 'stepped'], [1, 0.1]] };
  const menu = () => document.querySelector<HTMLElement>('.cl-starmenu');
  function item(label: string): HTMLElement {
    const it = [...(menu()?.querySelectorAll<HTMLElement>('.item') ?? [])].find((el) => el.textContent?.toLowerCase().includes(label.toLowerCase()));
    if (!it) throw new Error(`no "${label}" in the ☆ menu (have: ${[...(menu()?.querySelectorAll('.item') ?? [])].map((el) => el.textContent).join(' | ') || 'no menu'})`);
    return it;
  }
  const hasTile = (name: string) => tiles().some((el) => el.querySelector('.cl-tilename')?.textContent === name);

  it('is shown as the project\'s (☆, and its tooltip says so); removing it (right-click › Remove from this project) leaves the device\'s library alone', () => {
    localStorage.setItem(KEY, JSON.stringify([A]));
    useCurvePresets.getState().setProject([C]);
    mount();
    expect(tile('★ A').title).not.toMatch(/came with the project/);
    expect(tile('☆ C').title).toMatch(/^this preset came with the project — this device's library does not have it/);
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
    fire(tile('☆ C'), 'contextmenu', 0, 0);
    expect(confirm).not.toHaveBeenCalled();                                  // [0.23.1] a menu first: keep it, or remove it
    click(item('Remove from this project'));
    expect(confirm).toHaveBeenCalledWith('Remove curve preset "C" from this project?');
    expect(hasTile('☆ C')).toBe(false);
    expect(menu()).toBeNull();
    expect(JSON.parse(localStorage.getItem(KEY)!)).toEqual([A]);
    // a device preset has nothing to keep: its right-click is the delete, as it was
    fire(tile('★ A'), 'contextmenu', 0, 0);
    expect(menu()).toBeNull();
    expect(confirm).toHaveBeenLastCalledWith('Delete curve preset "A"?');
    expect(JSON.parse(localStorage.getItem(KEY)!)).toEqual([]);
  });

  it('is kept on this computer as it is: right-click › Keep on this computer makes it a ★ of the device — the same preset, not a renamed copy', () => {
    localStorage.setItem(KEY, JSON.stringify([A]));
    useCurvePresets.getState().setProject([C]);
    mount();
    // the tooltip names the action that keeps it (it said "pick it, then + SAVE", and + SAVE's name prompt
    // offered "ENERGY curve": the copy was another preset and the ☆ stayed)
    expect(tile('☆ C').title).toMatch(/right-click: keep it on this computer \(★\), or remove it from the project/);
    expect(tile('☆ C').title).not.toMatch(/\+ SAVE/);
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    const prompt = vi.spyOn(window, 'prompt').mockReturnValue('ENERGY curve');
    fire(tile('☆ C'), 'contextmenu', 30, 40);
    expect(menu()).not.toBeNull();
    click(item('Keep on this computer'));
    expect(prompt).not.toHaveBeenCalled();
    expect(confirm).not.toHaveBeenCalled();
    expect(menu()).toBeNull();
    expect(JSON.parse(localStorage.getItem(KEY)!)).toEqual([A, C]);         // on the device, exactly as the project had it
    expect(hasTile('★ C')).toBe(true);
    expect(hasTile('☆ C')).toBe(false);
    expect(useCurvePresets.getState().fromProject).toEqual([false, false]);
    expect(tile('★ C').title).not.toMatch(/came with the project/);
    // and it stays the device's when the project goes
    act(() => { useCurvePresets.getState().setProject([]); });
    expect(hasTile('★ C')).toBe(true);
  });

  it('the menu goes away without doing anything on Esc or a click outside it', () => {
    localStorage.setItem(KEY, JSON.stringify([A]));
    useCurvePresets.getState().setProject([C]);
    mount();
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
    fire(tile('☆ C'), 'contextmenu', 0, 0);
    expect(menu()).not.toBeNull();
    act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); });
    expect(menu()).toBeNull();
    fire(tile('☆ C'), 'contextmenu', 0, 0);
    click(document.querySelector('.cl-starscrim')!);
    expect(menu()).toBeNull();
    expect(confirm).not.toHaveBeenCalled();
    expect(JSON.parse(localStorage.getItem(KEY)!)).toEqual([A]);
    expect(hasTile('☆ C')).toBe(true);
  });
});
