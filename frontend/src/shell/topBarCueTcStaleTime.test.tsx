/**
 * R3 — CUE SHEET, the TIMECODE caption and the TOP BAR skip a commit whose only news is "neutral" (the cue search text or
 * department chip, the drop hint of a panel dragged over the workspace, a flushed log error, the project's unsaved •) with
 * no playhead guard. A paused seek or scrub marks nothing dirty, so it was that commit's frame which brought the canvases
 * that paint the playhead time to it: the spectrum, the LYRICS live word, LIVE (which steps its decay per call).
 * 0.24.0 (2635c33): every such commit re-attached an inline `(el) => registerRef(…)` → every drawer ran on the next frame,
 * at the new time — seekTo(12) then one keystroke / log flush / drag-over move / first edit: every probe last drew at 12.
 * 0.24.1 (adcbda1): no frame — the spectrum and the LYRICS word stay at 0 (or at the time before the scrub), LIVE is not
 * stepped. Asserts what each canvas ends up showing after the commit's frame, never a frame count: a fix may give a full
 * frame or a time-only one. 'kf' stands in for every canvas that does not read the playhead (a 200k-key KEYFRAMES lane):
 * registered so a full frame is a real one, never asserted — drawing it is not needed here, skipping it is fine.
 */
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TopBar } from '@/shell/TopBar';
import { Workspace } from '@/dock/Workspace';
import { CueSheetPanel } from '@/panels/CueSheet';
import { useApp } from '@/store/app';
import { E, allSongData, setActiveSong, songDataFor } from '@/engine/state';
import type { Analysis } from '@/engine/analysis';
import { registerDrawer, startTick } from '@/engine/tick';
import { now, pause, scrubEnd, scrubMove, scrubStart, seekTo, setBuffer, useTransport } from '@/engine/clock';
import { log } from '@/log/log';
import { markProjectDirty, useProject } from '@/engine/projectStore';
import { addCue } from '@/engine/cues';
import { discardLastUndo, undoDepth } from '@/engine/notes';
import { setFileStore } from '@/persist/fs';
import { MemoryFileStore } from '@/persist/fsMemory';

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
function frame(ms = 16) { wallMs += ms; const cb = pending; pending = null; cb?.(wallMs); }
/** one interaction step: its commit, then the next frame */
async function step(fn: () => unknown) { await act(async () => { await fn(); }); frame(); }

const PROBES = ['analysis', 'kf', 'lyrics', 'live'];
/** the playhead time each probe last drew at, and the probes that drew since the seek / scrub began */
let at: Record<string, number> = {};
let since = new Set<string>();
const probe = (k: string) => () => { at[k] = now(); since.add(k); };
/** what the canvases that read the playhead show: the spectrum and the LYRICS word at their time; LIVE stepped since the seek
 *  (it decays per call and reads no playhead, so being called is the whole of it) */
const shown = () => ({ analysis: at.analysis, lyrics: at.lyrics, live: since.has('live') });
function seekPaused(t: number) { since = new Set(); seekTo(t); frame(); }

const BOTH = { t: 's', d: 'row', sz: [50, 50], ch: [{ t: 'p', p: 'timecode' }, { t: 'p', p: 'cuesheet' }] };
const ONLY = (p: string) => ({ t: 'p', p });
const rowsShown = () => host.querySelectorAll('.cs-row').length;
/** mount `ui` (the workspace laid out as `layout`), then the probes and the frame loop: the first frame draws all at 0 */
async function mount(ui: ReactNode, layout: object = BOTH) {
  useApp.setState((s) => ({ dock: { ...s.dock, layout: layout as never } }));
  await act(async () => root.render(ui));
  for (const k of PROBES) registerDrawer(k, probe(k));
  stop = startTick(); frame();
}

/** [what the commit is, the commit, a check that it landed (read by the DOM, both versions)] */
type Case = [string, () => unknown, () => void];
let errs = 0;
const CUE_QUERY: Case = ['a cue search keystroke (the same 12 rows shown)', () => useApp.getState().setCueQuery('c'),
  () => { expect(host.querySelector<HTMLInputElement>('.cs-search input')?.value).toBe('c'); expect(rowsShown()).toBe(12); }];
const CUE_DEPT: Case = ['a department chip (the same 12 rows shown)', () => useApp.getState().setCueFilter('general'), () => expect(rowsShown()).toBe(12)];
const LOG_ERR: Case = ['a flushed log error (the ERR pill counts)', () => { log('error', 'test', 'boom'); errs++; vi.advanceTimersByTime(50); },
  () => expect(host.querySelector('.errpill')?.textContent).toBe(`${errs} ERR`)];
const DROP_HINT: Case = ['a panel dragged over the workspace (a float drop hint)', () => useApp.getState().setDropHint({ p: '__float', zone: 'float', x: 200, y: 10 }),
  () => expect(host.querySelector('.cross-ghost')).not.toBeNull()];
