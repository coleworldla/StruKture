/**
 * TIMELINE hands its playhead to the frame loop by a ref callback made once. The inline `(el) => registerRef('ph_tl', el)`
 * it had was detached and re-attached on every commit, and each registerRef marked every canvas of the app dirty — so
 * each letter typed into a section's rename field repainted every panel (~2 s a frame with a 200k-key KEYFRAMES lane).
 * Now a commit asks for that frame itself — every one but those where only the rename draft changed while the paused
 * playhead stayed put — so what the frame gave the drawers that read the playhead time (the spectrum, the LYRICS word,
 * LIVE) is kept for every other cause.
 * Before: 1 full frame per letter typed. After: none. Every other cause: the one full frame it always gave.
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TimelinePanel } from './Timeline';
import { allSongData, setActiveSong, songDataFor } from '@/engine/state';
import type { Analysis } from '@/engine/analysis';
import { useApp } from '@/store/app';
import { now, pause, play, seekTo, setBuffer, useTransport } from '@/engine/clock';
import { markDirty, registerDrawer, startTick } from '@/engine/tick';
import { useSections } from '@/engine/sections';
import { setFileStore } from '@/persist/fs';
import { MemoryFileStore } from '@/persist/fsMemory';

/** every registerRef the app makes: its key, and the element (null = detached) */
const calls = vi.hoisted(() => ({ refs: [] as [string, HTMLElement | null][] }));
vi.mock('@/engine/tick', async (importOriginal) => {
  const m = await importOriginal<typeof import('@/engine/tick')>();
  return { ...m, registerRef: (key: Parameters<typeof m.registerRef>[0], el: HTMLElement | null) => { calls.refs.push([key, el]); m.registerRef(key, el); } };
});

let root: Root;
let host: HTMLDivElement;
let pending: FrameRequestCallback | null = null;
let stop: (() => void) | null = null;
let wallMs = 1000;
/** full frames: the probe drawer stands in for every other canvas (a 200k-key KEYFRAMES lane) */
let full = 0;
/** the times the ANALYSIS spectrum (a drawer that reads now()) last drew at */
let drawnAt: number[] = [];
function frame(ms = 16) { wallMs += ms; const cb = pending; pending = null; cb?.(wallMs); }
/** the frames a step gave: run it, then a frame */
async function framesOf(fn: () => unknown) { full = 0; await act(async () => { await fn(); }); frame(); const n = full; full = 0; return n; }
const secs = () => host.querySelectorAll('.tl-sec');
const input = () => host.querySelector('input.tl-secedit') as HTMLInputElement;
const type = (text: string) => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input(), text); input().dispatchEvent(new Event('input', { bubbles: true })); };
const key = (k: string) => input().dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true }));

beforeEach(async () => {
  wallMs = 1000;
  vi.spyOn(performance, 'now').mockImplementation(() => wallMs);
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { pending = cb; return 1; });
  vi.stubGlobal('cancelAnimationFrame', () => { pending = null; });
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  setFileStore(new MemoryFileStore());
  allSongData().clear(); useApp.setState({ songs: [], activeSong: 0, laneHidden: {} });
  useApp.getState().addSong({ id: 'tl-redraw', name: 'TL', dur: 30, bpm: 120, nEv: 0, source: '' });
  const c = new Float32Array(900).fill(0.5);
  songDataFor('tl-redraw').analysis = { dur: 30, sr: 44100, bpm: 120, beatDur: 0.5, totalBeats: 60, beats: Array.from({ length: 60 }, (_, i) => i / 2), downbeats: [0],
    C: { full: c, low: c, bass: c, mid: c, high: c, pitch: c, energy: c, brightness: c, vocal: c, density: c }, flux: c, wpk: c, pitchData: c,
    events: { KICK: [], SNARE: [], HAT: [] }, allEvents: [],
    sections: [{ start: 0, end: 15, name: 'A', e: 0.5, color: '#ff8a3d' }, { start: 15, end: 30, name: 'B', e: 0.5, color: '#5b9bd5' }], bassNotes: [] } as Analysis;
  setActiveSong('tl-redraw'); setBuffer(null);
  useApp.setState({ ready: true }); useTransport.setState({ playing: false, dur: 30 }); seekTo(0);
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
  calls.refs = [];
  await act(async () => root.render(<TimelinePanel />));
  registerDrawer('kf', () => { full++; });
  registerDrawer('analysis', () => { drawnAt.push(now()); });
  stop = startTick(); frame();                                             // the first frame runs dirty: everything draws
  full = 0; drawnAt = [];
});

afterEach(async () => {
  stop?.(); stop = null; pause();
  registerDrawer('kf', null); registerDrawer('analysis', null);
  await act(async () => root.unmount());
  host.remove(); vi.unstubAllGlobals(); vi.restoreAllMocks();
});

