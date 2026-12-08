/**
 * 0.24.0 W1-SNAP — the SNAP TO ▾ targets (engine/kfMagnets.ts), read from the live song at call time: KEYS of the lanes
 * KEYFRAMES draws minus the moving keys, their lanes and their LINKed lanes and minus a lane too dense to aim at; the
 * PLAYHEAD while paused; a SECTION's start moved to its nearest drawn downbeat; LOOP I/O and CUES at the exact point;
 * and snapPointer — the one competition, with SNAP off pulled by nothing.
 *
 * (kfMagnets is imported first on purpose: it reaches the engine's import cycle, and must read nothing from it at load.)
 */
import { linkedLaneIds, magnetTargets, snapPointer, type MagnetKinds, type MagnetScope } from './kfMagnets';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Analysis } from './analysis';
import { seekTo, useTransport } from './clock';
import { secondsToBeat } from './tempoMap';
import { E, setActiveSong, songDataFor, type Cue, type KfPoint, type KfTrack, type ParameterGroup } from './state';
import type { SnapCandidate } from './kfSnap';

/** 120 BPM, 4/4 from beat 0 (bar n starts at beat 4(n − 1)), two minutes: 240 beats; CHORUS 2 starts 30 ms before bar 33 (beat 128 = 64 s). */
function song(): Analysis {
  const dur = 120;
  const f = new Float32Array(dur * 30).fill(0.5);
  return {
    dur, sr: 44100, bpm: 120, beatDur: 0.5, totalBeats: dur * 2, beats: [0], downbeats: [0],
    C: { full: f, low: f, bass: f, mid: f, high: f, pitch: f, energy: f, brightness: f, vocal: f, density: f },
    flux: f, wpk: f, pitchData: f, events: { KICK: [], SNARE: [], HAT: [] }, allEvents: [], bassNotes: [],
    sections: [
      { start: 0, end: 63.97, name: 'VERSE 1', color: '#abcdef', e: 0.5 },
      { start: 63.97, end: 100, name: 'CHORUS 2', color: '#fedcba', e: 0.7 },
      { start: 100, end: 120, name: '', color: '#123456', e: 0.3 },
    ],
  } as unknown as Analysis;
}
const lane = (id: string, keys: KfPoint[]): KfTrack => ({ id, name: id.toUpperCase(), addr: '', color: '#fff', smooth: false, keys });
const vec2 = (id: string, x: string, y: string, link: boolean): ParameterGroup => ({
  id, label: id, kind: 'vec2', linkKeyEdits: link,
  components: [x, y].map((t) => ({ id: `c-${t}`, label: t.toUpperCase(), scalarTrackId: t, units: '', authoredRange: [0, 1] as [number, number], constantValue: 0 })),
});

function load(tracks: KfTrack[], groups: ParameterGroup[] = [], cues: Cue[] = []): void {
  const d = songDataFor('kf-magnets');
  d.analysis = song();
  d.kfTracks = tracks;
  d.paramGroups = groups;
  d.cues = cues;
  setActiveSong('kf-magnets');
}
const NONE: MagnetKinds = { keys: false, playhead: false, section: false, loop: false, cues: false, hits: false };
const only = (k: Partial<MagnetKinds>): MagnetKinds => ({ ...NONE, ...k });
const scope = (o: Partial<MagnetScope> = {}): MagnetScope => ({ exclude: new Set(), excludeLanes: new Set(), fromBeat: 0, toBeat: 32, widthPx: 800, ...o });
const L = (id: string) => E.kfTracks.find((t) => t.id === id)!;
const at = (id: string, b: number, nth = 0) => L(id).keys.filter((k) => k[0] === b)[nth];
const beatsOf = (c: SnapCandidate[]) => c.map((x) => x.beat);

beforeEach(() => { useTransport.setState({ playing: false, dur: 120, loopA: null, loopB: null, loopOn: false }); seekTo(0); });
afterEach(() => { useTransport.setState({ playing: false, loopA: null, loopB: null, loopOn: false }); setActiveSong(null); });

describe('linkedLaneIds', () => {
  it('the lanes, plus every lane of their parameter when its LINK is on', () => {
    load([lane('x', []), lane('y', []), lane('u', []), lane('v', []), lane('solo', [])], [vec2('pos', 'x', 'y', true), vec2('size', 'u', 'v', false)]);
    expect([...linkedLaneIds(['x'])].sort()).toEqual(['x', 'y']);
    expect([...linkedLaneIds(['u'])]).toEqual(['u']);                   // (LINK off: the lane alone)
    expect([...linkedLaneIds(['solo', 'y'])].sort()).toEqual(['solo', 'x', 'y']);
    expect([...linkedLaneIds([])]).toEqual([]);
  });
});

