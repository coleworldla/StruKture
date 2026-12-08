/**
 * 0.24.0 — the KEYFRAMES view keys, pressed: Z frames the selection (else the loop, else the section at the playhead,
 * else the whole song); PgDn / PgUp go section to section — paused the playhead moves to the section's bar line and
 * the view pages to it, playing only the view moves; G switches SNAP with a log line naming the grid and keeps it as
 * the device's habit. None of them takes an undo step or marks the project unsaved: the view is never saved. PgDn
 * with nowhere to go is left to the page.
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useKeyboard } from './useKeyboard';
import { E, setActiveSong, setNotes, songDataFor, type KfPoint, type KfTrack } from '@/engine/state';
import type { Analysis, Section } from '@/engine/analysis';
import { kfUi } from '@/engine/drawKf';
import { clearHistory, undoDepth } from '@/engine/notes';
import { now, pause, play, seekTo, useTransport } from '@/engine/clock';
import { useProject } from '@/engine/projectStore';
import { setKfPrefs, usePrefs } from '@/persist/prefs';
import { useApp } from '@/store/app';
import { logEntries } from '@/log/log';

let host: HTMLDivElement, root: Root;
const sec = (name: string, start: number, end: number): Section => ({ name, start, end, e: 0.5, color: '#fff' });
/** 120 BPM, 30 s, 60 beats; VERSE and CHORUS 2 start 30 ms before their bar lines (beats 16 and 32). */
function analysis(): Analysis {
  const f = new Float32Array(900).fill(0.5);
  return { dur: 30, sr: 44100, bpm: 120, beatDur: 0.5, totalBeats: 60, beats: [0], downbeats: [0],
    C: { full: f, low: f, bass: f, mid: f, high: f, pitch: f, energy: f, brightness: f, vocal: f, density: f },
    flux: f, wpk: f, pitchData: f, events: { KICK: [], SNARE: [], HAT: [] }, allEvents: [], bassNotes: [],
    sections: [sec('INTRO', 0, 7.97), sec('VERSE', 7.97, 15.97), sec('CHORUS 2', 15.97, 30)] } as Analysis;
}
function Harness() {
  useKeyboard();
  return <div data-panel-key="keyframes"><div data-kf>KEYFRAMES</div></div>;
}
function press(key: string, init: KeyboardEventInit = {}, target: Element = document.body) {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init });
  act(() => { target.dispatchEvent(event); });
  return event;
}
const dim = () => E.kfTracks[0];
const lastLogId = () => logEntries().at(-1)?.id ?? 0;
const msgsSince = (mark: number) => logEntries().filter((e) => e.id > mark).map((e) => e.msg);

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  clearHistory();
  songDataFor('view-keys').analysis = analysis();
  setActiveSong('view-keys');
  E.kfZoom = 1; E.kfOff = 0; E.kfScrollY = 0; E.kfSolo = null;
  setNotes([]);
  E.kfTracks = [{ id: 'dim', name: 'Dimmer', addr: '/dim', color: '#ff4d8f', smooth: false, keys: [[6, 0.2, 'linear'], [12, 0.8, 'linear'], [18, 0.4, 'linear']] as KfPoint[] }] as KfTrack[];
  songDataFor('view-keys').kfTracks = E.kfTracks;
  E.paramGroups = []; songDataFor('view-keys').paramGroups = [];
  kfUi.multi = new Set(); kfUi.keySel = null;
  setKfPrefs({ kfGrid: '1/2', kfSnap: true, kfFollow: false });
  useApp.setState({ ready: true, kfSnap: true, kfSel: 'dim', kfSelAuto: false, kfMenu: null, kfDraw: false, settingsOpen: false });
  useTransport.setState({ playing: false, dur: 30, loopA: null, loopB: null, loopOn: false });
  seekTo(0);
  useProject.setState({ dirty: false });
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host);
  act(() => { root.render(<Harness />); });
  act(() => { host.querySelector('[data-kf]')!.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true })); });
});
afterEach(() => {
  pause();
  act(() => { root.unmount(); }); host.remove();
  setKfPrefs({ kfSnap: true });
  vi.restoreAllMocks();
});

