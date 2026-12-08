/**
 * CUE CALLER [0.45.0]: STANDBY the lead in bars before a cue on the song's grid (a tempo map counted), the countdown as
 * a caller says it, GO only when the playhead crosses the cue while playing (a seek never calls one), SKIP, the
 * department filter, the LOG lines, the project's lead read back.
 */
import { createElement, act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { callRows, countdownText, crossed, cueCallerTick, cueLeadBars, resetCueCallerForTest, toggleSkip, useCueCaller, GO_HOLD_MS } from './cueCaller';
import { E, type Cue } from './state';
import { clearLog, logEntries } from '@/log/log';
import { setCueCallerDepts } from '@/persist/prefs';
import { CueCallerPanel } from '@/panels/CueCaller';
import { auditHoverHelp } from '@/shell/hoverHelpContent';
import type { Analysis } from './analysis';

const cue = (id: string, t: number, dept = 'lighting', name = ''): Cue => ({ id, t, name, dept, notes: '' });
const A120 = { beatDur: 0.5 } as Analysis;   // 120 BPM: a bar is 2 s
const lines = () => logEntries().filter((e) => e.src === 'cues').map((e) => `${e.level} ${e.src}: ${e.msg}`);

beforeEach(() => {
  resetCueCallerForTest();
  E.songId = 'song-1';
  E.A = A120;
  E.cues = [cue('a', 10, 'lighting', 'Wash'), cue('b', 20, 'pyro', 'Gerbs'), cue('c', 40, 'video')];
  setCueCallerDepts([]);
  clearLog();
});
afterEach(() => { resetCueCallerForTest(); E.cues = []; E.A = null; E.songId = null; });

describe('the calls', () => {
  it('STANDBY 4 bars (8 s at 120) before, NEXT after that, the rest LATER, passed ones DONE', () => {
    const at = (pos: number) => callRows({ cues: E.cues, A: A120, pos, leadBars: 4 }).map((r) => `${r.call}:${r.state}`);
    expect(at(1)).toEqual(['LIGHTING 1:next', 'PYRO 2:later', 'VIDEO 3:later']);
    expect(at(2)).toEqual(['LIGHTING 1:standby', 'PYRO 2:next', 'VIDEO 3:later']);
    expect(at(12.5)).toEqual(['LIGHTING 1:done', 'PYRO 2:standby', 'VIDEO 3:next']);
    expect(at(50)).toEqual(['LIGHTING 1:done', 'PYRO 2:done', 'VIDEO 3:done']);
  });

  it('counts bars on the tempo map: 4 bars at 60 BPM are 16 s', () => {
    const slow = { beatDur: 0.5, tempoMap: [{ start: 0, bpm: 60 }] } as unknown as Analysis;
    const rows = callRows({ cues: [cue('a', 20)], A: slow, pos: 4.5, leadBars: 4 });
    expect(rows[0].state).toBe('standby');
    expect(rows[0].beatsTo).toBeCloseTo(15.5);
    expect(callRows({ cues: [cue('a', 20)], A: slow, pos: 3.5, leadBars: 4 })[0].state).toBe('next');
  });

  it('the countdown as a caller says it', () => {
    expect(countdownText({ beatsTo: 11, secTo: 5.5 })).toBe('2 BARS 3 BEATS');
    expect(countdownText({ beatsTo: 8, secTo: 4 })).toBe('2 BARS');
    expect(countdownText({ beatsTo: 4.2, secTo: 2.1 })).toBe('1 BAR 1 BEAT');
    expect(countdownText({ beatsTo: 0.3, secTo: 0.15 })).toBe('1 BEAT');
    expect(countdownText({ beatsTo: null, secTo: 3.21 })).toBe('3.2 s');
  });

  it('a crossing: after the last position within a run, from the run\'s start (inclusive) after a play or a seek', () => {
    expect(crossed(E.cues, 9.98, 10.03)).toEqual(['a']);
    expect(crossed(E.cues, 10, 10.05)).toEqual([]);              // called at 10 already
    expect(crossed(E.cues, 10, 10.05, true)).toEqual(['a']);     // a run that starts on the cue
    expect(crossed(E.cues, 10.03, 9.98)).toEqual([]);
  });

  it('the department filter', () => {
    const rows = callRows({ cues: E.cues, A: A120, pos: 0, leadBars: 4, depts: ['pyro'] });
    expect(rows.map((r) => r.call)).toEqual(['PYRO 2']);
  });

  it('a saved lead is read back: one of 1, 2, 4, 8, 16, else 4', () => {
    expect(cueLeadBars(8)).toBe(8);
    expect(cueLeadBars(3)).toBe(4);
    expect(cueLeadBars('8')).toBe(4);
    expect(cueLeadBars(undefined)).toBe(4);
  });
});

describe('the ticker', () => {
  // a run as the clock numbers them: every play, seek and loop wrap starts one
  const run = (id: number, start: number) => ({ id, start });
  const gos = () => lines().filter((l) => l.includes(' GO '));

  it('GO when the playhead reaches the cue while playing — a LOG line, shown for 2.5 s of wall time', () => {
    cueCallerTick(9.95, true, run(1, 0), 1000);
    cueCallerTick(10.0, true, run(1, 0), 1050);
    expect(gos()).toEqual(['info cues: CUE CALLER — GO LIGHTING 1 · Wash @ 0:10.00']);
    const called = useCueCaller.getState().called;
    const state = (pos: number, nowMs: number) => callRows({ cues: E.cues, A: A120, pos, leadBars: 4, called, nowMs }).find((r) => r.id === 'a')!.state;
    expect(state(10.5, 1500)).toBe('go');
    expect(state(10.05, 1050 + GO_HOLD_MS + 1)).toBe('done');   // paused just after: the GO still clears
  });

  it('paused, or a seek past a cue: nothing is called', () => {
    cueCallerTick(9.95, false, run(1, 0), 0);
    cueCallerTick(10.0, false, run(1, 0), 50);
    cueCallerTick(5, true, run(2, 5), 100);
    cueCallerTick(25, true, run(3, 25), 150);   // a seek from 5 to 25: a new run, the cues between are jumped
    expect(gos()).toEqual([]);
  });

  it('review 1: a cue at 0:00, or one the playhead is parked on, is called when PLAY runs from it — and shows as coming until then', () => {
    E.cues = [cue('z', 0, 'lighting', 'Intro'), ...E.cues];
    expect(callRows({ cues: E.cues, A: A120, pos: 0, leadBars: 4 })[0].state).toBe('standby');
    expect(countdownText(callRows({ cues: E.cues, A: A120, pos: 0, leadBars: 4 })[0])).toBe('NOW');
    cueCallerTick(0, false, run(1, 0), 0);
    cueCallerTick(0.05, true, run(2, 0), 50);
    expect(gos()).toEqual(['info cues: CUE CALLER — GO LIGHTING 1 · Intro @ 0:00.00']);
    // parked on LIGHTING 2 by a CUE SHEET click, then PLAY
    cueCallerTick(10, false, run(2, 0), 100);
    cueCallerTick(10.05, true, run(3, 10), 150);
    expect(gos().at(-1)).toBe('info cues: CUE CALLER — GO LIGHTING 2 · Wash @ 0:10.00');
  });

  it('review 2: a nudge back of a few frames (timecode or DECK SYNC chasing) calls nothing twice', () => {
    cueCallerTick(9.97, true, run(1, 0), 0);
    cueCallerTick(10.02, true, run(1, 0), 50);
    cueCallerTick(10.03, true, run(2, 9.98), 100);   // re-seeked 40 ms back
    cueCallerTick(10.08, true, run(2, 9.98), 150);
    expect(gos()).toHaveLength(1);
  });

  it('review 3: ticks a second apart (a hidden window) still call every cue the playhead ran into', () => {
    cueCallerTick(9.5, true, run(1, 0), 0);
    cueCallerTick(10.5, true, run(1, 0), 1000);
    cueCallerTick(21.5, true, run(1, 0), 12000);
    expect(gos().map((l) => l.split(' — ')[1].split(' @')[0])).toEqual(['GO LIGHTING 1 · Wash', 'GO PYRO 2 · Gerbs']);
  });

  it('review 5: a loop back to a cue calls it on every pass', () => {
    cueCallerTick(9.98, true, run(1, 0), 0);
    cueCallerTick(10.02, true, run(1, 0), 50);
    cueCallerTick(15.99, true, run(1, 0), 100);
    cueCallerTick(10.01, true, run(2, 10), 150);     // the loop wraps to A = 10
    expect(gos()).toHaveLength(2);
  });

  it('two cues on one moment: both GO', () => {
    E.cues = [cue('a', 10, 'lighting', 'Wash'), cue('p', 10, 'pyro', 'Drop')];
    cueCallerTick(9.98, true, run(1, 0), 0);
    cueCallerTick(10.02, true, run(1, 0), 50);
    expect(gos()).toHaveLength(2);
    const called = useCueCaller.getState().called;
    expect(callRows({ cues: E.cues, A: A120, pos: 10.1, leadBars: 4, called, nowMs: 100 }).map((r) => r.state)).toEqual(['go', 'go']);
  });

  it('SKIP: no GO, a LOG line; UNSKIP calls it again', () => {
    toggleSkip('b');
    expect(lines().at(-1)).toBe('info cues: CUE CALLER — SKIP PYRO 2 · Gerbs');
    cueCallerTick(19.98, true, run(1, 0), 0);
    cueCallerTick(20.02, true, run(1, 0), 50);
    expect(gos()).toEqual([]);
    expect(callRows({ cues: E.cues, A: A120, pos: 15, leadBars: 4, skipped: useCueCaller.getState().skipped })[1].state).toBe('skipped');
    toggleSkip('b');
    expect(lines().at(-1)).toBe('info cues: CUE CALLER — UNSKIP PYRO 2 · Gerbs');
  });

  it('another song starts clean: its skips and calls are its own', () => {
    toggleSkip('a');
    E.songId = 'song-2';
    cueCallerTick(0, true, run(1, 0), 0);
    expect(useCueCaller.getState()).toMatchObject({ songId: 'song-2' });
    expect(useCueCaller.getState().skipped.size).toBe(0);
  });
});

describe('the panel', () => {
  it('every control says what it does; the big call shows STANDBY with its countdown', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    await act(async () => { root.render(createElement(CueCallerPanel)); });
    expect(host.textContent).toContain('LIGHTING 1');
    expect(auditHoverHelp(host).map((x) => `${x.help.title}: ${x.help.description}`)).toEqual([]);
    E.cues = [];
    await act(async () => { root.render(createElement(CueCallerPanel)); });
    expect(host.textContent).toContain('This song has no cues');
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  });
});
