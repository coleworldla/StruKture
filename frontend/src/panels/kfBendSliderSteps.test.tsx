/**
 * 0.24.0 — the BEND slider (the inspector's and the KEY / SEGMENT dialog's) and its undo steps. A drag is one step, and
 * none when it ends where it began: the final review's repro dragged the inspector's slider out to +0.50 and back to a
 * straight line — the keys byte-identical — and the drag still kept its step and logged 'bend straight · 1 segment'.
 * The drag now takes each key's mode at the press (as Ctrl+↑ / Ctrl+↓ do) and, let go with every mode back where it
 * began, puts each key back exactly (a mode never spelled out left unspelled) and gives back its OWN step — by identity,
 * never a step taken since. The arrow keys on the slider are its keyboard form: a run of them (taps within 600 ms,
 * auto-repeat) is one undo step, as a Ctrl+↑ / Ctrl+↓ burst is, and a run back where it began takes none.
 *
 * A 60-beat song (120 BPM, 30 s) on a 400 px canvas; the lane DIM is [0, .2] [8, .9] [16, .3], all linear.
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { KeyframesPanel } from '@/panels/Keyframes';
import { KfMenu } from '@/shell/KfMenus';
import { useKeyboard } from '@/shell/useKeyboard';
import { editUndo } from '@/shell/editCommands';
import { setKfPrefs, usePrefs } from '@/persist/prefs';
import { useApp } from '@/store/app';
import { E, setActiveSong, setNotes, songDataFor, type KfPoint, type KfTrack } from '@/engine/state';
import type { Analysis } from '@/engine/analysis';
import { kfUi, selectKey, selectKeys } from '@/engine/drawKf';
import { refreshKeyframes } from '@/engine/keyframes';
import { bendTau } from '@/engine/parameterEvaluation';
import { clearHistory, pushUndo, redoDepth, undoDepth, undoTop } from '@/engine/notes';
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
const lastLogId = () => logEntries().at(-1)?.id ?? 0;
const msgsSince = (mark: number) => logEntries().filter((e) => e.id > mark).map((e) => e.msg);
const bendLines = (mark: number) => msgsSince(mark).filter((m) => m.startsWith('bend'));
const keysJson = () => JSON.stringify(E.kfTracks.map((t) => t.keys));

function setLanes(tracks: KfTrack[]) {
  act(() => {
    E.kfTracks = tracks;
    songDataFor('kf-bend-slider').kfTracks = tracks;
    refreshKeyframes();
  });
}

const inspectorSlider = () => document.querySelector<HTMLInputElement>('.kf-insp .kf-insp-bend')!;
const dialogSlider = () => document.querySelector<HTMLInputElement>('.kfmenu .kfm-bend')!;
const setValue = (input: HTMLInputElement, pct: number) => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, String(pct));
  input.dispatchEvent(new Event('input', { bubbles: true }));
};
const pointerDown = (input: HTMLInputElement) => act(() => { input.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, cancelable: true })); });
const pointerUp = (input: HTMLInputElement) => act(() => { input.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, cancelable: true })); });
/** A drag through each value of `path` (−100 … 100), as a pointer does it: press, a move per value, release. */
function drag(input: HTMLInputElement, path: number[]) {
  pointerDown(input);
  for (const pct of path) act(() => { setValue(input, pct); });
  pointerUp(input);
}
/**
 * The slider's keyboard form: an arrow key on the focused slider, which moves it one step and fires its input event
 * (jsdom has no default action for the key, so the value is set as the browser would set it).
 */
