/**
 * 0.24.0 — ← → on a 200k-key selection (a select-all of a dense GENERATOR lane). The arrow path read the run's first
 * and last beat with Math.min(...) / Math.max(...) over every key: past ~125k arguments that overflows the call stack,
 * so the key threw before anything moved. The step is now read with loops.
 *
 * kfEdit.nudgeKeys — the move itself, in another file — spread the same way when this was written: it is replaced
 * here by a plain mover so the test pins this file's own path. Once nudgeKeys reads its bounds with loops too, the
 * stand-in can go and the test runs end to end unchanged.
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as kfEdit from '@/engine/kfEdit';
import { useKeyboard } from './useKeyboard';
import { keyBursts } from './keyBursts';
import { E, setActiveSong, setNotes, songDataFor, type KfPoint, type KfTrack } from '@/engine/state';
import type { Analysis } from '@/engine/analysis';
import { kfUi } from '@/engine/drawKf';
import { clearHistory, undoDepth } from '@/engine/notes';
import { useApp } from '@/store/app';
import { setKfPrefs } from '@/persist/prefs';

vi.mock('@/engine/kfEdit', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/engine/kfEdit')>();
  return { ...real, nudgeKeys: vi.fn(real.nudgeKeys) };
});

let host: HTMLDivElement, root: Root;
function analysis(): Analysis {
  const f = new Float32Array(900).fill(0.5);
  return { dur: 200, sr: 44100, bpm: 120, beatDur: 0.5, totalBeats: 400, beats: [0], downbeats: [0],
    C: { full: f, low: f, bass: f, mid: f, high: f, pitch: f, energy: f, brightness: f, vocal: f, density: f },
    flux: f, wpk: f, pitchData: f, events: { KICK: [], SNARE: [], HAT: [] }, allEvents: [], sections: [], bassNotes: [] } as Analysis;
}
function Harness() {
  useKeyboard();
  return <div data-panel-key="keyframes"><div data-kf>KEYFRAMES</div></div>;
}
function press(key: string, init: KeyboardEventInit = {}, target: Element = document.body) {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init });
  act(() => { target.dispatchEvent(event); });
  return event;
}
/** What the keydown listener threw (jsdom reports it on window rather than out of dispatchEvent). */
const thrown: unknown[] = [];
const onError = (e: ErrorEvent) => { thrown.push(e.error); e.preventDefault(); };

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  thrown.length = 0;
  window.addEventListener('error', onError);
  clearHistory();
  songDataFor('arrow-big').analysis = analysis();
  setActiveSong('arrow-big');
  E.kfZoom = 1; E.kfOff = 0; E.kfScrollY = 0; E.kfSolo = null;
  setNotes([]);
  // 200,000 keys, one every 1/1000 beat from beat 0
  const keys = Array.from({ length: 200_000 }, (_, i) => [i / 1000, (i % 100) / 100, 'linear'] as KfPoint);
  E.kfTracks = [{ id: 'gen', name: 'Generator', addr: '/gen', color: '#ff4d8f', smooth: false, keys }] as KfTrack[];
  songDataFor('arrow-big').kfTracks = E.kfTracks;
  E.paramGroups = []; songDataFor('arrow-big').paramGroups = [];
  kfUi.multi = new Set(keys); kfUi.keySel = null;
  keyBursts.nudge = null; keyBursts.bend = null;
  setKfPrefs({ kfGrid: '1/2' });
  useApp.setState({ ready: true, kfSnap: true, kfSel: 'gen', kfSelAuto: false, kfMenu: null, kfDraw: false, settingsOpen: false });
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host);
  act(() => { root.render(<Harness />); });
  act(() => { host.querySelector('[data-kf]')!.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true })); });
});
afterEach(() => {
  window.removeEventListener('error', onError);
  act(() => { root.unmount(); }); host.remove();
  vi.restoreAllMocks();
});

describe('← → on a 200k-key selection', () => {
  it('→ moves every key half a beat in one undo step — nothing overflows the call stack', () => {
    // (the stand-in for kfEdit.nudgeKeys: every start laid at r3(b + d), the lane re-sorted)
    vi.mocked(kfEdit.nudgeKeys).mockImplementation((tracks, starts, d) => {
      for (const s of starts) s.key[0] = Math.round((s.b + d) * 1000) / 1000;
      for (const tr of tracks) tr.keys.sort((a, c) => a[0] - c[0]);
      return starts.length;
    });
    const ev = press('ArrowRight');
    expect(thrown).toEqual([]);
    expect(ev.defaultPrevented).toBe(true);
    const keys = E.kfTracks[0].keys;
    expect(keys[0][0]).toBe(0.5);
    expect(keys[199_999][0]).toBe(200.499);
    expect(undoDepth()).toBe(1);
    keyBursts.nudge!.at = performance.now();                           // (the next press within 600 ms, however slow the first)
    press('ArrowLeft');                                                // the run back where it began: no step
    expect(thrown).toEqual([]);
    expect(E.kfTracks[0].keys[0][0]).toBe(0);
    expect(undoDepth()).toBe(0);
    expect(vi.mocked(kfEdit.nudgeKeys)).toHaveBeenCalledTimes(2);
  });
});
