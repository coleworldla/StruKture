/**
 * PERFORM, REALTIME and ROUTING hand their readouts to the frame loop with ref callbacks made once (refFor), and ask for
 * the full frame an inline `(el) => registerRef(…)` used to give each commit themselves (useCommitFrame) — every commit
 * but three frequent ones whose state no drawer reads:
 *  - PERFORM: the playhead crossing into the next section while playing (secIdx, set by the frame loop — NOW / NEXT / the
 *    CUE QUEUE are DOM; the spectrum and LYRICS draw every playing frame anyway). A paused seek across a section keeps it.
 *  - REALTIME: a per-lane gain typed or stepped (it scales the OSC out; no drawer reads useRealtime).
 *  - ROUTING: the source picker opening or closing (srcPick: the row's border and the overlay); from 0.42.0 also the GATE
 *    editor opening or closing (gateId) and an OVERRIDE's rev (the amber outline and the strip — the meter is the loop's).
 * Measured with a 3-section song (the "before" numbers are the HEAD panels on this same harness): 10 s of playback 2 → 0
 * full frames from PERFORM, 5 gain keystrokes 5 → 0, 3 picker open/close 6 → 0. Everything else keeps its frame, and so
 * does the first skip-candidate after the paused playhead moved (time or posRev: a seek away and back counts).
 */
import { act, Profiler, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PerformPanel, refFor } from './Perform';
import { RealtimePanel } from './Realtime';
import { RoutingPanel } from './Routing';
import { allSongData, setActiveSong, songDataFor } from '@/engine/state';
import { useApp } from '@/store/app';
import { now, pause, play, seekTo, setBuffer, useTransport } from '@/engine/clock';
import { markDirty, registerDrawer, startTick } from '@/engine/tick';
import { setFileStore } from '@/persist/fs';
import { MemoryFileStore } from '@/persist/fsMemory';
import { toggleBlackout } from '@/engine/perform';
import { bumpKeyframes } from '@/engine/keyframes';
import { RT_LANES, setRtGain, setRtSource, useRealtime } from '@/engine/realtime';
import { addMapping, mappings, removeMapping, setMappings, updateMapping } from '@/engine/routing';
import { bumpAnalyzers, registerAnalyzer, resetAnalyzers } from '@/engine/analyzers';
import { usePrefs } from '@/persist/prefs';
import { useSettings } from '@/settings/settings';
import type { Analysis } from '@/engine/analysis';
import { focusRoute, useViewFocus } from '@/engine/viewFocus';
import { bumpOverrides } from '@/engine/routeOverride';

/** every registerRef, and the element each key holds now */
const calls = vi.hoisted(() => ({ n: 0, held: new Map<string, HTMLElement>() }));
vi.mock('@/engine/tick', async (importOriginal) => {
  const m = await importOriginal<typeof import('@/engine/tick')>();
  return { ...m, registerRef: (key: Parameters<typeof m.registerRef>[0], el: HTMLElement | null) => {
    calls.n++; if (el) calls.held.set(key, el); else calls.held.delete(key); m.registerRef(key, el);
  } };
});

function analysis(): Analysis {
  const c = new Float32Array(900).fill(0.5);
  return { dur: 30, sr: 44100, bpm: 120, beatDur: 0.5, totalBeats: 60, beats: Array.from({ length: 60 }, (_, i) => i / 2), downbeats: [0],
    C: { full: c, low: c, bass: c, mid: c, high: c, pitch: c, energy: c, brightness: c, vocal: c, density: c }, flux: c, wpk: c, pitchData: c,
    events: { KICK: [], SNARE: [], HAT: [] }, allEvents: [],
    sections: [{ start: 0, end: 4, name: 'A', e: 0.5, color: '#fff' }, { start: 4, end: 8, name: 'B', e: 0.5, color: '#f00' }, { start: 8, end: 30, name: 'C', e: 0.5, color: '#0f0' }],
    bassNotes: [] } as Analysis;
}

let root: Root;
let host: HTMLDivElement;
let pending: FrameRequestCallback | null = null;
let stop: (() => void) | null = null;
let wallMs = 1000;
/** frames that drew every canvas (the probe stands in for a 200k-key KEYFRAMES lane) */
let full = 0;
/** the playhead time the last full frame drew at (the spectrum, LYRICS and LIVE read it) */
let drawnAt = -1;
let commits = 0;
async function frame(ms = 16) { wallMs += ms; const cb = pending; pending = null; await act(async () => { cb?.(wallMs); }); }
async function frames(n = 3) { for (let i = 0; i < n; i++) await frame(); }
const doing = (fn: () => void) => act(async () => fn());
function reset() { full = 0; commits = 0; calls.n = 0; }

