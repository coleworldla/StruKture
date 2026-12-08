import { act, useLayoutEffect, useRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { beginCurveDrag, cancelCurveDrag, isCurveDragging, refreshCurveDrag, registerCurveDropTarget, setCurveDropHitTest, useCurveDrag, type CurveDropTarget } from './curveDrag';
import { CurveDragGhost } from './CurveDragGhost';
import { CurveLabPanel } from '@/panels/CurveLab';
import { KeyframesPanel } from '@/panels/Keyframes';
import { useKfCurveDropTarget } from '@/panels/kfCurveDrop';
import { useGeneratorCurveDropTarget } from '@/panels/genCurveDrop';
import { usePrefs } from '@/persist/prefs';
import { useApp } from '@/store/app';
import { E, setActiveSong, setNotes, songDataFor, type KfPoint } from '@/engine/state';
import type { Analysis } from '@/engine/analysis';
import type { CurvePayload } from '@/engine/curveTypes';
import { cfg } from '@/engine/curves';
import { kfB2x, kfGeom, kfUi } from '@/engine/drawKf';
import { bumpKeyframes, refreshKeyframes, trackBaseAt } from '@/engine/keyframes';
import { undo, undoDepth } from '@/engine/notes';
import { sampleKeys } from '@/engine/parameterEvaluation';
import { isScrubbing, scrubEnd, seekTo, useTransport } from '@/engine/clock';
import { setCurveParam, useGenerator } from '@/engine/generator';

// the GENERATOR's side of a drop is its own (engine/generator.ts): here only that it is asked
vi.mock('@/engine/generator', async (importOriginal) => ({ ...(await importOriginal<typeof import('@/engine/generator')>()), setCurveParam: vi.fn() }));

/*
 * The KEYFRAMES canvas is 400 × 216 px at the top left, the song 60 beats (120 BPM, 30 s): a beat is
 * 6⅔ px. The BPM strip is hidden, so the lanes start at y 16; two lanes share the 200 px below it.
 * jsdom has no elementFromPoint: what is under the pointer is injected (setCurveDropHitTest).
 */
const rect = { left: 0, top: 0, width: 400, height: 216, right: 400, bottom: 216, x: 0, y: 0, toJSON: () => ({}) };
let root: Root | undefined;
let host: HTMLDivElement | undefined;

function analysis(): Analysis {
  const f = new Float32Array(900).fill(0.5);
  return { dur: 30, sr: 44100, bpm: 120, beatDur: 0.5, totalBeats: 60, beats: [0], downbeats: [0],
    C: { full: f, low: f, bass: f, mid: f, high: f, pitch: f, energy: f, brightness: f, vocal: f, density: f },
    flux: f, wpk: f, pitchData: f, events: { KICK: [], SNARE: [], HAT: [] }, allEvents: [], bassNotes: [],
    sections: [{ start: 0, end: 30, name: 'Verse', color: '#abcdef', e: 0.5 }] } as Analysis;
}

/** What the KEYFRAMES panel will do once it is wired: its canvas is a drop target. */
function KfDropTarget() {
  const ref = useRef<HTMLCanvasElement | null>(null);
  useLayoutEffect(() => { ref.current = document.querySelector<HTMLCanvasElement>('[data-panel-key="keyframes"] canvas'); });
  useKfCurveDropTarget(ref);
  return null;
}

function GeneratorStandIn() {
  const ref = useRef<HTMLDivElement>(null);
  useGeneratorCurveDropTarget(ref);
  return <div ref={ref} className="gen-standin">GENERATOR</div>;
}

function Harness() {
  return (
    <>
      <div data-panel-key="keyframes"><KeyframesPanel /></div>
      <div data-panel-key="curves"><CurveLabPanel /></div>
      <GeneratorStandIn />
      <KfDropTarget />
      <CurveDragGhost />
    </>
  );
}

function mount(ui = <Harness />) {
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host);
  act(() => { root!.render(ui); });
  act(() => { refreshKeyframes(); });
}

