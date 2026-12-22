import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { KfShapes, SEGMENT_SHAPES } from './KfShapes';
import { useApp } from '@/store/app';
import { E, setActiveSong, setNotes, songDataFor, type KfPoint, type KfTrack } from '@/engine/state';
import { kfUi } from '@/engine/drawKf';
import { undo, undoDepth } from '@/engine/notes';
import { sampleKeys } from '@/engine/parameterEvaluation';
import { curveProgress, type CurvePayload } from '@/engine/curveTypes';
import { planSegmentShape, shapeLabel } from '@/engine/curveDrop';
import { applyDropPlan } from '@/engine/curveDropWrite';

let root: Root | undefined;
let host: HTMLDivElement | undefined;
const dim = () => E.kfTracks[0];
const hue = () => E.kfTracks[1];

function mount(starts: KfPoint[], tr: KfTrack, onDone = vi.fn()) {
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host);
  act(() => { root!.render(<KfShapes starts={starts} tr={tr} onDone={onDone} />); });
  return onDone;
}
function chip(name: string): HTMLElement {
  const c = host!.querySelector<HTMLElement>(`.kfs-chip[data-shape="${name}"]`);
  if (!c) throw new Error(`no SHAPES chip "${name}"`);
  return c;
}
const click = (el: HTMLElement) => act(() => { el.click(); });

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  setActiveSong('kf-shapes');
  E.kfTracks = [
    { id: 'dim', name: 'Dimmer', addr: '', color: '#ff4d8f', smooth: false, keys: [[0, 0.1], [8, 0.9], [16, 0.3], [24, 0.7]] },
    { id: 'hue', name: 'Hue', addr: '', color: '#7dd8ff', smooth: true, keys: [[4, 1], [12, 0]] },
  ];
  songDataFor('kf-shapes').kfTracks = E.kfTracks;
  E.paramGroups = [];
  E.kfSolo = null;
  setNotes([]);
  kfUi.multi = new Set(); kfUi.keySel = null;
  useApp.setState({ kfSel: 'hue' });
});
afterEach(() => {
  if (root) act(() => { root!.unmount(); });
  root = undefined; host?.remove(); host = undefined;
  vi.unstubAllGlobals();
});

describe('the SHAPES row', () => {
  it('shows every transition of the palette, each drawn as its progress', () => {
    mount([dim().keys[0]], dim());
    const names = [...host!.querySelectorAll('.kfs-chip')].map((c) => c.getAttribute('data-shape'));
    expect(names).toEqual(SEGMENT_SHAPES.map(shapeLabel));
    expect(names).toEqual(expect.arrayContaining(['linear', 'In Quad', 'Out Cubic', 'In Out Expo', 'Out Sine', 'Section Rise', 'Out Bounce', 'Out Elastic', 'Out Back']));
    for (const p of SEGMENT_SHAPES) expect(curveProgress(p), shapeLabel(p)).not.toBeNull();
    expect(host!.querySelector('.kfm-rcap')!.textContent).toBe('SHAPE · 1 SEGMENT · like dropping it from CURVE LAB');
  });

  it('sets a shape that IS an interpolation as the segment\'s mode — one ⌘Z, the dialog told it is done', () => {
    const depth = undoDepth();
    const onDone = mount([dim().keys[1]], dim());
    click(chip('Out Cubic'));
    expect(dim().keys.map((k) => k[2])).toEqual(['linear', 'easeout', 'linear', undefined]);
    expect(dim().keys.map((k) => [k[0], k[1]])).toEqual([[0, 0.1], [8, 0.9], [16, 0.3], [24, 0.7]]);
    expect(undoDepth()).toBe(depth + 1);
    expect(onDone).toHaveBeenCalledTimes(1);
    expect(useApp.getState().kfSel).toBe('dim');
    expect([...kfUi.multi]).toEqual([dim().keys[1], dim().keys[2]]);
    act(() => { undo(); });
    expect(dim().keys.map((k) => k[2])).toEqual([undefined, undefined, undefined, undefined]);
  });

  it('bakes any other shape between the segment\'s own two values, the rest of the lane as it was', () => {
    mount([dim().keys[1]], dim());
    const before = dim().keys.map((k) => [...k] as KfPoint);
    click(chip('Out Bounce'));
    const out = dim().keys;
    const prog = curveProgress({ kind: 'easing', name: 'easeOutBounce' } as CurvePayload)!;
    for (let b = 8; b <= 16; b += 0.05) expect(Math.abs(sampleKeys(out, b, false) - (0.9 + (0.3 - 0.9) * prog((b - 8) / 8)))).toBeLessThan(0.003);
    for (const b of [0, 3, 7.9, 16, 20, 24]) expect(sampleKeys(out, b, false)).toBeCloseTo(sampleKeys(before, b, false), 9);
    expect(out.filter((k) => k[0] > 8 && k[0] < 16).length).toBeGreaterThan(4);
  });

  it('shapes several segments, on several lanes, in one step', () => {
    const depth = undoDepth();
    mount([dim().keys[0], dim().keys[2], hue().keys[0]], dim());
    expect(host!.querySelector('.kfm-rcap')!.textContent).toBe('SHAPE · 3 SEGMENTS · like dropping it from CURVE LAB');
    click(chip('In Cubic'));
    expect(dim().keys.map((k) => k[2])).toEqual(['easein', 'linear', 'easein', undefined]);
    expect(hue().keys.map((k) => k[2])).toEqual(['easein', undefined]);
    expect(undoDepth()).toBe(depth + 1);
  });

  it('has nothing to shape on a lane\'s last key or a cut — the chips are off', () => {
    E.kfTracks[0].keys = [[0, 0.1], [8, 0.2], [8, 0.9], [16, 0.3]];
    const onDone = mount([dim().keys[1], dim().keys[3]], dim());
    expect(host!.querySelector('.kfm-rcap')!.textContent).toContain('no segment here');
    const depth = undoDepth();
    click(chip('Out Cubic'));
    expect(chip('Out Cubic').classList.contains('off')).toBe(true);
    expect(undoDepth()).toBe(depth);
    expect(onDone).not.toHaveBeenCalled();
    expect(dim().keys.every((k) => k[2] === undefined)).toBe(true);
  });
});

