/**
 * KEYFRAMES and CURVE LAB hand their playheads (and KEYFRAMES each lane's meter) to the frame loop with ref callbacks made
 * once. An inline `(el) => registerRef(…)` was detached and re-attached on every commit, and every registerRef marks every
 * canvas of the app dirty — a frame that costs ~2 s with a 200k-key KEYFRAMES lane on screen. Each commit now asks for that
 * frame itself, as it always got it (a paused edit still draws the spectrum, the LYRICS word and LIVE at the paused time),
 * except the commits where only what no drawer reads changed:
 *  - KEYFRAMES: the FOLLOW chip's ‖ (held by a gesture while playing — each press and release was a full frame), DRAW's
 *    pencil, the BAKE FROM source, the GROUP AS ticks;
 *  - CURVE LAB: the ☆ menu opened or closed.
 * Measured in jsdom (commits → full frames, before → after): a gesture while playing zoomed in with FOLLOW 2 → 2 commits,
 * 2 → 0 frames; D on / off 2 → 0; a BAKE FROM pick 1 → 0; a GROUP AS tick 1 → 0; the ☆ menu open / close 2 → 0. Every
 * other commit (an edit, a lane typed into, a lane picked, a note selected, a loop point, a TIME pick, a resize, a MIDI
 * move, a parent's render) gives the one full frame it did.
 */
import { act, Profiler, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { KeyframesPanel } from './Keyframes';
import { CurveLabPanel } from './CurveLab';
import { Transport } from '@/shell/Transport';
import { setKfPrefs, usePrefs } from '@/persist/prefs';
import { useApp } from '@/store/app';
import { E, setActiveSong, setNotes, songDataFor } from '@/engine/state';
import type { Analysis } from '@/engine/analysis';
import { bumpKeyframes, refreshKeyframes } from '@/engine/keyframes';
import { groupLanes } from '@/engine/parameterGroups';
import { kfFollow, useKfFollowState } from '@/engine/kfView';
import { bumpNotes, clearHistory } from '@/engine/notes';
import { markDirty, registerDrawer, startTick } from '@/engine/tick';
import { pause, play, seekTo, setBuffer, useTransport } from '@/engine/clock';
import { kfUi } from '@/engine/drawKf';
import { useCurvePresets, type CurvePreset } from '@/engine/curves';

/** every registerRef, in order: the frame loop's map of readouts is the last element each key was given */
const calls = vi.hoisted(() => ({ refs: [] as [string, HTMLElement | null][] }));
vi.mock('@/engine/tick', async (importOriginal) => {
  const m = await importOriginal<typeof import('@/engine/tick')>();
  return { ...m, registerRef: (key: Parameters<typeof m.registerRef>[0], el: HTMLElement | null) => { calls.refs.push([key, el]); m.registerRef(key, el); } };
});
const refKeys = () => calls.refs.map(([k]) => k);
/** what the frame loop holds under each key, rebuilt from every call since the start */
let allRefs: [string, HTMLElement | null][] = [];
function held(): Map<string, HTMLElement> {
  const m = new Map<string, HTMLElement>();
  for (const [k, el] of allRefs) { if (el) m.set(k, el); else m.delete(k); }
  return m;
}

const rect = { left: 0, top: 0, width: 400, height: 216, right: 400, bottom: 216, x: 0, y: 0, toJSON: () => ({}) };
function analysis(): Analysis {
  const f = new Float32Array(900).fill(0.5);
  return { dur: 30, sr: 44100, bpm: 120, beatDur: 0.5, totalBeats: 60, beats: Array.from({ length: 60 }, (_, i) => i / 2), downbeats: [0],
    C: { full: f, low: f, bass: f, mid: f, high: f, pitch: f, energy: f, brightness: f, vocal: f, density: f },
    flux: f, wpk: f, pitchData: f, events: { KICK: [1, 3, 5].map((t) => ({ t, dur: 0.2, intensity: 0.8 })), SNARE: [], HAT: [] }, allEvents: [], bassNotes: [],
    sections: [{ start: 0, end: 30, name: 'Verse', color: '#abcdef', e: 0.5 }] } as unknown as Analysis;
}

let root: Root | undefined;
let host: HTMLDivElement;
let pending: FrameRequestCallback | null = null;
let stop: (() => void) | null = null;
let wallMs = 1000;
/** full frames: the probe drawer stands in for every canvas of the app (a 200k-key KEYFRAMES lane) */
let full = 0;
let commits = 0;
let resized: (() => void)[] = [];
function frame(ms = 16) { wallMs += ms; const cb = pending; pending = null; act(() => { cb?.(wallMs); }); }
function fire(el: Element, type: string, x = 0, y = 0, init: MouseEventInit = {}) {
  act(() => { el.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, ...init })); });
}
function typeInto(el: HTMLInputElement, v: string) {
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  act(() => { set.call(el, v); el.dispatchEvent(new Event('input', { bubbles: true })); });
}
/** counters from here: the frames a step leaves behind are drawn first */
function settle() { frame(); frame(); full = 0; commits = 0; calls.refs = []; }
const panel = (children: ReactNode) => <Profiler id="panel" onRender={() => { commits++; }}>{children}</Profiler>;
function mount(children: ReactNode) {
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host);
  act(() => { root!.render(panel(children)); });
  act(() => { refreshKeyframes(); });
  registerDrawer('probe', () => { full++; });
  stop = startTick();
  settle();
}