function fire(el: EventTarget, type: string, x: number, y: number, init: MouseEventInit = {}) {
  act(() => { el.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, clientX: Math.round(x), clientY: Math.round(y), button: 0, ...init })); });
}
function key(type: 'keydown' | 'keyup', k: string, init: KeyboardEventInit = {}) {
  const e = new KeyboardEvent(type, { key: k, bubbles: true, cancelable: true, ...init });
  act(() => { document.body.dispatchEvent(e); });
  return e;
}

const kfCanvas = () => document.querySelector<HTMLCanvasElement>('[data-panel-key="keyframes"] canvas')!;
function tile(name: string): HTMLElement {
  const t = [...document.querySelectorAll<HTMLElement>('.cl-tile')].find((el) => el.querySelector('.cl-tilename')?.textContent === name);
  if (!t) throw new Error(`no CURVE LAB tile "${name}"`);
  return t;
}
/** Where DIMMER's curve passes at `beat`. */
function onDimmer(beat: number) {
  const g = kfGeom(kfCanvas())!;
  const row = g.rows.find((r) => r.kind === 'track' && r.track.id === 'dim')!;
  return { x: kfB2x(beat, g), y: row.top + 6 + (1 - trackBaseAt(E.kfTracks[0], beat)) * (row.h - 12) };
}
/** Everything inside the canvas is the canvas, the stand-in GENERATOR sits to the right of it, the rest is nothing. */
function hitTestKf() {
  setCurveDropHitTest((x, y) => (x >= 0 && x < 400 && y >= 0 && y < 216 ? kfCanvas() : x >= 500 && x < 600 && y < 100 ? document.querySelector('.gen-standin') : null));
}

/**
 * A drag as the WebView delivers it: the press on the tile, the moves and the release — while the
 * pointer is captured they all arrive at the tile — then the click the browser sends to it.
 */
function dragTile(el: HTMLElement, to: { x: number; y: number }, init: MouseEventInit = {}) {
  fire(el, 'pointerdown', 700, 400);
  fire(el, 'pointermove', 720, 390, init);
  fire(el, 'pointermove', to.x, to.y, init);
  fire(el, 'pointerup', to.x, to.y, init);
  fire(el, 'click', to.x, to.y, init);
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.spyOn(HTMLCanvasElement.prototype, 'getBoundingClientRect').mockReturnValue(rect as DOMRect);
  songDataFor('curve-drag').analysis = analysis();
  setActiveSong('curve-drag');
  E.kfTracks = [
    { id: 'dim', name: 'Dimmer', addr: '/dim', color: '#ff4d8f', smooth: false, keys: [[6, 0.2], [12, 0.8], [18, 0.4], [24, 0.6]] },
    { id: 'hue', name: 'Hue', addr: '', color: '#7dd8ff', smooth: true, keys: [[6, 0.5]] },
  ];
  songDataFor('curve-drag').kfTracks = E.kfTracks;
  E.paramGroups = [];
  E.laneCfg = {};
  E.lanes = [{ name: 'Low', color: '#f00' }];
  setNotes([]);
  E.kfZoom = 1; E.kfOff = 0; E.kfScrollY = 0; E.kfSolo = null;
  kfUi.multi = new Set(); kfUi.keySel = null; kfUi.drag = null; kfUi.marquee = null; kfUi.dropPlan = null;
  useApp.setState({ ready: true, kfSnap: true, kfSel: 'dim', kfMenu: null, snSel: null, edMenu: null, selLane: 'ENERGY' });
  usePrefs.setState((s) => ({ editorVisibility: { ...s.editorVisibility, keyframes: { ...s.editorVisibility.keyframes, tempo: false } }, rev: s.rev + 1 }));
  useTransport.setState({ playing: false, dur: 30, loopA: null, loopB: null, loopOn: false });
  seekTo(0);
});
afterEach(() => {
  act(() => { cancelCurveDrag(); });
  setCurveDropHitTest(null);
  if (isScrubbing()) scrubEnd();
  if (root) act(() => { root!.unmount(); });
  root = undefined; host?.remove(); host = undefined;
  vi.restoreAllMocks(); vi.unstubAllGlobals();
});

