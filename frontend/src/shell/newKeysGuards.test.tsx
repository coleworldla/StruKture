/**
 * 0.24.0 — the new KEYFRAMES keys keep 0.23.1's guards. Z, 1–5, Ctrl+↑, PgDn, Ctrl+Shift+V and Ctrl+Y do nothing to the
 * lanes, the view or the playhead behind an app dialog (Settings, KEYBOARD SHORTCUTS… — the app's scrim), behind the
 * BPM / BEAT GRID editor (an aria-modal dialog outside any scrim), with the right-click dialog open (it holds keys by
 * reference), in a focused field (a BEAT field: the keys are the field's own), and — all but the redo — with KEYFRAMES
 * closed (a selection left in a closed panel is nobody's to edit). Nothing is kept from the page then either: PgDn
 * still scrolls where it would.
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useKeyboard } from './useKeyboard';
import { keyBursts } from './keyBursts';
import { E, setActiveSong, setNotes, songDataFor, type KfPoint, type KfTrack } from '@/engine/state';
import type { Analysis, Section } from '@/engine/analysis';
import { kfUi } from '@/engine/drawKf';
import { copyEase } from '@/engine/easeClip';
import { clearHistory, pushUndo, redoDepth, undo, undoDepth } from '@/engine/notes';
import { now, pause, seekTo, useTransport } from '@/engine/clock';
import { useApp, type KfMenuState } from '@/store/app';

let host: HTMLDivElement, root: Root;
let showKeyframes = true;
const sec = (name: string, start: number, end: number): Section => ({ name, start, end, e: 0.5, color: '#fff' });
function analysis(): Analysis {
  const f = new Float32Array(900).fill(0.5);
  return { dur: 30, sr: 44100, bpm: 120, beatDur: 0.5, totalBeats: 60, beats: [0], downbeats: [0],
    C: { full: f, low: f, bass: f, mid: f, high: f, pitch: f, energy: f, brightness: f, vocal: f, density: f },
    flux: f, wpk: f, pitchData: f, events: { KICK: [], SNARE: [], HAT: [] }, allEvents: [], bassNotes: [],
    sections: [sec('INTRO', 0, 8), sec('VERSE', 8, 16), sec('CHORUS', 16, 30)] } as Analysis;
}
function Harness() {
  useKeyboard();
  return <>
    {showKeyframes && <div data-panel-key="keyframes"><div data-kf>KEYFRAMES</div><input data-beat aria-label="BEAT" /></div>}
    <div data-panel-key="waveform"><div data-wf>WAVEFORM</div></div>
  </>;
}
function press(key: string, init: KeyboardEventInit = {}, target: Element = document.body) {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init });
  act(() => { target.dispatchEvent(event); });
  return event;
}
const dim = () => E.kfTracks[0];

/** The keys under test, each with what it would do given the chance (the setup below gives every one something to do). */
const KEYS: [name: string, key: string, init: KeyboardEventInit][] = [
  ['Z', 'z', {}],
  ['4', '4', {}],
  ['Ctrl+↑', 'ArrowUp', { ctrlKey: true }],
  ['PgDn', 'PageDown', {}],
  ['Ctrl+Shift+V', 'V', { ctrlKey: true, shiftKey: true }],
  ['Ctrl+Y', 'y', { ctrlKey: true }],
];

/** Everything a key could change: the lanes, the view, the playhead, both stacks. */
function state() {
  return JSON.stringify({ keys: E.kfTracks, zoom: E.kfZoom, off: E.kfOff, t: now(), undo: undoDepth(), redo: redoDepth() });
}

