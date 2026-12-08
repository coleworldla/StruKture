/**
 * BACKUP STRUKTURE [0.43.0] — the transport's owner (§2.3): under 'mirror' every local transport writer is refused with
 * one LOG line a kind (×N while it repeats); the follower's calls inside asTransportMirror pass and write no play @ /
 * stop @ line; the clock's own callers (a loop wrap, a buffer change, a playback chain) are never refused; a song switch
 * is refused unless it is the follower's (`mirror`), whose reset is not refused either; with BACKUP off nothing is (X6).
 * And the analysis a STANDBY plays is the LIVE computer's, however its song was decoded (X3).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  applyLoop, asTransportMirror, now, pause, play, resetPosition, scrubEnd, scrubMove, scrubStart, seekTo, setBuffer, setLoopIn, setLoopOut,
  setLoopRange, setPlaybackChain, setRateLive, setRateV, setTransportOwner, toggleLoop, togglePlay, transportOwner, transportRefused, useTransport,
} from './clock';
import { resetBackupGateForTest } from './backupGate';
import { activateSong, loadSongAudio } from './songs';
import { hooks, resetBackupHooksForTest } from './backupHooks';
import { E, setActiveSong, songDataFor } from './state';
import { useApp } from '@/store/app';
import { logEntries } from '@/log/log';
import { gateAnalysis } from '@/test/gateTestKit';

/** an AudioContext whose clock the test moves by hand */
class HandAudioContext {
  currentTime = 0;
  outputLatency = 0.02;
  destination = {};
  state = 'running';
  resume() { return Promise.resolve(); }
  createBufferSource() { return { buffer: null, playbackRate: { value: 1, setValueAtTime() {} }, onended: null, connect: (n: unknown) => n, start() {}, stop() {} }; }
}
vi.stubGlobal('AudioContext', HandAudioContext);

const refusedLines = () => logEntries().filter((e) => e.src === 'transport' && e.msg.startsWith('STANDBY — the LIVE computer drives the transport'));
const playStopLines = () => logEntries().filter((e) => e.src === 'transport' && /^(play|stop) @/.test(e.msg)).length;
const standby = () => {
  window.__STRUKTURE_BACKUP_BOOT__ = { enabled: true, designation: 'BACKUP', holds: { osc: true, dmx: true, midi: true, audio: true } };
  resetBackupGateForTest();
  setTransportOwner('mirror', 'test');
};

beforeEach(() => {
  setTransportOwner('local', 'test');
  delete window.__STRUKTURE_BACKUP_BOOT__;
  resetBackupGateForTest();
  if (useTransport.getState().playing) pause();
  setBuffer(null);
  useTransport.setState({ loopOn: false, loopA: null, loopB: null, dur: 60, rateV: 100 });
  setRateV(100);
  seekTo(3);
});
afterEach(() => {
  setTransportOwner('local', 'test');
  delete window.__STRUKTURE_BACKUP_BOOT__;
  resetBackupGateForTest();
  if (useTransport.getState().playing) pause();
  setBuffer(null);
});

describe('the local writers on a STANDBY', () => {
  it('every one is refused, with one LOG line a kind, ×N while it repeats', () => {
    play();
    standby();
    const n0 = refusedLines().length;
    pause(); pause(); pause();
    expect(useTransport.getState().playing).toBe(true);
    togglePlay();
    seekTo(20);
    setRateV(110);
    setRateLive(1.02);
    setLoopIn(4); setLoopOut(8); toggleLoop(); setLoopRange(10, 12);
    resetPosition();
    const el = document.createElement('div');
    scrubStart({ currentTarget: el, clientX: 100, pointerId: 1 } as unknown as PointerEvent, (px) => px / 10);
    const s = useTransport.getState();
    expect([s.playing, s.rateV, s.loopOn, s.loopA, s.loopB]).toEqual([true, 100, false, null, null]);
    expect(now()).toBeLessThan(10);
    const lines = refusedLines().slice(n0).map((e) => e.msg);
    expect(lines[0]).toBe('STANDBY — the LIVE computer drives the transport (STOP not taken) ×4');   // pause ×3 and togglePlay's STOP
    expect(lines.slice(1)).toEqual(['SEEK', 'TEMPO', 'RATE', 'LOOP IN', 'LOOP OUT', 'LOOP', 'RESET', 'SCRUB'].map((k) => `STANDBY — the LIVE computer drives the transport (${k} not taken)${k === 'LOOP' ? ' ×2' : ''}`));
    pause();
    play();
    expect(refusedLines().at(-1)!.msg).toBe('STANDBY — the LIVE computer drives the transport (PLAY not taken)');
  });

  it('a scrub begun before this computer stood by ends at its next move', () => {
    play();
    const el = document.createElement('div');
    const at = (x: number) => ({ currentTarget: el, clientX: x, pointerId: 1 }) as unknown as PointerEvent;
    scrubStart(at(50), (px) => px / 10);
    expect(useTransport.getState().playing).toBe(false);
    standby();
    scrubMove(at(300));
    expect(now()).toBeCloseTo(5, 6);
    scrubEnd();
    expect(useTransport.getState().playing).toBe(false);          // the LIVE computer's follower plays it, not the scrub's release
  });

  it('inside asTransportMirror they pass, and its plays and seeks write no play @ / stop @ line', () => {
    standby();
    const n0 = playStopLines();
    const r0 = refusedLines().length;
    asTransportMirror(() => { play(); seekTo(12); setRateLive(1.002); });
    expect(useTransport.getState().playing).toBe(true);
    expect(now()).toBeGreaterThanOrEqual(12);
    asTransportMirror(() => pause());
    expect(useTransport.getState().playing).toBe(false);
    expect(playStopLines()).toBe(n0);
    expect(refusedLines().length).toBe(r0);
    setTransportOwner('local', 'test');
    play();
    seekTo(20);
    expect(playStopLines()).toBe(n0 + 3);                          // play, and the seek's stop and play
  });

  it('the clock\'s own callers are never refused: a loop wrap, a buffer change, a playback chain', () => {
    useTransport.setState({ loopOn: true, loopA: 2, loopB: 4 });
    seekTo(4.5);
    play();
    standby();
    const r0 = refusedLines().length;
    applyLoop();
    expect(now()).toBeCloseTo(2, 2);
    setPlaybackChain(null);
    expect(useTransport.getState().playing).toBe(true);
    setBuffer({ duration: 30, numberOfChannels: 1, length: 30 * 44100, sampleRate: 44100 } as unknown as AudioBuffer);
    expect(useTransport.getState().playing).toBe(false);
    expect(refusedLines().length).toBe(r0);
  });

  it('with BACKUP off the flag refuses nothing (X6)', () => {
    setTransportOwner('mirror', 'test');
    expect(transportOwner()).toBe('mirror');
    expect(transportRefused('PLAY')).toBe(false);
    play();
    expect(useTransport.getState().playing).toBe(true);
  });
});

