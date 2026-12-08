import { beforeEach, describe, expect, it } from 'vitest';
import { buildLanesFeed, feedKeys, feedMode, lanesFeedBody, moodsBlock, type FeedInput, type FeedSongInput } from './lanesFeed';
import { currentLanesFeed, moodsBodyFor } from './lanesFeedSource';
import { applyMoods, evaluateScalar, sampleKeys, segmentValueAt } from './parameterEvaluation';
import { secondsToBeat } from './tempoMap';
import { E, setActiveSong, songDataFor, type KfPoint, type KfTrack, type ParameterGroup } from './state';
import { bumpKeyframes } from './keyframes';
import { useMoods, type Mood } from './moods';
import { useProject } from './projectStore';
import { useApp } from '@/store/app';
import { useSettings } from '@/settings/settings';
import { logEntries } from '@/log/log';
import { LANES_FEED_SCHEMA, MOOD_BAKE_MAX_KEYS } from './lanesFeedTypes';
import { UNREAL_LANES_BODY_MAX_BYTES } from './unrealProtocol';
import type { Analysis } from './analysis';

/** 0.41.0 the lanes feed: exact keys, the mood-baked keys, groups, versions and the size rules of strukture.lanes.1. */
const lane = (id: string, name: string, keys: KfPoint[], o: Partial<KfTrack> = {}): KfTrack => ({ id, name, addr: '', color: '#7dd8ff', smooth: true, keys, ...o });
const songIn = (o: Partial<FeedSongInput> = {}): FeedSongInput => ({
  id: 'song_a', name: 'Miss You', durationSec: 200, analysed: true, beatDur: 0.5, detectedBeatDur: 0.5, tempoMap: null, channel: 'stereo',
  tcOffset: '01:00:00:00', tcOffsetSec: 3600, audioPath: 'D:\\Shows\\miss_you.mp3', audio: { file: 'miss_you.mp3', sha256: 'ab'.repeat(32), size: 8203117, missing: false }, ...o,
});
const mood = (o: Partial<Mood> = {}): Mood => ({ id: 'moodA', name: 'Chaos', color: '#ff8a3d', weight: 0.6, mods: {}, ...o });
const input = (o: Partial<FeedInput> = {}): FeedInput => ({ project: { name: 'Poptober', fps: '30' }, song: songIn(), tracks: [], groups: [], moods: [], ...o });
const MODE_SHAPE = /^(linear|smooth|stepped|easein|easeout|bend:-?\d+(\.\d+)?(e-\d+)?|ease:\d+(\.\d+)?(e-\d+)?,\d+(\.\d+)?(e-\d+)?)$/;

