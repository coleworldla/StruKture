import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
// (the settings and the app store first: the engine's import cycles load in the app's order)
import { defaultSettings, useSettings } from '@/settings/settings';
import { useApp } from '@/store/app';
import { allSongData, setActiveSong, songDataFor } from '@/engine/state';
import { setMappings } from '@/engine/routing';
import { pause, seekTo, useTransport, withJumpCause } from '@/engine/clock';
import { fillerAnalysis, resetFillersForTest, useFillers } from '@/engine/fillers';
import { addFiller, startFiller, updateFiller } from '@/engine/fillerEdits';
import { setMoods } from '@/engine/moods';
import { setFileStore } from '@/persist/fs';
import { MemoryFileStore } from '@/persist/fsMemory';
import { logEntries } from '@/log/log';
import { fmtShort } from '@/time/smpte';
import { installNativeCommands } from '@/bridge/commands';
import { SetTrackerPanel } from '@/panels/SetTracker';
import type { Analysis } from '@/engine/analysis';
import { resolveHoverHelp } from './hoverHelpContent';
import { Transport } from './Transport';
import { useKeyboard } from './useKeyboard';

/**
 * FILLER [0.58.0] — the transport bar, SET TRACKER, the keyboard and the native Transport menu while a filler is the
 * active entry (running, or stopped by PANIC): ▶ says why PLAY is refused, BPM / BEAT GRID is unavailable with its
 * reason, ↻ LOOP and the overview say a filler's rule, the bar's length follows the loop; a click on the running filler's
 * SET TRACKER row does nothing and its card says so; M adds no cue; Start and Stop in the menu send no seek.
 */
const PLAY_RUNNING = 'a FILLER is running on the live beat — it has no song to play; pick a song in the SET LIST to play it';
const playStopped = (name: string) => `"${name}" is a FILLER — it has no song to play: click it to start it again, or pick a song in the SET LIST`;
const CUE_REFUSED = 'a FILLER has no cues; CUE CALLER calls the songs\' cues';
const SEEK_REFUSED = 'a FILLER plays on the live beat and has no playhead to move';

let host: HTMLDivElement, root: Root;
let nowMs = 1000;
let listeners: Map<string, (payload: unknown) => void>;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  nowMs = 1000;
  vi.spyOn(performance, 'now').mockImplementation(() => nowMs);
  setFileStore(new MemoryFileStore());
  useSettings.getState().replace(defaultSettings());
  useApp.setState({ songs: [], activeSong: 0, ready: true, midiLearn: null, kfSel: null });
  allSongData().clear();
  setActiveSong(null);
  resetFillersForTest();
  setMappings([]);
  setMoods([]);
  useTransport.setState({ playing: false, dur: 60, loopA: null, loopB: null, loopOn: false });
  withJumpCause('deck', () => seekTo(0));
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount()); host.remove();
  pause();
  vi.unstubAllGlobals(); vi.restoreAllMocks();
});

function song(id = 'song_a', name = 'Night Drive'): void {
  useApp.getState().addSong({ id, name, dur: 20, bpm: 120, nEv: 0, source: `C:\\Music\\${name}.wav` }, { activate: false });
  songDataFor(id).analysis = fillerAnalysis({ bars: 10, bpm: 120 }) as Analysis;
}
function activateSongByHand(id: string): void {
  act(() => {
    setActiveSong(id);
    useApp.setState({ activeSong: useApp.getState().songs.findIndex((s) => s.id === id) });
  });
}
async function start(id: string): Promise<void> { await act(async () => { await startFiller(id); }); }
async function panicNow(): Promise<void> {
  const { panic } = await import('@/engine/perform');
  act(() => { panic(); });
}
/** a dynamic import's `.then` (SET TRACKER's activateSong) has run */
async function settle(): Promise<void> { await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); }
const lastLogId = () => logEntries().at(-1)?.id ?? 0;
const msgsSince = (mark: number) => logEntries().filter((e) => e.id > mark).map((e) => e.msg);
const click = (el: Element) => act(() => { el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })); });
const gridButton = () => [...host.querySelectorAll('button')].find((b) => b.textContent === 'BPM / BEAT GRID')!;

