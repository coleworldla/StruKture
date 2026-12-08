import { beforeEach, describe, expect, it } from 'vitest';
import { handleMcpRequest } from './mcp';
import { undo, undoDepth } from './notes';
import { E, setActiveSong, songDataFor, type KfPoint } from './state';
import { useApp } from '@/store/app';
import { usePrefs } from '@/persist/prefs';
import type { Analysis } from './analysis';

const call = async (name: string, args: Record<string, unknown> = {}) => {
  const r = await handleMcpRequest('tools/call', { name, arguments: args }) as { content: { text: string }[]; isError: boolean };
  expect(r.isError, r.content[0].text).toBe(false);
  return JSON.parse(r.content[0].text);
};
beforeEach(() => {
  useApp.setState({ songs: [], activeSong: 0 }); usePrefs.setState({ mcpDev: false });
  const i = useApp.getState().addSong({ name: 'Exact', dur: 30, bpm: 120, nEv: 0, source: '' });
  const song = useApp.getState().songs[i], d = songDataFor(song.id);
  d.analysis = { dur: 30, beatDur: 0.5, bpm: 120, beats: [0], downbeats: [0], sections: [], totalBeats: 60 } as unknown as Analysis;
  d.kfTracks = [{ id: 'lane', name: 'Lane', addr: '', color: '#fff', smooth: false,
    keys: [[0, 0, 'linear'], [16, 0.2, 'stepped'], [16.001, 0.9, 'linear'], [20, 0.5]] }];
  d.paramGroups = []; setActiveSong(song.id);
});
const write = (keys: unknown[], replace = false) => call('set_keyframes', { track: 'Lane', keys, replace });
const lane = () => E.kfTracks[0];

describe('MCP exact span writes', () => {
  it('inserts one key near a cut without erasing the cut, one undo step', async () => {
    const before = lane().keys.slice(), depth = undoDepth();
    const result = await write([[16.03, 0.7]]);
    expect(result).toMatchObject({ span: [16.03, 16.03], replaced: 0, written: 1 });
    expect(lane().keys.slice(0, 3)).toEqual(before.slice(0, 3));
    before.forEach(k => expect(lane().keys).toContain(k));
    expect(undoDepth()).toBe(depth + 1); undo(); expect(lane().keys).toEqual(before);
  });
  it('replaces every existing key within the sent span, including its ends', async () => {
    const before = lane().keys.slice();
    const result = await write([[16, 0.4, 'ease:1.23456789012345,0.5'], [20, 0.8]]);
    expect(result).toMatchObject({ span: [16, 20], replaced: 3, written: 2 });
    expect(lane().keys.map(k => k[0])).toEqual([0, 16, 20]);
    expect(lane().keys[0]).toBe(before[0]);
    const read = await call('get_keyframes');
    expect(read[0].keys[1][2]).toBe('ease:1.23456789012345,0.5');
  });
  it('keeps the outside half of a straddling cut by reference', async () => {
    lane().keys = [[0, 0], [15.999, 0.2, 'linear'], [16.001, 0.9], [20, 0.5]];
    const outer = lane().keys[1];
    await write([[16, 0.7], [18, 0.3]]);
    expect(lane().keys[1]).toBe(outer);
    expect(lane().keys.map(k => k[0])).toEqual([0, 15.999, 16, 18, 20]);
  });
  it('rank-matches the two sides of a same-beat cut when modes are omitted', async () => {
    lane().keys = [[0, 0], [10, 0.2, 'easein'], [10, 0.8, 'easeout'], [20, 1]];
    await write([[10, 0.3], [10, 0.7]]);
    expect(lane().keys.slice(1, 3).map(k => k[2])).toEqual(['easein', 'easeout']);
  });
  it('gets an omitted mode from the original containing segment even when its start was replaced', async () => {
    lane().keys = [[0, 0, 'linear'], [8, 1, 'stepped'], [16, 0.5]];
    await write([[5, 0.2], [12, 0.4]]);
    expect(lane().keys.find(k => k[0] === 12)?.[2]).toBe('stepped');
  });
  it('replace clears old interpolation before deriving omitted modes', async () => {
    lane().keys = [[0, 0, 'linear'], [10, 1, 'stepped'], [20, 0.5]];
    await write([[5, 0], [15, 0.5], [25, 1]], true);
    expect(lane().keys.map(k => k[2])).toEqual(['linear', 'linear', undefined]);
  });
  it('clamps out-of-box ease slopes and preserves a full-digit round trip without an undo', async () => {
    await write([[0, 0, 'ease:7,-2'], [4, 0.5, 'ease:1.23456789012345,2.98765432109876'], [8, 1]], true);
    expect(lane().keys[0][2]).toBe('ease:3,0');
    const read = await call('get_keyframes'), depth = undoDepth(), before = lane().keys;
    expect((await write(read[0].keys as KfPoint[])).unchanged).toBe(true);
    expect(lane().keys).toBe(before); expect(undoDepth()).toBe(depth);
  });
});