function arrow(input: HTMLInputElement, pct: number) {
  act(() => {
    input.focus();
    input.dispatchEvent(new KeyboardEvent('keydown', { key: pct > Number(input.value) ? 'ArrowRight' : 'ArrowLeft', bubbles: true, cancelable: true }));
    setValue(input, pct);
  });
}
function press(key: string, init: KeyboardEventInit = {}) {
  act(() => { document.body.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init })); });
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.spyOn(HTMLCanvasElement.prototype, 'getBoundingClientRect').mockReturnValue(rect as DOMRect);
  clearHistory();
  songDataFor('kf-bend-slider').analysis = analysis();
  setActiveSong('kf-bend-slider');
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
  // KEYFRAMES in front
  act(() => { host!.querySelector('[data-panel-key="keyframes"]')!.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true })); });
  setLanes([
    { id: 'dim', name: 'Dimmer', addr: '', color: '#ff4d8f', smooth: false, keys: [[0, 0.2, 'linear'], [8, 0.9, 'linear'], [16, 0.3, 'linear']] as KfPoint[] },
    // (a lane whose first key spells no mode: it plays the lane's default, a straight line)
    { id: 'bare', name: 'Bare', addr: '', color: '#7dd8ff', smooth: false, keys: [[0, 0.1], [8, 0.7, 'linear']] as KfPoint[] },
  ]);
  act(() => { selectKey(lane('dim'), lane('dim').keys[0]); });
});
afterEach(() => {
  if (isScrubbing()) scrubEnd();
  pause();
  if (root) act(() => { root!.unmount(); });
  root = undefined; host?.remove(); host = undefined;
  setKfPrefs({ timeFormat: 'beats', kfGrid: '1/2' });
  vi.restoreAllMocks(); vi.unstubAllGlobals();
});

describe('a slider drag that ends where it began is no edit', () => {
  it('the inspector: out to +0.50 and back to straight takes no undo step, logs no bend, the keys byte-identical', () => {
    const before = keysJson();
    const depth = undoDepth();
    const mark = lastLogId();
    drag(inspectorSlider(), [50, 0]);
    expect(keysJson()).toBe(before);
    expect(undoDepth()).toBe(depth);
    expect(bendLines(mark)).toEqual([]);
  });

  it('the KEY dialog BEND row: the same drag, the same nothing', () => {
    act(() => { useApp.setState({ kfMenu: { x: 10, y: 10, trId: 'dim', target: 'key', key: lane('dim').keys[0], from: 'canvas' } }); });
    const before = keysJson();
    const depth = undoDepth();
    const mark = lastLogId();
    drag(dialogSlider(), [30, -60, 0]);
    expect(keysJson()).toBe(before);
    expect(undoDepth()).toBe(depth);
    expect(bendLines(mark)).toEqual([]);
    expect(useApp.getState().kfMenu).not.toBeNull();
  });

  it('a key that spells no mode comes back without one: a straight line reached again is where it began', () => {
    act(() => { selectKey(lane('bare'), lane('bare').keys[0]); });
    const depth = undoDepth();
    drag(inspectorSlider(), [40, 0]);
    expect(lane('bare').keys[0]).toEqual([0, 0.1]);
    expect(lane('bare').keys[0].length).toBe(2);
    expect(undoDepth()).toBe(depth);
  });

  it('the step given back is its own: the redo it set aside comes back with it', () => {
    act(() => { selectKey(lane('dim'), lane('dim').keys[1]); });
    press('4');                                                        // Ease In on the segment leaving 8 — a step
    expect(lane('dim').keys[1][2]).toBe('easein');
    act(() => { editUndo(); });
    expect(redoDepth()).toBe(1);
    const depth = undoDepth();
    act(() => { selectKey(lane('dim'), lane('dim').keys[0]); });
    drag(inspectorSlider(), [70, 0]);
    expect(undoDepth()).toBe(depth);
    expect(redoDepth()).toBe(1);
  });

  it('a step taken during the drag stays: only the drag step would be given back, and it is no longer on top', () => {
    const slider = inspectorSlider();
    pointerDown(slider);
    act(() => { setValue(slider, 50); });
    act(() => { pushUndo({ label: 'someone else' }); });
    const other = undoTop();
    act(() => { setValue(slider, 0); });
    pointerUp(slider);
    expect(undoTop()).toBe(other);
    expect(lane('dim').keys[0][2]).toBe('linear');
  });

  it('a press let go without a move takes no step', () => {
    const depth = undoDepth();
    pointerDown(inspectorSlider());
    pointerUp(inspectorSlider());
    expect(undoDepth()).toBe(depth);
  });

  it('a step taken between the press and a release with no move stays on top: the press gives back only its own step', () => {
    // (6879448 gave back whatever step was on top here — a bare discardLastUndo took the foreign step and left the press's)
    const before = keysJson();
    const slider = inspectorSlider();
    pointerDown(slider);
    act(() => { pushUndo({ label: 'someone else' }); });
    const other = undoTop();
    pointerUp(slider);
    expect(undoTop()).toBe(other);
    expect((undoTop() as { label?: string }).label).toBe('someone else');
    expect(keysJson()).toBe(before);
  });
});

