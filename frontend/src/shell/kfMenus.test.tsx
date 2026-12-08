import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { KeyframesPanel } from '@/panels/Keyframes';
import { KfMenu } from './KfMenus';
import { useKeyboard } from './useKeyboard';
import { setKfPrefs, usePrefs } from '@/persist/prefs';
import { useApp } from '@/store/app';
import { E, setActiveSong, setNotes, songDataFor, type KfPoint } from '@/engine/state';
import type { Analysis } from '@/engine/analysis';
import { kfB2x, kfGeom, kfUi, type KfPlacedRow } from '@/engine/drawKf';
import { refreshKeyframes, trackBaseAt } from '@/engine/keyframes';
import { logEntries } from '@/log/log';
import { isScrubbing, now, pause, play, scrubEnd, seekTo, useTransport } from '@/engine/clock';

/*
 * The canvas is 400 × 216 px, the song 60 beats (120 BPM, 30 s): a beat is 6⅔ px, beat 6 sits at x 40.
 * The BPM strip is hidden, so the lanes start at y 16; two lanes share the 200 px below it (100 px each),
 * and a key of value v on a lane whose row starts at `top` is drawn at y = top + 6 + (1 − v)·(h − 12).
 */
const rect = { left: 0, top: 0, width: 400, height: 216, right: 400, bottom: 216, x: 0, y: 0, toJSON: () => ({}) };
let root: Root | undefined;
let host: HTMLDivElement | undefined;
let canvas: HTMLCanvasElement;

function analysis(beats = 60): Analysis {
  const f = new Float32Array(beats * 15).fill(0.5);
  return { dur: beats / 2, sr: 44100, bpm: 120, beatDur: 0.5, totalBeats: beats, beats: [0], downbeats: [0],
    C: { full: f, low: f, bass: f, mid: f, high: f, pitch: f, energy: f, brightness: f, vocal: f, density: f },
    flux: f, wpk: f, pitchData: f, events: { KICK: [], SNARE: [], HAT: [] }, allEvents: [], bassNotes: [],
    sections: [{ start: 0, end: beats / 2, name: 'Verse', color: '#abcdef', e: 0.5 }] } as Analysis;
}

/** The KEYFRAMES panel inside its dock slot, the dialog beside it, and the app's keyboard handler. */
function Harness() {
  useKeyboard();
  return (
    <>
      <div data-panel-key="keyframes"><KeyframesPanel /></div>
      <div data-panel-key="waveform"><div className="elsewhere">another panel</div></div>
      <KfMenu />
    </>
  );
}

function mount() {
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host);
  act(() => { root!.render(<Harness />); });
  // the list rows follow the canvas rows: they appear once the canvas is known (the ResizeObserver does this in the app)
  act(() => { refreshKeyframes(); });
  canvas = host.querySelector('canvas')!;
}

function fire(el: Element, type: string, x: number, y: number, init: MouseEventInit = {}) {
  act(() => { el.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, clientX: Math.round(x), clientY: Math.round(y), button: 0, ...init })); });
}
/** A right-click as the WebView delivers it: the press, the release, then the context menu. */
function rightClick(el: Element, x: number, y: number) {
  fire(el, 'pointerdown', x, y, { button: 2, buttons: 2 });
  fire(el, 'pointerup', x, y, { button: 2 });
  fire(el, 'contextmenu', x, y, { button: 2 });
}
function press(key: string, init: KeyboardEventInit = {}) {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init });
  act(() => { document.body.dispatchEvent(event); });
  return event;
}
function click(el: Element) { act(() => { (el as HTMLElement).click(); }); }

const dim = () => E.kfTracks[0];
const hue = () => E.kfTracks[1];
function laneRow(id: string): KfPlacedRow {
  return kfGeom(canvas)!.rows.find((r) => r.kind === 'track' && r.track.id === id)!;
}
/** Where a key is drawn on the canvas. */
function keyXY(trId: string, key: KfPoint) {
  const row = laneRow(trId);
  return { x: kfB2x(key[0], kfGeom(canvas)!), y: row.top + 6 + (1 - key[1]) * (row.h - 12) };
}
/** Where the lane's curve passes at `beat`. */
function curveXY(trId: string, beat: number) {
  const row = laneRow(trId);
  const tr = E.kfTracks.find((t) => t.id === trId)!;
  return { x: kfB2x(beat, kfGeom(canvas)!), y: row.top + 6 + (1 - trackBaseAt(tr, beat)) * (row.h - 12) };
}
function rightClickKey(trId: string, key: KfPoint) { const p = keyXY(trId, key); rightClick(canvas, p.x, p.y); }

