/**
 * SIGNAL NOTES' playhead and the note info cards' live dot / bar / value are handed to the frame loop by ref callbacks made
 * once (an inline `(el) => registerRef(…)` was detached and re-attached on every commit, and each registerRef marks every
 * canvas of the app dirty — ~2 s a frame with a 200k-key KEYFRAMES lane on screen). Each commit still asks for the full
 * frame it gave (useCommitFrame) — the spectrum, the LYRICS word and LIVE drew at the paused time that way — except:
 *  - a card dragged or brought to the front (only its x / y / z changed: DOM position; the frame loop reads the ids alone);
 *  - a lane drag's drop marker (laneDragOver: a DOM border, flipped at every row crossed);
 * unless the paused playhead moved since the last commit (seekTo marks nothing dirty).
 * Measured here (commits → full frames), before → after: card drag 20 moves 20 → 0, card focus 1 → 0, lane drag-over
 * 3 crossings 3 → 0; every other cause (prefs, copy, MIDI learn, selection, notes edits, typing, parent re-render, card
 * open / close) 1 → 1; with no card open NoteCards' commits gave none and give none.
 */
import { act, Profiler } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SignalNotesPanel } from './SignalNotes';
import { NoteCards } from '@/shell/NoteOverlays';
import { E, allSongData, setActiveSong, setNotes, songDataFor } from '@/engine/state';
import { useApp } from '@/store/app';
import { now, pause, play, seekTo, setBuffer, useTransport } from '@/engine/clock';
import { markDirty, registerDrawer, startTick } from '@/engine/tick';
import { setFileStore } from '@/persist/fs';
import { MemoryFileStore } from '@/persist/fsMemory';
import { bumpNotes } from '@/engine/notes';
import { usePrefs } from '@/persist/prefs';
import { copyNotes } from '@/engine/noteClipboard';
import type { Analysis } from '@/engine/analysis';

/** every registerRef, with the element handed over (null: taken back) */
const calls = vi.hoisted(() => ({ refs: [] as [string, HTMLElement | null][] }));
vi.mock('@/engine/tick', async (importOriginal) => {
  const m = await importOriginal<typeof import('@/engine/tick')>();
  return { ...m, registerRef: (key: Parameters<typeof m.registerRef>[0], el: HTMLElement | null) => { calls.refs.push([key, el]); m.registerRef(key, el); } };
});

function analysis(): Analysis {
  const c = new Float32Array(900).fill(0.5);
  return { dur: 30, sr: 44100, bpm: 120, beatDur: 0.5, totalBeats: 60, beats: Array.from({ length: 60 }, (_, i) => i / 2), downbeats: [0],
    C: { full: c, low: c, bass: c, mid: c, high: c, pitch: c, energy: c, brightness: c, vocal: c, density: c }, flux: c, wpk: c, pitchData: c,
    events: { KICK: [], SNARE: [], HAT: [] }, allEvents: [], sections: [{ start: 0, end: 30, name: 'Song', e: 0.5, color: '#fff' }], bassNotes: [] } as Analysis;
}

let root: Root;
let host: HTMLDivElement;
let pending: FrameRequestCallback | null = null;
let stop: (() => void) | null = null;
let wallMs = 1000;
/** full frames: the probe drawer stands in for every other canvas (a 200k-key KEYFRAMES lane) */
let full = 0;
const commits = { panel: 0, cards: 0 };
function frame(ms = 16) { wallMs += ms; const cb = pending; pending = null; cb?.(wallMs); }
const App = ({ panel = true }: { panel?: boolean }) => <>
  {panel && <Profiler id="panel" onRender={() => { commits.panel++; }}><SignalNotesPanel /></Profiler>}
  <Profiler id="cards" onRender={() => { commits.cards++; }}><NoteCards /></Profiler>
</>;
const render = (panel = true) => act(async () => root.render(<App panel={panel} />));
/** run a step, then one frame: the full frames and the commits it gave */
async function step(fn: () => void): Promise<{ full: number; panel: number; cards: number }> {
  full = 0; commits.panel = 0; commits.cards = 0;
  await act(async () => fn());
  frame();
  return { full, ...commits };
}