beforeEach(() => {
  wallMs = 1000; full = 0; commits = 0; calls.refs = []; allRefs = []; resized = [];
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.spyOn(performance, 'now').mockImplementation(() => wallMs);
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { pending = cb; return 1; });
  vi.stubGlobal('cancelAnimationFrame', () => { pending = null; });
  vi.stubGlobal('ResizeObserver', class { constructor(cb: () => void) { resized.push(cb); } observe() {} unobserve() {} disconnect() {} });
  vi.spyOn(HTMLCanvasElement.prototype, 'getBoundingClientRect').mockReturnValue(rect as DOMRect);
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  clearHistory();
  songDataFor('kf-cl-redraw').analysis = analysis(); setActiveSong('kf-cl-redraw'); setBuffer(null);
  E.kfTracks = [
    { id: 'dim', name: 'Dimmer', addr: '/dim', color: '#ff4d8f', smooth: false, keys: [[6, 0.2, 'linear'], [12, 0.62], [18, 0.4], [24, 0.6]] },
    { id: 'hue', name: 'Hue', addr: '', color: '#7dd8ff', smooth: true, keys: [[2, 0.5]] },
  ];
  songDataFor('kf-cl-redraw').kfTracks = E.kfTracks; E.paramGroups = []; songDataFor('kf-cl-redraw').paramGroups = E.paramGroups;
  E.lanes = [{ name: 'Low', color: '#f00' }] as typeof E.lanes;
  E.laneCfg = {};
  setNotes([{ id: 'n1', lane: 0, start: 20, dur: 8, label: 'a', velocity: 1, curve: 'flat' }]);
  E.kfZoom = 1; E.kfOff = 0; E.kfScrollY = 0; E.kfSolo = null;
  kfUi.multi = new Set(); kfUi.keySel = null; kfUi.drag = null; kfUi.hover = null; kfUi.readout = null;
  useApp.setState({ ready: true, kfSnap: true, kfSel: 'dim', kfSrc: 'ENERGY', kfMenu: null, snSel: null, edMenu: null, kfDraw: false, selLane: 'ENERGY', midiLearn: null });
  usePrefs.setState((s) => ({ editorVisibility: { ...s.editorVisibility, keyframes: { ...s.editorVisibility.keyframes, tempo: false } }, rev: s.rev + 1 }));
  setKfPrefs({ kfFollow: false, timeFormat: 'beats' });
  useCurvePresets.getState().setProject([]);
  useTransport.setState({ playing: false, dur: 30, loopA: null, loopB: null, loopOn: false });
  seekTo(0);
});

