/**
 * Settings › LOOK › Waveform colour scheme repaints the WAVEFORM (0.24.1 regression R1).
 *
 * The scheme is read at draw time (the 'wf' drawer → drawWf → currentWavePaint() → useSettings.getState().set.scheme) and nothing
 * that gives a frame subscribes to it: useSettings.update only calls markProjectDirty. In 0.24.0 the frame came, by
 * accident, from the top bar: its inline `(el) => registerRef('top_bpm', el)` was detached and attached again on every
 * commit, every registerRef marks every canvas dirty, and the top bar re-renders when the project's unsaved flag flips.
 * So on a SAVED project the pick drew Ice on the next frame (the • appearing); on an UNSAVED project the pick flipped
 * nothing and Ice came only with the autosave's frame, AUTOSAVE_MS later (the • going away); and with Autosave switched
 * off it never came — switching it off in MODELS & PROJECT is a settings edit of its own, so on a saved project its •
 * gave a frame drawn with the old scheme (Mono), and the pick after it, on a project already unsaved, gave none (a
 * project saved with Autosave already off behaves like the saved case: Ice at once). 0.24.1 made the top bar's ref stable
 * and counts the unsaved flag as neutral (shell/TopBar.tsx), so none of those frames comes: Mono stays in every case.
 *
 * What the WAVEFORM shows is read off its canvas: a recording 2D context keeps the body colours of every paint (a paint
 * starts at the clearRect cv() makes), and each scheme's body colour is calibrated by drawing it once with the real drawWf.
 * Which frame repaints it (a full one, a targeted one, a draw in the commit) is the fix's business; only what the canvas
 * ends up showing is asserted — never that some frame did not happen.
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TopBar } from '@/shell/TopBar';
import { Workspace } from '@/dock/Workspace';
import { SettingsOverlay } from './SettingsOverlay';
import { defaultSettings, useSettings } from './settings';
import { useApp } from '@/store/app';
import { allSongData, setActiveSong, songDataFor } from '@/engine/state';
import type { Analysis } from '@/engine/analysis';
import { startTick } from '@/engine/tick';
import { drawWf } from '@/engine/draw';
import { pause, seekTo, setBuffer, useTransport } from '@/engine/clock';
import { AUTOSAVE_MS } from '@/engine/project';
import { useProject } from '@/engine/projectStore';
import { waveformSchemes } from '@/theme/tokens';
import { setFileStore } from '@/persist/fs';
import { MemoryFileStore } from '@/persist/fsMemory';

function analysis(): Analysis {
  const c = new Float32Array(900).fill(0.5);
  return { dur: 30, sr: 44100, bpm: 120, beatDur: 0.5, totalBeats: 60, beats: Array.from({ length: 60 }, (_, i) => i / 2), downbeats: [0],
    C: { full: c, low: c, bass: c, mid: c, high: c, pitch: c, energy: c, brightness: c, vocal: c, density: c }, flux: c, wpk: c, pitchData: c,
    events: { KICK: [], SNARE: [], HAT: [] }, allEvents: [], sections: [{ start: 0, end: 30, name: 'Song', e: 0.5, color: '#ffffff' }], bassNotes: [] } as Analysis;
}
/** 30 s at 1 kHz: a square wave, so every pixel column has a body (the bands are flat: one body colour per scheme) */
const samples = Float32Array.from({ length: 30000 }, (_, i) => (i % 2 ? 0.5 : -0.5));
const buffer = { sampleRate: 1000, length: samples.length, duration: 30, numberOfChannels: 1, getChannelData: () => samples } as unknown as AudioBuffer;