describe('feedMode: every mode spelled so it plays exactly as stored [0.41.0]', () => {
  const table: [string | undefined, boolean, string][] = [
    [undefined, true, 'smooth'], [undefined, false, 'linear'], ['', true, 'smooth'], ['', false, 'linear'],
    ['linear', true, 'linear'], ['stepped', false, 'stepped'], ['easein', true, 'easein'], ['easeout', true, 'easeout'],
    ['bend:0.12349999', true, 'bend:0.12349999'], ['bend: 0.3', true, 'bend:0.3'], ['bend:1.5', true, 'bend:1'], ['bend:-7', true, 'bend:-1'],
    ['bend:abc', true, 'linear'], ['bend:0.0001', true, 'linear'], ['ease:01.50,2', true, 'ease:1.5,2'], ['ease:7,-2', true, 'ease:3,0'],
    ['__proto__', true, 'linear'], ['constructor', true, 'linear'], ['Linear', true, 'linear'], ['smooth:x', true, 'linear'],
  ];
  it.each(table)('%s (lane smooth %s) → %s', (m, smooth, want) => {
    const k: KfPoint = m === undefined ? [2, 0.2] : [2, 0.2, m];
    const got = feedMode(k, smooth);
    expect(got).toBe(want);
    expect(got).toMatch(MODE_SHAPE);
    for (let j = 0; j <= 10; j++) {
      const b = 2 + j * 0.15;
      expect(Object.is(segmentValueAt([2, 0.2, got], [3.5, 0.9], b, smooth), segmentValueAt(k, [3.5, 0.9], b, smooth))).toBe(true);
    }
  });

  it('is lossless: the feed keys sample Object.is the stored keys at 400 beats, both lane defaults', () => {
    const modes = [undefined, 'bend:0.12349999', 'ease:0.5,2.75', 'stepped', 'bend: 0.3', 'easein', 'wobble', 'ease:7,-2', '', 'smooth', 'bend:-0.6'];
    const stored: KfPoint[] = modes.map((m, i) => (m === undefined ? [i * 2, (i * 37 % 10) / 10] : [i * 2, (i * 37 % 10) / 10, m]));
    for (const smooth of [true, false]) {
      const fk = feedKeys({ keys: stored, smooth });
      expect(fk.keys).toHaveLength(stored.length);
      expect(fk.keys.every((k) => MODE_SHAPE.test(k[2]))).toBe(true);
      const asPoints = fk.keys.map((k) => [k[0], k[1], k[2]] as KfPoint);
      for (let j = 0; j < 400; j++) {
        const b = -1 + j * 0.06;
        expect(Object.is(sampleKeys(asPoints, b, smooth), sampleKeys(stored, b, smooth))).toBe(true);
      }
    }
  });

  it('leaves a key out whose beat or value is not finite, counts it, and says when the beats run backwards', () => {
    const fk = feedKeys({ keys: [[0, 0.1], [NaN, 0.5], [4, Infinity], [2, 0.3], [1, 0.9]], smooth: true });
    expect(fk.skipped).toBe(2);
    expect(fk.keys.map((k) => k[0])).toEqual([0, 2, 1]);
    expect(fk.sorted).toBe(false);
    expect(feedKeys({ keys: [[0, 0], [0, 1], [2, 0]], smooth: true }).sorted).toBe(true);    // a cut: equal beats are sorted
  });
});

