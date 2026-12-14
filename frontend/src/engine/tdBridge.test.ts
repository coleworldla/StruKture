import { beforeEach, describe, expect, it } from 'vitest';
import { useApp, type Song } from '@/store/app';
import { defaultSettings, useSettings } from '@/settings/settings';
import type { Analysis } from './analysis';
import { allSongData, E, setActiveSong, songDataFor, type KfTrack } from './state';
import { applySongWork, projectSongOf } from './projectApply';
import { songContext } from './lightactStore';
import { songContextFor } from './songContext';
import { captureSnapshot } from './lightactExport';
import { fakeComp, fakeFloat } from '@/test/tdHost';
import type { TdInspect, TdPar, TdSceneSummary } from './tdProtocol';
import {
  parseTdLaneName, resolveOpPath, resolveTdBindings, resolveTdLaneName, sanitizeTdRecord, tdBakeVersion, tdLaneLabel, tdLaneName, tdGpuOf, tdGpuSceneOf, tdLaneParWord, tdMergeSceneOverlaps, tdOutputOf, tdParLabel, tdPreviewOf,
  tdInsideComp, tdRepointName, tdRepointPlan, tdSceneLengths, tdSceneState, tdShortLaneName, tdShowRunning,
  type TdBinding, type TdSongRecord,
} from './tdBridge';
import type { TdStatus } from './tdProtocol';

const lane = (id: string, name: string): KfTrack => ({ id, name, addr: '', color: '#fff', smooth: false, keys: [[0, 0, 'linear'], [8, 1, 'linear']] });
const binding = (o: Partial<TdBinding> = {}): TdBinding => ({ id: 'b1', laneId: 'k1', op: '/project1/scene/geo1', par: 'tx', kind: 'float', lo: -2, hi: 2, ...o });
const song = (o: Partial<Song> = {}): Song => ({ id: 's1', name: 'Paper Moons', dur: 20, bpm: 120, nEv: 0, tcOffset: '01:00:00:00', source: 'x.wav', jobs: {} as Song['jobs'], ...o });
const held = (o: Partial<TdSceneSummary> = {}): TdSceneSummary => ({
  id: 's1', name: 'Paper Moons', order: 0, startTc: '01:00:00:00', startSec: 3600, length: 20, rate: 60, sceneComp: '/project1/scenes/paper_moons', target: '/project1/scene',
  bakeVersion: 'v1', bakedAt: '', baker: 'strukture.td-bake.1', worstError: 0, channels: 1, keys: 4, thumb: false, thumbAt: null, editedInTd: false, missing: [], ...o,
});
const stamp = (o: Partial<NonNullable<TdSongRecord['bake']>> = {}) => ({ version: 'v1', at: '2026-12-13T10:00:00Z', channels: 1, keys: 4, worstError: 0, startTc: '01:00:00:00', verified: true, ...o });

/** an inspected target with geo1 (tx a float, display a toggle, a pulse) and a light under it */
function inspects(): Map<string, TdInspect> {
  const pulse: TdPar = { ...fakeFloat('reset', {}), style: 'Pulse', kind: null, drivable: false, reason: 'a pulse is pressed, not driven' };
  const toggle: TdPar = { ...fakeFloat('display', {}), style: 'Toggle', kind: 'toggle', normMin: 0, normMax: 1 };
  const geo = fakeComp('/project1/scene/geo1', [fakeFloat('tx', { normMin: -5, normMax: 5 }), toggle, pulse], []);
  const scene = fakeComp('/project1/scene', [fakeFloat('opacity', {})], [{ path: '/project1/scene/geo1', name: 'geo1', type: 'geometryCOMP' }, { path: '/project1/scene/light1', name: 'light1', type: 'lightCOMP' }]);
  return new Map([[scene.path, scene], [geo.path, geo]]);
}

