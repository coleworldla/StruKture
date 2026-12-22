/**
 * CURVE LAB over MCP [0.64.0] — get_curve_lab says what it offers (and changes nothing by looking), apply_curve bakes a
 * behaviour or stamps a shape on lanes the model names, through the drop's own planner and writer: the same keys, ONE
 * undo step, the same LOG line, a preview that writes nothing, the operator's lane, selection and range left alone, a
 * LOCKED group refused, and every bad argument named before anything changes.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { handleMcpRequest, isReadCall, resetFollowReads } from './mcp';
import { kfUi, setKfRange } from './drawKf';
import { clearHistory, undo, undoDepth } from './notes';
import { allSongData, E, setActiveSong, songDataFor, type KfPoint, type KfTrack } from './state';
import { sampleKeys } from './parameterEvaluation';
import { planCurveDrop, planSegmentShape, planSpan } from './curveDrop';
import { behaviorKeys, DEFAULT_BEHAVIOR } from './generator';
import { useCurvePresets } from './curves';
import { useTransport } from './clock';
import { useApp } from '@/store/app';
import { usePrefs } from '@/persist/prefs';
import { hasPanel } from '@/dock/tree';
import { clearLog, logEntries } from '@/log/log';
import type { Analysis, AnEvent, Section } from './analysis';

const call = async (name: string, args: Record<string, unknown> = {}) => {
  const r = (await handleMcpRequest('tools/call', { name, arguments: args })) as { content: { text: string }[]; isError: boolean };
  return { isError: r.isError, value: r.isError ? r.content[0].text : JSON.parse(r.content[0].text) };
};
const apply = (args: Record<string, unknown>) => call('apply_curve', args);

/** 120 BPM: a beat is 0.5 s. INTRO 0–16, CHORUS 16–48, VERSE 48–64, OUTRO 64–160. */
const sec = (name: string, from: number, to: number): Section => ({ name, start: from / 2, end: to / 2, e: 0.5, color: '#fff' });
const hit = (t: number, intensity: number): AnEvent => ({ t, dur: 0.3, intensity, curve: [] });
function analysis(): Analysis {
  const f = new Float32Array(2400).fill(0.5);
  const energy = Float32Array.from({ length: 2400 }, (_, i) => 0.2 + 0.6 * Math.abs(Math.sin(i / 90)));
  const bass = Float32Array.from({ length: 2400 }, (_, i) => (i % 120 < 60 ? 1 : 0));
  return {
    dur: 80, sr: 44100, bpm: 120, beatDur: 0.5, totalBeats: 160, beats: Array.from({ length: 160 }, (_, i) => i / 2), downbeats: Array.from({ length: 40 }, (_, i) => i * 2), tempoMap: [{ start: 0, bpm: 120 }],
    C: { full: f, low: f, bass, mid: f, high: f, pitch: f, energy, brightness: f, vocal: f, density: f },
    flux: f, wpk: f, pitchData: f, events: { KICK: [hit(8, 0.9), hit(10, 0.6)], SNARE: [hit(9, 1)], HAT: [] }, allEvents: [hit(8, 0.9), hit(9, 1), hit(10, 0.6)], bassNotes: [],
    sections: [sec('INTRO', 0, 16), sec('CHORUS', 16, 48), sec('VERSE', 48, 64), sec('OUTRO', 64, 160)],
  } as unknown as Analysis;
}
const lin = (ks: [number, number][]): KfPoint[] => ks.map(([b, v], i): KfPoint => (i < ks.length - 1 ? [b, v, 'linear'] : [b, v]));
const lane = (id: string, name: string, keys: KfPoint[]): KfTrack => ({ id, name, addr: '', color: '#fff', smooth: false, keys });
const A0 = lin([[0, 0.1], [16, 0.2], [24, 0.9], [32, 0.3], [40, 0.7], [48, 0.4], [64, 0.5], [160, 0.5]]);
const B0 = lin([[0, 0.5], [160, 0.2]]);
const track = (id: string) => E.kfTracks.find((t) => t.id === id)!;
const at = (id: string, beat: number) => sampleKeys(track(id).keys, beat, false);
const kfLines = () => logEntries().filter((e) => e.src === 'keyframes').map((e) => e.msg);
const opts = { totalBeats: 160, snap: (b: number) => b };

