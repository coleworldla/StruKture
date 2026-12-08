/**
 * 0.24.0 — the selection survives undo and redo. An undo swaps in copies of the keys, and the selection let go of
 * every one: after Ctrl+Z nothing was selected. A step now carries its selection by (lane, index) — shell/undoSelection
 * registers the hooks with engine/notes — so Ctrl+Z selects the keys the step's edit touched, at their old places, and
 * Ctrl+Y the keys as the edit left them. The lane a song load selected stays the app's choice through both (kfSelAuto:
 * F from another panel keys nothing), a key hidden by EXPAND or a folded parameter is shown, and the capture is one pass
 * over the keys however many are selected.
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { KeyframesPanel } from '@/panels/Keyframes';
import { useKeyboard } from './useKeyboard';
import { captureUndoSelection, restoreUndoSelection } from './undoSelection';
import { edit } from './KfMenus';
import { usePrefs } from '@/persist/prefs';
import { useApp } from '@/store/app';
import { logEntries } from '@/log/log';
import { E, setActiveSong, setNotes, songDataFor, type KfPoint, type KfTrack } from '@/engine/state';
import type { Analysis } from '@/engine/analysis';
import { expandLane, kfB2x, kfGeom, kfUi, selectKey, selectKeys, type KfPlacedRow } from '@/engine/drawKf';
import { refreshKeyframes } from '@/engine/keyframes';
import { patchGroup } from '@/engine/parameterGroups';
import { clearHistory, redoDepth, undoDepth } from '@/engine/notes';
import { setSongTempoMap } from '@/engine/tempo';
import { handleMcpRequest } from '@/engine/mcp';
import { activateSong } from '@/engine/songs';
import { isScrubbing, pause, scrubEnd, seekTo, setBuffer, useTransport } from '@/engine/clock';

/** An AudioContext that does nothing (a song activation builds one). */
class FakeAudioContext {
  currentTime = 0; outputLatency = 0; destination = {}; state = 'running';
  resume() { return Promise.resolve(); }
  createBufferSource() { return { buffer: null, playbackRate: { value: 1 }, onended: null, connect: (n: unknown) => n, start() {}, stop() {} }; }
  getOutputTimestamp() { return { contextTime: this.currentTime, performanceTime: performance.now() }; }
}
vi.stubGlobal('AudioContext', FakeAudioContext);

/* The canvas is 400 × 216 px, the song 60 beats: a beat is 6⅔ px. The BPM strip is hidden, the lanes start at y 16. */
const rect = { left: 0, top: 0, width: 400, height: 216, right: 400, bottom: 216, x: 0, y: 0, toJSON: () => ({}) };
let root: Root | undefined;
let host: HTMLDivElement | undefined;
let canvas: HTMLCanvasElement;

function analysis(): Analysis {
  const f = new Float32Array(900).fill(0.5);
  return { dur: 30, sr: 44100, bpm: 120, beatDur: 0.5, totalBeats: 60, beats: [0], downbeats: [0],
    C: { full: f, low: f, bass: f, mid: f, high: f, pitch: f, energy: f, brightness: f, vocal: f, density: f },
    flux: f, wpk: f, pitchData: f, events: { KICK: [], SNARE: [], HAT: [] }, allEvents: [], bassNotes: [], sections: [] } as Analysis;
}
const tracks = (): KfTrack[] => [
  { id: 'dim', name: 'Dimmer', addr: '/dim', color: '#ff4d8f', smooth: false, keys: [[6, 0.2, 'linear'], [12, 0.8, 'linear'], [18, 0.4, 'linear'], [24, 0.6, 'linear']] as KfPoint[] },
  { id: 'hue', name: 'Hue', addr: '/hue', color: '#7dd8ff', smooth: false, keys: [[6, 0.5, 'linear'], [30, 0.5, 'linear']] as KfPoint[] },
];

function Harness() {
  useKeyboard();
  return (
    <>
      <div data-panel-key="keyframes"><KeyframesPanel /></div>
      <div data-panel-key="waveform"><div data-wf>WAVEFORM</div></div>
    </>
  );
}
function mount() {
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host);
  act(() => { root!.render(<Harness />); });
  act(() => { refreshKeyframes(); });
  canvas = host.querySelector('canvas')!;
}
function fire(el: Element, type: string, x: number, y: number, init: MouseEventInit = {}) {
  act(() => { el.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, clientX: Math.round(x), clientY: Math.round(y), button: 0, ...init })); });
}
function press(key: string, init: KeyboardEventInit = {}) {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init });
  act(() => { document.body.dispatchEvent(event); });
  return event;
}
function activate(selector: string) { act(() => { host!.querySelector(selector)!.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true })); }); }
const lane = (id: string) => E.kfTracks.find((t) => t.id === id)!;
const dim = () => lane('dim');
function laneRow(id: string): KfPlacedRow { return kfGeom(canvas)!.rows.find((r) => r.kind === 'track' && r.track.id === id)!; }
function keyXY(trId: string, key: KfPoint) {
  const row = laneRow(trId);
  return { x: kfB2x(key[0], kfGeom(canvas)!), y: row.top + 6 + (1 - key[1]) * (row.h - 12) };
}
const call = async (name: string, args: Record<string, unknown> = {}) => {
  const r = (await handleMcpRequest('tools/call', { name, arguments: args })) as { content: { text: string }[]; isError: boolean };
  return { ...r, value: r.isError ? r.content[0].text : JSON.parse(r.content[0].text) };
};

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.spyOn(HTMLCanvasElement.prototype, 'getBoundingClientRect').mockReturnValue(rect as DOMRect);
  clearHistory();
  songDataFor('undo-sel').analysis = analysis();
  setActiveSong('undo-sel');
  E.kfTracks = tracks();
  songDataFor('undo-sel').kfTracks = E.kfTracks;
  E.paramGroups = []; songDataFor('undo-sel').paramGroups = [];
  E.lanes = [{ name: 'Low', color: '#f00' }];
  setNotes([]);
  E.kfZoom = 1; E.kfOff = 0; E.kfScrollY = 0; E.kfSolo = null;
  kfUi.multi = new Set(); kfUi.keySel = null; kfUi.drag = null; kfUi.marquee = null;
  useApp.setState({ ready: true, kfSnap: true, kfSel: 'dim', kfSelAuto: false, kfMenu: null, kfDraw: false, snSel: null, songs: [], activeSong: 0 });
  usePrefs.setState((s) => ({ editorVisibility: { ...s.editorVisibility, keyframes: { ...s.editorVisibility.keyframes, tempo: false } }, rev: s.rev + 1 }));
  useTransport.setState({ playing: false, dur: 30, loopA: null, loopB: null, loopOn: false });
  seekTo(0);
  mount();
});
afterEach(() => {
  if (isScrubbing()) scrubEnd();
  pause(); setBuffer(null);
  if (root) act(() => { root!.unmount(); });
  root = undefined; host?.remove(); host = undefined;
  vi.restoreAllMocks();
});

