/**
 * The top bar's BPM, the TIMECODE caption's generator readout and CUE SHEET's per-row progress / state are handed to the
 * frame loop by ref callbacks made once. Inline `(el) => registerRef(…)` callbacks were detached and re-attached on every
 * commit, and every registerRef marks every canvas dirty — so every commit of these components repainted the whole app on
 * the next frame (~2 s with a 200k-key KEYFRAMES lane on screen). A commit still asks for that frame (markDirty) — other
 * drawers relied on it, e.g. a CUE SHEET row click seeks while paused and the frame drew the spectrum at the new time —
 * except when its only news is proven pixel-neutral: a flushed log error, the project's unsaved flag, the cue search text or
 * department chip (rows unchanged), the drop hint of a panel dragged over the workspace.
 * Before (HEAD): each of those gave a full frame — 10 log errors 10, autosave + first edit 2, 8 keystrokes 8, 20 drag-over
 * moves 21. After: none. Every other cause gives exactly the frame it gave before.
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TopBar } from '@/shell/TopBar';
import { Workspace } from '@/dock/Workspace';
import { useApp } from '@/store/app';
import { E, allSongData, setActiveSong, songDataFor } from '@/engine/state';
import type { Analysis } from '@/engine/analysis';
import { registerDrawer, startTick } from '@/engine/tick';
import { pause, seekTo, setBuffer, useTransport } from '@/engine/clock';
import { log } from '@/log/log';
import { markProjectClean, markProjectDirty, useProject } from '@/engine/projectStore';
import { useMidi } from '@/engine/midi';
import { addCue, bumpCues, deleteCue } from '@/engine/cues';
import { discardLastUndo, undoDepth } from '@/engine/notes';
import { useSettings } from '@/settings/settings';
import { setFileStore } from '@/persist/fs';
import { MemoryFileStore } from '@/persist/fsMemory';
import { CHECKING_CHIP, publishShowReport, useShowCheck } from '@/engine/showCheckStore';

/** every registerRef the app makes: [key, attached element or null] */
const calls = vi.hoisted(() => ({ refs: [] as [string, HTMLElement | null][] }));
vi.mock('@/engine/tick', async (importOriginal) => {
  const m = await importOriginal<typeof import('@/engine/tick')>();
  return { ...m, registerRef: (key: Parameters<typeof m.registerRef>[0], el: HTMLElement | null) => { calls.refs.push([key, el]); m.registerRef(key, el); } };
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
/** the drawers that ran, in order: 'kf' stands in for every other canvas (a 200k-key KEYFRAMES lane) */
let ran: string[] = [];
const full = () => ran.filter((r) => r === 'kf').length;
function frame(ms = 16) { wallMs += ms; const cb = pending; pending = null; cb?.(wallMs); }
/** one interaction step: its commit, then the next frame */
async function step(fn: () => unknown) { await act(async () => { await fn(); }); frame(); }
const LAYOUT = { t: 's', d: 'row', sz: [50, 50], ch: [{ t: 'p', p: 'timecode' }, { t: 'p', p: 'cuesheet' }] };
const rowsShown = () => host.querySelectorAll('.cs-row').length;

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  wallMs = 1000;
  vi.spyOn(performance, 'now').mockImplementation(() => wallMs);
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { pending = cb; return 1; });
  vi.stubGlobal('cancelAnimationFrame', () => { pending = null; });
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  setFileStore(new MemoryFileStore());
  while (undoDepth()) discardLastUndo();
  allSongData().clear(); useApp.setState({ songs: [], activeSong: 0 });
  useApp.getState().addSong({ id: 'tb-refs', name: 'Refs', dur: 30, bpm: 120, nEv: 0, source: '' });
  songDataFor('tb-refs').analysis = analysis(); setActiveSong('tb-refs'); setBuffer(null);
  E.cues = []; for (let i = 0; i < 12; i++) addCue(i * 2);               // Cue 1 … Cue 12, department general
  useProject.setState({ started: true, name: 'show', path: '/show.struk', dirty: false });
  useApp.setState({ ready: true, cueFilter: null, cueQuery: '', addMenu: false, drawer: false, dropHint: null, cueCards: [],
    dock: { layout: LAYOUT, floats: {}, maxPanel: null, zTop: 50 } as never });
  useTransport.setState({ playing: false, dur: 30, loopA: null, loopB: null }); seekTo(0);
  useShowCheck.setState({ report: null, chip: null, running: false, acks: {}, reportRev: 0, rev: 0 });
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
  await act(async () => root.render(<><TopBar /><Workspace /></>));
  ran = [];
  for (const k of ['analysis', 'kf', 'lyrics', 'live']) registerDrawer(k, () => { ran.push(k); });
  stop = startTick(); frame();
  ran = []; calls.refs = [];
});