const dialog = () => document.querySelector<HTMLElement>('.kfmenu');
function chip(label: string): HTMLElement {
  const found = [...document.querySelectorAll<HTMLElement>('.kfmenu .kfm-chip')].find((c) => {
    const glyph = c.querySelector('.kfm-glyph')?.textContent ?? '';
    return (c.textContent ?? '').slice(glyph.length) === label;
  });
  if (!found) throw new Error(`no chip "${label}" in the dialog`);
  return found;
}
function item(text: string): HTMLElement {
  const found = [...document.querySelectorAll<HTMLElement>('.kfmenu .item')].find((i) => (i.textContent ?? '').includes(text));
  if (!found) throw new Error(`no item "${text}" in the dialog`);
  return found;
}
function rowCaps(): string[] { return [...document.querySelectorAll('.kfmenu .kfm-rcap')].map((c) => c.textContent ?? ''); }

/** Shift-drag a marquee on the canvas between two points. */
function marquee(x0: number, y0: number, x1: number, y1: number) {
  fire(canvas, 'pointerdown', x0, y0, { shiftKey: true });
  fire(canvas, 'pointermove', x1, y1, { shiftKey: true });
  fire(canvas, 'pointerup', x1, y1, { shiftKey: true });
}
/** The first three keys of DIMMER, marquee-selected (the fourth, at beat 24, is left out). */
function selectFirstThree() {
  const k0 = keyXY('dim', dim().keys[0]);
  const k2 = keyXY('dim', dim().keys[2]);
  marquee(k0.x - 10, 20, k2.x + 5, 110);
}
const liveKeys = () => new Set(E.kfTracks.flatMap((t) => t.keys));

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.spyOn(HTMLCanvasElement.prototype, 'getBoundingClientRect').mockReturnValue(rect as DOMRect);
  songDataFor('kf-menus').analysis = analysis();
  setActiveSong('kf-menus');
  E.kfTracks = [
    { id: 'dim', name: 'Dimmer', addr: '/dim', color: '#ff4d8f', smooth: false, keys: [[6, 0.2], [12, 0.8], [18, 0.4], [24, 0.6]] },
    { id: 'hue', name: 'Hue', addr: '', color: '#7dd8ff', smooth: true, keys: [[6, 0.5]] },
  ];
  songDataFor('kf-menus').kfTracks = E.kfTracks;
  E.paramGroups = [];
  E.lanes = [{ name: 'Low', color: '#f00' }];
  setNotes([]);
  E.kfZoom = 1; E.kfOff = 0; E.kfScrollY = 0; E.kfSolo = null;
  kfUi.multi = new Set(); kfUi.keySel = null; kfUi.drag = null; kfUi.marquee = null;
  useApp.setState({ ready: true, kfSnap: true, kfSel: 'dim', kfMenu: null, snSel: null, edMenu: null });
  usePrefs.setState((s) => ({ editorVisibility: { ...s.editorVisibility, keyframes: { ...s.editorVisibility.keyframes, tempo: false } }, rev: s.rev + 1 }));
  useTransport.setState({ playing: false, dur: 30, loopA: null, loopB: null, loopOn: false });
  seekTo(0);
  mount();
});
afterEach(() => {
  if (isScrubbing()) scrubEnd();
  pause();
  if (root) act(() => { root!.unmount(); });
  root = undefined; host?.remove(); host = undefined;
  setKfPrefs({ kfGrid: '1/2', timeFormat: 'beats' });
  vi.restoreAllMocks(); vi.unstubAllGlobals();
});

