/**
 * 0.24.0 — the inspector's interpolation glyphs and the KEY dialog's INTERPOLATION chips are titled 'Linear · 1' …
 * 'Ease Out · 5': they are the keys 1–5, so they set the segments the keys set (kfEdit.modeTargetsFor), and their BEND
 * (the inspector's slider, the dialog's BEND row) bends the ones Ctrl+↑ / Ctrl+↓ bend. The final review found them still
 * on segmentStartsFor: with the ARRIVING key of a cut selected, Ease In · 4 eased the 1/1000-beat jump and nothing on
 * screen changed, the lit glyph showed the jump's mode, and the slider bent the jump. A key that is no part of a cut
 * keeps what it always did.
 *
 * A 60-beat song (120 BPM, 30 s) on a 400 px canvas; the lane CUT is [0, .2] [4, .2] [4.001, .9] [8, .5], all linear —
 * a cut at 4 (the arriving key 4, the leaving key 4.001).
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { KeyframesPanel } from '@/panels/Keyframes';
import { KfMenu } from '@/shell/KfMenus';
import { useKeyboard } from '@/shell/useKeyboard';
import { setKfPrefs, usePrefs } from '@/persist/prefs';
import { useApp } from '@/store/app';
import { E, setActiveSong, setNotes, songDataFor, type KfPoint, type KfTrack } from '@/engine/state';
import type { Analysis } from '@/engine/analysis';
import { kfUi, selectKey, selectKeys } from '@/engine/drawKf';
import { refreshKeyframes } from '@/engine/keyframes';
import { bendTau } from '@/engine/parameterEvaluation';
import { clearHistory, undo, undoDepth } from '@/engine/notes';
import { logEntries } from '@/log/log';
import { isScrubbing, pause, scrubEnd, seekTo, useTransport } from '@/engine/clock';

const rect = { left: 0, top: 0, width: 400, height: 216, right: 400, bottom: 216, x: 0, y: 0, toJSON: () => ({}) };
let root: Root | undefined;
let host: HTMLDivElement | undefined;

function analysis(beats = 60): Analysis {
  const f = new Float32Array(Math.ceil(beats / 2) * 30).fill(0.5);
  return { dur: beats / 2, sr: 44100, bpm: 120, beatDur: 0.5, totalBeats: beats, beats: [0], downbeats: [0],
    C: { full: f, low: f, bass: f, mid: f, high: f, pitch: f, energy: f, brightness: f, vocal: f, density: f },
    flux: f, wpk: f, pitchData: f, events: { KICK: [], SNARE: [], HAT: [] }, allEvents: [], bassNotes: [],
    sections: [{ start: 0, end: beats / 2, name: 'Verse', color: '#abcdef', e: 0.5 }] } as Analysis;
}

function Harness() {
  useKeyboard();
  return (
    <>
      <div data-panel-key="keyframes"><KeyframesPanel /></div>
      <KfMenu />
    </>
  );
}

const lane = (id: string) => E.kfTracks.find((t) => t.id === id)!;
const modes = (id: string) => lane(id).keys.map((k) => k[2]);
const lastLogId = () => logEntries().at(-1)?.id ?? 0;
const msgsSince = (mark: number) => logEntries().filter((e) => e.id > mark).map((e) => e.msg);

function setLanes(tracks: KfTrack[]) {
  act(() => {
    E.kfTracks = tracks;
    songDataFor('kf-cut-targets').kfTracks = tracks;
    refreshKeyframes();
  });
}
/** The lane with the cut at 4, and a plain lane beside it. */
function lanes() {
  setLanes([
    { id: 'cut', name: 'Cut', addr: '', color: '#7dd8ff', smooth: false, keys: [[0, 0.2, 'linear'], [4, 0.2, 'linear'], [4.001, 0.9, 'linear'], [8, 0.5, 'linear']] as KfPoint[] },
    { id: 'dim', name: 'Dimmer', addr: '', color: '#ff4d8f', smooth: false, keys: [[0, 0.2, 'linear'], [8, 0.9, 'linear'], [16, 0.3, 'linear']] as KfPoint[] },
  ]);
}