describe('dragging a CURVE LAB tile onto a KEYFRAMES lane', () => {
  it('shapes the segment it is dropped on — and the click the release sends does not also pick the tile', () => {
    mount(); hitTestKf();
    const easing = cfg('ENERGY').easing;
    expect(easing).toBe('easeOutCubic');
    const depth = undoDepth();
    const t = tile('InCubic');
    fire(t, 'pointerdown', 700, 400);
    fire(t, 'pointermove', 720, 390);
    const p = onDimmer(9);
    fire(t, 'pointermove', p.x, p.y);
    // hovering: the plan is drawn over the lane, the card says what the drop would do
    expect(isCurveDragging()).toBe(true);
    expect(kfUi.dropPlan?.label).toBe('SHAPE SEGMENT · beats 6–12 · In Cubic · exact');
    expect(document.querySelector('.cd-ghost')?.textContent).toContain('SHAPE SEGMENT · beats 6–12 · In Cubic · exact');
    expect(E.kfTracks[0].keys[0][2]).toBeUndefined();                     // nothing written while hovering
    fire(t, 'pointerup', p.x, p.y);
    fire(t, 'click', p.x, p.y);
    const dim = E.kfTracks[0];
    expect(dim.keys.map((k) => k[2])).toEqual(['easein', 'linear', 'linear', undefined]);
    expect(dim.keys.map((k) => [k[0], k[1]])).toEqual([[6, 0.2], [12, 0.8], [18, 0.4], [24, 0.6]]);
    expect(cfg('ENERGY').easing).toBe(easing);                             // the tile's pick never ran
    expect(undoDepth()).toBe(depth + 1);
    expect(kfUi.dropPlan).toBeNull();
    expect(document.querySelector('.cd-ghost')).toBeNull();
    expect([...kfUi.multi]).toEqual([dim.keys[0], dim.keys[1]]);            // what it shaped is selected
    expect(useApp.getState().kfSel).toBe('dim');
    act(() => { undo(); });
    expect(E.kfTracks[0].keys.map((k) => k[2])).toEqual([undefined, undefined, undefined, undefined]);
  });

  it('stamps it in empty lane space, and Shift turns a segment drop into a stamp while the shape is held', () => {
    mount(); hitTestKf();
    const t = tile('PUNCH');
    const p = onDimmer(9);
    fire(t, 'pointerdown', 700, 400);
    fire(t, 'pointermove', p.x, p.y);
    expect(useCurveDrag.getState().label).toMatch(/^SHAPE SEGMENT · beats 6–12 · Punch/);
    key('keydown', 'Shift', { shiftKey: true });
    expect(useCurveDrag.getState().label).toMatch(/^STAMP 4 BEATS @ 9 · Punch/);
    key('keyup', 'Shift');
    expect(useCurveDrag.getState().label).toMatch(/^SHAPE SEGMENT/);
    // well above the curve at beat 40 (past DIMMER's last key): a stamp from the lane's value to the drop height
    const g = kfGeom(kfCanvas())!;
    fire(t, 'pointermove', kfB2x(40.2, g), 24);
    expect(useCurveDrag.getState().label).toMatch(/^STAMP 4 BEATS @ 40 · Punch · peak 0\.9/);
    fire(t, 'pointerup', kfB2x(40.2, g), 24);
    fire(t, 'click', kfB2x(40.2, g), 24);
    const dim = E.kfTracks[0].keys;
    expect(dim.filter((k) => k[0] >= 40 && k[0] <= 44).length).toBeGreaterThan(2);
    expect(sampleKeys(dim, 40.4)).toBeGreaterThan(0.85);
    expect(sampleKeys(dim, 30)).toBe(0.6);
    expect(sampleKeys(dim, 50)).toBe(0.6);
    expect(cfg('ENERGY').easing).toBe('easeOutCubic');
  });

  it('bakes the lane behaviour dragged by the preview\'s grip over the section under the drop — and the grip does not scrub', () => {
    mount(); hitTestKf();
    const grip = document.querySelector<HTMLElement>('.cl-prevgrip')!;
    expect(grip).not.toBeNull();
    expect(grip.title).toContain('ENERGY');
    const p = onDimmer(20);
    fire(grip, 'pointerdown', 700, 100);
    expect(isScrubbing()).toBe(false);
    fire(grip, 'pointermove', p.x, p.y);
    expect(useCurveDrag.getState().label).toBe('BAKE ENERGY · ENVELOPE FOLLOW · Verse (beats 0–60) into Dimmer');
    fire(grip, 'pointerup', p.x, p.y);
    // a flat 0.5 energy through ease-out-cubic is 0.875 all the way through the Verse
    const dim = E.kfTracks[0].keys;
    for (const b of [1, 12, 30, 59]) expect(sampleKeys(dim, b)).toBeCloseTo(0.875, 3);
    expect(dim.every((k, i) => i === dim.length - 1 || typeof k[2] === 'string')).toBe(true);
  });
});