describe('Ctrl+Z and Ctrl+Y select the keys the step touched', () => {
  it('drag three keys, Ctrl+Z: the three are selected at their old places (the live copies); Ctrl+Y: the moved keys', () => {
    act(() => { selectKeys(dim().keys.slice(0, 3)); });
    const old = [...kfUi.multi];
    const p = keyXY('dim', dim().keys[1]);
    // 4 beats right (a beat is 6⅔ px): every selected key moves with the one grabbed
    fire(canvas, 'pointerdown', p.x, p.y); fire(canvas, 'pointermove', p.x + 80 / 3, p.y); fire(canvas, 'pointerup', p.x + 80 / 3, p.y);
    expect(dim().keys.map((k) => k[0])).toEqual([10, 16, 22, 24]);
    expect(undoDepth()).toBe(1);
    press('z', { ctrlKey: true });
    expect(dim().keys.map((k) => k[0])).toEqual([6, 12, 18, 24]);
    expect(old.some((k) => dim().keys.includes(k))).toBe(false);    // the undo swapped in copies…
    expect([...kfUi.multi]).toEqual(dim().keys.slice(0, 3));        // …and those are the selection, by lane and index
    expect(kfUi.keySel).toBeNull();
    press('y', { ctrlKey: true });
    expect(dim().keys.map((k) => k[0])).toEqual([10, 16, 22, 24]);
    expect([...kfUi.multi]).toEqual(dim().keys.slice(0, 3));        // the keys as the drag left them
    expect(redoDepth()).toBe(0);
    expect(undoDepth()).toBe(1);
  });

  it('Delete one key, Ctrl+Z: the key is back AND selected', () => {
    activate('[data-panel-key="keyframes"]');
    act(() => { selectKey(dim(), dim().keys[2]); });
    press('Delete');
    expect(dim().keys.map((k) => k[0])).toEqual([6, 12, 24]);
    expect(kfUi.keySel).toBeNull();
    press('z', { ctrlKey: true });
    expect(dim().keys.map((k) => k[0])).toEqual([6, 12, 18, 24]);
    expect(kfUi.keySel?.key).toBe(dim().keys[2]);                   // the one selected key, as it was
    expect(kfUi.keySel?.trId).toBe('dim');
    expect(kfUi.multi.size).toBe(0);
    press('y', { ctrlKey: true });                                   // redo: deleted again, nothing left selected
    expect(dim().keys.map((k) => k[0])).toEqual([6, 12, 24]);
    expect(kfUi.keySel).toBeNull();
  });

  it('a song load\'s lane stays the app\'s choice through an MCP set_keyframes, Ctrl+Z and Ctrl+Y: F from the WAVEFORM keys nothing', async () => {
    useApp.setState({ songs: [{ id: 'undo-sel-song', name: 'Song', dur: 30, bpm: 120, nEv: 0, tcOffset: '00:00:00:00', source: '', jobs: { stems: '—', analyze: '—', midi: '—', cues: '—' } }], activeSong: 0 });
    const d = songDataFor('undo-sel-song');
    d.buffer = { duration: 30, numberOfChannels: 1, length: 30 * 44100, sampleRate: 44100 } as unknown as AudioBuffer;
    d.analysis = analysis(); d.seeded = true; d.notes = []; d.kfTracks = tracks(); d.paramGroups = [];
    await act(async () => { await activateSong(0); });
    expect(useApp.getState()).toMatchObject({ kfSel: 'dim', kfSelAuto: true });
    clearHistory();
    const r = await call('set_keyframes', { track: 'Dimmer', keys: [[40, 0.5, 'linear']] });
    expect(r.isError).toBe(false);
    expect(undoDepth()).toBe(1);
    press('z', { ctrlKey: true });
    expect(dim().keys.map((k) => k[0])).toEqual([6, 12, 18, 24]);
    expect(useApp.getState()).toMatchObject({ kfSel: 'dim', kfSelAuto: true });
    press('y', { ctrlKey: true });
    expect(dim().keys.map((k) => k[0])).toEqual([6, 12, 18, 24, 40]);
    expect(useApp.getState()).toMatchObject({ kfSel: 'dim', kfSelAuto: true });   // never made Cole's pick by the restore
    activate('[data-wf]');
    const depth = undoDepth();
    seekTo(14);                                                      // beat 28
    press('f');
    expect(dim().keys.map((k) => k[0])).toEqual([6, 12, 18, 24, 40]);
    expect(lane('hue').keys).toHaveLength(2);
    expect(undoDepth()).toBe(depth);
  });
});

