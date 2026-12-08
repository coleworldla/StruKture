/**
 * 0.25.0 wave 3 — the moves wired into the KEYFRAMES right-click dialog (KfMenu's sub-bodies): the KEY dialog's TIME row
 * (FREEZE at once, STUTTER ×N…) and its Loop… / Repeat… / Chase… / Filter… items, the RANGE dialog's TIME row and its
 * '✦ Open in GENERATOR', the PARAMETER dialog's 'Chase across its components…', and the LANE dialog's 'Generate into
 * <section>…' writing CUSTOM from the section's SNAPPED span and showing it as the KEYFRAMES range. A body opens in the
 * dialog, '‹ back' returns to the one it came from, its button writes ONE undo step and closes; a range source selects
 * nothing (the range stays), a selection source selects what it wrote. While a body is open the keyboard reaches only
 * Esc and Space; Esc closes it and its ghost goes; an undo closes it. The song is FATHOM-like: 180 BPM, Beat 1 at 2.1333 s,
 * the analysis' section starts 0.4 beat before their bar lines.
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { KfMenu } from './KfMenus';
import { useKeyboard } from './useKeyboard';
import { runEditMenu } from './editCommands';
import { DEFAULT_KF_MOVES, setKfPrefs } from '@/persist/prefs';
import { useApp, type KfMenuState } from '@/store/app';
import { allSongData, E, setActiveSong, songDataFor, type KfPoint, type KfTrack, type ParameterGroup } from '@/engine/state';
import type { Analysis, Section } from '@/engine/analysis';
import { kfUi, rangeLabelOf, selectKey, setKfRange } from '@/engine/drawKf';
import { applyGenerator, DEFAULT_BEHAVIOR, DEFAULT_DRUMS, DEFAULT_SHAPE, pickGenerator, setGenParam, useGenerator } from '@/engine/generator';
import { sampleKeys } from '@/engine/parameterEvaluation';
import { clearHistory, undo, undoDepth } from '@/engine/notes';
import { pause, seekTo, useTransport } from '@/engine/clock';
import { beatToSeconds } from '@/engine/tempoMap';
import { createGroup, setGroupFlag } from '@/engine/kfGroupEdits';
import { clearLog, logEntries } from '@/log/log';

let root: Root | undefined;
let host: HTMLDivElement | undefined;

const sec = (name: string, start: number, end: number): Section => ({ name, start, end, e: 0.5, color: '#abcdef' });
/**
 * 72 s at 180 BPM = 216 beats, downbeats at 2.4 + 4n. The analysis puts every section start 0.4 beat before its bar line:
 * INTRO 0, CHORUS 18, VERSE 54, CHORUS 2 90, CHORUS 3 126, CHORUS 3 B 162, OUTRO 186, CHORUS 4 210 (raw beats) — drawn
 * with SNAP at 2.4, 18.4, 54.4, 90.4, 126.4, 162.4, 186.4, 210.4. CHORUS 3's B half belongs to its occurrence.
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

const r3 = (b: number) => Math.round(b * 1000) / 1000;
/** DIM: straight keys every 4 beats on the bar lines, 18.4 … 186.4 (values that never repeat a bar), then 216. */
function dimKeys(): KfPoint[] {
  const ks: KfPoint[] = [[0, 0.1, 'linear']];
  for (let b = 18.4, i = 0; b <= 186.4 + 1e-9; b += 4, i++) ks.push([r3(b), r3(0.05 + ((i * 37) % 90) / 100), 'linear']);
  ks.push([216, 0.5]);
  return ks;
}
/** HUE (straight): cuts on both edges of CHORUS 2 (90.399 → 90.4 and 126.4 → 126.401). */
const hueKeys = (): KfPoint[] => [[0, 0.3, 'linear'], [40, 0.4, 'linear'], [90.399, 0.2, 'linear'], [90.4, 0.8, 'linear'], [100, 0.5, 'linear'], [110, 0.9, 'linear'],
  [120, 0.1, 'linear'], [126.4, 0.3, 'linear'], [126.401, 0.7, 'linear'], [150, 0.6, 'linear'], [200, 0.2]];
/** ZOOM (straight): a key every 8 beats. */
const zoomKeys = (): KfPoint[] => Array.from({ length: 28 }, (_, i): KfPoint => (i < 27 ? [i * 8, r3(0.2 + ((i * 53) % 70) / 100), 'linear'] : [i * 8, 0.5]));
/** POS, a LINKed vec2: X from 20 to 100, Y its own. */
const xKeys = (): KfPoint[] => [[20, 0.2, 'linear'], [60, 0.8, 'linear'], [100, 0.3]];
const yKeys = (): KfPoint[] => [[10, 0.5, 'linear'], [50, 0.1, 'linear'], [150, 0.9]];
const POS: ParameterGroup = {
  id: 'pos', label: 'POS', kind: 'vec2', linkKeyEdits: true,
  components: [{ id: 'cx', label: 'X', scalarTrackId: 'x', units: '', authoredRange: [0, 1], constantValue: 0 }, { id: 'cy', label: 'Y', scalarTrackId: 'y', units: '', authoredRange: [0, 1], constantValue: 0 }],
};