describe('magnetTargets — KEYS', () => {
  it('leaves out the moving keys, their lane and their LINKed lanes (a LINKed vec2); takes the keys of another lane in view', () => {
    load([
      lane('x', [[0, 0.2], [10, 0.5], [20, 0.8]]),
      lane('y', [[0, 0.3], [10, 0.6], [22, 0.1]]),
      lane('other', [[4, 0.1], [12, 0.9], [12, 0.2, 'stepped'], [31.5, 0.4], [100, 0.5]]),
    ], [vec2('pos', 'x', 'y', true)]);
    const moving = at('x', 10);
    const c = magnetTargets(only({ keys: true }), scope({ exclude: new Set([moving]), excludeLanes: linkedLaneIds(['x']) }));
    // OTHER's keys in the view (a cut's two keys on one beat are one target); its key at beat 100 is far out of view
    expect(beatsOf(c)).toEqual([4, 12, 31.5]);
    expect(c.every((t) => t.kind === 'keys' && t.label === 'key · OTHER')).toBe(true);
    // without the lane exclusion the moving lane's other keys and the LINKed lane's would pull — never the moving key itself
    const loose = magnetTargets(only({ keys: true }), scope({ exclude: new Set([moving]) }));
    expect(beatsOf(loose).sort((a, b) => a - b)).toEqual([0, 0, 4, 10, 12, 20, 22, 31.5]);
    expect(loose.filter((t) => t.beat === 10).map((t) => t.label)).toEqual(['key · Y']);
  });

  it('drops a lane too dense to aim at: 200 keys in a 400 px view (one per 8 px keeps it)', () => {
    const dense = Array.from({ length: 200 }, (_, i) => [i * 0.16, (i % 10) / 10] as KfPoint);
    load([lane('dense', dense), lane('other', [[4, 0.1]])]);
    expect(magnetTargets(only({ keys: true }), scope({ widthPx: 400 })).map((t) => t.label)).toEqual(['key · OTHER']);
    // 200 keys in 1600 px is one per 8 px: not too dense
    expect(magnetTargets(only({ keys: true }), scope({ widthPx: 1600 })).filter((t) => t.label === 'key · DENSE')).toHaveLength(200);
    // the count is the keys IN the view: the same lane seen 4 beats wide (some 25 keys in 400 px) is aimed at again
    expect(magnetTargets(only({ keys: true }), scope({ fromBeat: 40, toBeat: 44, widthPx: 400 }))).toEqual([]);
    const near = magnetTargets(only({ keys: true }), scope({ fromBeat: 8, toBeat: 12, widthPx: 400 }));
    expect(near.filter((t) => t.label === 'key · DENSE').length).toBeGreaterThan(25);   // (the view's keys, and a beat past each edge)
  });

  it('only the lanes KEYFRAMES draws: EXPAND shows one lane, a collapsed parameter hides its lanes', () => {
    load([lane('x', [[2, 0.2]]), lane('y', [[3, 0.3]]), lane('other', [[4, 0.1]])], [vec2('pos', 'x', 'y', false)]);
    expect(beatsOf(magnetTargets(only({ keys: true }), scope()))).toEqual([2, 3, 4]);
    E.kfSolo = 'other';
    expect(beatsOf(magnetTargets(only({ keys: true }), scope()))).toEqual([4]);
    E.kfSolo = null;
    E.paramGroups[0].collapsed = true;
    expect(beatsOf(magnetTargets(only({ keys: true }), scope()))).toEqual([4]);
  });

  it('a 0.001 cut on the moving lane is never a target: its leaving key dragged back onto its arriving key finds the grid, not the cut', () => {
    load([lane('x', [[0, 0.2], [8.25, 0.2], [8.251, 0.9], [16, 0.5]]), lane('other', [[30, 0.5]])]);
    const leaving = at('x', 8.251);
    const sc = scope({ exclude: new Set([leaving]), excludeLanes: linkedLaneIds(['x']) });
    const c = magnetTargets(only({ keys: true, playhead: true }), sc);
    expect(c.some((t) => Math.abs(t.beat - 8.25) < 0.01)).toBe(false);
    // 1000 px a beat: the arriving key 3 px from the pointer would win if it were a target — the ½ grid line wins
    const r = snapPointer(8.253, { snap: true, div: 0.5, kinds: only({ keys: true, playhead: true }), scope: sc, pxPerBeat: 1000, limit: 240 });
    expect(r).toEqual({ beat: 8.5, kind: 'grid', label: null });
  });
});