describe('a song switch on a STANDBY', () => {
  const buffer = (dur: number) => ({ duration: dur, numberOfChannels: 1, length: dur * 44100, sampleRate: 44100 }) as unknown as AudioBuffer;
  let A = '', B = '';
  beforeEach(() => {
    useApp.setState({ songs: [], activeSong: 0 });
    const i = useApp.getState().addSong({ name: 'Glow', dur: 30, bpm: 120, nEv: 0, source: '' });
    const j = useApp.getState().addSong({ name: 'Dark Water', dur: 30, bpm: 120, nEv: 0, source: '' }, { activate: false });
    A = useApp.getState().songs[i].id; B = useApp.getState().songs[j].id;
    for (const id of [A, B]) { const d = songDataFor(id); d.buffer = buffer(30); d.analysis = gateAnalysis(30); d.seeded = true; d.notes = []; }
    setActiveSong(A);
    useApp.setState({ activeSong: i });
    setBuffer(songDataFor(A).buffer);
    seekTo(7);
  });
  afterEach(() => { useApp.setState({ songs: [], activeSong: 0 }); setActiveSong(null); resetBackupHooksForTest(); });

  it('activateSong(i) is refused (SONG); activateSong(i, {mirror: true}) runs, and its reset is not refused', async () => {
    standby();
    await activateSong(1);
    expect(E.songId).toBe(A);
    expect(refusedLines().at(-1)!.msg).toBe('STANDBY — the LIVE computer drives the transport (SONG not taken)');
    const n = refusedLines().length;
    await activateSong(1, { mirror: true });
    expect(E.songId).toBe(B);
    expect(now()).toBe(0);
    expect(refusedLines().length).toBe(n);
  });

  it('DECK SYNC [0.59.9]: a switch comes in where `at` says when the song lands — never a frame at its start; no `at` (or a bad one) is its start', async () => {
    let asked = 0;
    await activateSong(1, { at: () => { asked++; return 12.5; } });
    expect([E.songId, now(), asked]).toEqual([B, 12.5, 1]);
    await activateSong(0, { at: () => NaN });
    expect([E.songId, now()]).toEqual([A, 0]);
    await activateSong(1);
    expect(now()).toBe(0);
  });

  it('the LIVE computer\'s analysis plays — decoded by a prefetch, and over a library analysis already in memory; without it a STANDBY waits, never analyses (X3)', async () => {
    const fp = (c: string) => ({ sha256: c.repeat(64), size: 1, durationSec: 30 });
    useApp.getState().updateSong(0, { fingerprint: fp('a') });
    useApp.getState().updateSong(1, { fingerprint: fp('b'), source: 'C:\\Music\\dark.wav' });
    const mirrorA = gateAnalysis(30), mirrorB = gateAnalysis(30), own = gateAnalysis(30);
    const asked: string[] = [];
    hooks.analysisFor = async (id) => { asked.push(id); return id === A ? mirrorA : id === B ? mirrorB : null; };
    hooks.mayAnalyse = () => false;
    standby();
    const dB = songDataFor(B);
    dB.buffer = null; dB.analysis = null;
    expect(await loadSongAudio(1, async () => ({ buffer: buffer(30), fingerprint: null, path: 'C:\\Music\\dark.wav' }))).toBe(true);
    expect(dB.analysis).toBe(mirrorB);                             // the prefetch's decode took the LIVE computer's
    songDataFor(A).analysis = own;                                 // this computer's own, restored before BACKUP was on
    await activateSong(0, { mirror: true });
    expect(E.A).toBe(mirrorA);
    expect(asked).toEqual([B, A]);
    hooks.analysisFor = async () => null;
    dB.analysis = null;
    await activateSong(1, { mirror: true });
    expect([E.songId, useApp.getState().activeSong, useApp.getState().ready]).toEqual([A, 1, true]);   // waits, as a song with no audio does
    expect(logEntries().at(-1)!.msg).toBe('BACKUP — "Dark Water" waits for the LIVE computer\'s analysis: a STANDBY never analyses a song itself');
  });
});
