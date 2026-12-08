import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GeneratorPanel } from './Generator';
import { DEFAULT_BEHAVIOR, DEFAULT_DRUMS, DEFAULT_SHAPE, paramsFor, previewKeys, useGenerator } from '@/engine/generator';
import { useGenGallery } from '@/engine/kfGen/gallery';
import { undo } from '@/engine/notes';
import { blendKeys } from '@/engine/kfGen/blend';
import { sampleKeys } from '@/engine/parameterEvaluation';
import { selectedKeys } from '@/engine/drawKf';
import { beginCurveDrag, setCurveDropHitTest, useCurveDrag } from '@/shell/curveDrag';
import type { CurvePayload } from '@/engine/curveTypes';
import { E, setActiveSong, songDataFor, type KfPoint } from '@/engine/state';
import { useApp } from '@/store/app';
import { useTransport } from '@/engine/clock';
import type { Analysis } from '@/engine/analysis';

let root: Root | undefined;
let host: HTMLDivElement | undefined;

function analysis(): Analysis {
  const n = 1200; // 40 s at 30 fps, 120 BPM → 80 beats
  const energy = new Float32Array(n).map((_, i) => i / n);
  const C = { full: energy, low: energy, bass: energy, mid: energy, high: energy, pitch: energy, energy, brightness: energy, vocal: energy, density: energy };
  const beats = Array.from({ length: 80 }, (_, i) => i * 0.5);
  return {
    dur: 40, sr: 44100, C, pitchData: new Float32Array(0), wpk: new Float32Array(0), flux: new Float32Array(n), bpm: 120, beatDur: 0.5, beats, downbeats: beats.filter((_, i) => i % 4 === 0),
    events: { KICK: beats.map((t) => ({ t, dur: 0.1, intensity: 1, curve: [] })), SNARE: [], HAT: [] }, allEvents: [],
    sections: [{ start: 0, end: 16, e: 0.2, name: 'A', color: '#7dd8ff' }, { start: 16, end: 40, e: 0.8, name: 'B', color: '#ff4d8f' }], bassNotes: [], totalBeats: 80,
  } as Analysis;
}

const ORIGINAL: KfPoint[] = [[0, 0.2, 'linear'], [4, 0.6], [30, 0.1, 'stepped'], [79, 0.9]];

function mount() {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => { root!.render(<div data-panel-key="generator"><GeneratorPanel /></div>); });
}
const $ = <T extends Element = HTMLElement>(sel: string) => host!.querySelector<T>(sel);
const $$ = (sel: string) => [...host!.querySelectorAll<HTMLElement>(sel)];
function type(el: HTMLInputElement, text: string) {
  act(() => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, text); el.dispatchEvent(new Event('input', { bubbles: true })); });
}
function key(el: Element, k: string) {
  act(() => { el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true })); });
}
function click(el: Element) { act(() => { (el as HTMLElement).click(); }); }
const chip = (label: string) => $$('.seg > div, .gn-chip').find((c) => c.textContent === label)!;
/** The gallery stays folded across remounts once a generator was picked: ▾ change opens it again. */
function openGallery() {
  if (!$('.gn-gallery')) click($('.gn-head')!);
  expect($('.gn-gallery')).not.toBeNull();
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  try { localStorage.clear(); } catch { /* none */ }
  useGenGallery.setState({ recent: [], favs: [] });
  const i = useApp.getState().addSong({ name: 'Gen', dur: 40, bpm: 120, nEv: 0, source: '' });
  const song = useApp.getState().songs[i];
  const d = songDataFor(song.id);
  d.analysis = analysis();
  d.kfTracks = [
    { id: 'kt1', name: 'Beam', addr: '', color: '#ff4d8f', smooth: true, keys: ORIGINAL.map((k) => [...k] as KfPoint) },
    { id: 'kt2', name: 'Wash', addr: '', color: '#7dd8ff', smooth: false, keys: [[0, 0.5, 'linear'], [80, 0.5]] },
  ];
  d.cues = [];
  setActiveSong(song.id);
  useApp.setState({ kfSel: 'kt1', secIdx: 0 });
  useTransport.setState({ loopA: null, loopB: null });
  useGenerator.setState({ source: 'shape', shape: DEFAULT_SHAPE(), drums: DEFAULT_DRUMS(), analysis: { lane: 'ENERGY', everyBeats: 2 }, behavior: DEFAULT_BEHAVIOR(), rangeMode: 'section', custom: { from: 0, to: 16 }, blend: 'replace', gen: null, params: {}, mods: [], modsBy: {} });
});

afterEach(() => {
  act(() => { root?.unmount(); });
  host?.remove();
  root = undefined;
  host = undefined;
  vi.unstubAllGlobals();
});