describe('the drag itself', () => {
  it('is a click below 4 px: the tile picks, nothing is dropped, no ghost', () => {
    mount(); hitTestKf();
    const t = tile('InCubic');
    const before = JSON.stringify(E.kfTracks);
    fire(t, 'pointerdown', 100, 100);
    fire(t, 'pointermove', 102, 101);
    expect(isCurveDragging()).toBe(false);
    expect(document.querySelector('.cd-ghost')).toBeNull();
    fire(t, 'pointerup', 102, 101);
    fire(t, 'click', 102, 101);
    expect(cfg('ENERGY').easing).toBe('easeInCubic');
    expect(JSON.stringify(E.kfTracks)).toBe(before);
  });

  it('calls onClick for a click and never after a drag', () => {
    const el = document.createElement('div'); document.body.appendChild(el);
    const onClick = vi.fn();
    const p: CurvePayload = { kind: 'recipe', name: 'Punch' };
    el.addEventListener('pointerdown', (e) => beginCurveDrag(p, e as PointerEvent, { onClick }));
    fire(el, 'pointerdown', 10, 10); fire(el, 'pointermove', 12, 12); fire(el, 'pointerup', 12, 12);
    expect(onClick).toHaveBeenCalledTimes(1);
    fire(el, 'pointerdown', 10, 10); fire(el, 'pointermove', 40, 40); fire(el, 'pointerup', 40, 40);
    expect(onClick).toHaveBeenCalledTimes(1);
    // the right button never starts one
    fire(el, 'pointerdown', 10, 10, { button: 2 }); fire(el, 'pointermove', 40, 40);
    expect(isCurveDragging()).toBe(false);
    el.remove();
  });

  it('swallows only the ONE click after the drop — the next click is an ordinary click', () => {
    const el = document.createElement('div'); document.body.appendChild(el);
    const clicks = vi.fn();
    el.addEventListener('click', clicks);
    el.addEventListener('pointerdown', (e) => beginCurveDrag({ kind: 'recipe', name: 'Breath' }, e as PointerEvent));
    fire(el, 'pointerdown', 10, 10); fire(el, 'pointermove', 60, 60); fire(el, 'pointerup', 60, 60);
    fire(el, 'click', 60, 60);
    expect(clicks).not.toHaveBeenCalled();
    fire(el, 'pointerdown', 10, 10); fire(el, 'pointerup', 10, 10); fire(el, 'click', 10, 10);
    expect(clicks).toHaveBeenCalledTimes(1);
    el.remove();
  });

  it('tells a target when the pointer leaves it, and again when the drag ends on it', () => {
    const a = document.createElement('div'), b = document.createElement('div');
    document.body.append(a, b);
    const mk = (id: string, el: Element): CurveDropTarget & { hint: ReturnType<typeof vi.fn>; drop: ReturnType<typeof vi.fn>; leave: ReturnType<typeof vi.fn> } =>
      ({ id, el: () => el, hint: vi.fn(() => ({ label: `onto ${id}` })), drop: vi.fn(() => true), leave: vi.fn() });
    const A = mk('a', a), B = mk('b', b);
    const offs = [registerCurveDropTarget(A), registerCurveDropTarget(B)];
    setCurveDropHitTest((x) => (x < 100 ? a : x < 200 ? b : null));
    const p: CurvePayload = { kind: 'easing', name: 'easeInSine' };
    const src = document.createElement('div'); document.body.appendChild(src);
    src.addEventListener('pointerdown', (e) => beginCurveDrag(p, e as PointerEvent));
    fire(src, 'pointerdown', 300, 10);
    fire(src, 'pointermove', 50, 10);
    expect(A.hint).toHaveBeenLastCalledWith(p, 50, 10, { shift: false, alt: false });
    expect(useCurveDrag.getState()).toMatchObject({ over: 'a', label: 'onto a' });
    fire(src, 'pointermove', 150, 10, { altKey: true });
    expect(A.leave).toHaveBeenCalledTimes(1);
    expect(B.hint).toHaveBeenLastCalledWith(p, 150, 10, { shift: false, alt: true });
    fire(src, 'pointermove', 250, 10);
    expect(B.leave).toHaveBeenCalledTimes(1);
    expect(useCurveDrag.getState()).toMatchObject({ over: null, label: null });
    fire(src, 'pointermove', 160, 10);
    fire(src, 'pointerup', 160, 10, { shiftKey: true });
    expect(B.drop).toHaveBeenCalledWith(p, 160, 10, { shift: true, alt: false });
    expect(B.leave).toHaveBeenCalledTimes(2);
    expect(A.drop).not.toHaveBeenCalled();
    expect(useCurveDrag.getState().payload).toBeNull();
    offs.forEach((off) => off());
    a.remove(); b.remove(); src.remove();
  });

  it('prefers the higher priority where targets overlap, then the one registered last; finds them by their rectangles when nothing is injected', () => {
    const outer = document.createElement('div'), inner = document.createElement('div');
    outer.appendChild(inner); document.body.appendChild(outer);
    const box = (l: number, t: number, w: number, h: number) => ({ left: l, top: t, right: l + w, bottom: t + h, width: w, height: h, x: l, y: t, toJSON: () => ({}) }) as DOMRect;
    vi.spyOn(outer, 'getBoundingClientRect').mockReturnValue(box(0, 0, 300, 300));
    vi.spyOn(inner, 'getBoundingClientRect').mockReturnValue(box(50, 50, 50, 50));
    const hits: string[] = [];
    const mk = (id: string, el: Element, priority?: number): CurveDropTarget => ({ id, el: () => el, priority, hint: () => { hits.push(id); return { label: id }; }, drop: () => true, leave: () => {} });
    const offs = [registerCurveDropTarget(mk('inner', inner, 1)), registerCurveDropTarget(mk('outer', outer))];
    const src = document.createElement('div'); document.body.appendChild(src);
    src.addEventListener('pointerdown', (e) => beginCurveDrag({ kind: 'recipe', name: 'hit' }, e as PointerEvent));
    fire(src, 'pointerdown', 400, 400);
    fire(src, 'pointermove', 60, 60);
    fire(src, 'pointermove', 200, 200);
    fire(src, 'pointermove', 500, 500);
    expect(hits).toEqual(['inner', 'outer']);
    expect(useCurveDrag.getState().over).toBeNull();
    cancelCurveDrag();
    offs.forEach((off) => off());
    outer.remove(); src.remove();
  });

  it('is cancelled by Esc (which goes no further), and the click of the later release still picks nothing', () => {
    mount(); hitTestKf();
    const onKey = vi.fn();
    window.addEventListener('keydown', onKey);
    const t = tile('InCubic');
    const p = onDimmer(9);
    fire(t, 'pointerdown', 700, 400);
    fire(t, 'pointermove', p.x, p.y);
    expect(kfUi.dropPlan).not.toBeNull();
    const esc = key('keydown', 'Escape');
    expect(esc.defaultPrevented).toBe(true);
    expect(onKey).not.toHaveBeenCalled();
    expect(isCurveDragging()).toBe(false);
    expect(kfUi.dropPlan).toBeNull();
    expect(document.querySelector('.cd-ghost')).toBeNull();
    fire(t, 'pointerup', p.x, p.y);
    fire(t, 'click', p.x, p.y);
    expect(E.kfTracks[0].keys.every((k) => k[2] === undefined)).toBe(true);
    expect(cfg('ENERGY').easing).toBe('easeOutCubic');
    window.removeEventListener('keydown', onKey);
  });

  it('is cancelled when the window loses focus, and by a song switch', () => {
    mount(); hitTestKf();
    const t = tile('OutSine');
    const p = onDimmer(9);
    fire(t, 'pointerdown', 700, 400); fire(t, 'pointermove', p.x, p.y);
    expect(isCurveDragging()).toBe(true);
    act(() => { window.dispatchEvent(new Event('blur')); });
    expect(isCurveDragging()).toBe(false);
    expect(kfUi.dropPlan).toBeNull();
    fire(t, 'pointerdown', 700, 400); fire(t, 'pointermove', p.x, p.y);
    expect(isCurveDragging()).toBe(true);
    songDataFor('curve-drag-2').analysis = analysis();
    act(() => { setActiveSong('curve-drag-2'); });
    expect(isCurveDragging()).toBe(false);
    expect(useCurveDrag.getState().payload).toBeNull();
  });
});