describe('a restored key hidden now is shown', () => {
  it('EXPAND on another lane: dropped, so the key selected again can be seen', () => {
    act(() => { selectKey(dim(), dim().keys[1]); });
    act(() => { edit('lifted 1 key', () => { dim().keys[1][1] = 0.9; return 1; }); });
    act(() => { expandLane('hue'); });
    expect(E.kfSolo).toBe('hue');
    expect(kfUi.keySel).toBeNull();                                  // (DIMMER is hidden: its key left the selection)
    press('z', { ctrlKey: true });
    expect(dim().keys[1][1]).toBe(0.8);
    expect(E.kfSolo).toBeNull();
    expect(kfUi.keySel?.key).toBe(dim().keys[1]);
  });

  it('EXPAND on the key\'s own lane stays', () => {
    act(() => { selectKey(dim(), dim().keys[1]); });
    act(() => { edit('lifted 1 key', () => { dim().keys[1][1] = 0.9; return 1; }); });
    act(() => { expandLane('dim'); });
    press('z', { ctrlKey: true });
    expect(E.kfSolo).toBe('dim');
    expect(kfUi.keySel?.key).toBe(dim().keys[1]);
  });

  it('a key in a folded parameter: the parameter opens', () => {
    E.paramGroups = [{ id: 'g1', label: 'Light', kind: 'vec2', linkKeyEdits: false, collapsed: true, components: [
      { id: 'c1', label: 'X', scalarTrackId: 'dim', units: '', authoredRange: [0, 1], constantValue: 0 },
      { id: 'c2', label: 'Y', scalarTrackId: 'hue', units: '', authoredRange: [0, 1], constantValue: 0 },
    ] }];
    songDataFor('undo-sel').paramGroups = E.paramGroups;
    // keys selected while folded (a KEY on the header, a Ctrl-A made before the fold): the step is taken with them
    kfUi.multi = new Set([dim().keys[0], dim().keys[1]]);
    act(() => { edit('lifted 2 keys', () => { dim().keys[0][1] = 0.9; dim().keys[1][1] = 0.9; return 2; }); });
    press('z', { ctrlKey: true });
    expect(E.paramGroups[0].collapsed).toBe(false);
    expect([...kfUi.multi]).toEqual([dim().keys[0], dim().keys[1]]);
  });

  it('a parameter folded after the edit: the redo gives the keys back selected, and opens it', () => {
    E.paramGroups = [{ id: 'g1', label: 'Light', kind: 'vec2', linkKeyEdits: false, components: [
      { id: 'c1', label: 'X', scalarTrackId: 'dim', units: '', authoredRange: [0, 1], constantValue: 0 },
      { id: 'c2', label: 'Y', scalarTrackId: 'hue', units: '', authoredRange: [0, 1], constantValue: 0 },
    ] }];
    songDataFor('undo-sel').paramGroups = E.paramGroups;
    act(() => { selectKeys([dim().keys[2]]); });
    act(() => { edit('lifted 1 key', () => { dim().keys[2][1] = 0.9; return 1; }); });
    act(() => { patchGroup('g1', { collapsed: true }, false); });
    press('z', { ctrlKey: true });
    press('y', { ctrlKey: true });
    expect(dim().keys[2][1]).toBe(0.9);
    expect(E.paramGroups[0].collapsed).toBe(false);
    expect([...kfUi.multi]).toEqual([dim().keys[2]]);
  });
});

describe('a lane shown alone stays the selected lane through Ctrl+Z and Ctrl+Y', () => {
  // expandLane's rule: the lane shown alone is the selected lane, so F, paste and the footer act on what is on screen.
  // A step taken with another lane selected and no key there (a cue from M, a SIGNAL NOTES / section / tempo edit, an
  // MCP set_keyframes) used to put that lane back under the EXPAND — and F keyed a lane nobody could see.
  const huePicked = () => {
    useApp.setState({ kfSel: 'hue', kfSelAuto: false });
    E.cues = []; songDataFor('undo-sel').cues = E.cues;
    activate('[data-panel-key="keyframes"]');
  };
  const lastKeyLine = () => logEntries().map((e) => e.msg).filter((m) => m.startsWith('key @')).at(-1);

  it('HUE picked, M adds a cue, EXPAND DIMMER, Ctrl+Z: DIMMER stays the selected lane, and F keys the lane on screen', () => {
    huePicked();
    press('m');                                                      // a cue: one step, taken with HUE selected
    expect(E.cues).toHaveLength(1);
    expect(undoDepth()).toBe(1);
    act(() => { expandLane('dim'); });
    expect(useApp.getState().kfSel).toBe('dim');
    press('z', { ctrlKey: true });
    expect(E.cues).toHaveLength(0);
    expect(E.kfSolo).toBe('dim');
    expect(useApp.getState()).toMatchObject({ kfSel: 'dim', kfSelAuto: false });
    seekTo(14);                                                      // beat 28
    press('f');
    expect(dim().keys.map((k) => k[0])).toEqual([6, 12, 18, 24, 28]);
    expect(lane('hue').keys).toHaveLength(2);
    expect(lastKeyLine()).toMatch(/^key @ beat 28 · Dimmer/);
  });

  it('the same on redo: M, Ctrl+Z, EXPAND DIMMER, Ctrl+Y — DIMMER stays selected', () => {
    huePicked();
    press('m');
    press('z', { ctrlKey: true });
    act(() => { expandLane('dim'); });
    press('y', { ctrlKey: true });
    expect(E.cues).toHaveLength(1);
    expect(E.kfSolo).toBe('dim');
    expect(useApp.getState().kfSel).toBe('dim');
  });

  it('keys only on the lane shown alone: EXPAND stays and so does its lane, not the lane picked when the step was taken', () => {
    huePicked();
    act(() => { selectKey(dim(), dim().keys[1]); });
    act(() => { edit('lifted 1 key', () => { dim().keys[1][1] = 0.9; return 1; }); });
    act(() => { expandLane('dim'); });
    press('z', { ctrlKey: true });
    expect(dim().keys[1][1]).toBe(0.8);
    expect(E.kfSolo).toBe('dim');
    expect(kfUi.keySel?.key).toBe(dim().keys[1]);
    expect(useApp.getState().kfSel).toBe('dim');
  });

  it('the lane shown alone stays Cole\'s pick through a Ctrl+Z of a step the app\'s own lane choice was on (F from the WAVEFORM keys it)', () => {
    useApp.setState({ kfSel: 'dim', kfSelAuto: true });                // as a song load leaves it
    E.cues = []; songDataFor('undo-sel').cues = E.cues;
    activate('[data-panel-key="keyframes"]');
    press('m');                                                      // one cue step, taken with the app's lane choice
    act(() => { expandLane('dim'); });                               // EXPAND makes DIMMER the pick
    expect(useApp.getState()).toMatchObject({ kfSel: 'dim', kfSelAuto: false });
    press('z', { ctrlKey: true });
    expect(E.cues).toHaveLength(0);
    expect(useApp.getState()).toMatchObject({ kfSel: 'dim', kfSelAuto: false });
    activate('[data-wf]');
    seekTo(14);
    press('f');
    expect(dim().keys.map((k) => k[0])).toEqual([6, 12, 18, 24, 28]);
  });

  it('a key on another lane still lets EXPAND go, and then the step\'s lane comes back as it was chosen', () => {
    huePicked();
    act(() => { selectKey(lane('hue'), lane('hue').keys[0]); });
    act(() => { edit('lifted 1 key', () => { lane('hue').keys[0][1] = 0.9; return 1; }); });
    act(() => { expandLane('dim'); });
    press('z', { ctrlKey: true });
    expect(E.kfSolo).toBeNull();
    expect(kfUi.keySel?.key).toBe(lane('hue').keys[0]);
    expect(useApp.getState()).toMatchObject({ kfSel: 'hue', kfSelAuto: false });
  });
});