describe('the transport bar', () => {
  it('a running filler: ▶ is unavailable and says why — a click is still refused with the LOG line; BPM / BEAT GRID is unavailable', async () => {
    const f = addFiller('FILLER CHILL');
    await start(f.id);
    act(() => root.render(<Transport />));
    const play = host.querySelector<HTMLElement>('.play')!;
    expect(play.getAttribute('aria-disabled')).toBe('true');
    expect(play.getAttribute('data-help-disabled')).toBe(PLAY_RUNNING);
    expect(resolveHoverHelp(play)).toMatchObject({ disabled: true, disabledReason: PLAY_RUNNING });
    const mark = lastLogId();
    click(play);
    expect(useTransport.getState().playing).toBe(false);
    expect(msgsSince(mark)).toEqual([PLAY_RUNNING]);
    const grid = gridButton();
    expect(grid.disabled).toBe(true);
    expect(resolveHoverHelp(grid)?.disabledReason).toBe('"FILLER CHILL" is a FILLER — it has no beat grid: its tempo is the BPM in its ⋯ and the live beat it follows');
  });

  it('after PANIC: ▶ gives the stopped filler\'s reason', async () => {
    const f = addFiller('FILLER CHILL');
    await start(f.id);
    act(() => root.render(<Transport />));
    await panicNow();
    const play = host.querySelector<HTMLElement>('.play')!;
    expect(play.getAttribute('aria-disabled')).toBe('true');
    expect(play.getAttribute('data-help-disabled')).toBe(playStopped('FILLER CHILL'));
    expect(gridButton().disabled).toBe(true);
  });

  it('a song: ▶ and BPM / BEAT GRID as before; ↻ LOOP and the overview say a filler\'s rule', () => {
    song();
    addFiller();
    activateSongByHand('song_a');
    act(() => root.render(<Transport />));
    const play = host.querySelector<HTMLElement>('.play')!;
    expect(play.hasAttribute('aria-disabled')).toBe(false);
    expect(resolveHoverHelp(play)).toMatchObject({ title: 'Play', disabled: false });
    expect(gridButton().disabled).toBe(false);
    const loop = resolveHoverHelp(host.querySelector<HTMLElement>('.loop')!)!;
    expect(loop).toMatchObject({ title: 'Loop playback', shortcut: 'I / O · L' });
    expect(loop.description).toContain('A FILLER loops its own LOOP bars (its ⋯): while one is the active entry the loop points are refused; they belong to songs.');
    const mini = resolveHoverHelp(host.querySelector<HTMLElement>('.mini')!)!;
    expect(mini.title).toBe('Scrub');
    expect(mini.description).toContain('A FILLER plays on the live beat and has no playhead to move');
  });

  it('LOOP or BPM changed while the filler runs: the bar\'s "/ length" is the loop\'s', async () => {
    const f = addFiller('FILLER CHILL', 'ui', { bars: 4, bpm: 120 });
    await start(f.id);
    act(() => root.render(<Transport />));
    const len = () => host.querySelector('.clock .dur')!.textContent;
    expect(len()).toBe(` / ${fmtShort(8)}`);
    act(() => { updateFiller(f.id, { bars: 8 }); });
    expect(len()).toBe(` / ${fmtShort(16)}`);
    act(() => { updateFiller(f.id, { bpm: 60 }); });
    expect(len()).toBe(` / ${fmtShort(32)}`);
  });
});

