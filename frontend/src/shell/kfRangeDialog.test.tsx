/**
 * 0.25.0 — the RANGE dialog (KfMenu's target 'range', shell/KfRangeBody.tsx) and the LANE / KEY items that go with it.
 * With a range: COPY / CUT / PASTE ONCE / PASTE — REPEAT TO FILL, CLEAR LINE / HOLD, MOVE TO / COPY TO a section at the
 * same place in it (or the playhead's bar), 'LANE › <name>' and letting go of the range. Without one: the section under
 * the click, the loop, the stretch between two cues and the whole song as a range, and a paste into that section. Every
 * write is ONE undo step, nothing is ever selected by it, and the range stays (MOVE takes it along). The LANE dialog
 * picks its section as a range and pastes into it; the KEY dialog's 'Duplicate at the playhead' is a run paste
 * (keyframes.duplicateRunAt) that selects what it wrote. The song is FATHOM-like: 180 BPM, Beat 1 at 2.1333 s, the
 * analysis' section starts 0.4 beat before their bar lines.
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { KfMenu } from './KfMenus';
import { KfRangeBody, rangeLabelOf as reexported } from './KfRangeBody';
import { editRedo, editUndo } from './editCommands';
import { setKfPrefs, usePrefs, DEFAULT_KF_MOVES } from '@/persist/prefs';
import { useApp, type KfMenuState } from '@/store/app';
import { allSongData, E, setActiveSong, songDataFor, type KfPoint, type KfTrack } from '@/engine/state';
import type { Analysis, Section } from '@/engine/analysis';
import { kfUi, rangeLabelOf, setKfRange } from '@/engine/drawKf';
import { copyRange, hasRangeClip, visibleRangeLanes } from '@/engine/keyframes';
import { sectionSpans } from '@/engine/kfGen/anchors';
import { songBarCounter } from '@/engine/tempoMap';
import { sampleKeys } from '@/engine/parameterEvaluation';
import { clearHistory, undoDepth } from '@/engine/notes';
import { pause, seekTo, useTransport } from '@/engine/clock';
import { clearLog, logEntries } from '@/log/log';

let root: Root | undefined;
let host: HTMLDivElement | undefined;

const sec = (name: string, start: number, end: number): Section => ({ name, start, end, e: 0.5, color: '#abcdef' });
/**
 * 72 s at 180 BPM = 216 beats, downbeats at 2.4 + 4n (Beat 1 at 2.1333 s = beat 6.4). The analysis puts every section
 * start 0.4 beat before its bar line: INTRO 0, CHORUS 18, VERSE 54, CHORUS 2 90, CHORUS 3 126, CHORUS 3 B 162, OUTRO 186,
 * CHORUS 4 210 (raw beats) — drawn with SNAP at 2.4, 18.4, 54.4, 90.4, 126.4, 162.4, 186.4, 210.4. CHORUS 3's B half
 * belongs to its occurrence (to 186.4); CHORUS 4 is 5.6 beats to the song's end.
 */
function fathom(): Analysis {
  const f = new Float32Array(10).fill(0.5);
  return {
    dur: 72, sr: 44100, bpm: 180, beatDur: 60 / 180, totalBeats: 216, beats: [0], downbeats: [0], tempoMap: [{ start: 0, bpm: 180, anchor: 2.1333 }],
    C: { full: f, low: f, bass: f, mid: f, high: f, pitch: f, energy: f, brightness: f, vocal: f, density: f },
    flux: f, wpk: f, pitchData: f, events: { KICK: [], SNARE: [], HAT: [] }, allEvents: [], bassNotes: [],
    sections: [sec('INTRO', 0, 6), sec('CHORUS', 6, 18), sec('VERSE', 18, 30), sec('CHORUS 2', 30, 42), sec('CHORUS 3', 42, 54),
      sec('CHORUS 3 B', 54, 62), sec('OUTRO', 62, 70), sec('CHORUS 4', 70, 72)],
  } as Analysis;
}

/** DIM: straight keys every 4 beats on the bar lines, 18.4 … 186.4 (values that never repeat a bar), then 216. */
function dimKeys(): KfPoint[] {
  const ks: KfPoint[] = [[0, 0.1, 'linear']];
  for (let b = 18.4, i = 0; b <= 186.4 + 1e-9; b += 4, i++) ks.push([Math.round(b * 1000) / 1000, Math.round((0.05 + ((i * 37) % 90) / 100) * 1000) / 1000, 'linear']);
  ks.push([216, 0.5]);
  return ks;
}
/** HUE (a smooth lane): cuts on both edges of CHORUS 2 (90.399 → 90.4 and 126.4 → 126.401), eased keys inside. */
const hueKeys = (): KfPoint[] => [[0, 0.3, 'linear'], [40, 0.4, 'linear'], [90.399, 0.2, 'linear'], [90.4, 0.8, 'smooth'], [100, 0.5, 'smooth'], [110, 0.9, 'linear'],
  [120, 0.1, 'linear'], [126.4, 0.3, 'linear'], [126.401, 0.7, 'linear'], [150, 0.6, 'linear'], [200, 0.2]];
