/**
 * A paused KEYFRAMES or CURVE LAB commit whose only change is something no drawer reads (DRAW's ✎ pencil, the BAKE FROM
 * source, the GROUP AS ticks; the ☆ menu opened) must still leave the time-driven layers (the spectrum 'analysis', the
 * LYRICS word 'lyrics') drawn at the paused playhead. 0.24.0 got that for free: every commit of either panel handed its
 * inline ref callbacks over again, and every registerRef marked every canvas dirty — a full frame at the paused time.
 * 0.24.1 skips that frame when now() equals the time the last FULL frame drew at (kfFullAt / clFullAt, stamped by the
 * 'kf_at' / 'cl_at' drawers) — but partial frames draw those layers at other times without touching the stamp:
 *  - a paused scrub (the tick's isScrubbing branch draws 'analysis' at every scrubbed time),
 *  - the BPM / BEAT GRID editor opening or closing (Transport's markTimeDirty: a NOTE_FRAME at the paused time),
 *  - the sounding notes changing on a paused seek (NOTE_FRAME, where 0.24.0 drew a full frame).
 * So after any of them, a Stop back to where the last full frame stood (0) and then one of those commits leaves the
 * spectrum and LYRICS showing the scrubbed / sought time: the commit sees now() === the stamp and skips. 0.24.0 redrew
 * them at 0. Only the END state is asserted (what each probe last drew), never whether some frame ran: a fix may give a
 * full frame or a cheaper partial one, as long as the time layers end at the playhead. The intermediate state (the
 * layers drawn at the scrubbed / sought time before the Stop) is the same in 0.24.0 and 0.24.1, and is checked so the
 * repro cannot pass vacuously.
 */
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { KeyframesPanel } from './Keyframes';
import { CurveLabPanel } from './CurveLab';
import { Transport } from '@/shell/Transport';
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
import { now, pause, resetPosition, scrubEnd, scrubMove, seekTo, setBuffer, useTransport } from '@/engine/clock';
import { closeTempoEditor } from '@/engine/tempo';
import { kfUi } from '@/engine/drawKf';
import { useCurvePresets, type CurvePreset } from '@/engine/curves';

const SONG = 'kf-cl-stale-time';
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
/** the playhead time each time-driven probe last drew at */
let at = { spectrum: NaN, lyrics: NaN };
function frame(ms = 16) { wallMs += ms; const cb = pending; pending = null; act(() => { cb?.(wallMs); }); }
function fire(el: Element | Window, ev: Event) { act(() => { el.dispatchEvent(ev); }); }
const mouse = (type: string, x = 0) => new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: 5, button: 0 });
const byText = (sel: string, text: string) => [...document.querySelectorAll(sel)].find((el) => el.textContent?.includes(text))!;
function mount(panel: ReactNode) {
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host);
  act(() => { root!.render(<><Transport />{panel}</>); });
  act(() => { refreshKeyframes(); });
  registerDrawer('analysis', () => { at.spectrum = now(); });
  registerDrawer('lyrics', () => { at.lyrics = now(); });
  stop = startTick();
  frame(); frame();
  expect(at).toEqual({ spectrum: 0, lyrics: 0 });                          // paused at 0, a full frame there
}

/** Three ways the time layers get drawn at another time by a frame that is not a full one (in 0.24.1); each leaves them
 *  at `shown` (the same in 0.24.0, where some of these frames were full ones). */