const lane = (id: string, name: string, keys: KfPoint[]): KfTrack => ({ id, name, addr: '', color: '#fff', smooth: false, keys });
const byId = (id: string) => E.kfTracks.find((t) => t.id === id)!;
const msgs = () => logEntries().map((e) => e.msg);
const A = () => E.A!;
const bars = (from: number, to: number) => rangeLabelOf({ from, to, label: '' }, A());
const range = () => kfUi.range && { from: kfUi.range.from, to: kfUi.range.to, label: kfUi.range.label, source: kfUi.range.source };
/** The keys of the lanes `ids` from `from` to `to` (inclusive) selected — the dialog's key is the first of them. */
function select(ids: string[], from: number, to: number): KfPoint {
  const keys = ids.flatMap((id) => byId(id).keys.filter((k) => k[0] >= from - 1e-9 && k[0] <= to + 1e-9));
  kfUi.keySel = null;
  kfUi.multi = new Set(keys);
  return keys[0];
}

/** KfMenu, and (for the keys) the app's keyboard. */
function Host() {
  useKeyboard();
  return <KfMenu />;
}
function render() {
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host);
  act(() => { root!.render(<Host />); });
}
function open(m: Partial<KfMenuState> & Pick<KfMenuState, 'target' | 'trId'>) {
  act(() => { useApp.getState().setKfMenu({ x: 40, y: 40, from: 'canvas', ...m }); });
}
const menu = () => useApp.getState().kfMenu;
const dialog = () => document.querySelector<HTMLElement>('.kfmenu');
const caption = () => dialog()?.querySelector('.cap')?.textContent ?? '';
function click(el: Element) { act(() => { (el as HTMLElement).click(); }); }
const items = () => [...document.querySelectorAll<HTMLElement>('.kfmenu .item')].map((i) => i.textContent ?? '');
function item(text: string): HTMLElement {
  const found = [...document.querySelectorAll<HTMLElement>('.kfmenu .item')].find((i) => (i.textContent ?? '').includes(text));
  if (!found) throw new Error(`no item "${text}" in the dialog: ${items().join(' | ')}`);
  return found;
}
/** The chip `label` in the row captioned `cap`. */
function chip(cap: string, label: string): HTMLElement {
  const row = [...document.querySelectorAll<HTMLElement>('.kfmenu .kfm-row')].find((r) => r.querySelector('.kfm-rcap')?.textContent === cap);
  if (!row) throw new Error(`no row "${cap}" in the dialog`);
  const found = [...row.querySelectorAll<HTMLElement>('.kfm-chip')].find((c) => c.textContent === label);
  if (!found) throw new Error(`no chip "${label}" in the row "${cap}": ${[...row.querySelectorAll('.kfm-chip')].map((c) => c.textContent).join(' | ')}`);
  return found;
}
const rowChips = (cap: string) => [...([...document.querySelectorAll<HTMLElement>('.kfmenu .kfm-row')].find((r) => r.querySelector('.kfm-rcap')?.textContent === cap)?.querySelectorAll('.kfm-chip') ?? [])].map((c) => c.textContent);
/** A moves body's button (REPEAT, LOOP, …). */
const go = () => document.querySelector<HTMLElement>('.kfmenu .kfmv-go .kfm-chip')!;
function press(key: string) { act(() => { document.body.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })); }); }

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  clearHistory();
  clearLog();
  allSongData().clear();
  useApp.setState({ songs: [], ready: true, kfSnap: true, kfSel: 'dim', kfSelAuto: false, kfMenu: null, kfDraw: false, midiLearn: null, settingsOpen: false });
  const d = songDataFor('fathom-moves');
  d.analysis = fathom();
  d.kfTracks = [lane('dim', 'DIM', dimKeys()), lane('hue', 'HUE', hueKeys()), lane('zoom', 'ZOOM', zoomKeys()), lane('x', 'X', xKeys()), lane('y', 'Y', yKeys())];
  d.paramGroups = [structuredClone(POS)];
  d.cues = [];
  setActiveSong('fathom-moves');
  E.cues = [];
  E.kfSolo = null; E.kfZoom = 1; E.kfOff = 0;
  kfUi.multi = new Set(); kfUi.keySel = null; kfUi.range = null; kfUi.ghost = null;
  setKfPrefs({ kfMoves: { ...DEFAULT_KF_MOVES } });
  useTransport.setState({ playing: false, loopA: null, loopB: null, loopOn: false });
  useGenerator.setState({ source: 'shape', shape: DEFAULT_SHAPE(), drums: DEFAULT_DRUMS(), analysis: { lane: 'ENERGY', everyBeats: 2 }, behavior: DEFAULT_BEHAVIOR(), rangeMode: 'section', custom: { from: 0, to: 16 }, blend: 'replace', gen: null, params: {}, mods: [], modsBy: {} });
  seekTo(0);
  render();
});
afterEach(() => {
  pause();
  if (root) act(() => { root!.unmount(); });
  root = undefined; host?.remove(); host = undefined;
  useApp.setState({ kfMenu: null });
  kfUi.range = null; kfUi.ghost = null;
  setKfPrefs({ kfMoves: { ...DEFAULT_KF_MOVES } });
  vi.restoreAllMocks(); vi.unstubAllGlobals();
});