/** ZOOM (a smooth lane, modes left to its default): a key every 8 beats. */
const zoomKeys = (): KfPoint[] => Array.from({ length: 28 }, (_, i): KfPoint => [i * 8, Math.round((0.2 + ((i * 53) % 70) / 100) * 1000) / 1000]);

const lane = (id: string, name: string, smooth: boolean, keys: KfPoint[]): KfTrack => ({ id, name, addr: '', color: '#fff', smooth, keys });
const dim = () => E.kfTracks[0];
const hue = () => E.kfTracks[1];
const zoom = () => E.kfTracks[2];
const r3 = (b: number) => Math.round(b * 1000) / 1000;
const msgs = () => logEntries().filter((e) => e.src === 'keyframes').map((e) => e.msg);
const allMsgs = () => logEntries().map((e) => e.msg);
const A = () => E.A!;

function render() {
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host);
  act(() => { root!.render(<KfMenu />); });
}
function open(m: Partial<KfMenuState> & Pick<KfMenuState, 'target' | 'trId'>) {
  act(() => { useApp.getState().setKfMenu({ x: 40, y: 40, from: 'canvas', ...m }); });
}
const dialog = () => document.querySelector<HTMLElement>('.kfmenu');
const caption = () => dialog()?.querySelector('.cap')?.textContent ?? '';
function click(el: Element) { act(() => { (el as HTMLElement).click(); }); }
function item(text: string): HTMLElement {
  const found = [...document.querySelectorAll<HTMLElement>('.kfmenu .item')].find((i) => (i.textContent ?? '').includes(text));
  if (!found) throw new Error(`no item "${text}" in the dialog: ${[...document.querySelectorAll('.kfmenu .item')].map((i) => i.textContent).join(' | ')}`);
  return found;
}
const items = () => [...document.querySelectorAll<HTMLElement>('.kfmenu .item')].map((i) => i.textContent ?? '');
/** The chip `label` in the row captioned `cap`. */
function chip(cap: string, label: string): HTMLElement {
  const row = [...document.querySelectorAll<HTMLElement>('.kfmenu .kfm-row')].find((r) => r.querySelector('.kfm-rcap')?.textContent === cap);
  if (!row) throw new Error(`no row "${cap}" in the dialog`);
  const found = [...row.querySelectorAll<HTMLElement>('.kfm-chip')].find((c) => c.textContent === label);
  if (!found) throw new Error(`no chip "${label}" in the row "${cap}": ${[...row.querySelectorAll('.kfm-chip')].map((c) => c.textContent).join(' | ')}`);
  return found;
}
const bars = (from: number, to: number) => rangeLabelOf({ from, to, label: '' }, A());
const range = () => kfUi.range && { from: kfUi.range.from, to: kfUi.range.to, label: kfUi.range.label, source: kfUi.range.source };
const keysJson = () => E.kfTracks.map((t) => JSON.stringify(t.keys));

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  clearHistory();
  clearLog();
  allSongData().clear();
  useApp.setState({ songs: [], ready: true, kfSnap: true, kfSel: 'dim', kfMenu: null });
  const d = songDataFor('fathom-range');
  d.analysis = fathom();
  d.kfTracks = [lane('dim', 'DIM', false, dimKeys()), lane('hue', 'HUE', true, hueKeys()), lane('zoom', 'ZOOM', true, zoomKeys())];
  d.paramGroups = [];
  setActiveSong('fathom-range');
  E.cues = [];
  E.kfSolo = null; E.kfZoom = 1; E.kfOff = 0;
  kfUi.multi = new Set(); kfUi.keySel = null; kfUi.range = null;
  setKfPrefs({ kfMoves: { ...DEFAULT_KF_MOVES } });
  useTransport.setState({ playing: false, loopA: null, loopB: null, loopOn: false });
  seekTo(0);
  render();
});
afterEach(() => {
  pause();
  if (root) act(() => { root!.unmount(); });
  root = undefined; host?.remove(); host = undefined;
  useApp.setState({ kfMenu: null });
  kfUi.range = null;
  setKfPrefs({ kfMoves: { ...DEFAULT_KF_MOVES } });
  vi.restoreAllMocks(); vi.unstubAllGlobals();
});

