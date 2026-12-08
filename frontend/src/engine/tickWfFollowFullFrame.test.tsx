/**
 * A full frame while playing takes the WAVEFORM FOLLOW step too. The frame loop's follow step (E.wfCenter = the playhead)
 * ran only on frames that drew nothing else, so a full frame while playing drew the view one follow sample late — and when
 * a pause came on the very next tick, the view stayed there. In 0.24.0 such a frame came only from a commit with inline
 * refs; 0.24.1 adds full frames of its own (a Settings › LOOK › Waveform colour scheme pick marks the frame dirty), and a
 * pick while playing on a project already unsaved — no • to flip, so no frame in 0.24.0 — then a pause on the next tick left
 * the WAVEFORM one follow sample behind where 0.24.0 left it. Now every such frame follows: the view ends where the
 * playhead paused, with the new scheme, on an unsaved project as on a saved one (where 0.24.0 was the one behind).
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Transport } from '@/shell/Transport';
import { TopBar } from '@/shell/TopBar';
import { WaveformPanel } from '@/panels/Waveform';
import { useApp } from '@/store/app';
import { E, allSongData, setActiveSong, songDataFor } from './state';
import type { Analysis } from './analysis';
import { startTick } from './tick';
import { now, pause, play, seekTo, setBuffer, useTransport } from './clock';
import { useProject } from './projectStore';
import { defaultSettings, useSettings } from '@/settings/settings';
import { setFileStore } from '@/persist/fs';
import { MemoryFileStore } from '@/persist/fsMemory';

function analysis(): Analysis {
  const c = new Float32Array(900).fill(0.5);
  return { dur: 30, sr: 44100, bpm: 120, beatDur: 0.5, totalBeats: 60, beats: Array.from({ length: 60 }, (_, i) => i / 2), downbeats: [0],
    C: { full: c, low: c, bass: c, mid: c, high: c, pitch: c, energy: c, brightness: c, vocal: c, density: c }, flux: c, wpk: c, pitchData: c,
    events: { KICK: [], SNARE: [], HAT: [] }, allEvents: [], sections: [{ start: 0, end: 30, name: 'Song', e: 0.5, color: '#ffffff' }], bassNotes: [] } as Analysis;
}
const samples = Float32Array.from({ length: 30000 }, (_, i) => (i % 2 ? 0.5 : -0.5));
const buffer = { sampleRate: 1000, length: samples.length, duration: 30, numberOfChannels: 1, getChannelData: () => samples } as unknown as AudioBuffer;

let root: Root; let host: HTMLDivElement; let pending: FrameRequestCallback | null = null; let stop: (() => void) | null = null; let wallMs = 1000;
/** the view centre and the scheme of the WAVEFORM's last paint (a paint starts at cv()'s clearRect) */
let painted = { at: NaN, scheme: '' };
function frame(ms = 16) { wallMs += ms; const cb = pending; pending = null; act(() => { cb?.(wallMs); }); }

function mount(unsaved: boolean) {
  useProject.setState({ started: true, name: 'show', path: '/show.struk', dirty: unsaved });
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host);
  act(() => { root.render(<><TopBar /><Transport /><div className="wf-probe"><WaveformPanel /></div></>); });
  stop = startTick(); frame(); frame();
  act(() => { play(); });
  for (let i = 0; i < 10; i++) frame();                                    // playing: the view follows the playhead every frame
}

beforeEach(() => {
  wallMs = 1000; painted = { at: NaN, scheme: '' };
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.spyOn(performance, 'now').mockImplementation(() => wallMs);
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { pending = cb; return 1; });
  vi.stubGlobal('cancelAnimationFrame', () => { pending = null; });
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.spyOn(HTMLCanvasElement.prototype, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, width: 400, height: 216, right: 400, bottom: 216, x: 0, y: 0, toJSON: () => ({}) } as DOMRect);
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) {
    const el = this;
    return new Proxy({}, { get: (_, k) => k === 'measureText' ? () => ({ width: 10 }) : k === 'createLinearGradient' ? () => ({ addColorStop() {} })
      : k === 'clearRect' ? () => { if (el.closest('.wf-probe')) painted = { at: E.wfCenter, scheme: useSettings.getState().set.scheme }; } : () => undefined,
      set: () => true }) as never;
  });
  setFileStore(new MemoryFileStore());
  useSettings.setState({ set: { ...defaultSettings(), scheme: 'Rekordbox Classic' } });
  allSongData().clear(); useApp.setState({ songs: [], activeSong: 0 });
  useApp.getState().addSong({ id: 'wf-follow', name: 'Follow', dur: 30, bpm: 120, nEv: 0, source: '' });
  songDataFor('wf-follow').analysis = analysis(); setActiveSong('wf-follow'); setBuffer(null); songDataFor('wf-follow').buffer = buffer;
  useApp.setState({ ready: true, wfZoom: 8, wfFollow: true });
  useTransport.setState({ playing: false, dur: 30, loopA: null, loopB: null, loopOn: false });
  seekTo(5); E.wfCenter = 5;
});
afterEach(() => {
  stop?.(); stop = null; act(() => { pause(); }); act(() => { root.unmount(); }); host.remove();
  useSettings.setState({ set: defaultSettings() });
  vi.restoreAllMocks(); vi.unstubAllGlobals();
});

describe('a full frame while playing follows the playhead in the WAVEFORM', () => {
  for (const unsaved of [true, false]) {
    it(`a scheme pick while playing (${unsaved ? 'unsaved' : 'saved'} project), a pause on the next tick: the view ends where it paused, in the new scheme`, () => {
      mount(unsaved);
      act(() => { useSettings.getState().update('scheme', 'Ice', 'Waveform colour scheme'); });
      frame();                                                             // the full frame the pick asks for
      act(() => { pause(); });                                             // Space, a MIDI stop, a timecode chase stopping
      const pausedAt = now();
      frame(); frame();
      expect(painted).toEqual({ at: pausedAt, scheme: 'Ice' });            // 0.24.0: unsaved at pausedAt, saved one sample behind
    });
  }

  it('control, no pick: the view ends where it paused', () => {
    mount(true);
    frame();
    act(() => { pause(); });
    const pausedAt = now();
    frame(); frame();
    expect(painted).toEqual({ at: pausedAt, scheme: 'Rekordbox Classic' });
  });
});