/** The inspector's glyph titled `title` ('Ease In · 4'). */
function glyph(title: string): HTMLElement {
  const g = [...document.querySelectorAll<HTMLElement>('.kf-insp .kf-insp-g')].find((x) => x.getAttribute('title') === title);
  if (!g) throw new Error(`no glyph "${title}" in the inspector`);
  return g;
}
const litGlyphs = () => [...document.querySelectorAll('.kf-insp .kf-insp-g.on')].map((g) => g.getAttribute('title'));
/** The dialog's chip that reads `label` after its glyph ('EASE IN', '+½'). */
function chip(label: string): HTMLElement {
  const found = [...document.querySelectorAll<HTMLElement>('.kfmenu .kfm-chip')].find((c) => {
    const g = c.querySelector('.kfm-glyph')?.textContent ?? '';
    return (c.textContent ?? '').slice(g.length) === label;
  });
  if (!found) throw new Error(`no chip "${label}" in the dialog`);
  return found;
}
const rowCaps = () => [...document.querySelectorAll('.kfmenu .kfm-rcap')].map((c) => c.textContent ?? '');
const click = (el: Element) => act(() => { (el as HTMLElement).click(); });
/** The KEY dialog on `key` of lane `trId`, as a right-click on it opens it. */
function openKeyDialog(trId: string, key: KfPoint) {
  act(() => { useApp.setState({ kfMenu: { x: 10, y: 10, trId, target: 'key', key, from: 'canvas' } }); });
}
/** A drag of a bend slider to `pct` (−100 … 100), as a pointer does it: press, move, release. */
function dragSlider(input: HTMLInputElement, pct: number) {
  act(() => { input.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, cancelable: true })); });
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, String(pct));
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  act(() => { input.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, cancelable: true })); });
}
function press(key: string) {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
  act(() => { document.body.dispatchEvent(event); });
  return event;
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.spyOn(HTMLCanvasElement.prototype, 'getBoundingClientRect').mockReturnValue(rect as DOMRect);
  clearHistory();
  songDataFor('kf-cut-targets').analysis = analysis();
  setActiveSong('kf-cut-targets');
  E.kfTracks = [];
  E.paramGroups = [];
  E.lanes = [{ name: 'Low', color: '#f00' }];
  setNotes([]);
  E.kfZoom = 1; E.kfOff = 0; E.kfScrollY = 0; E.kfSolo = null;
  kfUi.multi = new Set(); kfUi.keySel = null; kfUi.drag = null; kfUi.marquee = null;
  useApp.setState({ ready: true, kfSnap: true, kfSel: null, kfMenu: null, snSel: null, edMenu: null, kfDraw: false });
  setKfPrefs({ timeFormat: 'beats', kfGrid: '1/2' });
  usePrefs.setState((s) => ({ editorVisibility: { ...s.editorVisibility, keyframes: { ...s.editorVisibility.keyframes, tempo: false } }, rev: s.rev + 1 }));
  useTransport.setState({ playing: false, dur: 30, loopA: null, loopB: null, loopOn: false });
  seekTo(0);
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host);
  act(() => { root!.render(<Harness />); });
  act(() => { refreshKeyframes(); });
  // KEYFRAMES in front: 1–5 reach it
  act(() => { host!.querySelector('[data-panel-key="keyframes"]')!.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true })); });
  lanes();
});
afterEach(() => {
  if (isScrubbing()) scrubEnd();
  pause();
  if (root) act(() => { root!.unmount(); });
  root = undefined; host?.remove(); host = undefined;
  setKfPrefs({ timeFormat: 'beats', kfGrid: '1/2' });
  vi.restoreAllMocks(); vi.unstubAllGlobals();
});