describe('the fixture', () => {
  it('draws the sections on their bar lines with SNAP, and CHORUS 3 carries its B half', () => {
    const spans = sectionSpans(A(), true);
    expect(spans.map((s) => s.from)).toEqual([2.4, 18.4, 54.4, 90.4, 126.4, 162.4, 186.4, 210.4]);
    expect(spans[4].occTo).toBe(186.4);
    expect(visibleRangeLanes().map((t) => t.id)).toEqual(['dim', 'hue', 'zoom']);
    expect(reexported).toBe(rangeLabelOf);                              // KfRangeBody hands on drawKf's own
  });
});

describe('KfMenu dispatches the RANGE dialog before any lane lookup', () => {
  it('a RANGE dialog on no lane (trId \'\') survives the gone-check — without a range and with one; nothing to paste is not offered', () => {
    // (the clipboard is the module's for the whole file: this runs before anything is copied)
    open({ target: 'range', trId: '', beat: 100 });
    expect(useApp.getState().kfMenu).not.toBeNull();
    expect(dialog()).not.toBeNull();
    expect(caption()).toBe('RANGE · NONE YET');
    expect(items().some((t) => t.includes('Paste into'))).toBe(false);
    open({ target: 'lane', trId: 'dim', beat: 100 });
    expect(items().some((t) => t.includes('Paste into'))).toBe(false);
    act(() => { setKfRange({ from: 90.4, to: 126.4, label: 'CHORUS 2', source: 'section' }); });
    open({ target: 'range', trId: '', beat: 100 });
    expect(useApp.getState().kfMenu?.target).toBe('range');
    expect(caption()).toBe(`RANGE · CHORUS 2 · ${bars(90.4, 126.4).toUpperCase()} · 3 LANES`);
    expect(dialog()!.querySelector('.cap')!.getAttribute('title')).toBe('the lanes it acts on: DIM, HUE, ZOOM');
    const chips = [...document.querySelectorAll('.kfmenu .kfm-chip')].map((c) => c.textContent);
    expect(chips.slice(0, 4)).toEqual(['COPY', 'CUT', 'LINE', 'HOLD']);   // CLIPBOARD, then CLEAR: no PASTE with nothing copied
    // (a lane the click was on that is gone does not close it either: it only names that lane)
    open({ target: 'range', trId: 'no-such-lane', beat: 100 });
    expect(dialog()).not.toBeNull();
    expect(items().some((t) => t.includes('LANE ›'))).toBe(false);
  });

  it('the `extra` slot (wave 3\'s TIME row) comes after the MOVE TO / COPY TO rows, before the items', () => {
    act(() => { setKfRange({ from: 90.4, to: 126.4, label: 'CHORUS 2', source: 'section' }); });
    const h = document.createElement('div'); document.body.appendChild(h);
    const r2 = createRoot(h);
    act(() => { r2.render(<KfRangeBody m={{ x: 0, y: 0, target: 'range', trId: 'dim', from: 'canvas', beat: 100 }} close={() => undefined} extra={<div className="xtra">TIME</div>} />); });
    const order = [...h.children].map((el) => el.querySelector(':scope > .kfm-rcap')?.textContent ?? el.className);
    expect(order).toEqual(['cap', 'CLIPBOARD', 'CLEAR', 'MOVE TO · SAME PLACE', 'COPY TO · SAME PLACE', 'xtra', 'kfm-sep', 'item', 'item']);
    act(() => { r2.unmount(); }); h.remove();
  });

  it('a RANGE sub-body with no range closes — it works on the range (wave 3 opens it with one: kfMenusMoves.test)', () => {
    open({ target: 'range', trId: '', beat: 100, sub: 'loop' });
    expect(useApp.getState().kfMenu).toBeNull();
    expect(dialog()).toBeNull();
  });
});