async function mount(el: React.ReactNode) {
  await act(async () => root.render(<Profiler id="p" onRender={() => { commits++; }}>{el}</Profiler>));
  registerDrawer('kf', () => { full++; drawnAt = now(); });
  stop = startTick();
  await frames();
  reset();
}

beforeEach(async () => {
  wallMs = 1000;
  vi.spyOn(performance, 'now').mockImplementation(() => wallMs);
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { pending = cb; return 1; });
  vi.stubGlobal('cancelAnimationFrame', () => { pending = null; });
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  setFileStore(new MemoryFileStore());
  resetAnalyzers();
  allSongData().clear(); useApp.setState({ songs: [], activeSong: 0, srcPick: null });
  useApp.getState().addSong({ id: 'prr', name: 'PRR', dur: 30, bpm: 120, nEv: 0, source: '' });
  songDataFor('prr').analysis = analysis(); setActiveSong('prr'); setBuffer(null);
  useApp.setState({ ready: true }); useTransport.setState({ playing: false, dur: 30, loopA: null, loopB: null }); seekTo(0);
  setMappings([]); addMapping(null);
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
  calls.held.clear();
});

afterEach(async () => {
  stop?.(); stop = null; pause();
  registerDrawer('kf', null);
  await act(async () => root.unmount());
  host.remove(); resetAnalyzers(); vi.unstubAllGlobals(); vi.restoreAllMocks();
});

describe('PERFORM', () => {
  beforeEach(() => mount(<PerformPanel />));

  it('10 s of playback across two section edges: PERFORM re-renders at each and repaints no canvas', async () => {
    await doing(() => play());
    await frame(0); reset();                                                 // (play's own frame is the transport's)
    for (let k = 0; k < 40; k++) await frame(250);
    expect(useApp.getState().secIdx).toBe(2);
    expect(commits).toBe(2);                                                 // NOW / NEXT / the CUE QUEUE follow
    expect(calls.n).toBe(0);                                                 // before: 40 (20 refs handed over twice)
    expect(full).toBe(0);                                                    // before: 2
    expect(host.querySelector('.pf-now')!.textContent).toBe('C');
  });

  it('a paused seek across a section still draws everything once at the new time (seekTo marks nothing)', async () => {
    seekTo(6);
    await frames();
    expect(commits).toBe(1);
    expect(full).toBe(1);                                                    // as before
    expect(calls.n).toBe(0);
  });

  it('blackout, the SMPTE rate and a song edit keep the frame they gave', async () => {
    await doing(() => toggleBlackout()); await frames();
    expect(full).toBe(1);
    await doing(() => toggleBlackout()); await frames();
    expect(full).toBe(2);
    await doing(() => useSettings.setState((s) => ({ set: { ...s.set, fps: s.set.fps === '25' ? '30' : '25' } }))); await frames();
    expect(full).toBe(3);
    await doing(() => useApp.getState().updateSong(0, { name: 'Renamed' })); await frames();
    expect(full).toBe(4);
    expect(calls.n).toBe(0);
  });

  it('the readouts are handed over once, written by the loop, and let go on unmount', async () => {
    const keys = ['pf_time', 'pf_smpte', 'secprog', 'nextin', 'phrnum', 'lastev', 'pf_b0', 'pf_b1', 'pf_b2', 'pf_b3'];
    for (const k of keys) expect(calls.held.get(k)?.isConnected).toBe(true);
    seekTo(12.5); await frames();
    expect(calls.held.get('pf_time')!.textContent).toBe('0:12.50');
    expect(calls.held.get('phrnum')!.textContent).toBe('1');
    await act(async () => root.render(<></>));
    for (const k of keys) expect(calls.held.has(k)).toBe(false);
    await act(async () => root.render(<PerformPanel />));
    seekTo(3); await frames();
    expect(host.querySelector('.pf-time')!.textContent).toBe('0:03.00');   // the same callbacks, the new elements
  });
});

