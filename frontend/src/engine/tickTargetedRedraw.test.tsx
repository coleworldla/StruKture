/**
 * The frame loop repaints only what changed. Every registered drawer runs on a dirty frame, and with a 200k-key
 * KEYFRAMES lane on screen that frame costs ~2 s — so two things that used to mark the whole app dirty no longer do:
 *  - the transport bar hands its readouts over with ref callbacks made once, and reads only the BPM editor's open /
 *    song / request from useTempo: opening or closing the editor re-renders the bar without a registerRef (an inline
 *    `(el) => registerRef(…)` is detached and re-attached on every render, and each call marked every canvas dirty),
 *    and refreshTempo does not re-render it at all;
 *  - the playhead moving into or out of a signal note (a seek, or playback) redraws SIGNAL NOTES alone, the one
 *    drawer that reads E.active, plus the drawers that paint the playhead time or animate per call (the spectrum, the
 *    LYRICS live word, the LIVE bars' decay), which a paused seek across a note used to refresh as a side effect; a frame
 *    that is dirty anyway draws them once with the rest, before the redrawSoon layers.
 * Before: 3 full redraws per open / refresh / close cycle, 1 per note crossing. After: none.
 */
import { act, Profiler } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Transport } from '@/shell/Transport';
import { E, allSongData, setActiveSong, setNotes, songDataFor } from './state';
import { useApp } from '@/store/app';
import { now, pause, play, seekTo, setBuffer, useTransport } from './clock';
import { closeTempoEditor, openTempoEditor, refreshTempo } from './tempo';
import { markDirty, redrawSoon, registerDrawer, startTick } from './tick';
import { liveRunning } from './live';
import { setFileStore } from '@/persist/fs';
import { MemoryFileStore } from '@/persist/fsMemory';
import type { Analysis } from './analysis';

/** every registerRef the app makes, by key */
const calls = vi.hoisted(() => ({ refs: [] as string[] }));
vi.mock('./tick', async (importOriginal) => {
  const m = await importOriginal<typeof import('./tick')>();
  return { ...m, registerRef: (key: Parameters<typeof m.registerRef>[0], el: HTMLElement | null) => { calls.refs.push(key); m.registerRef(key, el); } };
});

function analysis(): Analysis {
  const c = new Float32Array(900).fill(0.5);
  return { dur: 30, sr: 44100, bpm: 120, beatDur: 0.5, totalBeats: 60, beats: Array.from({ length: 60 }, (_, i) => i / 2), downbeats: [0],
    C: { full: c, low: c, bass: c, mid: c, high: c, pitch: c, energy: c, brightness: c, vocal: c, density: c }, flux: c, wpk: c, pitchData: c,
    events: { KICK: [], SNARE: [], HAT: [] }, allEvents: [], sections: [{ start: 0, end: 30, name: 'Song', e: 0.5, color: '#fff' }], bassNotes: [] } as Analysis;
}

let root: Root;
let host: HTMLDivElement;
let pending: FrameRequestCallback | null = null;
let stop: (() => void) | null = null;
let wallMs = 1000;
/** the order drawers and layers ran in */
let ran: string[] = [];
let renders = 0;
const count = (k: string) => ran.filter((r) => r === k).length;
function frame(ms = 16) { wallMs += ms; const cb = pending; pending = null; cb?.(wallMs); }

beforeEach(async () => {
  wallMs = 1000;
  vi.spyOn(performance, 'now').mockImplementation(() => wallMs);
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { pending = cb; return 1; });
  vi.stubGlobal('cancelAnimationFrame', () => { pending = null; });
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  setFileStore(new MemoryFileStore());
  allSongData().clear(); useApp.setState({ songs: [], activeSong: 0 });
  useApp.getState().addSong({ id: 'tick-targeted', name: 'Targeted', dur: 30, bpm: 120, nEv: 0, source: '' });
  songDataFor('tick-targeted').analysis = analysis(); setActiveSong('tick-targeted'); setBuffer(null);
  useApp.setState({ ready: true }); useTransport.setState({ playing: false, dur: 30, loopA: null, loopB: null }); seekTo(0);
  setNotes([{ id: 'n1', lane: 0, start: 20, dur: 8, label: '', velocity: 1, curve: 'flat' }]);   // beats 20–28 = 10 s – 14 s
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
  renders = 0;
  await act(async () => root.render(<Profiler id="transport" onRender={() => { renders++; }}><Transport /></Profiler>));
  ran = [];
  registerDrawer('kf', () => { ran.push('kf'); });         // stands in for every other canvas (a 200k-key KEYFRAMES lane)
  registerDrawer('notes', () => { ran.push('notes'); });
  stop = startTick();                                      // the first frame runs at once: dirty, everything draws
  frame();
  ran = []; calls.refs = []; renders = 0;
});