describe('a right-click in KEYFRAMES opens the dialog, and nothing else', () => {
  it('on empty lane space while the song plays: no scrub, no seek, the transport keeps playing, the LANE dialog opens', () => {
    seekTo(2); play();
    const posRev = useTransport.getState().posRev;
    const empty = { x: kfB2x(50, kfGeom(canvas)!), y: 60 };        // beat 50 on DIMMER: past its last key, no curve segment there
    rightClick(canvas, empty.x, empty.y);
    expect(isScrubbing()).toBe(false);
    expect(useTransport.getState().playing).toBe(true);
    expect(useTransport.getState().posRev).toBe(posRev);
    expect(now()).toBeLessThan(5);                                  // a scrub would have put the playhead at beat 50 = 25 s
    expect(useApp.getState().kfMenu?.target).toBe('lane');
    expect(useApp.getState().kfMenu?.trId).toBe('dim');
    expect(dialog()).not.toBeNull();
    expect(dialog()!.textContent).toContain('DIMMER · 4 KEYS');
    expect(item('Add a key here (beat 50').textContent).toContain('beat 50');
    // the same press with the left button is what scrubs — the right one must not
    fire(canvas, 'pointerdown', empty.x, empty.y);
    expect(isScrubbing()).toBe(true);
    expect(now()).toBeCloseTo(25, 1);
  });

  it('on a key: the KEY dialog, the key selected; EASE IN sets the segment leaving it — and on the last key, the one entering it', () => {
    const [k0, k1, k2, k3] = dim().keys;
    rightClickKey('dim', k1);
    const m = useApp.getState().kfMenu!;
    expect(m.target).toBe('key');
    expect(m.key).toBe(k1);
    expect(kfUi.keySel?.key).toBe(k1);
    expect(kfUi.multi.size).toBe(0);
    expect(dialog()!.textContent).toContain('KEY · DIMMER · BEAT 12 · 0.800');
    expect(rowCaps()).toContain('SEGMENT AFTER IT');
    click(chip('EASE IN'));
    expect(k1[2]).toBe('easein');
    expect(k0[2]).toBeUndefined();
    expect(k2[2]).toBeUndefined();
    expect(useApp.getState().kfMenu).not.toBeNull();                 // an interpolation keeps the dialog open to see the result
    expect(chip('EASE IN').classList.contains('on')).toBe(true);

    press('Escape');
    rightClickKey('dim', k3);
    expect(useApp.getState().kfMenu?.key).toBe(k3);
    expect(rowCaps()).toContain('SEGMENT INTO IT');
    click(chip('EASE IN'));
    expect(k2[2]).toBe('easein');
    expect(k3[2]).toBeUndefined();
    expect(dim().keys).toHaveLength(4);
  });

  it('on a key of a 3-key selection: the interpolation goes to the 2 segments between them, not past them', () => {
    const [k0, k1, k2, k3] = dim().keys;
    selectFirstThree();
    expect([...kfUi.multi]).toEqual(expect.arrayContaining([k0, k1, k2]));
    expect(kfUi.multi.size).toBe(3);
    rightClickKey('dim', k1);
    expect(useApp.getState().kfMenu?.target).toBe('key');
    expect(kfUi.multi.size).toBe(3);                                 // the key is part of the selection: the dialog acts on all of it
    expect(dialog()!.textContent).toContain('3 KEYS · 1 LANE · BEATS 6–18');
    // (compared without case: the row caption reads "2 SEGMENTs BETWEEN THEM" — plural() adds a lower-case s to an upper-case word)
    expect(rowCaps().map((c) => c.toUpperCase())).toContain('2 SEGMENTS BETWEEN THEM');
    click(chip('STEPPED'));
    expect(k0[2]).toBe('stepped');
    expect(k1[2]).toBe('stepped');
    expect(k2[2]).toBeUndefined();                                   // the segment leaving the last selected key is outside the selection
    expect(k3[2]).toBeUndefined();
    expect(hue().keys[0][2]).toBeUndefined();
  });

  it('the same, with the three keys picked by ctrl-click', () => {
    const [k0, k1, k2, k3] = dim().keys;
    for (const k of [k0, k1, k2]) { const p = keyXY('dim', k); fire(canvas, 'pointerdown', p.x, p.y, { ctrlKey: true }); fire(canvas, 'pointerup', p.x, p.y, { ctrlKey: true }); }
    expect(kfUi.multi.size).toBe(3);
    rightClickKey('dim', k2);
    click(chip('EASE OUT'));
    expect([k0[2], k1[2], k2[2], k3[2]]).toEqual(['easeout', 'easeout', undefined, undefined]);
  });
});

