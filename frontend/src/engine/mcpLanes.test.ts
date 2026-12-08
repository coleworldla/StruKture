/**
 * The lanes feed over MCP [0.41.0]: get_lanes_feed (the bridge's body, polled with v), get_moods (the stack and which
 * lane each mood reshapes) and lane_values (every lane at one time) — reads that change nothing and move nothing.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { handleMcpRequest, resetFollowReads } from './mcp';
import { E, setActiveSong, songDataFor } from './state';
import { bumpKeyframes, trackValueAt } from './keyframes';
import { now, seekTo } from './clock';
import { activateSong } from './songs';
import { endSongSwitch, noteSongSwitch } from './transportReading';
import { setMoodWeight, useMoods, type Mood } from './moods';
import { setMappings } from './routing';
import { useApp } from '@/store/app';
import { usePrefs } from '@/persist/prefs';
import { clearLog, logEntries } from '@/log/log';
import { hasPanel } from '@/dock/tree';
import type { Analysis } from './analysis';
import type { KfPoint } from './state';

function fakeAnalysis(dur = 20): Analysis {
  const n = dur * 30;
  const flat = new Float32Array(n).fill(0.5);
  return { dur, sr: 44100, C: { full: flat, low: flat, bass: flat, mid: flat, high: flat, pitch: flat, energy: flat, brightness: flat, vocal: flat, density: flat }, pitchData: new Float32Array(0), wpk: new Float32Array(0), flux: new Float32Array(n), bpm: 120, beatDur: 0.5, beats: [0], downbeats: [0], events: { KICK: [], SNARE: [], HAT: [] }, allEvents: [], sections: [], bassNotes: [], totalBeats: 40 } as unknown as Analysis;
}
const call = async (name: string, args: Record<string, unknown> = {}) => {
  const r = (await handleMcpRequest('tools/call', { name, arguments: args })) as { content: { text: string }[]; isError: boolean };
  return { isError: r.isError, value: r.isError ? r.content[0].text : JSON.parse(r.content[0].text) };
};
const isOpen = (key: Parameters<typeof hasPanel>[1]) => { const d = useApp.getState().dock; return !!d.floats[key] || hasPanel(d.layout, key); };
const mood = (o: Partial<Mood> = {}): Mood => ({ id: 'moodA', name: 'Chaos', color: '#ff8a3d', weight: 0.5, mods: {}, ...o });

let A = '', B = '';
beforeEach(() => {
  resetFollowReads();
  useApp.setState({ songs: [], activeSong: 0 });
  useApp.getState().choosePreset('STUDIO');
  usePrefs.setState({ mcpFollow: false, mcpDev: false });
  useMoods.setState({ moods: [] });
  setMappings([]);
  const i = useApp.getState().addSong({ name: 'Glow', dur: 20, bpm: 120, nEv: 0, source: 'C:\\Music\\glow.wav' });
  const j = useApp.getState().addSong({ name: 'Dark Water', dur: 20, bpm: 120, nEv: 0, source: 'C:\\Music\\dark.wav' }, { activate: false });
  A = useApp.getState().songs[i].id; B = useApp.getState().songs[j].id;
  const a = songDataFor(A);
  a.analysis = fakeAnalysis();
  a.kfTracks = [{ id: 'kt1', name: 'Beam', addr: '', color: '#fff', smooth: true, keys: [[0, 0], [8, 1, 'bend:0.12349999']] }, { id: 'kt2', name: 'Wash', addr: '', color: '#fff', smooth: true, keys: [] }];
  a.paramGroups = [{ id: 'pg1', label: 'Wash', kind: 'float', linkKeyEdits: false, components: [{ id: 'pc1', label: 'Value', scalarTrackId: 'kt2', units: '', authoredRange: [0, 1], constantValue: 0.3 }] }];
  const b = songDataFor(B);
  b.analysis = fakeAnalysis();
  b.tempoMap = [{ start: 0, bpm: 150 }];
  b.kfTracks = [{ id: 'kb1', name: 'Strobe', addr: '', color: '#fff', smooth: false, keys: [[0, 1], [4, 0]] }];
  b.paramGroups = [];
  setActiveSong(A);
  seekTo(0);
});

describe('get_lanes_feed [0.41.0]', () => {
  it('gives the active song\'s raw feed; v round-trips to unchanged; a key edit makes a new version', async () => {
    const f = (await call('get_lanes_feed')).value;
    expect(f).toMatchObject({ schema: 'strukture.lanes.1', kind: 'raw', song: { id: A, name: 'Glow' } });
    expect(f.lanes.map((l: { id: string }) => l.id)).toEqual(['kt1', 'kt2']);
    expect(f.lanes[0].keys).toEqual([[0, 0, 'smooth'], [8, 1, 'bend:0.12349999']]);
    expect(f.lanes[1]).toMatchObject({ keys: [], constant: 0.3, group: { id: 'pg1', componentId: 'pc1', componentIndex: 0 } });
    expect((await call('get_lanes_feed', { v: f.version })).value).toEqual({ version: f.version, keysVersion: f.keysVersion, moodsVersion: f.moodsVersion, unchanged: true });
    expect((await call('set_keyframes', { track: 'Beam', keys: [[4, 0.5]] })).isError).toBe(false);
    const g = (await call('get_lanes_feed', { v: f.version })).value;
    expect(g.unchanged).toBeUndefined();
    expect(g.version).not.toBe(f.version);
    expect(g.keysVersion).not.toBe(f.keysVersion);
  });

  it('with no song it answers the song get_transport names, never the set list\'s pick the engine has not taken (W11)', async () => {
    // a set-list click on a song whose audio is missing: the set list highlights Dark Water, the engine plays on with Glow
    useApp.getState().updateSong(1, { missing: true });
    await activateSong(1);
    expect(useApp.getState().activeSong).toBe(1);
    expect(E.songId).toBe(A);
    const t = (await call('get_transport')).value;
    expect(t).toMatchObject({ song: A, loading: false });
    expect((await call('get_lanes_feed')).value.song).toMatchObject({ id: A, name: 'Glow' });
    // while a song is switched in, the incoming one — get_transport says loading, so a reader holds
    noteSongSwitch(B);
    try {
      expect((await call('get_transport')).value).toMatchObject({ song: B, loading: true });
      expect((await call('get_lanes_feed')).value.song).toMatchObject({ id: B });
    } finally {
      endSongSwitch(B);
    }
    expect((await call('get_lanes_feed', { song: 'dark water' })).value.song).toMatchObject({ id: B });   // a named song is that song
  });

  it('reads another song by name on its saved tempo map', async () => {
    const f = (await call('get_lanes_feed', { song: 'dark water' })).value;
    expect(f.song).toMatchObject({ id: B, beatDur: 60 / 150, bpmExact: 150, beatDurAt0: 60 / 150, detectedBeatDur: 0.5, tempoMap: [{ start: 0, bpm: 150 }] });
    expect(f.lanes[0]).toMatchObject({ id: 'kb1', smooth: false, keys: [[0, 1, 'linear'], [4, 0, 'linear']] });
  });

  it('only some lanes, by id or stored name without case — groups stay whole; an unknown lane is refused', async () => {
    const f = (await call('get_lanes_feed', { lanes: ['WASH'] })).value;
    expect(f.filtered).toBe(true);
    expect(f.lanes.map((l: { id: string }) => l.id)).toEqual(['kt2']);
    expect(f.groups).toHaveLength(1);
    expect((await call('get_lanes_feed', { lanes: ['kt1', 'beam'] })).value.lanes).toHaveLength(1);
    expect((await call('get_lanes_feed', { lanes: ['Nope'] })).value).toBe('no lane "Nope" in "Glow" — get_keyframes lists its lanes');
  });

  it('the raw body by default (the keys and the moods side by side), the baked body with baked: true, never the keys body; arguments are checked', async () => {
    useMoods.setState({ moods: [mood({ mods: { 'name:beam': { gain: 0.5, offset: 0, invert: false } } })] });
    for (const args of [{}, { baked: false }]) {
      const raw = (await call('get_lanes_feed', args)).value;
      expect(raw).toMatchObject({ kind: 'raw', moods: [{ id: 'moodA', mods: { 'name:beam': { gain: 0.5 } } }] });
      expect(raw.version).toMatch(/^r/);
      expect(raw.moodsVersion).toMatch(/^m/);
      expect(raw.lanes.every((l: { keysMoodBaked: unknown }) => l.keysMoodBaked === null)).toBe(true);
    }
    const baked = (await call('get_lanes_feed', { baked: true })).value;
    expect(baked).toMatchObject({ kind: 'baked', keysVersion: (await call('get_lanes_feed')).value.keysVersion });
    expect(baked.version).toMatch(/^v/);
    expect(baked.lanes[0].keysMoodBaked).not.toBeNull();
    // what the tool says it answers
    const { toolList } = await import('./mcp');
    const tool = toolList().find((t) => t.name === 'get_lanes_feed')!;
    expect(tool.description).toContain('It answers the raw body (kind raw, version r…)');
    expect(tool.description).toContain('never that body itself (kind keys, version k…)');
    expect(tool.description).toContain('baked: true answers the baked body (kind baked, version v…)');
    expect(tool.description).not.toMatch(/safe to poll twice a second \(keep the same baked choice\)/);
    expect((await call('get_lanes_feed', { nope: 1 })).value).toBe('unknown argument: nope');
    expect((await call('get_lanes_feed', { v: 3 })).value).toBe('v must be a string');
    expect((await call('get_lanes_feed', { lanes: 'kt1' })).value).toBe('lanes must be a list of lane ids or names');
    expect((await call('get_lanes_feed', { baked: 'no' })).value).toBe('baked must be true or false');
    expect((await call('get_lanes_feed', { song: 'Nothing' })).value).toBe('no song matches "Nothing"');
  });

  it('refuses a feed too big for one answer, and says how to ask for less', async () => {
    E.kfTracks[0].keys = Array.from({ length: 200000 }, (_v, i) => [i * 0.001, (i % 1000) / 1000, 'smooth'] as KfPoint);
    bumpKeyframes();
    const r = await call('get_lanes_feed');
    expect(r.isError).toBe(true);
    expect(r.value).toMatch(/^the feed of “Glow” is \d+\.\d MB — too big for one MCP answer: ask for some lanes \(lanes: \[ids\]\); the UNREAL BRIDGE carries it whole$/);
    expect((await call('get_lanes_feed', { lanes: ['kt2'] })).isError).toBe(false);
    const b = await call('get_lanes_feed', { baked: true });
    expect(b.isError).toBe(true);
    expect(b.value).toMatch(/^the feed of “Glow” is \d+\.\d MB — too big for one MCP answer: ask for some lanes \(lanes: \[ids\]\) or leave the mood-baked keys out \(no baked: true\); the UNREAL BRIDGE carries it whole$/);
  });

  it('a poll after every move of a mood fader stays quick: 64 lanes × 500 keys under a mood that clamps', async () => {
    songDataFor(A).kfTracks = Array.from({ length: 64 }, (_v, n) => ({ id: `k${n}`, name: `Lane ${n}`, addr: '', color: '#fff', smooth: true, keys: Array.from({ length: 500 }, (_w, i) => [i, (i + n) % 2] as KfPoint) }));
    songDataFor(A).paramGroups = [];
    setActiveSong(null); setActiveSong(A);
    useMoods.setState({ moods: [mood({ weight: 0.6, mods: Object.fromEntries(Array.from({ length: 64 }, (_v, n) => [`name:lane ${n}`, { gain: 1.6, offset: -0.2, invert: false }])) })] });
    // (the baked body of this show resamples every clamped segment: about 0.2 s a poll here, 0.7 s on a slower computer)
    let v = '';
    for (let k = 0; k < 4; k++) {
      setMoodWeight('moodA', 0.5 + k * 0.1);                              // each move: a new moods version, a new body to build
      const t0 = performance.now();
      const f = (await call('get_lanes_feed', v ? { v } : {})).value;
      const ms = performance.now() - t0;
      expect(f.kind).toBe('raw');
      expect(f.unchanged).toBeUndefined();
      expect(f.lanes.every((l: { keysMoodBaked: unknown }) => l.keysMoodBaked === null)).toBe(true);
      expect(ms).toBeLessThan(100);
      v = f.version;
    }
  });
});

describe('get_moods [0.41.0]', () => {
  it('the stack in order, which moods reshape which lane (a row that changes nothing does not count), and every row with all', async () => {
    useMoods.setState({ moods: [
      mood({ id: 'm1', name: 'Chaos', weight: 0.3, mods: { 'name:beam': { gain: 1.6, offset: -0.2, invert: false }, 'name:wash': { gain: 1, offset: 0, invert: false }, 'name:other': { gain: 2, offset: 0, invert: false } } }),
      mood({ id: 'm2', name: 'Calm', weight: 0, mods: { 'name:beam': { gain: 0.5, offset: 0, invert: false } } }),
      mood({ id: 'm3', name: 'Tense', weight: 1, mods: { 'name:wash': { gain: 1, offset: 0, invert: true } } }),
    ] });
    const r = (await call('get_moods')).value;
    expect(r.song).toEqual({ id: A, name: 'Glow' });
    expect(r.moods.map((m: { id: string; up: boolean; amount: string }) => [m.id, m.up, m.amount])).toEqual([['m1', true, '30 %'], ['m2', false, '0 %'], ['m3', true, '100 %']]);
    expect(Object.keys(r.moods[0].mods)).toEqual(['name:beam', 'name:wash']);
    expect(r.lanes).toEqual([
      { id: 'kt1', name: 'Beam', moodKey: 'name:beam', reachedBy: [{ id: 'm1', name: 'Chaos', weight: 0.3 }] },
      { id: 'kt2', name: 'Wash', moodKey: 'name:wash', reachedBy: [{ id: 'm3', name: 'Tense', weight: 1 }] },
    ]);
    expect(r.version).toBe((await call('get_lanes_feed')).value.moodsVersion);
    expect(r.rule).toMatch(/clamp01\(base × gain \+ offset\)/);
    const all = (await call('get_moods', { all: true })).value;
    expect(Object.keys(all.moods[0].mods)).toEqual(['name:beam', 'name:wash', 'name:other']);
    expect(all.version).not.toBe(r.version);
    expect((await call('get_moods', { all: 'yes' })).isError).toBe(true);
    expect((await call('get_moods', { x: 1 })).value).toBe('unknown argument: x');
  });
});

describe('lane_values [0.41.0]', () => {
  it('raw and shaped for keyed and keyless lanes, as playback plays them, at the playhead by default', async () => {
    useMoods.setState({ moods: [mood({ weight: 0.5, mods: { 'name:beam': { gain: 0.5, offset: 0.1, invert: false }, 'name:wash': { gain: 1, offset: 0, invert: true } } })] });
    seekTo(2.5);
    const r = (await call('lane_values')).value;
    expect(r).toMatchObject({ song: { id: A, name: 'Glow' }, t: now(), beat: 5, playing: false, evaluator: 'strukture.eval.3', moodsUp: 1 });
    const [beam, wash] = r.lanes;
    expect(beam).toMatchObject({ id: 'kt1', index: 0, storedName: 'Beam', name: 'Beam', moodKey: 'name:beam', keyless: false, routes: 0 });
    expect(beam.shaped).toBe(trackValueAt(E.kfTracks[0], 2.5));
    expect(beam.raw).not.toBe(beam.shaped);
    expect(wash).toMatchObject({ keyless: true, raw: 0.3 });
    expect(wash.shaped).toBe(trackValueAt(E.kfTracks[1], 2.5));
    const at = (await call('lane_values', { t: 1 })).value;
    expect(at.t).toBe(1);
    expect(at.lanes[0].shaped).toBe(trackValueAt(E.kfTracks[0], 1));
  });

  it('counts the routes reading each lane of the active song', async () => {
    await call('add_route', { source: 'kf:kt1' });
    expect((await call('lane_values')).value.lanes[0].routes).toBe(1);
  });

  it('another song needs t, and reads on its own grid; t below 0, an unknown argument and an unanalysed song are refused', async () => {
    expect((await call('lane_values', { song: 'Dark Water' })).value).toBe('"Dark Water" is not the active song — pass t (seconds from its start)');
    const r = (await call('lane_values', { song: 'Dark Water', t: 0.8 })).value;
    expect(r.beat).toBeCloseTo(2, 12);                                     // 150 BPM
    expect(r.lanes[0]).toMatchObject({ raw: 0.5, shaped: 0.5, routes: null });
    expect((await call('lane_values', { t: -1 })).value).toBe('t must be a number of seconds');
    expect((await call('lane_values', { t: 'now' })).value).toBe('t must be a number of seconds');
    expect((await call('lane_values', { x: 1 })).value).toBe('unknown argument: x');
    songDataFor(B).analysis = null;
    expect((await call('lane_values', { song: B, t: 1 })).value).toBe('"Dark Water" is not analysed yet — activate_song analyses it');
  });
});

describe('reads that move nothing [0.41.0]', () => {
  it('with FOLLOW on none of the three opens anything, and a model polling them is one LOG line each', async () => {
    usePrefs.setState({ mcpFollow: true });
    clearLog();
    const dock = JSON.stringify(useApp.getState().dock);
    for (let k = 0; k < 3; k++) { await call('get_lanes_feed'); await call('get_moods'); await call('lane_values'); }
    await new Promise((r) => setTimeout(r, 30));
    expect(JSON.stringify(useApp.getState().dock)).toBe(dock);
    expect(isOpen('log')).toBe(false);
    const mcp = logEntries().filter((e) => e.src === 'mcp').map((e) => e.msg);
    expect(mcp).toHaveLength(3);
    expect(mcp.every((m) => / ×3$/.test(m))).toBe(true);
  });
});