describe('GENERATOR panel', () => {
  it('picks a generator by search, changes a setting, and APPLY writes exactly the previewed keys — one undo step', () => {
    mount();
    // the gallery: every category, a tile per generator, each with its thumbnail
    expect($$('.gn-cats .gn-chip').map((c) => c.textContent)).toEqual(['ALL', 'WAVES', 'ENVELOPES', 'RHYTHM', 'SONG', 'AUDIO', 'MATH', 'LANES']);
    expect($$('.gn-tiles [data-gen-tile]').length).toBeGreaterThanOrEqual(45);
    expect($('[data-gen-tile="euclidean"] path')!.getAttribute('d')!.startsWith('M')).toBe(true);

    const search = $<HTMLInputElement>('.gn-search')!;
    type(search, 'euclid');
    expect($$('.gn-tiles:not(.gn-tiles-row) [data-gen-tile]').map((t) => t.dataset.genTile)).toEqual(['euclidean']);
    key(search, 'Enter');
    expect(useGenerator.getState().gen).toBe('euclidean');
    expect($('.gn-gallery')).toBeNull();                               // the gallery folds away …
    expect($('.gn-hname')!.textContent).toBe('EUCLIDEAN');               // … to one header
    expect(useGenGallery.getState().recent[0]).toBe('euclidean');

    // a setting: HITS 5 → 3
    const hits = $<HTMLInputElement>('[data-param="pulses"] input[type=range]')!;
    type(hits, '3');
    expect(paramsFor('euclidean').pulses).toBe(3);
    // five settings shown, the rest behind MORE
    expect($$('.gn-params [data-param]').length).toBe(5);
    click($$('.gn-more').find((m) => m.textContent!.startsWith('MORE'))!);
    expect($$('.gn-params [data-param]').length).toBe(7);

    // the range: CUSTOM beats 8 → 24
    click(chip('CUSTOM'));
    const [from, to] = $$('.gn-top input[type=number]') as HTMLInputElement[];
    type(from, '8');
    type(to, '24');
    expect($('.gn-rangeinfo')!.textContent).toContain('beats 8 → 24');

    const tr = E.kfTracks[0];
    const want = previewKeys(useGenerator.getState(), { from: 8, to: 24 }, tr);
    expect(want.length).toBeGreaterThan(4);
    expect($('.gn-count')!.textContent).toBe(`${want.length} keys`);
    // what the PREVIEW draws is the lane blended with them — and that is what APPLY leaves
    const wantLane = blendKeys(tr, want, { from: 8, to: 24 }).keys.map((k) => [...k]);
    click($('.gn-apply')!);
    expect(tr.keys).toEqual(wantLane);
    // (this used to pin the lane's own keys outside 8–24 as they were — while the segments across 8 and 24
    // changed shape; now the lane PLAYS the same outside the range, the segments cut into re-drawn)
    for (let b = 0; b <= 80; b += 0.25) if (b < 8 || b > 24) expect(sampleKeys(tr.keys, b, true), `beat ${b}`).toBeCloseTo(sampleKeys(ORIGINAL, b, true), 2);
    // one ⌘Z brings the lane back as it was
    expect(undo()).toBe(true);
    expect(E.kfTracks[0].keys).toEqual(ORIGINAL);
  });

  it('picking one of the original waves runs the old path: gen null, source SHAPE, the wave set', () => {
    useGenerator.setState({ gen: 'euclidean' });
    mount();
    openGallery();
    type($<HTMLInputElement>('.gn-search')!, 'triangle');
    key($('.gn-search')!, 'Enter');
    const st = useGenerator.getState();
    expect(st.gen).toBeNull();
    expect(st.source).toBe('shape');
    expect(st.shape.wave).toBe('triangle');
    // its settings are the shape's own: CYCLE 8 writes st.shape.cycleBeats
    click($$('[data-param="cycleBeats"] .gn-chip').find((c) => c.textContent === '8')!);
    expect(useGenerator.getState().shape.cycleBeats).toBe(8);
  });

  it('greys a generator whose needs are unmet with the reason, never hides it; ↑ ↓ move, Esc clears; right-click keeps a favourite', () => {
    mount();
    openGallery();
    const cue = $('.gn-tiles:not(.gn-tiles-row) [data-gen-tile="cue-ramps"]')!;
    expect(cue.classList.contains('dim')).toBe(true);
    expect(cue.querySelector('.gn-twhy')!.textContent).toMatch(/no cues/);
    const search = $<HTMLInputElement>('.gn-search')!;
    type(search, 'ramp');
    const found = () => $$('.gn-tiles:not(.gn-tiles-row) [data-gen-tile]');
    expect(found().length).toBeGreaterThan(2);
    expect(found()[0].classList.contains('hot')).toBe(true);
    key(search, 'ArrowDown');
    expect(found()[1].classList.contains('hot')).toBe(true);
    key(search, 'Escape');
    expect(search.value).toBe('');
    act(() => { cue.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })); });
    expect(useGenGallery.getState().favs).toEqual(['cue-ramps']);
    expect($$('.gn-galrow')[1].querySelector('[data-gen-tile="cue-ramps"]')).not.toBeNull();
  });

  it('MODIFIERS fold away with a count, switch on, and change what APPLY writes; MAX keeps the higher curve', () => {
    useGenerator.setState({ rangeMode: 'custom', custom: { from: 0, to: 16 } });
    mount();
    openGallery();
    type($<HTMLInputElement>('.gn-search')!, 'constant');
    key($('.gn-search')!, 'Enter');
    expect($('.gn-modhead')!.textContent).toContain('none');
    click($('.gn-modhead')!);
    click($('[data-mod="invert"] .gn-modtog')!);
    expect($('.gn-modhead')!.textContent).toContain('1 on');
    type($<HTMLInputElement>('[data-param="value"] input[type=range]')!, '0.8');
    click(chip('MAX'));
    click($('.gn-apply')!);
    // the constant 0.8, inverted = 0.2, against the lane (0.2 → 0.6 over 0–4, then easing down to 0.1 by 30): the higher of the two
    const tr = E.kfTracks[0];
    const at = (b: number) => { const i = tr.keys.findIndex((k) => k[0] >= b); return tr.keys[i]; };
    expect(at(0)[1]).toBeCloseTo(0.2, 3);
    expect(at(4)[1]).toBeCloseTo(0.6, 3);
    expect(tr.keys.every((k) => k[0] > 16 || k[1] >= 0.2 - 1e-9)).toBe(true);
  });
});