beforeEach(() => {
  clearHistory();
  clearLog();
  allSongData().clear();
  resetFollowReads();
  usePrefs.setState({ mcpFollow: false });
  for (const k of Object.keys(E.laneCfg)) delete E.laneCfg[k];
  useApp.setState({ songs: [], activeSong: 0, kfSnap: true, kfSel: '', selLane: 'ENERGY', blendLane: 'none', blendMode: 'ADD', blendAmt: 0.5 });
  const i = useApp.getState().addSong({ name: 'Paper Moons', dur: 80, bpm: 120, nEv: 0, source: '' });
  const id = useApp.getState().songs[i].id;
  const d = songDataFor(id);
  d.analysis = analysis();
  d.kfTracks = [lane('a', 'Wash', A0.map((k) => [...k] as KfPoint)), lane('b', 'Strobe', B0.map((k) => [...k] as KfPoint)), lane('c', 'Empty', [])];
  d.paramGroups = [];
  d.kfGroups = [];
  d.notes = [];
  setActiveSong(id);
  kfUi.multi = new Set(); kfUi.keySel = null; kfUi.range = null; kfUi.drag = null;
  useTransport.setState({ loopA: null, loopB: null });
  useCurvePresets.setState({ presets: [], fromProject: [], project: [] });
});

describe('get_curve_lab', () => {
  it('lists the behaviours, the source lanes as set, the easings, the shapes by what they do, the blend layer — and makes no lane config by looking', async () => {
    useCurvePresets.setState({ presets: [{ name: 'Hit edit', kind: 'note', kf: [[0, 1, 'linear'], [1, 0]] }, { name: 'Lift', kind: 'lane', easing: 'easeInCubic' }], fromProject: [false, true], project: [] });
    E.laneCfg.BASS = { behavior: 'Beat Pulse', easing: 'BEZIER', bez: [0.1, 0.2, 0.3, 0.4], shape: [[0, 1, 'linear'], [1, 0]], manual: [[0, 0], [1, 1]] };
    const r = await call('get_curve_lab');
    expect(r.isError).toBe(false);
    expect(isReadCall('get_curve_lab', {})).toBe(true);
    const v = r.value;
    expect(v.behaviors.map((b: { name: string }) => b.name)).toEqual(['Envelope Follow', 'Beat Pulse', 'Transient Pulse', 'Section Ramp', 'Marker Ramp', 'Step Sequence', 'Manual Envelope']);
    expect(v.behaviors.every((b: { does: string }) => b.does.length > 20)).toBe(true);
    expect(v.sources.map((s: { lane: string }) => s.lane)).toEqual(['ENERGY', 'VOCAL', 'LOW', 'BASS', 'MID', 'HIGH', 'BRIGHTNESS', 'DENSITY', 'KICK', 'SNARE', 'HAT']);
    expect(v.sources.find((s: { lane: string }) => s.lane === 'BASS')).toEqual({ lane: 'BASS', behavior: 'Beat Pulse', easing: 'BEZIER', bezier: [0.1, 0.2, 0.3, 0.4], eventShape: [[0, 1, 'linear'], [1, 0]], ownPoints: [[0, 0], [1, 1]] });
    expect(v.sources.find((s: { lane: string }) => s.lane === 'KICK').behavior).toBe('Transient Pulse');
    expect(Object.keys(E.laneCfg)).toEqual(['BASS']);
    expect(v.easings).toContain('easeOutBounce');
    expect(v.shapes.find((s: { name: string }) => s.name === 'Punch')).toMatchObject({ does: 'envelope' });
    expect(v.shapes.find((s: { name: string }) => s.name === '★ Hit edit')).toMatchObject({ does: 'envelope' });
    expect(v.shapes.find((s: { name: string }) => s.name === '☆ Lift')).toMatchObject({ does: 'rise' });
    expect(v.blend).toMatchObject({ lanes: ['ENERGY', 'VOCAL', 'LOW', 'BASS', 'MID', 'HIGH', 'BRIGHTNESS', 'DENSITY'], now: null });
    expect(v.blend.modes.map((m: { name: string }) => m.name)).toEqual(['ADD', 'MULT', 'MAX']);
  });
});

