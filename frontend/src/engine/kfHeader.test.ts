/**
 * 0.24.0 — the bands above the KEYFRAMES lanes are worked out in ONE place, kfHeader(): the BPM strip (VIEW ▾ BPM
 * markers), the 16 px section band, then the music strip (VIEW ▾ WAVEFORM or HITS, 28 px). The canvas, its geometry,
 * the lane list's spacer and the BPM strip's hit tests all read it, so a band switched on moves every one of them
 * together: a lane name stays beside its curve, and a press on the BPM strip still opens the tempo editor.
 */
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { KeyframesPanel } from '@/panels/Keyframes';
import { setKfPrefs, usePrefs } from '@/persist/prefs';
import { useApp } from '@/store/app';
import { E, setActiveSong, songDataFor } from './state';
import type { Analysis } from './analysis';
import { applyTempoMap } from './tempoMap';
import { useTempo } from './tempo';
import { kfB2x, kfGeom, kfHeader, kfHit, kfPick, kfUi } from './drawKf';
import { refreshKeyframes } from './keyframes';
import { isScrubbing, pause, scrubEnd, useTransport } from './clock';
import { EDITOR_TEMPO_H } from './editorTempoMarkers';
import { KF_MUSIC_STRIP_H } from './kfMusic';

const rect = { left: 0, top: 0, width: 400, height: 216, right: 400, bottom: 216, x: 0, y: 0, toJSON: () => ({}) };
let root: Root | undefined;
let host: HTMLDivElement | undefined;

function tempoStrip(on: boolean) {
  usePrefs.setState((s) => ({ editorVisibility: { ...s.editorVisibility, keyframes: { ...s.editorVisibility.keyframes, tempo: on } }, rev: s.rev + 1 }));
}
function layers(l: Partial<{ waveform: boolean; hits: boolean; cues: boolean }>) {
  setKfPrefs({ kfLayers: { waveform: false, hits: false, cues: false, ...l } });
}
function mount() {
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host);
  act(() => { root!.render(createElement(KeyframesPanel)); });
  act(() => { refreshKeyframes(); });
  return host.querySelector('canvas')!;
}
const spacer = () => host!.querySelector<HTMLElement>('.kf-tracks > [aria-hidden="true"]')!;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.spyOn(HTMLCanvasElement.prototype, 'getBoundingClientRect').mockReturnValue(rect as DOMRect);
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  const i = useApp.getState().addSong({ name: 'KEYFRAMES header', dur: 30, bpm: 120, nEv: 0, source: '' });
  const song = useApp.getState().songs[i]; const f = new Float32Array(900).fill(0.5);
  songDataFor(song.id).analysis = { dur: 30, sr: 44100, bpm: 120, beatDur: 0.5, totalBeats: 60, beats: [0], downbeats: [0],
    C: { full: f, low: f, bass: f, mid: f, high: f, pitch: f, energy: f, brightness: f, vocal: f, density: f },
    flux: f, wpk: f, pitchData: f, events: { KICK: [], SNARE: [], HAT: [] }, allEvents: [], bassNotes: [],
    sections: [{ start: 0, end: 30, name: 'Verse', color: '#abcdef', e: 0.5 }] } as Analysis;
  setActiveSong(song.id);
  E.kfTracks = [{ id: 'hdr-lane', name: 'Level', addr: '', color: '#f00', smooth: true, keys: [[20, 0.5]] }];
  E.paramGroups = [];
  E.kfZoom = 1; E.kfOff = 0; E.kfScrollY = 0; E.kfSolo = null;
  kfUi.multi = new Set(); kfUi.keySel = null; kfUi.drag = null; kfUi.marquee = null;
  useApp.setState({ ready: true, kfSnap: true, kfSel: 'hdr-lane', edMenu: null, kfMenu: null, kfDraw: false });
  useTransport.setState({ playing: false, loopA: null, loopB: null });
  useTempo.setState({ open: false, requestedTime: undefined });
  tempoStrip(true);
  layers({});
  applyTempoMap(E.A!, [{ start: 0, bpm: 120, anchor: 0 }, { start: 10.2, bpm: 90, anchor: 10.2 }]);
});
afterEach(() => {
  if (isScrubbing()) scrubEnd();
  pause();
  if (root) act(() => { root!.unmount(); }); root = undefined; host?.remove(); host = undefined;
  layers({});
  vi.restoreAllMocks(); vi.unstubAllGlobals();
});

describe('kfHeader: the one TY', () => {
  it('with the music layers off, TY is 16 below the BPM strip — 38 with it, 16 without (as the tempo-view tests pin)', () => {
    expect(EDITOR_TEMPO_H).toBe(22);
    expect(kfHeader()).toEqual({ tempoH: 22, bandH: 16, musicTop: 38, musicH: 0, TY: 38 });
    tempoStrip(false);
    expect(kfHeader()).toEqual({ tempoH: 0, bandH: 16, musicTop: 16, musicH: 0, TY: 16 });
  });

  it('WAVEFORM or HITS adds the 28 px music strip under the section band; CUES alone adds nothing (its flags need no strip)', () => {
    layers({ waveform: true });
    expect(kfHeader()).toEqual({ tempoH: 22, bandH: 16, musicTop: 38, musicH: KF_MUSIC_STRIP_H, TY: 38 + 28 });
    layers({ hits: true });
    expect(kfHeader().TY).toBe(66);
    layers({ waveform: true, hits: true, cues: true });
    expect(kfHeader().TY).toBe(66);
    layers({ cues: true });
    expect(kfHeader().TY).toBe(38);
    tempoStrip(false); layers({ hits: true });
    expect(kfHeader()).toEqual({ tempoH: 0, bandH: 16, musicTop: 16, musicH: 28, TY: 44 });
  });

  it('the lane list spacer and the canvas geometry agree in every combination, and move together when a layer is ticked', () => {
    const canvas = mount();
    for (const tempo of [true, false]) {
      for (const l of [{}, { waveform: true }, { hits: true }, { cues: true }]) {
        act(() => { tempoStrip(tempo); layers(l); });
        const TY = kfHeader().TY;
        expect(kfGeom(canvas)!.TY).toBe(TY);
        expect(spacer().style.height).toBe(`${TY}px`);
        expect(kfGeom(canvas)!.rows[0].top).toBe(TY);          // the first lane starts right under the bands
      }
    }
  });

  it('with the strip on, a press on the BPM strip still opens the tempo editor, and the strip itself is no lane', () => {
    act(() => { layers({ waveform: true }); });
    const canvas = mount();
    const g = kfGeom(canvas)!;
    expect(g.TY).toBe(66);
    act(() => { canvas.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, cancelable: true, clientX: Math.round(kfB2x(20.4, g)), clientY: 10, button: 0 })); });
    expect(useTempo.getState().open).toBe(true);
    expect(useTempo.getState().requestedTime).toBe(10.2);
    // the music strip is above TY: no lane is hit there, a press there is a ruler press (it scrubs)
    expect(kfHit(200, 50, canvas)).toBeNull();
    expect(kfPick(200, 50, canvas).kind).toBe('ruler');
    expect(kfHit(200, 70, canvas)?.tr.id).toBe('hdr-lane');
    expect(E.kfTracks[0].keys).toEqual([[20, 0.5]]);
  });
});