describe('with a range: the clipboard', () => {
  it('COPY, then a range on CHORUS 3, then PASTE ONCE writes every visible lane in ONE undo step; undo / redo; nothing selected; the range stays', () => {
    // CHORUS 2 picked from the dialog without a range: on its bar lines, and the log says what SNAP did
    open({ target: 'range', trId: '', beat: 100 });
    click(item(`Select range: CHORUS 2 (${bars(90.4, 126.4)})`));
    expect(useApp.getState().kfMenu).toBeNull();
    expect(range()).toEqual({ from: 90.4, to: 126.4, label: 'CHORUS 2', source: 'section' });
    expect(msgs().at(-1)).toBe(`range · CHORUS 2 · ${bars(90.4, 126.4)} (beats 90.4–126.4) — CHORUS 2 starts 0.4 beats before its bar line; SNAP put the range on the bar (G: the section's own time)`);
    const depth0 = undoDepth();
    open({ target: 'range', trId: '', beat: 100 });
    click(chip('CLIPBOARD', 'COPY'));
    expect(useApp.getState().kfMenu).toBeNull();
    expect(hasRangeClip()).toBe(true);
    expect(undoDepth()).toBe(depth0);                                   // a copy takes no step
    expect(msgs().at(-1)).toMatch(/^range copied · CHORUS 2 · 3 lanes · \d+ keys$/);
    // CHORUS 3 from the LANE dialog, then PASTE ONCE from the RANGE dialog
    open({ target: 'lane', trId: 'dim', beat: 140 });
    click(item(`Select range: CHORUS 3 (${bars(126.4, 162.4)})`));
    expect(range()).toEqual({ from: 126.4, to: 162.4, label: 'CHORUS 3', source: 'section' });
    const before = E.kfTracks.map((t) => t.keys.slice());
    const src = dim().keys.slice();
    open({ target: 'range', trId: 'dim', beat: 140 });
    expect(caption()).toBe(`RANGE · CHORUS 3 · ${bars(126.4, 162.4).toUpperCase()} · 3 LANES`);
    click(chip('CLIPBOARD', 'PASTE ONCE'));
    expect(useApp.getState().kfMenu).toBeNull();
    expect(undoDepth()).toBe(depth0 + 1);
    E.kfTracks.forEach((t, i) => expect(JSON.stringify(t.keys), t.id).not.toBe(JSON.stringify(before[i])));
    // inside CHORUS 3: CHORUS 2's straight DIM, 36 beats on; outside, DIM as it was
    for (let x = 126.5; x < 162.4; x += 0.7) expect(sampleKeys(dim().keys, x, false)).toBeCloseTo(sampleKeys(src, x - 36, false), 12);
    for (let x = 0; x <= 126.4; x += 1.3) expect(sampleKeys(dim().keys, x, false)).toBe(sampleKeys(src, x, false));
    expect(msgs().some((t) => t.startsWith('range CHORUS 2 pasted into CHORUS 3 · 3 lanes'))).toBe(true);
    expect(kfUi.multi.size).toBe(0);
    expect(kfUi.keySel).toBeNull();
    expect(range()).toEqual({ from: 126.4, to: 162.4, label: 'CHORUS 3', source: 'section' });
    const pasted = keysJson();
    act(() => { editUndo(); });
    expect(E.kfTracks.map((t) => t.keys)).toEqual(before);
    expect(allMsgs().some((t) => t.startsWith('undo · range paste · CHORUS 3'))).toBe(true);
    expect(range()?.label).toBe('CHORUS 3');                            // (the undo put back an empty selection: the range stays)
    act(() => { editRedo(); });
    expect(keysJson()).toEqual(pasted);
    expect(kfUi.multi.size).toBe(0);
    expect(range()?.label).toBe('CHORUS 3');
  });

  it('PASTE — REPEAT TO FILL fills the range bar by bar in one step', () => {
    act(() => { setKfRange({ from: 90.4, to: 106.4, label: '', source: 'paint' }); });
    act(() => { copyRange({ from: 18.4, to: 22.4, label: 'bar 5', section: false }, visibleRangeLanes(), true); });
    open({ target: 'range', trId: '', beat: 100 });
    const labels = [...document.querySelectorAll('.kfmenu .kfm-chip')].map((c) => c.textContent);
    expect(labels.slice(0, 4)).toEqual(['COPY', 'CUT', 'PASTE ONCE', 'PASTE — REPEAT TO FILL']);
    const src = dim().keys.slice();
    const depth = undoDepth();
    click(chip('CLIPBOARD', 'PASTE — REPEAT TO FILL'));
    expect(undoDepth()).toBe(depth + 1);
    for (let x = 90.5; x < 106.4; x += 0.45) expect(sampleKeys(dim().keys, x, false)).toBeCloseTo(sampleKeys(src, 18.4 + ((x - 90.4) % 4), false), 12);
    expect(msgs().some((t) => t.startsWith('undo') === false && /^range bar 5 repeated to fill bars \d+–\d+ · 3 lanes/.test(t))).toBe(true);
    expect(kfUi.multi.size).toBe(0);
    expect(range()).toEqual({ from: 90.4, to: 106.4, label: '', source: 'paint' });
  });

  it('CUT copies and clears (LINE) in one step', () => {
    act(() => { setKfRange({ from: 90.4, to: 126.4, label: 'CHORUS 2', source: 'section' }); });
    open({ target: 'range', trId: '', beat: 100 });
    const depth = undoDepth();
    click(chip('CLIPBOARD', 'CUT'));
    expect(undoDepth()).toBe(depth + 1);
    expect(hasRangeClip()).toBe(true);
    expect(dim().keys.filter((k) => k[0] > 90.4 && k[0] < 126.4)).toEqual([]);
    expect(zoom().keys.filter((k) => k[0] > 90.4 && k[0] < 126.4)).toEqual([]);   // (its 96, 104, 112 and 120)
    expect(msgs().some((t) => t.startsWith('range cut · CHORUS 2 · 3 lanes copied'))).toBe(true);
  });
});