describe('buildLanesFeed [0.41.0]', () => {
  const groups: ParameterGroup[] = [
    { id: 'pg_f', label: 'Dimmer', kind: 'float', linkKeyEdits: false, components: [{ id: 'pc_f', label: 'Value', scalarTrackId: 'kt1', units: '%', authoredRange: [0, 100], constantValue: 0.4 }] },
    { id: 'pg_v', label: 'Position', kind: 'vec3', linkKeyEdits: true, components: ['X', 'Y', 'Z'].map((l, i) => ({ id: `pc_v${i}`, label: l, scalarTrackId: `kv${i}`, units: 'cm', authoredRange: [-300, 300] as [number, number], constantValue: 0.25 + i * 0.25 })) },
    { id: 'pg_c', label: 'Key Light Colour', kind: 'color', linkKeyEdits: true, colorSemantics: { space: 'sRGB', alpha: 'straight' }, components: ['R', 'G', 'B', 'A'].map((l, i) => ({ id: `pc_c${i}`, label: l, scalarTrackId: `kc${i}`, units: '', authoredRange: [0, 1] as [number, number], constantValue: 1 })) },
  ];
  const tracks = (): KfTrack[] => [
    lane('kt1', 'SM_Cube8 › Location Z [0..300]', [[0, 0.2], [4, 0.8, 'bend:0.12349999'], [8, 0.5, 'ease:1.5,0'], [12, 0.5]]),
    lane('kt2', '', [[0, 1]]),
    lane('kt3', '  ', [], { smooth: false }),
    lane('kv0', 'Pos X', []), lane('kv1', 'Pos Y', [[0, 0.5]]), lane('kv2', 'Pos Z', []),
    ...[0, 1, 2, 3].map((i) => lane(`kc${i}`, `Light ${'RGBA'[i]}`, [])),
  ];

  it('carries every field of strukture.lanes.1 in its order, the song block, the lanes and the groups', () => {
    const { feed, body } = buildLanesFeed(input({ tracks: tracks(), groups }), { kind: 'baked' });
    expect(Object.keys(feed)).toEqual(['schema', 'kind', 'version', 'keysVersion', 'moodsVersion', 'evaluator', 'project', 'song', 'lanes', 'groups', 'moods']);
    expect(feed).toMatchObject({ schema: LANES_FEED_SCHEMA, kind: 'baked', evaluator: 'strukture.eval.3', project: { name: 'Poptober', fps: '30', fpsRational: [30, 1], df: false } });
    expect(feed.version).toMatch(/^v[0-9a-f]{8}$/);
    expect(feed.keysVersion).toMatch(/^k[0-9a-f]{8}$/);
    expect(feed.moodsVersion).toMatch(/^m[0-9a-f]{8}$/);
    expect(Object.keys(feed.song!)).toEqual(['id', 'name', 'analysed', 'durationSec', 'beatDur', 'bpmExact', 'beatDurAt0', 'detectedBeatDur', 'tempoMap', 'channel', 'tcOffset', 'tcOffsetSec', 'audioPath', 'audio']);
    expect(feed.song).toMatchObject({ beatDur: 0.5, bpmExact: 120, beatDurAt0: 0.5, tcOffsetSec: 3600, audio: { file: 'miss_you.mp3', size: 8203117, missing: false } });
    const l0 = feed.lanes[0];
    expect(Object.keys(l0)).toEqual(['id', 'index', 'storedName', 'name', 'addr', 'color', 'smooth', 'moodKey', 'nameLink', 'sorted', 'skipped', 'keys', 'constant', 'group', 'keysMoodBaked', 'constantMoodBaked', 'moodsExact', 'moodsUp']);
    expect(l0).toMatchObject({ moodKey: 'name:sm_cube8 › location z [0..300]', nameLink: { node: 'SM_Cube8', group: null, property: 'Location Z', range: [0, 300] }, constant: 0.4, group: { id: 'pg_f', componentId: 'pc_f', componentIndex: 0 } });
    expect(l0.keys).toEqual([[0, 0.2, 'smooth'], [4, 0.8, 'bend:0.12349999'], [8, 0.5, 'ease:1.5,0'], [12, 0.5, 'smooth']]);   // the last key spelled too
    expect(body.startsWith('{')).toBe(true);
    expect(body).not.toContain('\n');
    expect(lanesFeedBody(feed)).toBe(body);
  });

  it('names an unnamed lane as shown (Track N) and keeps its stored name, blanks too', () => {
    const { feed } = buildLanesFeed(input({ tracks: tracks(), groups }), { kind: 'keys' });
    expect(feed.lanes[1]).toMatchObject({ storedName: '', name: 'Track 2', moodKey: 'id:kt2', nameLink: null });
    expect(feed.lanes[2]).toMatchObject({ storedName: '  ', name: 'Track 3', smooth: false });
  });

  it('a keyless component lane plays its constant: keys and mood-baked keys empty, constantMoodBaked through the moods', () => {
    const moods = [mood({ mods: { 'name:pos z': { gain: 0.5, offset: 0.1, invert: false } } })];
    const { feed } = buildLanesFeed(input({ tracks: tracks(), groups, moods }), { kind: 'baked' });
    const z = feed.lanes.find((l) => l.id === 'kv2')!;
    expect(z).toMatchObject({ keys: [], keysMoodBaked: [], constant: 0.75, group: { id: 'pg_v', componentId: 'pc_v2', componentIndex: 2 }, moodsUp: 1 });
    expect(z.constantMoodBaked).toBe(applyMoods('name:pos z', 0.75, moods));
    expect(feed.lanes.find((l) => l.id === 'kv0')!).toMatchObject({ constant: 0.25, constantMoodBaked: 0.25, moodsUp: 0 });
  });

  it('carries every parameter group in stored order, float included, with colorSemantics or null', () => {
    const { feed } = buildLanesFeed(input({ tracks: tracks(), groups }), { kind: 'keys' });
    expect(feed.groups.map((g) => [g.id, g.kind, g.components.length, g.colorSemantics])).toEqual([['pg_f', 'float', 1, null], ['pg_v', 'vec3', 3, null], ['pg_c', 'color', 4, { space: 'sRGB', alpha: 'straight' }]]);
    expect(feed.groups[1].components[1]).toEqual({ id: 'pc_v1', index: 1, label: 'Y', laneId: 'kv1', units: 'cm', authoredRange: [-300, 300], constantValue: 0.5 });
    expect(Object.keys(feed.groups[2])).toEqual(['id', 'label', 'kind', 'linkKeyEdits', 'components', 'colorSemantics']);
  });

  it('with no mood up the mood-baked keys are the keys, exactly', () => {
    const moods = [mood({ weight: 0, mods: { 'name:sm_cube8 › location z [0..300]': { gain: 2, offset: 0, invert: true } } })];
    const { feed } = buildLanesFeed(input({ tracks: tracks(), groups, moods }), { kind: 'baked' });
    for (const l of feed.lanes) { expect(l.keysMoodBaked).toEqual(l.keys); expect(l.moodsExact).toBe(true); expect(l.moodsUp).toBe(0); }
    expect(feed.moods![0]).toMatchObject({ weight: 0, up: false });
  });

  it('an affine mood bakes exactly: the mood-baked keys play what evaluateScalar plays, within 1e-12 at 400 times', () => {
    const key = 'name:sm_cube8 › location z [0..300]';
    const moods = [mood({ weight: 0.6, mods: { [key]: { gain: 0.5, offset: 0.25, invert: false } } }), mood({ id: 'moodB', name: 'Calm', weight: 0.3, mods: { [key]: { gain: 1, offset: 0, invert: true } } })];
    const tr = tracks()[0];
    const { feed } = buildLanesFeed(input({ tracks: [tr], moods }), { kind: 'baked' });
    const l = feed.lanes[0];
    expect(l.moodsExact).toBe(true);
    expect(l.moodsUp).toBe(2);
    const baked = l.keysMoodBaked!.map((k) => [k[0], k[1], k[2]] as KfPoint);
    const timing = { beatDur: 0.5 };
    for (let j = 0; j < 400; j++) {
      const t = j * 0.02;
      expect(Math.abs(sampleKeys(baked, secondsToBeat(timing, t), true) - evaluateScalar(tr, timing, moods, t))).toBeLessThan(1e-12);
    }
  });

  it('a mood that clamps inside a segment is not exact: that segment goes as 1/16-beat steps', () => {
    const moods = [mood({ weight: 1, mods: { 'name:sm_cube8 › location z [0..300]': { gain: 2, offset: 0, invert: false } } })];
    const { feed } = buildLanesFeed(input({ tracks: [tracks()[0]], moods }), { kind: 'baked' });
    expect(feed.lanes[0].moodsExact).toBe(false);
    expect(feed.lanes[0].keysMoodBaked!.length).toBeGreaterThan(feed.lanes[0].keys.length);
  });

  it('a key that is not finite is left out of the keys and of the mood-baked keys alike', () => {
    const moods = [mood({ weight: 0.5, mods: { 'name:beam': { gain: 0.5, offset: 0.2, invert: false } } })];
    const { feed } = buildLanesFeed(input({ tracks: [lane('kt1', 'Beam', [[0, 0], [NaN, 1], [4, 1]])], moods }), { kind: 'baked' });
    expect(feed.lanes[0]).toMatchObject({ skipped: 1, sorted: true });
    expect(feed.lanes[0].keys.map((k) => k[0])).toEqual([0, 4]);
    expect(feed.lanes[0].keysMoodBaked!.map((k) => k[0])).toEqual([0, 4]);
  });

  it('versions: a key edit moves keysVersion and version, a fader moves moodsVersion and version, another song\'s row moves nothing', () => {
    const key = 'name:sm_cube8 › location z [0..300]';
    const base = input({ tracks: tracks(), groups, moods: [mood({ mods: { [key]: { gain: 0.5, offset: 0, invert: false } } })] });
    const a = buildLanesFeed(base, { kind: 'baked' }).feed;
    expect(buildLanesFeed(base, { kind: 'baked' }).feed.version).toBe(a.version);                          // the same input, the same version
    const edited = tracks(); edited[0] = { ...edited[0], keys: [[0, 0.3], ...edited[0].keys.slice(1)] };
    const b = buildLanesFeed({ ...base, tracks: edited }, { kind: 'baked' }).feed;
    expect([b.keysVersion !== a.keysVersion, b.version !== a.version, b.moodsVersion === a.moodsVersion]).toEqual([true, true, true]);
    const faded = buildLanesFeed({ ...base, moods: [{ ...base.moods[0], weight: 0.3 }] }, { kind: 'baked' }).feed;
    expect([faded.keysVersion === a.keysVersion, faded.version !== a.version, faded.moodsVersion !== a.moodsVersion]).toEqual([true, true, true]);
    const elsewhere = buildLanesFeed({ ...base, moods: [{ ...base.moods[0], mods: { ...base.moods[0].mods, 'name:another song lane': { gain: 2, offset: 1, invert: true } } }] }, { kind: 'baked' }).feed;
    expect([elsewhere.version, elsewhere.keysVersion, elsewhere.moodsVersion]).toEqual([a.version, a.keysVersion, a.moodsVersion]);
    // raw shares the input with baked, under its own letter
    expect(buildLanesFeed(base, { kind: 'raw' }).feed.version).toBe('r' + a.version.slice(1));
  });

  it('a keys body carries no mood field: its version is the keys version', () => {
    const moods = [mood({ mods: { 'name:pos y': { gain: 0.5, offset: 0, invert: false } } })];
    const { feed } = buildLanesFeed(input({ tracks: tracks(), groups, moods }), { kind: 'keys' });
    expect(feed).toMatchObject({ kind: 'keys', moodsVersion: null, moods: null });
    expect(feed.version).toBe(feed.keysVersion);
    for (const l of feed.lanes) expect([l.keysMoodBaked, l.constantMoodBaked, l.moodsExact, l.moodsUp]).toEqual([null, null, null, null]);
    expect(buildLanesFeed(input({ tracks: tracks(), groups, moods }), { kind: 'baked' }).feed.keysVersion).toBe(feed.keysVersion);
    const raw = buildLanesFeed(input({ tracks: tracks(), groups, moods }), { kind: 'raw' }).feed;
    expect(raw.lanes.every((l) => l.keysMoodBaked === null && l.moodsExact === false && typeof l.constantMoodBaked === 'number')).toBe(true);
  });

  it('with no song: no lanes, no groups, the moods without rows and a real version', () => {
    const moods = [mood({ mods: { 'name:beam': { gain: 0.5, offset: 0, invert: false } } })];
    const { feed } = buildLanesFeed(input({ song: null, tracks: tracks(), groups, moods }), { kind: 'baked' });
    expect(feed).toMatchObject({ song: null, lanes: [], groups: [] });
    expect(feed.moods).toEqual([{ id: 'moodA', name: 'Chaos', color: '#ff8a3d', weight: 0.6, up: true, mods: {} }]);
    expect(feed.version).toMatch(/^v[0-9a-f]{8}$/);
  });

  it('an analysis-less song has no beat: beatDur, bpmExact, beatDurAt0, detectedBeatDur and tempoMap are null', () => {
    const { feed } = buildLanesFeed(input({ song: songIn({ analysed: false, tempoMap: [{ start: 0, bpm: 128 }] }) }), { kind: 'keys' });
    expect(feed.song).toMatchObject({ analysed: false, beatDur: null, bpmExact: null, beatDurAt0: null, detectedBeatDur: null, tempoMap: null });
  });

  it('moodsBlock keeps every mood in order and only the rows of these keys', () => {
    const block = moodsBlock([mood({ mods: { a: { gain: 1.5, offset: 0, invert: false }, b: { gain: 1, offset: 0.1, invert: true } } }), mood({ id: 'm2', weight: 0, mods: { b: { gain: 1, offset: 0, invert: false } } })], new Set(['a']));
    expect(block).toEqual([{ id: 'moodA', name: 'Chaos', color: '#ff8a3d', weight: 0.6, up: true, mods: { a: { gain: 1.5, offset: 0, invert: false } } }, { id: 'm2', name: 'Chaos', color: '#ff8a3d', weight: 0, up: false, mods: {} }]);
  });
});

