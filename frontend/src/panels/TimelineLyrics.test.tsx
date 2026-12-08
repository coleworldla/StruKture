import { act, Profiler } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TimelineLyrics } from './TimelineLyrics';
import { allSongData, setActiveSong, songDataFor } from '@/engine/state';
import { useApp } from '@/store/app';
import { now, pause, play, seekTo, setBuffer, useTransport } from '@/engine/clock';
import { markTimeDirty, registerDrawer, startTick } from '@/engine/tick';
import { useLyrics, type Lyrics } from '@/engine/lyrics';
import { setFileStore } from '@/persist/fs';
import { MemoryFileStore } from '@/persist/fsMemory';

const registrations = vi.hoisted(() => [] as string[]);
vi.mock('@/engine/tick', async (importOriginal) => {
  const m = await importOriginal<typeof import('@/engine/tick')>();
  return { ...m, registerDrawer: (key: string, fn: (() => void) | null) => { registrations.push(key); m.registerDrawer(key, fn); } };
});

let root: Root;
let host: HTMLDivElement;
let pending: FrameRequestCallback | null;
let stop: (() => void) | null;
let wallMs: number;
let full: number;
let commits: number;
const fit = vi.fn();
const fixture = (): Lyrics => ({ v: 1, lang: 'en', engine: 'test', model: 'test', createdAt: '', source: { stem: 'vocals', path: '', sha256: '' }, lines: [
  { s: 0.1, e: 1.8, text: 'Take your time', words: [{ w: 'Take', s: 0.1, e: 0.5 }, { w: 'your', s: 0.5, e: 0.9 }, { w: 'time', s: 1, e: 1.8 }] },
  { s: 4, e: 5.5, text: 'Find the light', words: [{ w: 'Find', s: 4, e: 4.5 }, { w: 'the', s: 4.5, e: 4.8 }, { w: 'light', s: 4.8, e: 5.5, x: 1 }] },
  { s: 7, e: 8, text: 'Together', words: [{ w: 'Together', s: 7, e: 8 }] },
] });

async function frame(ms = 16) {
  await act(async () => { wallMs += ms; const cb = pending; pending = null; cb?.(wallMs); });
}
async function seek(t: number) { await act(async () => { seekTo(t); markTimeDirty(); }); await frame(); }
const word = (text: string) => [...host.querySelectorAll<HTMLButtonElement>('.tl-lyric-word')].find((el) => el.textContent === text)!;
const nav = (label: string) => host.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)!;
const click = async (el: HTMLElement, extend = false) => { await act(async () => el.dispatchEvent(new MouseEvent('click', { bubbles: true, shiftKey: extend }))); };

beforeEach(async () => {
  wallMs = 1000; pending = null; stop = null; full = 0; commits = 0; registrations.length = 0; fit.mockClear();
  vi.spyOn(performance, 'now').mockImplementation(() => wallMs);
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { pending = cb; return 1; });
  vi.stubGlobal('cancelAnimationFrame', () => { pending = null; });
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  setFileStore(new MemoryFileStore());
  allSongData().clear();
  useApp.setState({ songs: [], activeSong: 0 });
  useApp.getState().addSong({ id: 'reader', name: 'Reader', dur: 30, bpm: 120, nEv: 0, source: '' });
  songDataFor('reader').lyrics = fixture();
  setActiveSong('reader'); setBuffer(null);
  useLyrics.setState({ sel: null, rev: 0 });
  useTransport.setState({ playing: false, dur: 30, loopOn: false, loopA: null, loopB: null }); seekTo(0);
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
  await act(async () => root.render(<Profiler id="reader" onRender={() => { commits++; }}><TimelineLyrics onFocusRange={fit} /></Profiler>));
  registerDrawer('reader-probe', () => { full++; });
  await act(async () => { stop = startTick(); });
  await frame(); full = 0; commits = 0; registrations.length = 0;
});

afterEach(async () => {
  stop?.(); pause(); registerDrawer('reader-probe', null);
  await act(async () => root.unmount()); host.remove();
  vi.unstubAllGlobals(); vi.restoreAllMocks();
});

