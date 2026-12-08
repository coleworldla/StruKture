/**
 * 0.25.0 — the KEYFRAMES panel repaints for the prefs its drawers read (GRID, the VIEW ▾ layers and markers, TIME, EXPORT
 * COST), not for every pref (the final review's canvas-ux and integration findings). Every option clicked in a LOOP… /
 * REPEAT… / STUTTER… / CHASE… body, a FILTER TOLERANCE chip, the RANGE dialog's MOVE FILL and each keystroke of the
 * CHASE step store a device habit (prefs.kfMoves, prefs.kfFitTol) that no drawer reads — yet each bumped the prefs' rev,
 * and the panel answered every rev with a full frame of every drawer (about 1.8 s on a 200k-key lane). Their ghost asks
 * for the hover layer by itself. Counted on the real frame loop: a probe drawer runs only when every drawer does.
 */
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { KeyframesPanel } from './Keyframes';
import { KfMovesBody } from '@/shell/KfMovesBody';
import { KfFitBody } from '@/shell/KfFitBody';
import { DEFAULT_KF_MOVES, setEditorVisibility, setKfPrefs, usePrefs } from '@/persist/prefs';
import { useApp } from '@/store/app';
import { E, setActiveSong, setNotes, songDataFor } from '@/engine/state';
import type { Analysis } from '@/engine/analysis';
import { refreshKeyframes } from '@/engine/keyframes';
import { clearHistory } from '@/engine/notes';
import { registerDrawer, startTick } from '@/engine/tick';
import { pause, seekTo, setBuffer, useTransport } from '@/engine/clock';
import { kfUi, setKfRange } from '@/engine/drawKf';

const rect = { left: 0, top: 0, width: 400, height: 216, right: 400, bottom: 216, x: 0, y: 0, toJSON: () => ({}) };
function analysis(): Analysis {
  const f = new Float32Array(900).fill(0.5);
  return { dur: 30, sr: 44100, bpm: 120, beatDur: 0.5, totalBeats: 60, beats: Array.from({ length: 60 }, (_, i) => i / 2), downbeats: [0],
    C: { full: f, low: f, bass: f, mid: f, high: f, pitch: f, energy: f, brightness: f, vocal: f, density: f },
    flux: f, wpk: f, pitchData: f, events: { KICK: [], SNARE: [], HAT: [] }, allEvents: [], bassNotes: [],
    sections: [{ start: 0, end: 12, name: 'VERSE', color: '#abcdef', e: 0.5 }, { start: 12, end: 30, name: 'CHORUS', color: '#abcdef', e: 0.5 }] } as unknown as Analysis;
}

let root: Root | undefined;
let host: HTMLDivElement;
let pending: FrameRequestCallback | null = null;
let stop: (() => void) | null = null;
let wallMs = 1000;
/** full frames: the probe drawer stands in for every canvas of the app */
let full = 0;
function frame(ms = 16) { wallMs += ms; const cb = pending; pending = null; act(() => { cb?.(wallMs); }); }
/** what a step leaves behind: the bodies' 80 ms re-plan, then a few frames */
function after() { act(() => { vi.advanceTimersByTime(120); }); frame(); frame(); frame(); }
function settle() { after(); full = 0; }
function mount(children: ReactNode) {
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host);
  act(() => { root!.render(<>{children}</>); });
  act(() => { refreshKeyframes(); });
  registerDrawer('probe', () => { full++; });
  stop = startTick();
  settle();
}
function chip(label: string): HTMLElement {
  const found = [...host.querySelectorAll<HTMLElement>('.kfm-chip')].find((c) => c.textContent === label);
  if (!found) throw new Error(`no chip "${label}": ${[...host.querySelectorAll('.kfm-chip')].map((c) => c.textContent).join(' | ')}`);
  return found;
}
const click = (el: HTMLElement) => act(() => { el.click(); });