describe('lane names', () => {
  it('lane names round-trip', () => {
    const name = tdLaneName('/project1/geo1', 'Tx', -2, 2);
    expect(name).toBe('/project1/geo1 › Tx [-2..2]');
    expect(parseTdLaneName(name)).toEqual({ op: '/project1/geo1', par: 'Tx', range: [-2, 2] });
    expect(parseTdLaneName('geo1 > rx')).toEqual({ op: 'geo1', par: 'rx', range: null });
    expect(parseTdLaneName(tdLaneName('geo1', 'scale', 0.1, 1e-7))).toEqual({ op: 'geo1', par: 'scale', range: [0.1, 1e-7] });
  });

  it('a par label containing › is not split twice', () => {
    expect(parseTdLaneName('geo1 › A › B [0..1]')).toBeNull();
    expect(parseTdLaneName('Speed')).toBeNull();
    expect(parseTdLaneName('geo1/box1 › tx')).toEqual({ op: 'geo1/box1', par: 'tx', range: null });
    expect(parseTdLaneName(' › tx')).toBeNull();
  });

  it('bare names resolve against the target', () => {
    expect(resolveOpPath('/project1/other/geo2', '/project1/scene')).toBe('/project1/other/geo2');
    expect(resolveOpPath('geo1', '/project1/scene')).toBe('/project1/scene/geo1');
    expect(resolveOpPath('scene', '/project1/scene')).toBe('/project1/scene');
    expect(resolveOpPath('geo1/box1', '/project1/scene/')).toBe('/project1/scene/geo1/box1');
    expect(resolveOpPath('geo1', null)).toBeNull();
    expect(resolveOpPath('/project1/geo1', null)).toBe('/project1/geo1');
  });

  it('short names: the scene COMP\'s name, a path under it, the parameter\'s label — never absolute, never a range', () => {
    const sc = '/project1/scenes/scene_a';
    expect(tdShortLaneName(sc, 'Hue', sc, '/project1/scene')).toBe('scene_a › Hue');
    expect(tdShortLaneName(`${sc}/noise`, 'Period', `${sc}/`, null)).toBe('scene_a › noise › Period');
    expect(tdShortLaneName(`${sc}/geo1/noise1`, 'Period', sc, null)).toBe('scene_a › geo1/noise1 › Period');
    // outside the scene COMP: by its path under the TARGET (the target by its own name), else its own name
    expect(tdShortLaneName('/project1/scene/geo1', 'tx', sc, '/project1/scene')).toBe('geo1 › tx');
    expect(tdShortLaneName('/project1/scene', 'opacity', sc, '/project1/scene')).toBe('scene › opacity');
    expect(tdShortLaneName('/project1/other/level1', 'opacity', sc, '/project1/scene')).toBe('level1 › opacity');
    // a song without a scene COMP
    expect(tdShortLaneName('/project1/scene/geo1', 'tx', null, '/project1/scene')).toBe('geo1 › tx');
  });

  it('short names resolve against the song\'s scene COMP; the long form still resolves; a first part that is the scene COMP\'s name wins', () => {
    const sc = '/project1/scenes/scene_a';
    expect(resolveTdLaneName('scene_a › Hue', sc, '/project1/scene')).toEqual({ path: sc, par: 'Hue', range: null });
    expect(resolveTdLaneName('scene_a › noise › Period', sc, null)).toEqual({ path: `${sc}/noise`, par: 'Period', range: null });
    expect(resolveTdLaneName('scene_a › geo1 › noise1 › Period [0..4]', sc, null)).toEqual({ path: `${sc}/geo1/noise1`, par: 'Period', range: [0, 4] });
    expect(resolveTdLaneName('scene_a › geo1/noise1 › Period', sc, null)).toEqual({ path: `${sc}/geo1/noise1`, par: 'Period', range: null });
    // the long form, as before
    expect(resolveTdLaneName('geo1 › tx [-2..2]', sc, '/project1/scene')).toEqual({ path: '/project1/scene/geo1', par: 'tx', range: [-2, 2] });
    expect(resolveTdLaneName('/project1/other/level1 › opacity', sc, null)).toEqual({ path: '/project1/other/level1', par: 'opacity', range: null });
    expect(resolveTdLaneName('scene › opacity', sc, '/project1/scene')).toEqual({ path: '/project1/scene', par: 'opacity', range: null });
    // the scene COMP's own name beats a COMP of that name under the TARGET
    expect(resolveTdLaneName('scene_a › tx', sc, '/project1/scene')!.path).toBe(sc);
    // three parts that do not start with the scene COMP's name, no scene COMP for a short name, or no parts: nothing
    expect(resolveTdLaneName('geo1 › noise › Period', sc, '/project1/scene')).toBeNull();
    expect(resolveTdLaneName('scene_a › noise › Period', null, null)).toBeNull();
    expect(resolveTdLaneName('Speed', sc, '/project1/scene')).toBeNull();
    expect(resolveTdLaneName('scene_a › ', sc, null)).toBeNull();
    expect(tdLaneParWord('scene_a › noise › Period')).toBe('Period');
    expect(tdLaneParWord('geo1 › tx [-2..2]')).toBe('tx');
    expect(tdLaneParWord('Speed')).toBe('Speed');
  });

  it('a label two parameters share, or one that reads as a separator or a range, takes the parameter\'s name', () => {
    const pars = [{ name: 'tx', label: 'Translate' }, { name: 'ty', label: 'Translate' }, { name: 'hue', label: 'Hue' }, { name: 'gt', label: 'a > b' }, { name: 'bare', label: '' }];
    expect(pars.map((p) => tdParLabel(p, pars))).toEqual(['Translate (tx)', 'Translate (ty)', 'Hue', 'gt', 'bare']);
  });

  it('the output resolution, as the title bar says it, and its shape', () => {
    const st = (output: unknown) => ({ output } as unknown as TdStatus);
    expect(tdOutputOf(st({ w: 1920, h: 1080, aspect: 1.7778, fit: 'fill' }))).toEqual({ w: 1920, h: 1080, ratio: 1920 / 1080, label: '1920×1080 · 16:9', fit: 'fill' });
    expect(tdOutputOf(st({ w: 1080, h: 1920 }))!.label).toBe('1080×1920 · 9:16');
    expect(tdOutputOf(st({ w: 3840, h: 1080, aspect: '32:9' }))!.label).toBe('3840×1080 · 32:9');
    expect(tdOutputOf(st({ w: 1366, h: 768 }))!.label).toBe('1366×768 · 1.78:1');
    expect(tdOutputOf(st(undefined))).toBeNull();
    expect(tdOutputOf(st({ w: 0, h: 1080 }))).toBeNull();
    expect(tdOutputOf(null)).toBeNull();
  });

  it('the GPU readout: load, VRAM and temperature; hot at load 90 %, VRAM 90 % or 85 °C, with why; none from an older component', () => {
    const gpu = (card: unknown, scenes: unknown[] = []) => ({ gpu: { controlCook: true, unload: true, method: 'progressive', budgetMs: 2, prerollSec: 4, delayFrames: 2, scenes, card } } as unknown as TdStatus);
    const card = { name: 'Test Card', source: 'nvml', loadPct: 52.4, vramUsedGb: 6.2, vramTotalGb: 23.9, tempC: 62, powerW: 180 };
    expect(tdGpuOf(gpu(card))).toMatchObject({ label: 'GPU 52% · 6.2/23.9 GB · 62°C', hot: false, why: [], name: 'Test Card', source: 'nvml', powerW: 180 });
    expect(tdGpuOf(gpu({ ...card, loadPct: 90 }))).toMatchObject({ hot: true, why: ['load 90 %'] });
    expect(tdGpuOf(gpu({ ...card, vramUsedGb: 21.6 }))).toMatchObject({ hot: true, why: ['VRAM 21.6 of 23.9 GB'] });
    expect(tdGpuOf(gpu({ ...card, tempC: 85, loadPct: 89.9 }))).toMatchObject({ hot: true, why: ['85 °C'] });
    // figures it does not have are left out
    expect(tdGpuOf(gpu({ name: 'x', source: 'td', loadPct: null, vramUsedGb: 3, vramTotalGb: null, tempC: null, powerW: null }))!.label).toBe('GPU');
    expect(tdGpuOf(gpu(null))).toBeNull();
    expect(tdGpuOf({} as TdStatus)).toBeNull();
    expect(tdGpuOf(null)).toBeNull();
  });

  it('a scene COMP\'s GPU state by its path: LIVE 25 MB, UNLOADED; nothing for one TouchDesigner does not list', () => {
    const st = (scenes: unknown) => ({ gpu: { controlCook: true, unload: true, method: 'immediate', budgetMs: 2, prerollSec: 4, delayFrames: 2, scenes, card: null } } as unknown as TdStatus);
    const s = st([
      { comp: '/project1/scenes/paper_moons/', state: 'live', mem_mb: 25.2 }, { comp: '/project1/scenes/night_signal', state: 'unloaded', mem_mb: 0 },
      { comp: '/project1/scenes/glass_harbor', state: 'preroll', mem_mb: 1536 }, { comp: '/project1/scenes/low_tide', state: 'tail', mem_mb: null },
      { comp: '/project1/scenes/odd', state: 'sideways', mem_mb: 4 },
    ]);
    expect(tdGpuSceneOf(s, '/project1/scenes/paper_moons')).toEqual({ state: 'live', mb: 25.2, label: 'LIVE 25 MB' });
    expect(tdGpuSceneOf(s, '/project1/scenes/night_signal')!.label).toBe('UNLOADED');
    expect(tdGpuSceneOf(s, '/project1/scenes/glass_harbor')!.label).toBe('PRE-ROLL 1.5 GB');
    expect(tdGpuSceneOf(s, '/project1/scenes/low_tide')).toEqual({ state: 'tail', mb: null, label: 'TAIL' });
    expect(tdGpuSceneOf(s, '/project1/scenes/odd')).toBeNull();
    expect(tdGpuSceneOf(s, '/project1/scenes/gone')).toBeNull();
    expect(tdGpuSceneOf(s, null)).toBeNull();
    expect(tdGpuSceneOf({} as TdStatus, '/project1/scenes/paper_moons')).toBeNull();
  });

  it('scene COMP overlaps: StruKture\'s own and TouchDesigner\'s together, set-list songs only, each once', () => {
    const ids = new Set(['a', 'b', 'c', 'd']);
    const st = (sceneOverlaps: unknown) => ({ sceneOverlaps } as unknown as TdStatus);
    expect(tdMergeSceneOverlaps([{ outer: 'a', inner: ['b'] }], st([{ song: 'a', comp: '/p/a', contains: ['b', 'c'] }, { song: 'd', comp: '/p/d', contains: ['zz', 'b'] }]), ids))
      .toEqual([{ outer: 'a', inner: ['b', 'c'] }, { outer: 'd', inner: ['b'] }]);
    // an older component (none), a malformed entry, a song not in the set list, itself
    expect(tdMergeSceneOverlaps([{ outer: 'a', inner: ['b'] }], {} as TdStatus, ids)).toEqual([{ outer: 'a', inner: ['b'] }]);
    expect(tdMergeSceneOverlaps([], st([{ song: 'a' }, null, { song: 'zz', comp: '/p', contains: ['a'] }, { song: 'b', comp: '/p/b', contains: ['b', 7] }]), ids)).toEqual([]);
    expect(tdMergeSceneOverlaps([], null, ids)).toEqual([]);
  });
});

