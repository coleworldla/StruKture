/**
 * 0.49.0 — KEYFRAMES groups in the panel: a group's header row in the list (fold, the drag dot, its name, SEL · ⤢ · L · M),
 * the lanes indented under it, + GROUP in the footer (with ticked lanes or empty), a lane's dot dragged onto a header,
 * the GROUP dialog on a right-click, and Esc letting go of SHOW ONLY.
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { KeyframesPanel } from '@/panels/Keyframes';
import { KfMenu } from '@/shell/KfMenus';
import { useKeyboard } from '@/shell/useKeyboard';
import { setKfPrefs, usePrefs } from '@/persist/prefs';
import { useApp } from '@/store/app';
import { E, setActiveSong, setNotes, songDataFor, type KfTrack } from '@/engine/state';
import type { Analysis } from '@/engine/analysis';
import { kfUi } from '@/engine/drawKf';
import { refreshKeyframes } from '@/engine/keyframes';
import { groupOfLane } from '@/engine/kfGroups';
import { clearHistory, undo } from '@/engine/notes';
import { logEntries } from '@/log/log';
import { pause, seekTo, useTransport } from '@/engine/clock';

const rect = { left: 0, top: 0, width: 400, height: 400, right: 400, bottom: 400, x: 0, y: 0, toJSON: () => ({}) };
let root: Root | undefined;
let host: HTMLDivElement | undefined;

function analysis(): Analysis {
  const f = new Float32Array(900).fill(0.5);
  return { dur: 30, sr: 44100, bpm: 120, beatDur: 0.5, totalBeats: 60, beats: [0], downbeats: [0],
    C: { full: f, low: f, bass: f, mid: f, high: f, pitch: f, energy: f, brightness: f, vocal: f, density: f },
    flux: f, wpk: f, pitchData: f, events: { KICK: [], SNARE: [], HAT: [] }, allEvents: [], bassNotes: [],
    sections: [{ start: 0, end: 30, name: 'Verse', color: '#abcdef', e: 0.5 }] } as Analysis;
}
function Harness() {
  useKeyboard();
  return <div data-panel-key="keyframes"><KeyframesPanel /><KfMenu /></div>;
}
const lane = (id: string, name: string, group?: string): KfTrack => ({ id, name, addr: '', color: '#ff4d8f', smooth: true, keys: [[4, 0.2, 'linear'], [12, 0.8]], ...(group ? { group } : {}) });
const header = (name: string) => [...host!.querySelectorAll<HTMLElement>('.kf-folder')].find((el) => el.querySelector<HTMLInputElement>('.kf-fname')!.value === name)!;
const btn = (h: HTMLElement, text: string) => [...h.querySelectorAll<HTMLElement>('.kf-gbtn')].find((b) => b.textContent === text)!;
const laneRow = (id: string) => host!.querySelector<HTMLElement>(`[data-kf-lane="${id}"]`)!;
const footerBtn = (text: string) => [...host!.querySelectorAll<HTMLElement>('.kf-footer .sn-fbtn')].find((b) => b.textContent!.startsWith(text))!;
const click = (el: HTMLElement) => act(() => { el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 })); });

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.spyOn(HTMLCanvasElement.prototype, 'getBoundingClientRect').mockReturnValue(rect as DOMRect);
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  clearHistory();
  songDataFor('kf-groups').analysis = analysis();
  songDataFor('kf-groups').kfTracks = [lane('a', 'Wash', 'g1'), lane('b', 'Spot', 'g2'), lane('c', 'Layer')];
  songDataFor('kf-groups').kfGroups = [{ id: 'g1', name: 'LIGHTING', color: '#ff8a3d' }, { id: 'g2', name: 'MOVERS', color: '#6ee7b7', parent: 'g1' }];
  songDataFor('kf-groups').paramGroups = [];
  setActiveSong('kf-groups');
  E.lanes = [{ name: 'Low', color: '#f00' }];
  setNotes([]);
  kfUi.multi = new Set(); kfUi.keySel = null; kfUi.drag = null; kfUi.marquee = null; kfUi.hover = null; kfUi.readout = null;
  useApp.setState({ ready: true, kfSnap: true, kfSel: null, kfMenu: null, snSel: null, edMenu: null, kfDraw: false, settingsOpen: false });
  usePrefs.setState((s) => ({ editorVisibility: { ...s.editorVisibility, keyframes: { ...s.editorVisibility.keyframes, tempo: false } }, rev: s.rev + 1 }));
  setKfPrefs({ kfGrid: '1/2', kfSnap: true, timeFormat: 'beats', kfFollow: false, kfLayers: { waveform: false, hits: false, cues: false } });
  useTransport.setState({ playing: false, dur: 30, loopA: null, loopB: null, loopOn: false });
  seekTo(0);
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host);
  act(() => { root!.render(<Harness />); });
  act(() => { refreshKeyframes(); });
});
afterEach(() => {
  pause();
  if (root) act(() => { root!.unmount(); });
  root = undefined; host?.remove(); host = undefined;
  vi.restoreAllMocks(); vi.unstubAllGlobals();
});

describe('KEYFRAMES groups in the list', () => {
  it('a header per group, the lanes indented under it with a guide in the group\'s colour', () => {
    expect([...host!.querySelectorAll('.kf-folder .kf-fname, .kf-track .kf-name')].map((el) => (el as HTMLInputElement).value)).toEqual(['LIGHTING', 'Wash', 'MOVERS', 'Spot', 'Layer']);
    expect(laneRow('b').style.paddingLeft).toBe('24px');                         // depth 2
    expect(laneRow('c').style.paddingLeft).toBe('');                             // the top level: as it always was
    expect(header('MOVERS').querySelector('.kf-fcount')!.textContent).toBe('1');
    expect(header('LIGHTING').querySelector('.kf-fcount')!.textContent).toBe('2');
  });

  it('fold, LOCK and MUTE from the header — LOCK makes the lanes\' fields read-only', () => {
    click(header('MOVERS').querySelector<HTMLElement>('.kf-gtoggle')!);
    expect(host!.querySelector('[data-kf-lane="b"]')).toBeNull();
    click(header('LIGHTING').querySelector<HTMLElement>('.kf-gbtn.lock')!);
    expect(E.kfGroups[0].locked).toBe(true);
    expect(laneRow('a').querySelector<HTMLInputElement>('.kf-name')!.readOnly).toBe(true);
    expect(header('MOVERS').querySelector('.kf-gbtn.lock')!.classList.contains('by')).toBe(true);   // locked from above
    click(header('LIGHTING').querySelector<HTMLElement>('.kf-gbtn.mute')!);
    expect(E.kfGroups[0].muted).toBe(true);
    expect(logEntries().at(-1)!.msg).toMatch(/^group LIGHTING MUTED/);
  });

  it('SEL selects the group\'s keys; ⤢ shows it alone, and Esc brings every lane back', () => {
    click(btn(header('LIGHTING'), 'SEL'));
    expect(kfUi.multi.size).toBe(4);
    click(btn(header('MOVERS'), '⤢'));
    expect([...host!.querySelectorAll('.kf-folder .kf-fname, .kf-track .kf-name')].map((el) => (el as HTMLInputElement).value)).toEqual(['MOVERS', 'Spot']);
    expect(host!.querySelector('.kf-footer .kf-snap.on')!.textContent).toBe('⤡ LIGHTING › MOVERS ALONE');
    act(() => { document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });   // the selection first
    act(() => { document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
    expect(E.kfSoloGroup).toBeNull();
  });

  it('+ GROUP puts the ticked lanes in a new group; with none ticked it makes an empty one', () => {
    click(laneRow('c').querySelector<HTMLElement>('.kf-pick')!);
    expect(footerBtn('+ GROUP').textContent).toBe('+ GROUP (1)');
    click(footerBtn('+ GROUP'));
    expect(groupOfLane('c')).toBe(E.kfGroups[2].id);
    expect(E.kfGroups[2].name).toBe('Group 3');
    click(footerBtn('+ GROUP'));
    expect(E.kfGroups).toHaveLength(4);
    undo(); undo();
    expect(E.kfGroups).toHaveLength(2);
  });

  it('a lane\'s dot dragged onto a header puts it in that group, at its end', () => {
    const dot = laneRow('c').querySelector<HTMLElement>('.kf-dot')!;
    const target = header('MOVERS');
    const real = document.elementFromPoint;
    document.elementFromPoint = () => target;
    const pe = (type: string, x: number) => act(() => { dot.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, clientX: x, clientY: 0 })); });
    try {
      pe('pointerdown', 0);
      pe('pointermove', 30);
      expect(header('MOVERS').classList.contains('drop')).toBe(true);
      pe('pointerup', 30);
    } finally { document.elementFromPoint = real; }
    expect(groupOfLane('c')).toBe('g2');
    expect(logEntries().at(-1)!.msg).toBe('Layer → LIGHTING › MOVERS');
  });

  it('a right-click on a header opens the GROUP dialog', () => {
    act(() => { header('MOVERS').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 50, clientY: 50 })); });
    expect(useApp.getState().kfMenu).toMatchObject({ target: 'kfgroup', kfGroupId: 'g2' });
    expect(document.body.textContent).toContain('LIGHTING › MOVERS · 1 LANE · 2 KEYS');
    expect(document.body.textContent).toContain('Copy groups to other songs…');
  });
});