describe('the KEY dialog: Repeat…, and the bodies it opens', () => {
  it('a 3-lane selection → Repeat… → EVERY CHORUS → REPEAT writes every member in ONE undo step, selects what it wrote, and closes', () => {
    const key = select(['dim', 'hue', 'zoom'], 90.4, 126.4);
    const src = byId('dim').keys.slice();
    const before = E.kfTracks.map((t) => t.keys);
    open({ target: 'key', trId: 'dim', key });
    expect(items().some((t) => t.includes('Repeat…'))).toBe(true);
    click(item('Repeat…'));
    expect(menu()?.sub).toBe('repeat');
    expect(caption()).toBe(`REPEAT · ${bars(90.4, 126.4).toUpperCase()} · 3 LANES`);
    // the family of the section the phrase starts in, every member ticked but its own
    click(chip('ON', 'EVERY CHORUS'));
    expect(chip('ON', 'EVERY CHORUS').className).toContain('on');
    expect(rowChips('IN')).toEqual(['CHORUS', 'CHORUS 2', 'CHORUS 3 (+B)', 'CHORUS 4']);
    expect(chip('IN', 'CHORUS 2').className).not.toContain('on');
    const depth = undoDepth();
    expect(go().textContent).toBe('REPEAT');
    click(go());
    expect(menu()).toBeNull();
    expect(dialog()).toBeNull();
    expect(undoDepth()).toBe(depth + 1);
    // CHORUS 2's DIM at the same place in CHORUS (72 beats earlier), CHORUS 3 (36 later, once — its B half as it was) and
    // CHORUS 4 (cut at the song's end); nothing else of DIM moved
    for (let x = 18.5; x < 54.4; x += 0.7) expect(sampleKeys(byId('dim').keys, x, false)).toBeCloseTo(sampleKeys(src, x + 72, false), 12);
    for (let x = 126.5; x < 162.4; x += 0.7) expect(sampleKeys(byId('dim').keys, x, false)).toBeCloseTo(sampleKeys(src, x - 36, false), 12);
    for (let x = 210.5; x < 216; x += 0.3) expect(sampleKeys(byId('dim').keys, x, false)).toBeCloseTo(sampleKeys(src, x - 120, false), 12);
    // (outside, a straight segment cut at a placement's edge plays within 1e-12 — its edge value the exact lerp)
    for (let x = 54.5; x < 126.4; x += 0.9) expect(sampleKeys(byId('dim').keys, x, false)).toBeCloseTo(sampleKeys(src, x, false), 12);
    for (let x = 162.5; x < 210.4; x += 0.9) expect(sampleKeys(byId('dim').keys, x, false)).toBeCloseTo(sampleKeys(src, x, false), 12);
    ['dim', 'hue', 'zoom'].forEach((id, i) => expect(byId(id).keys, id).not.toBe(before[i]));
    expect(byId('x').keys).toBe(before[3]);                                // (not selected: not written)
    expect(msgs().some((t) => /^repeated bars \d+–\d+ on CHORUS, CHORUS 3.*, CHORUS 4 \(3 placements · 3 lanes · \d+ keys\)/.test(t))).toBe(true);
    // a selection source selects what it wrote (and the ghost went with the body)
    expect(kfUi.multi.size).toBeGreaterThan(0);
    expect([...kfUi.multi].every((k) => ['dim', 'hue', 'zoom'].some((id) => byId(id).keys.includes(k)))).toBe(true);
    expect(kfUi.ghost).toBeNull();
    act(() => { runEditMenu('undo'); });
    expect(E.kfTracks.slice(0, 3).map((t) => JSON.stringify(t.keys))).toEqual(before.slice(0, 3).map((k) => JSON.stringify(k)));
    expect(msgs().some((t) => t.startsWith('undo · repeat on CHORUS ×3'))).toBe(true);
  });

  it('Loop…, STUTTER ×N…, Chase… and Filter… open their bodies, and \'‹ back\' returns to the KEY body', () => {
    const key = select(['dim', 'hue'], 90.4, 126.4);
    open({ target: 'key', trId: 'dim', key });
    const keyCap = caption();
    expect(keyCap).toMatch(/^\d+ KEYS · 2 LANES · /);
    const back = () => { click(item('back')); expect(menu()?.sub).toBeUndefined(); expect(menu()?.target).toBe('key'); expect(caption()).toBe(keyCap); };
    click(item('Loop…'));
    expect(menu()?.sub).toBe('loop');
    expect(caption()).toMatch(/^LOOP · BARS \d+–\d+ · 2 LANES$/);
    expect(document.querySelector('.kfmenu .kfmv')).not.toBeNull();
    back();
    click(chip('TIME', 'STUTTER ×N…'));
    expect(menu()?.sub).toBe('stutter');
    expect(caption()).toMatch(/^STUTTER · BARS \d+–\d+ · 2 LANES$/);
    back();
    click(item('Chase…'));
    expect(menu()?.sub).toBe('chase');
    expect(caption()).toMatch(/^CHASE · /);
    expect(dialog()!.textContent).toContain('a delay in beats follows the tempo');
    back();
    click(item('Filter…'));
    expect(menu()?.sub).toBe('filter');
    expect(caption()).toMatch(/^FILTER · \d+ KEYS · 2 LANES$/);
    back();
  });

  it('Chase… needs two units: not offered for a LINKed vector selected alone (one unit, EXPAND or both components), offered with another lane', () => {
    let key = select(['x'], 0, 216);
    open({ target: 'key', trId: 'x', key });
    expect(items().some((t) => t.includes('Loop…'))).toBe(true);
    expect(items().some((t) => t.includes('Chase…'))).toBe(false);
    key = select(['x', 'y'], 0, 216);
    open({ target: 'key', trId: 'x', key });
    expect(items().some((t) => t.includes('Chase…'))).toBe(false);
    key = select(['x', 'dim'], 0, 216);
    open({ target: 'key', trId: 'x', key });
    expect(items().some((t) => t.includes('Chase…'))).toBe(true);
    // (and one lone key is no phrase: the moves are there, off, and say why)
    act(() => { kfUi.multi = new Set(); });
    act(() => { selectKey(byId('dim'), byId('dim').keys[5]); });
    open({ target: 'key', trId: 'dim', key: byId('dim').keys[5] });
    expect(item('Loop…').className).toContain('off');
    expect(item('Loop…').getAttribute('title')).toMatch(/^select a phrase — keys from its start to its end/);
    expect(chip('TIME', 'FREEZE').className).toContain('off');
    expect(items().some((t) => t.includes('Filter…'))).toBe(false);          // (FILTER needs 3 keys on a lane)
  });

  it('FREEZE acts at once: ONE undo step, each lane held on its first value over the phrase, the keys written selected', () => {
    const key = select(['dim'], 106.4, 122.4);
    const held = key[1];
    open({ target: 'key', trId: 'dim', key });
    const depth = undoDepth();
    click(chip('TIME', 'FREEZE'));
    expect(menu()).toBeNull();
    expect(undoDepth()).toBe(depth + 1);
    for (let x = 106.4; x < 122.4; x += 0.37) expect(sampleKeys(byId('dim').keys, x, false)).toBeCloseTo(held, 12);
    expect(byId('dim').keys.filter((k) => k[0] > 106.4 && k[0] < 122.4)).toEqual([]);
    expect(msgs().at(-1)).toBe(`frozen · 1 lane · ${bars(106.4, 122.4)}`);
    expect(kfUi.multi.size).toBeGreaterThan(0);
    act(() => { runEditMenu('undo'); });
    expect(byId('dim').keys).toEqual(dimKeys());
  });
});