describe('the keyboard while the dialog is open', () => {
  it('Esc closes it and keeps the key selected; Delete and F do nothing until it is closed', () => {
    const k1 = dim().keys[1];
    rightClickKey('dim', k1);
    expect(useApp.getState().kfMenu).not.toBeNull();
    press('Delete'); press('Backspace'); press('f'); press('F');
    expect(dim().keys).toHaveLength(4);
    expect(dim().keys).toContain(k1);
    expect(useApp.getState().kfMenu).not.toBeNull();
    press('Escape');
    expect(useApp.getState().kfMenu).toBeNull();
    expect(dialog()).toBeNull();
    expect(kfUi.keySel?.key).toBe(k1);
    // closed, the keyboard reaches the editor again: Delete removes the key that stayed selected
    press('Delete');
    expect(dim().keys).toHaveLength(3);
    expect(dim().keys).not.toContain(k1);
  });

  it('Esc closes it and keeps a multi-selection; the next Esc clears the selection', () => {
    selectFirstThree();
    rightClickKey('dim', dim().keys[0]);
    press('Delete');
    expect(dim().keys).toHaveLength(4);
    press('Escape');
    expect(useApp.getState().kfMenu).toBeNull();
    expect(kfUi.multi.size).toBe(3);
    press('Escape');
    expect(kfUi.multi.size).toBe(0);
  });
});

describe('a right-click on the curve between two keys', () => {
  it('opens the SEGMENT dialog; "Insert a key on the curve" adds a key at the value the curve has there', () => {
    const [k0, k1] = dim().keys;
    const before = [7, 7.5, 9, 11.5].map((b) => trackBaseAt(dim(), b));
    const at = curveXY('dim', 7.5);                                  // a quarter of the way from 0.2 to 0.8, linear: 0.35
    rightClick(canvas, at.x, at.y);
    const m = useApp.getState().kfMenu!;
    expect(m.target).toBe('segment');
    expect(m.key).toBe(k0);
    expect(dialog()!.textContent).toContain('SEGMENT · DIMMER · BEATS 6 → 12 · 0.20 → 0.80');
    click(item('Insert a key on the curve at beat 7.5'));
    expect(dim().keys).toHaveLength(5);
    expect(dim().keys[0]).toBe(k0);
    expect(dim().keys[2]).toBe(k1);
    expect(dim().keys[1]).toEqual([7.5, 0.35, 'linear']);          // on a linear segment the split is exact, the mode spelled out
    expect(kfUi.keySel?.key).toBe(dim().keys[1]);                    // the new key is the selection
    expect(useApp.getState().kfMenu).toBeNull();
    // a key ON the curve leaves the curve as it was
    [7, 7.5, 9, 11.5].forEach((b, i) => expect(trackBaseAt(dim(), b)).toBeCloseTo(before[i], 6));
  });

  it('its INTERPOLATION row sets that one segment only', () => {
    const [k0, k1] = dim().keys;
    const at = curveXY('dim', 14);
    rightClick(canvas, at.x, at.y);
    expect(useApp.getState().kfMenu?.target).toBe('segment');
    expect(useApp.getState().kfMenu?.key).toBe(k1);
    click(chip('SMOOTH'));
    expect(k1[2]).toBe('smooth');
    expect(k0[2]).toBeUndefined();
    expect(dim().keys[2][2]).toBeUndefined();
  });
});

