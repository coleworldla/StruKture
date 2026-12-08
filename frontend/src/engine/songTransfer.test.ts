import { describe, expect, it } from 'vitest';
import { planTransfer, type TransferSide } from './songTransfer';
import { sampleKeys } from './parameterEvaluation';
import { beatToSeconds, secondsToBeat } from './tempoMap';
import type { KfPoint, KfTrack, ParameterGroup } from './state';

const BEAT = 60 / 138.5;                       // the analysis' beat length, both songs
let seq = 0;
const newId = (p: string) => `${p}_${++seq}`;

const lane = (id: string, name: string, keys: KfPoint[], o: Partial<KfTrack> = {}): KfTrack =>
  ({ id, name, addr: '', color: '#7dd8ff', smooth: true, keys, ...o });

const notch = (propertyUniqueId: string) => ({ blockSha256: 'b'.repeat(64), compositionGuid: 'G-1', propertyUniqueId, componentIndex: 0 });
const group = (id: string, label: string, trackIds: string[]): ParameterGroup => ({
  id, label, kind: trackIds.length === 1 ? 'float' : 'vec2', linkKeyEdits: false,
  components: trackIds.map((t, i) => ({ id: `${id}c${i}`, label: i ? 'Y' : '', scalarTrackId: t, units: '', authoredRange: [0, 1] as [number, number], constantValue: 0, notchBinding: notch(`Value::A${i}`) })),
});

const side = (o: Partial<TransferSide> = {}): TransferSide => ({
  name: 'OLD', timing: { beatDur: BEAT }, duration: 120, tracks: [], groups: [], profiles: [], cues: [], ...o,
});

// the source: a cut lane with eases, a plain lane, and a Notch parameter
const source = () => side({
  name: 'UNDERCURRENTS_TC',
  duration: 146.763,
  tracks: [
    lane('kt_a', 'Notch Opacity', [[0, 0, 'linear'], [8, 1], [40, 1, 'stepped'], [40.5, 0.2], [300, 0.4]]),
    lane('kt_b', 'invert', [[36, 0], [36.001, 1, 'stepped'], [100, 0.5]], { smooth: false }),
    lane('kt_c', 'glow_amt', []),
  ],
  groups: [group('pg_old', 'invert', ['kt_b']), group('pg_glow', 'glow_amt', ['kt_c'])],
  profiles: [{ source: { fileName: 'Mara_Vell.dfxdll', sha256: 'n'.repeat(64), size: 9 }, compositions: [] } as never],
  cues: [{ id: 'cue1', t: 10, name: 'lights', dept: 'lighting', notes: '' }, { id: 'cue2', t: 100, name: 'blackout', dept: 'lighting', notes: '' }],
});

const fresh = () => side({ name: 'UNDERCURRENTS_NORTHLINE', duration: 131.236, tracks: [lane('kt1', '', []), lane('kt2', '', [])] });

