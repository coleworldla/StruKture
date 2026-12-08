import { beforeEach, describe, expect, it } from 'vitest';
import { handleMcpRequest } from './mcp';
import { E, setActiveSong, songDataFor } from './state';
import { undoDepth } from './notes';
import { useProject } from './projectStore';
import { useApp } from '@/store/app';
import { usePrefs } from '@/persist/prefs';
import type { Analysis } from './analysis';

/**
 * 0.41.0 set_keyframes stores a bend only as `bend:` and a plain decimal: what playback would read beyond that (hex,
 * Infinity, blanks, a BOM, an underscore) is refused, never guessed — a feed spells every key in plain decimals, and a
 * stored string that only JavaScript's Number() reads would play differently in Unreal or Python.
 */
const fakeAnalysis = () => ({ dur: 20, beatDur: 0.5, bpm: 120, beats: [0], downbeats: [0], sections: [], totalBeats: 40 }) as unknown as Analysis;
const send = async (mode: string) => (await handleMcpRequest('tools/call', { name: 'set_keyframes', arguments: { track: 'Wash', keys: [[1, 0.5, mode]] } })) as { content: { text: string }[]; isError: boolean };
const ORIGINAL = [[0, 0], [10, 1]];

beforeEach(() => {
  useApp.setState({ songs: [], activeSong: 0 });
  usePrefs.setState({ mcpDev: false, mcpFollow: false });
  const i = useApp.getState().addSong({ name: 'Modes', dur: 20, bpm: 120, nEv: 0, source: '' });
  const song = useApp.getState().songs[i];
  const d = songDataFor(song.id);
  d.analysis = fakeAnalysis();
  d.kfTracks = [{ id: 'kt1', name: 'Wash', addr: '', color: '#fff', smooth: true, keys: ORIGINAL.map((k) => [...k] as [number, number]) }];
  d.paramGroups = [];
  setActiveSong(song.id);
  useProject.setState({ dirty: false });
});

describe('set_keyframes and a malformed bend [0.41.0]', () => {
  it.each(['bend:abc', 'bend:', 'bend:0x1', 'bend: 0.3', 'bend:0.3\n', 'bend:1_0', 'bend:Infinity', 'bend:1e400', 'bend:﻿0.5'])('%j is refused, the lane and the undo history as they were', async (mode) => {
    const depth = undoDepth();
    const r = await send(mode);
    expect(r.isError).toBe(true);
    expect(r.content[0].text).toBe(`malformed bend ${JSON.stringify(mode)} — bend:<τ> takes a plain decimal τ from −1 to 1, such as bend:0.35 or bend:-0.8 (no blank, hex or Infinity)`);
    expect(E.kfTracks[0].keys).toEqual(ORIGINAL);
    expect(undoDepth()).toBe(depth);
    expect(useProject.getState().dirty).toBe(false);
  });

  it.each([['bend:0.35', 'bend:0.350'], ['bend:1.5', 'easeout'], ['bend:-7', 'easein'], ['bend:0', 'linear'], ['bend:0.0004', 'linear'], ['bend:1e-1', 'bend:0.100'], ['bend:+.5', 'bend:0.500']])('%s is taken as %s', async (mode, stored) => {
    const r = await send(mode);
    expect(r.isError).toBe(false);
    expect(E.kfTracks[0].keys.find((k) => k[0] === 1)).toEqual([1, 0.5, stored]);
  });

  it('a mode that is no mode keeps the words it was refused with', async () => {
    const r = await send('wobble');
    expect(r.isError).toBe(true);
    expect(r.content[0].text).toBe('unknown mode "wobble" — linear, smooth, stepped, easein, easeout, bend:<τ> or ease:<s0>,<s1>');
    expect(E.kfTracks[0].keys).toEqual(ORIGINAL);
  });
});