describe('the LANE dialog', () => {
  it('HEIGHT + makes the lane taller, ⤢ EXPAND shows it alone, and Esc brings every lane back', () => {
    const listRow = host!.querySelector('[data-kf-lane="hue"]')!;
    fire(listRow, 'contextmenu', 5, 150, { button: 2 });
    expect(useApp.getState().kfMenu).toMatchObject({ target: 'lane', trId: 'hue', from: 'list' });
    expect(useApp.getState().kfSel).toBe('hue');
    expect(laneRow('hue').h).toBe(laneRow('dim').h);
    expect(rowCaps()).toContain('HEIGHT ×1');

    click(chip('+'));
    expect(hue().h).toBeGreaterThan(1);
    expect(hue().h).toBe(1.5);
    expect(laneRow('hue').h).toBeCloseTo(laneRow('dim').h * 1.5, 6);
    expect(laneRow('dim').h + laneRow('hue').h).toBeCloseTo(200, 6); // the two still fill the panel
    expect(rowCaps()).toContain('HEIGHT ×1.50');
    expect(useApp.getState().kfMenu).not.toBeNull();

    click(chip('⤢ EXPAND'));
    expect(E.kfSolo).toBe('hue');
    const rows = kfGeom(canvas)!.rows;
    expect(rows).toHaveLength(1);
    expect(rows[0].kind === 'track' && rows[0].track.id).toBe('hue');
    expect(rows[0].h).toBe(200);                                      // the full height of the panel
    expect(host!.querySelectorAll('.kf-track')).toHaveLength(1);
    expect(host!.textContent).toContain('⤡ HUE ALONE');
    expect(chip('⤡ SHOW ALL').classList.contains('on')).toBe(true);

    press('Escape');                                                  // the first Esc closes the dialog…
    expect(useApp.getState().kfMenu).toBeNull();
    expect(E.kfSolo).toBe('hue');
    press('Escape');                                                  // …the next one shows every lane again
    expect(E.kfSolo).toBeNull();
    expect(kfGeom(canvas)!.rows).toHaveLength(2);
    expect(host!.querySelectorAll('.kf-track')).toHaveLength(2);
    expect(hue().h).toBe(1.5);                                        // expanding is a view: the lane keeps its own height
  });

  it('NORMAL puts the lane back at the normal height', () => {
    rightClick(canvas, kfB2x(50, kfGeom(canvas)!), 150);
    expect(useApp.getState().kfMenu).toMatchObject({ target: 'lane', trId: 'hue' });
    click(chip('+')); click(chip('+'));
    expect(hue().h).toBe(2.25);
    click(chip('NORMAL'));
    expect(hue().h).toBeUndefined();
    expect(laneRow('hue').h).toBe(laneRow('dim').h);
  });
});

describe('Delete in KEYFRAMES', () => {
  it('with no key selected, does not delete the SIGNAL NOTES selection behind it', () => {
    setNotes([{ id: 'note-a', start: 2, lane: 0, dur: 1, label: 'Hit', velocity: 0.7, curve: 'hold' }]);
    E.snMulti = new Set(['note-a']);
    useApp.setState({ snSel: 'note-a' });
    fire(host!.querySelector('.kf-footer')!, 'pointerdown', 10, 230);  // KEYFRAMES is the active panel
    expect(kfUi.multi.size).toBe(0);
    expect(kfUi.keySel).toBeNull();
    press('Delete'); press('Backspace');
    expect(E.notes.map((n) => n.id)).toEqual(['note-a']);
    expect(E.snMulti.has('note-a')).toBe(true);
    expect(dim().keys).toHaveLength(4);
    // with another panel active the same Delete does reach the note selection — the KEYFRAMES gate is what kept it
    // (with SIGNAL NOTES on screen: a selection it cannot show is deleted by no Delete, 0.23.1 W3)
    fire(host!.querySelector('.elsewhere')!, 'pointerdown', 10, 10);
    const notesPanel = document.body.appendChild(document.createElement('div'));
    notesPanel.dataset.panelKey = 'notes';
    press('Delete');
    notesPanel.remove();
    expect(E.notes).toHaveLength(0);
  });
});