afterEach(() => {
  stop?.(); stop = null; pause(); registerDrawer('probe', null);
  if (root) act(() => { root!.unmount(); });
  root = undefined; host?.remove();
  kfFollow(0, false); setKfPrefs({ kfFollow: false, timeFormat: 'beats' });
  vi.restoreAllMocks(); vi.unstubAllGlobals();
});

/** every registerRef since the start, kept across the counters' resets */
function recordAll() { allRefs.push(...calls.refs); }

describe('KEYFRAMES: what no drawer reads repaints no canvas', () => {
  beforeEach(() => mount(<div data-panel-key="keyframes"><KeyframesPanel /></div>));

  it('DRAW on and off (D): the panel commits, no full frame', () => {
    act(() => useApp.getState().setKfDraw(true));
    frame();
    act(() => useApp.getState().setKfDraw(false));
    frame();
    expect(commits).toBe(2);
    expect(full).toBe(0);                                                    // before: 2
    expect(refKeys()).toEqual([]);                                           // before: ph_kf and both meters, twice each
  });

  it('a BAKE FROM pick and a GROUP AS tick: no full frame', () => {
    act(() => useApp.getState().setKfSrc('BASS'));
    frame();
    fire(host.querySelector('.kf-pick')!, 'click');
    expect(host.querySelector('.kf-pick.on')).not.toBeNull();
    frame();
    expect(commits).toBe(2);
    expect(full).toBe(0);                                                    // before: 2
  });

  it('a gesture while playing zoomed in with FOLLOW: the chip flips to ‖ and back with no full frame', async () => {
    act(() => setKfPrefs({ kfFollow: true })); E.kfZoom = 4; act(() => refreshKeyframes());
    await act(async () => play());
    settle();
    const cv = host.querySelector('.kf-canvas canvas')!;
    fire(cv, 'pointerdown', 200, 60, { button: 1 });                        // a middle-drag holds FOLLOW
    frame();
    expect(useKfFollowState.getState().held).toBe(true);
    expect(host.querySelector('.kf-follow')!.textContent).toBe('FOLLOW ‖');
    frame();
    fire(cv, 'pointerup', 200, 60, { button: 1 });
    frame();
    expect(useKfFollowState.getState().held).toBe(false);
    frame();
    expect(commits).toBe(2);
    expect(full).toBe(0);                                                    // before: 2 (each ~2 s, mid-playback)
  });

  it('after a paused seek, the next of them gives the frame that shows the new time (seekTo marks nothing dirty); the one after it none', () => {
    act(() => seekTo(16)); frame();                                          // (outside n1, 10–14 s: no note frame draws it)
    expect(full).toBe(0);                                                    // the seek alone repaints nothing (as at HEAD)
    act(() => useApp.getState().setKfDraw(true)); frame();
    expect(full).toBe(1);                                                    // HEAD: 1 (the refs handed over again)
    act(() => useApp.getState().setKfSrc('BASS')); frame();
    act(() => useApp.getState().setKfDraw(false)); frame();
    expect(full).toBe(1);                                                    // the playhead hasn't moved since that frame
    act(() => seekTo(3)); frame();
    act(() => useApp.getState().setKfSrc('LOW')); frame();
    fire(host.querySelector('.kf-pick')!, 'click'); frame();
    expect(commits).toBe(5);
    expect(full).toBe(2);
  });

  it('after a paused seek into a note, whose note frame drew the time layers there, DRAW gives none', () => {
    act(() => seekTo(12)); frame();                                          // n1 sounds: SIGNAL NOTES, the spectrum, LYRICS, LIVE drawn at 12
    expect(full).toBe(0);
    act(() => useApp.getState().setKfDraw(true)); frame();
    expect(full).toBe(0);
  });

  it('after a paused seek that a full frame already drew (another panel\'s edit), DRAW gives none', () => {
    act(() => seekTo(12)); act(() => markDirty()); frame();
    expect(full).toBe(1);
    act(() => useApp.getState().setKfDraw(true)); frame();
    expect(full).toBe(1);
  });

  it('a commit that changes a drawn input with them still gives its frame (DRAW and a lane pick at once)', () => {
    act(() => { useApp.getState().setKfDraw(true); useApp.getState().setKfSel('hue'); });
    frame();
    expect(commits).toBe(1);
    expect(full).toBe(1);
    act(() => useApp.getState().setKfDraw(false));
  });

  it('every other commit gives exactly the one full frame it gave, with no registerRef', () => {
    const steps: [string, () => void][] = [
      ['an edit (bumpKeyframes)', () => act(() => bumpKeyframes())],
      ['a SIGNAL NOTES edit (bumpNotes)', () => act(() => bumpNotes())],
      ['a lane picked in the list', () => fire(host.querySelectorAll('.kf-track')[1], 'click')],
      ['a lane name typed', () => typeInto(host.querySelector<HTMLInputElement>('.kf-name')!, 'Dim2')],
      ['a loop point', () => act(() => useTransport.setState({ loopA: 2 }))],
      ['TIME ▾ (prefs)', () => act(() => setKfPrefs({ timeFormat: 'seconds' }))],
      ['the canvas resized', () => act(() => { for (const cb of resized) cb(); })],
      ['FOLLOW switched (prefs and the chip)', () => act(() => setKfPrefs({ kfFollow: true }))],
    ];
    for (const [what, step] of steps) {
      settle();
      step();
      frame(); frame();
      expect([what, commits, full, refKeys()]).toEqual([what, 1, 1, []]);
    }
  });

  it('a parent render (the workspace) still gives its frame: it changes none of the panel\'s own inputs', () => {
    act(() => { root!.render(panel(<div data-panel-key="keyframes"><KeyframesPanel /></div>)); });
    frame();
    expect(commits).toBe(1);
    expect(full).toBe(1);
  });
});