describe('the inspector on the arriving key of a cut', () => {
  it('Ease In · 4 eases the segment LEAVING the cut — the same as the key 4, never the 1/1000-beat jump', () => {
    act(() => { selectKey(lane('cut'), lane('cut').keys[1]); });
    const depth = undoDepth();
    click(glyph('Ease In · 4'));
    const byGlyph = modes('cut');
    expect(byGlyph).toEqual(['linear', 'linear', 'easein', 'linear']);
    expect(undoDepth()).toBe(depth + 1);
    expect(litGlyphs()).toEqual(['Ease In · 4']);
    act(() => { undo(); });
    expect(modes('cut')).toEqual(['linear', 'linear', 'linear', 'linear']);
    act(() => { selectKey(lane('cut'), lane('cut').keys[1]); });
    press('4');
    expect(modes('cut')).toEqual(byGlyph);
  });

  it('the lit glyph is the mode of the segment leaving the cut, not the mode of the jump', () => {
    lane('cut').keys[1][2] = 'stepped';                                // (the jump: nothing anyone sees)
    lane('cut').keys[2][2] = 'easeout';
    act(() => { refreshKeyframes(); selectKey(lane('cut'), lane('cut').keys[1]); });
    expect(litGlyphs()).toEqual(['Ease Out · 5']);
  });

  it('a glyph that changes nothing takes no undo step', () => {
    act(() => { selectKey(lane('cut'), lane('cut').keys[1]); });
    const depth = undoDepth();
    click(glyph('Linear · 1'));
    expect(undoDepth()).toBe(depth);
  });

  it('the BEND slider bends the segment leaving the cut, and leaves the jump as it is', () => {
    act(() => { selectKey(lane('cut'), lane('cut').keys[1]); });
    const slider = document.querySelector<HTMLInputElement>('.kf-insp .kf-insp-bend');
    expect(slider).not.toBeNull();
    const depth = undoDepth();
    dragSlider(slider!, 50);
    expect(lane('cut').keys[1][2]).toBe('linear');
    expect(bendTau(lane('cut').keys[2][2])).toBeCloseTo(0.5, 6);
    expect(undoDepth()).toBe(depth + 1);
  });

  it('the leaving key of the cut: the same segment', () => {
    act(() => { selectKey(lane('cut'), lane('cut').keys[2]); });
    click(glyph('Ease Out · 5'));
    expect(modes('cut')).toEqual(['linear', 'linear', 'easeout', 'linear']);
  });

  it('a cut that ends the lane: its keys mean the segment arriving at it — the glyph and the slider alike', () => {
    lane('cut').keys = [[0, 0.2, 'linear'], [4, 0.9, 'linear'], [4.001, 0.1, 'linear']] as KfPoint[];
    act(() => { refreshKeyframes(); selectKey(lane('cut'), lane('cut').keys[1]); });
    click(glyph('Stepped · 3'));
    expect(modes('cut')).toEqual(['stepped', 'linear', 'linear']);
    act(() => { undo(); selectKey(lane('cut'), lane('cut').keys[2]); });
    dragSlider(document.querySelector<HTMLInputElement>('.kf-insp .kf-insp-bend')!, -40);
    expect(bendTau(lane('cut').keys[0][2])).toBeCloseTo(-0.4, 6);
    expect(lane('cut').keys[1][2]).toBe('linear');
  });

  it('a marquee over the whole lane: every segment but the jump of the cut, the jump counted in the undo label', () => {
    lane('cut').keys[1][2] = 'stepped';                                // the jump's mode does not light a glyph either
    act(() => { refreshKeyframes(); selectKeys([...lane('cut').keys]); });
    expect(litGlyphs()).toEqual(['Linear · 1']);
    const mark = lastLogId();
    click(glyph('Ease Out · 5'));
    expect(modes('cut')).toEqual(['easeout', 'stepped', 'easeout', 'linear']);
    expect(msgsSince(mark)).toContain('ease out · 2 segments (1 cut left alone)');
  });
});