describe('apply_curve: a shape', () => {
  it('stamped over a section, writes what the drop writes — one undo step, the drop\'s LOG line, and undo brings the lane back', async () => {
    const want = planCurveDrop([{ ...track('a'), keys: A0 }], { kind: 'recipe', name: 'Punch' }, { trId: 'a', beat: 16, value: 0.8, valueTol: 0, shift: true }, { ...opts, stampBeats: 32 })!;
    const depth = undoDepth();
    const r = await apply({ shape: 'punch', lanes: ['Wash'], section: 'CHORUS', peak: 0.8 });
    expect(r.isError).toBe(false);
    expect(track('a').keys).toEqual(want.edits[0].keys);
    expect(r.value).toMatchObject({ span: { from: 16, to: 48 }, changed: 1, lanes: [{ lane: 'Wash', keys: want.edits[0].keys.length }] });
    expect(undoDepth()).toBe(depth + 1);
    expect(kfLines()).toEqual([`${want.label} → Wash`]);
    expect(at('a', 8)).toBeCloseTo(0.15, 6);                                                // outside: as it was
    expect(undo()).toBe(true);
    expect(track('a').keys).toEqual(A0);
  });

  it('several lanes, a keyless one too, are one step; the peak is 1 unless given', async () => {
    const depth = undoDepth();
    const r = await apply({ shape: 'easeOutCubic', lanes: ['a', 'Strobe', 'empty'], from: 32, to: 40 });
    expect(r.value.changed).toBe(3);
    expect(undoDepth()).toBe(depth + 1);
    expect(kfLines()).toHaveLength(1);
    expect(kfLines()[0]).toContain('→ Wash, Strobe, Empty');
    for (const id of ['a', 'b', 'c']) expect(at(id, 40)).toBeCloseTo(1, 6);
    expect(undo()).toBe(true);
    expect([track('a').keys, track('b').keys, track('c').keys]).toEqual([A0, B0, []]);
  });

  it('a parameter by name is all its components; the span can be the loop', async () => {
    const g = { id: 'g1', label: 'Position', components: [{ scalarTrackId: 'a', label: 'X' }, { scalarTrackId: 'b', label: 'Y' }] };
    songDataFor(E.songId!).paramGroups = [g as never];
    E.paramGroups = songDataFor(E.songId!).paramGroups;
    useTransport.setState({ loopA: 8, loopB: 12 });
    const r = await apply({ shape: 'Breath', parameter: 'position', span: 'loop' });
    expect(r.isError).toBe(false);
    expect(r.value.span).toEqual({ from: 16, to: 24 });
    expect(r.value.lanes.map((l: { lane: string }) => l.lane)).toEqual(['Wash', 'Strobe']);
  });

  it('a BEZIER and points of the model\'s own, and a ★ preset by name', async () => {
    useCurvePresets.setState({ presets: [{ name: 'Lift', kind: 'lane', easing: 'easeInCubic' }], fromProject: [false], project: [] });
    const bez = planCurveDrop([track('b')], { kind: 'bezier', name: 'BEZIER', bez: [0.9, 0, 0.1, 1] }, { trId: 'b', beat: 16, value: 1, valueTol: 0, shift: true }, { ...opts, stampBeats: 16 })!;
    expect((await apply({ bezier: [0.9, 0, 0.1, 1], lanes: ['b'], from: 16, to: 32 })).isError).toBe(false);
    expect(track('b').keys).toEqual(bez.edits[0].keys);
    undo();
    expect((await apply({ points: [[0, 0, 'linear'], [0.5, 1, 'stepped'], [1, 0]], lanes: ['c'], from: 16, to: 32 })).isError).toBe(false);
    expect(at('c', 24.5)).toBeCloseTo(1, 6);
    undo();
    expect((await apply({ shape: '★ Lift', lanes: ['c'], from: 16, to: 32 })).isError).toBe(false);
    expect(at('c', 24)).toBeCloseTo(0.125, 2);
  });

  it('onto given keys: the segment each starts takes the shape between its own two values, as the KEY dialog\'s SHAPES do', async () => {
    const starts = [track('a').keys[1], track('a').keys[3]];
    const want = planSegmentShape(E.kfTracks, { kind: 'easing', name: 'easeInOutSine' }, starts, {}, 'selection')!;
    const r = await apply({ shape: 'easeInOutSine', lanes: ['a'], keys: [16, 32] });
    expect(r.isError).toBe(false);
    expect(track('a').keys).toEqual(want.edits[0].keys);
    expect(at('a', 24)).toBeCloseTo(0.9, 9);
    expect(at('a', 28)).toBeCloseTo(0.6, 9);                                                // the segment between is not touched
  });
});