describe('KEYFRAMES: the refs follow their elements', () => {
  it('mount registers the playhead and each meter; a lane added, a lane that becomes a constant and the unmount let go', () => {
    host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host);
    act(() => { root!.render(panel(<div data-panel-key="keyframes"><KeyframesPanel /></div>)); });
    act(() => { refreshKeyframes(); });
    recordAll();
    let m = held();
    expect(m.get('ph_kf')).toBe(host.querySelector('.kf-canvas .playhead'));
    const bars = host.querySelectorAll('.kf-bar > div');
    expect(m.get('kftv_dim')).toBe(bars[0]);
    expect(m.get('kftv_hue')).toBe(bars[1]);

    calls.refs = [];
    act(() => { E.kfTracks.push({ id: 'new', name: 'New', addr: '', color: '#fff', smooth: false, keys: [[4, 0.5]] }); bumpKeyframes(); });
    expect(calls.refs.map(([k, el]) => [k, !!el])).toEqual([['kftv_new', true]]);          // the new meter alone: the others stay put
    recordAll();
    expect(held().get('kftv_new')).toBe(host.querySelector('[data-kf-lane="new"] .kf-bar > div'));

    // a keyless component shows its constant field: its meter goes
    calls.refs = [];
    act(() => { E.kfTracks[1].keys = []; groupLanes({ kind: 'float', label: 'Hue', trackIds: ['hue'] }); bumpKeyframes(); });
    recordAll();
    m = held();
    expect(host.querySelector('[data-kf-lane="hue"] .kf-const')).not.toBeNull();
    expect(m.has('kftv_hue')).toBe(false);
    expect(m.get('kftv_dim')).toBe(host.querySelector('[data-kf-lane="dim"] .kf-bar > div'));

    // the frame loop writes the meter of the element it holds
    registerDrawer('probe', () => { full++; }); stop = startTick(); frame();
    expect((held().get('kftv_dim') as HTMLElement).style.width).not.toBe('');

    calls.refs = [];
    act(() => root!.unmount()); root = undefined;
    recordAll();
    expect([...held().keys()]).toEqual([]);                                   // playhead and every meter let go
  });
});

