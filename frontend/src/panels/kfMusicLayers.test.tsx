/**
 * 0.24.0 — VIEW ▾ in KEYFRAMES (and only there) draws the music under the lanes: WAVEFORM and HITS in a 28 px strip
 * between the section band and the lanes, CUES as flags; HITS and CUES also as faint lines behind the curves. Each row
 * is remembered on this device; ticking the strip on moves the lanes down (TY) and the lane list with them. Drawing
 * never throws, whatever the context.
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { KeyframesPanel } from '@/panels/Keyframes';
import { EditorVisibility } from '@/panels/EditorVisibility';
import { setKfPrefs, usePrefs } from '@/persist/prefs';
import { LS } from '@/persist/local';
import { useApp } from '@/store/app';
import { E, setActiveSong, setNotes, songDataFor } from '@/engine/state';
import type { Analysis } from '@/engine/analysis';
import { drawKf, kfGeom, kfHeader, kfUi } from '@/engine/drawKf';
import { refreshKeyframes } from '@/engine/keyframes';
import { pause, seekTo, useTransport } from '@/engine/clock';

const rect = { left: 0, top: 0, width: 400, height: 216, right: 400, bottom: 216, x: 0, y: 0, toJSON: () => ({}) };
let root: Root | undefined;
let host: HTMLDivElement | undefined;
const LAYERS_OFF = { waveform: false, hits: false, cues: false };

function analysis(): Analysis {
  const f = new Float32Array(900).fill(0.5);
  const wpk = Float32Array.from({ length: 1600 }, (_, i) => 0.2 + 0.6 * Math.abs(Math.sin(i / 17)));
  return { dur: 30, sr: 44100, bpm: 120, beatDur: 0.5, totalBeats: 60, beats: [0], downbeats: [0],
    C: { full: f, low: f, bass: f, mid: f, high: f, pitch: f, energy: f, brightness: f, vocal: f, density: f },
    flux: f, wpk, pitchData: f, allEvents: [], bassNotes: [],
    events: {
      KICK: Array.from({ length: 30 }, (_, i) => ({ t: i, intensity: 0.9 })),
      SNARE: Array.from({ length: 30 }, (_, i) => ({ t: i + 0.5, intensity: 0.6 })),
      HAT: Array.from({ length: 60 }, (_, i) => ({ t: i / 2 + 0.25, intensity: 0.3 })),
    },
    sections: [{ start: 0, end: 30, name: 'Verse', color: '#abcdef', e: 0.5 }] } as unknown as Analysis;
}
const click = (el: HTMLElement) => act(() => { el.click(); });

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.spyOn(HTMLCanvasElement.prototype, 'getBoundingClientRect').mockReturnValue(rect as DOMRect);
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  songDataFor('kf-music').analysis = analysis();
  setActiveSong('kf-music');
  E.kfTracks = [{ id: 'dim', name: 'Dimmer', addr: '', color: '#ff4d8f', smooth: false, keys: [[6, 0.2], [24, 0.6]] }];
  songDataFor('kf-music').kfTracks = E.kfTracks;
  E.paramGroups = [];
  E.cues = [{ id: 'c1', t: 4, name: 'DROP', dept: 'lighting', notes: '' }];
  E.lanes = [{ name: 'Low', color: '#f00' }];
  setNotes([]);
  E.kfZoom = 1; E.kfOff = 0; E.kfScrollY = 0; E.kfSolo = null;
  kfUi.multi = new Set(); kfUi.keySel = null; kfUi.drag = null; kfUi.marquee = null;
  useApp.setState({ ready: true, kfSnap: true, kfSel: 'dim', kfMenu: null, snSel: null, edMenu: null, kfDraw: false });
  usePrefs.setState((s) => ({ editorVisibility: { ...s.editorVisibility, keyframes: { grid: true, sections: true, tempo: false } }, rev: s.rev + 1 }));
  setKfPrefs({ kfLayers: LAYERS_OFF });
  useTransport.setState({ playing: false, dur: 30, loopA: null, loopB: null, loopOn: false });
  seekTo(0);
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host);
});
afterEach(() => {
  pause();
  if (root) act(() => { root!.unmount(); });
  root = undefined; host?.remove(); host = undefined;
  document.querySelectorAll('.editor-view-menu').forEach((el) => el.remove());
  E.cues = [];
  songDataFor('kf-music').buffer = null;
  setKfPrefs({ kfLayers: LAYERS_OFF });
  vi.restoreAllMocks(); vi.unstubAllGlobals();
});

describe('VIEW ▾ › Waveform · Hits · Cues', () => {
  it('the rows are KEYFRAMES\' alone — SIGNAL NOTES\' menu keeps its three', () => {
    act(() => { root!.render(<><div className="n"><EditorVisibility editor="notes" /></div><div className="k"><EditorVisibility editor="keyframes" /></div></>); });
    click(host!.querySelector<HTMLButtonElement>('.n button')!);
    const notes = document.body.querySelector('.editor-view-menu')!;
    expect([...notes.querySelectorAll('label')].map((l) => l.textContent)).toEqual(['Beat grid', 'BPM markers', 'Section markers']);
    expect(notes.textContent).not.toContain('tempo-warped');
    click(host!.querySelector<HTMLButtonElement>('.n button')!);
    click(host!.querySelector<HTMLButtonElement>('.k button')!);
    const kf = document.body.querySelector('.editor-view-menu')!;
    expect([...kf.querySelectorAll('label')].map((l) => l.textContent)).toEqual(['Beat grid', 'BPM markers', 'Section markers', 'Waveform', 'Hits — kick · snare · hat', 'Cues']);
    expect(kf.textContent).toContain('Waveform, hits and cues are drawn tempo-warped under the lanes.');
    expect([...kf.querySelectorAll<HTMLInputElement>('input')].slice(3).map((i) => i.checked)).toEqual([false, false, false]);
  });

  it('a tick is remembered on this device and moves the lanes (and the lane list) down under the strip', () => {
    act(() => { root!.render(<div data-panel-key="keyframes"><KeyframesPanel /></div>); });
    act(() => { refreshKeyframes(); });
    const canvas = host!.querySelector('canvas')!;
    const spacer = host!.querySelector<HTMLElement>('.kf-tracks > [aria-hidden="true"]')!;
    expect(kfGeom(canvas)!.TY).toBe(16);
    expect(spacer.style.height).toBe('16px');
    click(host!.querySelector<HTMLButtonElement>('[aria-label="Keyframes visibility"]')!);
    const box = (label: string) => [...document.body.querySelectorAll<HTMLLabelElement>('.editor-view-menu label')].find((l) => l.textContent === label)!.querySelector('input')!;
    click(box('Waveform'));
    expect(usePrefs.getState().kfLayers).toEqual({ waveform: true, hits: false, cues: false });
    expect(JSON.parse(localStorage.getItem(LS.prefs)!).kfLayers).toEqual({ waveform: true, hits: false, cues: false });
    expect(kfGeom(canvas)!.TY).toBe(44);
    expect(spacer.style.height).toBe('44px');
    expect(kfGeom(canvas)!.rows[0].top).toBe(44);
    click(box('Cues'));
    expect(kfGeom(canvas)!.TY).toBe(44);
    click(box('Waveform'));
    expect(kfGeom(canvas)!.TY).toBe(16);                               // cues alone need no strip
    expect(spacer.style.height).toBe('16px');
    expect(document.body.querySelector('.editor-view-menu')).not.toBeNull();   // (a tick keeps the menu open)
  });
});

describe('drawing the music', () => {
  /** A canvas whose context is a Proxy: every method a no-op unless recorded. */
  function fakeCanvas() {
    const fills: { color: string; x: number; y: number; w: number; h: number }[] = [];
    const props: Record<string, unknown> = {
      fillRect: (x: number, y: number, w: number, h: number) => fills.push({ color: String(props.fillStyle), x, y, w, h }),
      measureText: (s: string) => ({ width: s.length * 5 }),
    };
    const ctx = new Proxy(props, { get: (target, name) => target[String(name)] ?? (() => {}) });
    const canvas = { width: 400, height: 216, style: {}, getContext: () => ctx, getBoundingClientRect: () => rect } as unknown as HTMLCanvasElement;
    return { canvas, fills };
  }

  it('with every layer on (a decoded buffer or none), drawKf draws the strip, the ticks, the flags and the lines — and never throws', () => {
    setKfPrefs({ kfLayers: { waveform: true, hits: true, cues: true } });
    const { canvas, fills } = fakeCanvas();
    expect(() => drawKf(canvas, 'dim')).not.toThrow();
    const { musicTop, musicH, TY } = kfHeader();
    expect([musicTop, musicH, TY]).toEqual([16, 28, 44]);
    expect(fills.some((f) => f.color === '#0e1016' && f.y === musicTop && f.h === musicH)).toBe(true);   // the strip
    expect(fills.some((f) => f.color === '#ff5c33' && f.y >= musicTop && f.y + f.h <= musicTop + musicH)).toBe(true);   // KICK ticks in it
    expect(fills.some((f) => f.color === '#ff5c3322' && f.y === TY && f.h === 216 - TY)).toBe(true);   // KICK lines behind the lanes
    expect(fills.filter((f) => f.y === TY && f.h === 216 - TY && f.color.endsWith('33') && f.w === 1).length).toBeGreaterThan(0);   // the cue's line
    // a decoded buffer draws the waveform from its samples: still no throw
    const samples = Float32Array.from({ length: 44100 * 30 }, (_, i) => Math.sin(i / 50) * 0.5);
    songDataFor('kf-music').buffer = { sampleRate: 44100, numberOfChannels: 1, length: samples.length, duration: 30, getChannelData: () => samples } as unknown as AudioBuffer;
    E.kfZoom = 8; E.kfOff = 10;
    fills.length = 0;
    expect(() => drawKf(canvas, 'dim')).not.toThrow();
    expect(fills.some((f) => f.color === '#0e1016' && f.y === musicTop)).toBe(true);
  });

  it('with the layers off nothing of the music is drawn and the lanes start where they always did', () => {
    const { canvas, fills } = fakeCanvas();
    drawKf(canvas, 'dim');
    expect(kfHeader().TY).toBe(16);
    expect(fills.some((f) => f.color === '#0e1016')).toBe(false);
    expect(fills.some((f) => f.color === '#ff5c3322' || f.color === '#ff5c33')).toBe(false);
  });
});
