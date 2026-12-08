/**
 * 0.23.1 A1 (MCP) — set_keyframes merges the keys of ONE call against the lane's existing keys
 * only: keys sent together closer than 0.05 beat no longer erase each other (a 1/32-beat pattern
 * collapsed to its last key in 0.23.0, a cut could not be written at all), a beat keeps at most two
 * keys (a cut), and the call is one undo step.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { handleMcpRequest, toolList } from './mcp';
import { undo, undoDepth } from './notes';
import { sampleKeys } from './parameterEvaluation';
import { E, setActiveSong, songDataFor } from './state';
import { useApp } from '@/store/app';
import { usePrefs } from '@/persist/prefs';
import type { Analysis } from './analysis';

function fakeAnalysis(): Analysis {
  const n = 600;
  const flat = new Float32Array(n).fill(0.5);
  const C = { full: flat, low: flat, bass: flat, mid: flat, high: flat, pitch: flat, energy: flat, brightness: flat, vocal: flat, density: flat };
  return { dur: 20, sr: 44100, C, pitchData: new Float32Array(0), wpk: new Float32Array(0), flux: new Float32Array(n), bpm: 120, beatDur: 0.5, beats: [0], downbeats: [0], events: { KICK: [], SNARE: [], HAT: [] }, allEvents: [], sections: [], bassNotes: [], totalBeats: 40 } as unknown as Analysis;
}

const call = async (name: string, args: Record<string, unknown> = {}) => {
  const r = (await handleMcpRequest('tools/call', { name, arguments: args })) as { content: { text: string }[]; isError: boolean };
  return { ...r, value: r.isError ? r.content[0].text : JSON.parse(r.content[0].text) };
};

beforeEach(() => {
  useApp.setState({ songs: [], activeSong: 0 });
  usePrefs.setState({ mcpDev: false });
  const i = useApp.getState().addSong({ name: 'Strobe Test', dur: 20, bpm: 120, nEv: 0, source: '' });
  const song = useApp.getState().songs[i];
  const d = songDataFor(song.id);
  d.analysis = fakeAnalysis();
  d.kfTracks = [{ id: 'kt1', name: 'Beam', addr: '', color: '#fff', smooth: true, keys: [[0, 0, 'linear'], [10, 1, 'stepped'], [20, 0.5]] }];
  d.paramGroups = [];
  setActiveSong(song.id);
});

const beam = () => E.kfTracks[0];

describe('A1 (MCP): set_keyframes keeps every key of one call', () => {
  it('a 1/32-beat pattern sent in one call lands whole, one undo step', async () => {
    const pattern = Array.from({ length: 8 }, (_, i) => [24 + i / 32, i % 2, 'stepped']);
    const depth = undoDepth();
    const r = await call('set_keyframes', { track: 'Beam', keys: pattern });
    expect(r.isError).toBe(false);
    expect(undoDepth()).toBe(depth + 1);
    const got = beam().keys.filter((k) => k[0] >= 24);
    expect(got.map((k) => k[0])).toEqual([24, 24.031, 24.063, 24.094, 24.125, 24.156, 24.188, 24.219]);
    expect(got.map((k) => k[1])).toEqual([0, 1, 0, 1, 0, 1, 0, 1]);
    expect(beam().keys.slice(0, 3).map((k) => k[0])).toEqual([0, 10, 20]);     // the lane's other keys are untouched
    undo();
    expect(beam().keys.map((k) => k[0])).toEqual([0, 10, 20]);
  });

  it('a cut — two keys on one beat — is written as a cut, in the order sent', async () => {
    await call('set_keyframes', { track: 'Beam', keys: [[30, 0.2, 'linear'], [30, 0.9, 'linear'], [34, 0.4]] });
    const got = beam().keys.filter((k) => k[0] >= 30);
    expect(got.map((k) => [k[0], k[1]])).toEqual([[30, 0.2], [30, 0.9], [34, 0.4]]);
    expect(sampleKeys(beam().keys, 30.001, beam().smooth)).toBeCloseTo(0.9, 2);
  });

  it('a hold then a cut a thousandth of a beat later stays a hold then a cut', async () => {
    await call('set_keyframes', { track: 'Beam', keys: [[30, 0, 'linear'], [30.001, 1, 'linear'], [34, 1]], replace: true });
    expect(beam().keys.map((k) => [k[0], k[1]])).toEqual([[30, 0], [30.001, 1], [34, 1]]);
  });

  it('more than two keys on one beat keep the first and the last', async () => {
    await call('set_keyframes', { track: 'Beam', keys: [[30, 0.1, 'linear'], [30, 0.5, 'linear'], [30, 0.9, 'linear'], [34, 0.4]], replace: true });
    expect(beam().keys.map((k) => [k[0], k[1]])).toEqual([[30, 0.1], [30, 0.9], [34, 0.4]]);
  });

  it('nearby keys outside the sent span stay, and omitted modes use the original segment', async () => {
    await call('set_keyframes', { track: 'Beam', keys: [[10.02, 0.6], [10.04, 0.7]] });
    expect(beam().keys.map((k) => [k[0], k[1], k[2]])).toEqual([[0, 0, 'linear'], [10, 1, 'stepped'], [10.02, 0.6, 'stepped'], [10.04, 0.7, 'stepped'], [20, 0.5, undefined]]);
  });

  it('a mode-less key inside a segment takes that segment\'s mode — the lane as the call leaves it, whatever order the keys come in', async () => {
    await call('set_keyframes', { track: 'Beam', keys: [[26, 0.5], [24, 0, 'linear'], [28, 1, 'linear']], replace: true });
    expect(beam().keys.map((k) => k[2])).toEqual(['linear', 'linear', 'linear']);
  });

  it('a write that changes nothing takes no undo step', async () => {
    const depth = undoDepth();
    const r = await call('set_keyframes', { track: 'Beam', keys: [[0, 0, 'linear']] });
    expect(r.isError).toBe(false);
    expect(undoDepth()).toBe(depth);
    expect(beam().keys.map((k) => k[0])).toEqual([0, 10, 20]);
  });

  it('the description no longer says the merge takes keys of the same call', () => {
    const d = toolList().find((t) => t.name === 'set_keyframes')!.description;
    expect(d).not.toMatch(/a key replaces any key within 0\.05 beat\)/);
    expect(d).toMatch(/cut/);
  });
});