beforeEach(async () => {
  wallMs = 1000;
  vi.spyOn(performance, 'now').mockImplementation(() => wallMs);
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { pending = cb; return 1; });
  vi.stubGlobal('cancelAnimationFrame', () => { pending = null; });
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.spyOn(HTMLCanvasElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 510, 200));
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  setFileStore(new MemoryFileStore());
  allSongData().clear(); useApp.setState({ songs: [], activeSong: 0, snCards: [], laneDragOver: null, midiLearn: null });
  useApp.getState().addSong({ id: 'sn-refs', name: 'Refs', dur: 30, bpm: 120, nEv: 0, source: '' });
  songDataFor('sn-refs').analysis = analysis(); setActiveSong('sn-refs'); setBuffer(null);
  useApp.setState({ ready: true }); useTransport.setState({ playing: false, dur: 30 }); seekTo(0);
  E.lanes = [{ name: 'A', color: '#f00' }, { name: 'B', color: '#0f0' }];
  setNotes([{ id: 'n1', lane: 0, start: 40, dur: 4, label: 'one', velocity: 1, curve: 'flat' }, { id: 'n2', lane: 1, start: 50, dur: 4, label: 'two', velocity: 1, curve: 'flat' }]);
  useApp.setState({ snSel: 'n1' });
  useApp.getState().openNoteCard('n1', 10, 10);
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
  await render();
  registerDrawer('kf', () => { full++; });
  stop = startTick();
  frame(); frame();
  calls.refs = []; full = 0;
});

afterEach(async () => {
  stop?.(); stop = null; pause();
  registerDrawer('kf', null);
  await act(async () => root.unmount());
  host.remove(); vi.unstubAllGlobals(); vi.restoreAllMocks();
});

describe('what no drawer reads repaints no canvas', () => {
  it('dragging a card: no ref handed over, no full frame (before: one every move)', async () => {
    for (let i = 0; i < 20; i++) {
      const r = await step(() => useApp.getState().moveNoteCard('n1', 20 + i, 30));
      expect(r).toEqual({ full: 0, panel: 0, cards: 1 });
    }
    expect((host.querySelector('.ncard') as HTMLElement).style.left).toBe('39px');
    expect(calls.refs).toEqual([]);
  });

  it('bringing a card to the front: none (before: one)', async () => {
    expect(await step(() => useApp.getState().focusNoteCard('n1'))).toEqual({ full: 0, panel: 0, cards: 1 });
    expect(calls.refs).toEqual([]);
  });

  it('a lane drag crossing rows: none (before: one per crossing) — the drop moves the lane and draws it', async () => {
    for (const v of [0, 1, null, 1, null]) expect(await step(() => useApp.getState().setLaneDragOver(v))).toEqual({ full: 0, panel: 1, cards: 0 });
    expect(calls.refs).toEqual([]);
  });

  it('while playing, a card drag leaves the time-read drawers to the frame loop', async () => {
    await act(async () => play()); frame(); frame();
    for (let i = 0; i < 5; i++) expect((await step(() => useApp.getState().moveNoteCard('n1', 20 + i, 30))).full).toBe(0);
    await act(async () => pause());
  });
});

describe('the paused playhead moved since the last commit: the frame stays', () => {
  it('a paused seek, then a card move: one full frame (the spectrum, LYRICS and LIVE at the new time), then none', async () => {
    seekTo(7);
    frame();
    expect(full).toBe(0);                                                    // seekTo marks nothing dirty
    expect((await step(() => useApp.getState().moveNoteCard('n1', 40, 30))).full).toBe(1);
    expect((await step(() => useApp.getState().moveNoteCard('n1', 41, 30))).full).toBe(0);
  });

  it('a paused seek, then a lane drag-over: one full frame, then none', async () => {
    seekTo(9);
    expect((await step(() => useApp.getState().setLaneDragOver(0))).full).toBe(1);
    expect((await step(() => useApp.getState().setLaneDragOver(1))).full).toBe(0);
  });

  // Review: the same time as the last commit is not the time the drawers were drawn at — a paused seek away, any frame
  // (a hover, a KEYFRAMES click) drawing them there, and a seek back leaves them at the other time with no frame to come.
  const seekAwayAndBack = async () => {
    await step(() => useApp.getState().moveNoteCard('n1', 40, 30));      // this component's last commit: at 0
    seekTo(10); frame();
    expect(await step(() => markDirty())).toMatchObject({ full: 1 });      // an unrelated frame draws everything at 10
    full = 0; seekTo(0); frame();
    expect(full).toBe(0);                                                    // back at 0, and nothing redraws it
  };

  it('a paused seek away, a frame there, a seek back, then a card move: the frame (drawn back at 0), then none', async () => {
    const drawnAt: number[] = [];
    registerDrawer('kf', () => { full++; drawnAt.push(now()); });
    await seekAwayAndBack();
    expect(drawnAt.at(-1)).toBe(10);
    expect((await step(() => useApp.getState().moveNoteCard('n1', 41, 30))).full).toBe(1);
    expect(drawnAt.at(-1)).toBe(0);
    expect((await step(() => useApp.getState().moveNoteCard('n1', 42, 30))).full).toBe(0);
  });

  it('a paused seek away and back, then a lane drag-over: the frame, then none', async () => {
    await seekAwayAndBack();
    expect((await step(() => useApp.getState().setLaneDragOver(0))).full).toBe(1);
    expect((await step(() => useApp.getState().setLaneDragOver(1))).full).toBe(0);
  });

  it('a paused seek away and back, then bringing a card to the front: the frame', async () => {
    await seekAwayAndBack();
    expect((await step(() => useApp.getState().focusNoteCard('n1'))).full).toBe(1);
  });
});