describe('apply_curve: a behaviour', () => {
  it('bakes what dropping it on the lane bakes', async () => {
    const span = { from: 16, to: 48 };
    const keys = behaviorKeys(E.A!, { ...DEFAULT_BEHAVIOR(), lane: 'ENERGY' }, span);
    const want = planSpan(track('b'), 16, 48, () => keys.map((k) => [...k] as KfPoint), '').edits[0].keys;
    const r = await apply({ behavior: { lane: 'ENERGY' }, lanes: ['Strobe'], section: 1 });
    expect(r.isError).toBe(false);
    expect(track('b').keys).toEqual(want);
    expect(kfLines()).toEqual(['BAKE ENERGY · ENVELOPE FOLLOW · CHORUS (beats 16–48) into Strobe → Strobe']);
    expect(r.value.blend).toBeNull();
  });

  it('with its options: another behaviour and easing, MIN / MAX, an event shape — the lane\'s own CURVE LAB settings stay', async () => {
    const before = JSON.stringify(E.laneCfg);
    const r = await apply({ behavior: { lane: 'KICK', name: 'transient pulse', easing: 'linear', min: 0.2, max: 0.6, eventShape: [[0, 1, 'stepped'], [1, 0]] }, lanes: ['c'], from: 14, to: 24 });
    expect(r.isError).toBe(false);
    expect(at('c', 16.2)).toBeCloseTo(0.2 + 0.4 * 0.9, 2);                                   // KICK at 8 s = beat 16, held by its stepped shape
    expect(at('c', 15)).toBeCloseTo(0.2, 6);
    const lab = E.laneCfg.KICK;
    if (lab) expect(lab.shape).toEqual([[0, 1, 'smooth'], [1, 0]]);
    expect(before).toBe('{}');
  });

  it('the blend layer: as set in CURVE LAB for the lane selected there, the model\'s own when given, none when null', async () => {
    useApp.setState({ blendLane: 'BASS', blendMode: 'MAX', blendAmt: 1 });
    const value = async (blend?: unknown) => {
      const r = await apply({ behavior: { lane: 'ENERGY', easing: 'linear', ...(blend !== undefined ? { blend } : {}) }, lanes: ['c'], from: 16, to: 48 });
      expect(r.isError).toBe(false);
      const v = at('c', 17);                                                                  // BASS is up there
      undo();
      return [v, r.value.blend] as const;
    };
    const [own, ownSaid] = await value();
    expect(own).toBeCloseTo(1, 1);
    expect(ownSaid).toEqual({ lane: 'BASS', mode: 'MAX', amount: 1 });
    const [none, noneSaid] = await value(null);
    expect(none).toBeLessThan(0.85);
    expect(noneSaid).toBeNull();
    const [half] = await value({ lane: 'BASS', mode: 'ADD', amount: 0.1 });
    expect(half).toBeCloseTo(none + 0.1, 1);
    expect(useApp.getState()).toMatchObject({ blendLane: 'BASS', blendMode: 'MAX', blendAmt: 1 });
  });
});