describe('with a range: CLEAR', () => {
  beforeEach(() => { act(() => { setKfRange({ from: 90.4, to: 126.4, label: 'CHORUS 2', source: 'section' }); }); });
  const cuts = () => hue().keys.filter((k) => [90.399, 90.4, 126.4, 126.401].includes(k[0])).map((k) => [k[0], k[1]]);

  it('LINE: one straight line between the section\'s own edge values — both edge cuts keep their beats and values', () => {
    const depth = undoDepth();
    open({ target: 'range', trId: '', beat: 100 });
    click(chip('CLEAR', 'LINE'));
    expect(useApp.getState().kfMenu).toBeNull();
    expect(undoDepth()).toBe(depth + 1);
    expect(cuts()).toEqual([[90.399, 0.2], [90.4, 0.8], [126.4, 0.3], [126.401, 0.7]]);
    expect(hue().keys.filter((k) => k[0] > 90.4 && k[0] < 126.4)).toEqual([]);
    expect(sampleKeys(hue().keys, 108.4, true)).toBeCloseTo(0.55, 12);
    expect(msgs().at(-1)).toBe('range cleared (LINE) · CHORUS 2 · 3 lanes');
    expect(range()?.label).toBe('CHORUS 2');
  });

  it('HOLD: the section\'s own first value held to its end — the exit cut\'s arriving key takes it, and the cuts stay', () => {
    open({ target: 'range', trId: '', beat: 100 });
    click(chip('CLEAR', 'HOLD'));
    expect(cuts()).toEqual([[90.399, 0.2], [90.4, 0.8], [126.4, 0.8], [126.401, 0.7]]);
    expect(hue().keys.filter((k) => k[0] > 90.4 && k[0] < 126.4)).toEqual([]);
    expect(msgs().at(-1)).toBe('range cleared (HOLD) · CHORUS 2 · 3 lanes');
  });
});