describe('the selected lane comes back only with a key of its own (no EXPAND)', () => {
  // 0.23.1 left the selected lane alone on Ctrl+Z. 0.24.0 put the step's lane back on EVERY undo and redo — a cue, a
  // SIGNAL NOTES, section or tempo step too — so Cole's later pick was lost and F from another panel keyed the old lane,
  // or nothing (the app's choice). The step's lane now comes back only when a key it restores lies on that lane.
  it('the app chose DIMMER, M adds a cue, Cole picks HUE, Ctrl+Z from the WAVEFORM: HUE stays picked and F keys HUE', () => {
    useApp.setState({ kfSel: 'dim', kfSelAuto: true });                // as a song load leaves it
    E.cues = []; songDataFor('undo-sel').cues = E.cues;
    activate('[data-panel-key="keyframes"]');
    press('m');                                                      // a cue: one step, taken with the app's lane choice
    expect(undoDepth()).toBe(1);
    act(() => { useApp.getState().setKfSel('hue'); });               // Cole picks HUE
    activate('[data-wf]');
    press('z', { ctrlKey: true });
    expect(E.cues).toHaveLength(0);
    expect(useApp.getState()).toMatchObject({ kfSel: 'hue', kfSelAuto: false });
    seekTo(14);                                                      // beat 28
    press('f');
    expect(lane('hue').keys.map((k) => k[0])).toEqual([6, 28, 30]);
    expect(dim().keys.map((k) => k[0])).toEqual([6, 12, 18, 24]);
  });

  it('HUE picked, M, Cole picks DIMMER, Ctrl+Z from the WAVEFORM: DIMMER stays picked and F keys DIMMER, not HUE', () => {
    useApp.setState({ kfSel: 'hue', kfSelAuto: false });
    E.cues = []; songDataFor('undo-sel').cues = E.cues;
    activate('[data-panel-key="keyframes"]');
    press('m');
    act(() => { useApp.getState().setKfSel('dim'); });
    activate('[data-wf]');
    press('z', { ctrlKey: true });
    expect(E.cues).toHaveLength(0);
    expect(useApp.getState()).toMatchObject({ kfSel: 'dim', kfSelAuto: false });
    // the redo of the cue leaves the pick alone too
    press('y', { ctrlKey: true });
    expect(E.cues).toHaveLength(1);
    expect(useApp.getState()).toMatchObject({ kfSel: 'dim', kfSelAuto: false });
    seekTo(14);
    press('f');
    expect(dim().keys.map((k) => k[0])).toEqual([6, 12, 18, 24, 28]);
    expect(lane('hue').keys.map((k) => k[0])).toEqual([6, 30]);
  });

  it('a key step on HUE, another lane picked since: Ctrl+Z selects the key again and HUE with it', () => {
    useApp.setState({ kfSel: 'hue', kfSelAuto: false });
    act(() => { selectKey(lane('hue'), lane('hue').keys[0]); });
    act(() => { edit('lifted 1 key', () => { lane('hue').keys[0][1] = 0.9; return 1; }); });
    act(() => { useApp.getState().setKfSel('dim'); });
    activate('[data-wf]');
    press('z', { ctrlKey: true });
    expect(lane('hue').keys[0][1]).toBe(0.5);
    expect(kfUi.keySel?.key).toBe(lane('hue').keys[0]);
    expect(useApp.getState()).toMatchObject({ kfSel: 'hue', kfSelAuto: false });
  });

  it('keys restored on DIMMER only while the step had HUE picked: the live pick stays', () => {
    useApp.setState({ kfSel: 'hue', kfSelAuto: false });
    act(() => { selectKey(dim(), dim().keys[1]); });
    act(() => { edit('lifted 1 key', () => { dim().keys[1][1] = 0.9; return 1; }); });
    act(() => { useApp.getState().setKfSel('dim'); });
    press('z', { ctrlKey: true });
    expect(kfUi.keySel?.key).toBe(dim().keys[1]);
    expect(useApp.getState()).toMatchObject({ kfSel: 'dim', kfSelAuto: false });
  });
});