describe('what the operator holds stays', () => {
  it('preview says what it would write and writes nothing: no undo step, no LOG line, no key', async () => {
    const depth = undoDepth();
    const r = await apply({ shape: 'Punch', lanes: ['a', 'b'], section: 'CHORUS', preview: true });
    expect(r.isError).toBe(false);
    expect(r.value).toMatchObject({ preview: true, span: { from: 16, to: 48 } });
    expect(r.value.wouldLog).toContain('Punch');
    expect(r.value.lanes[0]).toMatchObject({ lane: 'Wash', keysBefore: A0.length });
    expect(r.value.lanes[0].keysAfter).toBeGreaterThan(0);
    expect([track('a').keys, track('b').keys]).toEqual([A0, B0]);
    expect(undoDepth()).toBe(depth);
    expect(kfLines()).toEqual([]);
  });

  it('the drawn range stays, and span "keyframes" uses it', async () => {
    expect(setKfRange({ from: 48, to: 64, label: 'VERSE', source: 'section' })).toBe(true);
    expect((await apply({ shape: 'Punch', lanes: ['a'], section: 'CHORUS' })).isError).toBe(false);
    expect(kfUi.range).toMatchObject({ from: 48, to: 64 });
    expect(kfUi.multi.size).toBe(0);                                                         // nothing is selected for the operator
    expect((await apply({ shape: 'Punch', lanes: ['b'], span: 'keyframes' })).value.span).toEqual({ from: 48, to: 64 });
    expect(kfUi.range).toMatchObject({ from: 48, to: 64 });
  });

  it('the selected lane and the selected keys that are still there are left alone', async () => {
    useApp.getState().setKfSel('b');
    const b0 = track('b').keys[0], a0 = track('a').keys[0], gone = track('a').keys[3];
    kfUi.multi = new Set([b0, a0, gone]);
    kfUi.keySel = { trId: 'a', i: 0, key: a0 };
    await apply({ shape: 'Punch', lanes: ['a'], section: 'CHORUS' });
    expect(useApp.getState().kfSel).toBe('b');
    expect(kfUi.keySel).toMatchObject({ trId: 'a', i: 0, key: track('a').keys[0] });
    expect(kfUi.multi.has(b0)).toBe(true);
    expect(kfUi.multi.has(track('a').keys[0])).toBe(true);                                   // the lane's keys are new objects: the same key, still selected
    expect(kfUi.multi.size).toBe(2);                                                         // the one the stamp replaced is let go of
  });

  it('a LOCKED group\'s lane refuses the whole call, a preview too, naming the lane and the group', async () => {
    songDataFor(E.songId!).kfGroups = [{ id: 'kg1', name: 'Dimmers', color: '#fff', collapsed: false, locked: true, muted: false } as never];
    E.kfGroups = songDataFor(E.songId!).kfGroups!;
    track('b').group = 'kg1';
    for (const preview of [true, false]) {
      const r = await apply({ shape: 'Punch', lanes: ['a', 'b'], section: 'CHORUS', preview });
      expect(r.isError).toBe(true);
      expect(r.value).toContain('Strobe');
      expect(r.value).toContain('LOCKED');
    }
    expect([track('a').keys, track('b').keys]).toEqual([A0, B0]);
  });

  it('not while the pointer holds a key', async () => {
    kfUi.drag = { trId: 'a', key: track('a').keys[1] } as never;
    expect((await apply({ shape: 'Punch', lanes: ['b'], from: 0, to: 8 })).value).toContain('gesture');
    kfUi.drag = null;
    expect(track('b').keys).toEqual(B0);
  });

  it('FOLLOW THE MODEL: a write brings KEYFRAMES into view without picking a lane; the list opens CURVE LAB once', async () => {
    useApp.setState((s) => ({ dock: { ...s.dock, layout: { t: 'p', p: 'timeline' }, floats: {}, maxPanel: null } as never }));
    usePrefs.setState({ mcpFollow: true });
    const shown = (k: 'keyframes' | 'curves') => { const d = useApp.getState().dock; return hasPanel(d.layout, k) || !!d.floats[k]; };
    useApp.getState().setKfSel('b');
    await apply({ shape: 'Punch', lanes: ['a'], section: 'CHORUS' });
    await expect.poll(() => shown('keyframes')).toBe(true);
    expect(useApp.getState().kfSel).toBe('b');
    await call('get_curve_lab');
    await expect.poll(() => shown('curves')).toBe(true);
  });
});