describe('every other commit still gives the one full frame it gave', () => {
  const causes: [string, () => void][] = [
    ['prefs (KEYFRAMES / SIGNAL NOTES prefs)', () => usePrefs.setState((s) => ({ rev: s.rev + 1 }))],
    ['copy notes', () => { copyNotes(['n1']); }],
    ['MIDI learn', () => useApp.getState().setMidiLearn('vel')],
    ['the selection', () => useApp.setState({ snSel: 'n2' })],
    ['a notes edit', () => bumpNotes()],
    ['a card opened', () => useApp.getState().openNoteCard('n2', 50, 50)],
    ['a card closed', () => useApp.getState().closeNoteCard('n1')],
    ['a card move with another cause (MIDI learn)', () => { useApp.getState().moveNoteCard('n1', 60, 60); useApp.getState().setMidiLearn('vel'); }],
    ['a lane drag-over with another cause (the selection)', () => { useApp.getState().setLaneDragOver(1); useApp.setState({ snSel: 'n2' }); }],
    ['a parent re-render', () => root.render(<App />)],
  ];
  for (const [name, fn] of causes) {
    it(name, async () => {
      expect((await step(fn)).full).toBe(1);
      expect((await step(() => undefined)).full).toBe(0);                    // once
    });
  }

  it('typing a lane name: a frame per key, as before', async () => {
    const el = host.querySelector<HTMLInputElement>('.sn-lane input')!;
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    for (const v of ['A1', 'A12', 'A123']) expect((await step(() => { set.call(el, v); el.dispatchEvent(new Event('input', { bubbles: true })); })).full).toBe(1);
    expect(E.lanes[0].name).toBe('A123');
  });

  it('with no card open, NoteCards\' commits give no frame (they never did: no ref was handed over)', async () => {
    await act(async () => useApp.getState().closeNoteCard('n1'));
    await render(false); frame(); frame();
    const r = await step(() => root.render(<App panel={false} />));
    expect(r.cards).toBe(1);
    expect(r.full).toBe(0);
  });
});

describe('the refs still hand over the right element, and take it back', () => {
  const handed = (key: string) => calls.refs.filter(([k]) => k === key);

  it('SIGNAL NOTES\' playhead: on mount, not on a commit, null on unmount', async () => {
    await step(() => bumpNotes());
    expect(handed('ph_notes')).toEqual([]);
    const ph = host.querySelector('.sn-body .playhead');
    await render(false);
    expect(handed('ph_notes')).toEqual([['ph_notes', null]]);
    await render();
    const again = handed('ph_notes');
    expect(again).toHaveLength(2);
    expect(again[1][1]).toBe(host.querySelector('.sn-body .playhead'));
    expect(again[1][1]).not.toBe(ph);
  });

  it('a card: its three elements on open, nothing on a commit, null on close; each card its own', async () => {
    await step(() => useApp.getState().openNoteCard('n2', 50, 50));
    const cards = host.querySelectorAll('.ncard');
    const card2 = cards[1];
    expect(calls.refs.map(([k, el]) => [k, el])).toEqual([
      ['sncd_n2', card2.querySelector('.ncard-dot')], ['sncv_n2', card2.querySelector('.ncard-bar > div')], ['snct_n2', card2.querySelector('.ncard-val')],
    ]);
    calls.refs = [];
    await step(() => bumpNotes());
    await step(() => useApp.getState().moveNoteCard('n2', 70, 70));
    expect(calls.refs).toEqual([]);
    await step(() => useApp.getState().closeNoteCard('n1'));
    expect(calls.refs).toEqual([['sncd_n1', null], ['sncv_n1', null], ['snct_n1', null]]);
    calls.refs = [];
    await step(() => useApp.getState().openNoteCard('n1', 5, 5));           // reopened: the new elements
    const c1 = [...host.querySelectorAll('.ncard')].find((c) => c.textContent?.includes('one'))!;
    expect(calls.refs).toEqual([['sncd_n1', c1.querySelector('.ncard-dot')], ['sncv_n1', c1.querySelector('.ncard-bar > div')], ['snct_n1', c1.querySelector('.ncard-val')]]);
  });

  it('a card whose note is deleted takes its elements back', async () => {
    await step(() => { setNotes(E.notes.filter((n) => n.id !== 'n1')); bumpNotes(); });
    expect(calls.refs).toEqual([['sncd_n1', null], ['sncv_n1', null], ['snct_n1', null]]);
  });
});