describe('the selected lane comes back only when the step changes keys on it (a key selected when the step was taken)', () => {
  // A step records whatever is selected when it is taken — clicking a key is how a lane gets picked, so a cue from M
  // usually carries a key. Judged by that recorded key, Ctrl+Z of the cue put the step's lane back, Cole's later pick was
  // lost, and F from the WAVEFORM keyed the old lane — or nothing, when the app had chosen it. The lane now comes back
  // only when the undo (or redo) actually changes keys on it; the recorded keys are still selected again.
  const noCues = () => { E.cues = []; songDataFor('undo-sel').cues = E.cues; };

  it('A: a HUE key clicked, M, a DIMMER key clicked, Ctrl+Z from the WAVEFORM: DIMMER stays picked and F keys it', () => {
    noCues();
    useApp.setState({ kfSel: 'hue', kfSelAuto: false });
    const p = keyXY('hue', lane('hue').keys[1]);
    fire(canvas, 'pointerdown', p.x, p.y); fire(canvas, 'pointerup', p.x, p.y);
    expect(kfUi.keySel?.trId).toBe('hue');
    expect(undoDepth()).toBe(0);
    activate('[data-panel-key="keyframes"]');
    press('m');                                                      // the cue step records the HUE key
    expect(E.cues).toHaveLength(1);
    expect(undoDepth()).toBe(1);
    const q = keyXY('dim', dim().keys[1]);
    fire(canvas, 'pointerdown', q.x, q.y); fire(canvas, 'pointerup', q.x, q.y);
    expect(useApp.getState()).toMatchObject({ kfSel: 'dim', kfSelAuto: false });
    activate('[data-wf]');
    press('z', { ctrlKey: true });
    expect(E.cues).toHaveLength(0);
    expect(useApp.getState()).toMatchObject({ kfSel: 'dim', kfSelAuto: false });
    expect(kfUi.keySel?.key).toBe(lane('hue').keys[1]);             // the recorded key is selected again, as before
    seekTo(14);                                                      // beat 28
    press('f');
    expect(dim().keys.map((k) => k[0])).toEqual([6, 12, 18, 24, 28]);
    expect(lane('hue').keys.map((k) => k[0])).toEqual([6, 30]);
  });

  it('B: a HUE key selected, M, Cole picks DIMMER, Ctrl+Z from the WAVEFORM: DIMMER stays picked and F keys it', () => {
    noCues();
    useApp.setState({ kfSel: 'hue', kfSelAuto: false });
    act(() => { selectKey(lane('hue'), lane('hue').keys[1]); });
    activate('[data-panel-key="keyframes"]');
    press('m');
    act(() => { useApp.getState().setKfSel('dim'); });
    activate('[data-wf]');
    press('z', { ctrlKey: true });
    expect(E.cues).toHaveLength(0);
    expect(useApp.getState()).toMatchObject({ kfSel: 'dim', kfSelAuto: false });
    seekTo(14);
    press('f');
    expect(dim().keys.map((k) => k[0])).toEqual([6, 12, 18, 24, 28]);
    expect(lane('hue').keys.map((k) => k[0])).toEqual([6, 30]);
  });

  it('C: the app chose DIMMER, Ctrl-A, M, Cole picks HUE, Ctrl+Z from the WAVEFORM: HUE stays picked and F keys it', () => {
    noCues();
    useApp.setState({ kfSel: 'dim', kfSelAuto: true });                // as a song load leaves it
    activate('[data-panel-key="keyframes"]');
    press('a', { ctrlKey: true });
    expect(kfUi.multi.size).toBeGreaterThan(0);
    press('m');                                                      // the cue step records every key Ctrl-A selected
    act(() => { useApp.getState().setKfSel('hue'); });
    activate('[data-wf]');
    press('z', { ctrlKey: true });
    expect(E.cues).toHaveLength(0);
    expect(useApp.getState()).toMatchObject({ kfSel: 'hue', kfSelAuto: false });
    seekTo(14);
    press('f');
    expect(lane('hue').keys.map((k) => k[0])).toEqual([6, 28, 30]);
    expect(dim().keys.map((k) => k[0])).toEqual([6, 12, 18, 24]);
  });

  it('the redo of a cue taken with a HUE key selected: Cole picks DIMMER after the undo, Ctrl+Y keeps DIMMER', () => {
    noCues();
    useApp.setState({ kfSel: 'hue', kfSelAuto: false });
    act(() => { selectKey(lane('hue'), lane('hue').keys[1]); });
    activate('[data-panel-key="keyframes"]');
    press('m');
    press('z', { ctrlKey: true });                                   // the redo entry records the HUE key too
    act(() => { useApp.getState().setKfSel('dim'); });
    activate('[data-wf]');
    press('y', { ctrlKey: true });
    expect(E.cues).toHaveLength(1);
    expect(useApp.getState()).toMatchObject({ kfSel: 'dim', kfSelAuto: false });
    seekTo(14);
    press('f');
    expect(dim().keys.map((k) => k[0])).toEqual([6, 12, 18, 24, 28]);
  });

  it('a step that changes DIMMER only, taken with a HUE key selected and HUE picked: the live pick stays', () => {
    useApp.setState({ kfSel: 'hue', kfSelAuto: false });
    act(() => { selectKey(lane('hue'), lane('hue').keys[0]); });
    // (an edit of another lane than the one selected — an MCP set_keyframes on Dimmer)
    act(() => { edit('lifted 1 key', () => { dim().keys[1][1] = 0.9; return 1; }); });
    act(() => { useApp.getState().setKfSel('dim'); });
    press('z', { ctrlKey: true });
    expect(dim().keys[1][1]).toBe(0.8);
    expect(kfUi.keySel?.key).toBe(lane('hue').keys[0]);
    expect(useApp.getState()).toMatchObject({ kfSel: 'dim', kfSelAuto: false });
  });

  it('a key step on HUE: Ctrl+Z, Cole picks DIMMER, Ctrl+Y gives the key back selected and HUE with it', () => {
    useApp.setState({ kfSel: 'hue', kfSelAuto: false });
    act(() => { selectKey(lane('hue'), lane('hue').keys[0]); });
    act(() => { edit('lifted 1 key', () => { lane('hue').keys[0][1] = 0.9; return 1; }); });
    press('z', { ctrlKey: true });
    act(() => { useApp.getState().setKfSel('dim'); });
    press('y', { ctrlKey: true });
    expect(lane('hue').keys[0][1]).toBe(0.9);
    expect(kfUi.keySel?.key).toBe(lane('hue').keys[0]);
    expect(useApp.getState()).toMatchObject({ kfSel: 'hue', kfSelAuto: false });
  });
});