describe('the RANGE dialog\'s TIME row', () => {
  beforeEach(() => { act(() => { setKfRange({ from: 90.4, to: 126.4, label: 'CHORUS 2', source: 'section' }); }); });

  it('FREEZE · LOOP… · REPEAT… · STUTTER… · CHASE…, then ✦ Open in GENERATOR — after MOVE TO / COPY TO', () => {
    open({ target: 'range', trId: '', beat: 100 });
    expect(rowChips('TIME')).toEqual(['FREEZE', 'LOOP…', 'REPEAT…', 'STUTTER…', 'CHASE…']);
    const caps = [...document.querySelectorAll('.kfmenu .kfm-rcap')].map((c) => c.textContent);
    expect(caps.indexOf('TIME')).toBeGreaterThan(caps.indexOf('COPY TO · SAME PLACE'));
    expect(items().some((t) => t === '✦Open in GENERATOR (writes one lane)')).toBe(true);
    // one unit only (DIM shown alone): no CHASE
    act(() => { E.kfSolo = 'dim'; });
    open({ target: 'range', trId: '', beat: 100 });
    expect(rowChips('TIME')).toEqual(['FREEZE', 'LOOP…', 'REPEAT…', 'STUTTER…']);
  });

  it('REPEAT… opens its body on the range, \'‹ back\' returns, and REPEAT writes without selecting — the range stays', () => {
    const src = byId('dim').keys.slice();
    open({ target: 'range', trId: 'dim', beat: 100 });
    const rangeCap = caption();
    click(chip('TIME', 'REPEAT…'));
    expect(menu()).toMatchObject({ target: 'range', sub: 'repeat' });
    expect(caption()).toBe(`REPEAT · ${`CHORUS 2 · ${bars(90.4, 126.4)}`.toUpperCase()} · 5 LANES`);
    click(item('back'));
    expect(menu()?.sub).toBeUndefined();
    expect(caption()).toBe(rangeCap);
    click(chip('TIME', 'REPEAT…'));
    const depth = undoDepth();
    click(go());
    expect(menu()).toBeNull();
    expect(undoDepth()).toBe(depth + 1);
    for (let x = 18.5; x < 54.4; x += 0.7) expect(sampleKeys(byId('dim').keys, x, false)).toBeCloseTo(sampleKeys(src, x + 72, false), 12);
    expect(kfUi.multi.size).toBe(0);
    expect(kfUi.keySel).toBeNull();
    expect(range()).toEqual({ from: 90.4, to: 126.4, label: 'CHORUS 2', source: 'section' });
    expect(kfUi.ghost).toBeNull();
  });

  it('LOOP…, STUTTER… and CHASE… open their bodies with the range as the source; FREEZE writes at once, nothing selected', () => {
    for (const [label, sub, cap] of [['LOOP…', 'loop', 'LOOP'], ['STUTTER…', 'stutter', 'STUTTER'], ['CHASE…', 'chase', 'CHASE']] as const) {
      open({ target: 'range', trId: '', beat: 100 });
      click(chip('TIME', label));
      expect(menu()).toMatchObject({ target: 'range', sub });
      expect(caption()).toBe(`${cap} · CHORUS 2 · ${bars(90.4, 126.4).toUpperCase()} · 5 LANES`);
    }
    open({ target: 'range', trId: '', beat: 100 });
    const depth = undoDepth();
    const held = sampleKeys(byId('dim').keys, 90.4, false);
    click(chip('TIME', 'FREEZE'));
    expect(menu()).toBeNull();
    expect(undoDepth()).toBe(depth + 1);
    for (let x = 90.4; x < 126.4; x += 0.61) expect(sampleKeys(byId('dim').keys, x, false)).toBeCloseTo(held, 12);
    expect(kfUi.multi.size).toBe(0);
    expect(range()?.label).toBe('CHORUS 2');
    expect(msgs().at(-1)).toMatch(/^frozen · 5 lanes · CHORUS 2 · bars/);
  });

  it('a RANGE sub-body goes with its range (its own check); an undo from the native menu closes it too', () => {
    open({ target: 'range', trId: '', beat: 100 });
    click(chip('TIME', 'REPEAT…'));
    expect(dialog()).not.toBeNull();
    expect(kfUi.ghost).not.toBeNull();
    act(() => { setKfRange(null); });
    expect(menu()).toBeNull();
    expect(kfUi.ghost).toBeNull();
    act(() => { setKfRange({ from: 90.4, to: 126.4, label: 'CHORUS 2', source: 'section' }); });
    open({ target: 'range', trId: '', beat: 100 });
    click(chip('TIME', 'STUTTER…'));
    expect(menu()?.sub).toBe('stutter');
    act(() => { runEditMenu('undo'); });
    expect(menu()).toBeNull();
    expect(dialog()).toBeNull();
  });

  it('✦ Open in GENERATOR (writes one lane) sets the GENERATOR to RANGE on the lane under the click', () => {
    open({ target: 'range', trId: 'hue', beat: 100 });
    click(item('Open in GENERATOR (writes one lane)'));
    expect(menu()).toBeNull();
    expect(useGenerator.getState().rangeMode).toBe('range');
    expect(useApp.getState().kfSel).toBe('hue');
    expect(logEntries().filter((e) => e.src === 'generator').at(-1)!.msg).toBe(`GENERATOR › RANGE · CHORUS 2 · ${bars(90.4, 126.4)} — it writes HUE; the range's other lanes stay as they are`);
    expect(range()?.label).toBe('CHORUS 2');
  });
});