afterEach(async () => {
  stop?.(); stop = null; pause();
  for (const k of ['analysis', 'kf', 'lyrics', 'live']) registerDrawer(k, null);
  await act(async () => root.unmount());
  host.remove(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks();
  useShowCheck.setState({ report: null, chip: null, running: false, acks: {}, reportRev: 0, rev: 0 });
});

describe('proven-neutral commits no longer repaint the app', () => {
  it('flushed log errors: the ERR pill counts, no readout is handed over, no frame', async () => {
    for (let i = 0; i < 10; i++) { log('error', 'test', 'boom'); await step(() => vi.advanceTimersByTime(50)); }
    expect(host.querySelector('.errpill')?.textContent).toMatch(/ERR$/);
    expect(calls.refs).toEqual([]);
    expect(ran).toEqual([]);                                                 // before: 10 full frames
  });

  it('an autosave in place and the first edit after it: the • comes and goes, no frame', async () => {
    await step(() => markProjectDirty('song'));
    expect(host.querySelector('.songmeta')?.textContent).toContain('show •');
    await step(() => markProjectClean('/show.struk', 'show'));
    expect(host.querySelector('.songmeta')?.textContent).not.toContain('•');
    expect(calls.refs).toEqual([]);
    expect(ran).toEqual([]);                                                 // before: 2
  });

  it('a Save As to a new path under the same name: only the title tooltip changes (DOM), no frame', async () => {
    await step(() => markProjectDirty('song'));
    await step(() => markProjectClean('/elsewhere/show.struk', 'show'));
    expect(useProject.getState().path).toBe('/elsewhere/show.struk');
    await step(() => useApp.getState().toggleAddMenu());                    // a real re-render: the tooltip reads the new path
    expect(host.querySelector('.songblock')?.getAttribute('title')).toBe('/elsewhere/show.struk');
    expect(full()).toBe(1);                                                  // the + PANEL commit alone (before: 3)
    await step(() => useApp.getState().toggleAddMenu());
  });

  it('typing in the cue search while the rows shown stay the same: no frame', async () => {
    for (const q of ['g', 'ge', 'gen', 'gene', 'gener', 'genera', 'general', 'general ']) await step(() => useApp.getState().setCueQuery(q));
    expect(rowsShown()).toBe(12);
    expect(calls.refs).toEqual([]);
    expect(ran).toEqual([]);                                                 // before: 8
  });

  it('a department chip that shows the same rows, and CLEAR: no frame', async () => {
    await step(() => useApp.getState().setCueFilter('general'));
    await step(() => { useApp.getState().setCueQuery(''); useApp.getState().setCueFilter(null); });
    expect(rowsShown()).toBe(12);
    expect(ran).toEqual([]);                                                 // before: 2
  });

  it('a panel dragged over the workspace: every drop-hint move, no frame', async () => {
    for (let i = 0; i < 20; i++) await step(() => useApp.getState().setDropHint({ p: '__float', zone: 'float', x: i * 20, y: 10 }));
    expect(host.querySelector('.cross-ghost')).not.toBeNull();
    await step(() => useApp.getState().setDropHint(null));                   // dragged back out
    expect(calls.refs).toEqual([]);
    expect(ran).toEqual([]);                                                 // before: 21
  });

  it('a SHOW CHECK verdict change [0.39.0]: the chip re-renders alone, no readout handed over, no frame', async () => {
    await step(() => publishShowReport(null, CHECKING_CHIP));
    await step(() => publishShowReport(null, { verdict: 'NOT READY', problems: 1, warnings: 0, acknowledged: 0, notChecked: 0, top: ['LOOP is on'] }));
    expect(host.querySelector('.scchip')?.textContent).toBe('SHOW · NOT READY · 1');
    await step(() => publishShowReport(null, { verdict: 'OK', problems: 0, warnings: 0, acknowledged: 0, notChecked: 0, top: [] }));
    expect(host.querySelector('.scchip')?.textContent).toBe('SHOW · OK');
    expect(calls.refs).toEqual([]);
    expect(ran).toEqual([]);
  });
});

describe('every other commit still gives the frame it gave before', () => {
  it('the drop itself (the dock changes with the hint): one frame', async () => {
    await step(() => useApp.getState().setDropHint({ p: '__ws', zone: 'left' }));
    ran = [];
    await step(() => useApp.getState().dockEdge('cuesheet', 'left'));
    expect(full()).toBe(1);
  });

  it('a divider drag: one frame per move (the panels resize)', async () => {
    for (let i = 0; i < 5; i++) await step(() => useApp.setState((s) => ({ dock: { ...s.dock, layout: { ...LAYOUT, sz: [50 + i, 50 - i] } as never } })));
    expect(full()).toBe(5);
    expect(calls.refs).toEqual([]);                                          // (before: every readout handed over again, 5 × 50)
  });

  it('a CUE SHEET row click seeks while paused: the spectrum, the LYRICS word and LIVE draw at the new time', async () => {
    const row = host.querySelectorAll<HTMLElement>('.cs-row')[3];
    await step(() => row.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: 10, clientY: 10 })));
    expect(useApp.getState().cueCards.length).toBe(1);
    expect(ran).toEqual(['analysis', 'kf', 'lyrics', 'live']);
  });

  it('the row click keeps its frame from CUE SHEET itself (no top bar, no TIMECODE caption): its own dock input', async () => {
    await act(async () => { useApp.setState((s) => ({ dock: { ...s.dock, layout: { t: 'p', p: 'cuesheet' } as never } })); root.render(<Workspace />); });
    frame(); ran = [];
    const row = host.querySelectorAll<HTMLElement>('.cs-row')[5];
    await step(() => row.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: 10, clientY: 10 })));
    expect(useApp.getState().cueCards.length).toBe(1);
    expect(ran).toEqual(['analysis', 'kf', 'lyrics', 'live']);
  });

  it('Save As (the name changes), opening a project, a song edit, + PANEL, SET LIST: one frame each', async () => {
    await step(() => markProjectClean('/other.struk', 'other'));
    expect(full()).toBe(1);
    await step(() => useProject.setState({ started: false }));
    await step(() => useProject.setState({ started: true }));
    expect(full()).toBe(3);
    await step(() => useApp.setState((s) => ({ songs: s.songs.map((x) => ({ ...x, bpm: 128 })) })));
    expect(host.querySelector('.songmeta')?.textContent).toContain('128 BPM');
    expect(full()).toBe(4);
    await step(() => useApp.getState().toggleAddMenu());
    await step(() => useApp.getState().toggleAddMenu());
    await step(() => useApp.getState().toggleDrawer());
    await step(() => useApp.getState().toggleDrawer());
    expect(full()).toBe(8);
  });

  it('an error flushed with a real change in the same commit keeps the frame', async () => {
    log('error', 'test', 'boom');
    await step(() => { vi.advanceTimersByTime(50); useApp.getState().toggleAddMenu(); });
    expect(full()).toBe(1);
    await step(() => useApp.getState().toggleAddMenu());
  });

  it('cue edits, the fps, the workspace re-rendered for a MIDI status or a preset: one frame each', async () => {
    await step(() => bumpCues());
    expect(full()).toBe(1);
    const fps = useSettings.getState().set.fps;
    await step(() => useSettings.setState((s) => ({ set: { ...s.set, fps: fps === '30' ? '25' : '30' } })));
    expect(full()).toBe(2);
    await step(() => useSettings.setState((s) => ({ set: { ...s.set, fps } })));
    await step(() => useMidi.setState({ status: 'no MIDI devices' }));
    expect(full()).toBe(4);
    await step(() => useApp.setState({ preset: 'SOMETHING' as never }));
    expect(full()).toBe(5);
  });

  it('a search keystroke that shows or hides rows: those rows unregister / register, and that frame is kept', async () => {
    for (const q of ['c', 'cu', 'cue', 'cue ']) await step(() => useApp.getState().setCueQuery(q));
    ran = []; calls.refs = [];
    await step(() => useApp.getState().setCueQuery('cue 1'));               // Cue 1, 10, 11, 12
    expect(rowsShown()).toBe(4);
    expect(full()).toBe(1);
    expect(calls.refs.length).toBe(16);                                      // 8 rows × 2, detached (before: 32, the 4 kept rows churned too)
    expect(calls.refs.every(([, el]) => el === null)).toBe(true);
  });
});