describe('REALTIME', () => {
  beforeEach(() => mount(<RealtimePanel />));

  it('typing a lane gain repaints no canvas', async () => {
    for (let i = 0; i < 5; i++) { await doing(() => setRtGain('energy', 1 + i / 10)); await frame(); }
    expect(commits).toBe(5);
    expect(calls.n).toBe(0);                                                 // before: 280
    expect(full).toBe(0);                                                    // before: 5
  });

  it('while playing too; but the first gain after a paused seek draws the frame at the new time', async () => {
    seekTo(10); await frames();
    await doing(() => setRtGain('energy', 2)); await frames();
    expect(full).toBe(1);
    await doing(() => setRtGain('energy', 3)); await frames();
    expect(full).toBe(1);
    await doing(() => play()); await frame(0); reset();
    await doing(() => setRtGain('energy', 1)); await frame(250);
    expect(full).toBe(0);
    await doing(() => pause());
  });

  it('a paused seek away and back to its last commit\'s time still draws the gain\'s frame at the playhead (posRev)', async () => {
    seekTo(5); await doing(() => markDirty()); await frames();              // (the transport's frame at 5)
    expect(drawnAt).toBe(5);
    seekTo(0); await frames();                                               // Home: seekTo marks nothing — the drawers still show 5
    reset();
    await doing(() => setRtGain('energy', 2)); await frames();
    expect(full).toBe(1);                                                    // before the posRev guard: 0, left at 5
    expect(drawnAt).toBe(0);
    await doing(() => setRtGain('energy', 3)); await frames();
    expect(full).toBe(1);                                                    // the next one is neutral again
  });

  it('a source change, a rev of its own and a prefs change keep the frame they gave', async () => {
    await doing(() => setRtSource('hardware_input')); await frames();
    expect(full).toBe(1);
    await doing(() => useRealtime.setState((s) => ({ rev: s.rev + 1 }))); await frames();
    expect(full).toBe(2);
    await doing(() => usePrefs.setState((s) => ({ rev: s.rev + 1 }))); await frames();
    expect(full).toBe(3);
    expect(calls.n).toBe(0);
    await doing(() => setRtSource('system_loopback'));
  });

  it('native lanes and a plugin\'s lanes are handed over, follow the plugin on and off, and are let go on unmount', async () => {
    for (const [k] of RT_LANES) { expect(calls.held.get(`rtm_${k}`)?.isConnected).toBe(true); expect(calls.held.get(`rtv_${k}`)?.isConnected).toBe(true); }
    for (const k of ['rt_onset', 'rt_drums', 'rt_bp', 'rt_brp', 'rt_php', 'rt_osc']) expect(calls.held.get(k)?.isConnected).toBe(true);
    let on = true;
    await doing(() => registerAnalyzer({ id: 'tp', slug: 'tp', name: 'Probe', enabled: () => on, status: () => ({ text: 'ok', fg: '#fff' }),
      lanes: () => [{ key: 'kick', name: 'kick', color: '#fff', kind: 'hit', addr: '/kick' }] }));
    await frames();
    expect(calls.held.get('extst_tp')?.isConnected).toBe(true);
    expect(calls.held.get('extm_tp.kick')?.isConnected).toBe(true);
    expect(calls.held.get('extv_tp.kick')?.isConnected).toBe(true);
    expect(full).toBe(1);                                                    // a block that mounts still repaints
    const n = calls.n;
    await doing(() => setRtGain('low', 2)); await frames();
    expect(calls.n).toBe(n);                                                 // a re-render hands nothing over again
    on = false;
    await doing(() => bumpAnalyzers()); await frames();
    expect([...calls.held.keys()].filter((k) => k.startsWith('ext'))).toEqual([]);
    await act(async () => root.render(<></>));
    expect(calls.held.size).toBe(0);
  });
});