describe('bindings', () => {
  const record = (o: Partial<TdSongRecord> = {}): TdSongRecord => ({ target: '/project1/scene', bindings: [], ...o });

  it('a saved binding beats a name', () => {
    const lanes = [lane('k1', 'geo1 › tx [0..1]')];
    const r = resolveTdBindings(record({ bindings: [binding({ par: 'display', kind: 'toggle', lo: 0, hi: 1 })] }), lanes, inspects());
    expect(r.rows).toHaveLength(1);
    expect(r.rows[0].from).toBe('saved');
    expect(r.rows[0].binding.par).toBe('display');
    expect(r.rows[0].problem).toBeUndefined();
  });

  it('a lane named after a par binds by name, its range from the name or the par', () => {
    const lanes = [lane('k1', 'geo1 › tx [-1..3]'), lane('k2', 'geo1 › tx'), lane('k3', 'geo1 › display')];
    const r = resolveTdBindings(record(), lanes, inspects());
    expect(r.rows.map((x) => [x.binding.id, x.from, x.binding.op, x.binding.kind, x.binding.lo, x.binding.hi])).toEqual([
      ['name:k1', 'name', '/project1/scene/geo1', 'float', -1, 3],
      ['name:k2', 'name', '/project1/scene/geo1', 'float', -5, 5],
      ['name:k3', 'name', '/project1/scene/geo1', 'toggle', 0, 1],
    ]);
    expect(r.unmatched).toEqual([]);
  });

  it('unmatched lists lanes that bind to nothing; a name bound to an operator TouchDesigner is known not to have is a row', () => {
    const lanes = [lane('k1', 'Speed'), lane('k2', 'geo9 › tx'), lane('k3', 'geo1 › tx')];
    const r = resolveTdBindings(record(), lanes, inspects());
    expect(r.unmatched).toEqual(['Speed']);
    // geo9 is not under the inspected TARGET: a bound lane TouchDesigner cannot take (the bake leaves it out and names it)
    expect(r.rows.map((x) => [x.lane.id, x.problem])).toEqual([['k2', 'no-op'], ['k3', undefined]]);
    // without a target a bare name binds to nothing either
    expect(resolveTdBindings(record({ target: undefined }), lanes, inspects()).unmatched).toEqual(['Speed', 'geo9 › tx', 'geo1 › tx']);
  });

  it('a menu whose entries changed in TouchDesigner since the LINK is a problem', () => {
    const menu: TdPar = { ...fakeFloat('mode', {}), style: 'Menu', kind: 'menu', menuNames: ['calm', 'drop', 'outro'] };
    const map = inspects();
    map.set('/project1/scene/geo1', fakeComp('/project1/scene/geo1', [menu], []));
    const b = binding({ par: 'mode', kind: 'menu', lo: 0, hi: 1, menu: ['calm', 'drop'] });
    expect(resolveTdBindings(record({ bindings: [b] }), [lane('k1', 'a')], map).rows[0].problem).toBe('menu');
    expect(resolveTdBindings(record({ bindings: [{ ...b, menu: ['calm', 'drop', 'outro'] }] }), [lane('k1', 'a')], map).rows[0].problem).toBeUndefined();
  });

  it('a non-drivable par is a problem, not a binding', () => {
    const r = resolveTdBindings(record(), [lane('k1', 'geo1 › reset'), lane('k2', 'geo1 › nothere')], inspects());
    expect(r.rows.map((x) => x.problem)).toEqual(['not-drivable', 'no-par']);
    // saved bindings to an op that is gone, a par of another kind
    const saved = resolveTdBindings(record({ bindings: [binding({ laneId: 'k1', op: '/project1/scene/geo7' }), binding({ id: 'b2', laneId: 'k2', par: 'display', kind: 'float' })] }), [lane('k1', 'a'), lane('k2', 'b')], inspects());
    expect(saved.rows.map((x) => x.problem)).toEqual(['no-op', 'kind']);
    // nothing inspected yet: nothing known to be wrong
    expect(resolveTdBindings(record({ bindings: [binding()] }), [lane('k1', 'a')], new Map()).rows[0].problem).toBeUndefined();
  });

  it('unnamed lanes go by their display name ("Track N"), two of them never alike', () => {
    const lanes = [lane('k1', ''), lane('k2', 'geo1 › tx'), lane('k3', '  ')];
    const r = resolveTdBindings(record({ bindings: [binding({ laneId: 'k3', par: 'display', kind: 'toggle', lo: 0, hi: 1 })] }), lanes, inspects());
    expect(r.unmatched).toEqual(['Track 1']);
    expect(r.rows.map((x) => [x.lane.id, x.label])).toEqual([['k2', 'geo1 › tx'], ['k3', 'Track 3']]);
    expect([tdLaneLabel(lanes, 'k1'), tdLaneLabel(lanes, 'k2'), tdLaneLabel(lanes, 'k3'), tdLaneLabel(lanes, 'gone')]).toEqual(['Track 1', 'geo1 › tx', 'Track 3', 'gone']);
    expect(resolveTdBindings(record({ target: undefined }), lanes, inspects()).unmatched).toEqual(['Track 1', 'geo1 › tx', 'Track 3']);
  });

  it('short names bind by themselves against each song\'s own scene COMP: two songs\' COMPs of one name are two', () => {
    const map = inspects();
    const a = fakeComp('/project1/scenes/scene_a', [fakeFloat('hue', { label: 'Hue', normMax: 2 }), fakeFloat('tx', { label: 'Translate' }), fakeFloat('ty', { label: 'Translate', normMin: -1 })], []);
    const other = fakeComp('/project1/backup/scene_a', [fakeFloat('hue', { label: 'Hue', normMax: 9 })], []);
    const noise = fakeComp('/project1/scenes/scene_a/noise', [fakeFloat('period', { label: 'Period', normMax: 4 })], []);
    for (const x of [a, other, noise]) map.set(x.path, x);
    const lanes = [lane('k1', 'scene_a › Hue'), lane('k2', 'scene_a › Translate (ty)'), lane('k3', 'scene_a › noise › Period')];
    const one = resolveTdBindings(record({ sceneComp: a.path }), lanes, map);
    expect(one.rows.map((x) => [x.from, x.binding.op, x.binding.par, x.binding.lo, x.binding.hi, x.problem])).toEqual([
      ['name', a.path, 'hue', 0, 2, undefined], ['name', a.path, 'ty', -1, 1, undefined], ['name', noise.path, 'period', 0, 4, undefined],
    ]);
    // the same lane names in a song whose scene COMP has the same name elsewhere
    const two = resolveTdBindings(record({ sceneComp: other.path }), [lane('k1', 'scene_a › Hue')], map);
    expect(two.rows.map((x) => [x.binding.op, x.binding.hi])).toEqual([[other.path, 9]]);
  });
});