function mount() {
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host);
  act(() => { root.render(<Harness />); });
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  showKeyframes = true;
  clearHistory();
  songDataFor('new-keys-guards').analysis = analysis();
  setActiveSong('new-keys-guards');
  setNotes([]);
  E.kfTracks = [{ id: 'dim', name: 'Dimmer', addr: '/dim', color: '#ff4d8f', smooth: false, keys: [[6, 0.2, 'linear'], [12, 0.8, 'linear'], [18, 0.4, 'linear']] as KfPoint[] }] as KfTrack[];
  songDataFor('new-keys-guards').kfTracks = E.kfTracks;
  E.paramGroups = []; songDataFor('new-keys-guards').paramGroups = [];
  E.kfSolo = null; E.kfScrollY = 0;
  E.kfZoom = 4; E.kfOff = 30;                                          // Z would frame, PgDn would page
  keyBursts.nudge = null; keyBursts.bend = null;
  useApp.setState({ ready: true, kfSnap: true, kfSel: 'dim', kfSelAuto: false, kfMenu: null, kfDraw: false, settingsOpen: false });
  useTransport.setState({ playing: false, dur: 30, loopA: null, loopB: null, loopOn: false });
  seekTo(0);                                                            // PgDn would seek to VERSE
  // a redo waiting (Ctrl+Y would redo it), an ease copied (Ctrl+Shift+V would paste it), two keys selected (4 and
  // Ctrl+↑ would set their segment)
  pushUndo(); dim().keys[2][1] = 0.9; undo();
  copyEase([0, 0, 'easeout'], { smooth: false });
  kfUi.keySel = null; kfUi.multi = new Set(dim().keys.slice(0, 2));
});
afterEach(() => {
  pause();
  act(() => { root.unmount(); }); host.remove();
  document.querySelectorAll('.st-scrim, [aria-modal="true"]').forEach((el) => el.remove());
  vi.restoreAllMocks();
});

describe('each new key acts with KEYFRAMES in front (the guards below are not vacuous)', () => {
  it.each(KEYS)('%s changes something', (_n, key, init) => {
    mount();
    act(() => { host.querySelector('[data-kf]')!.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true })); });
    const before = state();
    expect(press(key, init).defaultPrevented).toBe(true);
    expect(state()).not.toBe(before);
  });
});

describe('…and does nothing, kept from nobody, behind or beside what owns the key', () => {
  const cases: [what: string, arrange: () => Element][] = [
    ['behind an app dialog (.st-scrim)', () => { const s = document.createElement('div'); s.className = 'st-scrim'; document.body.appendChild(s); return document.body; }],
    ['behind the BPM editor ([aria-modal])', () => { const m = document.createElement('div'); m.setAttribute('aria-modal', 'true'); document.body.appendChild(m); return document.body; }],
    ['with the right-click dialog open', () => { act(() => { useApp.setState({ kfMenu: { kind: 'key' } as unknown as KfMenuState }); }); return document.body; }],
    ['in a focused BEAT field', () => { const f = host.querySelector<HTMLInputElement>('[data-beat]')!; f.focus(); return f; }],
  ];
  for (const [what, arrange] of cases) {
    it.each(KEYS)(`%s ${what}`, (_n, key, init) => {
      mount();
      act(() => { host.querySelector('[data-kf]')!.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true })); });
      const target = arrange();
      const before = state();
      const ev = press(key, init, target);
      expect(ev.defaultPrevented).toBe(false);
      expect(state()).toBe(before);
    });
  }

  it.each(KEYS.filter(([n]) => n !== 'Ctrl+Y'))('%s with KEYFRAMES closed (the panel last pressed in is gone)', (_n, key, init) => {
    mount();
    act(() => { host.querySelector('[data-kf]')!.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true })); });
    showKeyframes = false;
    act(() => { root.render(<Harness />); });
    expect(document.querySelector('[data-panel-key="keyframes"]')).toBeNull();
    const before = state();
    const ev = press(key, init);
    expect(ev.defaultPrevented).toBe(false);
    expect(state()).toBe(before);
  });

  it('Ctrl+Y with KEYFRAMES closed redoes, as Ctrl+Z undoes from any panel — the Edit menu\'s action, not a KEYFRAMES key', () => {
    showKeyframes = false;
    mount();
    act(() => { host.querySelector('[data-wf]')!.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true })); });
    expect(press('y', { ctrlKey: true }).defaultPrevented).toBe(true);
    expect(dim().keys[2][1]).toBe(0.9);
    expect(redoDepth()).toBe(0);
  });

  it('PgDn from another panel in front is left to the page: no seek, no view change', () => {
    mount();
    act(() => { host.querySelector('[data-wf]')!.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true })); });
    const before = state();
    expect(press('PageDown').defaultPrevented).toBe(false);
    expect(state()).toBe(before);
  });
});