describe('ROUTING', () => {
  beforeEach(() => mount(<RoutingPanel />));

  it('opening and closing the source picker repaints no canvas', async () => {
    const id = mappings()[0].id;
    for (let i = 0; i < 3; i++) {
      await doing(() => useApp.getState().setSrcPick({ id, x: 1, y: 1 })); await frame();
      await doing(() => useApp.getState().setSrcPick(null)); await frame();
    }
    expect(commits).toBe(6);
    expect(calls.n).toBe(0);                                                 // before: 24
    expect(full).toBe(0);                                                    // before: 6
  });

  it('…but after a paused seek it draws the frame at the new time; an edit of the route keeps its frame', async () => {
    const id = mappings()[0].id;
    seekTo(11); await frames();
    await doing(() => useApp.getState().setSrcPick({ id, x: 1, y: 1 })); await frames();
    expect(full).toBe(1);
    await doing(() => { useApp.getState().setSrcPick(null); updateMapping(id, { addr: '/picked' }); }); await frames();
    expect(full).toBe(2);
    await doing(() => bumpKeyframes()); await frames();
    expect(full).toBe(3);
    expect(calls.n).toBe(0);
  });

  it('a paused seek away and back to its last commit\'s time still draws the picker\'s frame at the playhead (posRev)', async () => {
    const id = mappings()[0].id;
    seekTo(5); await doing(() => markDirty()); await frames();
    seekTo(0); await frames();
    reset();
    await doing(() => useApp.getState().setSrcPick({ id, x: 1, y: 1 })); await frames();
    expect(full).toBe(1);                                                    // before the posRev guard: 0, left at 5
    expect(drawnAt).toBe(0);
    await doing(() => useApp.getState().setSrcPick(null)); await frames();
    expect(full).toBe(1);
  });

  it('opening and closing the GATE editor, and an OVERRIDE\'s rev, repaint no canvas [0.42.0]', async () => {
    const id = mappings()[0].id;
    const chip = () => document.querySelector<HTMLButtonElement>(`[data-route-id="${id}"] .rt-gate-chip`)!;
    for (let i = 0; i < 3; i++) {
      await doing(() => chip().click()); await frame();
      await doing(() => chip().click()); await frame();
    }
    expect(commits).toBe(6);
    expect(document.querySelector('[aria-label="Route GATE"]')).toBeNull();
    for (let i = 0; i < 3; i++) { await doing(() => bumpOverrides()); await frame(); }
    expect(commits).toBe(9);
    expect(calls.n).toBe(0);
    expect(full).toBe(0);
  });

  it('a route a model points at (show {route}, FOLLOW THE MODEL) flashes its row, and the request is taken — no canvas repaint [0.31.0]', async () => {
    const id = mappings()[0].id;
    reset();
    await doing(() => focusRoute(id)); await frames();
    const row = document.querySelector(`[data-route-id="${id}"]`)!;
    expect(row.classList.contains('rt-focus')).toBe(true);
    expect(useViewFocus.getState().route).toBeNull();                       // taken: ROUTING opened later flashes nothing old
    expect(full).toBe(0);
    await doing(() => focusRoute(id)); await frames();                     // asked again: flashes again
    expect(document.querySelector(`[data-route-id="${id}"]`)!.classList.contains('rt-focus')).toBe(true);
  });

  it('a route\'s meter is handed over when the row mounts, written by the loop, and let go when it goes', async () => {
    const first = mappings()[0].id;
    expect(calls.held.get(`map_${first}`)?.isConnected).toBe(true);
    expect(calls.held.get('oscmon')?.isConnected).toBe(true);
    let added = '';
    await doing(() => { added = addMapping(null).id; }); await frames();
    const el = calls.held.get(`map_${added}`)!;
    expect(el.isConnected).toBe(true);
    expect(el.style.width).toBe('50%');                                      // the loop writes the new row's meter (the curve reads 0.5)
    await doing(() => updateMapping(added, { on: false }));
    expect(calls.held.get(`map_${added}`)).toBe(el);                         // an edit keeps the element
    await doing(() => removeMapping(added));
    expect(calls.held.has(`map_${added}`)).toBe(false);
    expect(calls.held.get(`map_${first}`)?.isConnected).toBe(true);
  });
});

describe('refFor', () => {
  it('one callback per key; the element swapped under a key is let go and the new one held', async () => {
    expect(refFor('oscmon')).toBe(refFor('oscmon'));
    let flip: () => void = () => {};
    function Swap() { const [a, setA] = useState(true); flip = () => setA((v) => !v); return a ? <span id="a" ref={refFor('oscmon')} /> : <div id="b" ref={refFor('oscmon')} />; }
    await act(async () => root.render(<Swap />));
    expect(calls.held.get('oscmon')?.id).toBe('a');
    await act(async () => flip());
    expect(calls.held.get('oscmon')?.id).toBe('b');
    expect(calls.held.get('oscmon')?.isConnected).toBe(true);
  });
});