describe('with a range: MOVE TO / COPY TO', () => {
  // bars 5–8 of CHORUS 2: 16 beats into it
  beforeEach(() => { act(() => { setKfRange({ from: 106.4, to: 122.4, label: '', source: 'paint' }); }); });

  it('offers every other non-empty section by name (+B when its B half belongs to it), the range\'s own left out', () => {
    open({ target: 'range', trId: '', beat: 110 });
    const move = [...document.querySelectorAll('.kfmenu .kfm-row')].find((r) => r.querySelector('.kfm-rcap')?.textContent === 'MOVE TO · SAME PLACE')!;
    expect([...move.querySelectorAll('.kfm-chip')].map((c) => c.textContent))
      .toEqual(['INTRO', 'CHORUS', 'VERSE', 'CHORUS 3 (+B)', 'CHORUS 3 B', 'OUTRO', 'CHORUS 4', 'PLAYHEAD BAR', 'LINE', 'HOLD']);
  });

  it('MOVE TO CHORUS 3 lands bars 5–8 of CHORUS 2 on bars 5–8 of CHORUS 3 (SAME PLACE), fills the source with LINE, in one step — and the range follows', () => {
    const src = dim().keys.slice();
    const depth = undoDepth();
    open({ target: 'range', trId: '', beat: 110 });
    click(chip('MOVE TO · SAME PLACE', 'CHORUS 3 (+B)'));
    expect(useApp.getState().kfMenu).toBeNull();
    expect(undoDepth()).toBe(depth + 1);
    for (let x = 142.5; x < 158.4; x += 0.55) expect(sampleKeys(dim().keys, x, false)).toBeCloseTo(sampleKeys(src, x - 36, false), 12);
    // the source: one straight line from 106.4 to 122.4 (LINE, the default FILL)
    expect(dim().keys.filter((k) => k[0] > 106.4 && k[0] < 122.4)).toEqual([]);
    expect(range()).toEqual({ from: 142.4, to: 158.4, label: '', source: 'paint' });
    expect(kfUi.multi.size).toBe(0);
    expect(msgs().some((t) => t.startsWith(`range moved · ${bars(106.4, 122.4)} → CHORUS 3 (+B) · 3 lanes`))).toBe(true);
    act(() => { editUndo(); });
    expect(allMsgs().some((t) => t.startsWith('undo · range move → CHORUS 3 (+B)'))).toBe(true);
    expect(dim().keys).toEqual(src);
  });

  it('a whole section moved onto a whole section stays a section range, named after where it went', () => {
    act(() => { setKfRange({ from: 90.4, to: 126.4, label: 'CHORUS 2', source: 'section' }); });
    open({ target: 'range', trId: '', beat: 100 });
    click(chip('MOVE TO · SAME PLACE', 'CHORUS 3 (+B)'));
    expect(range()).toEqual({ from: 126.4, to: 162.4, label: 'CHORUS 3', source: 'section' });
  });

  it('the FILL toggle is remembered and keeps the dialog open; MOVE then holds the source', () => {
    open({ target: 'range', trId: '', beat: 110 });
    const was = dim().keys.find((k) => k[0] === 106.4)![1];              // the value the range leaves its start with
    click(chip('MOVE TO · SAME PLACE', 'HOLD'));
    expect(usePrefs.getState().kfMoves.fill).toBe('hold');
    expect(useApp.getState().kfMenu).not.toBeNull();
    expect(chip('MOVE TO · SAME PLACE', 'HOLD').classList.contains('on')).toBe(true);
    click(chip('MOVE TO · SAME PLACE', 'CHORUS 3 (+B)'));
    for (let x = 106.5; x < 122.4; x += 1.1) expect(sampleKeys(dim().keys, x, false)).toBe(was);
  });

  it('a section too short for the place is not offered: its chip is off, its title gives the reason, and a click does nothing', () => {
    open({ target: 'range', trId: '', beat: 110 });
    const short = chip('MOVE TO · SAME PLACE', 'CHORUS 4');
    expect(short.classList.contains('off')).toBe(true);
    expect(short.getAttribute('title')).toBe('CHORUS 4 is too short for bar 5 of CHORUS 2');
    const depth = undoDepth();
    const keys = keysJson();
    click(short);
    expect(undoDepth()).toBe(depth);
    expect(keysJson()).toEqual(keys);
    expect(useApp.getState().kfMenu).not.toBeNull();
    expect(chip('COPY TO · SAME PLACE', 'CHORUS 4').classList.contains('off')).toBe(true);
  });

  it('COPY TO PLAYHEAD BAR: written whole from the bar the playhead is in when clicked; the source and the range stay', () => {
    const src = dim().keys.slice();
    open({ target: 'range', trId: '', beat: 110 });
    act(() => { seekTo(181 / 3); });                                     // beat 181: its bar starts at 178.4
    click(chip('COPY TO · SAME PLACE', 'PLAYHEAD BAR'));
    for (let x = 178.5; x < 194.4; x += 0.6) expect(sampleKeys(dim().keys, x, false)).toBeCloseTo(sampleKeys(src, x - 72, false), 12);
    for (let x = 0; x <= 178.4; x += 0.9) expect(sampleKeys(dim().keys, x, false)).toBe(sampleKeys(src, x, false));
    expect(range()).toEqual({ from: 106.4, to: 122.4, label: '', source: 'paint' });
    expect(msgs().some((t) => t.startsWith(`range copied · ${bars(106.4, 122.4)} → bar `))).toBe(true);
  });

  it('PLAYHEAD BAR names no bar in its title — the playhead moved with the dialog open, the click still lands on its bar at the click', () => {
    act(() => { seekTo(110 / 3); });                                     // beat 110 when the dialog opens: bar 27 (106.4)
    open({ target: 'range', trId: '', beat: 110 });
    act(() => { seekTo(181 / 3); });                                     // beat 181 when it is clicked: its bar starts at 178.4
    for (const cap of ['MOVE TO · SAME PLACE', 'COPY TO · SAME PLACE']) {
      const title = chip(cap, 'PLAYHEAD BAR').getAttribute('title') ?? '';
      expect(title).not.toMatch(/to bar \d/);
      expect(title).toContain('to the bar at the playhead, when you click');
    }
    const barAt = songBarCounter(A());
    expect([barAt(106.4), barAt(178.4)]).toEqual([27, 45]);
    click(chip('COPY TO · SAME PLACE', 'PLAYHEAD BAR'));
    expect(msgs().some((t) => t.startsWith(`range copied · ${bars(106.4, 122.4)} → bar 45 `))).toBe(true);
  });
});