describe('typing a section name repaints no canvas', () => {
  it('each letter typed: no registerRef, no full frame; Enter renames and gives its frame', async () => {
    expect(await framesOf(() => secs()[1].dispatchEvent(new MouseEvent('dblclick', { bubbles: true })))).toBe(1);   // the field opens: as before
    calls.refs = [];
    for (const s of ['V', 'VE', 'VER', 'VERS', 'VERSE']) expect(await framesOf(() => type(s))).toBe(0);              // before: 1 each
    expect(input().value).toBe('VERSE');
    expect(calls.refs).toEqual([]);                                                                                   // before: 10 (null, el per letter)
    expect(await framesOf(() => key('Enter'))).toBe(1);
    expect(secs()[1].textContent).toBe('VERSE');
  });

  it('a letter typed after a paused seek still gives the frame (the spectrum, LYRICS and LIVE at the new time) — once', async () => {
    await framesOf(() => secs()[1].dispatchEvent(new MouseEvent('dblclick', { bubbles: true })));
    seekTo(7);                                                             // seekTo marks nothing dirty
    frame();
    expect(await framesOf(() => type('X'))).toBe(1);                       // as before: the playhead moved since the last commit
    expect(await framesOf(() => type('XY'))).toBe(0);                      // it has not moved since
  });

  it('a paused playhead that went elsewhere, was drawn there and came back to the same time still gives the letter its frame', async () => {
    await framesOf(() => secs()[1].dispatchEvent(new MouseEvent('dblclick', { bubbles: true })));   // the field opens at t = 0
    expect(await framesOf(() => type('A'))).toBe(0);
    await act(async () => play());                                         // the MCP gateway: transport play …
    frame(); frame(1000);
    await act(async () => pause());                                        // … pause (Transport's frame draws everything at T) …
    frame();
    const paused = drawnAt.at(-1)!;
    expect(paused).toBeGreaterThan(0);
    seekTo(0);                                                             // … seek t=0: silent, only posRev moves
    expect(await framesOf(() => type('AB'))).toBe(1);                      // the commit before saw t = 0 too — it is not where the drawers are
    expect(drawnAt.at(-1)).toBe(0);                                        // the spectrum redrawn at the playhead, not left at the paused time
    expect(await framesOf(() => type('ABC'))).toBe(0);                     // nothing moved since
  });

  it('seek elsewhere, an unrelated frame, seek back: the next letter still gives its frame', async () => {
    await framesOf(() => secs()[1].dispatchEvent(new MouseEvent('dblclick', { bubbles: true })));
    expect(await framesOf(() => type('A'))).toBe(0);
    seekTo(7);
    expect(await framesOf(() => markDirty())).toBe(1);                     // some other panel's frame draws the spectrum at 7 (no TIMELINE commit)
    expect(drawnAt.at(-1)).toBe(7);
    seekTo(0);
    expect(await framesOf(() => type('AB'))).toBe(1);
    expect(drawnAt.at(-1)).toBe(0);
  });

  it('typing while playing gives no full frame (the timed drawers draw every playing frame anyway)', async () => {
    await framesOf(() => secs()[1].dispatchEvent(new MouseEvent('dblclick', { bubbles: true })));
    await act(async () => play());
    frame();
    full = 0;
    for (const s of ['P', 'PL']) {
      drawnAt = [];
      await act(async () => type(s)); frame(250);
      expect(drawnAt).toEqual([now()]);                                    // the spectrum drew this frame, at the playing time
    }
    expect(full).toBe(0);                                                  // before: 2
    await act(async () => pause());
  });
});

describe('every other commit still gives the full frame it always did', () => {
  it('lane show / hide, an analysis rev, a sections rev, a parent render, rename open / Escape: one full frame each', async () => {
    calls.refs = [];
    expect(await framesOf(() => useApp.getState().toggleLane('KICK'))).toBe(1);
    expect(await framesOf(() => useApp.getState().toggleLane('KICK'))).toBe(1);
    expect(await framesOf(() => useApp.getState().bumpAnalysis())).toBe(1);
    expect(await framesOf(() => useSections.setState((s) => ({ rev: s.rev + 1 })))).toBe(1);   // (bumpSections marks it too)
    expect(await framesOf(() => root.render(<TimelinePanel />))).toBe(1);  // a parent's render (the workspace)
    expect(await framesOf(() => secs()[0].dispatchEvent(new MouseEvent('dblclick', { bubbles: true })))).toBe(1);
    expect(await framesOf(() => key('Escape'))).toBe(1);
    expect(input()).toBeNull();
    expect(calls.refs).toEqual([]);                                        // before: two per commit
  });

  it('a commit that changes nothing still gives a frame; a frame without a commit gives none', async () => {
    expect(await framesOf(() => root.render(<TimelinePanel />))).toBe(1);
    expect(await framesOf(() => {})).toBe(0);
  });
});

describe('the playhead ref still registers and unregisters', () => {
  it('mount hands over the playhead element, unmount takes it back, a remount hands over the new one', async () => {
    const ph = host.querySelector('.tl-canvas .playhead') as HTMLElement;
    expect(ph).not.toBeNull();
    frame();
    expect(ph.style.display).toBe('block');                                // the frame loop moves it: it is registered
    calls.refs = [];
    full = 0;
    await act(async () => root.unmount());
    expect(calls.refs).toEqual([['ph_tl', null]]);
    frame();
    expect(full).toBe(1);                                                  // unmount still marks the frame, as it did
    root = createRoot(host);
    calls.refs = [];
    await act(async () => root.render(<TimelinePanel />));
    const ph2 = host.querySelector('.tl-canvas .playhead') as HTMLElement;
    expect(ph2).not.toBe(ph);
    expect(calls.refs).toEqual([['ph_tl', ph2]]);
    ph2.style.display = '';
    frame();
    expect(ph2.style.display).toBe('block');
  });
});