describe('songTransfer — the work of one recording onto another [0.22.9]', () => {
  it('a key lands on the same instant of music, and keeps its own ease', () => {
    const s = source();
    const plan = planTransfer(s, fresh(), { offset: 15.527062, newId });
    const out = plan.tracks.find((t) => t.name === 'Notch Opacity')!;
    const cutBeat = 15.527062 / BEAT;
    // every key that survived is its old key, moved back by the cut, to the microsecond
    const kept = s.tracks[0].keys.filter((k) => k[0] >= cutBeat);
    expect(out.keys.length).toBe(kept.length + 1);                                   // + the one made at 0
    kept.forEach((k, i) => {
      const o = out.keys[i + 1];
      expect(beatToSeconds({ beatDur: BEAT }, o[0])).toBeCloseTo(beatToSeconds({ beatDur: BEAT }, k[0]) - 15.527062, 6);
      expect(o[1]).toBe(k[1]);
      expect(o[2]).toBe(k[2]);
    });
    expect(plan.lanes.find((l) => l.name === 'Notch Opacity')).toMatchObject({ keysIn: 5, droppedBefore: 2, pastEnd: 0 });
  });

  it('a lane that was already moving starts on the value it had, in the shape it was coming from', () => {
    const s = source();
    const offset = 15.527062;
    const plan = planTransfer(s, fresh(), { offset, newId });
    const out = plan.tracks.find((t) => t.name === 'Notch Opacity')!;
    const at = sampleKeys(s.tracks[0].keys, offset / BEAT, true);
    expect(out.keys[0][0]).toBe(0);
    expect(out.keys[0][1]).toBeCloseTo(at, 6);
    expect(out.keys[0][2]).toBe('smooth');                                            // the shape of the segment it was in (the lane's own default here)
    // the value the new song opens on is the value the old song was playing at that instant
    expect(sampleKeys(out.keys, 0, true)).toBeCloseTo(at, 6);
  });

  it('a stepped cut stays a cut, and two keys a thousandth of a beat apart stay that far apart', () => {
    const plan = planTransfer(source(), fresh(), { offset: 15.527062, newId });
    const out = plan.tracks.find((t) => t.name === 'invert')!;
    expect(out.keys.map((k) => k[2])).toEqual([undefined, 'stepped', undefined]);
    expect(out.keys[1][0] - out.keys[0][0]).toBeCloseTo(0.001, 6);
    expect(out.smooth).toBe(false);
  });

  it('two songs that count beats differently still land on the same second', () => {
    const s = side({
      duration: 146.763,
      timing: { beatDur: BEAT, tempoMap: [{ start: 0, bpm: 138.95, anchor: 2.766667 }] },
      tracks: [lane('kt_a', 'Content Opacity', [[100, 0.25], [200, 0.75]])],
    });
    const t = side({ name: 'NEW', duration: 131.236, timing: { beatDur: BEAT } });    // no tempo map: a different beat scale
    const plan = planTransfer(s, t, { offset: 15.527062, newId });
    const out = plan.tracks[0];
    expect(out.keys).toHaveLength(2);                                                // both keys are after the cut: nothing is made at 0
    s.tracks[0].keys.forEach((k, i) => {
      const was = beatToSeconds(s.timing, k[0]);                                     // 138.95 beats
      const now = beatToSeconds(t.timing, out.keys[i][0]);                           // 138.5 beats
      expect(out.keys[i][0]).not.toBeCloseTo(k[0], 3);                               // the NUMBER changes ...
      expect(now).toBeCloseTo(was - 15.527062, 6);                                   // ... the instant does not
    });
  });

  it('taking the source\'s tempo map moves beat 1 by whole bars, so the bars stay where they were', () => {
    const s = side({ timing: { beatDur: BEAT, tempoMap: [{ start: 0, bpm: 138.95, anchor: 2.766667 }] }, tracks: [lane('kt_a', 'x', [[40, 1]])] });
    const plan = planTransfer(s, fresh(), { offset: 15.527062, takeTempoMap: true, newId });
    const bar = (4 * 60) / 138.95;
    expect(plan.tempoMap![0].bpm).toBe(138.95);
    // the new anchor is the old one minus the cut, put back into the first bar
    const want = 2.766667 - 15.527062;
    const bars = (plan.tempoMap![0].anchor! - want) / bar;
    expect(Math.abs(bars - Math.round(bars))).toBeLessThan(1e-5);                     // whole bars, so the downbeat is the same downbeat
    expect(plan.tempoMap![0].anchor).toBeGreaterThanOrEqual(0);
    expect(plan.tempoMap![0].anchor).toBeLessThan(bar);
    // and with the source's own scale the beats simply move by the cut
    const moved = secondsToBeat(s.timing, 15.527062);
    expect(plan.tracks[0].keys).toHaveLength(1);
    expect(plan.tracks[0].keys[0][0]).toBeCloseTo(40 - moved, 6);
  });

  it('a shift of a millisecond is the same instant: the beats are left exactly as they were', () => {
    const s = source();
    const plan = planTransfer(s, fresh(), { offset: 66 / 48000, newId });
    const out = plan.tracks.find((t) => t.name === 'Notch Opacity')!;
    expect(out.keys).toEqual(s.tracks[0].keys);
    expect(plan.lanes.find((l) => l.name === 'Notch Opacity')).toMatchObject({ droppedBefore: 0, keysIn: 5, keysOut: 5 });
  });

  it('keys past the end of the shorter song are kept and counted, never silently dropped', () => {
    const s = source();
    const plan = planTransfer(s, side({ name: 'SHORT', duration: 60, tracks: [] }), { offset: 0, newId });
    const l = plan.lanes.find((x) => x.name === 'Notch Opacity')!;
    expect(l.pastEnd).toBe(1);                                                        // beat 300 is past 60 s
    expect(plan.tracks.find((t) => t.name === 'Notch Opacity')!.keys.length).toBe(5);
  });

  it('a lane of the same name keeps its id, so routes and bindings still point at it', () => {
    const target = side({ name: 'NEW', duration: 131.236, tracks: [lane('kt_keep', 'invert', [[0, 1]], { addr: '/la/invert' }), lane('kt1', '', [])] });
    const plan = planTransfer(source(), target, { offset: 0, newId });
    const out = plan.tracks.find((t) => t.name === 'invert')!;
    expect(out.id).toBe('kt_keep');
    expect(out.addr).toBe('/la/invert');                                              // its route is its own
    expect(out.keys.length).toBe(3);                                                  // the transferred keys
    expect(plan.lanes.find((l) => l.name === 'invert')!.replaced).toBe(true);
    expect(plan.tracks.some((t) => t.id === 'kt1')).toBe(false);                      // an empty, unnamed starter lane makes way
    expect(plan.removedEmpty).toBe(1);
  });

  it('parameter groups come along pointing at the new lanes, with their Notch identities', () => {
    const plan = planTransfer(source(), fresh(), { offset: 0, newId });
    const g = plan.groups.find((x) => x.label === 'invert')!;
    expect(g.id).not.toBe('pg_old');
    expect(g.components[0].scalarTrackId).toBe(plan.tracks.find((t) => t.name === 'invert')!.id);
    expect(g.components[0].notchBinding).toEqual(notch('Value::A0'));
    expect(plan.profiles.map((p) => p.source.fileName)).toEqual(['Mara_Vell.dfxdll']);
  });

  it('half a vector is not a parameter: a group whose lanes are not all taken stays behind', () => {
    const s = side({ tracks: [lane('kt_x', 'pos X', [[0, 0]]), lane('kt_y', 'pos Y', [[0, 0]])], groups: [group('pg_v', 'Card position', ['kt_x', 'kt_y'])] });
    const both = planTransfer(s, fresh(), { offset: 0, newId });
    expect(both.groups).toHaveLength(1);
    expect(both.groups[0].components.map((c) => c.scalarTrackId)).toEqual(both.tracks.filter((t) => t.name.startsWith('pos')).map((t) => t.id));
    const one = planTransfer(s, fresh(), { offset: 0, trackIds: ['kt_x'], newId });
    expect(one.groups).toHaveLength(0);
    expect(one.tracks.map((t) => t.name)).toEqual(['pos X']);
  });

  it('only the ticked lanes travel', () => {
    const plan = planTransfer(source(), fresh(), { offset: 0, trackIds: ['kt_b'], newId });
    expect(plan.tracks.map((t) => t.name)).toEqual(['invert']);
    expect(plan.lanes).toHaveLength(1);
  });

  it('cues move with the music when they are asked for, and the ones that fall outside are counted', () => {
    const plan = planTransfer(source(), fresh(), { offset: 15.527062, takeCues: true, newId });
    expect(plan.cues.map((c) => Math.round(c.t * 1000) / 1000)).toEqual([84.473]);
    expect(plan.droppedCues).toBe(1);                                                 // the cue at 10 s lived in the cut
    expect(planTransfer(source(), fresh(), { offset: 15.527062, newId }).cues).toEqual([]);
  });

  it('an adopted cue\'s rekordbox time moves with it; a REAPER cue keeps its origin exactly [0.40.0]', () => {
    const offset = 15.527062;
    const s = side({ duration: 146.763, cues: [
      { id: 'rb1', t: 61, name: 'Loop A', dept: 'general', notes: '', color: '#ff007f', src: { kind: 'rb', key: 'memloop:61000', ms: 61000, endMs: 69500, trimMs: -20, name: 'Loop A', dept: 'general' } },
      { id: 'rb2', t: 80, name: 'A', dept: 'general', notes: '', src: { kind: 'rb', key: 'hot:A', ms: 80000, trimMs: 0 } },
      { id: 'rp1', t: 30, name: 'Verse', dept: 'lighting', notes: '', src: { kind: 'reaper', key: 'm3', ms: 30000, name: 'Verse', dept: 'lighting' } },
    ] });
    const plan = planTransfer(s, fresh(), { offset, takeCues: true, newId });
    const byName = (n: string) => plan.cues.find((c) => c.name === n)!;
    expect(byName('Loop A').src).toEqual({ kind: 'rb', key: 'memloop:61000', ms: Math.round(61000 - offset * 1000), endMs: Math.round(69500 - offset * 1000), trimMs: -20, name: 'Loop A', dept: 'general' });
    expect(byName('Loop A').color).toBe('#ff007f');
    expect(byName('A').src).toEqual({ kind: 'rb', key: 'hot:A', ms: Math.round(80000 - offset * 1000), trimMs: 0 });
    expect(byName('Verse').src).toEqual({ kind: 'reaper', key: 'm3', ms: 30000, name: 'Verse', dept: 'lighting' });
    // the source's own cues are not touched
    expect(s.cues![0].src!.ms).toBe(61000);
  });

  it('the target keeps what it already had when nothing is transferred onto it', () => {
    const target = side({ name: 'NEW', tracks: [lane('kt_own', 'mine', [[1, 1]])], groups: [group('pg_own', 'mine', ['kt_own'])] });
    const plan = planTransfer(side(), target, { offset: 0, newId });
    expect(plan.tracks).toEqual(target.tracks);
    expect(plan.groups).toEqual(target.groups);
    expect(plan.keys).toBe(0);
  });
});

