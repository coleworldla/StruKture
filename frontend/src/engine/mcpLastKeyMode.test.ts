/**
 * 0.23.1 — set_keyframes and the LAST key's own mode. get_keyframes shows it (the last key carries one only when it
 * has its own), so MCP can read it — but set_keyframes judged "changed" without it: a call whose only change was the
 * last key's own mode came back unchanged and was thrown away, and a key added after it later played the lane's
 * default where the call had asked for another curve. With replace=true the step that keeps a key's stored spelling
 * looked in the emptied lane, so every mode the lane only had by default was written out as if it were new.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { handleMcpRequest } from './mcp';
import { undo, undoDepth } from './notes';
import { useProject } from './projectStore';
import { sampleKeys } from './parameterEvaluation';
import { E, setActiveSong, songDataFor, type KfPoint } from './state';
import { useApp } from '@/store/app';
import { usePrefs } from '@/persist/prefs';
import type { Analysis } from './analysis';

const fakeAnalysis = () => ({ dur: 20, beatDur: 0.5, bpm: 120, beats: [0], downbeats: [0], sections: [], totalBeats: 40 }) as unknown as Analysis;

const call = async (name: string, args: Record<string, unknown> = {}) => {
  const r = (await handleMcpRequest('tools/call', { name, arguments: args })) as { content: { text: string }[]; isError: boolean };
  return { ...r, value: r.isError ? r.content[0].text : JSON.parse(r.content[0].text) };
};

const setLane = (keys: KfPoint[]) => { E.kfTracks[0].keys = keys; };

beforeEach(() => {
  useApp.setState({ songs: [], activeSong: 0 });
  usePrefs.setState({ mcpDev: false });
  const i = useApp.getState().addSong({ name: 'Last', dur: 20, bpm: 120, nEv: 0, source: '' });
  const song = useApp.getState().songs[i];
  const d = songDataFor(song.id);
  d.analysis = fakeAnalysis();
  d.kfTracks = [{ id: 'kt1', name: 'Wash', addr: '', color: '#fff', smooth: true, keys: [[0, 0], [10, 1], [20, 0.5]] }];
  d.paramGroups = [];
  setActiveSong(song.id);
  useProject.setState({ dirty: false });
});

const wash = () => E.kfTracks[0];
const readKeys = async () => (await call('get_keyframes')).value.find((t: { name: string }) => t.name === 'Wash').keys as unknown[];

describe('set_keyframes writes the last key\'s own mode', () => {
  it('the review case: a call whose only change is the last key\'s mode is written, one undo step', async () => {
    const depth = undoDepth();
    const r = await call('set_keyframes', { track: 'Wash', keys: [[20, 0.5, 'linear']] });
    expect(r.value.unchanged).toBeUndefined();                          // was { unchanged: true }
    expect(wash().keys).toEqual([[0, 0], [10, 1], [20, 0.5, 'linear']]);
    expect(undoDepth()).toBe(depth + 1);
    expect(useProject.getState().dirty).toBe(true);
    expect((await readKeys()).at(-1)).toEqual([20, 0.5, 'linear']);      // what get_keyframes shows is what was written
    // …and a key added after it plays 20–30 the way the call asked, not the lane's smooth default
    await call('set_keyframes', { track: 'Wash', keys: [[30, 0]] });
    expect(sampleKeys(wash().keys, 22.5, wash().smooth)).toBeCloseTo(0.375, 9);   // smooth would be 0.422
    undo();
    undo();
    expect(wash().keys).toEqual([[0, 0], [10, 1], [20, 0.5]]);
  });

  it('a get-then-set round trip is still unchanged when the last key has a mode of its own', async () => {
    setLane([[0, 0], [10, 1, 'bend:0.5'], [20, 0.5, 'stepped']]);
    const lane = wash().keys;
    const keys = await readKeys();
    expect(keys).toEqual([[0, 0, 'smooth'], [10, 1, 'bend:0.500'], [20, 0.5, 'stepped']]);
    const depth = undoDepth();
    for (const replace of [false, true]) {
      const r = await call('set_keyframes', { track: 'Wash', keys, replace });
      expect(r.value.unchanged, `replace ${replace}`).toBe(true);
      expect(wash().keys).toBe(lane);
    }
    expect(undoDepth()).toBe(depth);
    expect(useProject.getState().dirty).toBe(false);
  });

  it('the lane default spelled out on a last key that has none changes nothing — and a different one does', async () => {
    let r = await call('set_keyframes', { track: 'Wash', keys: [[20, 0.5, 'smooth']] });
    expect(r.value.unchanged).toBe(true);
    expect(wash().keys[2]).toEqual([20, 0.5]);
    setLane([[0, 0], [10, 1], [20, 0.5, 'linear']]);
    r = await call('set_keyframes', { track: 'Wash', keys: [[20, 0.5, 'easein']] });
    expect(r.value.unchanged).toBeUndefined();
    expect(wash().keys[2]).toEqual([20, 0.5, 'easein']);
  });

  it('replace=true keeps the spelling the ORIGINAL lane had: only what plays differently is written out', async () => {
    const r = await call('set_keyframes', { track: 'Wash', keys: [[0, 0, 'smooth'], [10, 0.8, 'smooth'], [20, 0.5]], replace: true });
    expect(r.value.unchanged).toBeUndefined();
    expect(wash().keys).toEqual([[0, 0], [10, 0.8], [20, 0.5]]);       // was [[0, 0, 'smooth'], [10, 0.8, 'smooth'], [20, 0.5, 'smooth']]
  });

  it('replace=true still clears the lane: a key the call does not send is gone, and a mode-less key takes the lane default', async () => {
    setLane([[0, 0, 'stepped'], [10, 1, 'linear'], [20, 0.5]]);
    await call('set_keyframes', { track: 'Wash', keys: [[0, 0.2], [20, 0.5]], replace: true });
    expect(wash().keys).toEqual([[0, 0.2, 'smooth'], [20, 0.5]]);
  });
});