beforeEach(() => {
  wallMs = 1000; full = 0;
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.spyOn(performance, 'now').mockImplementation(() => wallMs);
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { pending = cb; return 1; });
  vi.stubGlobal('cancelAnimationFrame', () => { pending = null; });
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.spyOn(HTMLCanvasElement.prototype, 'getBoundingClientRect').mockReturnValue(rect as DOMRect);
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  clearHistory();
  songDataFor('kf-prefs-frames').analysis = analysis(); setActiveSong('kf-prefs-frames'); setBuffer(null);
  E.kfTracks = [
    { id: 'dim', name: 'Dimmer', addr: '/dim', color: '#ff4d8f', smooth: false, keys: [[0, 0.1, 'linear'], [6, 0.2, 'linear'], [12, 0.62, 'linear'], [18, 0.4, 'linear'], [24, 0.6, 'linear'], [30, 0.3, 'linear'], [60, 0.5]] },
    { id: 'hue', name: 'Hue', addr: '', color: '#7dd8ff', smooth: true, keys: [[2, 0.5]] },
  ];
  songDataFor('kf-prefs-frames').kfTracks = E.kfTracks; E.paramGroups = []; songDataFor('kf-prefs-frames').paramGroups = E.paramGroups;
  E.lanes = [{ name: 'Low', color: '#f00' }] as typeof E.lanes;
  setNotes([]);
  E.kfZoom = 1; E.kfOff = 0; E.kfScrollY = 0; E.kfSolo = null;
  kfUi.multi = new Set(); kfUi.keySel = null; kfUi.drag = null; kfUi.hover = null; kfUi.readout = null; kfUi.range = null; kfUi.ghost = null;
  useApp.setState({ ready: true, kfSnap: true, kfSel: 'dim', kfSrc: 'ENERGY', kfMenu: null, snSel: null, edMenu: null, kfDraw: false });
  usePrefs.setState((s) => ({ editorVisibility: { ...s.editorVisibility, keyframes: { ...s.editorVisibility.keyframes, tempo: false, sections: true } }, rev: s.rev + 1 }));
  setKfPrefs({ kfFollow: false, timeFormat: 'beats', kfGrid: '1/4', kfFitTol: 0.005, kfCostChips: true, kfMoves: { ...DEFAULT_KF_MOVES }, kfLayers: { waveform: false, hits: false, cues: false } });
  useTransport.setState({ playing: false, dur: 30, loopA: null, loopB: null, loopOn: false });
  seekTo(0);
});

afterEach(() => {
  stop?.(); stop = null; pause(); registerDrawer('probe', null);
  if (root) act(() => { root!.unmount(); });
  root = undefined; host?.remove();
  kfUi.range = null; kfUi.ghost = null;
  setKfPrefs({ kfMoves: { ...DEFAULT_KF_MOVES }, kfFitTol: 0.005, kfGrid: '1/4', timeFormat: 'beats', kfCostChips: true });
  vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals();
});

describe('the options of the moves and FILTER bodies ask the KEYFRAMES panel for no full frame', () => {
  it('LOOP… MODE and UNTIL, FILTER TOLERANCE and the RANGE MOVE FILL: N clicks, 0 full frames — the ghost re-planned on the hover layer', () => {
    expect(setKfRange({ from: 24, to: 32, label: '', source: 'paint' })).toBe(true);
    mount(<>
      <div data-panel-key="keyframes"><KeyframesPanel /></div>
      <KfMovesBody kind="loop" source={{ kind: 'range' }} close={() => {}} />
      <KfFitBody keys={E.kfTracks[0].keys.slice(1, 6)} close={() => {}} />
    </>);
    const rev0 = usePrefs.getState().rev;
    const ghost0 = kfUi.ghost;
    let clicks = 0;
    for (const label of ['PING-PONG', 'CLIMB', 'CYCLE', 'SONG END', 'N TIMES', 'WHOLE COPIES', 'LAST CROP', '0.01', '0.002', '0.005']) {
      click(chip(label)); clicks++;
      after();
    }
    // (the RANGE dialog's FILL chips store exactly this)
    act(() => { setKfPrefs({ kfMoves: { fill: 'hold' } }); }); clicks++; after();
    act(() => { setKfPrefs({ kfMoves: { fill: 'line' } }); }); clicks++; after();
    expect(usePrefs.getState().rev).toBe(rev0 + clicks);               // each stored — a device habit, as ever
    expect(usePrefs.getState().kfMoves).toMatchObject({ loopMode: 'cycle', loopUntil: 'times', loopWhole: false, fill: 'line' });
    expect(usePrefs.getState().kfFitTol).toBe(0.005);
    expect(kfUi.ghost).not.toBe(ghost0);                                // the ghost followed the options by itself
    expect(full).toBe(0);
  });

  it('a GRID, VIEW ▾ layer or marker, TIME or EXPORT COST change still repaints the lanes', () => {
    mount(<div data-panel-key="keyframes"><KeyframesPanel /></div>);
    act(() => { setKfPrefs({ kfGrid: '1/8' }); }); after();
    expect(full).toBeGreaterThanOrEqual(1);
    full = 0;
    act(() => { setKfPrefs({ kfLayers: { waveform: true } }); }); after();
    expect(full).toBeGreaterThanOrEqual(1);
    full = 0;
    act(() => { setEditorVisibility('keyframes', { sections: false }); }); after();
    expect(full).toBeGreaterThanOrEqual(1);
    full = 0;
    act(() => { setKfPrefs({ timeFormat: 'barbeat' }); }); after();
    expect(full).toBeGreaterThanOrEqual(1);
    full = 0;
    act(() => { setKfPrefs({ kfCostChips: false }); }); after();
    expect(full).toBeGreaterThanOrEqual(1);
    full = 0;
    after();
    expect(full).toBe(0);                                               // (and idle, none)
  });
});
