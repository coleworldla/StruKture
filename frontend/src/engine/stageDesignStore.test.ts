/** STAGE DESIGN › BAKE and LIVE: which bake plays, what it puts into the DMX frames, and what is taken from Stage Design. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { bakeFiles, type BakeRow } from '@/test/stageDesignBakes';
import { setFileStore } from '@/persist/fs';
import { MemoryFileStore } from '@/persist/fsMemory';
import { setStageDesignPlay } from '@/persist/prefs';
import { defaultSettings, useSettings } from '@/settings/settings';
import { useApp } from '@/store/app';
import * as artnet from './artnet';
import { artnetStatusLine } from './artnet';
import { useFillers } from './fillers';
import { panic } from './perform';
import { collectDmx, collectOutputs, setMappings, type Mapping } from './routing';
import { E, setActiveSong } from './state';
import { askStageDesign, readStageInfo, refreshBakes, songsWithoutBake, stageHttp, useStageDesign } from './stageDesignStore';

const DIR = '/Users/test/Documents/StruKture/Stage Design';
let disk: MemoryFileStore;
const put = async (id: string, rows: BakeRow[], more: Record<string, unknown> = {}) => {
  const { manifest, packed } = await bakeFiles({ id }, rows, more);
  await disk.writeBinary(`${DIR}/${id}.bin`, packed);
  await disk.writeText(`${DIR}/${id}.json`, JSON.stringify(manifest));
};
const song = (id: string) => useApp.getState().addSong({ id, name: id, dur: 20, bpm: 120, nEv: 0, source: `${id}.wav` });
const frames = (t: number, blackout = false) => collectOutputs(t, 0, { natOsc: false, blackout }).dmx;
const levels = (t: number, blackout = false) => frames(t, blackout).map((f) => [f.universe, f.data[0] ?? 0]);
const universes = (n: number) => useSettings.getState().update('dmxUniverses', n);

beforeEach(async () => {
  setFileStore(disk = new MemoryFileStore());
  useSettings.getState().replace(defaultSettings());
  setMappings([]);
  useApp.setState({ songs: [], activeSong: 0 });
  useFillers.setState({ running: null });
  useStageDesign.setState({ link: 'unknown', info: null, bakes: [], scanned: false, problem: '', ready: [] });
  setStageDesignPlay(false);
  await refreshBakes();
  song('one'); song('two'); song('three');
  useApp.setState({ activeSong: 0 });
  setActiveSong('one');
});

describe('PLAY BAKE', () => {
  it('sends the bake of the song that plays, and nothing at all while it is off', async () => {
    await put('one', [[0, { 1: [10] }], [2, { 1: [20], 2: [30] }]]);
    await refreshBakes();
    expect(frames(1)).toEqual([]);
    setStageDesignPlay(true); await refreshBakes();
    universes(2);
    expect(levels(1)).toEqual([[1, 10], [2, 0]]);
    expect(levels(5)).toEqual([[1, 20], [2, 30]]);
    expect(collectDmx(5, false)[0].data).toHaveLength(512);
    universes(1);
    expect(levels(5)).toEqual([[1, 20]]);                     // Settings › Universes says how many go out
    setStageDesignPlay(false);
    expect(frames(5)).toEqual([]);
  });

  it('goes dark under BLACKOUT, and stays out of an OSC-only send', async () => {
    await put('one', [[0, { 1: [10] }]]);
    setStageDesignPlay(true); await refreshBakes();
    expect(levels(1, true)).toEqual([[1, 0]]);
    expect(collectOutputs(1, 0, { natOsc: false, blackout: false, oscOnly: true }).dmx).toEqual([]);
  });

  it('shares a universe with the DMX routes: the higher level counts, and the bake itself is not changed', async () => {
    const n = 300, C = Object.fromEntries(['full', 'low', 'bass', 'mid', 'high', 'pitch', 'energy', 'brightness', 'vocal', 'density'].map((k) => [k, new Float32Array(n).fill(0.5)]));
    E.A = { dur: 10, C, bpm: 120, beatDur: 0.5, beats: [0], downbeats: [0], events: { KICK: [], SNARE: [], HAT: [] }, allEvents: [], sections: [], bassNotes: [], totalBeats: 20, flux: new Float32Array(n) } as unknown as typeof E.A;
    const route = (id: string, ch: number): Mapping => ({ id, src: 'AN·MID', curve: 'mid', color: '#fff', target: 'x', addr: `Art-Net U1 · Ch ${ch}`, kind: 'DMX', on: true, addrAuto: false }) as Mapping;
    setMappings([route('a', 1), route('b', 2)]);
    const [low] = frames(1);
    await put('one', [[0, { 1: [5, 250, 9] }]]);
    setStageDesignPlay(true); await refreshBakes();
    for (let i = 0; i < 2; i++) expect(frames(1)[0].data.slice(0, 3)).toEqual([Math.max(5, low.data[0]), 250, 9]);
    expect(low.data[0]).toBeGreaterThan(5);
  });

  it('has the next song ready, lets go of the others, and is silent for a song without a bake and under a filler', async () => {
    for (const [id, v] of [['one', 1], ['two', 2]] as const) await put(id, [[0, { 1: [v] }]]);
    setStageDesignPlay(true); await refreshBakes();
    expect(useStageDesign.getState().ready).toEqual(['one', 'two']);
    useApp.setState({ activeSong: 1 }); setActiveSong('two');
    expect(levels(0)).toEqual([[1, 2]]);                      // at once, before anything is read again
    await refreshBakes();
    expect(useStageDesign.getState().ready).toEqual(['two']);
    useFillers.setState({ running: 'two' });
    expect(frames(0)).toEqual([]);
    useFillers.setState({ running: null });
    useApp.setState({ activeSong: 2 }); setActiveSong('three'); await refreshBakes();
    expect(frames(0)).toEqual([]);
    expect(songsWithoutBake(useApp.getState().songs, useStageDesign.getState().bakes).map((s) => s.id)).toEqual(['three']);
  });

  it('plays the old bake on until a new one is there whole, and says why one cannot be played', async () => {
    await put('one', [[0, { 1: [10] }]]);
    setStageDesignPlay(true); await refreshBakes();
    const fresh = await bakeFiles({ id: 'one' }, [[0, { 1: [99] }]], { made: '2026-12-28T00:00:00Z' });
    await disk.writeBinary(`${DIR}/one.bin`, fresh.packed);   // the DMX lands before the word of it
    await refreshBakes();
    expect(levels(0)).toEqual([[1, 10]]);
    await new Promise((r) => setTimeout(r, 5));               // a file is known as new by its time and size: not in the same millisecond
    await disk.writeText(`${DIR}/one.json`, JSON.stringify(fresh.manifest)); await refreshBakes();
    expect(levels(0)).toEqual([[1, 99]]);
    await disk.writeBinary(`${DIR}/one.bin`, fresh.packed.slice(0, 40));
    await disk.writeText(`${DIR}/one.json`, JSON.stringify({ ...fresh.manifest, version: '1.0.1', sha256: 'b'.repeat(64) })); await refreshBakes();
    expect(useStageDesign.getState().problem).toContain('bake it again');
    expect(levels(0)).toEqual([[1, 99]]);
  });

  it.each([
    ['a song without a bake', async () => { useApp.setState({ activeSong: 2 }); setActiveSong('three'); await refreshBakes(); }],
    ['a filler', async () => { useFillers.setState({ running: 'one' }); }],
    ['PLAY BAKE switched off', async () => { setStageDesignPlay(false); await refreshBakes(); }],
  ] as const)('what a bake left lit goes dark under BLACKOUT and PANIC after it: %s', async (_, leave) => {
    await put('one', [[0, { 1: [200] }]]);
    setStageDesignPlay(true); await refreshBakes();
    const sent = vi.spyOn(artnet, 'sendDmxFrames').mockReturnValue(true);
    try {
      expect(levels(1)).toEqual([[1, 200]]);
      await leave();
      expect(frames(1)).toEqual([]);                          // nothing of its own to send: the lamps keep what they have
      expect(levels(1, true)).toEqual([[1, 0]]);
      panic();
      expect(sent.mock.calls.map(([f]) => f.map((u) => [u.universe, u.data[0] ?? 0]))).toEqual([[[1, 0]]]);
      sent.mockClear();
      expect(frames(1, true)).toEqual([]); panic();           // dark now: from here the universes are left to others
      expect(sent).not.toHaveBeenCalled();
    } finally { sent.mockRestore(); }
  });

  it('BLACKOUT leaves the universes to another sender once what the bake left lit is dark', async () => {
    await put('one', [[0, { 1: [200] }]]);
    setStageDesignPlay(true); await refreshBakes();
    expect(levels(1)).toEqual([[1, 200]]);
    setStageDesignPlay(false); await refreshBakes();
    let dark = 0;
    while (frames(1, true).length && dark < 1000) dark++;
    expect(dark).toBeGreaterThan(5);                          // more than one: a frame can get lost on the way
    expect(dark).toBeLessThan(200);
  });

  it('is said in Settings with the routes', async () => {
    const said = () => artnetStatusLine(useSettings.getState().set).text;
    expect(said()).toContain('no DMX routes');
    await put('one', [[0, { 1: [1], 3: [1] }]]);
    setStageDesignPlay(true); await refreshBakes();
    expect(said()).toContain('the STAGE DESIGN bake');
    expect(said()).toContain('U3 are not sent — raise Universes to 3');
  });
});

describe('LIVE', () => {
  const answer = { app: 'EZY Stage Design', version: '1.0', linked: true, sending: true, project: { name: 'Rig' }, song: 'one', groups: [{ name: ' Heads ', fixtures: 8, looks: [{ number: 2, name: 'Sweep' }, { number: 0, name: 'x' }],
    parameters: [{ name: ' Gobo 1 ', group: 'Gobo', marks: [[0.25, 'Stars'], [2, 'x'], ['a', 'x'], [0.5, '']], span: null }, { name: 'Pan', group: 'Position', span: [-270, 270, '°'] }, { name: 'Pan' }, { name: 'a › b' }, 5] }, { name: '' }, 5] };

  it('takes only what is right of an answer', () => {
    expect(readStageInfo(answer)).toEqual({ version: '1.0', linked: true, sending: true, project: 'Rig', song: 'one', groups: [{ name: 'Heads', fixtures: 8, looks: [{ number: 2, name: 'Sweep' }],
      parameters: [{ name: 'Gobo 1', group: 'Gobo', marks: [[0.25, 'Stars']], span: null }, { name: 'Pan', group: 'Position', marks: [], span: [-270, 270, '°'] }] }] });
    expect(readStageInfo({ ...answer, app: 'Other' })).toBeNull();
    expect(readStageInfo({ app: 'EZY Stage Design' })).toMatchObject({ linked: false, project: null, groups: [] });
  });

  it('asks on this computer only, at the port the app left, and finds it again on another', async () => {
    const http = vi.fn(async ({ url }: { url: string }) => (url.startsWith(up) ? { ok: true, status: 200, body: JSON.stringify(answer) } : { ok: false, status: 0, body: '' }));
    let up = 'http://127.0.0.1:8775';
    const leave = (url: string) => disk.writeText(`${DIR}/link.json`, JSON.stringify({ format: 'stage-design.link.1', url }));
    stageHttp.setOverride(http);
    try {
      await askStageDesign();
      expect(http).not.toHaveBeenCalled();                    // it was never here
      expect(useStageDesign.getState().link).toBe('closed');
      for (const far of ['http://10.0.0.5:80', 'http://127.0.0.1:80/x', 'https://127.0.0.1:80', 'http://127.0.0.1:80@evil.test']) { await leave(far); await askStageDesign(); }
      expect(http).not.toHaveBeenCalled();
      await leave(up); await askStageDesign();
      expect(useStageDesign.getState()).toMatchObject({ link: 'open', info: { project: 'Rig' } });
      up = 'http://127.0.0.1:9000'; await leave(up); await askStageDesign();
      expect(useStageDesign.getState().link).toBe('open');
      expect(http.mock.calls.every(([r]) => (r as { method?: string }).method === 'GET')).toBe(true);
    } finally { stageHttp.setOverride(null); }
  });
});