describe('TIMELINE readable lyrics', () => {
  it('keeps every word visible in text, seeks/selects the original flat index, and Shift-click extends without seeking', async () => {
    await seek(4.2);
    expect([...host.querySelectorAll('.tl-lyric-word')].map((el) => el.textContent)).toEqual(['Find', 'the', 'light']);
    await click(word('Find'));
    expect(now()).toBe(4);
    expect(useLyrics.getState().sel).toEqual([3, 3]);
    await click(word('light'), true);
    expect(now()).toBe(4);
    expect(useLyrics.getState().sel).toEqual([3, 5]);
    expect(word('light').classList.contains('estimated')).toBe(true);
    expect(word('light').getAttribute('aria-pressed')).toBe('true');
  });

  it('navigates adjacent lines, selects their words and fits the line with half a second of context', async () => {
    expect(nav('Previous lyric line').disabled).toBe(true);
    await click(nav('Next lyric line'));
    expect(now()).toBe(4);
    expect(useLyrics.getState().sel).toEqual([3, 5]);
    await click([...host.querySelectorAll<HTMLButtonElement>('button')].find((el) => el.textContent === 'FIT LINE')!);
    expect(fit).toHaveBeenLastCalledWith(3.5, 6);
    await click(nav('Next lyric line'));
    expect(now()).toBe(7); expect(nav('Next lyric line').disabled).toBe(true);
    await click(nav('Previous lyric line'));
    expect(now()).toBe(4); expect(word('Find')).toBeDefined();
    await click(nav('Previous lyric line'));
    await click([...host.querySelectorAll<HTMLButtonElement>('button')].find((el) => el.textContent === 'FIT LINE')!);
    expect(fit).toHaveBeenLastCalledWith(0, 2.3);
  });

  it('shows the next line during a gap and the last line after the final vocal', async () => {
    await seek(2.5);
    expect(host.querySelector('.tl-lyrics-label')?.textContent).toBe('UPCOMING');
    expect(word('Find')).toBeDefined();
    expect(host.querySelector('.tl-lyric-word.live')).toBeNull();
    await seek(9);
    expect(word('Together')).toBeDefined();
    expect(host.querySelector('.tl-lyric-word.live')).toBeNull();
  });

  it('follows playback with no full frames, repeat commits, or drawer re-registration between word changes', async () => {
    await seek(0.15); full = 0; commits = 0; registrations.length = 0;
    await act(async () => play());
    await frame(50); await frame(50);
    expect(word('Take').getAttribute('aria-current')).toBe('true');
    expect(commits).toBe(0);
    await frame(300);
    expect(word('your').getAttribute('aria-current')).toBe('true');
    expect(commits).toBe(1);
    await frame(50);
    expect(commits).toBe(1);
    expect(full).toBe(0);
    expect(registrations).toEqual([]);
  });

  it('clears stale lyrics on a song switch and opens the LYRICS editor from the empty state', async () => {
    const addPanel = vi.spyOn(useApp.getState(), 'addPanel').mockImplementation(() => {});
    await act(async () => {
      useApp.getState().addSong({ id: 'empty', name: 'Empty', dur: 30, bpm: 120, nEv: 0, source: '' });
      setActiveSong('empty'); useApp.getState().bumpAnalysis();
    });
    expect(host.querySelector('.tl-lyric-word')).toBeNull();
    expect(host.textContent).not.toContain('Take');
    await click(host.querySelector<HTMLButtonElement>('button')!);
    expect(addPanel).toHaveBeenCalledWith('lyrics', 1200, 700);
  });

  it('rejects an old word click when the transcript is replaced before the reader receives its revision', async () => {
    const oldWord = word('time');
    songDataFor('reader').lyrics = { ...fixture(), lines: [{ s: 12, e: 13, text: 'Replacement', words: [{ w: 'Replacement', s: 12, e: 13 }] }] };
    await click(oldWord);
    expect(now()).toBe(0); expect(useLyrics.getState().sel).toBeNull();
    await act(async () => useLyrics.setState((s) => ({ rev: s.rev + 1 })));
    expect(word('Replacement')).toBeDefined();
    expect(word('Take')).toBeUndefined();
  });
});
