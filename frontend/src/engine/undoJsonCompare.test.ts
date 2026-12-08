import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearHistory, jsonCopy, kfSig, kfSigCopy, pushUndo, redo, redoDepth, sameJson, sameKfSig, undo, undoTop } from './notes';
import { E, allSongData, setActiveSong, setNotes, songDataFor, type KfPoint, type KfTrack } from './state';
import type { Analysis } from './analysis';
import { useApp } from '@/store/app';
import { logEntries } from '@/log/log';

/*
 * 0.24.x — the history without the JSON text. Ctrl+Z after APPLY GRID on a song with a 200k-key lane cost ~300 ms:
 * the redo entry's copy (a JSON round trip), stepArea writing the keys out on both sides to name the step, and songSig
 * writing the whole song again; a push was another round trip. jsonCopy / sameJson walk the values with JSON's own
 * rules, so every copy, every label and every redo check is what it was — proven here against the JSON round trip and
 * the JSON texts themselves (the reference algorithm), on fuzzed values and on the history's own paths.
 */

// ---------- a seeded fuzz of JSON's corners ----------
function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => { s = (s + 0x6d2b79f5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
class Point { constructor(public x: number, public y?: number) {} }
const LEAVES: (() => unknown)[] = [
  () => 0, () => -0, () => NaN, () => Infinity, () => -Infinity, () => 1.5, () => 0.1 + 0.2, () => 1e21, () => -1e-7, () => 2 ** 53,
  () => '', () => 'linear', () => 'hold', () => '\ud800', () => 'é"\\', () => true, () => false, () => null, () => undefined,
  () => () => 1, () => Symbol('s'), () => new Date(0), () => new Point(1), () => new Point(2, undefined), () => Object(3), () => Object('x'), () => Object(false),
  () => new Map([[1, 2]]), () => ({ toJSON: (k: string) => `k:${k}` }), () => ({ toJSON: () => undefined }),
];
const KEYS = ['a', 'b', 'mode', '0', '10', '2', '__proto__', 'kfTracks', 'keys', 'x y'];
function gen(r: () => number, depth: number): unknown {
  const pick = r();
  if (depth <= 0 || pick < 0.45) return LEAVES[Math.floor(r() * LEAVES.length)]();
  if (pick < 0.6) { // a key: [beat, value, mode?] with every shape a key has had — the mode undefined, a hole
    const k: unknown[] = [gen(r, 0), gen(r, 0)];
    const m = r();
    if (m < 0.3) k.push('linear'); else if (m < 0.45) k.push(undefined); else if (m < 0.55) k.length = 3;
    return k;
  }
  if (pick < 0.8) {
    const n = Math.floor(r() * 5), a: unknown[] = [];
    for (let i = 0; i < n; i++) a.push(gen(r, depth - 1));
    if (r() < 0.1) a.length += 1; // a hole
    return a;
  }
  const o: Record<string, unknown> = r() < 0.1 ? Object.create(null) : {};
  const n = Math.floor(r() * 5);
  for (let i = 0; i < n; i++) {
    const k = KEYS[Math.floor(r() * KEYS.length)], v = gen(r, depth - 1);
    Object.defineProperty(o, k, { value: v, writable: true, enumerable: true, configurable: true });
  }
  return o;
}
/** A near twin: most of the time JSON-equal (a copy, or -0 / NaN / undefined swapped for what JSON writes the same). */
function twin(v: unknown, r: () => number): unknown {
  if (typeof v === 'number') { const x = r(); return x < 0.1 ? v + 1 : Object.is(v, 0) && x < 0.5 ? -0 : Number.isNaN(v) && x < 0.5 ? Infinity : v; }
  if (v === undefined && r() < 0.3) return () => 0;
  if (Array.isArray(v)) {
    const a = v.map((x) => twin(x, r));
    const x = r();
    if (x < 0.05) a.push(1); else if (x < 0.1 && a.length) a.pop(); else if (x < 0.15 && a.length) a.reverse();
    return a;
  }
  if (v && typeof v === 'object' && (Object.getPrototypeOf(v) === Object.prototype || Object.getPrototypeOf(v) === null)) {
    const o: Record<string, unknown> = {};
    const keys = Object.keys(v);
    if (r() < 0.05) keys.reverse(); // key order is part of the text
    for (const k of keys) Object.defineProperty(o, k, { value: twin((v as Record<string, unknown>)[k], r), writable: true, enumerable: true, configurable: true });
    if (r() < 0.05) o.extra = r() < 0.5 ? undefined : 1; // a field JSON leaves out — or one it writes
    return o;
  }
  return v;
}
/** The reference: what the history did before — the JSON text itself. */
const oldSame = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const oldCopy = (v: unknown) => JSON.parse(JSON.stringify(v)) as unknown;

describe('jsonCopy is the JSON round trip, sameJson the JSON text compared', () => {
  it('fuzzed values: jsonCopy deep-equals JSON.parse(JSON.stringify(x)) (strictly: -0, prototypes, no holes)', () => {
    const r = rng(31);
    let n = 0;
    for (let i = 0; i < 20000; i++) {
      const v = { root: gen(r, 4) };
      expect(jsonCopy(v)).toStrictEqual(oldCopy(v));
      // (and it writes the same text back: key order included)
      expect(JSON.stringify(jsonCopy(v))).toBe(JSON.stringify(v));
      n++;
    }
    expect(n).toBe(20000);
  });

  it('the corners by name', () => {
    const cases: unknown[] = [
      [[1, -0], [2, NaN, undefined], [3, Infinity, 'linear']], { a: undefined, b: () => 1, c: -0 }, [undefined, () => 1, Symbol('x')],
      new Array(3), { '10': 1, '2': 2, b: 3, a: 4 }, JSON.parse('{"__proto__":{"x":1}}'), { d: new Date(5), p: new Point(1, undefined) },
      [Object(1), Object('s'), Object(true)], { t: { toJSON: (k: string) => k } }, [{ toJSON: (k: string) => k }],
    ];
    for (const v of cases) expect(jsonCopy(v)).toStrictEqual(oldCopy(v));
    const proto = jsonCopy(JSON.parse('{"__proto__":{"x":1}}')) as object;
    expect(Object.getPrototypeOf(proto)).toBe(Object.prototype);
    expect(Object.keys(proto)).toEqual(['__proto__']);
    // a key's mode left undefined is null in the copy — as JSON wrote it
    expect(jsonCopy([[1, 0.5, undefined]])).toStrictEqual([[1, 0.5, null]]);
    expect(Object.is((jsonCopy([-0]) as number[])[0], 0)).toBe(true);
    // what JSON cannot write, it throws on as JSON does
    expect(() => oldCopy({ a: 1n })).toThrow(TypeError);
    expect(() => jsonCopy({ a: 1n })).toThrow(TypeError);
    expect(() => oldCopy(undefined)).toThrow(SyntaxError);
    expect(() => jsonCopy(undefined)).toThrow(SyntaxError);
  });

  it('fuzzed pairs: sameJson(a, b) is JSON.stringify(a) === JSON.stringify(b) — equal and unequal alike', () => {
    const r = rng(7);
    let equal = 0, unequal = 0;
    for (let i = 0; i < 20000; i++) {
      const a = gen(r, 4), b = r() < 0.8 ? twin(a, r) : gen(r, 4);
      const want = oldSame(a, b);
      expect(sameJson(a, b)).toBe(want);
      expect(sameJson(b, a)).toBe(want);
      if (want) equal++; else unequal++;
    }
    // (both sides of the property are exercised, not only the easy one)
    expect(equal).toBeGreaterThan(3000);
    expect(unequal).toBeGreaterThan(3000);
  });

  it('the corners by name: -0 is 0, NaN is Infinity is null, undefined is no field and null in an array, key order counts', () => {
    const pairs: [unknown, unknown][] = [
      [[1, -0], [1, 0]], [[NaN], [Infinity]], [[NaN], [null]], [[undefined], [null]], [[() => 1], [null]], [[1, 2, undefined], [1, 2]],
      [{ a: 1, b: undefined }, { a: 1 }], [{ a: 1, b: 2 }, { b: 2, a: 1 }], [{ a: undefined }, {}], [undefined, undefined], [undefined, null],
      [[, 1], [null, 1]], [new Date(3), new Date(3).toISOString()], [new Date(3), new Date(4)], [Object(2), 2], [new Point(1), { x: 1 }],
      [new Map([[1, 2]]), {}], [{ '2': 1, '10': 2 }, { '10': 2, '2': 1 }], [{ t: { toJSON: (k: string) => k } }, { t: 't' }], [[{ toJSON: (k: string) => k }], ['0']],
    ];
    for (const [a, b] of pairs) expect(sameJson(a, b)).toBe(oldSame(a, b));
  });

  it('splitting one field off the text: the whole texts match exactly when the rest matches and the field matches (songSig)', () => {
    const r = rng(99);
    let equal = 0;
    for (let i = 0; i < 20000; i++) {
      const a = { notes: gen(r, 2), sections: gen(r, 1), kfTracks: gen(r, 3), paramGroups: gen(r, 2), lanes: r() < 0.5 ? undefined : gen(r, 1) };
      // (songSig's fields come from one object literal: the same order on both sides, whatever each holds)
      const t = twin(a, r) as typeof a;
      const b = { notes: t.notes, sections: t.sections, kfTracks: r() < 0.85 ? t.kfTracks : gen(r, 3), paramGroups: t.paramGroups, lanes: t.lanes };
      const { kfTracks: ka, ...ra } = a, { kfTracks: kb, ...rb } = b;
      const split = JSON.stringify(ra) === JSON.stringify(rb) && sameJson(jsonCopy({ kfTracks: ka }), { kfTracks: kb });
      expect(split).toBe(oldSame(a, b));
      if (split) equal++;
    }
    expect(equal).toBeGreaterThan(3000);
  });

  it('stops at the first difference: two 200k-key lanes that differ at the first key read a handful of keys, not 400k', () => {
    const lane = (d: number): KfPoint[] => Array.from({ length: 200000 }, (_, i) => [i * 0.001 + (i === 0 ? d : 0), 0.5, 'linear'] as KfPoint);
    let reads = 0;
    const counted = (keys: KfPoint[]) => new Proxy(keys, { get(t, p, rcv) { if (typeof p === 'string' && /^\d+$/.test(p)) reads++; return Reflect.get(t, p, rcv); } });
    expect(sameJson(counted(lane(0)), counted(lane(0.001)))).toBe(false);
    expect(reads).toBeLessThanOrEqual(2);
    reads = 0;
    expect(sameJson(counted(lane(0)), counted(lane(0)))).toBe(true);
    expect(reads).toBe(400000);
  }, 20000);
});

// ---------- the redo check's packed lanes (kfSig) ----------
/** Keyframe lanes as the song holds them — and now and then as nothing has held them (every shape JSON reads). */
function genLanes(r: () => number): unknown {
  if (r() < 0.08) return gen(r, 3);
  const lanes: unknown[] = [];
  for (let n = Math.floor(r() * 4), i = 0; i < n; i++) {
    if (r() < 0.08) { lanes.push(gen(r, 2)); continue; }
    const keys: unknown[] = [];
    for (let m = Math.floor(r() * 7), j = 0; j < m; j++) {
      const x = r(), num = () => { const y = r(); return y < 0.08 ? -0 : y < 0.12 ? NaN : y < 0.15 ? Infinity : Math.round(r() * 8000) / 1000; };
      if (x < 0.06) { keys.push(gen(r, 1)); continue; }
      const k: unknown[] = [num(), num()];
      const md = r();
      if (md < 0.35) k.push('linear'); else if (md < 0.45) k.push(undefined); else if (md < 0.52) k.push(null); else if (md < 0.57) k.length = 3; else if (md < 0.6) k.push('hold', 1);
      if (r() < 0.03) Object.defineProperty(k, 'toJSON', { value: () => [1, 2] });
      keys.push(k);
    }
    if (r() < 0.05) keys.length += 1; // a hole
    const fields: [string, unknown][] = [['id', `t${i}`], ['name', r() < 0.1 ? undefined : 'Dimmer'], ['addr', '/dim'], ['color', '#f0f'], ['smooth', r() < 0.5], ['keys', r() < 0.04 ? gen(r, 1) : keys]];
    if (r() < 0.2) fields.push(['moodKey', r() < 0.5 ? undefined : 'Glow']);
    if (r() < 0.03) fields.push(['__proto__', { a: 1 }]);
    if (r() < 0.1) fields.reverse(); // field order is part of the text
    const o: Record<string, unknown> = r() < 0.05 ? Object.create(null) : {};
    for (const [k, v] of fields) Object.defineProperty(o, k, { value: v, writable: true, enumerable: true, configurable: true });
    if (r() < 0.03) Object.defineProperty(o, 'toJSON', { value: () => ({ id: 'j' }) });
    lanes.push(o);
  }
  if (r() < 0.05) lanes.length += 1;
  return lanes;
}
/** A near twin of lanes, with the edits a key takes: a mode undefined for null (JSON-equal) or for no mode (not). */
function twinLanes(v: unknown, r: () => number): unknown {
  const t = twin(v, r);
  if (Array.isArray(t)) for (const l of t) {
    const keys = (l as { keys?: unknown } | null)?.keys;
    if (!Array.isArray(keys)) continue;
    for (const k of keys) if (Array.isArray(k) && r() < 0.1) { if (k.length === 3 && k[2] === undefined) k[2] = null; else if (k.length === 2) k.push(undefined); else if (k.length === 3 && k[2] == null) k.length = 2; }
  }
  return t;
}

describe('the redo check keeps the lanes packed, and reads them as JSON did', () => {
  it('fuzzed lanes: sameKfSig(kfSig(a), b) is the JSON text compared, and kfSigCopy is the JSON round trip', () => {
    const r = rng(2024);
    let equal = 0, unequal = 0, packed = 0;
    for (let i = 0; i < 20000; i++) {
      const a = genLanes(r), b = twinLanes(a, r);
      const text = JSON.stringify({ kfTracks: a });
      const sig = kfSig(a);
      if ('tracks' in sig) packed += sig.tracks.filter((t) => 'packed' in t).length;
      expect(kfSigCopy(sig)).toStrictEqual((oldCopy({ kfTracks: a }) as { kfTracks?: unknown }).kfTracks);
      const same = sameKfSig(sig, b);
      expect(same).toBe(text === JSON.stringify({ kfTracks: b }));
      expect(sameKfSig(sig, a)).toBe(true);
      if (same) equal++; else unequal++;
    }
    expect(equal).toBeGreaterThan(3000);
    expect(unequal).toBeGreaterThan(3000);
    expect(packed).toBeGreaterThan(10000);
  });

  it('the corners by name', () => {
    const lane = (keys: unknown[], extra: Record<string, unknown> = {}) => [{ id: 'd', name: 'D', keys, ...extra }];
    const cases: [unknown, unknown][] = [
      [lane([[4, 0]]), lane([[4, -0]])], [lane([[-0, 0]]), lane([[0, 0]])], [lane([[4, 0]]), lane([[4, 0, undefined]])],
      [lane([[4, 0, undefined]]), lane([[4, 0, null]])], [lane([[4, 0, 'linear']]), lane([[4, 0, 'hold']])], [lane([[4, NaN]]), lane([[4, null]])],
      [lane([[4, NaN]]), lane([[4, 0]])], [lane([[4, 1]]), lane([{ toJSON: () => [4, 1] }])], [lane([[4, 1]]), lane([[4, 1], [5, 1]])],
      [lane([[4, 1]]), lane([[4, 1]], { moodKey: undefined })], [lane([[4, 1]]), lane([[4, 1]], { moodKey: 'x' })],
      [[{ keys: [[1, 2]], id: 'a' }], [{ id: 'a', keys: [[1, 2]] }]], [lane([[4, 1]]), [lane([[4, 1]])[0], undefined]],
      [undefined, lane([])], [undefined, () => 1], [lane([]), { 0: lane([])[0] }], [lane([undefined]), lane([null])],
    ];
    for (const [a, b] of cases) {
      expect(sameKfSig(kfSig(a), b)).toBe(oldSame({ kfTracks: a }, { kfTracks: b }));
      expect(sameKfSig(kfSig(b), a)).toBe(oldSame({ kfTracks: a }, { kfTracks: b }));
      expect(kfSigCopy(kfSig(a))).toStrictEqual((oldCopy({ kfTracks: a }) as { kfTracks?: unknown }).kfTracks);
    }
  });

  it('a 200k-key lane packs into two Float64Arrays and a mode list — no key kept as an array — and is its own after', () => {
    const lanes = [bigLane()];
    const text = JSON.stringify({ kfTracks: lanes });
    const sig = kfSig(lanes);
    if (!('tracks' in sig) || !('packed' in sig.tracks[0])) throw new Error('not packed');
    const p = sig.tracks[0].packed;
    expect(p.b).toBeInstanceOf(Float64Array);
    expect(p.v).toBeInstanceOf(Float64Array);
    expect(p.b.length).toBe(BIG);
    expect(p.m.every((m) => m === 0 || m === 'linear')).toBe(true);
    expect(p.meta).toStrictEqual({ id: 'big', name: 'Big', addr: '/big', color: '#fff', smooth: false, keys: [] });
    // the lanes edited after: the sig is still the lanes as they were
    for (const k of lanes[0].keys) k[0] *= 1.01;
    expect(sameKfSig(sig, lanes)).toBe(false);
    expect(sameKfSig(sig, (JSON.parse(text) as { kfTracks: unknown }).kfTracks)).toBe(true);
    // unpacked twice: two lanes of their own, neither the sig's
    const c1 = kfSigCopy(sig)!, c2 = kfSigCopy(sig)!;
    expect(c1).not.toBe(c2);
    expect(c1[0].keys).not.toBe(c2[0].keys);
    c1[0].keys[0][0] = 99;
    expect(sameKfSig(sig, c2)).toBe(true);
  }, 20000);
});

// ---------- the history's own paths on a 200k-key lane ----------
function analysis(): Analysis {
  const f = new Float32Array(900).fill(0.5);
  return { dur: 30, sr: 44100, bpm: 120, beatDur: 0.5, totalBeats: 60,
    beats: Array.from({ length: 60 }, (_, i) => i / 2 + 0.1), downbeats: [0.1, 2.1],
    C: { full: f, low: f, bass: f, mid: f, high: f, pitch: f, energy: f, brightness: f, vocal: f, density: f },
    flux: f, wpk: f, pitchData: f, events: { KICK: [], SNARE: [], HAT: [] }, allEvents: [],
    sections: [{ start: 0, end: 30, name: 'Song', e: 0.5, color: '#fff' }], bassNotes: [] } as Analysis;
}
const BIG = 200000;
function bigLane(): KfTrack {
  const keys: KfPoint[] = [];
  for (let i = 0; i < BIG; i++) keys.push(i % 3 ? [i * 0.001, (i % 97) / 97, 'linear'] : [i * 0.001, 0.5]);
  return { id: 'big', name: 'Big', addr: '/big', color: '#fff', smooth: false, keys };
}
const lastLogId = () => logEntries().at(-1)?.id ?? 0;
const msgsSince = (mark: number) => logEntries().filter((e) => e.id > mark).map((e) => e.msg);
/** Every character JSON.stringify writes and JSON.parse reads while `fn` runs. */
function jsonVolume(fn: () => void): { written: number; read: number } {
  const stringify = JSON.stringify.bind(JSON), parse = JSON.parse.bind(JSON);
  let written = 0, read = 0;
  const s = vi.spyOn(JSON, 'stringify').mockImplementation(((...a: Parameters<typeof JSON.stringify>) => { const t = stringify(...a); written += t?.length ?? 0; return t; }) as typeof JSON.stringify);
  const p = vi.spyOn(JSON, 'parse').mockImplementation(((...a: Parameters<typeof JSON.parse>) => { read += a[0].length; return parse(...a); }) as typeof JSON.parse);
  try { fn(); } finally { s.mockRestore(); p.mockRestore(); }
  return { written, read };
}

beforeEach(() => {
  clearHistory();
  allSongData().clear();
  useApp.setState({ songs: [] });
  E.lanes = [{ name: 'Low', color: '#f00' }];
  songDataFor('json').analysis = analysis();
  setActiveSong('json');
  setNotes([]);
  E.kfTracks = [bigLane()];
  songDataFor('json').kfTracks = E.kfTracks;
  E.paramGroups = []; songDataFor('json').paramGroups = [];
});
afterEach(() => vi.restoreAllMocks());

describe('the history on a 200k-key lane writes no keys as text', () => {
  it('push, APPLY-GRID-like re-time, Ctrl+Z, Ctrl+Y: under 2 kB of JSON text in all (the old paths wrote and read the lane 7 times)', () => {
    const laneText = JSON.stringify(E.kfTracks).length;
    expect(laneText).toBeGreaterThan(2_000_000);
    const push = jsonVolume(() => pushUndo());
    const before = oldCopy(E.kfTracks);
    for (const k of E.kfTracks[0].keys) k[0] *= 1.01;
    const after = oldCopy(E.kfTracks);
    const mark = lastLogId();
    let ok = false;
    const u = jsonVolume(() => { ok = undo(); });
    expect(ok).toBe(true);
    expect(msgsSince(mark).some((m) => m.startsWith('undo · keyframes · '))).toBe(true);
    expect(E.kfTracks).toStrictEqual(before);
    const r = jsonVolume(() => { ok = redo(); });
    expect(ok).toBe(true);
    expect(E.kfTracks).toStrictEqual(after);
    // before: the push's round trip (write + read), the undo's round trip, stepArea's two texts and songSig's, the redo's
    // songSig and round trip — each at least the lane's text
    for (const v of [push, u, r]) { expect(v.written).toBeLessThan(2000); expect(v.read).toBeLessThan(2000); }
  }, 20000);

  it('the redo step takes the copy its check walked: JSON-equal to the lanes at the redo, and not the live lanes', () => {
    pushUndo();
    for (const k of E.kfTracks[0].keys) k[0] *= 1.01;
    expect(undo()).toBe(true);
    const atRedo = oldCopy(E.kfTracks);
    expect(redo()).toBe(true);
    const step = undoTop() as { kfTracks: KfTrack[] };
    expect(step.kfTracks).toStrictEqual(atRedo);
    expect(step.kfTracks).not.toBe(E.kfTracks);
    expect(step.kfTracks[0].keys).not.toBe(E.kfTracks[0].keys);
    // and it is the step's own: the undo of the redo puts the lanes back as the redo found them
    expect(undo()).toBe(true);
    expect(E.kfTracks).toStrictEqual(atRedo);
  }, 20000);

  it('the redo check reads JSON as JSON did: -0 for 0 passes, a mode written undefined (null in the text) refuses', () => {
    E.kfTracks = [{ id: 'dim', name: 'Dimmer', addr: '/dim', color: '#f0f', smooth: false, keys: [[4, 0], [8, 0.8, 'linear']] as KfPoint[] }];
    songDataFor('json').kfTracks = E.kfTracks;
    pushUndo();
    E.kfTracks[0].keys[1][0] = 10;
    expect(undo()).toBe(true);
    // JSON writes -0 as 0 and NaN as null: the same song to the check
    E.kfTracks[0].keys[0][1] = -0;
    expect(redoDepth()).toBe(1);
    expect(redo()).toBe(true);
    expect(E.kfTracks[0].keys[1][0]).toBe(10);
    expect(undo()).toBe(true);
    // [4, 0, undefined] writes "[4,0,null]" where the undo left "[4,0]": the song changed, the redo is refused
    (E.kfTracks[0].keys[0] as unknown[]).push(undefined);
    const mark = lastLogId();
    expect(redo()).toBe(false);
    expect(msgsSince(mark).some((m) => m.startsWith('redo refused'))).toBe(true);
    expect(redoDepth()).toBe(0);
  });

  it('a lane renamed since the undo still refuses the redo (the keys the same)', () => {
    pushUndo();
    for (const k of E.kfTracks[0].keys) k[1] = 1;
    expect(undo()).toBe(true);
    E.kfTracks[0].name = 'Renamed';
    expect(redo()).toBe(false);
    expect(redoDepth()).toBe(0);
  }, 20000);
});
