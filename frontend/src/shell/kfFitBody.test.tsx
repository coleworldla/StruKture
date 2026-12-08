/**
 * 0.25.0 FIT & FILTER — the body the KEY dialog shows for 'Filter…' (shell/KfFitBody.tsx). What is pinned here:
 *  - the MODE chips switch FIT CURVE / THIN / DECIMATE: TOLERANCE for the first two, a KEYS budget (half the keys
 *    unless typed) for DECIMATE, whose readout adds the tolerance it reached;
 *  - a TOLERANCE chip is this device's habit: prefs.kfFitTol through setKfPrefs, persisted, there again on a remount;
 *  - the readout '2,048 → n keys · max error e', made again debounced (PLAN_DEBOUNCE_MS) when an option changes or the
 *    lanes do;
 *  - the plan is drawn as a ghost with each lane's stretch — on the hover layer alone (a redrawSoon, never a
 *    markDirty) — and the ghost goes with the body;
 *  - APPLY writes one step and closes; with LINK on the body says FIT works per lane; '‹ back' when given.
 */
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
// (drawKf first: the engine's modules load from it, so the tick module it asks for is the mock below)
import { kfSelectionChanged, kfUi, selectedKeys } from '@/engine/drawKf';
import { KfFitBody, PLAN_DEBOUNCE_MS } from './KfFitBody';
import { allSongData, E, setActiveSong, songDataFor, type KfPoint, type KfTrack, type ParameterGroup } from '@/engine/state';
import type { Analysis } from '@/engine/analysis';
import { bumpKeyframes, useKeyframes } from '@/engine/keyframes';
import { clearHistory, undoDepth } from '@/engine/notes';
import { useApp } from '@/store/app';
import { setKfPrefs, usePrefs } from '@/persist/prefs';
import { LS } from '@/persist/local';

const asks = vi.hoisted(() => ({ soon: [] as string[], dirty: 0 }));
vi.mock('@/engine/tick', async (importOriginal) => {
  const m = await importOriginal<typeof import('@/engine/tick')>();
  return {
    ...m,
    markDirty: () => { asks.dirty++; m.markDirty(); },
    redrawSoon: (key: string, fn: () => void) => { asks.soon.push(key); m.redrawSoon(key, fn); },
  };
});

function analysis(): Analysis {
  const f = new Float32Array(10).fill(0.5);
  return { dur: 100, sr: 44100, bpm: 120, beatDur: 0.5, totalBeats: 200, beats: [0], downbeats: [0],
    C: { full: f, low: f, bass: f, mid: f, high: f, pitch: f, energy: f, brightness: f, vocal: f, density: f },
    flux: f, wpk: f, pitchData: f, events: { KICK: [], SNARE: [], HAT: [] }, allEvents: [], sections: [], bassNotes: [] } as Analysis;
}
const r3 = (x: number) => Math.round(x * 1000) / 1000;
const S = (b: number) => 0.5 - 0.5 * Math.cos((2 * Math.PI * b) / 32);
/** the 2,048-key S (straight keys every 1/32 beat from beat 16) with two keys of its own either side */
const sLane = (id: string, name: string): KfTrack => ({ id, name, addr: '', color: '#fff', smooth: false,
  keys: [[0, 0.3, 'linear'], [8, 0.6, 'smooth'], ...Array.from({ length: 2048 }, (_, i): KfPoint => [r3(16 + i / 32), r3(S(i / 32)), 'linear']), [88, 0.2, 'easein'], [96, 0.7]] });
const dim = () => E.kfTracks[0];
const sel = () => dim().keys.slice(2, 2050);

let root: Root | undefined;
let host: HTMLDivElement | undefined;
function render(el: ReactNode): HTMLDivElement {
  host = document.createElement('div'); host.className = 'kfmenu'; document.body.appendChild(host); root = createRoot(host);
  act(() => { root!.render(el); });
  return host;
}
function unmount() {
  if (root) act(() => { root!.unmount(); });
  root = undefined; host?.remove(); host = undefined;
}
const wait = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });
const click = (el: Element) => act(() => { (el as HTMLElement).click(); });
function chip(label: string): HTMLElement {
  const found = [...host!.querySelectorAll<HTMLElement>('.kfm-chip')].find((c) => c.textContent === label);
  if (!found) throw new Error(`no chip "${label}": ${[...host!.querySelectorAll('.kfm-chip')].map((c) => c.textContent).join(', ')}`);
  return found;
}
function item(start: string): HTMLElement {
  const found = [...host!.querySelectorAll<HTMLElement>('.item')].find((c) => (c.textContent ?? '').startsWith(start));
  if (!found) throw new Error(`no item "${start}…": ${[...host!.querySelectorAll('.item')].map((c) => c.textContent).join(', ')}`);
  return found;
}
const caps = () => [...host!.querySelectorAll('.kfm-rcap')].map((c) => c.textContent);
const notes = () => [...host!.querySelectorAll('.kfm-rnote')].map((c) => c.textContent ?? '');
const readout = () => notes().find((t) => / → /.test(t)) ?? '';
const keysField = () => host!.querySelector<HTMLInputElement>('.kfm-num input')!;
function typeInto(input: HTMLInputElement, text: string) {
  act(() => {
    input.focus();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, text);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.useFakeTimers();
  clearHistory();
  allSongData().clear();
  const d = songDataFor('fit-body');
  d.analysis = analysis();
  d.kfTracks = [sLane('dim', 'DIMMER')];
  d.paramGroups = [];
  setActiveSong('fit-body');
  useApp.setState({ ready: true, songs: [] });
  kfUi.multi = new Set(); kfUi.keySel = null; kfUi.ghost = null;
  setKfPrefs({ kfFitTol: 0.005 });
  asks.soon.length = 0; asks.dirty = 0;
});
afterEach(() => {
  unmount();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  setKfPrefs({ kfFitTol: 0.005 });
});