describe('the stable refs still hand over the right elements', () => {
  it('mount: the frame loop writes the BPM, the generator readout and each row', async () => {
    seekTo(5); frame();
    expect(host.querySelector('.topright .val')?.textContent).toBe('120.00');   // the tick's tempo at the playhead, not the render's 120
    const tc = host.querySelector<HTMLElement>('.pcap span')!;
    expect(tc.textContent).not.toBe('00:00:00:00');
    const states = [...host.querySelectorAll<HTMLElement>('.cs-state')].map((e) => e.textContent);
    expect(states.some((s) => s !== 'ARMED')).toBe(true);                   // the tick wrote cue states
  });

  it('a row hidden and shown again: detached with null, attached again with its new element, written by the tick', async () => {
    const id = E.cues[4].id;
    const bar = () => host.querySelectorAll<HTMLElement>('.cs-bar > div')[4];
    await step(() => useApp.getState().setCueQuery('cue 1'));
    expect(calls.refs).toContainEqual([`cuep_${id}`, null]);
    expect(calls.refs).toContainEqual([`cues_${id}`, null]);
    calls.refs = [];
    await step(() => useApp.getState().setCueQuery(''));
    const el = bar();
    expect(calls.refs).toContainEqual([`cuep_${id}`, el]);
    expect(calls.refs.filter(([k]) => k === `cuep_${id}`).length).toBe(1);
    seekTo(E.cues[4].t + 0.5); frame();
    expect(el.style.width).not.toBe('');                                     // the tick found the new element
  });

  it('a deleted cue: its pair is detached, the rest stay attached (no churn)', async () => {
    const id = E.cues[2].id;
    await step(() => deleteCue(id));
    expect(calls.refs.map(([k, el]) => [k, el === null])).toEqual([[`cuep_${id}`, true], [`cues_${id}`, true]]);
  });

  it('unmount: every readout detached', async () => {
    await act(async () => root.unmount());
    const keys = calls.refs.filter(([, el]) => el === null).map(([k]) => k);
    expect(keys).toContain('top_bpm');
    expect(keys).toContain('tc_gen');
    expect(keys.filter((k) => k.startsWith('cue')).length).toBe(24);
    root = createRoot(host);                                                 // (afterEach unmounts again)
  });

  it('the TIMECODE panel closed and reopened: tc_gen detached, then attached to the new caption', async () => {
    await step(() => useApp.setState((s) => ({ dock: { ...s.dock, layout: { t: 'p', p: 'cuesheet' } as never } })));
    expect(calls.refs).toEqual([['tc_gen', null]]);
    calls.refs = [];
    await step(() => useApp.setState((s) => ({ dock: { ...s.dock, layout: LAYOUT as never } })));
    expect(calls.refs.length).toBe(1);
    expect(calls.refs[0][0]).toBe('tc_gen');
    expect(calls.refs[0][1]).toBe(host.querySelector('.pcap span'));
  });
});
