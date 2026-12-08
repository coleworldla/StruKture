/**
 * A commit whose only news no drawer reads (useCommitFrame's `neutral`) gave, in 0.24.0, a full frame on the NEXT tick —
 * its inline ref callbacks were handed over again and every registerRef marked every canvas dirty — and that frame drew the
 * spectrum ('analysis') and the LYRICS word ('lyrics') wherever the playhead stood by then. 0.24.1 decides at the commit
 * whether that frame is needed; these pin the cases where the playhead moves between the commit and the frame, or moves
 * inside one paused scrub (scrubMove bumps no posRev), and the time layers must still end where 0.24.0 left them:
 *  - S1: D pressed while a scrub moves on before the frame, then D again back where the scrub began;
 *  - S2: D at 8 s, the scrub crosses a note (note frames draw the layers at 11 and 9) and comes back to 8, D again;
 *  - S4: D, then a paused seek before the frame (a cue click, an MCP seek);
 *  - S5: D during a scrub, then a move before the frame;
 *  - PERFORM: a scrub that jumps across a section edge and a note edge (the tick sets secIdx: a neutral commit), one move.
 * Only the END state is asserted (where each time-painting probe last drew), never a frame count.
 */
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { KeyframesPanel } from '@/panels/Keyframes';
import { PerformPanel } from '@/panels/Perform';
import { Transport } from './Transport';
import { setKfPrefs, usePrefs } from '@/persist/prefs';
import { setFileStore } from '@/persist/fs';
import { MemoryFileStore } from '@/persist/fsMemory';
import { useApp } from '@/store/app';
import { E, allSongData, setActiveSong, setNotes, songDataFor } from '@/engine/state';
import type { Analysis } from '@/engine/analysis';
import { refreshKeyframes } from '@/engine/keyframes';
import { kfFollow } from '@/engine/kfView';
import { clearHistory } from '@/engine/notes';
import { registerDrawer, startTick } from '@/engine/tick';
import { now, pause, scrubEnd, scrubMove, seekTo, setBuffer, useTransport } from '@/engine/clock';
import { kfUi } from '@/engine/drawKf';

const SONG = 'commit-frame-race';
function analysis(): Analysis {
  const f = new Float32Array(900).fill(0.5);
  return { dur: 30, sr: 44100, bpm: 120, beatDur: 0.5, totalBeats: 60, beats: Array.from({ length: 60 }, (_, i) => i / 2), downbeats: [0],
    C: { full: f, low: f, bass: f, mid: f, high: f, pitch: f, energy: f, brightness: f, vocal: f, density: f },
    flux: f, wpk: f, pitchData: f, events: { KICK: [], SNARE: [], HAT: [] }, allEvents: [], bassNotes: [],
    sections: [{ start: 0, end: 4, name: 'A', color: '#fff', e: 0.5 }, { start: 4, end: 15, name: 'B', color: '#f00', e: 0.5 }, { start: 15, end: 30, name: 'C', color: '#0f0', e: 0.5 }] } as unknown as Analysis;
}

let root: Root | undefined;
let host: HTMLDivElement;
let pending: FrameRequestCallback | null = null;
let stop: (() => void) | null = null;
let wallMs = 1000;
/** the playhead time each time-painting probe last drew at */
let at = { spectrum: NaN, lyrics: NaN };
function frame(ms = 16) { wallMs += ms; const cb = pending; pending = null; act(() => { cb?.(wallMs); }); }
function fire(el: Element | Window, ev: Event) { act(() => { el.dispatchEvent(ev); }); }
const mouse = (type: string, x = 0) => new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: 5, button: 0 });
const draw = (on: boolean) => act(() => { useApp.getState().setKfDraw(on); });   // the D key with KEYFRAMES active
/** the transport bar's overview, 300 px for the 30 s song: 1 px = 0.1 s */
function mini(): Element {
  const el = document.querySelector('.mini')!;
  vi.spyOn(el, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, width: 300, height: 20, right: 300, bottom: 20, x: 0, y: 0, toJSON: () => ({}) } as DOMRect);
  return el;
}
function mount(panel: ReactNode, t0: number) {
  act(() => { seekTo(t0); });
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host);
  act(() => { root!.render(<><Transport />{panel}</>); });
  act(() => { refreshKeyframes(); });
  registerDrawer('analysis', () => { at.spectrum = now(); });
  registerDrawer('lyrics', () => { at.lyrics = now(); });
  stop = startTick();
  frame(); frame();
  expect(at).toEqual({ spectrum: t0, lyrics: t0 });                        // paused at t0, a full frame there
}

