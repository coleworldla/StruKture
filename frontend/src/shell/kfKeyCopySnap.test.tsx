/**
 * 0.25.0 — the KEY dialog's 'Copy N keys' and 'Cut N keys' copy under SNAP as Ctrl-C / Edit › Copy do (the final
 * review's canvas-ux finding): the clip's span and SAME-PLACE offset are measured against the sections as the band draws
 * them. Without SNAP handed over they were measured against the sections' raw starts, so on a FATHOM-like song — every
 * section starting 0.4 beat before its bar line — a bar-aligned phrase copied from the dialog and pasted into a section
 * range landed 0.4 beat late, replacing the lane's own keys on the bar.
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { KfMenu } from './KfMenus';
import { useKeyboard } from './useKeyboard';
import { rangeSpanOf, runEditMenu } from './editCommands';
import { useApp } from '@/store/app';
import { allSongData, E, setActiveSong, songDataFor, type KfPoint } from '@/engine/state';
import type { Analysis, Section } from '@/engine/analysis';
import { kfUi, setKfRange } from '@/engine/drawKf';
import { pasteRangeInto } from '@/engine/keyframes';
import { clearHistory, undoDepth } from '@/engine/notes';
import { pause, seekTo, useTransport } from '@/engine/clock';
import { clearLog } from '@/log/log';

let root: Root | undefined;
let host: HTMLDivElement | undefined;

const sec = (name: string, start: number, end: number): Section => ({ name, start, end, e: 0.5, color: '#abcdef' });
/** 180 BPM, Beat 1 at 2.1333 s: bar lines at 2.4 + 4n; CHORUS starts at raw beat 18 (bar 18.4), CHORUS 2 at 90 (bar 90.4). */
function fathom(): Analysis {
  const f = new Float32Array(10).fill(0.5);
  return {
    dur: 72, sr: 44100, bpm: 180, beatDur: 60 / 180, totalBeats: 216, beats: [0], downbeats: [0], tempoMap: [{ start: 0, bpm: 180, anchor: 2.1333 }],
    C: { full: f, low: f, bass: f, mid: f, high: f, pitch: f, energy: f, brightness: f, vocal: f, density: f },
    flux: f, wpk: f, pitchData: f, events: { KICK: [], SNARE: [], HAT: [] }, allEvents: [], bassNotes: [],
    sections: [sec('INTRO', 0, 6), sec('CHORUS', 6, 18), sec('VERSE', 18, 30), sec('CHORUS 2', 30, 42), sec('OUTRO', 42, 72)],
  } as Analysis;
}
const r3 = (b: number) => Math.round(b * 1000) / 1000;
/** DIM: a key on every bar line 18.4 … 186.4 (values that never repeat a bar), then 216. */
function dimKeys(): KfPoint[] {
  const ks: KfPoint[] = [[0, 0.1, 'linear']];
  for (let b = 18.4, i = 0; b <= 186.4 + 1e-9; b += 4, i++) ks.push([r3(b), r3(0.05 + ((i * 37) % 90) / 100), 'linear']);
  ks.push([216, 0.5]);
  return ks;
}
const dim = () => E.kfTracks[0];
/** DIM's keys 22.4, 26.4 and 30.4 selected — a bar-aligned phrase four bars into CHORUS — the dialog's key the first. */
function selectPhrase(): KfPoint {
  const keys = dim().keys.filter((k) => k[0] >= 22.4 - 1e-9 && k[0] <= 30.4 + 1e-9);
  kfUi.keySel = null;
  kfUi.multi = new Set(keys);
  return keys[0];
}
function Host() { useKeyboard(); return <KfMenu />; }
function click(el: Element) { act(() => { (el as HTMLElement).click(); }); }
function item(text: string): HTMLElement {
  const found = [...document.querySelectorAll<HTMLElement>('.kfmenu .item')].find((i) => (i.textContent ?? '').includes(text));
  if (!found) throw new Error(`no item "${text}"`);
  return found;
}
/** The clipboard pasted ONCE into CHORUS 2 (90.4–126.4, the section on its bar lines) as Ctrl-V does; DIM's beats there after. */
function pasteIntoChorus2(): number[] {
  expect(setKfRange({ from: 90.4, to: 126.4, label: 'CHORUS 2', source: 'section' })).toBe(true);
  act(() => { pasteRangeInto(rangeSpanOf(kfUi.range!), 'once', [dim()], dim(), useApp.getState().kfSnap); });
  setKfRange(null);
  return dim().keys.filter((k) => k[0] >= 90.4 && k[0] <= 126.4).map((k) => k[0]);
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  clearHistory();
  clearLog();
  allSongData().clear();
  useApp.setState({ songs: [], ready: true, kfSnap: true, kfSel: 'dim', kfSelAuto: false, kfMenu: null, kfDraw: false, midiLearn: null, settingsOpen: false });
  const d = songDataFor('fathom-copy');
  d.analysis = fathom();
  d.kfTracks = [{ id: 'dim', name: 'DIM', addr: '', color: '#fff', smooth: false, keys: dimKeys() }];
  d.paramGroups = [];
  d.cues = [];
  setActiveSong('fathom-copy');
  E.kfSolo = null; E.kfZoom = 1; E.kfOff = 0;
  kfUi.multi = new Set(); kfUi.keySel = null; kfUi.range = null;
  useTransport.setState({ playing: false, loopA: null, loopB: null, loopOn: false });
  seekTo(0);
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host);
  act(() => { root!.render(<Host />); });
});
afterEach(() => {
  pause();
  if (root) act(() => { root!.unmount(); });
  root = undefined; host?.remove(); host = undefined;
  useApp.setState({ kfMenu: null });
  kfUi.range = null;
  vi.restoreAllMocks(); vi.unstubAllGlobals();
});

