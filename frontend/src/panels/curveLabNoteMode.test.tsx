/**
 * CURVE LAB with SIGNAL NOTE as the source: BEHAVIOR and BLEND LAYER shape analysis lanes, so they are shown but
 * cannot be changed. Before, cfg('NOTE') made a lane config for a lane that does not exist — a behaviour click
 * wrote into it, nothing read it, and the project saved it — and the blend controls silently changed what the
 * next lane picked would do.
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CurveLabPanel } from './CurveLab';
import { cfg } from '@/engine/curves';
import { E, setActiveSong, songDataFor } from '@/engine/state';
import { useApp } from '@/store/app';
import { resolveHoverHelp } from '@/shell/hoverHelpContent';
import type { Analysis } from '@/engine/analysis';

let root: Root | undefined;
let host: HTMLDivElement | undefined;

function analysis(): Analysis {
  const f = new Float32Array(900).fill(0.5);
  return { dur: 30, sr: 44100, bpm: 120, beatDur: 0.5, totalBeats: 60, beats: [0], downbeats: [0],
    C: { full: f, low: f, bass: f, mid: f, high: f, pitch: f, energy: f, brightness: f, vocal: f, density: f },
    flux: f, wpk: f, pitchData: f, events: { KICK: [], SNARE: [], HAT: [] }, allEvents: [], bassNotes: [],
    sections: [{ start: 0, end: 30, name: 'Verse', color: '#abcdef', e: 0.5 }] } as Analysis;
}
function mount() {
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host);
  act(() => { root!.render(<div data-panel-key="curves"><CurveLabPanel /></div>); });
}
const click = (el: Element) => act(() => { el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })); });
const behaviour = (name: string) => [...document.querySelectorAll<HTMLElement>('.cl-beh')].find((b) => b.textContent === name)!;
const mode = (name: string) => [...document.querySelectorAll<HTMLElement>('.cl-mode')].find((b) => b.textContent === name)!;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  songDataFor('note-mode').analysis = analysis();
  setActiveSong('note-mode');
  E.laneCfg = {};
  useApp.setState({ ready: true, selLane: 'NOTE', snSel: null, edMenu: null, blendMode: 'ADD' });
});
afterEach(() => {
  if (root) act(() => { root!.unmount(); });
  root = undefined; host?.remove(); host = undefined;
  vi.unstubAllGlobals();
});

describe('CURVE LAB with SIGNAL NOTE selected', () => {
  it('makes no lane config for NOTE, and a behaviour click changes nothing', () => {
    mount();
    expect(E.laneCfg.NOTE).toBeUndefined();
    click(behaviour('Beat Pulse'));
    expect(E.laneCfg.NOTE).toBeUndefined();
    expect(Object.keys(E.laneCfg)).toEqual([]);
  });

  it('shows BEHAVIOR and BLEND LAYER as unavailable, with the reason on the hover card', () => {
    mount();
    const beh = behaviour('Envelope Follow');
    expect(beh.getAttribute('aria-disabled')).toBe('true');
    expect(resolveHoverHelp(beh)).toMatchObject({ disabled: true });
    expect(resolveHoverHelp(beh)?.disabledReason).toContain('A signal note keeps its own curve');
    click(mode('MAX'));
    expect(useApp.getState().blendMode).toBe('ADD');                    // the blend layer is not changed behind the user's back
    expect(document.querySelector<HTMLSelectElement>('.cl-select')!.disabled).toBe(true);
    expect(document.querySelector('.cl-offnote')?.textContent).toContain('BEHAVIOR and BLEND LAYER shape analysis lanes');
  });

  it('works as before on an analysis lane', () => {
    act(() => { useApp.setState({ selLane: 'ENERGY' }); });
    mount();
    click(behaviour('Beat Pulse'));
    expect(cfg('ENERGY').behavior).toBe('Beat Pulse');
    expect(behaviour('Beat Pulse').getAttribute('aria-disabled')).toBeNull();
    click(mode('MAX'));
    expect(useApp.getState().blendMode).toBe('MAX');
    expect(document.querySelector('.cl-offnote')).toBeNull();
  });
});