describe('the selection never names keys that are gone', () => {
  it('a song switch empties it', () => {
    const k1 = dim().keys[1];
    const p = keyXY('dim', k1);
    fire(canvas, 'pointerdown', p.x, p.y); fire(canvas, 'pointerup', p.x, p.y);
    expect(kfUi.keySel?.key).toBe(k1);
    songDataFor('kf-menus-next').analysis = analysis();
    act(() => { setActiveSong('kf-menus-next'); });
    expect(kfUi.keySel).toBeNull();
    expect(kfUi.multi.size).toBe(0);

    act(() => { setActiveSong('kf-menus'); refreshKeyframes(); });
    expect(dim().keys).toHaveLength(4);
    selectFirstThree();
    expect(kfUi.multi.size).toBe(3);
    act(() => { setActiveSong('kf-menus-next'); });
    expect(kfUi.multi.size).toBe(0);
    expect(kfUi.keySel).toBeNull();
  });

  it('after Ctrl-Z it holds only live keys — the copies the undo swapped in, the three the step had selected (0.24.0)', () => {
    selectFirstThree();
    const old = [...kfUi.multi];
    rightClickKey('dim', dim().keys[1]);
    click(chip('INVERT'));
    expect(dim().keys.map((k) => k[1])).toEqual([0.8, 0.2, 0.6, 0.6]);
    press('Escape');
    expect(kfUi.multi.size).toBe(3);
    const undo = press('z', { ctrlKey: true });
    expect(undo.defaultPrevented).toBe(true);
    expect(dim().keys.map((k) => k[1])).toEqual([0.2, 0.8, 0.4, 0.6]);
    const live = liveKeys();
    expect([...kfUi.multi].every((k) => live.has(k))).toBe(true);
    expect(old.some((k) => kfUi.multi.has(k))).toBe(false);          // undo swapped in copies: the old references are gone…
    expect([...kfUi.multi]).toEqual(dim().keys.slice(0, 3));          // …and the live keys at their places are selected again
    expect(kfUi.keySel).toBeNull();
    press('Delete');                                                  // Delete acts on the keys the undo gave back
    expect(dim().keys).toEqual([[24, 0.6]]);
  });

  it('after Ctrl-Z a single selected key is its live copy — the old reference is dropped, the key selected again (0.24.0)', () => {
    const k1 = dim().keys[1];
    const p = keyXY('dim', k1);
    // a press alone is a selection, not an edit (no undo step): drag the key 10 px so there is something to undo
    fire(canvas, 'pointerdown', p.x, p.y); fire(canvas, 'pointermove', p.x, p.y - 10); fire(canvas, 'pointerup', p.x, p.y - 10);
    expect(kfUi.keySel?.key).toBe(k1);
    expect(k1[1]).toBeGreaterThan(0.8);
    press('z', { ctrlKey: true });
    expect(dim().keys).not.toContain(k1);
    expect(dim().keys[1]).toEqual([12, 0.8]);
    expect(kfUi.keySel?.key).toBe(dim().keys[1]);                     // the single selection, on the live key where it was
    expect(kfUi.keySel?.i).toBe(1);
    expect(kfUi.multi.size).toBe(0);
    press('Delete');
    expect(dim().keys.map((k) => k[0])).toEqual([6, 18, 24]);
  });
});

describe('the lane row grip in the list', () => {
  it('dragging the lower edge changes the lane height; a double-click restores it', () => {
    const grip = host!.querySelector('[data-kf-lane="dim"] .kf-lrsz')!;
    expect(grip).not.toBeNull();
    const h0 = laneRow('dim').h;
    expect(h0).toBe(100);
    const bottom0 = laneRow('dim').top + h0;
    fire(grip, 'pointerdown', 5, 110);
    fire(grip, 'pointermove', 5, 160);
    fire(grip, 'pointerup', 5, 160);
    // the lower edge followed the pointer 50 px down: the other lane gave way (150 + 50 in a 200 px panel)
    expect(laneRow('dim').top + laneRow('dim').h).toBeCloseTo(bottom0 + 50, 6);
    expect(dim().h).toBe(3);
    expect(laneRow('hue').h).toBeCloseTo(50, 6);
    expect(E.kfSolo).toBeNull();                                      // the grip is not the row: no EXPAND
    fire(grip, 'dblclick', 5, 160);
    expect(dim().h).toBeUndefined();
    expect(laneRow('dim').h).toBe(laneRow('hue').h);
    expect(E.kfSolo).toBeNull();
  });

  it('a right press on the grip does not start a resize', () => {
    const grip = host!.querySelector('[data-kf-lane="dim"] .kf-lrsz')!;
    fire(grip, 'pointerdown', 5, 110, { button: 2 });
    fire(grip, 'pointermove', 5, 180, { button: 2 });
    fire(grip, 'pointerup', 5, 180, { button: 2 });
    expect(dim().h).toBeUndefined();
  });
});