describe('without a range', () => {
  it('offers the section under the click, the loop, the cue pair around the click and the whole song — each sets the range', () => {
    useTransport.setState({ loopA: 105 / 3, loopB: 123 / 3 });            // I / O at beats 105 and 123: on the bar, 106.4 and 122.4
    E.cues = [
      { id: 'c1', t: 32, name: 'Drop', dept: 'lighting', notes: '' },    // beat 96 → its bar line 94.4
      { id: 'c2', t: 40, name: 'Out', dept: 'video', notes: '' },        // beat 120 → 118.4
      { id: 'c3', t: 60, name: 'End', dept: 'video', notes: '' },
    ];
    const pick = (text: string) => { open({ target: 'range', trId: '', beat: 100 }); click(item(text)); expect(useApp.getState().kfMenu).toBeNull(); };
    open({ target: 'range', trId: '', beat: 100 });
    // (and 'Paste into CHORUS 2' after them, with a clip: an earlier test copied one)
    expect(items().filter((t) => !t.includes('Paste into'))).toEqual([
      `▭Select range: CHORUS 2 (${bars(90.4, 126.4)})`,
      `▭Select range: the loop (${bars(106.4, 122.4)})`,
      `▭Select range: cue Drop → cue Out (${bars(94.4, 118.4)})`,
      '▭Select range: the whole song',
    ]);
    pick('Select range: CHORUS 2');
    expect(range()).toEqual({ from: 90.4, to: 126.4, label: 'CHORUS 2', source: 'section' });
    act(() => { setKfRange(null); });
    pick('Select range: the loop');
    expect(range()).toEqual({ from: 106.4, to: 122.4, label: 'the loop', source: 'loop' });
    expect(msgs().at(-1)).toBe(`range · the loop · ${bars(106.4, 122.4)} (beats 106.4–122.4) — SNAP put the range on the bar (G: the loop's own time)`);
    act(() => { setKfRange(null); });
    pick('Select range: cue Drop → cue Out');
    expect(range()).toEqual({ from: 94.4, to: 118.4, label: 'cue Drop → cue Out', source: 'cues' });
    act(() => { setKfRange(null); });
    pick('Select range: the whole song');
    expect(range()).toEqual({ from: 0, to: 216, label: 'the whole song', source: 'song' });
    expect(msgs().at(-1)).toBe(`range · the whole song · ${bars(0, 216)} (beats 0–216)`);
  });

  it('with SNAP off (G) the edges are the section\'s, the loop\'s and the cues\' own times', () => {
    act(() => { useApp.setState({ kfSnap: false }); });
    useTransport.setState({ loopA: 105 / 3, loopB: 123 / 3 });
    E.cues = [{ id: 'c1', t: 32, name: 'Drop', dept: 'lighting', notes: '' }, { id: 'c2', t: 40, name: 'Out', dept: 'video', notes: '' }];
    open({ target: 'range', trId: '', beat: 100 });
    click(item('Select range: CHORUS 2'));
    expect(range()).toEqual({ from: 90, to: 126, label: 'CHORUS 2', source: 'section' });
    expect(msgs().at(-1)).toBe(`range · CHORUS 2 · ${bars(90, 126)} (beats 90–126)`);
    act(() => { setKfRange(null); });
    open({ target: 'range', trId: '', beat: 100 });
    click(item('Select range: the loop'));
    expect(range()).toEqual({ from: 105, to: 123, label: 'the loop', source: 'loop' });
    act(() => { setKfRange(null); });
    open({ target: 'range', trId: '', beat: 100 });
    click(item('Select range: cue Drop → cue Out'));
    expect(range()).toEqual({ from: 96, to: 120, label: 'cue Drop → cue Out', source: 'cues' });
  });

  it('no loop item without both points, no cue pair outside two cues, no section in the pickup; Paste into <section> with a clip', () => {
    useTransport.setState({ loopA: 105 / 3, loopB: null });
    E.cues = [{ id: 'c1', t: 40, name: 'Out', dept: 'video', notes: '' }];
    open({ target: 'range', trId: '', beat: 1 });                      // the pickup, before INTRO's bar line
    expect(items()).toEqual(['▭Select range: the whole song']);
    act(() => { copyRange({ from: 90.4, to: 126.4, label: 'CHORUS 2', section: true }, visibleRangeLanes(), true); });
    open({ target: 'range', trId: '', beat: 140 });
    const src = dim().keys.slice();
    const depth = undoDepth();
    click(item(`Paste into CHORUS 3 (${bars(126.4, 162.4)})`));
    expect(undoDepth()).toBe(depth + 1);
    for (let x = 126.5; x < 162.4; x += 0.7) expect(sampleKeys(dim().keys, x, false)).toBeCloseTo(sampleKeys(src, x - 36, false), 12);
    expect(kfUi.range).toBeNull();                                      // a paste makes no range
    expect(kfUi.multi.size).toBe(0);
  });
});