// ---------- from the stores: the source, the memo, the LOG lines ----------

function fakeAnalysis(dur = 4000): Analysis {
  const n = 30;
  const flat = new Float32Array(n).fill(0.5);
  return { dur, sr: 44100, C: { full: flat, low: flat, bass: flat, mid: flat, high: flat, pitch: flat, energy: flat, brightness: flat, vocal: flat, density: flat }, pitchData: new Float32Array(0), wpk: new Float32Array(0), flux: new Float32Array(n), bpm: 120, beatDur: 0.5, beats: [0], downbeats: [0], events: { KICK: [], SNARE: [], HAT: [] }, allEvents: [], sections: [], bassNotes: [], totalBeats: 8000 } as unknown as Analysis;
}
const unrealLines = () => logEntries().filter((e) => e.src === 'unreal');
let songId = '';
beforeEach(() => {
  useApp.setState({ songs: [], activeSong: 0 });
  useMoods.setState({ moods: [] });
  useProject.setState({ name: 'Poptober' });
  const i = useApp.getState().addSong({ name: 'Long Song', dur: 4000, bpm: 120, nEv: 0, source: 'C:\\Music\\long.wav', fingerprint: { sha256: 'cd'.repeat(32), size: 99, durationSec: 4000 } });
  songId = useApp.getState().songs[i].id;
  const d = songDataFor(songId);
  d.analysis = fakeAnalysis();
  d.kfTracks = [lane('kt1', 'Beam', [[0, 0], [4, 1]])];
  d.paramGroups = [];
  setActiveSong(songId);
});