describe('the KEY dialog on the arriving key of a cut', () => {
  it('EASE IN eases the segment leaving the cut, the chip lights, the row says which segment', () => {
    const k = lane('cut').keys[1];
    act(() => { selectKey(lane('cut'), k); });
    openKeyDialog('cut', k);
    expect(rowCaps()).toContain('SEGMENT AFTER IT');
    const depth = undoDepth();
    click(chip('EASE IN'));
    expect(modes('cut')).toEqual(['linear', 'linear', 'easein', 'linear']);
    expect(undoDepth()).toBe(depth + 1);
    expect(chip('EASE IN').classList.contains('on')).toBe(true);
    expect(useApp.getState().kfMenu).not.toBeNull();
  });

  it('the BEND row bends the segment leaving the cut, not the jump', () => {
    const k = lane('cut').keys[1];
    act(() => { selectKey(lane('cut'), k); });
    openKeyDialog('cut', k);
    click(chip('+½'));
    expect(lane('cut').keys[1][2]).toBe('linear');
    expect(bendTau(lane('cut').keys[2][2])).toBeCloseTo(0.5, 6);
    dragSlider(document.querySelector<HTMLInputElement>('.kfmenu .kfm-bend')!, -30);
    expect(lane('cut').keys[1][2]).toBe('linear');
    expect(bendTau(lane('cut').keys[2][2])).toBeCloseTo(-0.3, 6);
  });

  it('a selection of the whole lane: the chips set every segment but the jump, the row and the log count the cut', () => {
    act(() => { selectKeys([...lane('cut').keys]); });
    openKeyDialog('cut', lane('cut').keys[1]);
    expect(rowCaps()).toContain('2 SEGMENTS BETWEEN THEM (1 CUT LEFT ALONE)');
    const depth = undoDepth();
    const mark = lastLogId();
    click(chip('STEPPED'));
    expect(modes('cut')).toEqual(['stepped', 'linear', 'stepped', 'linear']);
    expect(undoDepth()).toBe(depth + 1);
    expect(msgsSince(mark)).toContain('stepped · 2 segments (1 cut left alone)');
  });

  it('a cut that ends the lane: the row reads SEGMENT INTO IT and sets the segment arriving at the cut', () => {
    lane('cut').keys = [[0, 0.2, 'linear'], [4, 0.9, 'linear'], [4.001, 0.1, 'linear']] as KfPoint[];
    act(() => { refreshKeyframes(); });
    const k = lane('cut').keys[1];
    act(() => { selectKey(lane('cut'), k); });
    openKeyDialog('cut', k);
    expect(rowCaps()).toContain('SEGMENT INTO IT');
    click(chip('EASE OUT'));
    expect(modes('cut')).toEqual(['easeout', 'linear', 'linear']);
  });
});

describe('a key that is no part of a cut keeps what it did', () => {
  it('the inspector: a middle key sets the segment leaving it, the last key the one arriving; the slider bends it', () => {
    const [k0, k1, k2] = lane('dim').keys;
    act(() => { selectKey(lane('dim'), k1); });
    click(glyph('Ease In · 4'));
    expect([k0[2], k1[2], k2[2]]).toEqual(['linear', 'easein', 'linear']);
    act(() => { selectKey(lane('dim'), k2); });
    click(glyph('Smooth · 2'));
    expect([k0[2], k1[2], k2[2]]).toEqual(['linear', 'smooth', 'linear']);
    act(() => { selectKey(lane('dim'), k0); });
    dragSlider(document.querySelector<HTMLInputElement>('.kf-insp .kf-insp-bend')!, 20);
    expect(bendTau(k0[2])).toBeCloseTo(0.2, 6);
  });

  it('the KEY dialog: SEGMENT AFTER IT on a middle key, SEGMENT INTO IT on the last, the chips set those', () => {
    const [k0, k1, k2] = lane('dim').keys;
    act(() => { selectKey(lane('dim'), k1); });
    openKeyDialog('dim', k1);
    expect(rowCaps()).toContain('SEGMENT AFTER IT');
    click(chip('STEPPED'));
    expect([k0[2], k1[2], k2[2]]).toEqual(['linear', 'stepped', 'linear']);
    act(() => { useApp.setState({ kfMenu: null }); selectKey(lane('dim'), k2); });
    openKeyDialog('dim', k2);
    expect(rowCaps()).toContain('SEGMENT INTO IT');
    click(chip('EASE OUT'));
    expect([k0[2], k1[2], k2[2]]).toEqual(['linear', 'easeout', 'linear']);
  });
});