describe('a tempo edit taken with a key selected leaves the live pick alone on Ctrl+Z and Ctrl+Y', () => {
  // setSongTempoMap (the BPM / BEAT GRID editor, MCP set_tempo_map) re-times every key so it keeps its time on the audio.
  // Its undo was judged by the raw beats: every lane with a key after the change point counted as changed, the step's
  // recorded key lay on one, and Ctrl+Z put the step's lane back — Cole's later pick was lost and F from the WAVEFORM
  // keyed the old lane, or nothing when the app had chosen it (0.23.1 kept the pick). Keys that only kept their time on
  // the audio are no key change.
  const TEMPO = [{ start: 0, bpm: 120 }, { start: 10, bpm: 90 }];
  const noCues = () => { E.cues = []; songDataFor('undo-sel').cues = E.cues; };

  it('T1: a HUE key clicked, a tempo edit, a DIMMER key clicked, Ctrl+Z from the WAVEFORM: DIMMER stays picked and F keys it', () => {
    noCues();
    useApp.setState({ kfSel: 'hue', kfSelAuto: false });
    const p = keyXY('hue', lane('hue').keys[1]);
    fire(canvas, 'pointerdown', p.x, p.y); fire(canvas, 'pointerup', p.x, p.y);
    expect(kfUi.keySel?.trId).toBe('hue');
    act(() => { setSongTempoMap(TEMPO); });                         // the step records the HUE key
    expect(undoDepth()).toBe(1);
    expect(lane('hue').keys.map((k) => k[0])).toEqual([6, 27.5]);
    expect(dim().keys.map((k) => k[0])).toEqual([6, 12, 18, 23]);
    const q = keyXY('dim', dim().keys[1]);
    fire(canvas, 'pointerdown', q.x, q.y); fire(canvas, 'pointerup', q.x, q.y);
    expect(useApp.getState()).toMatchObject({ kfSel: 'dim', kfSelAuto: false });
    activate('[data-wf]');
    press('z', { ctrlKey: true });
    expect(E.A!.tempoMap).toBeUndefined();
    expect(lane('hue').keys.map((k) => k[0])).toEqual([6, 30]);
    expect(useApp.getState()).toMatchObject({ kfSel: 'dim', kfSelAuto: false });
    expect(kfUi.keySel?.key).toBe(lane('hue').keys[1]);             // the recorded key is selected again, as before
    seekTo(14);                                                      // beat 28
    press('f');
    expect(dim().keys.map((k) => k[0])).toEqual([6, 12, 18, 24, 28]);
    expect(lane('hue').keys.map((k) => k[0])).toEqual([6, 30]);
  });

  it('T2: the app chose DIMMER, Ctrl-A, a tempo edit, Cole picks HUE, Ctrl+Z from the WAVEFORM: HUE stays picked and F keys it', () => {
    useApp.setState({ kfSel: 'dim', kfSelAuto: true });                // as a song load leaves it
    activate('[data-panel-key="keyframes"]');
    press('a', { ctrlKey: true });
    expect(kfUi.multi.size).toBeGreaterThan(0);
    act(() => { setSongTempoMap(TEMPO); });                         // the step records every key Ctrl-A selected
    act(() => { useApp.getState().setKfSel('hue'); });
    activate('[data-wf]');
    press('z', { ctrlKey: true });
    expect(E.A!.tempoMap).toBeUndefined();
    expect(useApp.getState()).toMatchObject({ kfSel: 'hue', kfSelAuto: false });
    seekTo(14);                                                      // beat 28
    press('f');
    expect(lane('hue').keys.map((k) => k[0])).toEqual([6, 28, 30]);
    expect(dim().keys.map((k) => k[0])).toEqual([6, 12, 18, 24]);
  });

  it('Ctrl+Y: a HUE key clicked, a tempo edit, Ctrl+Z, Cole picks DIMMER, Ctrl+Y from the WAVEFORM: DIMMER stays picked and F keys it', () => {
    noCues();
    useApp.setState({ kfSel: 'hue', kfSelAuto: false });
    const p = keyXY('hue', lane('hue').keys[1]);
    fire(canvas, 'pointerdown', p.x, p.y); fire(canvas, 'pointerup', p.x, p.y);
    act(() => { setSongTempoMap(TEMPO); });
    activate('[data-panel-key="keyframes"]');
    press('z', { ctrlKey: true });                                   // the redo entry records the HUE key too
    act(() => { useApp.getState().setKfSel('dim'); });
    activate('[data-wf]');
    press('y', { ctrlKey: true });
    expect(E.A!.tempoMap).toHaveLength(2);
    expect(lane('hue').keys.map((k) => k[0])).toEqual([6, 27.5]);
    expect(useApp.getState()).toMatchObject({ kfSel: 'dim', kfSelAuto: false });
    seekTo(14);                                                      // 10 s at 120 BPM, then 4 s at 90: beat 26
    press('f');
    expect(dim().keys.map((k) => k[0])).toEqual([6, 12, 18, 23, 26]);
    expect(lane('hue').keys.map((k) => k[0])).toEqual([6, 27.5]);
  });

  it('APPLY GRID with nothing changed, a HUE key selected, Cole picks DIMMER, Ctrl+Z: the re-time onto the same map is no key change either', () => {
    const MAP = [{ start: 0, bpm: 120 }, { start: 1, bpm: 90 }, { start: 3.3, bpm: 137 }];
    act(() => { setSongTempoMap(MAP); });
    lane('hue').keys = [[8, 0.5, 'linear'], [25, 0.5, 'linear']];   // beats a re-time onto this map leaves a bit off
    const hue = [8, 25];
    useApp.setState({ kfSel: 'hue', kfSelAuto: false });
    act(() => { selectKey(lane('hue'), lane('hue').keys[1]); });
    act(() => { setSongTempoMap(MAP); });
    expect(lane('hue').keys.map((k) => k[0])).not.toEqual(hue);     // (the float's last bit: 8.000000000000002, 24.999999999999996)
    act(() => { useApp.getState().setKfSel('dim'); });
    activate('[data-wf]');
    press('z', { ctrlKey: true });
    expect(lane('hue').keys.map((k) => k[0])).toEqual(hue);
    expect(useApp.getState()).toMatchObject({ kfSel: 'dim', kfSelAuto: false });
  });

  it('a key step taken on the tempo map, another lane picked since: Ctrl+Z still brings HUE back with its key', () => {
    act(() => { setSongTempoMap(TEMPO); });
    useApp.setState({ kfSel: 'hue', kfSelAuto: false });
    act(() => { selectKey(lane('hue'), lane('hue').keys[1]); });
    act(() => { edit('moved 1 key', () => { lane('hue').keys[1][0] = 27.501; return 1; }); });
    act(() => { useApp.getState().setKfSel('dim'); });
    activate('[data-wf]');
    press('z', { ctrlKey: true });
    expect(lane('hue').keys[1][0]).toBe(27.5);
    expect(kfUi.keySel?.key).toBe(lane('hue').keys[1]);
    expect(useApp.getState()).toMatchObject({ kfSel: 'hue', kfSelAuto: false });
  });
});