describe('GENERATOR panel, found in review', () => {
  /** Drag `p` from nowhere onto the panel with the curve-drag engine, the panel's body under the pointer. */
  function dropOnPanel(p: CurvePayload): string | null {
    setCurveDropHitTest(() => $('.gn-body'));
    beginCurveDrag(p, { button: 0, clientX: 10, clientY: 10, pointerId: 1 });
    act(() => { window.dispatchEvent(new MouseEvent('pointermove', { clientX: 60, clientY: 60 })); });
    const label = useCurveDrag.getState().label;
    act(() => { window.dispatchEvent(new MouseEvent('pointerup', { clientX: 60, clientY: 60 })); });
    act(() => { window.dispatchEvent(new MouseEvent('click', { bubbles: true })); });   // (the click the release sends: swallowed)
    setCurveDropHitTest(null);
    return label;
  }
  function closeGallery() {
    if ($('.gn-gallery')) click($('.gn-galhead .cbtn')!);
    expect($('.gn-gallery')).toBeNull();
  }

  it('a behaviour dropped on the panel bakes the lane as CURVE LAB shapes it, whatever BEHAVIOR was set to; LYRICS is refused (generator-11, dragdrop-4)', () => {
    useGenerator.setState({ source: 'behavior', behavior: { lane: 'KICK', behavior: 'Beat Pulse', easing: 'linear', min: 0.3, max: 0.9, detail: 0.05 } });
    mount();
    closeGallery();
    const label = dropOnPanel({ kind: 'behavior', lane: 'ENERGY' });
    expect(label).toContain('as CURVE LAB shapes it');
    expect(useGenerator.getState()).toMatchObject({ gen: null, source: 'behavior', behavior: { lane: 'ENERGY', behavior: 'lane', easing: 'lane', min: 0, max: 1, detail: 0.01 } });
    // the same grip on CURVE LAB's LYRICS row: BEHAVIOR has no such lane — the card says so, and nothing changes
    const was = useGenerator.getState().behavior;
    const no = dropOnPanel({ kind: 'behavior', lane: 'LYRICS' });
    expect(no).toMatch(/LYRICS is not a lane BEHAVIOR bakes/);
    expect(useGenerator.getState().behavior).toBe(was);
    expect($<HTMLSelectElement>('[data-param="lane"] select')!.value).toBe('ENERGY');
  });

  it('APPLY selects what it wrote, so the selection never holds keys that are in no lane (generator-8)', () => {
    useGenerator.setState({ rangeMode: 'custom', custom: { from: 8, to: 24 } });
    mount();
    openGallery();
    type($<HTMLInputElement>('.gn-search')!, 'constant');
    key($('.gn-search')!, 'Enter');
    click($('.gn-apply')!);
    const tr = E.kfTracks[0];
    const sel = selectedKeys();
    expect(sel.length).toBeGreaterThanOrEqual(2);
    expect(sel.every((k) => tr.keys.includes(k) && k[0] >= 8 && k[0] <= 24)).toBe(true);
  });
});