describe('the KEY dialog copies with SNAP, as Ctrl-C does', () => {
  it('Copy 3 keys and Edit › Copy of the same bar-aligned phrase paste to the same beats into CHORUS 2 — on the bar, not 0.4 beat late', () => {
    // Edit › Copy (Ctrl-C's path: copyKeys with SNAP), pasted into CHORUS 2 — four bars in, as far as it was into CHORUS
    selectPhrase();
    act(() => { runEditMenu('copy'); });
    const byCtrlC = pasteIntoChorus2();
    expect(byCtrlC.slice(0, 6)).toEqual([90.4, 94.4, 94.4, 98.4, 102.4, 102.4]);
    // the same phrase by the KEY dialog, on the lane as it was
    act(() => { dim().keys = dimKeys(); });
    const key = selectPhrase();
    act(() => { useApp.getState().setKfMenu({ x: 40, y: 40, from: 'canvas', target: 'key', trId: 'dim', key }); });
    click(item('Copy 3 keys'));
    expect(useApp.getState().kfMenu).toBeNull();
    expect(pasteIntoChorus2()).toEqual(byCtrlC);
  });

  it('Cut 3 keys takes the phrase out in one undo step, and pastes where Edit › Copy\'s clip does', () => {
    selectPhrase();
    act(() => { runEditMenu('copy'); });
    const byCtrlC = pasteIntoChorus2();
    act(() => { dim().keys = dimKeys(); });
    clearHistory();
    const key = selectPhrase();
    act(() => { useApp.getState().setKfMenu({ x: 40, y: 40, from: 'canvas', target: 'key', trId: 'dim', key }); });
    click(item('Cut 3 keys'));
    expect(undoDepth()).toBe(1);
    expect(dim().keys.some((k) => k[0] >= 22.4 && k[0] <= 30.4)).toBe(false);
    expect(kfUi.multi.size).toBe(0);
    expect(pasteIntoChorus2()).toEqual(byCtrlC);
  });
});