/** every canvas's paints: the `rgb(…)` body colours each one set, a paint per full clear */
const paints = new WeakMap<HTMLCanvasElement, string[][]>();
const ctxs = new WeakMap<HTMLCanvasElement, CanvasRenderingContext2D>();
function ctxFor(c: HTMLCanvasElement): CanvasRenderingContext2D {
  let x = ctxs.get(c);
  if (x) return x;
  const log: string[][] = []; paints.set(c, log);
  const props: Record<string | symbol, unknown> = {};
  x = new Proxy({}, {
    get: (_, k) => (k in props ? props[k] : k === 'canvas' ? c : k === 'measureText' ? () => ({ width: 10 }) : k === 'clearRect' ? () => { log.push([]); }
      : k === 'createLinearGradient' || k === 'createRadialGradient' ? () => ({ addColorStop() {} }) : () => undefined),
    set: (_, k, v) => { props[k] = v; if (k === 'fillStyle' && typeof v === 'string' && v.startsWith('rgb(')) log[log.length - 1]?.push(v); return true; },
  }) as CanvasRenderingContext2D;
  ctxs.set(c, x);
  return x;
}
/** body colour → scheme name, from the real drawWf */
const colourOf = new Map<string, string>();
/** the scheme the canvas's last paint shows ('(nothing)' before any paint, '(no waveform)' for a paint without a body) */
function shows(c: HTMLCanvasElement): string {
  const p = paints.get(c)?.at(-1);
  if (!p) return '(nothing)';
  const names = new Set(p.map((col) => colourOf.get(col) ?? col));
  return names.size === 0 ? '(no waveform)' : [...names].join(' + ');
}

let root: Root;
let host: HTMLDivElement;
let pending: FrameRequestCallback | null = null;
let stop: (() => void) | null = null;
let wallMs = 1000;
function frame(ms = 16) { wallMs += ms; const cb = pending; pending = null; cb?.(wallMs); }
const wf = () => host.querySelector<HTMLCanvasElement>('.wf-body canvas')!;
/** the WAVEFORM as the screen shows it now */
const waveform = () => shows(wf());
/** one interaction: its commit, then the next frame */
async function step(fn: () => unknown) { await act(async () => { await fn(); }); frame(); }
function rowOf(label: string): HTMLElement {
  const row = [...host.querySelectorAll<HTMLElement>('.st-row')].find((r) => r.querySelector('.lbl')?.textContent === label);
  if (!row) throw new Error(`no settings row "${label}"`);
  return row;
}
const tab = (name: string) => step(() => [...host.querySelectorAll<HTMLElement>('.st-tab')].find((t) => t.textContent === name)!.click());
/** Settings › LOOK › Waveform colour scheme, picked with the overlay's own <select> */
const pick = (scheme: string) => step(() => {
  const sel = rowOf('Waveform colour scheme').querySelector('select')!;
  sel.value = scheme;
  sel.dispatchEvent(new Event('change', { bubbles: true }));
});
const wait = async (ms: number) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms); }); frame(); };

async function mount(dirty: boolean) {
  useProject.setState({ started: true, name: 'show', path: '/show/show.struk', dirty, loading: false });
  await act(async () => root.render(<><TopBar /><Workspace /><SettingsOverlay /></>));
  stop = startTick(); frame();
  expect(waveform()).toBe('Mono');                                           // the old scheme, before any pick
}

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  wallMs = 1000;
  vi.spyOn(performance, 'now').mockImplementation(() => wallMs);
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { pending = cb; return 1; });
  vi.stubGlobal('cancelAnimationFrame', () => { pending = null; });
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.spyOn(HTMLCanvasElement.prototype, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, width: 120, height: 100, right: 120, bottom: 100, x: 0, y: 0, toJSON: () => ({}) } as DOMRect);
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) { return ctxFor(this); } as never);
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  setFileStore(new MemoryFileStore());
  allSongData().clear(); useApp.setState({ songs: [], activeSong: 0 });
  useApp.getState().addSong({ id: 'scheme-redraw', name: 'Scheme', dur: 30, bpm: 120, nEv: 0, source: '' });
  songDataFor('scheme-redraw').analysis = analysis(); songDataFor('scheme-redraw').buffer = buffer;
  setActiveSong('scheme-redraw'); setBuffer(null);
  useApp.setState({ ready: true, secIdx: 0, addMenu: false, drawer: false, dropHint: null, settingsOpen: true, stTab: 'look', wfZoom: 1, wfFollow: false,
    dock: { layout: { t: 'p', p: 'waveform' }, floats: {}, maxPanel: null, zTop: 50 } as never });
  useTransport.setState({ playing: false, dur: 30, loopA: null, loopB: null }); seekTo(0);
  // calibration: the body colour the real drawWf paints for each scheme
  const cal = document.createElement('canvas');
  for (const name of Object.keys(waveformSchemes)) {
    useSettings.setState((s) => ({ set: { ...s.set, scheme: name } }));
    drawWf(cal, buffer, 1);
    for (const col of paints.get(cal)!.at(-1)!) colourOf.set(col, name);
  }
  expect(new Set(colourOf.values()).size).toBe(Object.keys(waveformSchemes).length);   // one colour each, all told apart
  useSettings.getState().replace({ ...defaultSettings(), scheme: 'Mono' });            // the project's scheme (no unsaved mark)
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
});