describe('on a lane off the 1e-3 grid (as TRANSFER WORK leaves it)', () => {
  it('a chip changes the segment\'s mode and nothing else — every key to the last digit', () => {
    E.kfTracks[0].keys = [[0.000412, 0.123456, 'linear'], [8.123457, 0.3, 'linear'], [16.000321, 0.5, 'easeout'], [24.000789, 0.654321]];
    const depth = undoDepth();
    mount([dim().keys[1]], dim());
    click(chip('In Cubic'));
    expect(dim().keys).toEqual([[0.000412, 0.123456, 'linear'], [8.123457, 0.3, 'easein'], [16.000321, 0.5, 'easeout'], [24.000789, 0.654321]]);
    expect(undoDepth()).toBe(depth + 1);
  });

  it('a shape the segment already has changes nothing and leaves no ⌘Z step — even where a key has no mode written (it plays the lane default)', () => {
    E.kfTracks[0].keys = [[0.000412, 0.123456], [8.123457, 0.3, 'easeout'], [16.000321, 0.5]];
    const before = JSON.stringify(E.kfTracks);
    const depth = undoDepth();
    const onDone = mount([dim().keys[1]], dim());
    click(chip('Out Cubic'));
    expect(JSON.stringify(E.kfTracks)).toBe(before);
    expect(undoDepth()).toBe(depth);
    expect(onDone).toHaveBeenCalledTimes(1);
  });
});

describe('a Ctrl-A of a 200k-key lane (0.24.0 review M5)', () => {
  it('the row renders fast and counts the segments, on every lane — each start found in one pass, not a lane search per start', () => {
    const keys: KfPoint[] = [];
    for (let i = 0; i < 200_000; i++) keys.push([i / 1000, i % 2 ? 0.2 : 0.8]);
    E.kfTracks[0].keys = keys;
    const t0 = performance.now();
    mount([...keys, hue().keys[0], hue().keys[1]], dim());
    const ms = performance.now() - t0;
    // every key but the lane's last starts a segment, and Hue's first; Hue's last does not
    expect(host!.querySelector('.kfm-rcap')!.textContent).toBe('SHAPE · 200000 SEGMENTS · like dropping it from CURVE LAB');
    expect(ms).toBeLessThan(1000);                                      // (9 s with a find, includes and indexOf per start)
  });
});

describe('what a drop selects', () => {
  it('only keys a lane KEYFRAMES shows holds after the write — not those of a lane hidden by EXPAND, nor of a lane that is gone', () => {
    E.kfSolo = 'dim';
    mount([dim().keys[0], hue().keys[0]], dim());
    click(chip('In Cubic'));
    expect(hue().keys.map((k) => k[2])).toEqual(['easein', undefined]);   // both lanes shaped …
    expect([...kfUi.multi]).toEqual([dim().keys[0], dim().keys[1]]);     // … only what is on screen selected
    const gone: KfTrack = { id: 'gone', name: 'Gone', addr: '', color: '#fff', smooth: true, keys: [[0, 0, 'linear'], [4, 1]] };
    E.kfSolo = null;
    const plan = planSegmentShape([dim(), gone], { kind: 'easing', name: 'easeOutCubic' }, [dim().keys[2], gone.keys[0]])!;
    expect(plan.stamped).toHaveLength(4);
    expect(applyDropPlan(plan, 'dim')).toBe(true);
    const shown = new Set(E.kfTracks.flatMap((t) => t.keys));
    expect(kfUi.multi.size).toBe(2);
    for (const k of kfUi.multi) expect(shown.has(k)).toBe(true);
  });
});
