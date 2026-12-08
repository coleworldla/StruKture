/**
 * 0.23.1 R1.4 — set_keyframes leaves keys outside the song out. It clamped a key before beat 0 or
 * past the song's end onto the boundary beat; with the per-call merge those keys made a silent cut
 * there (two keys nobody sent on the song's last beat) or a misleading leftOut (a third key "dropped"
 * that was never sent on that beat). Now they are left out before the stack cap and reported on
 * their own (outsideSong, with a note), and the tool text says so.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { handleMcpRequest, toolList } from './mcp';
import { undoDepth } from './notes';
import { E, setActiveSong, songDataFor } from './state';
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
  const i = useApp.getState().addSong({ name: 'Ends', dur: 20, bpm: 120, nEv: 0, source: '' });
  const song = useApp.getState().songs[i];
  const d = songDataFor(song.id);
  d.analysis = fakeAnalysis();
  d.kfTracks = [{ id: 'kt1', name: 'Haze', addr: '', color: '#fff', smooth: true, keys: [] }];
  d.paramGroups = [];
  setActiveSong(song.id);
});

const haze = () => E.kfTracks[0];

describe('R1.4: keys outside the song are left out, not clamped onto its ends', () => {
  it('the review case: a 40-beat song, keys at 38, 42 and 46 — only 38 lands, the other two are reported', async () => {
    const r = await call('set_keyframes', { track: 'Haze', keys: [[38, 0, 'linear'], [42, 1], [46, 0.5]] });
    expect(r.isError).toBe(false);
    expect(haze().keys).toEqual([[38, 0, 'linear']]);                // 0.23.0 / round 1: [[38,0],[40,1],[40,0.5]] — a cut nobody sent
    expect(r.value.outsideSong).toBe(2);
    expect(r.value.leftOut).toBeUndefined();
    expect(r.value.note).toMatch(/2 keys outside the song .*left out/);
  });

  it('a key before beat 0 is left out too; a key on the song\'s last beat, or within the 1e-3 grid of it, still lands', async () => {
    const r = await call('set_keyframes', { track: 'Haze', keys: [[-2, 0.5], [0, 0.2, 'linear'], [40.0004, 1], [40.01, 0.3]] });
    expect(haze().keys.map((k) => [k[0], k[1]])).toEqual([[0, 0.2], [40, 1]]);
    expect(r.value.outsideSong).toBe(2);
  });

  it('three keys sent past the end no longer count as a third key on the last beat', async () => {
    const r = await call('set_keyframes', { track: 'Haze', keys: [[36, 0.2, 'linear'], [40, 0.5, 'linear'], [44, 0.9], [48, 0.1]] });
    expect(haze().keys.map((k) => [k[0], k[1]])).toEqual([[36, 0.2], [40, 0.5]]);
    expect(r.value).toMatchObject({ outsideSong: 2 });
    expect(r.value.leftOut).toBeUndefined();
  });

  it('a call whose keys all fall outside the song changes nothing: no undo step, the count reported', async () => {
    haze().keys = [[4, 0.3, 'linear'], [8, 0.6]];
    const depth = undoDepth();
    const r = await call('set_keyframes', { track: 'Haze', keys: [[50, 1], [-1, 0]] });
    expect(undoDepth()).toBe(depth);
    expect(haze().keys).toEqual([[4, 0.3, 'linear'], [8, 0.6]]);
    expect(r.value).toMatchObject({ outsideSong: 2, unchanged: true });
  });

  it('the tool text says keys outside the song are left out', () => {
    const d = toolList().find((t) => t.name === 'set_keyframes')!.description;
    expect(d).toMatch(/outsideSong/);
    expect(d).not.toMatch(/snap to 1e-3 inside the song/);
  });
});
