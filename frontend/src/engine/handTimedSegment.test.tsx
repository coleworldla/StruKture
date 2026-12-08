/**
 * 0.23.1 round 3 — hand-timed stamps and the clock's segments. R3.6: for one output latency after a play, a seek or
 * a loop wrap, the heard position runs back past the segment's start: with a 10–20 s loop and 0.15 s of latency, M
 * pressed 0.1 s after the wrap was stamped at 9.95 s — outside the loop. What the speakers played then was the end
 * of the pass before the wrap (19.95 s); after a play from pause they played nothing, and the stamp is the segment
 * start. R3.7: setLoopIn / setLoopOut take the heard time, and CUE SHEET's + MARK stamps what was heard too.
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { applyLoop, now, pause, play, seekTo, setBuffer, setLoopIn, setLoopOut, useTransport } from './clock';
import { handTimedPos } from './handTimed';
import { E, setActiveSong, songDataFor } from './state';
import type { Analysis } from './analysis';
import { CueSheetExtras } from '@/panels/CueSheet';
import { useApp } from '@/store/app';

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

function analysis(): Analysis {
  const f = new Float32Array(900).fill(0.5);
  return { dur: 30, sr: 44100, bpm: 120, beatDur: 0.5, totalBeats: 60, beats: [0], downbeats: [0],
    C: { full: f, low: f, bass: f, mid: f, high: f, pitch: f, energy: f, brightness: f, vocal: f, density: f },
    flux: f, wpk: f, pitchData: f, events: { KICK: [], SNARE: [], HAT: [] }, allEvents: [], sections: [], bassNotes: [] } as Analysis;
}
const ctx = () => FakeAudioContext.last!;
function withAudio() { setBuffer({ duration: 30, numberOfChannels: 1, length: 30 * 44100, sampleRate: 44100 } as unknown as AudioBuffer); }

beforeEach(() => {
  songDataFor('hand-timed-seg').analysis = analysis();
  setActiveSong('hand-timed-seg');
  useTransport.setState({ playing: false, dur: 30, loopA: null, loopB: null, loopOn: false });
});
afterEach(() => { pause(); setBuffer(null); vi.restoreAllMocks(); });

describe('R3.6: a hand-timed stamp never lands before the segment it was made in', () => {
  it('loop 10–20 s, 0.15 s latency, M 0.1 s after the wrap: the end of the pass before it (19.95 s), inside the loop', () => {
    withAudio();
    seekTo(10);
    useTransport.setState({ loopA: 10, loopB: 20, loopOn: true });
    play();
    ctx().currentTime += 10;                                         // the render clock reaches the loop end
    applyLoop();                                                     // the tick loop wraps to 10 s
    expect(now()).toBeCloseTo(10, 6);
    ctx().currentTime += 0.1;
    const t = handTimedPos();
    expect(t).toBeGreaterThanOrEqual(10);
    expect(t).toBeLessThanOrEqual(20);
    expect(t).toBeCloseTo(19.95, 3);
  });

  it('a seek while playing: what was still coming out of the speakers — the old position', () => {
    withAudio();
    seekTo(4);
    play();
    ctx().currentTime += 2;                                          // render 6 s
    seekTo(20);
    ctx().currentTime += 0.05;
    expect(handTimedPos()).toBeCloseTo(5.9, 3);                      // heard: 6.05 − 0.15 on the old segment
    ctx().currentTime += 0.2;                                        // past the latency: the new segment is heard
    expect(handTimedPos()).toBeCloseTo(20.1, 3);
  });

  it('a play from pause: the speakers played nothing before it — the segment start, never earlier', () => {
    withAudio();
    seekTo(3);
    play();
    ctx().currentTime += 1;
    pause();                                                         // paused at 4 s
    ctx().currentTime += 5;                                          // a while later
    seekTo(12);
    play();
    ctx().currentTime += 0.05;
    expect(handTimedPos()).toBe(12);
  });

  it('a new song: the segment before belongs to the old one and is never used', () => {
    withAudio();
    seekTo(4);
    play();
    ctx().currentTime += 2;
    withAudio();                                                     // setBuffer: the song switch (it pauses)
    seekTo(0);
    play();
    ctx().currentTime += 0.05;
    expect(handTimedPos()).toBe(0);
  });
});

describe('R3.7: the loop points and + MARK take the heard time', () => {
  it('setLoopIn / setLoopOut with a time put the points there; without one, the playhead (as before)', () => {
    seekTo(5);
    setLoopIn();
    expect(useTransport.getState().loopA).toBe(5);
    setLoopOut(8.25);
    expect(useTransport.getState()).toMatchObject({ loopA: 5, loopB: 8.25, loopOn: true });
    setLoopIn(9);                                                    // past the out point: the out point goes
    expect(useTransport.getState()).toMatchObject({ loopA: 9, loopB: null });
  });

  it('CUE SHEET + MARK while playing: the cue lands where it was heard, 0.15 s behind the render position', () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const openCueCard = vi.fn();
    useApp.setState({ ready: true, openCueCard });
    E.cues = []; songDataFor('hand-timed-seg').cues = E.cues;
    const host = document.createElement('div'); document.body.appendChild(host);
    const root: Root = createRoot(host);
    act(() => { root.render(<CueSheetExtras />); });
    withAudio();
    seekTo(10);
    play();
    ctx().currentTime += 2;                                          // render 12 s, heard 11.85 s
    const mark = [...host.querySelectorAll<HTMLElement>('.cbtn')].find((b) => b.textContent === '+ MARK')!;
    act(() => { mark.click(); });
    expect(E.cues).toHaveLength(1);
    expect(E.cues[0].t).toBeCloseTo(12 - FakeAudioContext.LATENCY, 2);
    expect(openCueCard).toHaveBeenCalledWith(E.cues[0].id);
    act(() => { root.unmount(); }); host.remove();
  });
});