describe('Z frames', () => {
  it('three selected keys: their span with 10 % on each side, kept from the page — no undo step, no unsaved mark', () => {
    kfUi.multi = new Set(dim().keys);
    const mark = lastLogId();
    expect(press('z').defaultPrevented).toBe(true);
    expect(E.kfZoom).toBeCloseTo(60 / 14.4, 9);
    expect(E.kfOff).toBeCloseTo(4.8, 9);
    expect(msgsSince(mark)).toEqual(['view · framed 3 keys · bars 2–5']);
    expect(undoDepth()).toBe(0);
    expect(useProject.getState().dirty).toBe(false);
  });

  it('one key: four beats at least; Z (Caps Lock or Shift) works the same; a held Z frames once', () => {
    kfUi.keySel = { trId: 'dim', i: 1, key: dim().keys[1] };
    press('Z', { shiftKey: true });
    expect(60 / E.kfZoom).toBeCloseTo(4.8, 9);
    E.kfZoom = 1; E.kfOff = 0;
    press('z', { repeat: true });
    expect(E.kfZoom).toBe(1);
  });

  it('no selection: the loop; no loop: the section under the playhead; nothing: the whole song', () => {
    useTransport.setState({ loopA: 2, loopB: 4 });
    press('z');
    expect(E.kfZoom).toBeCloseTo(60 / 4.8, 9);                         // beats 4 … 8: at least four beats
    useTransport.setState({ loopA: null, loopB: null });
    seekTo(10);                                                         // beat 20, VERSE (16 … 32)
    const mark = lastLogId();
    press('z');
    expect(msgsSince(mark)).toEqual(['view · framed VERSE (bars 5–8)']);
    expect(E.kfOff).toBeCloseTo(24 - 9.6, 9);
    songDataFor('view-keys').analysis!.sections = [];
    press('z');
    expect(E.kfZoom).toBe(1);
    expect(E.kfOff).toBe(0);
  });
});

describe('PgDn / PgUp', () => {
  it('paused: PgDn moves the playhead to the next section\'s bar line and pages the view — kept from the page, no step, no unsaved mark', () => {
    E.kfZoom = 8;
    const ev = press('PageDown');
    expect(ev.defaultPrevented).toBe(true);
    expect(now()).toBeCloseTo(8, 9);                                   // beat 16 — not VERSE's own 7.97 s
    expect(E.kfOff).toBeCloseTo(15.25, 9);
    expect(press('PageDown').defaultPrevented).toBe(true);
    expect(now()).toBeCloseTo(16, 9);
    expect(press('PageUp').defaultPrevented).toBe(true);
    expect(now()).toBeCloseTo(8, 9);
    expect(undoDepth()).toBe(0);
    expect(useProject.getState().dirty).toBe(false);
  });

  it('at the last section PgDn logs and is left to the page', () => {
    seekTo(20);                                                         // beat 40, in CHORUS 2 — the last
    const mark = lastLogId();
    const ev = press('PageDown');
    expect(ev.defaultPrevented).toBe(false);
    expect(now()).toBe(20);
    expect(msgsSince(mark)).toEqual(['no section after this']);
  });

  it('playing: only the view moves — the playhead plays on', () => {
    seekTo(1);
    play();
    E.kfZoom = 8; E.kfOff = 0;
    const mark = lastLogId();
    expect(press('PageDown').defaultPrevented).toBe(true);
    expect(E.kfOff).toBeCloseTo(15.25, 9);
    expect(now()).toBeLessThan(2);
    expect(msgsSince(mark)).toEqual(['view › VERSE · bar 5 (the playhead plays on)']);
  });
});

describe('G switches SNAP', () => {
  it('with a log line naming the grid, kept as the device\'s habit — no step, no unsaved mark', () => {
    setKfPrefs({ kfGrid: '1/4' });
    const mark = lastLogId();
    press('g');
    expect(useApp.getState().kfSnap).toBe(false);
    expect(usePrefs.getState().kfSnap).toBe(false);
    press('G', { shiftKey: true });
    expect(useApp.getState().kfSnap).toBe(true);
    expect(usePrefs.getState().kfSnap).toBe(true);
    expect(msgsSince(mark)).toEqual(['SNAP off — free placement (the 1/1000-beat grid)', 'SNAP on · ¼ BEAT grid']);
    press('g', { repeat: true });
    expect(useApp.getState().kfSnap).toBe(true);
    expect(undoDepth()).toBe(0);
    expect(useProject.getState().dirty).toBe(false);
  });
});