/**
 * Where it began is where the THUMB began, not a mode the slider can spell: it spells only 'linear' and a bend to 0.01, so
 * a SMOOTH segment (new lanes are smooth), a mixed selection (the thumb at 0, '(mixed)') and a bend off the 0.01 grid (the
 * Alt-drag handle and the curve fit write bend:0.123) never came back to their start mode — out and back kept a step,
 * logged a bend and rewrote the curve (S → straight, 0.123 → 0.120). The thumb back at its start puts every key back as
 * the press found it, as Ctrl+↑ then Ctrl+↓ do.
 */
describe('the thumb back where it began puts every key back as the press found it', () => {
  const smoothLane = (): KfTrack => ({ id: 'sm', name: 'Smooth', addr: '', color: '#c6ff4d', smooth: true, keys: [[0, 0.2], [8, 0.9], [16, 0.3]] as KfPoint[] });
  const offGridLane = (): KfTrack => ({ id: 'off', name: 'Off grid', addr: '', color: '#4dd0e1', smooth: false, keys: [[0, 0.2, 'bend:0.123'], [8, 0.9, 'linear'], [16, 0.3, 'linear']] as KfPoint[] });
  const mixedLane = (): KfTrack => ({ id: 'mx', name: 'Mixed', addr: '', color: '#f36f7c', smooth: false, keys: [[0, 0.2, 'bend:0.300'], [8, 0.9, 'easein'], [16, 0.3]] as KfPoint[] });
  const onLane = (tr: KfTrack, pick: (t: KfTrack) => void = (t) => selectKey(t, t.keys[0])) => {
    setLanes([tr]);
    act(() => { pick(lane(tr.id)); });
  };

  it('a SMOOTH segment: the thumb at 0 (mixed), out to +0.40 and back to 0 — no step, no bend logged, the S still an S', () => {
    onLane(smoothLane());
    const slider = inspectorSlider();
    expect(slider.value).toBe('0');
    expect(slider.title).toContain('(mixed)');
    const before = keysJson();
    const depth = undoDepth();
    const mark = lastLogId();
    drag(slider, [40, 0]);
    expect(keysJson()).toBe(before);
    expect(lane('sm').keys[0]).toEqual([0, 0.2]);
    expect(undoDepth()).toBe(depth);
    expect(bendLines(mark)).toEqual([]);
  });

  it('a bend off the 0.01 grid: the thumb at 12 for bend:0.123, out to +0.50 and back to 12 — bend:0.123 again, no step, no log', () => {
    onLane(offGridLane());
    const slider = inspectorSlider();
    expect(slider.value).toBe('12');
    const before = keysJson();
    const depth = undoDepth();
    const mark = lastLogId();
    drag(slider, [50, 12]);
    expect(keysJson()).toBe(before);
    expect(lane('off').keys[0][2]).toBe('bend:0.123');
    expect(undoDepth()).toBe(depth);
    expect(bendLines(mark)).toEqual([]);
  });

  it('the KEY dialog slider on the off-grid bend: the same drag, the same nothing', () => {
    onLane(offGridLane());
    act(() => { useApp.setState({ kfMenu: { x: 10, y: 10, trId: 'off', target: 'key', key: lane('off').keys[0], from: 'canvas' } }); });
    const slider = dialogSlider();
    expect(slider.value).toBe('12');
    const before = keysJson();
    const depth = undoDepth();
    const mark = lastLogId();
    drag(slider, [-40, 12]);
    expect(keysJson()).toBe(before);
    expect(undoDepth()).toBe(depth);
    expect(bendLines(mark)).toEqual([]);
  });

  it('a mixed selection: two segments bent differently, the thumb at 0, out to +0.40 and back to 0 — both as they were, no step, no log', () => {
    onLane(mixedLane(), (t) => selectKeys([...t.keys]));
    const slider = inspectorSlider();
    expect(slider.value).toBe('0');
    expect(slider.title).toContain('(mixed)');
    const before = keysJson();
    const depth = undoDepth();
    const mark = lastLogId();
    drag(slider, [40, 0]);
    expect(keysJson()).toBe(before);
    expect(lane('mx').keys.map((k) => k[2])).toEqual(['bend:0.300', 'easein', undefined]);
    expect(undoDepth()).toBe(depth);
    expect(bendLines(mark)).toEqual([]);
  });

  it('the arrow keys on a SMOOTH segment: → then ← leaves the S an S and takes no step — only the note the run opened with is logged', () => {
    onLane(smoothLane());
    const before = keysJson();
    const depth = undoDepth();
    const mark = lastLogId();
    const slider = inspectorSlider();
    arrow(slider, 1);
    expect(lane('sm').keys[0][2]).toBe('bend:0.010');
    arrow(slider, 0);
    expect(keysJson()).toBe(before);
    expect(lane('sm').keys[0].length).toBe(2);
    expect(undoDepth()).toBe(depth);
    expect(bendLines(mark)).toEqual(["bend · 1 segment — the slider's arrow keys step it by 0.01, one undo step a run"]);
  });

  it('the arrow keys on the off-grid bend: → then ← is bend:0.123 again and takes no step', () => {
    onLane(offGridLane());
    const before = keysJson();
    const depth = undoDepth();
    const slider = inspectorSlider();
    arrow(slider, 13);
    expect(lane('off').keys[0][2]).toBe('bend:0.130');
    arrow(slider, 12);
    expect(keysJson()).toBe(before);
    expect(undoDepth()).toBe(depth);
  });

  it('a real change still keeps one step: the SMOOTH segment dragged to +0.40, the off-grid one to straight, the mixed pair to +0.20', () => {
    onLane(smoothLane());
    let depth = undoDepth();
    let mark = lastLogId();
    drag(inspectorSlider(), [40]);
    expect(lane('sm').keys[0][2]).toBe('bend:0.400');
    expect(undoDepth()).toBe(depth + 1);
    expect(bendLines(mark)).toEqual(['bend +0.40 out · 1 segment']);
    act(() => { editUndo(); });
    expect(lane('sm').keys[0]).toEqual([0, 0.2]);

    onLane(offGridLane());
    depth = undoDepth();
    mark = lastLogId();
    drag(inspectorSlider(), [50, 12, 0]);                              // through where it began, on to a straight line
    expect(lane('off').keys[0][2]).toBe('linear');
    expect(undoDepth()).toBe(depth + 1);
    expect(bendLines(mark)).toEqual(['bend straight · 1 segment']);
    act(() => { editUndo(); });
    expect(lane('off').keys[0][2]).toBe('bend:0.123');

    onLane(mixedLane(), (t) => selectKeys([...t.keys]));
    depth = undoDepth();
    mark = lastLogId();
    drag(inspectorSlider(), [40, 0, 20]);
    expect(lane('mx').keys.map((k) => k[2])).toEqual(['bend:0.200', 'bend:0.200', undefined]);
    expect(undoDepth()).toBe(depth + 1);
    expect(bendLines(mark)).toEqual(['bend +0.20 out · 2 segments']);
  });

  it('an arrow run on the SMOOTH segment that ends away from its start keeps one step, and one Ctrl+Z brings the S back', () => {
    onLane(smoothLane());
    const depth = undoDepth();
    const slider = inspectorSlider();
    arrow(slider, 1); arrow(slider, 0); arrow(slider, -1);            // (back at 0 the run gave its step back: −1 is a new run)
    expect(lane('sm').keys[0][2]).toBe('bend:-0.010');
    expect(undoDepth()).toBe(depth + 1);
    press('z', { ctrlKey: true });
    expect(lane('sm').keys[0]).toEqual([0, 0.2]);
    expect(undoDepth()).toBe(depth);
  });
});