describe('magnetTargets — PLAYHEAD, SECTIONS, LOOP I/O, CUES, HITS', () => {
  it('PLAYHEAD is a target while paused, not while playing', () => {
    load([]);
    seekTo(8);                                                          // 8 s = beat 16
    expect(magnetTargets(only({ playhead: true }), scope())).toEqual([{ beat: 16, label: 'PLAYHEAD', kind: 'playhead' }]);
    useTransport.setState({ playing: true });
    expect(magnetTargets(only({ playhead: true }), scope())).toEqual([]);
  });

  it('SECTIONS: the start moved to its nearest drawn downbeat — CHORUS 2, 30 ms before bar 33, reads "CHORUS 2 ▸ bar 33" at beat 128', () => {
    load([]);
    const c = magnetTargets(only({ section: true }), scope({ fromBeat: 120, toBeat: 136 }));
    expect(c).toEqual([{ beat: 128, label: 'CHORUS 2 ▸ bar 33', kind: 'section' }]);
    expect(secondsToBeat(E.A!, 63.97)).toBeCloseTo(127.94, 9);          // (where the analysis put it)
    expect(magnetTargets(only({ section: true }), scope({ fromBeat: 0, toBeat: 16 }))).toEqual([{ beat: 0, label: 'VERSE 1 ▸ bar 1', kind: 'section' }]);
    // an unnamed section still names itself
    expect(magnetTargets(only({ section: true }), scope({ fromBeat: 190, toBeat: 210 }))).toEqual([{ beat: 200, label: 'section ▸ bar 51', kind: 'section' }]);
  });

  it('LOOP I/O and CUES sit on their EXACT beat — a cue 30 ms off a downbeat stays 30 ms off it', () => {
    load([], [], [
      { id: 'c1', t: 64.03, name: 'DROP', dept: 'LX', notes: '' },
      { id: 'c2', t: 70.2, name: '', dept: 'LX', notes: '' },
      { id: 'c3', t: 110, name: 'FAR', dept: 'LX', notes: '' },
    ]);
    useTransport.setState({ loopA: 16.2, loopB: 30.0304 });
    const c = magnetTargets(only({ loop: true, cues: true }), scope({ fromBeat: 30, toBeat: 142 }));
    expect(c).toEqual([
      { beat: 32.4, label: 'LOOP I', kind: 'loop' },
      { beat: 60.061, label: 'LOOP O', kind: 'loop' },                  // (on the keys' grid: 60.0608 → 60.061)
      { beat: 128.06, label: 'DROP', kind: 'cue' },
      { beat: 140.4, label: 'cue', kind: 'cue' },
    ]);
    // no loop until both points are set, the out after the in
    useTransport.setState({ loopA: 16.2, loopB: null });
    expect(magnetTargets(only({ loop: true }), scope({ fromBeat: 30, toBeat: 142 }))).toEqual([]);
  });

  it('HITS are the caller\'s — taken only when ticked, and only near the view', () => {
    load([]);
    const hits: SnapCandidate[] = [{ beat: 5.02, label: 'KICK', kind: 'hit' }, { beat: 60, label: 'SNARE / other', kind: 'hit' }];
    expect(magnetTargets(NONE, scope(), hits)).toEqual([]);
    expect(magnetTargets(only({ hits: true }), scope(), hits)).toEqual([hits[0]]);
  });

  it('nothing ticked, nothing gathered; without a song only the keys and the caller\'s hits', () => {
    load([lane('other', [[4, 0.1]])], [], [{ id: 'c1', t: 2, name: 'DROP', dept: 'LX', notes: '' }]);
    expect(magnetTargets(NONE, scope())).toEqual([]);
    songDataFor('kf-magnets').analysis = null;
    setActiveSong('kf-magnets');
    const all: MagnetKinds = { keys: true, playhead: true, section: true, loop: true, cues: true, hits: true };
    expect(magnetTargets(all, scope(), [{ beat: 5, label: 'KICK', kind: 'hit' }]).map((t) => t.kind)).toEqual(['keys', 'hit']);
  });
});

describe('snapPointer', () => {
  const cue = [{ id: 'c1', t: 64.03, name: 'DROP', dept: 'LX', notes: '' }];

  it('SNAP off ignores every magnet: free placement on the 1/1000-beat grid', () => {
    load([lane('other', [[128.05, 0.5]])], [], cue);
    const all: MagnetKinds = { keys: true, playhead: true, section: true, loop: true, cues: true, hits: true };
    const r = snapPointer(128.0612, { snap: false, div: 0.5, kinds: all, scope: scope({ fromBeat: 120, toBeat: 136 }), pxPerBeat: 100, limit: 240, extra: [{ beat: 128.06, label: 'KICK', kind: 'hit' }] });
    expect(r).toEqual({ beat: 128.061, kind: 'free', label: null });
  });

  it('SNAP on: the nearer of the grid line and a ticked target within 8 px — the cue 3 px from the pointer beats the bar line 9 px away', () => {
    load([], [], cue);
    const o = { snap: true, div: 4, kinds: only({ cues: true }), scope: scope({ fromBeat: 120, toBeat: 136 }), pxPerBeat: 100, limit: 240 };
    expect(snapPointer(128.09, o)).toEqual({ beat: 128.06, kind: 'cue', label: 'DROP' });
    // the pointer 1 px from the bar line: the bar line wins
    expect(snapPointer(128.01, o)).toEqual({ beat: 128, kind: 'grid', label: null });
    // no scope (a gesture without a px scale): the grid alone
    expect(snapPointer(128.09, { ...o, scope: null })).toEqual({ beat: 128, kind: 'grid', label: null });
  });

  it('keeps the beat inside [0, limit]', () => {
    load([]);
    expect(snapPointer(239.9, { snap: true, div: 4, kinds: NONE, scope: scope(), pxPerBeat: 10, limit: 239.5 }).beat).toBe(239.5);
    expect(snapPointer(-3, { snap: false, div: 4, kinds: NONE, scope: null, pxPerBeat: 10, limit: 240 }).beat).toBe(0);
  });
});