describe('a song given another scene COMP', () => {
  const from = '/project1/scenes/paper_moons';
  const to = '/project1/scenes/paper_v2';
  const record = (bindings: TdBinding[] = []): TdSongRecord => ({ sceneComp: from, target: from, bindings });
  const tracks = () => [
    lane('k1', 'paper_moons › Hue'), lane('k2', 'paper_moons › geo1 › tx [-2..2]'), lane('k3', 'Glow'), lane('k4', `${from}/geo1 › ty`), lane('k5', 'Dimmer'), lane('k6', 'Fov'),
  ];
  const saved = [
    binding({ id: 'b3', laneId: 'k3', op: `${from}/glow1`, par: 'amount', lo: 0, hi: 1 }),
    binding({ id: 'b5', laneId: 'k5', op: '/project1/lights/l1', par: 'dimmer', lo: 0, hi: 1 }),
    binding({ id: 'b6', laneId: 'k6', op: `${from}/cam1`, par: 'fov', lo: 0, hi: 1 }),
  ];
  /** what TouchDesigner lists under both COMPs; the new camera has no fov */
  const listed = () => {
    const m = new Map<string, TdInspect>();
    for (const root of [from, to]) {
      m.set(root, fakeComp(root, [fakeFloat('Hue')], [{ path: `${root}/geo1`, name: 'geo1', type: 'geometryCOMP' }, { path: `${root}/glow1`, name: 'glow1', type: 'glowTOP' }, { path: `${root}/cam1`, name: 'cam1', type: 'cameraCOMP' }]));
      m.set(`${root}/geo1`, fakeComp(`${root}/geo1`, [fakeFloat('tx', { normMin: -5, normMax: 5 }), fakeFloat('ty')]));
      m.set(`${root}/glow1`, fakeComp(`${root}/glow1`, [fakeFloat('amount')]));
      m.set(`${root}/cam1`, fakeComp(`${root}/cam1`, root === from ? [fakeFloat('fov')] : []));
    }
    return m;
  };

  it('tdInsideComp: the COMP itself or under it, never a name that only starts the same', () => {
    expect(tdInsideComp('/a/b', '/a/b')).toBe(true);
    expect(tdInsideComp('/a/b/c/d', '/a/b/')).toBe(true);
    expect(tdInsideComp('/a/bc', '/a/b')).toBe(false);
    expect(tdInsideComp('/x', '/')).toBe(true);
  });

  it('tdRepointName: StruKture\'s short and long names follow the new COMP; a name of the user\'s own stays', () => {
    expect(tdRepointName('paper_moons › Hue', from, to, from, to)).toBe('paper_v2 › Hue');
    expect(tdRepointName('paper_moons › geo1 › tx [-2..2]', from, to, `${from}/geo1`, `${to}/geo1`)).toBe('paper_v2 › geo1 › tx [-2..2]');
    expect(tdRepointName(`${from}/geo1 › ty`, from, to, `${from}/geo1`, `${to}/geo1`)).toBe(`${to}/geo1 › ty`);
    expect(tdRepointName('Glow', from, to, `${from}/glow1`, `${to}/glow1`)).toBeNull();
    expect(tdRepointName('Hue of the moon', from, to, from, to)).toBeNull();
    // the scene COMP renamed to the same name elsewhere: the short name does not change
    expect(tdRepointName('paper_moons › Hue', from, '/project1/v2/paper_moons', from, '/project1/v2/paper_moons')).toBeNull();
  });

  it('every lane bound inside the old COMP moves to the same path under the new one, checked; one whose parameter is not there stays, said; one outside is not touched', () => {
    const plan = tdRepointPlan(record(saved), tracks(), from, to, listed(), new Set());
    expect(plan.moves.map((m) => [m.label, m.to, m.par, m.checked, m.rename ?? null, m.bind?.op ?? null])).toEqual([
      ['paper_moons › Hue', to, 'Hue', true, 'paper_v2 › Hue', null],
      ['paper_moons › geo1 › tx [-2..2]', `${to}/geo1`, 'tx', true, 'paper_v2 › geo1 › tx [-2..2]', null],
      ['Glow', `${to}/glow1`, 'amount', true, null, `${to}/glow1`],
      [`${from}/geo1 › ty`, `${to}/geo1`, 'ty', true, `${to}/geo1 › ty`, null],
    ]);
    expect(plan.left).toEqual([{ laneId: 'k6', label: 'Fov', op: `${from}/cam1`, par: 'fov', reason: `${to}/cam1 has no parameter fov` }]);
    expect(plan.moves.some((m) => m.laneId === 'k5') || plan.left.some((m) => m.laneId === 'k5')).toBe(false);
  });

  it('TouchDesigner not asked: the lanes move unchecked; an operator it says it does not have keeps the lane on the old one', () => {
    const plan = tdRepointPlan(record(saved), tracks(), from, to, new Map(), new Set([`${to}/cam1`]));
    expect(plan.moves.map((m) => [m.laneId, m.checked])).toEqual([['k1', false], ['k2', false], ['k3', false], ['k4', false]]);
    expect(plan.left.map((l) => [l.laneId, l.reason])).toEqual([['k6', `TouchDesigner has no operator ${to}/cam1`]]);
  });

  it('a TARGET in the old scene COMP moves with it, and the lanes named under it follow by themselves; one TouchDesigner does not have stays', () => {
    const r: TdSongRecord = { sceneComp: from, target: `${from}/geo1`, bindings: [] };
    const plan = tdRepointPlan(r, [lane('k1', 'geo1 › tx'), lane('k2', 'geo1 › ty')], from, to, listed(), new Set());
    expect(plan.target).toEqual({ from: `${from}/geo1`, to: `${to}/geo1`, checked: true });
    expect(plan.moves.map((m) => [m.laneId, m.to, m.checked, m.bind ?? null, m.rename ?? null])).toEqual([['k1', `${to}/geo1`, true, null, null], ['k2', `${to}/geo1`, true, null, null]]);
    // TouchDesigner away: moved unchecked
    expect(tdRepointPlan(r, [lane('k1', 'geo1 › tx')], from, to, new Map(), new Set()).target).toEqual({ from: `${from}/geo1`, to: `${to}/geo1`, checked: false });
    // the new COMP has no geo1: the TARGET stays, and so does the lane (stored where it is, TouchDesigner listed it)
    const noGeo = listed();
    noGeo.delete(`${to}/geo1`);
    const gone = tdRepointPlan(r, [lane('k1', 'geo1 › tx')], from, to, noGeo, new Set([`${to}/geo1`]));
    expect(gone.target).toEqual({ from: `${from}/geo1`, to: `${to}/geo1`, checked: true, reason: `TouchDesigner has no operator ${to}/geo1` });
    expect(gone.left).toEqual([expect.objectContaining({ laneId: 'k1', op: `${from}/geo1`, bind: expect.objectContaining({ op: `${from}/geo1`, par: 'tx' }) })]);
    // a TARGET outside the old COMP stays
    expect(tdRepointPlan({ ...r, target: '/project1/scene' }, [], from, to, listed(), new Set()).target).toBeUndefined();
  });

  it('a lane bound by an operator name under a TARGET outside the old COMP is stored at its new operator when TouchDesigner listed the old one, else left and said', () => {
    const r: TdSongRecord = { sceneComp: from, target: '/project1/scenes', bindings: [] };
    const known = tdRepointPlan(r, [lane('k1', 'paper_moons/geo1 › tx')], from, to, listed(), new Set());
    expect(known.target).toBeUndefined();
    expect(known.moves).toEqual([expect.objectContaining({ laneId: 'k1', to: `${to}/geo1`, bind: expect.objectContaining({ op: `${to}/geo1`, par: 'tx' }) })]);
    const unknown = tdRepointPlan({ ...r, target: '/project1' }, [lane('k1', 'scenes › tx')], from, to, new Map(), new Set());
    expect(unknown.moves).toEqual([]);
    expect(unknown.left).toEqual([]);
    const notRead = tdRepointPlan(r, [lane('k1', 'paper_moons/geo1 › tx')], from, to, new Map(), new Set());
    expect(notRead.left.map((l) => l.reason)).toEqual([`it is bound by its name under the TARGET and ${from}/geo1 was not read from TouchDesigner — LINK it under the new scene COMP`]);
  });

  it('nothing moves to or from the root, or to the same COMP', () => {
    expect(tdRepointPlan(record(saved), tracks(), from, '/', listed(), new Set()).moves).toEqual([]);
    expect(tdRepointPlan(record(saved), tracks(), from, `${from}/`, listed(), new Set()).moves).toEqual([]);
  });

  it('a short name that is also an operator under the TARGET binds there, as before the short names, and says it reads two ways', () => {
    const r: TdSongRecord = { sceneComp: '/project1/scenes/geo1', target: '/project1/scene', bindings: [] };
    const { rows } = resolveTdBindings(r, [lane('k1', 'geo1 › tx')], inspects());
    expect(rows[0].binding.op).toBe('/project1/scene/geo1');
    expect(rows[0].alt).toBe('/project1/scenes/geo1');
    // TouchDesigner did not list the TARGET's: the short reading, nothing said
    const { rows: plain } = resolveTdBindings(r, [lane('k1', 'geo1 › tx')], new Map());
    expect(plain[0].binding.op).toBe('/project1/scenes/geo1');
    expect(plain[0].alt).toBeUndefined();
  });
});