describe('a slider drag that changes the bend keeps one step', () => {
  it('to +0.50: one step, one log line; the undo brings the straight line back', () => {
    const depth = undoDepth();
    const mark = lastLogId();
    drag(inspectorSlider(), [20, 50]);
    expect(bendTau(lane('dim').keys[0][2])).toBeCloseTo(0.5, 6);
    expect(undoDepth()).toBe(depth + 1);
    expect(bendLines(mark)).toEqual(['bend +0.50 out · 1 segment']);
    act(() => { editUndo(); });
    expect(lane('dim').keys[0][2]).toBe('linear');
  });

  it('out and back to a different place: the step stays, the curve is where it was let go', () => {
    const depth = undoDepth();
    drag(inspectorSlider(), [80, -30]);
    expect(bendTau(lane('dim').keys[0][2])).toBeCloseTo(-0.3, 6);
    expect(undoDepth()).toBe(depth + 1);
  });
});

describe('the arrow keys on the slider: one undo step a run', () => {
  it('→ ×3 is one step at +0.03, said once at the start of the run; one Ctrl+Z takes the whole run back', () => {
    const depth = undoDepth();
    const mark = lastLogId();
    const slider = inspectorSlider();
    arrow(slider, 1); arrow(slider, 2); arrow(slider, 3);
    expect(lane('dim').keys[0][2]).toBe('bend:0.030');
    expect(undoDepth()).toBe(depth + 1);
    expect(bendLines(mark)).toEqual(["bend · 1 segment — the slider's arrow keys step it by 0.01, one undo step a run"]);
    expect((undoTop() as { label?: string }).label).toBe('bend · 1 segment');
    press('z', { ctrlKey: true });
    expect(lane('dim').keys[0][2]).toBe('linear');
    expect(undoDepth()).toBe(depth);
  });

  it('→ then ← comes back where it began: no step, the keys byte-identical — and the next → is a new run, a new step', () => {
    const before = keysJson();
    const depth = undoDepth();
    const slider = inspectorSlider();
    arrow(slider, 1); arrow(slider, 0);
    expect(keysJson()).toBe(before);
    expect(undoDepth()).toBe(depth);
    arrow(slider, 1);
    expect(undoDepth()).toBe(depth + 1);
  });

  it('a key that spells no mode: → → ← ← leaves it unspelled and takes no step', () => {
    act(() => { selectKey(lane('bare'), lane('bare').keys[0]); });
    const depth = undoDepth();
    const slider = inspectorSlider();
    arrow(slider, 1); arrow(slider, 2); arrow(slider, 1); arrow(slider, 0);
    expect(lane('bare').keys[0]).toEqual([0, 0.1]);
    expect(undoDepth()).toBe(depth);
  });

  it('presses more than 600 ms apart are two runs, two steps', () => {
    let t = 1000;
    vi.spyOn(performance, 'now').mockImplementation(() => t);
    const depth = undoDepth();
    const slider = inspectorSlider();
    arrow(slider, 1);
    t += 1000;
    arrow(slider, 2);
    expect(lane('dim').keys[0][2]).toBe('bend:0.020');
    expect(undoDepth()).toBe(depth + 2);
    press('z', { ctrlKey: true });
    expect(lane('dim').keys[0][2]).toBe('bend:0.010');
  });

  it('a step taken between two presses ends the run: the press after it is its own step, and a run back at its start gives back only that one', () => {
    const depth = undoDepth();
    const slider = inspectorSlider();
    arrow(slider, 1);
    act(() => { pushUndo({ label: 'someone else' }); });
    const other = undoTop();
    arrow(slider, 2);
    expect(undoDepth()).toBe(depth + 3);
    arrow(slider, 1);                                                  // back where THIS run began (+0.01)
    expect(undoDepth()).toBe(depth + 2);
    expect(undoTop()).toBe(other);
    expect(lane('dim').keys[0][2]).toBe('bend:0.010');
  });

  it('Ctrl+Z mid-run ends it: the next press is a new step laid from where the undo left the key', () => {
    const depth = undoDepth();
    const slider = inspectorSlider();
    arrow(slider, 1); arrow(slider, 2);
    press('z', { ctrlKey: true });
    expect(lane('dim').keys[0][2]).toBe('linear');
    act(() => { selectKey(lane('dim'), lane('dim').keys[0]); });   // (the restored key, selected again)
    const again = inspectorSlider();
    arrow(again, 1);
    expect(lane('dim').keys[0][2]).toBe('bend:0.010');
    expect(undoDepth()).toBe(depth + 1);
    arrow(again, 0);                                                   // back at the new run's start: its step goes
    expect(lane('dim').keys[0][2]).toBe('linear');
    expect(undoDepth()).toBe(depth);
  });

  it('a drag ends a run of arrow keys: the drag is a step of its own', () => {
    const depth = undoDepth();
    const slider = inspectorSlider();
    arrow(slider, 1);
    drag(slider, [40]);
    expect(undoDepth()).toBe(depth + 2);
    expect(bendTau(lane('dim').keys[0][2])).toBeCloseTo(0.4, 6);
  });
});
