/**
 * 0.23.1 W6 — CUE SHEET's + MARK stamped the RELEASE. It took handTimedPos(e.timeStamp) in onClick, which fires after
 * the pointerup: while playing, the cue landed late by however long the button was held. The stamp is taken when the
 * button goes down (as M takes it when the key goes down) and the cue is added on the click with it.
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CueSheetExtras } from './CueSheet';
import { E, setActiveSong, songDataFor } from '@/engine/state';
import type { Analysis } from '@/engine/analysis';
import { discardLastUndo, undoDepth } from '@/engine/notes';
import { now, pause, play, seekTo, setBuffer, useTransport } from '@/engine/clock';
import { useApp } from '@/store/app';

/** An AudioContext whose device plays 0.15 s behind the render clock (context time is set by the test). */
class FakeAudioContext {
  static last: FakeAudioContext | null = null;
  static LATENCY = 0.15;
  currentTime = 0;
  outputLatency = FakeAudioContext.LATENCY;
  destination = {};
  state = 'running';
  constructor() { FakeAudioContext.last = this; }
  resume() { return Promise.resolve(); }
  createBufferSource() { return { buffer: null, playbackRate: { value: 1 }, onended: null, connect: (n: unknown) => n, start() {}, stop() {} }; }
  getOutputTimestamp() { return { contextTime: this.currentTime - this.outputLatency, performanceTime: performance.now() }; }
}
vi.stubGlobal('AudioContext', FakeAudioContext);

let host: HTMLDivElement, root: Root;
function analysis(): Analysis {
  const f = new Float32Array(900).fill(0.5);
  return { dur: 30, sr: 44100, bpm: 120, beatDur: 0.5, totalBeats: 60, beats: [0], downbeats: [0],
    C: { full: f, low: f, bass: f, mid: f, high: f, pitch: f, energy: f, brightness: f, vocal: f, density: f },
    flux: f, wpk: f, pitchData: f, events: { KICK: [], SNARE: [], HAT: [] }, allEvents: [], sections: [], bassNotes: [] } as Analysis;
}
const fakeBuffer = () => ({ duration: 30, numberOfChannels: 1, length: 30 * 44100, sampleRate: 44100 } as unknown as AudioBuffer);
const mark = () => [...host.querySelectorAll<HTMLElement>('.cbtn')].find((b) => b.textContent === '+ MARK')!;
function down(el: Element, button = 0) { act(() => { el.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button })); }); }
function click(el: Element) { act(() => { el.dispatchEvent(new MouseEvent('click', { bubbles: true, button: 0 })); }); }

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  while (undoDepth()) discardLastUndo();
  songDataFor('cue-mark').analysis = analysis();
  setActiveSong('cue-mark');
  E.cues = [];
  useApp.setState({ ready: true, cueFilter: null, cueQuery: '' });
  useTransport.setState({ playing: false, dur: 30, loopA: null, loopB: null, loopOn: false });
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host);
  act(() => { root.render(<CueSheetExtras />); });
});
afterEach(() => {
  pause(); setBuffer(null);
  act(() => { root.unmount(); }); host.remove();
  vi.restoreAllMocks();
});

describe('W6: + MARK stamps the press, not the release', () => {
  it('held for a second while playing: the cue lands where it was heard when the button went down', () => {
    setBuffer(fakeBuffer());
    seekTo(10);
    play();
    FakeAudioContext.last!.currentTime += 2;                         // render 12 s, heard 11.85 s
    expect(now()).toBeCloseTo(12, 6);
    down(mark());
    FakeAudioContext.last!.currentTime += 1;                         // held for a second
    click(mark());
    expect(E.cues).toHaveLength(1);
    expect(E.cues[0].t).toBeCloseTo(12 - FakeAudioContext.LATENCY, 2);
    expect(undoDepth()).toBe(1);
  });

  it('the next press stamps afresh (a stamp is used once)', () => {
    setBuffer(fakeBuffer());
    seekTo(10);
    play();
    FakeAudioContext.last!.currentTime += 2;
    down(mark()); click(mark());
    FakeAudioContext.last!.currentTime += 3;                         // render 15 s
    down(mark()); click(mark());
    expect(E.cues.map((c) => Math.round(c.t * 100) / 100)).toEqual([11.85, 14.85]);
  });

  it('a right-button press stamps nothing: a click after it with no press of its own stamps the click', () => {
    setBuffer(fakeBuffer());
    seekTo(10);
    play();
    FakeAudioContext.last!.currentTime += 2;
    down(mark(), 2);
    FakeAudioContext.last!.currentTime += 1;
    click(mark());
    expect(E.cues[0].t).toBeCloseTo(13 - FakeAudioContext.LATENCY, 2);
  });

  it('paused: the playhead, as before', () => {
    seekTo(7.5);
    down(mark()); click(mark());
    expect(E.cues.map((c) => c.t)).toEqual([7.5]);
  });
});