describe('CURVE LAB: the ☆ menu repaints no canvas', () => {
  const MINE: CurvePreset = { name: 'Mine', kind: 'lane', easing: 'easeInQuad', bez: null, manual: null };
  beforeEach(() => {
    useCurvePresets.getState().setProject([MINE]);
    mount(<div data-panel-key="curves"><CurveLabPanel /></div>);
  });

  it('opening and closing the ☆ menu: two commits, no full frame', () => {
    const tile = [...host.querySelectorAll('.cl-tile')].find((el) => el.textContent?.includes('☆ Mine'))!;
    fire(tile, 'contextmenu', 10, 10);
    expect(host.querySelector('.cl-starmenu')).not.toBeNull();
    frame();
    fire(host.querySelector('.cl-starscrim')!, 'click');
    expect(host.querySelector('.cl-starmenu')).toBeNull();
    frame();
    expect(commits).toBe(2);
    expect(full).toBe(0);                                                    // before: 2
    expect(refKeys()).toEqual([]);
  });

  it('after a paused seek, opening the ☆ menu gives the frame that shows the new time; closing it none', () => {
    act(() => seekTo(16)); frame();                                          // (outside n1, 10–14 s: no note frame draws it)
    const tile = [...host.querySelectorAll('.cl-tile')].find((el) => el.textContent?.includes('☆ Mine'))!;
    fire(tile, 'contextmenu', 10, 10); frame();
    expect(full).toBe(1);                                                    // HEAD: 1
    fire(host.querySelector('.cl-starscrim')!, 'click'); frame();
    expect(commits).toBe(2);
    expect(full).toBe(1);
  });

  it('every other commit gives exactly the one full frame it gave, with no registerRef', () => {
    const steps: [string, () => void][] = [
      ['a source lane picked', () => fire(host.querySelectorAll('.cl-srcrow')[2], 'click')],
      ['a note selected in SIGNAL NOTES', () => act(() => useApp.getState().setSnSel('n1'))],
      ['a SIGNAL NOTES edit', () => act(() => bumpNotes())],
      ['MIDI learn armed', () => act(() => useApp.getState().setMidiLearn('blend'))],
      ['MIDI learn let go', () => act(() => useApp.getState().setMidiLearn(null))],
      ['the event browser (a seek)', () => fire(host.querySelectorAll('.cl-evbtn')[1], 'click')],
      ['a preset list laid out again', () => act(() => useCurvePresets.getState().setProject([]))],
      ['a parent render', () => act(() => { root!.render(panel(<div data-panel-key="curves"><CurveLabPanel /></div>)); })],
    ];
    for (const [what, step] of steps) {
      settle();
      step();
      frame(); frame();
      expect([what, commits, full, refKeys()]).toEqual([what, 1, 1, []]);
    }
  });

  it('the preview playhead is registered on mount and let go on unmount', () => {
    act(() => root!.unmount()); root = undefined;
    expect(calls.refs.map(([k, el]) => [k, !!el])).toEqual([['ph_prev', false]]);
    host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host);
    calls.refs = [];
    act(() => { root!.render(<div data-panel-key="curves"><CurveLabPanel /></div>); });
    expect(calls.refs).toEqual([['ph_prev', host.querySelector('.cl-prev .playhead')]]);
  });
});

describe('a pause mid-gesture still draws everything once at the paused time', () => {
  it('KEYFRAMES with the transport bar: FOLLOW let go at the pause gives no second frame, the pause gives its one', async () => {
    mount(<><Transport /><div data-panel-key="keyframes"><KeyframesPanel /></div></>);
    act(() => setKfPrefs({ kfFollow: true })); E.kfZoom = 4; act(() => refreshKeyframes());
    await act(async () => play());
    const cv = host.querySelector('.kf-canvas canvas')!;
    fire(cv, 'pointerdown', 200, 60, { button: 1 });
    frame(); frame();
    expect(useKfFollowState.getState().held).toBe(true);
    settle();
    await act(async () => pause());
    frame();
    expect(full).toBe(1);                                                    // the transport bar's: everything at the paused time
    expect(useKfFollowState.getState().held).toBe(false);
    frame();
    expect(full).toBe(1);                                                    // before: 2 (the chip's flip drew it all again)
    fire(cv, 'pointerup', 200, 60, { button: 1 });
  });
});