const PROJ_DIRTY: Case = ['the first edit after a save (the • appears)', () => markProjectDirty('song'), () => expect(host.querySelector('.songmeta')?.textContent).toContain('show •')];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });            // the log flushes on its own 40 ms timer (log.ts)
  wallMs = 1000;
  vi.spyOn(performance, 'now').mockImplementation(() => wallMs);
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { pending = cb; return 1; });
  vi.stubGlobal('cancelAnimationFrame', () => { pending = null; });
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  setFileStore(new MemoryFileStore());
  while (undoDepth()) discardLastUndo();
  allSongData().clear(); useApp.setState({ songs: [], activeSong: 0 });
  useApp.getState().addSong({ id: 'tb-stale', name: 'Stale', dur: 30, bpm: 120, nEv: 0, source: '' });
  songDataFor('tb-stale').analysis = analysis(); setActiveSong('tb-stale'); setBuffer(null);
  E.cues = []; for (let i = 0; i < 12; i++) addCue(i * 2);               // Cue 1 … Cue 12, department general
  useProject.setState({ started: true, name: 'show', path: '/show.struk', dirty: false });
  useApp.setState({ ready: true, secIdx: 0, cueFilter: null, cueQuery: '', addMenu: false, drawer: false, dropHint: null, cueCards: [],
    dock: { layout: BOTH, floats: {}, maxPanel: null, zTop: 50 } as never });
  useTransport.setState({ playing: false, dur: 30, loopA: null, loopB: null }); seekTo(0);
  at = {}; since = new Set();
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
});

afterEach(async () => {
  stop?.(); stop = null; scrubEnd(); pause();
  for (const k of PROBES) registerDrawer(k, null);
  await act(async () => root.unmount());
  vi.runOnlyPendingTimers();                                               // the log's flush: left pending, it holds every later flush back
  host.remove(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks();
});

describe('TOP BAR + WORKSPACE (TIMECODE, CUE SHEET), paused: a neutral-only commit after a seek draws the playhead canvases at the new time', () => {
  for (const [what, commit, landed] of [CUE_QUERY, LOG_ERR, DROP_HINT, PROJ_DIRTY]) {
    it(`seekTo(12), then ${what}: the spectrum, the LYRICS word and LIVE at 12`, async () => {
      await mount(<><TopBar /><Workspace /></>);
      seekPaused(12);
      await step(commit);
      landed();
      expect(shown()).toEqual({ analysis: 12, lyrics: 12, live: true });   // 0.24.0: the commit's full frame (0.24.1: 0, 0, not stepped)
    });
  }

  it('a paused scrub to 7.5, then a department chip: the LYRICS word at 7.5 (the spectrum followed the scrub by itself)', async () => {
    await mount(<><TopBar /><Workspace /></>);
    since = new Set();
    scrubStart({ currentTarget: host, clientX: 30, pointerId: 1 } as unknown as PointerEvent, (px) => px / 10); frame();
    scrubMove({ clientX: 75 } as PointerEvent); frame();
    scrubEnd(); frame();
    expect(at.analysis).toBe(7.5);                                           // both versions: the spectrum animates while scrubbing
    await step(CUE_DEPT[1]);
    CUE_DEPT[2]();
    expect(shown()).toEqual({ analysis: 7.5, lyrics: 7.5, live: true });    // 0.24.0: LYRICS at 7.5 (0.24.1: still 0, LIVE not stepped)
  });
});

describe("each component's own guard: mounted alone, its neutral-only commit after a paused seek still brings the canvases to 12", () => {
  const ALONE: [string, () => ReactNode, object, Case][] = [
    ['CUE SHEET (its body alone)', () => <CueSheetPanel />, BOTH, CUE_QUERY],
    ['CUE SHEET (its body alone)', () => <CueSheetPanel />, BOTH, CUE_DEPT],
    ['CUE SHEET alone in the workspace', () => <Workspace />, ONLY('cuesheet'), DROP_HINT],
    ['TIMECODE alone in the workspace (its caption)', () => <Workspace />, ONLY('timecode'), DROP_HINT],
    ['TOP BAR alone', () => <TopBar />, BOTH, LOG_ERR],
    ['TOP BAR alone', () => <TopBar />, BOTH, PROJ_DIRTY],
  ];
  for (const [who, ui, layout, [what, commit, landed]] of ALONE) {
    it(`${who}: ${what}`, async () => {
      await mount(ui(), layout);
      seekPaused(12);
      await step(commit);
      landed();
      expect(shown()).toEqual({ analysis: 12, lyrics: 12, live: true });   // 0.24.0: the commit's full frame (0.24.1: 0, 0, not stepped)
    });
  }
});