describe('the PARAMETER dialog\'s Chase across its components…', () => {
  it('component 1 is the source: each other component takes its keys a step later — ONE undo step, the source untouched', () => {
    const x0 = byId('x').keys;
    const y0 = byId('y').keys.slice();
    open({ target: 'parameter', trId: 'x', groupId: 'pos' });
    click(item('Chase across its components…'));
    expect(menu()).toMatchObject({ target: 'parameter', sub: 'chase' });
    expect(caption()).toMatch(/^CHASE · BARS \d+–\d+ · 2 LANES$/);
    expect(dialog()!.textContent).toContain('the components will no longer share key beats');
    const depth = undoDepth();
    click(go());
    expect(menu()).toBeNull();
    expect(undoDepth()).toBe(depth + 1);
    expect(byId('x').keys).toBe(x0);
    // Y plays X's 20–100, a quarter beat later; before it, Y as it was
    for (let b = 20.2; b < 99.9; b += 0.45) expect(sampleKeys(byId('y').keys, b + 0.25, false)).toBeCloseTo(sampleKeys(x0, b, false), 12);
    for (let b = 0; b < 20.25; b += 0.5) expect(sampleKeys(byId('y').keys, b, false)).toBeCloseTo(sampleKeys(y0, b, false), 12);
    expect(msgs().some((t) => t.startsWith('chase · X → 1 lane · step 1/4 beat (delay 0.25 beat)'))).toBe(true);
  });

  it('a parameter of one component offers no chase', () => {
    act(() => { E.paramGroups = [{ ...structuredClone(POS), kind: 'float', components: [POS.components[0]] }]; });
    open({ target: 'parameter', trId: 'x', groupId: 'pos' });
    expect(items().some((t) => t.includes('Chase across'))).toBe(false);
    expect(items().some((t) => t.includes('Preview export…'))).toBe(true);
  });
});