afterEach(async () => {
  stop?.(); stop = null; pause();
  await act(async () => root.unmount());
  host.remove(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks();
  useSettings.getState().replace(defaultSettings()); useApp.setState({ settingsOpen: false });
});

describe('Settings › LOOK › Waveform colour scheme repaints the WAVEFORM', () => {
  it('before the pick the WAVEFORM shows the project\'s scheme (sanity: the canvas is read, Mono is drawn)', async () => {
    await mount(false);
    expect(waveform()).toBe('Mono');
    expect(rowOf('Waveform colour scheme').querySelector('select')!.value).toBe('Mono');
    await wait(AUTOSAVE_MS + 100);
    expect(waveform()).toBe('Mono');
  });

  it('a saved project: the next frame after the pick shows Ice', async () => {
    await mount(false);
    await pick('Ice');
    expect(useSettings.getState().set.scheme).toBe('Ice');
    expect(useProject.getState().dirty).toBe(true);                         // (the pick is an unsaved edit)
    expect(waveform()).toBe('Ice');                                          // 0.24.0: Ice (the • appearing re-rendered the top bar)
    await wait(AUTOSAVE_MS + 100);
    expect(useProject.getState().dirty).toBe(false);                         // (autosaved)
    expect(waveform()).toBe('Ice');
  });

  it('an unsaved project: the WAVEFORM shows Ice once the autosave has run, at the latest (as 0.24.0 did)', async () => {
    await mount(true);
    await pick('Ice');
    await wait(AUTOSAVE_MS + 100);
    expect(useProject.getState().dirty).toBe(false);                         // (autosaved)
    expect(waveform()).toBe('Ice');                                          // 0.24.0: Ice (the • going away re-rendered the top bar)
  });

  it('a project saved with Autosave already off: the next frame after the pick shows Ice (as 0.24.0 did)', async () => {
    useSettings.getState().replace({ ...useSettings.getState().set, autosave: false });
    await mount(false);
    await pick('Ice');
    expect(waveform()).toBe('Ice');                                          // 0.24.0: Ice (the pick's own • — Autosave off is not the cause)
  });

  // STRICTER THAN 0.24.0: it drew Ice only ~2 s later, on the autosave's frame (the pick on an unsaved project flips nothing).
  it('an unsaved project: the next frame after the pick already shows Ice (stricter than 0.24.0)', async () => {
    await mount(true);
    await pick('Ice');
    expect(waveform()).toBe('Ice');                                          // 0.24.0: Mono until the autosave
    await pick('Heat');                                                      // browsing on through the schemes
    expect(waveform()).toBe('Heat');                                         // 0.24.0: Mono until the autosave
  });

  // STRICTER THAN 0.24.0: it never drew Ice. Switching Autosave off is a settings edit of its own: on the saved project it
  // marks the project unsaved, and that • re-rendered the top bar — a frame drawn with the old scheme, Mono. The pick that
  // follows, on a project already unsaved, flipped nothing, and no autosave comes to clear the •: Mono stayed.
  it('Autosave switched off in MODELS & PROJECT, then a pick in LOOK: the next frame shows Ice (stricter than 0.24.0)', async () => {
    await mount(false);
    await tab('MODELS & PROJECT');
    await step(() => rowOf('Autosave').querySelector<HTMLElement>('.toggle')!.click());
    expect(useSettings.getState().set.autosave).toBe(false);
    expect(useProject.getState().dirty).toBe(true);
    expect(waveform()).toBe('Mono');
    await tab('LOOK');
    await pick('Ice');
    expect(waveform()).toBe('Ice');                                          // 0.24.0: Mono (the toggle's frame was the last)
    await wait(AUTOSAVE_MS + 100);
    expect(useProject.getState().dirty).toBe(true);                          // (nothing saved it)
    expect(waveform()).toBe('Ice');
  });
});