describe('a restored key in a folded parameter under EXPAND on another lane', () => {
  it('EXPAND lets go and the parameter opens before the selection is pruned: the key stays selected', () => {
    E.kfTracks = [...E.kfTracks, { id: 'sat', name: 'Saturation', addr: '/sat', color: '#ffc94d', smooth: false, keys: [[10, 0.5, 'linear']] as KfPoint[] }];
    songDataFor('undo-sel').kfTracks = E.kfTracks;
    E.paramGroups = [{ id: 'g1', label: 'Light', kind: 'vec2', linkKeyEdits: false, collapsed: true, components: [
      { id: 'c1', label: 'X', scalarTrackId: 'dim', units: '', authoredRange: [0, 1], constantValue: 0 },
      { id: 'c2', label: 'Y', scalarTrackId: 'hue', units: '', authoredRange: [0, 1], constantValue: 0 },
    ] }];
    songDataFor('undo-sel').paramGroups = E.paramGroups;
    act(() => { refreshKeyframes(); });
    act(() => { expandLane('dim'); });                               // DIMMER shown alone, its parameter folded
    act(() => { selectKey(dim(), dim().keys[2]); });
    act(() => { edit('lifted 1 key', () => { dim().keys[2][1] = 0.9; return 1; }); });
    act(() => { expandLane('sat'); });
    expect(kfUi.keySel).toBeNull();                                  // (DIMMER is hidden: its key left the selection)
    press('z', { ctrlKey: true });
    expect(dim().keys[2][1]).toBe(0.4);
    expect(E.kfSolo).toBeNull();
    expect(E.paramGroups[0].collapsed).toBe(false);
    expect(kfUi.keySel?.key).toBe(dim().keys[2]);
    expect(kfUi.keySel?.trId).toBe('dim');
  });
});

describe('a Ctrl+Z then Ctrl+Y round trip gives the lane pick back', () => {
  // The undo of a key step shows the step's lane (its restored key is selected, and the lane with it). The redo then
  // brought the step's keys back and re-selected the key picked before the undo — but put the lane back only on a lane
  // whose keys it changed, and it changes the step's lane: the pick the undo had made stayed, the selected key and the
  // picked lane disagreed, and F from another panel keyed the step's lane — or nothing, when the undo had put the app's
  // own choice back. The redo entry now carries the pick the undo replaced and the pick it set: a redo onto the pick
  // the undo set puts the replaced one back; a pick Cole made since stays.
  it('A: a HUE key clicked, an arrow step on HUE, a DIMMER key clicked, Ctrl+Z, Ctrl+Y: DIMMER is picked again with its key, and F keys it', () => {
    useApp.setState({ kfSel: 'hue', kfSelAuto: false });
    const p = keyXY('hue', lane('hue').keys[0]);
    fire(canvas, 'pointerdown', p.x, p.y); fire(canvas, 'pointerup', p.x, p.y);
    activate('[data-panel-key="keyframes"]');
    press('ArrowUp');                                                // one step on HUE
    expect(lane('hue').keys[0][1]).toBe(0.51);
    expect(undoDepth()).toBe(1);
    const q = keyXY('dim', dim().keys[1]);
    fire(canvas, 'pointerdown', q.x, q.y); fire(canvas, 'pointerup', q.x, q.y);
    expect(useApp.getState()).toMatchObject({ kfSel: 'dim', kfSelAuto: false });
    press('z', { ctrlKey: true });
    expect(lane('hue').keys[0][1]).toBe(0.5);
    expect(useApp.getState()).toMatchObject({ kfSel: 'hue', kfSelAuto: false });   // the undo shows the step's lane
    expect(kfUi.keySel?.key).toBe(lane('hue').keys[0]);
    press('y', { ctrlKey: true });
    expect(lane('hue').keys[0][1]).toBe(0.51);
    expect(useApp.getState()).toMatchObject({ kfSel: 'dim', kfSelAuto: false });   // …and the redo gives DIMMER back
    expect(kfUi.keySel?.key).toBe(dim().keys[1]);                   // with the key picked on it
    activate('[data-wf]');
    seekTo(14);                                                      // beat 28
    press('f');
    expect(dim().keys.map((k) => k[0])).toEqual([6, 12, 18, 24, 28]);
    expect(lane('hue').keys.map((k) => k[0])).toEqual([6, 30]);
  });

  it('B: the app chose DIMMER, Ctrl-A, an arrow step on DIMMER, a HUE key clicked, Ctrl+Z, Ctrl+Y: HUE is picked again, and F from the WAVEFORM keys it', () => {
    useApp.setState({ kfSel: 'dim', kfSelAuto: true });                // as a song load leaves it
    activate('[data-panel-key="keyframes"]');
    press('a', { ctrlKey: true });
    press('ArrowUp');                                                // one step on DIMMER
    expect(dim().keys[0][1]).toBe(0.21);
    const q = keyXY('hue', lane('hue').keys[1]);
    fire(canvas, 'pointerdown', q.x, q.y); fire(canvas, 'pointerup', q.x, q.y);
    expect(useApp.getState()).toMatchObject({ kfSel: 'hue', kfSelAuto: false });
    press('z', { ctrlKey: true });
    expect(dim().keys[0][1]).toBe(0.2);
    expect(useApp.getState()).toMatchObject({ kfSel: 'dim', kfSelAuto: true });    // the app's choice, as the step had it
    press('y', { ctrlKey: true });
    expect(dim().keys[0][1]).toBe(0.21);
    expect(useApp.getState()).toMatchObject({ kfSel: 'hue', kfSelAuto: false });   // Cole's pick of HUE, back
    expect(kfUi.keySel?.key).toBe(lane('hue').keys[1]);
    activate('[data-wf]');
    seekTo(14);                                                      // beat 28
    press('f');
    expect(lane('hue').keys.map((k) => k[0])).toEqual([6, 28, 30]);
    expect(dim().keys.map((k) => k[0])).toEqual([6, 12, 18, 24]);
  });

  it('a pick Cole makes between the Ctrl+Z and the Ctrl+Y stays: the app chose DIMMER, the undo put that back, Cole picks DIMMER himself', () => {
    useApp.setState({ kfSel: 'dim', kfSelAuto: true });
    activate('[data-panel-key="keyframes"]');
    press('a', { ctrlKey: true });
    press('ArrowUp');
    const q = keyXY('hue', lane('hue').keys[1]);
    fire(canvas, 'pointerdown', q.x, q.y); fire(canvas, 'pointerup', q.x, q.y);
    press('z', { ctrlKey: true });
    expect(useApp.getState()).toMatchObject({ kfSel: 'dim', kfSelAuto: true });
    act(() => { useApp.getState().setKfSel('dim'); });               // no longer the pick the undo set: Cole's own
    press('y', { ctrlKey: true });
    expect(dim().keys[0][1]).toBe(0.21);
    expect(useApp.getState()).toMatchObject({ kfSel: 'dim', kfSelAuto: false });
    activate('[data-wf]');
    seekTo(14);
    press('f');
    expect(dim().keys.map((k) => k[0])).toEqual([6, 12, 18, 24, 28]);
    expect(lane('hue').keys.map((k) => k[0])).toEqual([6, 30]);
  });
});