describe('a lane shown alone lets go when it is gone', () => {
  it('DEL TRACK and Ctrl-Z of a duplicate leave no stale EXPAND behind', () => {
    rightClick(host!.querySelector('[data-kf-lane="hue"]')!, 5, 150);
    click(chip('⤢ EXPAND'));
    expect(E.kfSolo).toBe('hue');
    press('Escape');                                                  // closes the dialog
    act(() => { useApp.getState().setKfSel('hue'); });
    const del = [...host!.querySelectorAll<HTMLElement>('.sn-fbtn')].find((b) => b.textContent === 'DEL TRACK')!;
    click(del);
    expect(E.kfTracks.map((t) => t.id)).toEqual(['dim']);
    expect(E.kfSolo).toBeNull();
    expect([...host!.querySelectorAll('.kf-snap')].some((c) => (c.textContent ?? '').includes('ALONE'))).toBe(false);

    rightClick(host!.querySelector('[data-kf-lane="dim"]')!, 5, 60);
    click(item('Duplicate lane'));
    const copy = E.kfTracks[1];
    expect(copy.name).toBe('Dimmer copy');
    act(() => { useApp.getState().setKfMenu(null); });
    rightClick(host!.querySelector(`[data-kf-lane="${copy.id}"]`)!, 5, 150);
    click(chip('⤢ EXPAND'));
    press('Escape');
    press('z', { ctrlKey: true });
    expect(E.kfTracks.map((t) => t.id)).toEqual(['dim']);
    expect(E.kfSolo).toBeNull();
    expect(useApp.getState().kfSel).toBe('dim');
  });

  it('with KEYFRAMES in front, Esc gives back every lane before it clears a SIGNAL NOTES selection behind it', () => {
    E.snMulti = new Set(['n1']);
    fire(canvas, 'pointerdown', 390, 5); fire(canvas, 'pointerup', 390, 5);   // KEYFRAMES becomes the active panel
    rightClick(host!.querySelector('[data-kf-lane="hue"]')!, 5, 150);
    click(chip('⤢ EXPAND'));
    press('Escape');                                                  // the dialog
    press('Escape');                                                  // the expanded lane
    expect(E.kfSolo).toBeNull();
    expect(E.snMulti.size).toBe(1);
  });
});

describe('what the dialog and EXPAND leave behind', () => {
  it('⤢ on a lane makes it the selected lane and keeps only its keys selected', () => {
    marquee(20, 20, 300, 210);                                        // keys on both lanes
    expect([...kfUi.multi].some((k) => hue().keys.includes(k))).toBe(true);
    const btn = host!.querySelector<HTMLElement>('[data-kf-lane="hue"] .kf-solo')!;
    click(btn);
    expect(E.kfSolo).toBe('hue');
    expect(useApp.getState().kfSel).toBe('hue');
    expect([...kfUi.multi].every((k) => hue().keys.includes(k))).toBe(true);
  });

  it('a chip that changes nothing leaves no undo step and no unsaved mark', async () => {
    const { undoDepth } = await import('@/engine/notes');
    rightClickKey('dim', dim().keys[0]);
    const depth = undoDepth();
    click(chip('LINEAR'));                                            // DIMMER plays linear already, but its key has no mode of its own
    const afterFirst = undoDepth();
    click(chip('LINEAR'));                                            // now it has: a second click changes nothing
    expect(undoDepth()).toBe(afterFirst);
    expect(afterFirst).toBe(depth + 1);
    press('Escape');
    rightClick(host!.querySelector('[data-kf-lane="hue"]')!, 5, 150);
    const d2 = undoDepth();
    click(item('Move down'));                                         // HUE is the last lane: the item is off
    expect(undoDepth()).toBe(d2);
    expect(E.kfTracks.map((t) => t.id)).toEqual(['dim', 'hue']);
  });

  it('a dialog whose lane went away closes itself and gives the keyboard back', () => {
    rightClick(host!.querySelector('[data-kf-lane="hue"]')!, 5, 150);
    expect(useApp.getState().kfMenu).not.toBeNull();
    act(() => { E.kfTracks.splice(1, 1); refreshKeyframes(); });
    expect(useApp.getState().kfMenu).toBeNull();
    expect(dialog()).toBeNull();
  });
});