describe('what is drawn is what the drop writes — even when KEYFRAMES changes under a still pointer', () => {
  it('re-plans when the lanes change mid-drag (an undo, a key deleted)', () => {
    mount(); hitTestKf();
    const t = tile('InCubic');
    const p = onDimmer(9);
    fire(t, 'pointerdown', 700, 400);
    fire(t, 'pointermove', p.x, p.y);
    expect(useCurveDrag.getState().label).toBe('SHAPE SEGMENT · beats 6–12 · In Cubic · exact');
    // DIMMER loses its first key: beat 9 is before the lane starts now — nothing to shape there, a stamp
    act(() => { E.kfTracks[0].keys.shift(); bumpKeyframes(); });
    expect(useCurveDrag.getState().label).toMatch(/^STAMP 4 BEATS @ 9 · In Cubic/);
    expect(kfUi.dropPlan?.label).toBe(useCurveDrag.getState().label);
    expect(document.querySelector('.cd-ghost')?.textContent).toContain('STAMP 4 BEATS @ 9');
    const drawn = kfUi.dropPlan!.edits[0].keys.map((k) => [...k]);
    fire(t, 'pointerup', p.x, p.y);
    fire(t, 'click', p.x, p.y);
    expect(E.kfTracks[0].keys.map((k) => [...k])).toEqual(drawn);
  });

  it('re-plans on refreshCurveDrag after the view moves (a wheel over KEYFRAMES) — and without a drag it does nothing', () => {
    mount(); hitTestKf();
    act(() => { refreshCurveDrag(); });
    expect(useCurveDrag.getState().payload).toBeNull();
    const t = tile('InCubic');
    const p = onDimmer(9);
    fire(t, 'pointerdown', 700, 400);
    fire(t, 'pointermove', p.x, p.y);
    expect(useCurveDrag.getState().label).toBe('SHAPE SEGMENT · beats 6–12 · In Cubic · exact');
    // scrolled 12 beats on: the pointer is over beat 21 now, where DIMMER passes the same height (0.5)
    act(() => { E.kfOff = 12; refreshCurveDrag(); });
    expect(useCurveDrag.getState().label).toBe('SHAPE SEGMENT · beats 18–24 · In Cubic · exact');
    expect(kfUi.dropPlan?.label).toBe('SHAPE SEGMENT · beats 18–24 · In Cubic · exact');
    fire(t, 'pointerup', p.x, p.y);
    expect(E.kfTracks[0].keys.map((k) => k[2])).toEqual(['linear', 'linear', 'easein', undefined]);
  });

  it('listens only while a drag is under way', () => {
    const el = document.createElement('div'); document.body.appendChild(el);
    const target: CurveDropTarget & { hint: ReturnType<typeof vi.fn> } = { id: 'x', el: () => el, hint: vi.fn(() => ({ label: 'here' })), drop: () => true, leave: () => {} };
    const off = registerCurveDropTarget(target);
    setCurveDropHitTest(() => el);
    const src = document.createElement('div'); document.body.appendChild(src);
    src.addEventListener('pointerdown', (e) => beginCurveDrag({ kind: 'recipe', name: 'Punch' }, e as PointerEvent));
    fire(src, 'pointerdown', 10, 10);
    act(() => { bumpKeyframes(); });
    expect(target.hint).not.toHaveBeenCalled();                               // a press, not yet a drag
    fire(src, 'pointermove', 60, 60);
    expect(target.hint).toHaveBeenCalledTimes(1);
    act(() => { bumpKeyframes(); });
    expect(target.hint).toHaveBeenCalledTimes(2);
    fire(src, 'pointerup', 60, 60);
    act(() => { bumpKeyframes(); refreshCurveDrag(); });
    expect(target.hint).toHaveBeenCalledTimes(2);
    // a cancelled drag lets go too
    fire(src, 'pointerdown', 10, 10); fire(src, 'pointermove', 60, 60);
    act(() => { cancelCurveDrag(); bumpKeyframes(); });
    expect(target.hint).toHaveBeenCalledTimes(3);
    off(); el.remove(); src.remove();
  });
});

