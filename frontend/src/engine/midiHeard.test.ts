/**
 * 0.23.1 B6 — a SIGNAL NOTES MIDI pad hit is stamped where it was HEARD. now() is the render position, ahead
 * of the speakers by the output latency: with 0.15 s of it, a pad hit exactly on an audible downbeat put the
 * note 0.15 s late. The context below plays 0.15 s behind its render clock, as a real device does.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { onMidi, setMidiMap } from './midi';
import { E, setActiveSong, setNotes, songDataFor } from './state';
import type { Analysis } from './analysis';
import { now, pause, play, seekTo, setBuffer, useTransport } from './clock';
import { eventWallTime, handTimedPos } from './handTimed';
import { discardLastUndo, undoDepth } from './notes';
import { usePrefs } from '@/persist/prefs';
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
function playFrom(t: number, elapsed: number) {
  setBuffer({ duration: 30, numberOfChannels: 1, length: 30 * 44100, sampleRate: 44100 } as unknown as AudioBuffer);
  seekTo(t);
  play();
  FakeAudioContext.last!.currentTime += elapsed;
}
/** a pad on channel 10, note 36, bound to lane 0 */
const hit = (timeStamp?: number) => onMidi({ data: Uint8Array.from([0x90 | 9, 36, 100]), timeStamp });

beforeEach(() => {
  while (undoDepth()) discardLastUndo();
  songDataFor('midi-heard').analysis = analysis();
  setActiveSong('midi-heard');
  E.lanes = [{ name: 'KICK', color: '#f00' }];
  setNotes([]);
  setMidiMap({ 'lane:0': { type: 'note', ch: 9, note: 36 } });
  useApp.setState({ midiLearn: null, snSel: null });
  usePrefs.setState({ snSnap: false });                              // the magnet off: the note starts where the pad was hit
  useTransport.setState({ playing: false, dur: 30 });
});
afterEach(() => { pause(); setBuffer(null); });

describe('B6: a MIDI pad hit lands where it was heard', () => {
  it('while playing, 0.15 s of output latency: the note starts on the heard beat, not the render position', () => {
    playFrom(10, 2);                                                 // render 12 s (beat 24), heard 11.85 s (beat 23.7)
    expect(now()).toBeCloseTo(12, 6);
    hit();
    expect(E.notes).toHaveLength(1);
    expect(E.notes[0].start).toBeCloseTo(23.7, 2);
  });

  it('the moment the message arrived (its timeStamp), not when the handler ran', () => {
    playFrom(10, 2);
    hit(performance.now() - 100);                                    // arrived 0.1 s ago: heard 11.75 s = beat 23.5
    expect(E.notes[0].start).toBeCloseTo(23.5, 2);
  });

  it('paused: the playhead, as before', () => {
    seekTo(5);                                                       // beat 10
    hit();
    expect(E.notes[0].start).toBe(10);
  });
});

describe('the hand-timed clock', () => {
  it('an event time that is not a performance.now() time (none, an epoch, the future) is replaced by now', () => {
    const t = performance.now();
    expect(Math.abs(eventWallTime() - t)).toBeLessThan(50);
    expect(Math.abs(eventWallTime(Date.now()) - t)).toBeLessThan(50);
    expect(Math.abs(eventWallTime(t + 5000) - t)).toBeLessThan(50);
    expect(eventWallTime(t - 20)).toBe(t - 20);
  });

  it('never before the song start or past its end', () => {
    playFrom(0, 0.05);                                               // heard: 0.05 - 0.15 < 0
    expect(handTimedPos()).toBe(0);
  });

  it('a song without audio (the silent clock) has nothing ahead of it: now()', () => {
    setBuffer(null);
    useTransport.setState({ dur: 30 });
    seekTo(3);
    play();
    expect(handTimedPos()).toBeCloseTo(now(), 3);
  });
});