describe('an undo that changes no key leaves the view alone', () => {
  // The step records whatever is selected when it is taken — a cue from M carries the key clicked to pick a lane. The
  // undo judged the lane pick by what it gave back, but still un-hid every recorded key: Ctrl+Z of the cue let go of the
  // EXPAND Cole was working in (0.23.1 kept it) and selected the untouched key on another lane while the pick stayed on
  // the lane shown alone. Only a key the undo or redo changes is shown again; a recorded key it left alone and that is
  // hidden now is simply not selected.
  const noCues = () => { E.cues = []; songDataFor('undo-sel').cues = E.cues; };
  function cueWithHueKey() {
    noCues();
    useApp.setState({ kfSel: 'hue', kfSelAuto: false });
    const p = keyXY('hue', lane('hue').keys[1]);
    fire(canvas, 'pointerdown', p.x, p.y); fire(canvas, 'pointerup', p.x, p.y);
    expect(kfUi.keySel?.trId).toBe('hue');
    activate('[data-panel-key="keyframes"]');
    press('m');                                                      // the cue step records the HUE key
    expect(E.cues).toHaveLength(1);
    expect(undoDepth()).toBe(1);
  }

  it('a HUE key clicked, M, EXPAND DIMMER, Ctrl+Z: EXPAND stays, nothing is selected, and F keys DIMMER', () => {
    cueWithHueKey();
    act(() => { expandLane('dim'); });
    expect(E.kfSolo).toBe('dim');
    press('z', { ctrlKey: true });
    expect(E.cues).toHaveLength(0);
    expect(E.kfSolo).toBe('dim');
    expect(kfUi.keySel).toBeNull();
    expect(kfUi.multi.size).toBe(0);
    expect(useApp.getState()).toMatchObject({ kfSel: 'dim', kfSelAuto: false });
    seekTo(14);                                                      // beat 28
    press('f');
    expect(dim().keys.map((k) => k[0])).toEqual([6, 12, 18, 24, 28]);
    expect(lane('hue').keys.map((k) => k[0])).toEqual([6, 30]);
  });

  it('its Ctrl+Y: the cue comes back, EXPAND still stays, and F from the WAVEFORM keys DIMMER', () => {
    cueWithHueKey();
    act(() => { expandLane('dim'); });
    press('z', { ctrlKey: true });
    press('y', { ctrlKey: true });
    expect(E.cues).toHaveLength(1);
    expect(E.kfSolo).toBe('dim');
    expect(kfUi.keySel).toBeNull();
    expect(useApp.getState()).toMatchObject({ kfSel: 'dim', kfSelAuto: false });
    activate('[data-wf]');
    seekTo(14);
    press('f');
    expect(dim().keys.map((k) => k[0])).toEqual([6, 12, 18, 24, 28]);
    expect(lane('hue').keys.map((k) => k[0])).toEqual([6, 30]);
  });

  it('a HUE key in a folded parameter selected, M, Ctrl+Z: the parameter stays folded and the key is not selected', () => {
    noCues();
    E.kfTracks = [...E.kfTracks, { id: 'sat', name: 'Saturation', addr: '/sat', color: '#ffc94d', smooth: false, keys: [[10, 0.5, 'linear']] as KfPoint[] }];
    songDataFor('undo-sel').kfTracks = E.kfTracks;
    E.paramGroups = [{ id: 'g1', label: 'Colour', kind: 'vec2', linkKeyEdits: false, collapsed: true, components: [
      { id: 'c1', label: 'X', scalarTrackId: 'hue', units: '', authoredRange: [0, 1], constantValue: 0 },
      { id: 'c2', label: 'Y', scalarTrackId: 'sat', units: '', authoredRange: [0, 1], constantValue: 0 },
    ] }];
    songDataFor('undo-sel').paramGroups = E.paramGroups;
    act(() => { refreshKeyframes(); });
    useApp.setState({ kfSel: 'dim', kfSelAuto: false });
    // (a key selected while folded — a Ctrl-A made before the fold): the cue step records it
    kfUi.multi = new Set([lane('hue').keys[1]]);
    activate('[data-panel-key="keyframes"]');
    press('m');
    expect(E.cues).toHaveLength(1);
    press('z', { ctrlKey: true });
    expect(E.cues).toHaveLength(0);
    expect(E.paramGroups[0].collapsed).toBe(true);
    expect(kfUi.keySel).toBeNull();
    expect(kfUi.multi.size).toBe(0);
    expect(useApp.getState()).toMatchObject({ kfSel: 'dim', kfSelAuto: false });
  });
});

describe('the capture is one pass over the keys', () => {
  it('200,000 keys selected: captured and restored well inside a time bound (an indexOf per key would take minutes)', () => {
    // (the engine alone: the panel's inspector is not what is measured here)
    act(() => { root!.unmount(); });
    root = undefined;
    const keys: KfPoint[] = Array.from({ length: 200_000 }, (_, i) => [i * 0.001, 0.5, 'linear'] as KfPoint);
    E.kfTracks = [{ id: 'gen', name: 'Generator', addr: '', color: '#fff', smooth: false, keys }, ...tracks()];
    songDataFor('undo-sel').kfTracks = E.kfTracks;
    kfUi.multi = new Set(keys);
    const t0 = performance.now();
    const snap = captureUndoSelection();
    const t1 = performance.now();
    expect(snap.keys).toHaveLength(200_000);
    expect(snap.keys[0]).toEqual(['gen', 0]);
    expect(snap.keys[199_999]).toEqual(['gen', 199_999]);
    expect(snap.single).toBe(false);
    kfUi.multi = new Set();
    restoreUndoSelection(snap, new Set(['gen']));
    const t2 = performance.now();
    expect(kfUi.multi.size).toBe(200_000);
    expect(t1 - t0).toBeLessThan(2000);
    expect(t2 - t1).toBeLessThan(4000);
  });
});