describe('songTransfer — bends and lane heights [eval.2]', () => {
  const OFFSET = 15.527062;
  const cutBeat = OFFSET / BEAT;                                                      // ≈ 35.84 beats of the old song are gone

  const bent = () => side({
    name: 'UNDERCURRENTS_TC',
    duration: 146.763,
    tracks: [
      lane('kt_up', 'Bend Up', [[0, 0.1, 'bend:0.350'], [60, 0.9, 'bend:0.777'], [90, 0.2]]),              // the cut falls inside a bend
      lane('kt_dn', 'Bend Down', [[20, 0.8, 'bend:-0.425'], [70, 0.1]], { smooth: false }),               // … one of the other sign
      lane('kt_loose', 'Loose', [[30, 0.2, 'bend:0.35'], [50, 0.6]]),                                      // written without the trailing zero
      lane('kt_clamp', 'Clamped', [[30, 0.2, 'bend:1.5'], [50, 0.6]]),                                     // clamped to +1: ease-out
      lane('kt_plain', 'Plain', [[30, 0.2], [50, 0.6]], { smooth: false }),
    ],
  });

  // 0.23.1: the head is the REST of the bend it was cut in — carrying 'bend:0.350' over the shorter span (0.22.9) reshaped it
  it('a head cut inside a bend starts the new song on the rest of that bend, every mode string whole', () => {
    const s = bent();
    const plan = planTransfer(s, fresh(), { offset: OFFSET, newId });
    const out = (name: string) => plan.tracks.find((t) => t.name === name)!;
    expect(out('Bend Up').keys[0]).toEqual([0, expect.any(Number), 'bend:0.080']);   // the tail of a +0.35 bend 60 % of the way in: a flatter bend
    expect(out('Bend Down').keys[0]).toEqual([0, expect.any(Number), expect.stringMatching(/^bend:-0\.\d{3}$/)]);   // a bend toward ease-in, fitted again
    expect(out('Loose').keys[0][2]).toBe('bend:0.213');                               // the rest of the same curvature, written canonically
    expect(out('Clamped').keys[0][2]).toBe('easeout');                                // the curve it played (an ease-out's tail is one), never a bare 'bend'
    expect(out('Plain').keys[0][2]).toBe('linear');                                   // the lane's own default
    for (const t of plan.tracks) expect(t.keys.some((k) => k[2] === 'bend')).toBe(false);
    // the new first key holds the value the old song had at that instant
    for (const name of ['Bend Up', 'Bend Down', 'Loose', 'Clamped', 'Plain']) {
      const src = s.tracks.find((t) => t.name === name)!;
      const at = sampleKeys(src.keys, cutBeat, src.smooth);
      expect(out(name).keys[0][1]).toBeCloseTo(at, 6);
      expect(sampleKeys(out(name).keys, 0, out(name).smooth)).toBeCloseTo(at, 6);
    }
    // a key after the cut keeps its own bend verbatim
    expect(out('Bend Up').keys[1][2]).toBe('bend:0.777');
    expect(out('Bend Up').keys.map((k) => k[2])).toEqual(['bend:0.080', 'bend:0.777', undefined]);
    // and over the rest of the segment it plays what the old song played
    for (const name of ['Bend Up', 'Bend Down', 'Loose', 'Clamped', 'Plain']) {
      const src = s.tracks.find((t) => t.name === name)!;
      for (let b = 0; b <= 40; b += 0.25) expect(Math.abs(sampleKeys(out(name).keys, b, out(name).smooth) - sampleKeys(src.keys, b + cutBeat, src.smooth)), `${name} @ ${b}`).toBeLessThan(1e-3);
    }
  });

  it('the carried bend still bends the new first segment the way it bent the old one', () => {
    const plan = planTransfer(bent(), fresh(), { offset: OFFSET, newId });
    const up = plan.tracks.find((t) => t.name === 'Bend Up')!;
    const [[b0, v0], [b1, v1]] = up.keys;
    const mid = sampleKeys(up.keys, (b0 + b1) / 2, up.smooth);
    const line = (v0 + v1) / 2;
    expect(mid).toBeGreaterThan(line);                                                // a positive bend leaves fast: above the straight line
    const dn = plan.tracks.find((t) => t.name === 'Bend Down')!;
    const [[c0, w0], [c1, w1]] = dn.keys;
    expect(sampleKeys(dn.keys, (c0 + c1) / 2, dn.smooth)).toBeGreaterThan((w0 + w1) / 2);   // falling and bent in: it lingers high
  });

  it('a shift of a millisecond keeps every bend string exactly as it was', () => {
    const s = bent();
    const plan = planTransfer(s, fresh(), { offset: 66 / 48000, newId });
    for (const src of s.tracks) expect(plan.tracks.find((t) => t.name === src.name)!.keys).toEqual(src.keys);
  });

  it('a lane keeps its height: the target lane\'s own wins, a new lane brings the source\'s', () => {
    const s = side({
      name: 'OLD', duration: 120,
      tracks: [
        lane('s_tall', 'tall here', [[0, 0.5]], { h: 3 }),
        lane('s_normal', 'normal here', [[0, 0.5]], { h: 4 }),
        lane('s_new', 'new lane', [[0, 0.5]], { h: 0.5 }),
        lane('s_plain', 'plain new lane', [[0, 0.5]]),
      ],
    });
    const t = side({
      name: 'NEW', duration: 120,
      tracks: [lane('t_tall', 'tall here', [[0, 1]], { h: 2 }), lane('t_normal', 'Normal Here', [[0, 1]])],
    });
    const plan = planTransfer(s, t, { offset: 0, newId });
    const out = (name: string) => plan.tracks.find((x) => x.name.toLowerCase() === name)!;
    expect(out('tall here')).toMatchObject({ id: 't_tall', h: 2 });                  // its own height, not the source's 3
    expect(out('normal here').id).toBe('t_normal');
    expect('h' in out('normal here')).toBe(false);                                    // normal is a height too: the source's 4 does not come in
    expect(out('new lane').h).toBe(0.5);
    expect('h' in out('plain new lane')).toBe(false);
    // and the same under a real cut
    const cut = planTransfer(s, t, { offset: 3, newId });
    expect(cut.tracks.find((x) => x.id === 't_tall')!.h).toBe(2);
    expect(cut.tracks.find((x) => x.name === 'new lane')!.h).toBe(0.5);
  });
});