afterEach(async () => {
  stop?.(); stop = null; pause();
  registerDrawer('kf', null); registerDrawer('notes', null);
  closeTempoEditor();
  await act(async () => root.unmount());
  host.remove(); vi.unstubAllGlobals(); vi.restoreAllMocks();
});

describe('the transport bar and the BPM editor repaint no canvas', () => {
  it('opening, refreshing and closing the BPM editor: no registerRef, no drawer runs', async () => {
    await act(async () => openTempoEditor());
    expect(document.querySelector('.tempo-editor')).not.toBeNull();             // the bar re-rendered to mount the editor…
    expect(renders).toBeGreaterThanOrEqual(1);
    frame();
    await act(async () => refreshTempo());
    frame();
    await act(async () => closeTempoEditor());
    expect(document.querySelector('.tempo-editor')).toBeNull();
    frame();
    expect(calls.refs).toEqual([]);                                          // …but no readout was handed over again
    expect(count('kf')).toBe(0);                                             // before: kf × 3 (every canvas, three frames)
    expect(ran).toEqual(['notes', 'notes']);                                 // only the time-driven layers, on open and on close
  });

  it('opening the BPM editor after a paused seek still draws the spectrum at the new time, and no other canvas', async () => {
    const drawnAt: number[] = [];
    registerDrawer('analysis', () => { drawnAt.push(now()); });
    try {
      frame(); drawnAt.length = 0; ran = [];                                 // (registering a drawer draws everything once)
      seekTo(7); frame();
      expect(drawnAt).toEqual([]);                                           // a paused seek marks nothing dirty
      await act(async () => openTempoEditor(7));
      frame();
      expect(drawnAt).toEqual([7]);                                          // as the full frame drew it before
      expect(count('kf')).toBe(0);
    } finally { registerDrawer('analysis', null); }
  });

  it('refreshTempo does not re-render the bar (it read the whole store: rev too)', async () => {
    await act(async () => refreshTempo());
    await act(async () => refreshTempo());
    expect(renders).toBe(0);                                                 // before: 2
  });

  it('the bar re-rendered for its own reasons (the rate) hands over no readout, and still gives the frame it always did', async () => {
    await act(async () => useTransport.setState({ rateV: 90 }));
    expect(renders).toBe(1);
    frame();
    expect(calls.refs).toEqual([]);
    expect(ran).toEqual(['kf', 'notes']);                                    // as before: the paused spectrum, LYRICS and LIVE draw at the new state
    await act(async () => useTransport.setState({ rateV: 100 }));
  });

  it('a pause still draws everything once at the paused time', async () => {
    await act(async () => useTransport.setState({ playing: true }));
    frame(); ran.length = 0;
    await act(async () => useTransport.setState({ playing: false }));
    frame();
    expect(ran).toEqual(['kf', 'notes']);
    frame();
    expect(ran).toEqual(['kf', 'notes']);                                    // once, not every frame
  });

  it('a readout that really mounts is still handed over (SMPTE shown / hidden) and still dirties the frame', async () => {
    const { useSettings } = await import('@/settings/settings');
    const was = useSettings.getState().set.showSmpte;
    await act(async () => useSettings.setState((s) => ({ set: { ...s.set, showSmpte: !was } })));
    expect(calls.refs).toEqual(['smpte']);
    frame();
    expect(ran).toEqual(['kf', 'notes']);
    await act(async () => useSettings.setState((s) => ({ set: { ...s.set, showSmpte: was } })));
  });
});

