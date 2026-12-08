/**
 * 0.23.1 R1.5 — the round trip the tool text promotes (get_keyframes, then set_keyframes of the same
 * keys) changes nothing. set_keyframes judged "changed" by comparing JSON, and get_keyframes spells
 * out every segment's mode (the lane default included) — so writing the same keys back took an undo
 * step, marked the project unsaved and swapped the lane's keys for copies with modes they only had by
 * default, the last key gaining one too. Now "changed" means plays differently (beats, values and
 * the mode of every segment), and a key that plays as the one it replaces keeps that key's own
 * spelling — none at all included.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { handleMcpRequest } from './mcp';
import { undo, undoDepth } from './notes';
import { useProject } from './projectStore';
import { E, setActiveSong, songDataFor, type KfPoint } from './state';
import { useApp } from '@/store/app';
import { usePrefs } from '@/persist/prefs';
import type { Analysis } from './analysis';

const fakeAnalysis = () => ({ dur: 20, beatDur: 0.5, bpm: 120, beats: [0], downbeats: [0], sections: [], totalBeats: 40 }) as unknown as Analysis;

const call = async (name: string, args: Record<string, unknown> = {}) => {
  const r = (await handleMcpRequest('tools/call', { name, arguments: args })) as { content: { text: string }[]; isError: boolean };
  return { ...r, value: r.isError ? r.content[0].text : JSON.parse(r.content[0].text) };
};

beforeEach(() => {
  useApp.setState({ songs: [], activeSong: 0 });
  usePrefs.setState({ mcpDev: false });
  const i = useApp.getState().addSong({ name: 'Trip', dur: 20, bpm: 120, nEv: 0, source: '' });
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

describe('R1.5: set_keyframes of what get_keyframes gave changes nothing', () => {
  it('the review case: a smooth lane read and written back — no undo step, nothing unsaved, the lane untouched', async () => {
    const lane = wash().keys;
    const refs = [...lane];
    const keys = await readKeys();
    expect(keys).toEqual([[0, 0, 'smooth'], [10, 1, 'smooth'], [20, 0.5]]);
    const depth = undoDepth();
    const r = await call('set_keyframes', { track: 'Wash', keys });
    expect(r.isError).toBe(false);
    expect(undoDepth()).toBe(depth);                                  // round 1: an undo step
    expect(useProject.getState().dirty).toBe(false);                  // … and an unsaved project
    expect(wash().keys).toEqual([[0, 0], [10, 1], [20, 0.5]]);       // … and a mode on every key, the last one's included
    expect(wash().keys).toBe(lane);
    wash().keys.forEach((k, i) => expect(k).toBe(refs[i]));           // the same keys: a selection on them stays
    expect(r.value.unchanged).toBe(true);
  });

  it('the same with replace=true', async () => {
    const lane = wash().keys;
    const depth = undoDepth();
    const r = await call('set_keyframes', { track: 'Wash', keys: await readKeys(), replace: true });
    expect(undoDepth()).toBe(depth);
    expect(wash().keys).toBe(lane);
    expect(r.value.unchanged).toBe(true);
  });

  it('a round trip with one value changed is one undo step, and the keys it did not change keep their own (absent) modes', async () => {
    const keys = (await readKeys()) as [number, number, string?][];
    keys[1] = [10, 0.8, 'smooth'];
    const depth = undoDepth();
    const r = await call('set_keyframes', { track: 'Wash', keys });
    expect(r.value.unchanged).toBeUndefined();
    expect(undoDepth()).toBe(depth + 1);
    expect(useProject.getState().dirty).toBe(true);
    expect(wash().keys).toEqual([[0, 0], [10, 0.8], [20, 0.5]]);
    undo();
    expect(wash().keys).toEqual([[0, 0], [10, 1], [20, 0.5]]);
  });

  it('a mode that plays differently is written, spelled out', async () => {
    await call('set_keyframes', { track: 'Wash', keys: [[10, 1, 'linear']] });
    expect(wash().keys).toEqual([[0, 0], [10, 1, 'linear'], [20, 0.5]]);
    await call('set_keyframes', { track: 'Wash', keys: [[0, 0, 'bend:0.25']] });
    expect(wash().keys[0]).toEqual([0, 0, 'bend:0.250']);
  });

  it('a key stored with its own spelling keeps it when the call sends the same curve spelled canonically', async () => {
    wash().keys = [[0, 0, 'bend:0.5'], [10, 1, 'linear'], [20, 0.5]];
    const lane = wash().keys;
    const keys = await readKeys();
    expect(keys[0]).toEqual([0, 0, 'bend:0.500']);
    const depth = undoDepth();
    const r = await call('set_keyframes', { track: 'Wash', keys });
    expect(undoDepth()).toBe(depth);
    expect(wash().keys).toBe(lane);
    expect((wash().keys[0] as KfPoint)[2]).toBe('bend:0.5');
    expect(r.value.unchanged).toBe(true);
  });
});