beforeEach(() => {
  wallMs = 1000; at = { spectrum: NaN, lyrics: NaN };
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.spyOn(performance, 'now').mockImplementation(() => wallMs);
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { pending = cb; return 1; });
  vi.stubGlobal('cancelAnimationFrame', () => { pending = null; });
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.spyOn(HTMLCanvasElement.prototype, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, width: 400, height: 216, right: 400, bottom: 216, x: 0, y: 0, toJSON: () => ({}) } as DOMRect);
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  window.addEventListener('pointermove', scrubMove); window.addEventListener('pointerup', scrubEnd);   // as App.tsx
  clearHistory(); setFileStore(new MemoryFileStore());
  allSongData().clear(); useApp.setState({ songs: [], activeSong: 0 });
  useApp.getState().addSong({ id: SONG, name: 'Race', dur: 30, bpm: 120, nEv: 0, source: '' });
  songDataFor(SONG).analysis = analysis(); setActiveSong(SONG); setBuffer(null);
  E.kfTracks = [{ id: 'dim', name: 'Dimmer', addr: '/dim', color: '#ff4d8f', smooth: false, keys: [[6, 0.2, 'linear'], [12, 0.62], [18, 0.4]] }];
  songDataFor(SONG).kfTracks = E.kfTracks; E.paramGroups = []; songDataFor(SONG).paramGroups = E.paramGroups;
  E.lanes = [{ name: 'Low', color: '#f00' }] as typeof E.lanes;
  E.laneCfg = {};
  setNotes([{ id: 'n1', lane: 0, start: 20, dur: 8, label: 'a', velocity: 1, curve: 'flat' }]);   // beats 20–28 = 10 s – 14 s
  E.kfZoom = 1; E.kfOff = 0; E.kfScrollY = 0; E.kfSolo = null;
  kfUi.multi = new Set(); kfUi.keySel = null; kfUi.drag = null; kfUi.hover = null; kfUi.readout = null;
  useApp.setState({ ready: true, secIdx: 0, kfSnap: true, kfSel: 'dim', kfSrc: 'ENERGY', kfMenu: null, snSel: null, edMenu: null, kfDraw: false, selLane: 'ENERGY', midiLearn: null });
  usePrefs.setState((s) => ({ editorVisibility: { ...s.editorVisibility, keyframes: { ...s.editorVisibility.keyframes, tempo: false } }, rev: s.rev + 1 }));
  setKfPrefs({ kfFollow: false, timeFormat: 'beats' });
  useTransport.setState({ playing: false, dur: 30, loopA: null, loopB: null, loopOn: false });
});

afterEach(() => {
  stop?.(); stop = null; act(() => { pause(); scrubEnd(); });
  registerDrawer('analysis', null); registerDrawer('lyrics', null);
  if (root) act(() => { root!.unmount(); });
  root = undefined; host?.remove();
  window.removeEventListener('pointermove', scrubMove); window.removeEventListener('pointerup', scrubEnd);
  kfFollow(0, false); setKfPrefs({ kfFollow: false, timeFormat: 'beats' });
  vi.restoreAllMocks(); vi.unstubAllGlobals();
});

describe('KEYFRAMES: a neutral commit\'s frame draws the time layers where the playhead is when it runs', () => {
  beforeEach(() => mount(<div data-panel-key="keyframes"><KeyframesPanel /></div>, 0));

  it('S1: D while a scrub moves on before the frame, then D again back where it began: both layers end at 8', () => {
    fire(mini(), mouse('pointerdown', 80)); frame();                        // 8 s
    draw(true);
    fire(window, mouse('pointermove', 160)); frame();                       // 16 s before that frame
    fire(window, mouse('pointermove', 80)); frame();                        // back at 8: the scrub draws the spectrum alone
    draw(false); frame(); frame();
    expect(at).toEqual({ spectrum: 8, lyrics: 8 });                          // 0.24.0: 8 / 8 (the fix before this: lyrics 16)
    fire(window, mouse('pointerup', 80)); frame(); frame();
    expect(at).toEqual({ spectrum: 8, lyrics: 8 });
  });

  it('S2: D at 8 s, the scrub crosses a note and comes back to 8, D again: both layers end at 8', () => {
    fire(mini(), mouse('pointerdown', 80)); frame();
    draw(true); frame();
    fire(window, mouse('pointermove', 110)); frame();                       // 11 s: into n1, a note frame
    fire(window, mouse('pointermove', 90)); frame();                        // 9 s: out of it, another
    fire(window, mouse('pointermove', 80)); frame();                        // 8 s: the spectrum alone
    draw(false); frame(); frame();
    expect(at).toEqual({ spectrum: 8, lyrics: 8 });                          // 0.24.0: 8 / 8 (both 0.24.1 builds: lyrics 9)
    fire(window, mouse('pointerup', 80)); frame(); frame();
    expect(at).toEqual({ spectrum: 8, lyrics: 8 });
  });

  it('S4: D, then a paused seek before the frame: both layers end at the sought time', () => {
    draw(true);
    act(() => { seekTo(20); });
    frame(); frame();
    expect(at).toEqual({ spectrum: 20, lyrics: 20 });                        // 0.24.0: 20 / 20 (0.24.1: 0 / 0)
  });

  it('S5: D during a scrub, then a move before the frame: both layers end where the scrub ended', () => {
    fire(mini(), mouse('pointerdown', 80)); frame();
    act(() => { useApp.getState().setKfSrc('BASS'); }); frame();            // BAKE FROM: a frame at 8
    draw(true);
    fire(window, mouse('pointermove', 160)); frame();
    fire(window, mouse('pointerup', 160)); frame(); frame();
    expect(at).toEqual({ spectrum: 16, lyrics: 16 });                        // 0.24.0: 16 / 16 (0.24.1: lyrics 8)
  });
});

describe('PERFORM: the section the frame loop sets is a neutral commit too', () => {
  it('a scrub that jumps across a section edge and a note edge, then one move: both layers end where the scrub ended', () => {
    mount(<PerformPanel />, 11);                                             // in n1, section B
    expect(useApp.getState().secIdx).toBe(1);
    fire(mini(), mouse('pointerdown', 253)); frame();                       // 25.3 s: out of n1 (a note frame), into C (secIdx)
    fire(window, mouse('pointermove', 200)); frame();                       // 20 s
    fire(window, mouse('pointerup', 200)); frame(); frame();
    expect(now()).toBe(20);
    expect(at).toEqual({ spectrum: 20, lyrics: 20 });                        // 0.24.0: 20 / 20 (the fix before this: lyrics 25.3)
  });
});
