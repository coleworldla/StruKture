/**
 * 0.23.1 — KEYFRAMES closed: the panel last pressed in stays 'keyframes' after it is closed or swapped away, and the key
 * shortcuts went on acting on lanes nobody could see — Ctrl-A selected every key of the selected lane, and a later Delete
 * (from any panel) removed a selection left behind in the closed panel. Keys are selected, cut, pasted and deleted only
 * with KEYFRAMES on screen now; a copy still runs (it changes nothing).
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useKeyboard } from './useKeyboard';
import { E, setActiveSong, setNotes, songDataFor, type KfPoint } from '@/engine/state';
import type { Analysis } from '@/engine/analysis';
import { kfUi, selectKey, selectKeys } from '@/engine/drawKf';
import { copyKeys } from '@/engine/keyframes';
import { discardLastUndo, undoDepth } from '@/engine/notes';
import { useApp } from '@/store/app';

let host: HTMLDivElement, root: Root;
function analysis(): Analysis {
  const f = new Float32Array(900).fill(0.5);
  return { dur: 30, sr: 44100, bpm: 120, beatDur: 0.5, totalBeats: 60, beats: [0], downbeats: [0],
    C: { full: f, low: f, bass: f, mid: f, high: f, pitch: f, energy: f, brightness: f, vocal: f, density: f },
    flux: f, wpk: f, pitchData: f, events: { KICK: [], SNARE: [], HAT: [] }, allEvents: [], sections: [], bassNotes: [] } as Analysis;
}
function Harness({ kf }: { kf: boolean }) {
  useKeyboard();
  return <>
    {kf && <div data-panel-key="keyframes"><div data-kf>KEYFRAMES</div></div>}
    <div data-panel-key="waveform"><div data-wf>WAVEFORM</div></div>
  </>;
}
function press(key: string, init: KeyboardEventInit = {}) {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init });
  act(() => { document.body.dispatchEvent(event); });
  return event;
}
function activate(selector: string) { act(() => { host.querySelector(selector)!.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true })); }); }
const render = (kf: boolean) => act(() => { root.render(<Harness kf={kf} />); });
const dim = () => E.kfTracks.find((t) => t.id === 'dim')!;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  while (undoDepth()) discardLastUndo();
  songDataFor('kf-closed').analysis = analysis();
  setActiveSong('kf-closed');
  setNotes([]);
  E.kfTracks = [{ id: 'dim', name: 'Dimmer', addr: '/dim', color: '#ff4d8f', smooth: false, keys: [[6, 0.2, 'linear'], [12, 0.8, 'linear'], [18, 0.4]] as KfPoint[] }];
  songDataFor('kf-closed').kfTracks = E.kfTracks;
  E.paramGroups = []; E.kfSolo = null; E.snMulti = new Set();
  kfUi.multi = new Set(); kfUi.keySel = null;
  useApp.setState({ ready: true, kfSel: 'dim', kfSelAuto: false, kfMenu: null, snSel: null, settingsOpen: false });
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host);
  render(true);
});
afterEach(() => { act(() => { root.unmount(); }); host.remove(); vi.unstubAllGlobals(); });

describe('KEYFRAMES closed: its key shortcuts act on nothing', () => {
  it('Ctrl-A after KEYFRAMES was the last panel pressed and then closed selects no key', () => {
    activate('[data-kf]');
    render(false);
    press('a', { ctrlKey: true });
    expect(kfUi.multi.size).toBe(0);
  });

  it('a selection left behind in a closed KEYFRAMES is not deleted by Delete from another panel', () => {
    act(() => { selectKeys([...dim().keys]); });
    render(false);
    activate('[data-wf]');
    const depth = undoDepth();
    press('Delete');
    expect(dim().keys).toHaveLength(3);
    expect(undoDepth()).toBe(depth);
    act(() => { kfUi.multi = new Set(); selectKey(dim(), dim().keys[1]); });
    press('Delete');
    expect(dim().keys).toHaveLength(3);
  });

  it('Ctrl-X and Ctrl-V with KEYFRAMES closed cut and paste no key; with it on screen they do', () => {
    act(() => { selectKey(dim(), dim().keys[0]); });
    copyKeys([dim().keys[0]]);
    render(false);
    activate('[data-wf]');
    press('x', { ctrlKey: true });
    press('v', { ctrlKey: true });
    expect(dim().keys).toHaveLength(3);
    render(true);
    activate('[data-wf]');
    act(() => { selectKey(dim(), dim().keys[0]); });
    press('x', { ctrlKey: true });
    expect(dim().keys).toHaveLength(2);
  });
});