describe('currentLanesFeed and moodsBodyFor [0.41.0]', () => {
  it('reads the active song from the stores and builds again only when something it is made of changed', () => {
    const a = currentLanesFeed(songId, { kind: 'baked' });
    expect(a.feed.song).toMatchObject({ id: songId, name: 'Long Song', durationSec: 4000, beatDur: 0.5, channel: 'stereo', audioPath: 'C:\\Music\\long.wav', audio: { file: 'long.wav', sha256: 'cd'.repeat(32), size: 99, missing: false } });
    expect(a.feed.project).toMatchObject({ name: 'Poptober', fps: useSettings.getState().set.fps });
    expect(currentLanesFeed(songId, { kind: 'baked' }).feed).toBe(a.feed);                                 // memo
    E.kfTracks[0].keys = [[0, 0.5], [4, 1]];
    bumpKeyframes();
    const b = currentLanesFeed(songId, { kind: 'baked' });
    expect(b.feed).not.toBe(a.feed);
    expect(b.feed.keysVersion).not.toBe(a.feed.keysVersion);
    // a fader moves the baked body, never the keys body
    const keys = currentLanesFeed(songId, { kind: 'keys' }).feed;
    useMoods.setState((s) => ({ moods: [mood({ mods: { 'name:beam': { gain: 0.5, offset: 0, invert: false } } })], rev: s.rev + 1 }));
    expect(currentLanesFeed(songId, { kind: 'keys' }).feed).toBe(keys);
    expect(currentLanesFeed(songId, { kind: 'baked' }).feed.moodsVersion).not.toBe(b.feed.moodsVersion);
  });

  it('a tempo map: the beat at 0 s is its first range, the detected beat the analysis\' own', () => {
    E.A!.tempoMap = [{ start: 0, bpm: 144, anchor: 0.2 }, { start: 10, bpm: 120 }];
    bumpKeyframes();
    const { feed } = currentLanesFeed(songId, { kind: 'keys' });
    expect(feed.song).toMatchObject({ beatDur: 60 / 144, beatDurAt0: 60 / 144, bpmExact: 144, detectedBeatDur: 0.5, tempoMap: [{ start: 0, bpm: 144 }, { start: 10, bpm: 120 }] });
  });

  it('the moods message: the song\'s rows only, the version the baked feed names, the keys version it shapes', () => {
    useMoods.setState((s) => ({ moods: [mood({ mods: { 'name:beam': { gain: 0.5, offset: 0, invert: false }, 'name:elsewhere': { gain: 2, offset: 0, invert: false } } })], rev: s.rev + 1 }));
    const m = moodsBodyFor(songId);
    expect(m.moods[0].mods).toEqual({ 'name:beam': { gain: 0.5, offset: 0, invert: false } });
    expect(m.body).toBe(JSON.stringify(m.moods));
    expect(m.version).toBe(currentLanesFeed(songId, { kind: 'baked' }).feed.moodsVersion);
    expect(m.keysVersion).toBe(currentLanesFeed(songId, { kind: 'keys' }).version);
  });

  it(`over ${MOOD_BAKE_MAX_KEYS} mood-baked keys: that lane carries keys and moods only, said once in the LOG`, () => {
    // 13 segments of 300 beats that a clamping mood bends: 13 × 4096 steps
    E.kfTracks[0].keys = Array.from({ length: 14 }, (_v, i) => [i * 300, i % 2] as KfPoint);
    bumpKeyframes();
    useMoods.setState((s) => ({ moods: [mood({ weight: 1, mods: { 'name:beam': { gain: 2, offset: 0, invert: false } } })], rev: s.rev + 1 }));
    const before = unrealLines().length;
    const { feed } = currentLanesFeed(songId, { kind: 'baked' });
    expect(feed.lanes[0]).toMatchObject({ keysMoodBaked: null, moodsExact: false });
    useMoods.setState((s) => ({ moods: [{ ...s.moods[0], weight: 0.9 }], rev: s.rev + 1 }));
    currentLanesFeed(songId, { kind: 'baked' });
    const said = unrealLines().slice(before);
    expect(said).toHaveLength(1);
    expect(said[0].msg).toMatch(/^UNREAL BRIDGE — “Beam”: the moods that are up would bake into [\d,]+ keys, more than the feed carries \(50,000\)/);
  });

  it('over 4 MiB with the mood-baked keys: the lanes with the most go as keys and moods until it fits, said once', () => {
    E.kfTracks.length = 0;
    for (let n = 0; n < 4; n++) E.kfTracks.push(lane(`kb${n}`, `Bar ${n}`, Array.from({ length: 12 }, (_v, i) => [i * 300, (i + n) % 2] as KfPoint)));
    bumpKeyframes();
    useMoods.setState((s) => ({ moods: [mood({ weight: 1, mods: Object.fromEntries([0, 1, 2, 3].map((n) => [`name:bar ${n}`, { gain: 2, offset: 0, invert: false }])) })], rev: s.rev + 1 }));
    const before = unrealLines().length;
    const built = currentLanesFeed(songId, { kind: 'baked' });
    expect(built.tooBig).toBe(false);
    expect(built.bytes).toBeLessThanOrEqual(UNREAL_LANES_BODY_MAX_BYTES);
    expect(built.dropped.length).toBeGreaterThan(0);
    expect(built.dropped.length).toBeLessThan(4);
    for (const d of built.dropped) expect(built.feed.lanes.find((l) => l.id === d.laneId)).toMatchObject({ keysMoodBaked: null, moodsExact: false });
    expect(built.feed.lanes.filter((l) => l.keysMoodBaked !== null)).toHaveLength(4 - built.dropped.length);
    const said = unrealLines().slice(before);
    expect(said).toHaveLength(1);
    const n = built.dropped.length;
    expect(said[0].msg).toBe(`UNREAL BRIDGE — “Long Song”: the mood-baked keys of ${n} lane${n === 1 ? '' : 's'} would make the lanes over 4 MB — those lanes go as keys and moods; Unreal bakes them from those`);
    // the keys body is small: the bridge gets it whole
    expect(currentLanesFeed(songId, { kind: 'keys' }).tooBig).toBe(false);
  });
});