describe('refused by name, before anything changes', () => {
  const cases: [string, Record<string, unknown>, string][] = [
    ['nothing to apply', { lanes: ['a'], section: 1 }, 'behavior, shape, bezier or points'],
    ['two things to apply', { shape: 'Punch', bezier: [0, 0, 1, 1], lanes: ['a'], section: 1 }, 'one way'],
    ['an unknown argument', { shape: 'Punch', lanes: ['a'], section: 1, height: 1 }, 'height'],
    ['an unknown shape', { shape: 'Wobble', lanes: ['a'], section: 1 }, 'no shape "Wobble"'],
    ['BEZIER without handles', { shape: 'BEZIER', lanes: ['a'], section: 1 }, 'bezier'],
    ['bad handles', { bezier: [0, 0, 2, 1], lanes: ['a'], section: 1 }, 'bezier'],
    ['points that go back', { points: [[0, 0], [0.6, 1], [0.4, 0], [1, 1]], lanes: ['a'], section: 1 }, 'points'],
    ['a mode that is none', { points: [[0, 0, 'wavy'], [1, 1]], lanes: ['a'], section: 1 }, 'points'],
    ['a peak over 1', { shape: 'Punch', lanes: ['a'], section: 1, peak: 1.5 }, 'peak'],
    ['a peak for a behaviour', { behavior: { lane: 'ENERGY' }, lanes: ['a'], section: 1, peak: 0.5 }, 'peak'],
    ['an unknown source lane', { behavior: { lane: 'LYRICS' }, lanes: ['a'], section: 1 }, 'behavior.lane'],
    ['an unknown behaviour', { behavior: { lane: 'ENERGY', name: 'Wander' }, lanes: ['a'], section: 1 }, 'behavior.name'],
    ['an unknown easing', { behavior: { lane: 'ENERGY', easing: 'easeSideways' }, lanes: ['a'], section: 1 }, 'behavior.easing'],
    ['an option it has not', { behavior: { lane: 'ENERGY', speed: 2 }, lanes: ['a'], section: 1 }, 'behavior.speed'],
    ['a MIN out of range', { behavior: { lane: 'ENERGY', min: -1 }, lanes: ['a'], section: 1 }, 'behavior.min'],
    ['a detail out of range', { behavior: { lane: 'ENERGY', detail: 0 }, lanes: ['a'], section: 1 }, 'behavior.detail'],
    ['a blend that is none', { behavior: { lane: 'ENERGY', blend: { lane: 'BASS', mode: 'SCREEN' } }, lanes: ['a'], section: 1 }, 'behavior.blend.mode'],
    ['no lane', { shape: 'Punch', section: 1 }, 'lanes'],
    ['an unknown lane', { shape: 'Punch', lanes: ['Fog'], section: 1 }, 'no lane "Fog"'],
    ['lanes and a parameter', { shape: 'Punch', lanes: ['a'], parameter: 'Position', section: 1 }, 'lanes or parameter'],
    ['no span', { shape: 'Punch', lanes: ['a'] }, 'give the span'],
    ['two spans', { shape: 'Punch', lanes: ['a'], section: 1, from: 0, to: 8 }, 'one way'],
    ['a span past the song', { shape: 'Punch', lanes: ['a'], from: 150, to: 170 }, '160'],
    ['a span backwards', { shape: 'Punch', lanes: ['a'], from: 20, to: 10 }, 'to'],
    ['an unknown section', { shape: 'Punch', lanes: ['a'], section: 'BRIDGE' }, 'no section "BRIDGE"'],
    ['a hit onto keys', { shape: 'Punch', lanes: ['a'], keys: [16] }, 'from / to'],
    ['a behaviour onto keys', { behavior: { lane: 'ENERGY' }, lanes: ['a'], keys: [16] }, 'from / to'],
    ['a beat with no key', { shape: 'easeOutCubic', lanes: ['a'], keys: [16, 17] }, '17'],
    ['a lane\'s last key', { shape: 'easeOutCubic', lanes: ['a'], keys: [160] }, '160'],
    ['keys and a peak', { shape: 'easeOutCubic', lanes: ['a'], keys: [16], peak: 1 }, 'peak'],
  ];
  it.each(cases)('%s', async (_name, args, says) => {
    const depth = undoDepth();
    const r = await apply(args);
    expect(r.isError).toBe(true);
    expect(r.value).toContain(says);
    expect([track('a').keys, track('b').keys]).toEqual([A0, B0]);
    expect(undoDepth()).toBe(depth);
    expect(kfLines()).toEqual([]);
  });

  it('no song: said plainly', async () => {
    E.A = null;
    expect((await apply({ shape: 'Punch', lanes: ['a'], from: 0, to: 8 })).value).toContain('song');
    expect((await call('get_curve_lab')).isError).toBe(false);                               // what CURVE LAB offers does not need one
  });
});