const paths: [string, number, () => void][] = [
  ['a paused scrub on the transport bar (to 7.5 s)', 7.5, () => {
    const mini = document.querySelector('.mini')!;
    vi.spyOn(mini, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, width: 300, height: 20, right: 300, bottom: 20, x: 0, y: 0, toJSON: () => ({}) } as DOMRect);
    fire(mini, mouse('pointerdown', 30)); frame();                          // 3 s
    fire(window, mouse('pointermove', 75)); frame(); frame();               // 7.5 s, drawn while scrubbing
    fire(window, mouse('pointerup', 75)); frame();
  }],
  ['the BPM / BEAT GRID editor opened, a seek to 22 s in it, Esc', 22, () => {
    fire(byText('button', 'BPM / BEAT GRID'), mouse('click')); frame();
    expect(document.querySelector('.tempo-editor')).not.toBeNull();
    act(() => { seekTo(22); }); frame();
    fire(document.querySelector('.tempo-editor')!, new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); frame();
    expect(document.querySelector('.tempo-editor')).toBeNull();
  }],
  ['a paused seek into a signal note (11 s) and out of it (22 s)', 22, () => {
    act(() => { seekTo(11); }); frame();
    expect(E.active.has('n1')).toBe(true);
    act(() => { seekTo(22); }); frame();
    expect(E.active.size).toBe(0);
  }],
];
/** Stop (the native transport.stop): back to 0, where the last full frame drew */
function stopTransport() { act(() => { pause(); resetPosition(); }); frame(); expect(now()).toBe(0); }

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
  useApp.getState().addSong({ id: SONG, name: 'Stale', dur: 30, bpm: 120, nEv: 0, source: '' });
  songDataFor(SONG).analysis = analysis(); setActiveSong(SONG); setBuffer(null);
  E.kfTracks = [
    { id: 'dim', name: 'Dimmer', addr: '/dim', color: '#ff4d8f', smooth: false, keys: [[6, 0.2, 'linear'], [12, 0.62], [18, 0.4], [24, 0.6]] },
    { id: 'hue', name: 'Hue', addr: '', color: '#7dd8ff', smooth: true, keys: [[2, 0.5]] },
  ];
  songDataFor(SONG).kfTracks = E.kfTracks; E.paramGroups = []; songDataFor(SONG).paramGroups = E.paramGroups;
  E.lanes = [{ name: 'Low', color: '#f00' }] as typeof E.lanes;
  E.laneCfg = {};
  setNotes([{ id: 'n1', lane: 0, start: 20, dur: 8, label: 'a', velocity: 1, curve: 'flat' }]);   // beats 20–28 = 10 s – 14 s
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
  stop?.(); stop = null; act(() => { pause(); scrubEnd(); closeTempoEditor(); });
  registerDrawer('analysis', null); registerDrawer('lyrics', null);
  if (root) act(() => { root!.unmount(); });
  root = undefined; host?.remove();
  window.removeEventListener('pointermove', scrubMove); window.removeEventListener('pointerup', scrubEnd);
  kfFollow(0, false); setKfPrefs({ kfFollow: false, timeFormat: 'beats' });
  vi.restoreAllMocks(); vi.unstubAllGlobals();
});

describe('KEYFRAMES: a paused commit of what no drawer reads, after the time layers were drawn elsewhere, redraws them at the playhead', () => {
  beforeEach(() => mount(<div data-panel-key="keyframes"><KeyframesPanel /></div>));

  const commits: [string, () => void][] = [
    ['✎ DRAW on (D)', () => {
      fire(byText('.kf-snap', '✎ DRAW'), mouse('click'));
      expect(useApp.getState().kfDraw).toBe(true);
    }],
    ['a BAKE FROM pick', () => {
      const sel = document.querySelector<HTMLSelectElement>('.kf-bake select')!;
      act(() => { Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!.call(sel, 'BASS'); sel.dispatchEvent(new Event('change', { bubbles: true })); });
      expect(useApp.getState().kfSrc).toBe('BASS');
    }],
    ['a GROUP AS tick', () => {
      fire(document.querySelector('.kf-pick')!, mouse('click'));
      expect(document.querySelector('.kf-pick.on')).not.toBeNull();
    }],
  ];
  for (const [path, shown, go] of paths) {
    for (const [what, commit] of commits) {
      it(`${path}, Stop, then ${what}: the spectrum and the LYRICS word end at 0`, () => {
        go();
        expect(at.spectrum).toBe(shown);                                    // (0.24.0 and 0.24.1 alike)
        stopTransport();
        commit();
        frame(); frame();
        expect(at).toEqual({ spectrum: 0, lyrics: 0 });                     // 0.24.0: 0 / 0 — 0.24.1: left at the scrubbed / sought time
      });
    }
  }
});

describe('CURVE LAB: the ☆ menu opened while paused, after the time layers were drawn elsewhere, redraws them at the playhead', () => {
  const MINE: CurvePreset = { name: 'Mine', kind: 'lane', easing: 'easeInQuad', bez: null, manual: null };
  beforeEach(() => {
    useCurvePresets.getState().setProject([MINE]);
    mount(<div data-panel-key="curves"><CurveLabPanel /></div>);
  });

  for (const [path, shown, go] of paths) {
    it(`${path}, Stop, then the ☆ menu opened: the spectrum and the LYRICS word end at 0`, () => {
      go();
      expect(at.spectrum).toBe(shown);
      stopTransport();
      fire(byText('.cl-tile', '☆ Mine'), mouse('contextmenu', 10));
      expect(document.querySelector('.cl-starmenu')).not.toBeNull();
      frame(); frame();
      expect(at).toEqual({ spectrum: 0, lyrics: 0 });                       // 0.24.0: 0 / 0 — 0.24.1: left at the scrubbed / sought time
      fire(document.querySelector('.cl-starscrim')!, mouse('click'));
    });
  }
});