describe('SET TRACKER', () => {
  const rows = () => [...host.querySelectorAll<HTMLElement>('.trk-row')];

  it('a click on the running filler\'s row does nothing (as in SET LIST); a stopped filler\'s row starts it', async () => {
    const a = addFiller('FILLER CHILL');
    const b = addFiller('FILLER PEAK');
    await start(a.id);
    act(() => root.render(<SetTrackerPanel />));
    expect(rows()[0].classList.contains('trk-filling')).toBe(true);
    // a re-run of its start would put the selections back to the filler's first lane
    act(() => useApp.setState({ kfSel: 'picked-by-hand' }));
    const mark = lastLogId();
    click(rows()[0]);
    await settle();
    expect(useApp.getState().kfSel).toBe('picked-by-hand');
    expect(useFillers.getState().running).toBe(a.id);
    expect(msgsSince(mark)).toEqual([]);
    click(rows()[1]);
    await settle();
    expect(useFillers.getState().running).toBe(b.id);
  });

  it('a filler row\'s card: its own title, not the row\'s text run together — right for the running one and a stopped one', async () => {
    const a = addFiller('FILLER CHILL');
    addFiller('FILLER PEAK');
    await start(a.id);
    act(() => root.render(<SetTrackerPanel />));
    const [ra, rb] = rows();
    expect(resolveHoverHelp(ra)).toMatchObject({ title: 'FILLER · FILLER CHILL', description: 'FILLER CHILL is running — its routes and loops send on the live beat. A click here does nothing; click a song to go back to it (or PERFORM › ↩ SONG).' });
    expect(resolveHoverHelp(rb)).toMatchObject({ title: 'FILLER · FILLER PEAK', description: 'Click to start FILLER PEAK now (punt): the song stops, its routes and loops send on the live beat. A FILLER has no TC offset — the incoming timecode never starts it.' });
  });
});

function Keys() { useKeyboard(); return <div data-panel-key="keyframes"><div data-kf>KEYFRAMES</div></div>; }
function press(key: string) { act(() => { document.body.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })); }); }

describe('M: a cue at the playhead', () => {
  it('refused while a filler runs and after PANIC stopped it, with one LOG line; a song takes the cue', async () => {
    const addCueAt = vi.fn();
    useApp.setState({ addCueAt });
    song();
    const f = addFiller();
    act(() => root.render(<Keys />));
    await start(f.id);
    let mark = lastLogId();
    press('m');
    expect(addCueAt).not.toHaveBeenCalled();
    expect(msgsSince(mark)).toEqual([CUE_REFUSED]);
    await panicNow();
    mark = lastLogId();
    press('m');
    expect(addCueAt).not.toHaveBeenCalled();
    expect(msgsSince(mark)).toEqual([CUE_REFUSED]);
    activateSongByHand('song_a');
    press('m');
    expect(addCueAt).toHaveBeenCalledTimes(1);
  });
});

describe('the native Transport menu', () => {
  beforeEach(() => {
    listeners = new Map();
    vi.stubGlobal('__JUCE__', { backend: { emitEvent() {}, addEventListener: (name: string, cb: (p: unknown) => void) => { listeners.set(name, cb); return name; }, removeEventListener: (h: unknown) => { listeners.delete(String(h)); } } });
  });
  const menu = (command: string) => act(() => { listeners.get('strukture_native_command')!({ command }); });

  it('Start and Stop while a filler is the active entry: no way back to 0 (no seek to the apps); Start says why PLAY is refused, Stop why there is no seek', async () => {
    const f = addFiller();
    await start(f.id);
    const stop = installNativeCommands();
    try {
      const rev = useTransport.getState().posRev;
      const mark = lastLogId();
      menu('transport.start');
      menu('transport.stop');
      expect(useTransport.getState()).toMatchObject({ playing: false, posRev: rev });
      expect(msgsSince(mark)).toEqual([PLAY_RUNNING, SEEK_REFUSED]);
      song();
      activateSongByHand('song_a');
      menu('transport.stop');
      expect(useTransport.getState().posRev).toBe(rev + 1);   // a song: back to 0, as before
    } finally { stop(); }
  });
});