describe('dropping on the GENERATOR', () => {
  it('hands a shape to WAVES › CURVE, and a behaviour picks BEHAVIOR with its lane', () => {
    mount(); hitTestKf();
    dragTile(tile('OutExpo'), { x: 550, y: 50 });
    expect(setCurveParam).toHaveBeenCalledWith({ kind: 'easing', name: 'easeOutExpo' });
    expect(cfg('ENERGY').easing).toBe('easeOutCubic');
    const grip = document.querySelector<HTMLElement>('.cl-prevgrip')!;
    fire(grip, 'pointerdown', 700, 100);
    fire(grip, 'pointermove', 550, 50);
    expect(useCurveDrag.getState().label).toContain('GENERATOR › BEHAVIOR');
    fire(grip, 'pointerup', 550, 50);
    expect(useGenerator.getState().source).toBe('behavior');
    expect(useGenerator.getState().behavior.lane).toBe('ENERGY');
  });

  it('takes the shape editor\'s own curve from the ⠿ in its row, as it is at that moment', () => {
    mount(); hitTestKf();
    const grip = document.querySelector<HTMLElement>('.cl-evrow .cl-grip')!;
    cfg('ENERGY').shape = [[0, 1, 'smooth'], [0.4, 0.3, 'linear'], [1, 0]];
    dragTile(grip, { x: 550, y: 50 });
    const sent = vi.mocked(setCurveParam).mock.calls.at(-1)![0] as Extract<CurvePayload, { kind: 'points' }>;
    expect(sent).toEqual({ kind: 'points', name: 'ENERGY event shape', pts: [[0, 1, 'smooth'], [0.4, 0.3, 'linear'], [1, 0]] });
    expect(sent.pts).not.toBe(cfg('ENERGY').shape);                         // a snapshot: editing the shape later changes nothing that was dropped
  });
});

describe('the BEZIER and CUSTOM tiles', () => {
  it('travel as their handles and points at the moment of the drag', () => {
    mount(); hitTestKf();
    cfg('ENERGY').bez = [0.9, 0.1, 0.2, 0.8];
    cfg('ENERGY').manual = [[0, 0.3, 'linear'], [1, 0.9]] as KfPoint[];
    dragTile(tile('BEZIER'), { x: 550, y: 50 });
    expect(setCurveParam).toHaveBeenLastCalledWith({ kind: 'bezier', name: 'BEZIER', bez: [0.9, 0.1, 0.2, 0.8] });
    dragTile(tile('CUSTOM'), { x: 550, y: 50 });
    expect(setCurveParam).toHaveBeenLastCalledWith({ kind: 'points', name: 'CUSTOM', pts: [[0, 0.3, 'linear'], [1, 0.9]] });
    expect(cfg('ENERGY').easing).toBe('easeOutCubic');
  });
});