describe('LANE › and ✕', () => {
  it('\'LANE › <name>\' switches to the LANE dialog of the lane under the click', () => {
    act(() => { setKfRange({ from: 90.4, to: 126.4, label: 'CHORUS 2', source: 'section' }); });
    open({ target: 'range', trId: 'hue', beat: 100 });
    click(item('LANE › HUE'));
    const m = useApp.getState().kfMenu!;
    expect(m.target).toBe('lane');
    expect(m.trId).toBe('hue');
    expect(caption()).toBe('HUE · 11 KEYS');
    expect(range()?.label).toBe('CHORUS 2');
  });

  it('\'✕ Clear the range (Esc)\' lets go of it — nothing in the song changes, no undo step', () => {
    act(() => { setKfRange({ from: 90.4, to: 126.4, label: 'CHORUS 2', source: 'section' }); });
    const depth = undoDepth();
    const keys = keysJson();
    open({ target: 'range', trId: '', beat: 100 });
    click(item('Clear the range (Esc)'));
    expect(kfUi.range).toBeNull();
    expect(useApp.getState().kfMenu).toBeNull();
    expect(undoDepth()).toBe(depth);
    expect(keysJson()).toEqual(keys);
  });
});

describe('the LANE dialog', () => {
  it('\'Select range: CHORUS 2\' picks the section under the click; \'Paste into CHORUS 3\' pastes the clip there once, SAME PLACE, in one step', () => {
    open({ target: 'lane', trId: 'dim', beat: 100 });
    click(item(`Select range: CHORUS 2 (${bars(90.4, 126.4)})`));
    expect(range()).toEqual({ from: 90.4, to: 126.4, label: 'CHORUS 2', source: 'section' });
    // bars 5–8 of CHORUS 2 copied: pasted into CHORUS 3 it lands on bars 5–8 of CHORUS 3
    act(() => { copyRange({ from: 106.4, to: 122.4, label: 'bars 5–8', section: false }, visibleRangeLanes(), true); });
    const src = dim().keys.slice();
    open({ target: 'lane', trId: 'dim', beat: 140 });
    const depth = undoDepth();
    click(item(`Paste into CHORUS 3 (${bars(126.4, 162.4)})`));
    expect(useApp.getState().kfMenu).toBeNull();
    expect(undoDepth()).toBe(depth + 1);
    for (let x = 142.5; x < 158.4; x += 0.55) expect(sampleKeys(dim().keys, x, false)).toBeCloseTo(sampleKeys(src, x - 36, false), 12);
    for (let x = 126.4; x <= 142.4; x += 0.8) expect(sampleKeys(dim().keys, x, false)).toBe(sampleKeys(src, x, false));
    expect(kfUi.multi.size).toBe(0);
    expect(range()?.label).toBe('CHORUS 2');
    expect(msgs().some((t) => t.startsWith('undo') === false && t.startsWith('range bars 5–8 pasted into CHORUS 3'))).toBe(true);
  });
});

describe('the KEY dialog\'s Duplicate at the playhead', () => {
  it('replaces the run span in ONE step labelled duplicate · n keys, and selects what it wrote', () => {
    const run = dim().keys.slice(3, 6);                                  // 26.4, 30.4, 34.4
    act(() => { kfUi.multi = new Set(run); });
    act(() => { seekTo(152.4 / 3); });                                   // beat 152.4: on the insert grid (SNAP)
    open({ target: 'key', trId: 'dim', key: run[0] });
    const depth = undoDepth();
    const n = dim().keys.length;
    click(item('Duplicate at the playhead'));
    expect(useApp.getState().kfMenu).toBeNull();
    expect(undoDepth()).toBe(depth + 1);
    // the copies on 152.4, 156.4, 160.4: DIM's own 154.4 and 158.4 lay inside the run and went; 150.4 and 162.4 stay
    const made = [...kfUi.multi];
    expect(made.map((k) => k[0]).sort((a, b) => a - b)).toEqual([152.4, 156.4, 160.4]);
    expect(made.every((k) => dim().keys.includes(k))).toBe(true);
    expect(made.map((k) => k[1])).toEqual(run.map((k) => k[1]));
    expect(dim().keys.some((k) => k[0] === 154.4 || k[0] === 158.4)).toBe(false);
    expect(dim().keys.some((k) => k[0] === 150.4) && dim().keys.some((k) => k[0] === 162.4)).toBe(true);
    expect(dim().keys).toHaveLength(n + 1);
    for (let x = 152.4; x <= 160.4; x += 0.5) expect(sampleKeys(dim().keys, x, false)).toBeCloseTo(sampleKeys(run.map((k) => [...k] as KfPoint), r3(x - 126), false), 12);
    clearLog();
    act(() => { editUndo(); });
    expect(allMsgs().some((t) => t.startsWith('undo · duplicate · 3 keys'))).toBe(true);
  });
});