describe('KfFitBody', () => {
  it('the MODE chips switch FIT CURVE / THIN / DECIMATE — TOLERANCE for the first two, KEYS for DECIMATE', () => {
    render(<KfFitBody keys={sel()} close={() => {}} />);
    wait(0);
    expect(host!.querySelector('.cap')!.textContent).toBe('FILTER · 2,048 KEYS · 1 LANE');
    expect(chip('FIT CURVE').classList.contains('on')).toBe(true);
    expect(caps()).toEqual(['MODE', 'TOLERANCE']);
    expect(item('✓').textContent).toBe('✓APPLY — fit 0.005');
    click(chip('THIN'));
    expect(chip('THIN').classList.contains('on')).toBe(true);
    expect(chip('FIT CURVE').classList.contains('on')).toBe(false);
    expect(caps()).toEqual(['MODE', 'TOLERANCE']);
    expect(item('✓').textContent).toBe('✓APPLY — thin 0.005');
    click(chip('DECIMATE'));
    expect(chip('DECIMATE').classList.contains('on')).toBe(true);
    expect(caps()).toEqual(['MODE', 'KEYS']);
    expect(keysField().value).toBe('1024');                                     // half the keys
    expect(item('✓').textContent).toBe('✓APPLY — decimate to 1024');
    wait(PLAN_DEBOUNCE_MS + 1);
    expect(readout()).toMatch(/^2,048 → \d+ keys · max error \S+ \(at 20,000 samples\) · tolerance \S+$/);
    typeInto(keysField(), '40');
    expect(item('✓').textContent).toBe('✓APPLY — decimate to 40');
    wait(PLAN_DEBOUNCE_MS + 1);
    const m = /^2,048 → (\d+) keys/.exec(readout());
    expect(Number(m![1])).toBeLessThanOrEqual(40);
    typeInto(keysField(), '1');
    expect(notes()).toContain('a whole number, 2 or more');
    expect(item('✓').textContent).toBe('✓APPLY — decimate to 40');           // the last whole number typed stays
  });

  it('a TOLERANCE chip writes prefs.kfFitTol — persisted, and there again when the body opens again', () => {
    render(<KfFitBody keys={sel()} close={() => {}} />);
    wait(0);
    expect(chip('0.005').classList.contains('on')).toBe(true);
    click(chip('0.01'));
    expect(usePrefs.getState().kfFitTol).toBe(0.01);
    expect(JSON.parse(localStorage.getItem(LS.prefs)!).kfFitTol).toBe(0.01);
    expect(chip('0.01').classList.contains('on')).toBe(true);
    expect(chip('0.005').classList.contains('on')).toBe(false);
    unmount();
    render(<KfFitBody keys={sel()} close={() => {}} />);
    expect(chip('0.01').classList.contains('on')).toBe(true);
    expect(item('✓').textContent).toBe('✓APPLY — fit 0.01');
  });

  it("the readout: '2,048 → n keys · max error e', made again after PLAN_DEBOUNCE_MS when an option or the lane changes", () => {
    render(<KfFitBody keys={sel()} close={() => {}} />);
    expect(notes()).toEqual(['…']);
    wait(0);                                                                   // the first plan at once
    const first = readout();
    expect(first).toMatch(/^2,048 → (\d+) keys · max error 0\.00\d\d \(at 20,000 samples\)$/);
    const n = (t: string) => Number(/→ (\d+) keys/.exec(t)![1]);
    click(chip('0.02'));
    wait(PLAN_DEBOUNCE_MS - 20);
    expect(readout()).toBe(first);                                             // not yet: a burst of changes is one plan
    wait(21);
    expect(n(readout())).toBeLessThan(n(first));
    // the lane changes under the open body (an edit, an undo): planned again from what it is now
    const coarse = readout();
    act(() => { dim().keys = dim().keys.filter((_, i) => i < 2 || i > 1025 || i % 2 === 0); bumpKeyframes(); });
    expect(readout()).toBe(coarse);
    wait(PLAN_DEBOUNCE_MS + 1);
    expect(readout()).toMatch(/^1,\d{3} → \d+ keys/);                         // the keys still selected: half of them went
    expect(host!.querySelector('.cap')!.textContent).toMatch(/^FILTER · 1,\d{3} KEYS · 1 LANE$/);
  });

  it('the plan is a ghost with the lane\'s stretch — the hover layer alone, no markDirty — and goes with the body', () => {
    const keys = sel();
    const rev = useKeyframes.getState().rev;
    render(<KfFitBody keys={keys} close={() => {}} />);
    expect(kfUi.ghost).toBeNull();
    wait(0);
    const g = kfUi.ghost!;
    expect(g).not.toBeNull();
    expect(g.spans).toEqual([{ from: 16, to: keys[keys.length - 1][0] }]);
    expect(g.edits.map((e) => e.trId)).toEqual(['dim']);
    expect(g.edits[0].keys[0]).toBe(dim().keys[0]);                            // the lane as it would be: the outside its own
    expect(g.edits[0].keys.length).toBeLessThan(100);
    expect(g.label).toBe('FILTER · FIT 0.005');
    expect(asks.soon).toContain('kfHover');
    // no full frame asked for (drawKf's markDirty — the spy's reach: keyframes.ts loads under the mock's factory and keeps
    // the real tick) and no keyframes rev moved (refreshKeyframes / bumpKeyframes: a frame of the lanes, an unsaved mark)
    expect(asks.dirty).toBe(0);
    expect(useKeyframes.getState().rev).toBe(rev);
    expect(dim().keys).toHaveLength(2052);                                     // nothing written
    unmount();
    expect(kfUi.ghost).toBeNull();
    act(() => { kfSelectionChanged(); });                                     // (the control: drawKf's markDirty reaches the spy)
    expect(asks.dirty).toBeGreaterThan(0);
  });

  it('APPLY writes one step, moves the selection to the keys written, and closes', () => {
    const close = vi.fn();
    const keys = sel();
    render(<KfFitBody keys={keys} close={close} />);
    wait(0);
    const depth = undoDepth();
    click(item('✓'));
    expect(close).toHaveBeenCalledTimes(1);
    expect(undoDepth()).toBe(depth + 1);
    expect(dim().keys.length).toBeLessThan(100);
    expect(dim().keys[0][0]).toBe(0);
    const selected = selectedKeys();
    expect(selected.length).toBe(dim().keys.length - 4);
    expect(selected.every((k) => dim().keys.includes(k))).toBe(true);
  });

  it('refused with fewer than 3 keys on a lane (APPLY off); the LINK note with LINK on; ‹ back when given', () => {
    const back = vi.fn();
    render(<KfFitBody keys={dim().keys.slice(2, 4)} close={() => {}} back={back} />);
    wait(0);
    expect(host!.querySelector('.cap')!.textContent).toBe('FILTER · 2 KEYS');
    expect(notes()).toEqual(['select 3 keys or more on a lane']);
    expect(item('✓').classList.contains('off')).toBe(true);
    expect(kfUi.ghost).toBeNull();
    click(item('‹'));
    expect(back).toHaveBeenCalledTimes(1);
    unmount();
    // a LINKed pair: the note that FIT works per lane
    E.kfTracks = [sLane('dim', 'DIMMER'), sLane('hue', 'HUE')];
    songDataFor('fit-body').kfTracks = E.kfTracks;
    const pair: ParameterGroup = { id: 'g1', label: 'Pos', kind: 'vec2', linkKeyEdits: true,
      components: ['dim', 'hue'].map((t, i) => ({ id: `c${i}`, label: 'XY'[i], scalarTrackId: t, units: '', authoredRange: [0, 1] as [number, number], constantValue: 0 })) };
    E.paramGroups = [pair];
    songDataFor('fit-body').paramGroups = E.paramGroups;
    render(<KfFitBody keys={[...E.kfTracks[0].keys.slice(2, 50), ...E.kfTracks[1].keys.slice(2, 50)]} close={() => {}} />);
    wait(0);
    expect(host!.querySelector('.cap')!.textContent).toBe('FILTER · 96 KEYS · 2 LANES');
    expect(notes()).toContain('FIT works per lane: LINKed components may stop sharing key beats');
    expect(host!.querySelectorAll('.item')).toHaveLength(1);                   // no back: APPLY alone
    unmount();
    pair.linkKeyEdits = false;
    render(<KfFitBody keys={E.kfTracks[0].keys.slice(2, 50)} close={() => {}} />);
    wait(0);
    expect(notes().some((t) => t.startsWith('FIT works per lane'))).toBe(false);
  });
});