describe('the keyboard and the gone-check while a body is open', () => {
  it('only Esc and Space reach the app: Delete deletes nothing; Esc closes the dialog, and the ghost is gone', () => {
    const key = select(['dim'], 90.4, 106.4);
    open({ target: 'key', trId: 'dim', key });
    click(item('Loop…'));
    expect(kfUi.ghost).not.toBeNull();
    const keys = JSON.stringify(byId('dim').keys);
    press('Delete');
    press('f');
    expect(JSON.stringify(byId('dim').keys)).toBe(keys);
    expect(menu()?.sub).toBe('loop');
    press('Escape');
    expect(menu()).toBeNull();
    expect(dialog()).toBeNull();
    expect(kfUi.ghost).toBeNull();
    expect(JSON.stringify(byId('dim').keys)).toBe(keys);
  });

  it('an undo from the native menu while a sub-body is open closes it; an undo that is no menu\'s (MCP) closes a KEY body whose key it swapped', () => {
    // an edit to undo
    let key = select(['dim'], 90.4, 106.4);
    open({ target: 'key', trId: 'dim', key });
    click(chip('TIME', 'FREEZE'));
    key = select(['dim'], 18.4, 34.4);
    open({ target: 'key', trId: 'dim', key });
    click(item('Filter…'));
    expect(menu()?.sub).toBe('filter');
    act(() => { runEditMenu('undo'); });
    expect(menu()).toBeNull();
    expect(dialog()).toBeNull();
    // (redo the freeze through another edit, then an undo nobody's menu makes: the lanes come back as copies)
    key = select(['dim'], 106.4, 122.4);
    open({ target: 'key', trId: 'dim', key });
    click(chip('TIME', 'FREEZE'));
    key = select(['dim'], 18.4, 34.4);
    open({ target: 'key', trId: 'dim', key });
    click(item('Repeat…'));
    expect(menu()?.sub).toBe('repeat');
    act(() => { undo(); });
    expect(byId('dim').keys.includes(key)).toBe(false);
    expect(menu()).toBeNull();
    expect(kfUi.ghost).toBeNull();
  });
});

describe('the LANE dialog\'s Generate into <section>…', () => {
  it('CUSTOM over the SNAPPED span, shown as the KEYFRAMES range; a key clicked after lets go of the range, and APPLY still writes only CUSTOM', () => {
    open({ target: 'lane', trId: 'dim', beat: 100 });
    click(item('Generate into CHORUS 2…'));
    expect(menu()).toBeNull();
    expect(useGenerator.getState().rangeMode).toBe('custom');
    expect(useGenerator.getState().custom).toEqual({ from: 90.4, to: 126.4 });
    expect(range()).toEqual({ from: 90.4, to: 126.4, label: 'CHORUS 2', source: 'section' });
    expect(useApp.getState().kfSel).toBe('dim');
    const line = logEntries().filter((e) => e.src === 'generator').at(-1)!.msg;
    expect(line).toMatch(new RegExp(`^range set to CUSTOM .+ \\(CHORUS 2, ${bars(90.4, 126.4)} — on the bar\\) — shown as the KEYFRAMES range$`));
    // a key clicked: the range goes, CUSTOM stays
    const src = byId('dim').keys.slice();
    act(() => { selectKey(byId('dim'), byId('dim').keys[0]); });
    expect(kfUi.range).toBeNull();
    act(() => { pickGenerator('constant'); setGenParam('constant', 'value', 0.7); });
    let wrote = false;
    act(() => { wrote = applyGenerator(byId('dim')); });
    expect(wrote).toBe(true);
    // (DIM keys both edges: outside, the lane plays as it did bit for bit)
    for (let x = 0; x < 90.4; x += 0.5) expect(sampleKeys(byId('dim').keys, x, false)).toBe(sampleKeys(src, x, false));
    for (let x = 126.5; x <= 216; x += 0.5) expect(sampleKeys(byId('dim').keys, x, false)).toBe(sampleKeys(src, x, false));
    // (inside: the constant — on the edges themselves DIM's own keys stay as the cuts into and out of it)
    for (let x = 90.5; x < 126.4; x += 0.5) expect(sampleKeys(byId('dim').keys, x, false)).toBeCloseTo(0.7, 12);
  });

  it('SNAP off (G): the section\'s own time on the 1/1000 grid', () => {
    act(() => { useApp.setState({ kfSnap: false }); });
    open({ target: 'lane', trId: 'dim', beat: 100 });
    click(item('Generate into CHORUS 2…'));
    expect(useGenerator.getState().custom).toEqual({ from: 90, to: 126 });
    expect(range()).toEqual({ from: 90, to: 126, label: 'CHORUS 2', source: 'section' });
    expect(logEntries().filter((e) => e.src === 'generator').at(-1)!.msg).toMatch(/\(CHORUS 2, bars \d+–\d+ — its own time\) — shown as the KEYFRAMES range$/);
  });

  it('the section as KEYFRAMES draws it: a click between CHORUS 2\'s own start and its bar line is still VERSE with SNAP', () => {
    open({ target: 'lane', trId: 'dim', beat: 90.2 });
    expect(items().some((t) => t.includes('Generate into VERSE…'))).toBe(true);
    open({ target: 'lane', trId: 'dim', beat: 1 });                     // the pickup: no section there
    expect(items().some((t) => t.includes('Generate…'))).toBe(true);
    click(item('Generate…'));
    expect(useGenerator.getState().rangeMode).toBe('section');
    expect(kfUi.range).toBeNull();
  });
});

