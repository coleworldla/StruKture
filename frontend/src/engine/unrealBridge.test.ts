/**
 * UNREAL BRIDGE [0.41.0] — the panel's pure rules: prefs and records read back, lane names and how they read back, the
 * ranges CREATE LANES gives, the bake stamp, frame rates, asset names, and every line the panel and the tools show.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  fmtUnrealError, findUnrealActor, findUnrealProperty, normalizeBakeReport, normalizeBindings, normalizeInspect, readUnrealBridgePrefs, sanitizeUnrealRecord,
  unrealAssetName, unrealBakeLines, unrealClock, unrealConnLine, unrealFailText, unrealFps, unrealFpsText, unrealHelloAppliedAgoMs, unrealIdleMs, unrealKeysVersion, unrealLaneName,
  unrealLanesKey, unrealLiveLine, unrealNormalizedValue, unrealReadsBack, unrealRefusalText, unrealStampAt, unrealSuggestedRange, unrealSyncTone, unrealWhere,
  type UnrealLevelActor, type UnrealLevelProperty,
} from './unrealBridge';
import { FPS_OPTIONS } from '@/time/smpte';
import type { FeedLane, LanesFeed } from './lanesFeedTypes';
import type { UnrealBridgeStatus } from './unrealProtocol';

const golden = (): UnrealBridgeStatus => JSON.parse(readFileSync(resolve(process.cwd(), '..', 'scripts/tests/unreal_bridge_status.json'), 'utf8')) as UnrealBridgeStatus;

const prop = (name: string, o: Partial<UnrealLevelProperty> = {}): UnrealLevelProperty => ({
  component: 'StaticMeshComponent0', componentClass: 'StaticMeshComponent', root: true, name, path: `RelativeLocation.${name}`, type: 'float', value: 120,
  lo: null, hi: null, suggested: null, integer: false, keyable: true, units: 'cm', ambiguous: false, note: '', ...o,
});
const actor = (label: string, props: UnrealLevelProperty[], o: Partial<UnrealLevelActor> = {}): UnrealLevelActor => ({
  name: label.replace(/\W+/g, '_'), label, class: 'StaticMeshActor', path: `/Game/Maps/Main.Main:PersistentLevel.${label}`, mobility: 'Movable', hidden: false, properties: props, ...o,
});

function lane(id: string, o: Partial<FeedLane> = {}): FeedLane {
  return {
    id, index: 0, storedName: `Cube › Location Z [0..300]`, name: `Cube › Location Z [0..300]`, addr: '', color: '#7dd8ff', smooth: true, moodKey: `name:${id}`,
    nameLink: null, sorted: true, skipped: 0, keys: [[0, 0.2, 'smooth'], [4, 0.8, 'linear']], constant: 0, group: null,
    keysMoodBaked: null, constantMoodBaked: null, moodsExact: null, moodsUp: null, ...o,
  };
}
function feed(o: { lanes?: FeedLane[]; beatDur?: number; tempoMap?: { start: number; bpm: number }[] | null; name?: string; moods?: LanesFeed['moods'] } = {}): LanesFeed {
  return {
    schema: 'strukture.lanes.1', kind: 'keys', version: 'k00000000', keysVersion: 'k00000000', moodsVersion: null, evaluator: 'strukture.eval.3',
    project: { name: 'Show', fps: '30', fpsRational: [30, 1], df: false },
    song: {
      id: 'song_a', name: o.name ?? 'Miss You', analysed: true, durationSec: 20, beatDur: o.beatDur ?? 0.5, bpmExact: 120, beatDurAt0: o.beatDur ?? 0.5, detectedBeatDur: 0.5,
      tempoMap: o.tempoMap ?? null, channel: 'stereo', tcOffset: '00:00:00:00', tcOffsetSec: 0, audioPath: null, audio: { file: 'a.wav', sha256: null, size: null, missing: false },
    },
    lanes: o.lanes ?? [lane('kt1'), lane('kt2', { storedName: 'Other › X [0..1]' })],
    groups: [], moods: o.moods ?? null,
  };
}

describe('the device prefs', () => {
  it('read junk as the defaults: off, no network picked, port 47930, the beacon on', () => {
    for (const v of [undefined, null, 7, 'x', [], { on: 'yes', iface: 5, port: 'p', beacon: 0, allowRouted: 1 }]) {
      expect(readUnrealBridgePrefs(v)).toEqual({ on: false, iface: '', ifaceName: '', port: 47930, beacon: true, allowRouted: false });
    }
  });
  it('keep a picked network: all, this computer, a dotted IPv4; a bad address is not picked', () => {
    expect(readUnrealBridgePrefs({ on: true, iface: 'all' })).toMatchObject({ on: true, iface: 'all' });
    expect(readUnrealBridgePrefs({ iface: '127.0.0.1' }).iface).toBe('127.0.0.1');
    expect(readUnrealBridgePrefs({ iface: '192.168.1.5', ifaceName: 'Ethernet 2' })).toMatchObject({ iface: '192.168.1.5', ifaceName: 'Ethernet 2' });
    expect(readUnrealBridgePrefs({ iface: '192.168.1.256', ifaceName: 'X' })).toMatchObject({ iface: '', ifaceName: '' });
    expect(readUnrealBridgePrefs({ iface: 'eth0' }).iface).toBe('');
  });
  it('take a port the bridge may use, else 47930', () => {
    expect(readUnrealBridgePrefs({ port: 50010 }).port).toBe(50010);
    expect(readUnrealBridgePrefs({ port: 47910 }).port).toBe(47930);
    expect(readUnrealBridgePrefs({ port: 47939 }).port).toBe(47930);
    expect(readUnrealBridgePrefs({ port: 80 }).port).toBe(47930);
    expect(readUnrealBridgePrefs({ allowRouted: true, beacon: false })).toMatchObject({ allowRouted: true, beacon: false });
  });
});

describe('the song record', () => {
  const tracks = [{ id: 'kt1', name: 'A', addr: '', color: '', smooth: true, keys: [] }, { id: 'kt2', name: 'B', addr: '', color: '', smooth: true, keys: [] }];
  it('keeps the lane ids the song has and a whole bake; drops a bake without its stamp fields; nothing left → undefined', () => {
    const r = sanitizeUnrealRecord({ lanes: ['kt1', 'gone', 'kt1', 7], assetName: ' StruKture_X ', bake: { at: '2026-10-20T14:02:00Z', assetPath: '/Game/S', keysVersion: 'b1', lanes: ['kt1'], fps: { num: 30000, den: 1001, df: false, label: '29.97' }, fpsChoice: '29.97', startAt: 'timecode', moods: [{ name: 'Chaos', weight: 0.3 }], worstError: 1e-8, gapToPlayback: null, frames: 600, audio: true } }, tracks)!;
    expect(r.lanes).toEqual(['kt1']);
    expect(r.assetName).toBe('StruKture_X');
    expect(r.bake).toMatchObject({ keysVersion: 'b1', fpsChoice: '29.97', startAt: 'timecode', fps: { num: 30000, den: 1001 }, moods: [{ name: 'Chaos', weight: 0.3 }], audio: true, gapToPlayback: null });
    expect(sanitizeUnrealRecord({ lanes: ['kt2'], bake: { at: 'x', assetPath: 'y', lanes: [] } }, tracks)).toEqual({ lanes: ['kt2'] });
    expect(sanitizeUnrealRecord({ lanes: ['gone'] }, tracks)).toBeUndefined();
    expect(sanitizeUnrealRecord(null, tracks)).toBeUndefined();
    expect(sanitizeUnrealRecord('junk', tracks)).toBeUndefined();
  });
});

describe('lane names', () => {
  it('Actor › Property [lo..hi], the component named when the actor has two of that name', () => {
    expect(unrealLaneName('SM_Cube8', prop('Location Z'), 0, 500)).toBe('SM_Cube8 › Location Z [0..500]');
    expect(unrealLaneName('Hall', prop('Intensity', { component: 'SpotLight0', ambiguous: true }), 0, 8)).toBe('Hall › SpotLight0 › Intensity [0..8]');
    expect(unrealLaneName('Cam', prop('FOV'), 16, 6)).toBe('Cam › FOV [16..6]');
    expect(unrealLaneName('Cam', prop('FOV'), 0.1234567, -0)).toBe('Cam › FOV [0.123457..0]');
  });

  it('read back to the very property — never for a label with › / or ::, never by an empty loose name', () => {
    const z = prop('Location Z'), x = prop('Location X');
    const cube = actor('Cube 8', [z, x]);
    const actors = [cube, actor('Cube/9', [prop('Location Z')]), actor('A › B', [prop('Location Z')]), actor('C::D', [prop('Location Z')]), actor('—', [prop('Location Z')])];
    expect(unrealReadsBack(unrealLaneName('Cube 8', z, 0, 300), actors, cube, z)).toBe(true);
    expect(unrealReadsBack(unrealLaneName('Cube 8', z, 0, 300), actors, cube, x)).toBe(false);
    for (const a of actors.slice(1, 4)) expect(unrealReadsBack(unrealLaneName(a.label, a.properties[0], 0, 1), actors, a, a.properties[0])).toBe(false);
    expect(findUnrealActor(actors, '—')).toBe(actors[4]);                                   // exact still finds it
    expect(findUnrealActor(actors, '···')).toBeNull();                                      // an empty norm never matches loosely
  });

  it('findUnrealActor: exact by label or name, then one loose match; two → null', () => {
    const a = actor('Cube 8', []), b = actor('cube_8', [], { name: 'Other' }), c = actor('Light', [], { name: 'PointLight1' });
    expect(findUnrealActor([a, c], 'Cube 8')).toBe(a);
    expect(findUnrealActor([a, c], 'PointLight1')).toBe(c);
    expect(findUnrealActor([a, c], 'CUBE-8')).toBe(a);                                      // loose: letters and digits
    expect(findUnrealActor([a, b], 'CUBE-8')).toBeNull();                                   // two loose matches
    expect(findUnrealActor([a, { ...a, path: 'p2' }], 'Cube 8')).toBeNull();                 // two exact matches
    const hall = actor('Hall', [prop('Intensity', { component: 'Spot0', ambiguous: true }), prop('Intensity', { component: 'Spot1', ambiguous: true })]);
    expect(findUnrealProperty(hall, 'intensity')).toBeNull();
    expect(findUnrealProperty(hall, 'Intensity', 'spot1')?.component).toBe('Spot1');
  });
});

describe('the range CREATE LANES gives', () => {
  it("Unreal's slider range, StruKture Link's suggestion, 0..1, around the value — both signs", () => {
    expect(unrealSuggestedRange(prop('A', { lo: -400, hi: 400, suggested: [0, 1] }))).toEqual({ lo: -400, hi: 400, from: "Unreal's slider range" });
    expect(unrealSuggestedRange(prop('A', { lo: 5, hi: 5, suggested: [0, 300] }))).toEqual({ lo: 0, hi: 300, from: "StruKture Link's suggestion" });
    expect(unrealSuggestedRange(prop('A', { value: 0.4 }))).toEqual({ lo: 0, hi: 1, from: 'default 0..1' });
    expect(unrealSuggestedRange(prop('A', { value: null }))).toEqual({ lo: 0, hi: 1, from: 'default 0..1' });
    expect(unrealSuggestedRange(prop('A', { value: 120 }))).toEqual({ lo: 0, hi: 250, from: 'around the current value' });
    expect(unrealSuggestedRange(prop('A', { value: -3 }))).toEqual({ lo: -6, hi: 0, from: 'around the current value' });
  });
  it('the current value on the lane, clamped', () => {
    expect(unrealNormalizedValue({ value: 150 }, 0, 300)).toBe(0.5);
    expect(unrealNormalizedValue({ value: 500 }, 0, 300)).toBe(1);
    expect(unrealNormalizedValue({ value: -5 }, 0, 300)).toBe(0);
    expect(unrealNormalizedValue({ value: 10 }, 16, 6)).toBe(0.6);
    expect(unrealNormalizedValue({ value: 3 }, 2, 2)).toBe(0);
    expect(unrealNormalizedValue({ value: null }, 0, 1)).toBe(0);
  });
});

describe('the bake stamp', () => {
  const v = (f: LanesFeed, ids = ['kt1']) => unrealKeysVersion(f, ids);
  it('is stable, and moves with a listed lane, its name and range, and the timing — never with a mood, an unlisted lane or the song name', () => {
    const base = v(feed());
    expect(base).toMatch(/^b[0-9a-f]{8}$/);
    expect(v(feed())).toBe(base);
    expect(v(feed(), ['kt1', 'kt1'])).toBe(base);
    expect(v(feed({ lanes: [lane('kt1', { keys: [[0, 0.2, 'smooth'], [4, 0.9, 'linear']] }), lane('kt2')] }))).not.toBe(base);
    expect(v(feed({ lanes: [lane('kt1'), lane('kt2', { keys: [[0, 1, 'linear']] })] }))).toBe(base);          // kt2 is not baked
    expect(v(feed({ moods: [{ id: 'm', name: 'Chaos', color: '#fff', weight: 0.7, up: true, mods: { 'name:kt1': { gain: 2, offset: 0, invert: false } } }] }))).toBe(base);
    expect(v(feed({ name: 'Renamed song' }))).toBe(base);
    expect(v(feed({ lanes: [lane('kt1', { storedName: 'Cube › Location Z [0..500]' }), lane('kt2')] }))).not.toBe(base);
    expect(v(feed({ tempoMap: [{ start: 0, bpm: 120 }] }))).not.toBe(v(feed({ tempoMap: [{ start: 0, bpm: 128 }] })));
    expect(v(feed({ beatDur: 0.48 }))).not.toBe(base);
    expect(v(feed({ tempoMap: [{ start: 0, bpm: 120 }], beatDur: 0.48 }))).toBe(v(feed({ tempoMap: [{ start: 0, bpm: 120 }], beatDur: 0.5 })));   // with a map, the map is the timing
    expect(v(feed(), ['gone'])).not.toBe(base);
  });
  it('the lanes key is the same lanes without the timing (a song whose analysis is not in memory is judged by it)', () => {
    const k = (f: LanesFeed, ids = ['kt1']) => unrealLanesKey(f, ids);
    const base = k(feed());
    expect(base).toMatch(/^l[0-9a-f]{8}$/);
    expect(k(feed({ beatDur: 0.48 }))).toBe(base);
    expect(k(feed({ tempoMap: [{ start: 0, bpm: 128 }] }))).toBe(base);
    expect(k(feed({ lanes: [lane('kt1', { keys: [[0, 0.2, 'smooth'], [4, 0.9, 'linear']] }), lane('kt2')] }))).not.toBe(base);
    expect(k(feed({ lanes: [lane('kt1'), lane('kt2', { keys: [[0, 1, 'linear']] })] }))).toBe(base);
  });
  it('a saved stamp keeps its lanes key; one saved without it reads back as ""', () => {
    const tracks = [{ id: 'kt1', name: 'A', addr: '', color: '', smooth: true, keys: [] }];
    const bake = { at: '2026-10-20T14:02:00Z', assetPath: '/Game/S', keysVersion: 'b1', lanes: ['kt1'] };
    expect(sanitizeUnrealRecord({ lanes: [], bake: { ...bake, lanesKey: 'l12345678' } }, tracks)?.bake?.lanesKey).toBe('l12345678');
    expect(sanitizeUnrealRecord({ lanes: [], bake }, tracks)?.bake?.lanesKey).toBe('');
  });
});

describe('frame rates and names', () => {
  it('PROJECT is TIMECODE’s rate as a fraction, every explicit choice its own', () => {
    const want: Record<string, [number, number, boolean, string]> = {
      '23.976': [24000, 1001, false, '23.976'], '24': [24, 1, false, '24'], '25': [25, 1, false, '25'], '29.97 NDF': [30000, 1001, false, '29.97'], '29.97 DF': [30000, 1001, true, '29.97 DF'], '30': [30, 1, false, '30'],
    };
    for (const sel of FPS_OPTIONS) {
      const f = unrealFps('project', sel);
      expect([f.num, f.den, f.df, f.label]).toEqual(want[sel]);
    }
    expect(unrealFps('project', undefined).label).toBe('30');
    expect(unrealFps('23.976', '30')).toEqual({ num: 24000, den: 1001, df: false, label: '23.976' });
    expect(unrealFps('29.97', '30')).toEqual({ num: 30000, den: 1001, df: false, label: '29.97' });
    expect(unrealFps('29.97 DF', '30')).toEqual({ num: 30000, den: 1001, df: true, label: '29.97 DF' });
    expect(unrealFps('48', '30')).toEqual({ num: 48, den: 1, df: false, label: '48' });
    expect(unrealFps('50', '30').num).toBe(50);
    expect(unrealFps('59.94', '30')).toEqual({ num: 60000, den: 1001, df: false, label: '59.94' });
    expect(unrealFps('60', '30').num).toBe(60);
    expect(unrealFps('24', '30').num).toBe(24);
    expect(unrealFps('25', '30').num).toBe(25);
    expect(unrealFps('30', '25').num).toBe(30);
    expect(unrealFpsText(unrealFps('29.97', '30'))).toBe('29.97 fps (30000/1001)');
    expect(unrealFpsText(unrealFps('25', '30'))).toBe('25 fps');
  });
  it('the asset name: letters, digits, - and _, 64 at most, StruKture_<song> by default', () => {
    expect(unrealAssetName('', 'Miss You (Edit)')).toBe('StruKture_Miss_You_Edit');
    expect(unrealAssetName('  My Seq!  ', 'X')).toBe('My_Seq');
    expect(unrealAssetName('', '')).toBe('StruKture');
    expect(unrealAssetName('!!!', 'x')).toBe('StruKture_Song');
    expect(unrealAssetName('a'.repeat(80), 'x')).toHaveLength(64);
    expect(unrealAssetName('', 'Été — Nuit')).toBe('StruKture_t_Nuit');
  });
  it('a bake error as a share of the range', () => {
    expect(fmtUnrealError(0)).toBe('0 %');
    expect(fmtUnrealError(-1)).toBe('0 %');
    expect(fmtUnrealError(4.5e-8)).toBe('under 0.0001 %');
    expect(fmtUnrealError(3e-6)).toBe('0.0003 %');
    expect(fmtUnrealError(0.0123)).toBe('1.23 %');
  });
  it('a stamp time: HH:MM today, else the date', () => {
    const now = new Date(2026, 9, 20, 18, 0).getTime();
    expect(unrealStampAt(new Date(2026, 9, 20, 14, 2).toISOString(), now)).toBe('14:02');
    expect(unrealStampAt(new Date(2026, 9, 18, 9, 5).toISOString(), now)).toBe('2026-10-18');
    expect(unrealStampAt('junk', now)).toBe('junk');
  });
});

describe('the lines', () => {
  const avail = { ok: true, reason: '' };
  const prefs = { on: true, iface: '192.168.1.5' };
  it('the connection strip: every state in order', () => {
    const st = golden();
    expect(unrealConnLine(st, prefs, { ok: false, reason: 'The UNREAL BRIDGE runs in the StruKture desktop app.' })).toEqual({ text: 'The UNREAL BRIDGE runs in the StruKture desktop app.', tone: 'off' });
    expect(unrealConnLine(st, { on: false, iface: '' }, avail).text).toBe('UNREAL BRIDGE off — pick the show network and switch it on in Settings › UNREAL BRIDGE');
    expect(unrealConnLine(st, { on: false, iface: 'all' }, avail).text).toBe('UNREAL BRIDGE off — switch it on in Settings › UNREAL BRIDGE');
    expect(unrealConnLine(null, prefs, avail)).toEqual({ text: 'starting…', tone: 'wait' });
    expect(unrealConnLine({ ...st, running: false, error: 'port 47930 is already in use' }, prefs, avail)).toEqual({ text: 'not listening — port 47930 is already in use', tone: 'bad' });
    expect(unrealConnLine({ ...st, running: false, error: '' }, prefs, avail).text).toBe('not listening — the port did not open');
    expect(unrealConnLine({ ...st, primary: null }, prefs, avail)).toEqual({ text: 'listening on Ethernet 2 192.168.1.5:47930 — waiting for Unreal', tone: 'wait' });
    expect(unrealConnLine({ ...st, primary: { ...st.primary!, helloAgoSec: 7.6 } }, prefs, avail)).toEqual({ text: '"STAGE-PC" paired — not heard for 8 s', tone: 'wait' });
    // Unreal's own figure in its hello: the status's adds the hello's age
    expect(unrealConnLine({ ...st, primary: { ...st.primary!, helloAgoSec: 0.2, appliedAgoMs: 1400 } }, prefs, avail)).toEqual({ text: '"STAGE-PC" connected — not drawing (the editor is busy)', tone: 'wait' });
    expect(unrealConnLine(st, prefs, avail)).toEqual({ text: 'STAGE-PC · Poptober › /Game/Maps/Main · Unreal 5.8.3 · StruKture Link 1.2.0', tone: 'ok' });
    expect(unrealConnLine({ ...st, primary: { ...st.primary!, fake: true } }, prefs, avail).text).toMatch(/· TEST CLIENT$/);
  });

  it('the strip does not flap while Unreal draws at 60 fps: its hello says 16 ms, the status adds up to a second of hello age', () => {
    const st = golden();
    // 16 ms when it said hello 0.95 s ago: the status reads 966 ms — still drawing
    for (const ago of [0.05, 0.4, 0.7, 0.95]) {
      const p = { ...st.primary!, helloAgoSec: ago, appliedAgoMs: 16 + ago * 1000 };
      expect([ago, unrealConnLine({ ...st, primary: p }, prefs, avail).tone]).toEqual([ago, 'ok']);
      expect(unrealHelloAppliedAgoMs(p)).toBeCloseTo(16, 6);
    }
    expect(unrealHelloAppliedAgoMs({ appliedAgoMs: null, helloAgoSec: 0.2 })).toBeNull();
    expect(unrealHelloAppliedAgoMs({ appliedAgoMs: 100, helloAgoSec: 0.4 })).toBe(0);
  });

  it('the strip says "not drawing" only of an Unreal that applies the lanes and follows (Follow off is not a busy editor)', () => {
    const st = golden();
    const stalled = { ...st.primary!, helloAgoSec: 0.2, appliedAgoMs: 9000 };
    expect(unrealConnLine({ ...st, primary: stalled }, prefs, avail).text).toBe('"STAGE-PC" connected — not drawing (the editor is busy)');
    expect(unrealConnLine({ ...st, primary: { ...stalled, following: false } }, prefs, avail).tone).toBe('ok');
    expect(unrealConnLine({ ...st, primary: { ...stalled, live: false } }, prefs, avail).tone).toBe('ok');
    // TEST LIVE off in StruKture: nothing is drawn on purpose
    expect(unrealConnLine({ ...st, live: false, primary: stalled }, prefs, avail).tone).toBe('ok');
  });

  it('where it listens', () => {
    expect(unrealWhere({ interface: 'all', interfaceName: '' })).toBe('every adapter');
    expect(unrealWhere({ interface: '127.0.0.1', interfaceName: '' })).toBe('this computer');
    expect(unrealWhere({ interface: '192.168.1.5', interfaceName: 'Ethernet 2' })).toBe('Ethernet 2 192.168.1.5');
  });

  it('TEST LIVE: off, not listening, waiting, last heard, not drawing, not following, applied with FEED and APPLIED', () => {
    const st = golden();
    expect(unrealLiveLine(st, false)).toEqual({ text: 'TEST LIVE off', tone: 'off' });
    expect(unrealLiveLine({ ...st, running: false }, true)).toEqual({ text: 'the bridge is not listening', tone: 'bad' });
    expect(unrealLiveLine({ ...st, primary: null }, true)).toEqual({ text: 'waiting for Unreal on Ethernet 2 192.168.1.5:47930', tone: 'wait' });
    expect(unrealLiveLine({ ...st, primary: { ...st.primary!, helloAgoSec: 12.2 } }, true)).toEqual({ text: 'waiting for Unreal — last heard 12 s ago', tone: 'wait' });
    expect(unrealLiveLine({ ...st, primary: { ...st.primary!, appliedAgoMs: 4200 } }, true)).toEqual({ text: 'STAGE-PC · not drawing for 4 s — the editor is busy (a level load, a shader compile or a dialog)', tone: 'bad' });
    expect(unrealLiveLine({ ...st, primary: { ...st.primary!, following: false } }, true)).toEqual({ text: "STAGE-PC · not following — StruKture Link's Follow is off in Unreal", tone: 'wait' });
    // Follow off applies nothing, so its last apply grows old: that is Follow, not a busy editor
    expect(unrealLiveLine({ ...st, primary: { ...st.primary!, following: false, appliedAgoMs: 9000 } }, true)).toEqual({ text: "STAGE-PC · not following — StruKture Link's Follow is off in Unreal", tone: 'wait' });
    // an Unreal that says it does not apply the lanes is never "not drawing"
    expect(unrealLiveLine({ ...st, primary: { ...st.primary!, live: false, appliedAgoMs: 9000 } }, true).text).not.toContain('not drawing');
    expect(unrealLiveLine(st, true)).toEqual({ text: 'STAGE-PC · 5 lanes applied · 1 missing · 60 fps · FEED 0.4 ms · APPLIED 1.2 ms', tone: 'wait' });
    expect(unrealLiveLine({ ...st, primary: { ...st.primary!, missing: [] } }, true).tone).toBe('ok');
    // lanes named for another program are not missing here
    expect(unrealLiveLine(st, true, Infinity, undefined, 0)).toEqual({ text: 'STAGE-PC · 5 lanes applied · 60 fps · FEED 0.4 ms · APPLIED 1.2 ms', tone: 'ok' });
    const paused = unrealLiveLine({ ...st, transport: { ...st.transport, playing: false }, primary: { ...st.primary!, missing: [], appliedErrMs: null, applied: 1 } }, true);
    expect(paused).toEqual({ text: 'STAGE-PC · 1 lane applied · 60 fps · FEED 0.4 ms · APPLIED — · paused with StruKture', tone: 'ok' });
    expect(unrealLiveLine({ ...st, primary: { ...st.primary!, missing: [], appliedErrMs: 40 } }, true).tone).toBe('wait');
    expect(unrealLiveLine({ ...st, primary: { ...st.primary!, missing: [], appliedErrMs: -80 } }, true).tone).toBe('bad');
  });

  it('TEST LIVE: an Unreal that follows but applies none of the lanes (its hello not live) is said so, red, with why — never the healthy line', () => {
    const st = golden();
    const idle = { ...st.primary!, live: false, appliedAgoMs: 9000 };
    expect(unrealLiveLine({ ...st, primary: idle }, true)).toEqual({ text: 'STAGE-PC · applies none of the lanes for 9 s — StruKture Link holds its pose — look at it in Unreal', tone: 'bad' });
    // the lanes of the song that plays are not with the bridge (over 4 MB, or not sent yet): a keys body plays only under its own song
    expect(unrealLiveLine({ ...st, lanes: { ...st.lanes, song: 'song_other' }, primary: idle }, true).text).toBe('STAGE-PC · applies none of the lanes for 9 s — the lanes of the song that plays are not with it (over 4 MB as JSON, or still on their way)');
    expect(unrealLiveLine({ ...st, transport: { ...st.transport, song: '' }, primary: idle }, true).text).toBe('STAGE-PC · applies none of the lanes for 9 s — no song is open in StruKture');
    // never applied since it paired: the time since then
    expect(unrealLiveLine({ ...st, primary: { ...idle, appliedAgoMs: null, pairedAgoSec: 20.2 } }, true).text).toMatch(/^STAGE-PC · applies none of the lanes for 20 s — /);
    // TEST LIVE on for under 3 s: a hello from before it says nothing yet; 3 s and under is a moment (a song switch's held pose)
    expect(unrealLiveLine({ ...st, primary: idle }, true, 800).text).toMatch(/^STAGE-PC · \d+ lanes? applied/);
    expect(unrealLiveLine({ ...st, primary: { ...idle, appliedAgoMs: 3000 } }, true).text).toMatch(/^STAGE-PC · \d+ lanes? applied/);
    expect(unrealIdleMs(idle, 5000)).toBe(5000);
    expect(unrealIdleMs({ ...idle, following: false })).toBeNull();
    expect(unrealIdleMs({ ...idle, live: true })).toBeNull();
  });

  it('TEST LIVE names a test client in every state: it moves nothing', () => {
    const st = golden();
    const fake = { ...st.primary!, fake: true, missing: [] };
    expect(unrealLiveLine({ ...st, primary: fake }, true).text).toBe('STAGE-PC (TEST CLIENT — moves nothing) · 5 lanes applied · 60 fps · FEED 0.4 ms · APPLIED 1.2 ms');
    expect(unrealLiveLine({ ...st, primary: { ...fake, following: false } }, true).text).toBe("STAGE-PC (TEST CLIENT — moves nothing) · not following — StruKture Link's Follow is off in Unreal");
    expect(unrealLiveLine({ ...st, primary: { ...fake, live: false, appliedAgoMs: 9000 } }, true).text).toMatch(/^STAGE-PC \(TEST CLIENT — moves nothing\) · applies none of the lanes for 9 s — /);
  });

  it('the sync tone is a frame, three frames, more', () => {
    expect(unrealSyncTone(16, 60)).toBe('ok');
    expect(unrealSyncTone(-17, 60)).toBe('wait');
    expect(unrealSyncTone(51, 60)).toBe('bad');
    expect(unrealSyncTone(30, 30)).toBe('ok');
    expect(unrealSyncTone(30, null)).toBe('wait');
  });

  it('the clock: the sync quality — best round trip and drift — never the raw offset; or not measured yet (P8)', () => {
    // a real Unreal on this computer: FPlatformTime's 2^24 s base makes the offset -16777216000 ms, which says nothing about sync
    const real = { clock: { offsetMs: -16777216000.04, rttMs: 0.12, samples: 34 } };
    expect(unrealClock(real, { ms: 0.031, overSec: 59.6 })).toEqual({ text: 'CLOCK RTT 0.12 ms · drift 0.03 ms in 60 s', tone: 'ok' });
    expect(unrealClock(real)).toEqual({ text: 'CLOCK RTT 0.12 ms · drift measuring', tone: 'ok' });
    expect(unrealClock(real, { ms: 0, overSec: 2 }).text).toBe('CLOCK RTT 0.12 ms · drift measuring');
    expect(unrealClock(real, { ms: 0.4, overSec: 30 }).text).not.toMatch(/16777216|offset/);
    expect(unrealClock({ clock: { offsetMs: 3, rttMs: 12, samples: 2 } }, { ms: 14.25, overSec: 60 })).toEqual({ text: 'CLOCK RTT 12.0 ms · drift 14.3 ms in 60 s', tone: 'wait' });
    expect(unrealClock({ clock: { offsetMs: 3, rttMs: 30, samples: 2 } }).tone).toBe('bad');
    expect(unrealClock({ clock: { offsetMs: 0, rttMs: 0, samples: 0 } })).toEqual({ text: 'CLOCK not measured yet', tone: 'wait' });
    expect(unrealClock({ clock: null })).toEqual({ text: 'CLOCK not measured yet', tone: 'wait' });
  });

  const REPORT = {
    v: 1, type: 'bakeReport', id: 'u7', ok: true, assetPath: '/Game/StruKture/StruKture_Miss_You', revision: '3', lanesVersion: 'v1a2b3c4d', fps: [30000, 1001], frames: 6140, startTimecode: '00:00:00:00', seconds: 3.2, moods: 'baked',
    audio: { included: true, assetPath: '/Game/StruKture/Audio/MissYou', sha256: '3f9c' }, worst: { laneId: 'kt3', maxError: 4.5e-8, atSec: 27.03 },
    lanes: [{ laneId: 'kt3', lane: 'Cube › Location Z [0..300]', target: 'SM_Cube8 › RelativeLocation.Z', laneKeys: 5, unrealKeys: 19, maxError: 4.5e-8, atSec: 27.03, selfCheck: 'ok' }],
    skipped: [{ laneId: 'kt4', lane: 'Track 4', why: 'names no actor' }],
    selfCheck: { frames: 6140, maxError: 4.5e-8, atSec: 27.03, passed: true, reference: 'keysMoodBaked' }, notes: ['PointLight1 is Static: set the light to Movable, or it will not animate'],
  };

  it('a bake report: the head, against what StruKture plays, each lane, each skip, the audio, the moods it did not read', () => {
    const r = normalizeBakeReport(REPORT);
    const names: Record<string, string> = { kt3: 'Cube Z' };
    const ctx = { laneName: (id: string) => names[id] ?? null, fpsText: '29.97 fps (30000/1001)', moodsWereUp: true, gap: null };
    expect(unrealBakeLines(r, ctx)).toEqual([
      "/Game/StruKture/StruKture_Miss_You — 1 lane baked as 19 keys at 29.97 fps (30000/1001), starting 00:00:00:00; Unreal's self-check against the mood-baked keys: worst under 0.0001 % over 6140 frames — passed; the moods that are up included",
      'against what StruKture plays: the same (no mood clamps inside a segment)',
      'Cube Z: 5 → 19 keys, worst under 0.0001 %',
      'Track 4: not baked — names no actor',
      "the song's audio: /Game/StruKture/Audio/MissYou",
    ]);
    const gap = unrealBakeLines(r, { ...ctx, gap: { worst: 0.004, clampLanes: 2 } });
    expect(gap[1]).toBe('against what StruKture plays: up to 0.40 % — the moods clamp in 2 lanes, where the mood-baked keys are 0.40 % from playback');
    const raw = normalizeBakeReport({ ...REPORT, moods: 'raw', audio: { included: false, why: 'the show runs' }, selfCheck: { ...REPORT.selfCheck, passed: false, reference: 'keys' } });
    const lines = unrealBakeLines(raw, ctx);
    expect(lines[0]).toContain("against the keys: worst under 0.0001 % over 6140 frames — FAILED");
    expect(lines[0]).not.toContain('moods that are up');
    expect(lines).toContain('no audio: the show runs');
    expect(lines.at(-1)).toBe('Unreal baked the keys without the moods — its StruKture Link does not read them yet');
    expect(unrealBakeLines(normalizeBakeReport({ ...REPORT, audio: null }), { ...ctx, moodsWereUp: false }).at(-1)).toBe('no audio');
  });

  it('why Unreal did not bake, and why StruKture refused a connection', () => {
    expect(unrealFailText({ code: 'exists', message: '' })).toBe('a Level Sequence of that name exists');
    expect(unrealFailText({ code: 'stale-lanes', message: '' })).toBe('Unreal did not have these lanes yet — BAKE again in a moment');
    expect(unrealFailText({ code: 'audio-failed', message: 'no decoder' })).toBe("the song's audio did not import: no decoder");
    expect(unrealFailText({ code: 'error', message: 'out of memory' })).toBe('out of memory');
    expect(unrealFailText({ code: 'weird', message: '' })).toBe('Unreal could not bake');
    for (const c of ['auth', 'auth-timeout', 'auth-wait', 'auth-network', 'version', 'busy', 'too-big', 'bad-json']) expect(unrealRefusalText(c).length).toBeGreaterThan(20);
    expect(unrealRefusalText('auth')).toBe('wrong bridge token (copy it again from Settings › UNREAL BRIDGE)');
  });
});

describe('what Unreal reports, read back', () => {
  it('never throws on junk', () => {
    for (const junk of [null, undefined, 7, 'x', [], [1, 2], { actors: 'no', rows: 5, lanes: {} }, { actors: [null, 1, { components: [null, { properties: [null, 3] }] }] }]) {
      expect(() => normalizeInspect(junk, 0)).not.toThrow();
      expect(() => normalizeBindings(junk, 0)).not.toThrow();
      expect(() => normalizeBakeReport(junk)).not.toThrow();
    }
    expect(normalizeBakeReport(null)).toMatchObject({ ok: false, code: '', lanes: [], skipped: [], notes: [], startTimecode: '00:00:00:00', existing: null });
    expect(normalizeBindings({ rows: [{ laneId: 'kt1' }, { lane: 'no id' }] }, 5).rows).toEqual([expect.objectContaining({ laneId: 'kt1', status: 'unbound', lo: 0, hi: 1, value: null, component: null })]);
  });

  it('flattens 2.11: each property with its component; values as numbers', () => {
    const r = normalizeInspect({
      id: 'u5', ok: true, project: 'Poptober', level: '/Game/Maps/Main', levelVersion: '7', truncated: false, propertiesListed: 3, propertiesMatching: 3,
      actors: [{ name: 'SM_Cube8', label: 'Cube 8', class: 'StaticMeshActor', path: '/Game/X.SM_Cube8', mobility: 'Movable', hidden: false, components: [
        { name: 'StaticMeshComponent0', class: 'StaticMeshComponent', root: true, properties: [
          { name: 'Location Z', path: 'RelativeLocation.Z', type: 'float', value: 120.0, lo: null, hi: null, suggested: [-400, 400], integer: false, keyable: true, units: 'cm', ambiguous: false, note: '' },
          { name: 'Visible', type: 'bool', value: true },
          { name: 'Mode', type: 'enum', value: 'Fast' },
        ] }] }],
    }, 1234, { origin: 'request', fake: false });
    expect(r).toMatchObject({ id: 'u5', project: 'Poptober', level: '/Game/Maps/Main', levelVersion: '7', at: 1234, fake: false });
    expect(r.actors[0].properties.map((p) => [p.component, p.name, p.value])).toEqual([['StaticMeshComponent0', 'Location Z', 120], ['StaticMeshComponent0', 'Visible', 1], ['StaticMeshComponent0', 'Mode', null]]);
    expect(r.actors[0].properties[0].suggested).toEqual([-400, 400]);
  });
});