describe('scene state', () => {
  const rec = (o: Partial<TdSongRecord> = {}): TdSongRecord => ({ bindings: [binding()], bake: stamp(), ...o });

  it('states: NOT IN SET LIST, NO LANES, NOT BAKED, STALE (version, unverified, start TC, rate), BAKED', () => {
    expect(tdSceneState(null, rec(), held(), 'v1')).toBe('NOT IN SET LIST');
    expect(tdSceneState(song(), rec({ bindings: [] }), held(), null)).toBe('NO LANES');
    expect(tdSceneState(song(), rec(), undefined, 'v1')).toBe('NOT BAKED');
    expect(tdSceneState(song(), rec(), held(), 'v2')).toBe('STALE');
    expect(tdSceneState(song(), rec({ bake: stamp({ verified: false }) }), held(), 'v1')).toBe('STALE');
    expect(tdSceneState(song(), rec({ bake: undefined }), held(), 'v1')).toBe('STALE');
    expect(tdSceneState(song({ tcOffset: '01:05:00:00' }), rec(), held(), 'v1')).toBe('STALE');
    expect(tdSceneState(song(), rec(), held(), 'v1', 50)).toBe('STALE');
    expect(tdSceneState(song(), rec(), held(), 'v1', 60)).toBe('BAKED');
    expect(tdSceneState(song(), rec(), held(), 'v1')).toBe('BAKED');
    // a stamp of another bake than the one TouchDesigner holds is not its verification
    expect(tdSceneState(song(), rec({ bake: stamp({ version: 'v0' }) }), held(), 'v1')).toBe('STALE');
  });

  it('INCOMPLETE: a bake that left bound lanes out is never BAKED; a length other than the set list\'s is STALE', () => {
    const left = rec({ bake: stamp({ verified: false, leftOut: [{ lane: 'geo1 › ty', reason: 'geo1 has no parameter ty' }] }) });
    expect(tdSceneState(song(), left, held(), 'v1')).toBe('INCOMPLETE');
    // what else is out of date comes first: BAKE again either way
    expect(tdSceneState(song(), left, held(), 'v2')).toBe('STALE');
    // the set list ends the song at 20 s (its end, or the next song's Start TC): TouchDesigner holds 20
    expect(tdSceneState(song(), rec(), held(), 'v1', 60, 20)).toBe('BAKED');
    expect(tdSceneState(song(), rec(), held({ length: 30 }), 'v1', 60, 20)).toBe('STALE');
    expect(tdSceneState(song(), rec(), held({ length: null }), 'v1', 60, 20)).toBe('STALE');
    // a length the set list does not know (no duration): nothing to compare
    expect(tdSceneState(song(), rec(), held({ length: 30 }), 'v1', 60, null)).toBe('BAKED');
  });

  it('lengths end at the song\'s end or the next set-list Start TC, whichever comes first', () => {
    const songs = [
      { id: 'a', tcOffset: '01:00:00:00', dur: 200 },
      { id: 'b', tcOffset: '01:02:00:00', dur: 300 },
      { id: 'c', tcOffset: '01:10:00:00', dur: 100 },
      { id: 'd', tcOffset: '01:20:00:00', dur: null },
    ];
    expect(tdSceneLengths(songs, '30')).toEqual({ a: 120, b: 300, c: 100, d: null });
  });

  it('whether TouchDesigner plays the show, and the preview it reports', () => {
    const st = (clock: Partial<TdStatus['clock']> & { playing?: boolean }, extra: object = {}) => ({ clock: { source: 'timecode', state: 'LOST', held: false, tc: null, fps: '30', seconds: null, dropouts: 0, ...clock }, ...extra }) as unknown as TdStatus;
    expect(tdShowRunning(null)).toBe(false);
    expect(tdShowRunning(st({ state: 'LOCKED' }))).toBe(true);
    expect(tdShowRunning(st({ state: 'LOCKED', held: true }))).toBe(false);
    expect(tdShowRunning(st({ state: 'FREEWHEEL' }))).toBe(true);
    expect(tdShowRunning(st({ state: 'LOST' }))).toBe(false);
    expect(tdShowRunning(st({ source: 'artnet' as never, state: 'LOCKED' }))).toBe(true);
    expect(tdShowRunning(st({ source: 'internal' as never, state: 'INTERNAL', playing: true }))).toBe(true);
    expect(tdShowRunning(st({ source: 'internal' as never, state: 'INTERNAL', playing: false }))).toBe(false);
    expect(tdPreviewOf(st({}))).toBeNull();
    expect(tdPreviewOf(st({}, { preview: null }))).toBeNull();
    expect(tdPreviewOf(st({}, { preview: { id: 's1', time: 5, playing: false } }))).toEqual({ id: 's1', time: 5, playing: false });
  });

  it('bake version ignores capturedAt and the Start TC (SEND TIMES moves it without a bake)', () => {
    const src = { songId: 's1', songTitle: 'Paper Moons', durationSeconds: 20, beatDur: 0.5, tracks: [lane('k1', 'geo1 › tx')], groups: [], moods: [] };
    const a = captureSnapshot(src);
    const b = { ...captureSnapshot(src), capturedAt: '1999-01-01T00:00:00Z' };
    const base = { bindings: [binding()], fps: '30', sceneComp: '/project1/scenes/paper_moons' };
    const v = tdBakeVersion({ snapshot: a, ...base });
    expect(v).toMatch(/^[0-9a-f]{8}$/);
    expect(tdBakeVersion({ snapshot: b, ...base })).toBe(v);
    // a moved Start TC still shows: the held scene's Start TC is not the song's
    expect(tdSceneState(song({ tcOffset: '01:00:00:01' }), { bindings: [binding()], bake: stamp({ version: v }) }, held({ bakeVersion: v }), v)).toBe('STALE');
    expect(tdBakeVersion({ snapshot: a, ...base, fps: '25' })).not.toBe(v);
    expect(tdBakeVersion({ snapshot: a, ...base, bindings: [binding({ hi: 3 })] })).not.toBe(v);
    expect(tdBakeVersion({ snapshot: { ...a, tracks: [{ ...a.tracks[0], keys: [[0, 0], [8, 0.5]] }] }, ...base })).not.toBe(v);
    // the binding's id (saved or by name) is not what the bake reads
    expect(tdBakeVersion({ snapshot: a, ...base, bindings: [binding({ id: 'name:k1' })] })).toBe(v);
  });
});