describe("the KEY dialog: Loop I → O… [0.49.1] — the lane's keys between the loop points, looped", () => {
  /** The loop's I and O on these beats (set as the transport keeps them: seconds). */
  const loopAt = (a: number, b: number) => useTransport.setState({ loopA: beatToSeconds(A(), a), loopB: beatToSeconds(A(), b), loopOn: true });
  const keyAt = (id: string, b: number) => byId(id).keys.find((k) => Math.abs(k[0] - b) < 1e-9)!;
  const hasLoopIo = () => items().some((t) => t.startsWith('↻Loop I → O…'));
  const shut = () => act(() => { useApp.getState().setKfMenu(null); });

  it('a key between I and O → Loop I → O… → LOOP writes that lane alone, whatever else is selected — one undo step', () => {
    loopAt(90.4, 106.4);
    // a selection across DIM and HUE, the dialog on a DIM key of it
    select(['dim', 'hue'], 90.4, 110);
    const key = keyAt('dim', 94.4);
    const src = byId('dim').keys.slice();
    const before = E.kfTracks.map((t) => t.keys);
    open({ target: 'key', trId: 'dim', key });
    expect(item('Loop I → O…').textContent).toBe(`↻Loop I → O… (${bars(90.4, 106.4)})`);
    click(item('Loop I → O…'));
    expect(menu()?.sub).toBe('loop');
    expect(menu()?.loopIo).toBe(true);
    expect(caption()).toBe(`LOOP · I → O · ${bars(90.4, 106.4).toUpperCase()} · 1 LANE`);
    expect(chip('UNTIL', 'END OF CHORUS 2').className).toContain('on');
    const depth = undoDepth();
    click(go());
    expect(menu()).toBeNull();
    expect(undoDepth()).toBe(depth + 1);
    // I → O played on after itself to the end of CHORUS 2 (126.4): a whole copy, then the last 4 beats cropped
    for (let x = 106.5; x < 126.4; x += 0.7) expect(sampleKeys(byId('dim').keys, x, false)).toBeCloseTo(sampleKeys(src, 90.4 + ((x - 90.4) % 16), false), 12);
    for (let x = 0.5; x < 106.4; x += 0.9) expect(sampleKeys(byId('dim').keys, x, false)).toBeCloseTo(sampleKeys(src, x, false), 12);
    for (let x = 126.5; x < 216; x += 0.9) expect(sampleKeys(byId('dim').keys, x, false)).toBeCloseTo(sampleKeys(src, x, false), 12);
    // HUE was selected but is not this lane: untouched, as is every other lane
    E.kfTracks.slice(1).forEach((t, i) => expect(t.keys, t.id).toBe(before[i + 1]));
    expect(msgs().some((t) => /^looped \(cycle\) I → O · bars \d+–\d+ to the end of CHORUS 2 · \d+ cop(y|ies) · 1 lane/.test(t))).toBe(true);
    // what it wrote is selected, on DIM only
    expect(kfUi.multi.size).toBeGreaterThan(0);
    expect([...kfUi.multi].every((k) => byId('dim').keys.includes(k))).toBe(true);
    act(() => { runEditMenu('undo'); });
    expect(JSON.stringify(byId('dim').keys)).toBe(JSON.stringify(src));
  });

  it('only on a key between I and O, and only with both points set', () => {
    open({ target: 'key', trId: 'dim', key: keyAt('dim', 94.4) });
    expect(hasLoopIo()).toBe(false);                                     // no loop points yet
    shut();
    loopAt(90.4, 106.4);
    open({ target: 'key', trId: 'dim', key: keyAt('dim', 130.4) });
    expect(hasLoopIo()).toBe(false);                                     // a key after O
    shut();
    for (const b of [90.4, 98.4, 106.4]) {                               // on I, inside, on O
      open({ target: 'key', trId: 'dim', key: keyAt('dim', b) });
      expect(hasLoopIo(), `key at ${b}`).toBe(true);
      shut();
    }
  });

  it("SNAP puts I on its bar line, so a key between the bar line and the drawn I offers it; SNAP off, the loop's own times", () => {
    loopAt(91, 106.4);                                                   // I 0.6 beat after the bar line at 90.4
    open({ target: 'key', trId: 'dim', key: keyAt('dim', 90.4) });
    expect(item('Loop I → O…').textContent).toBe(`↻Loop I → O… (${bars(90.4, 106.4)})`);
    click(item('Loop I → O…'));
    expect(caption()).toBe(`LOOP · I → O · ${bars(90.4, 106.4).toUpperCase()} · 1 LANE`);
    shut();
    act(() => { useApp.setState({ kfSnap: false }); });
    open({ target: 'key', trId: 'dim', key: keyAt('dim', 90.4) });
    expect(hasLoopIo()).toBe(false);                                     // before I's own time
    shut();
    open({ target: 'key', trId: 'dim', key: keyAt('dim', 94.4) });
    click(item('Loop I → O…'));
    expect(caption()).toBe(`LOOP · I → O · ${bars(91, 106.4).toUpperCase()} · 1 LANE`);
  });

  it("a LINKed parameter's lane brings its partner; '‹ back' and Loop… loop the selection again", () => {
    loopAt(54.4, 70.4);
    const key = select(['x'], 60, 100);                                   // X's keys at 60 and 100 selected
    open({ target: 'key', trId: 'x', key });
    click(item('Loop I → O…'));
    expect(caption()).toBe(`LOOP · I → O · ${bars(54.4, 70.4).toUpperCase()} · 2 LANES`);
    click(item('back'));
    expect(menu()?.sub).toBeUndefined();
    expect(menu()?.loopIo).toBeUndefined();
    click(item('Loop…'));
    expect(menu()?.loopIo).toBeUndefined();
    expect(caption()).toMatch(/^LOOP · BARS \d+–\d+ · 2 LANES$/);       // the selection's phrase, LINK bringing Y
    expect(caption()).not.toContain('I → O');
  });

  /** The body plans again 80 ms after a change: wait it out. */
  const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 150)); });
  const refusal = () => document.querySelector('.kfmenu .kfmv')?.textContent ?? '';

  it('the open body follows I and O: moved, it plans on the new points; cleared, it says to set them and LOOP is off', async () => {
    loopAt(90.4, 106.4);
    open({ target: 'key', trId: 'dim', key: keyAt('dim', 94.4) });
    click(item('Loop I → O…'));
    expect(caption()).toBe(`LOOP · I → O · ${bars(90.4, 106.4).toUpperCase()} · 1 LANE`);
    act(() => { loopAt(90.4, 98.4); });
    await settle();
    expect(caption()).toBe(`LOOP · I → O · ${bars(90.4, 98.4).toUpperCase()} · 1 LANE`);
    act(() => { useTransport.setState({ loopA: null, loopB: null, loopOn: false }); });
    await settle();
    expect(refusal()).toContain('set the loop first — I for its in point, O for its out point');
    expect(go().className).toContain('off');
  });

  it("a loop shorter than 0.02 beat: the item is there but off, saying why — SNAP's clause only with SNAP on", () => {
    loopAt(94.4, 94.41);                                                 // SNAP puts both on the bar line at 94.4
    open({ target: 'key', trId: 'dim', key: keyAt('dim', 94.4) });
    expect(item('Loop I → O…').className).toContain('off');
    expect(item('Loop I → O…').title).toBe('the loop is shorter than 0.02 beat on the bar — SNAP off (G) takes its own times');
    shut();
    act(() => { useApp.setState({ kfSnap: false }); });
    loopAt(94.4, 94.41);
    open({ target: 'key', trId: 'dim', key: keyAt('dim', 94.4) });
    expect(item('Loop I → O…').className).toContain('off');
    expect(item('Loop I → O…').title).toBe('the loop is shorter than 0.02 beat');
  });

  it('a lane LOCKED while the body is open is refused up front, naming its group — no ghost, LOOP off, nothing written', async () => {
    loopAt(90.4, 106.4);
    let g = '';
    act(() => { g = createGroup({ name: 'LIGHTING', laneIds: ['dim'] })!.id; });
    open({ target: 'key', trId: 'dim', key: keyAt('dim', 94.4) });
    click(item('Loop I → O…'));
    expect(go().className).not.toContain('off');
    const keys = byId('dim').keys;
    act(() => { setGroupFlag(g, 'locked', true); });                   // as an MCP set_keyframe_group would
    await settle();
    expect(refusal()).toContain('DIM sits in LIGHTING, which is LOCKED — unlock it to loop it');
    expect(go().className).toContain('off');
    expect(kfUi.ghost).toBeNull();
    click(go());
    expect(byId('dim').keys).toBe(keys);
  });
});