describe('QUANTIZE and the captions follow the GRID and TIME (0.24.0)', () => {
  const lastLogId = () => logEntries().at(-1)?.id ?? 0;

  it('QUANTIZE at GRID ¼ with SNAP off quantises to ¼ — the chip reads QUANTIZE ¼ BEAT — on a key and on a lane', () => {
    act(() => { setKfPrefs({ kfGrid: '1/4' }); useApp.setState({ kfSnap: false }); });
    const [, k1, k2] = dim().keys;
    act(() => { k1[0] = 12.2; k2[0] = 18.4; refreshKeyframes(); });
    rightClickKey('dim', k1);
    expect(useApp.getState().kfMenu?.key).toBe(k1);
    expect(chip('QUANTIZE ¼ BEAT').getAttribute('title')).toContain('onto the ¼ BEAT grid (16th notes), SNAP on or off');
    const mark = lastLogId();
    click(chip('QUANTIZE ¼ BEAT'));
    expect(k1[0]).toBe(12.25);                                        // ½ BEAT would have said 12
    expect(k2[0]).toBe(18.4);
    expect(logEntries().filter((e) => e.id > mark).some((e) => e.msg === 'quantised to ¼ BEAT · 1 key moved')).toBe(true);
    press('Escape');
    rightClick(host!.querySelector('[data-kf-lane="dim"]')!, 5, 60);
    expect(useApp.getState().kfMenu?.target).toBe('lane');
    click(chip('QUANTIZE ¼ BEAT'));
    expect(dim().keys.map((k) => k[0])).toEqual([6, 12.25, 18.5, 24]);
    // the default GRID names its division too
    act(() => { setKfPrefs({ kfGrid: '1/2' }); });
    expect(chip('QUANTIZE ½ BEAT')).toBeTruthy();
  });

  it('in BAR.BEAT the captions and items name bars: KEY · … · BAR 33.2.000, "Insert a key on the curve at bar 33.4.000"', () => {
    songDataFor('kf-menus-long').analysis = analysis(200);
    act(() => {
      setActiveSong('kf-menus-long');
      E.kfTracks = [
        { id: 'dim', name: 'Dimmer', addr: '/dim', color: '#ff4d8f', smooth: false, keys: [[121, 0.2], [129, 0.8], [137, 0.4]] },
        { id: 'hue', name: 'Hue', addr: '', color: '#7dd8ff', smooth: true, keys: [[6, 0.5]] },
      ];
      songDataFor('kf-menus-long').kfTracks = E.kfTracks;
      E.kfZoom = 4; E.kfOff = 110; E.kfScrollY = 0;                  // beats 110–160 on the canvas: 8 px a beat
      setKfPrefs({ timeFormat: 'barbeat' });
      refreshKeyframes();
    });
    const k = dim().keys[1];
    rightClickKey('dim', k);
    expect(useApp.getState().kfMenu?.key).toBe(k);
    expect(dialog()!.textContent).toContain('KEY · DIMMER · BAR 33.2.000 · 0.800');
    press('Escape');
    act(() => { kfUi.multi = new Set(dim().keys); kfUi.keySel = null; refreshKeyframes(); });
    rightClickKey('dim', k);
    expect(dialog()!.textContent).toContain('3 KEYS · 1 LANE · BARS 31.2.000–35.2.000');
    press('Escape');
    press('Escape');
    const at = curveXY('dim', 131);
    rightClick(canvas, at.x, at.y);
    expect(useApp.getState().kfMenu?.target).toBe('segment');
    expect(dialog()!.textContent).toContain('SEGMENT · DIMMER · BARS 33.2.000 → 35.2.000');
    const mark = lastLogId();
    click(item('Insert a key on the curve at bar 33.4.000'));
    expect(logEntries().filter((e) => e.id > mark).some((e) => e.msg.startsWith('key inserted on the curve @ bar 33.4.000 [beat 131] · Dimmer'))).toBe(true);
  });
});