describe('saving', () => {
  it('sanitize drops bindings of deleted lanes', () => {
    const tracks = [lane('k1', 'a')];
    const r = sanitizeTdRecord({
      sceneComp: '/project1/scenes/paper_moons', target: '/project1/scene', thumbAt: 12.5, junk: 1,
      bindings: [binding(), binding({ id: 'b2', laneId: 'gone' }), { id: 'b3', laneId: 'k1', op: 5 }, binding({ id: 'b4', kind: 'nope' as never }), binding({ id: 'b5', laneId: 'k1', kind: 'menu', menu: ['a', 3, 'b'] as never })],
      bake: stamp(),
    }, tracks);
    expect(r?.bindings.map((b) => b.id)).toEqual(['b1']);
    expect(r?.sceneComp).toBe('/project1/scenes/paper_moons');
    expect(r?.thumbAt).toBe(12.5);
    expect(r?.bake).toEqual(stamp());
    expect((r as unknown as Record<string, unknown>).junk).toBeUndefined();
    expect(sanitizeTdRecord(null, tracks)).toBeUndefined();
    expect(sanitizeTdRecord({ bindings: [binding({ laneId: 'gone' })] }, tracks)).toBeUndefined();
    expect(sanitizeTdRecord({ bake: { version: 'v' } }, tracks)).toBeUndefined();
    // the lanes a bake left out, and its channels' lanes, survive a save; a stamp with lanes left out is never verified
    const lo = sanitizeTdRecord({ bindings: [binding()], bake: stamp({ verified: true, leftOut: [{ lane: 'geo1 › ty', reason: 'no ty' }, { lane: 3 }] as never, lanes: { c1: 'geo1 › tx', x: 'bad' } as never }) }, tracks);
    expect(lo?.bake).toMatchObject({ verified: false, leftOut: [{ lane: 'geo1 › ty', reason: 'no ty' }], lanes: { c1: 'geo1 › tx' } });
    const m = sanitizeTdRecord({ bindings: [binding({ kind: 'menu', menu: ['calm', 'drop'] })] }, tracks);
    expect(m?.bindings[0].menu).toEqual(['calm', 'drop']);
  });

  it('the record survives a project save and load', () => {
    useSettings.setState({ set: defaultSettings() });
    useApp.setState({ songs: [], activeSong: 0 });
    allSongData().clear();
    setActiveSong(null);
    const i = useApp.getState().addSong({ name: 'Night Signal', dur: 20, bpm: 120, nEv: 0, source: 'C:/music/night_signal.wav', fingerprint: { sha256: 'e'.repeat(64), size: 1, durationSec: 20 } }, { activate: false });
    const s = useApp.getState().songs[i];
    const d = songDataFor(s.id);
    d.kfTracks = [lane('k1', 'geo1 › tx')];
    const record: TdSongRecord = { sceneComp: '/project1/scenes/night_signal', target: '/project1/scene', bindings: [binding()], thumbAt: 4, bake: stamp() };
    d.touchdesigner = record;
    const saved = JSON.parse(JSON.stringify(projectSongOf(s)));
    expect(saved.touchdesigner).toEqual(record);
    d.touchdesigner = undefined;
    applySongWork(s.id, { song: saved, notes: [], keyframeTracks: [lane('k1', 'geo1 › tx')], cues: [], parameterGroups: [], lightactPresets: [] } as never, { keepEntry: true });
    expect(songDataFor(s.id).touchdesigner).toEqual(record);
    // the lane deleted in the file: its binding goes, the rest stays
    applySongWork(s.id, { song: saved, notes: [], keyframeTracks: [], cues: [], parameterGroups: [], lightactPresets: [] } as never, { keepEntry: true });
    expect(songDataFor(s.id).touchdesigner?.bindings).toEqual([]);
    expect(songDataFor(s.id).touchdesigner?.sceneComp).toBe('/project1/scenes/night_signal');
  });
});