describe('the sounding notes repaint SIGNAL NOTES alone', () => {
  it('a seek into a note and out of it: the notes drawer runs once each time, nothing else', () => {
    seekTo(11);                                                              // beat 22: inside n1
    frame();
    expect(E.active.has('n1')).toBe(true);
    expect(ran).toEqual(['notes']);                                          // before: ['kf', 'notes']
    frame();
    expect(ran).toEqual(['notes']);                                          // no change, no redraw
    seekTo(5);
    frame();
    expect(E.active.size).toBe(0);
    expect(ran).toEqual(['notes', 'notes']);
  });

  it('playback crossing a note: one notes redraw at each edge, no other canvas', async () => {
    seekTo(9.5);
    await act(async () => play());
    frame(0); ran.length = 0;                                                // (play's own full frame, as it always had)
    for (let k = 0; k < 20; k++) frame(250);                                 // 9.5 s → 14.5 s: in at 10 s, out at 14 s
    expect(count('notes')).toBe(2);
    expect(count('kf')).toBe(0);                                             // before: 2
  });

  it('a frame dirty anyway draws the notes once, with the rest, before the redrawSoon layers', () => {
    seekTo(11);
    markDirty();
    redrawSoon('layer', () => ran.push('layer'));
    frame();
    expect(ran).toEqual(['kf', 'notes', 'layer']);
  });

  it('a targeted notes frame still paints the redrawSoon layers after it', () => {
    seekTo(11);
    redrawSoon('layer', () => ran.push('layer'));
    frame();
    expect(ran).toEqual(['notes', 'layer']);
  });

  it('with SIGNAL NOTES closed a note crossing draws nothing', () => {
    registerDrawer('notes', null);
    frame(); ran = [];
    seekTo(11);
    frame();
    expect(E.active.has('n1')).toBe(true);
    expect(ran).toEqual([]);
  });
});

/** Every drawer key the app registers (Transport, Lyrics, Keyframes, SignalNotes, Waveform, Live, Analysis, Timeline,
 *  CurveLab, Stems, Midi). The first group reads the playhead time or steps an animation on every call; the second draws
 *  only what an edit changed — the same pixels on a frame whose only news is the sounding notes. */
const TIMED = ['notes', 'analysis', 'lyrics', 'live'];
const STATIC = ['mini', 'wf', 'tl', 'prev', 'editor', 'stems', 'midi'];

describe('a note crossing still refreshes what reads the playhead time (the reviewer\'s paused-seek case)', () => {
  beforeEach(() => {
    registerDrawer('kf', null); registerDrawer('notes', null);
    for (const k of ['mini', 'analysis', 'kf', 'lyrics', 'wf', 'notes', 'tl', 'live', 'prev', 'editor', 'stems', 'midi']) registerDrawer(k, () => { ran.push(k); });
    markDirty(); frame(); ran = [];
  });
  afterEach(() => { for (const k of [...TIMED, ...STATIC]) registerDrawer(k, null); });

  it('a paused seek into a note: SIGNAL NOTES, the spectrum, the LYRICS word and LIVE draw once each, in order', () => {
    expect(liveRunning()).toBe(false);
    seekTo(11);
    frame();
    expect(ran).toEqual(['analysis', 'lyrics', 'notes', 'live']);            // before: all twelve, KEYFRAMES among them
    frame();
    expect(ran).toEqual(['analysis', 'lyrics', 'notes', 'live']);            // nothing changed: nothing drawn
  });

  it('equivalence with the old frame: what it drew minus the drawers whose pixels did not change', () => {
    /** the old loop: a crossing marked the frame dirty, so every drawer ran in registration order */
    const oldFrame = (keys: string[]) => keys;
    const keys = ['mini', 'analysis', 'kf', 'lyrics', 'wf', 'notes', 'tl', 'live', 'prev', 'editor', 'stems', 'midi'];
    let seed = 7; const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
    let crossings = 0;
    for (let i = 0; i < 40; i++) {
      const was = E.active.size;
      seekTo(i % 2 ? 10 + rnd() * 4 : rnd() * 30);                         // every other seek lands inside n1
      ran = []; frame();
      if (E.active.size !== was) crossings++;
      if (E.active.size !== was) expect(ran).toEqual(oldFrame(keys).filter((k) => !STATIC.includes(k) && k !== 'kf'));
      else expect(ran).toEqual([]);
    }
    expect(crossings).toBeGreaterThan(20);
  });

  it('playing across a note: the timed drawers draw once on the crossing frame, and the waveform follow is left as a full frame left it', async () => {
    useApp.setState({ wfFollow: true });
    seekTo(9.9);
    await act(async () => play());
    frame(50); ran = [];
    const c0 = E.wfCenter;
    frame(150);                                                              // 10.0x s: into n1
    expect(E.active.has('n1')).toBe(true);
    expect(ran).toEqual(['analysis', 'lyrics', 'notes', 'live']);            // once each; no KEYFRAMES, no waveform
    expect(E.wfCenter).toBe(c0);                                             // a full frame never took the follow step either
    ran = []; frame(16);
    expect(ran).toEqual(['wf', 'analysis', 'lyrics']);                       // the ordinary playing frame
    await act(async () => pause());
  });
});