describe('songContextFor', () => {
  beforeEach(() => {
    useSettings.setState({ set: defaultSettings() });
    useApp.setState({ songs: [], activeSong: 0 });
    allSongData().clear();
    setActiveSong(null);
  });

  it('songContextFor equals lightact songContext for an open and a closed song', () => {
    const add = (name: string, sha: string) => {
      const i = useApp.getState().addSong({ name, dur: 30, bpm: 120, nEv: 0, source: `C:/music/${name}.wav`, fingerprint: { sha256: sha.repeat(64), size: 1, durationSec: 30 } }, { activate: false });
      return useApp.getState().songs[i].id;
    };
    const open = add('Glass Harbor', 'a'), closed = add('Low Tide', 'b');
    songDataFor(open).analysis = { dur: 30, beatDur: 0.5, bpm: 120, beats: [0], downbeats: [0], sections: [], totalBeats: 60 } as unknown as Analysis;
    songDataFor(open).kfTracks = [lane('k1', 'geo1 › tx')];
    songDataFor(closed).tempoMap = [{ start: 0, bpm: 100 }];
    songDataFor(closed).kfTracks = [lane('k2', 'geo2 › ty')];
    setActiveSong(open);
    const a = songContextFor(open), b = songContextFor(closed);
    expect(a?.active).toBe(true);
    expect(a?.tracks).toBe(E.kfTracks);
    expect(a?.timing).toEqual({ beatDur: 0.5, tempoMap: undefined });
    expect(b?.active).toBe(false);
    expect(b?.timing).toEqual({ beatDur: 0.6, tempoMap: [{ start: 0, bpm: 100 }] });
    expect(songContext(open)).toEqual(a);
    expect(songContext(closed)).toEqual(b);
    expect(songContextFor('nope')).toBeNull();
  });
});
