/**
 * 0.25.0 — the MODE REGISTRY (parameterEvaluation.MODE_REGISTRY, modeUi.MODE_UI). Every reader that used to spell the
 * five named modes out by hand now asks the registry, each keeping its own policy — and must answer bit for bit what it
 * answered at efcc896 (0.24.2). The readers of that build are FROZEN below (with the bendTau / bendMode / easeUnit they
 * called, so the proof does not lean on the code under test) and run against the new ones over one corpus: the bendTau
 * TABLE plus the strings a key has been seen or feared to carry, × both lane defaults × points across a segment.
 *
 * Two differences are deliberate and pinned: the canvas's old glyph table was an object literal, so 'constructor',
 * '__proto__', 'toString' and 'hasOwnProperty' handed back its prototype's members — glyphOfMode says '' for them, and
 * namedMode calls none of them a mode.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import {
  canonicalMode, easeSlope, easeUnit, EVALUATOR_VERSION, isNamedMode, MODE_REGISTRY, modeKindOf, namedMode, segmentMode, segmentModeString,
  type NamedMode, type SegmentMode,
} from './parameterEvaluation';
import { glyphOfMode, MODE_LIST_TEXT, MODE_UI } from './modeUi';
import { cleanMode, mirrorMode as utilMirrorMode, modeOf, segProgress, segValue } from './kfGen/util';
import { unitCurveKeys } from './kfGen/waves';
import { INTERP_MODES, keyMode, mirrorMode as kfEditMirrorMode, segmentTau } from './kfEdit';
import { easeLabel, easeOf } from './easeClip';
import { handleMcpRequest, TOOLS } from './mcp';
import { E, setActiveSong, songDataFor, type KfPoint, type KfTrack } from './state';
import { useProject } from './projectStore';
import { useApp } from '@/store/app';
import { usePrefs } from '@/persist/prefs';
import type { Analysis } from './analysis';

// ---------- efcc896, frozen ----------

/** The modes of efcc896's evaluator: the frozen copies switch over these (0.26.0's 'ease' is not one of them). */
type OldSegmentMode = Exclude<SegmentMode, 'ease'>;

function oldBendTau(mode: unknown): number {
  if (typeof mode !== 'string' || !mode.startsWith('bend:')) return NaN;
  const tau = Number(mode.slice(5));
  if (!Number.isFinite(tau)) return NaN;
  const t = Math.max(-1, Math.min(1, tau));
  return Math.abs(t) < 5e-4 ? NaN : t;
}
function oldBendMode(tau: number): string {
  if (!Number.isFinite(tau)) return 'linear';
  const t = Math.max(-1, Math.min(1, tau));
  if (Math.abs(t) < 5e-4) return 'linear';
  if (t >= 1 - 5e-4) return 'easeout';
  if (t <= -1 + 5e-4) return 'easein';
  const s = t.toFixed(3);
  return Number(s) === 0 ? 'linear' : `bend:${s}`;
}
function oldEaseUnit(mode: OldSegmentMode, tau: number, u: number): number {
  switch (mode) {
    case 'smooth': return u * u * (3 - 2 * u);
    case 'easein': return u * u * u;
    case 'easeout': return 1 - Math.pow(1 - u, 3);
    case 'bend': return tau > 0 ? (1 - tau) * u + tau * (1 - Math.pow(1 - u, 3)) : (1 + tau) * u - tau * (u * u * u);
    case 'linear': case 'stepped': return u;
  }
}
// parameterEvaluation
function oldSegmentMode(key: KfPoint, trackSmooth: boolean | undefined): OldSegmentMode {
  const m = key[2] || (trackSmooth !== false ? 'smooth' : 'linear');
  if (m === 'smooth' || m === 'stepped' || m === 'easein' || m === 'easeout') return m;
  return Number.isNaN(oldBendTau(m)) ? 'linear' : 'bend';
}
function oldSegmentBend(key: KfPoint): number { const t = oldBendTau(key[2]); return Number.isNaN(t) ? 0 : t; }
function oldSegmentModeString(key: KfPoint, trackSmooth: boolean | undefined): string {
  const mode = oldSegmentMode(key, trackSmooth);
  return mode === 'bend' ? oldBendMode(oldSegmentBend(key)) : mode;
}
// kfGen/util
function oldCleanMode(m: unknown): string | null {
  if (m === 'linear' || m === 'smooth' || m === 'stepped' || m === 'easein' || m === 'easeout') return m;
  if (typeof m !== 'string' || !m.startsWith('bend:')) return null;
  const tau = oldBendTau(m);
  return Number.isNaN(tau) ? 'linear' : oldBendMode(tau);
}
const oldModeOf = (k: KfPoint): string => oldCleanMode(k[2]) ?? 'linear';
function oldSegProgress(mode: string, u: number): number {
  if (mode === 'stepped') return 0;
  if (mode === 'smooth') return oldEaseUnit('smooth', 0, u);
  if (mode === 'easein') return oldEaseUnit('easein', 0, u);
  if (mode === 'easeout') return oldEaseUnit('easeout', 0, u);
  const tau = oldBendTau(mode);
  return Number.isNaN(tau) ? u : oldEaseUnit('bend', tau, u);
}
function oldSegValue(k0: KfPoint, k1: KfPoint, b: number, smooth: boolean): number {
  const [b0, v0] = k0, [b1, v1] = k1;
  if (b <= b0) return v0;
  const m = k0[2] || (smooth !== false ? 'smooth' : 'linear');
  if (m === 'stepped') return v0;
  let t = (b - b0) / Math.max(1e-6, b1 - b0);
  if (m === 'smooth') t = t * t * (3 - 2 * t); else if (m === 'easein') t = t * t * t; else if (m === 'easeout') t = 1 - Math.pow(1 - t, 3);
  else { const tau = oldBendTau(m); if (!Number.isNaN(tau)) t = oldEaseUnit('bend', tau, t); }
  return v0 + (v1 - v0) * t;
}
function oldUtilMirrorMode(mode: string | undefined): string | undefined {
  if (mode === 'easein') return 'easeout';
  if (mode === 'easeout') return 'easein';
  const tau = oldBendTau(mode);
  if (!Number.isNaN(tau)) return oldBendMode(-tau);
  return mode;
}
// kfGen/waves unitCurveKeys, its points branch
function oldUnitPoints(pts: KfPoint[]): KfPoint[] {
  const clamp01 = (v: number) => (v > 1 ? 1 : v < 0 ? 0 : v);
  const ok = new Set(['linear', 'smooth', 'stepped', 'easein', 'easeout']);
  const out = pts.filter((k) => Number.isFinite(k[0]) && Number.isFinite(k[1])).map((k): KfPoint => [clamp01(k[0]), clamp01(k[1]), k[2] && ok.has(k[2]) ? k[2] : 'linear']).sort((a, b) => a[0] - b[0]);
  if (!out.length) return [];
  if (out[0][0] > 0) out.unshift([0, out[0][1], 'linear']);
  if (out[out.length - 1][0] < 1) out.push([1, out[out.length - 1][1], 'linear']);
  return out;
}
// kfEdit
const OLD_INTERP_MODES = [
  { mode: 'linear', label: 'Linear', glyph: '╱' },
  { mode: 'smooth', label: 'Smooth', glyph: '∿' },
  { mode: 'stepped', label: 'Stepped', glyph: '⊓' },
  { mode: 'easein', label: 'Ease In', glyph: '◜' },
  { mode: 'easeout', label: 'Ease Out', glyph: '◝' },
];
function oldKeyMode(key: KfPoint, tr: Pick<KfTrack, 'smooth'>): string {
  return key[2] || (tr.smooth !== false ? 'smooth' : 'linear');
}
function oldKfEditMirrorMode(mode: string | undefined): string | undefined {
  if (mode === 'easein') return 'easeout';
  if (mode === 'easeout') return 'easein';
  const tau = oldBendTau(mode);
  if (!Number.isNaN(tau)) {
    const canonical = oldBendMode(tau);
    const same = canonical === 'easeout' ? tau === 1 : canonical === 'easein' ? tau === -1 : oldBendTau(canonical) === tau;
    return same ? oldBendMode(-tau) : `bend:${-tau}`;
  }
  return mode;
}
function oldSegmentTau(key: KfPoint, tr: Pick<KfTrack, 'smooth'>): number | null {
  const m = oldKeyMode(key, tr);
  if (m === 'linear') return 0;
  if (m === 'easein') return -1;
  if (m === 'easeout') return 1;
  const tau = oldBendTau(m);
  return Number.isNaN(tau) ? null : tau;
}
// easeClip
const oldIsNamedMode = (m: string) => m === 'linear' || m === 'smooth' || m === 'stepped' || m === 'easein' || m === 'easeout';
function oldEaseOf(key: KfPoint, tr: Pick<KfTrack, 'smooth'>): string {
  const m = key[2];
  if (!m) return oldKeyMode(key, tr);
  if (oldIsNamedMode(m) || Number.isFinite(oldBendTau(m))) return m;
  return oldSegmentModeString(key, tr.smooth);
}
function oldEaseLabel(mode: string): string {
  switch (mode) {
    case 'linear': return 'Linear';
    case 'smooth': return 'Smooth';
    case 'stepped': return 'Stepped';
    case 'easein': return 'Ease In';
    case 'easeout': return 'Ease Out';
  }
  const tau = oldBendTau(mode);
  if (!Number.isFinite(tau)) return mode;
  return `Bend ${tau > 0 ? '+' : '−'}${Math.abs(tau).toFixed(2)} ${tau > 0 ? 'out' : 'in'}`;
}
// drawKf
const OLD_MODE_GLYPH: Record<string, string> = { linear: '╱', smooth: '∿', stepped: '⊓', easein: '◜', easeout: '◝' };
const oldGlyphOf = (mode: string) => OLD_MODE_GLYPH[mode] ?? (Number.isNaN(oldBendTau(mode)) ? '' : '⌒');
// mcp.ts, the three texts — e357446's strings with the 0.26.0 MODE_LIST_TEXT spliced where efcc896's list stood (the list
// gained `ease:<s0>,<s1>` on purpose in 0.26.0; the get/set descriptions below pin the span-exact 0.26.0 contract)
const GET_KEYFRAMES_TEXT = 'Keyframe tracks of a song with their keys [beat, value 0–1, mode]. The mode is the interpolation of the segment that starts at the key — linear, smooth, stepped, easein, easeout, bend:<τ> or ease:<s0>,<s1> (bend −1 … 1; ease slopes 0 … 3) — spelled out even where it is the lane default; the last key carries one only when it has its own.';
const SET_KEYFRAMES_TEXT = "Write keys onto a keyframe track of the active song: [beat, value 0–1] or [beat, value, mode] (mode as get_keyframes gives it: linear, smooth, stepped, easein, easeout, bend:<τ> or ease:<s0>,<s1>). The keys you send own the span from your first beat to your last: every key the track had between them, or on one of your beats, is replaced by what you send, and every key outside that span stays exactly as it was — the segments either side simply lead into your first and out of your last key. So a read, a change of values and a write back keeps every shape, and a phrase you write is never interleaved with old keys; to change one key, send that one key (it replaces the key on its beat, or is added). A key without a mode keeps the mode of the key it replaces, else the shape the track had at that beat, else the mode of the key before it. Beats snap to 1e-3. A key before beat 0 or past the song's end is left out (counted as outsideSong), never moved onto the song's first or last beat. Creates the track when it does not exist. replace=true clears the track first. Two keys on one beat are a cut (the value arriving, then the value leaving, in the order sent) and land as one — a cut is never turned into a ramp by a key sent near it; a third key on one beat is dropped (the first and the last stay, counted as leftOut). The result says the span it owned (span), the keys it replaced (replaced) and the keys written (written). One call is one undo step; a call that leaves the track playing exactly as it did, the last key's own mode included (get_keyframes, then set_keyframes of the same keys), changes nothing and takes none (unchanged: true).";
const oldUnknownMode = (m: unknown) => `unknown mode ${JSON.stringify(m)} — linear, smooth, stepped, easein, easeout, bend:<τ> or ease:<s0>,<s1>`;

// ---------- the corpus ----------

/** parameterEvaluation.test's bendTau TABLE (its modes), then what a key has been seen or feared to carry. */
const CORPUS: unknown[] = [
  'bend:0.35', 'bend:-0.8', 'bend:0.0003', 'bend:0.0004999', 'bend:0.0005', 'bend:-0.0005', 'bend:1.5', 'bend:-7', 'bend:-0', 'bend:0', 'bend:',
  'bend:abc', 'bend:NaN', 'bend:Infinity', 'bend:-Infinity', 'BEND:0.5', ' bend:0.3', 'bend', 0.35, null, undefined, {}, '', 'linear', 'easein',
  'easeout', 'smooth', 'stepped', 'nonsense',
  'bend:0.3456', 'bend:0.9996', 'bend:1', 'bend:-1', 'bend:0.12345678', 'bend: 0.3', 'bend:0x1', 'bend:1e-1', 'foo', '', undefined, 0.35,
  'constructor', '__proto__', 'toString', 'hasOwnProperty',
];
const OWN_PROPERTY_NAMES = ['constructor', '__proto__', 'toString', 'hasOwnProperty'];
const US = [0, 1e-9, 0.25, 0.5, 0.999, 1];
const NAMED = ['linear', 'smooth', 'stepped', 'easein', 'easeout'];
const keyOf = (m: unknown, b = 0, v = 0.2): KfPoint => [b, v, m] as unknown as KfPoint;
const show = (m: unknown) => (typeof m === 'string' ? JSON.stringify(m) : String(m));

/** Object.is for numbers / strings / null / undefined, deep equality for arrays — one failure names the reader and the input. */
function same(reader: string, input: string, got: unknown, want: unknown) {
  const ok = Array.isArray(want) ? JSON.stringify(got) === JSON.stringify(want) : Object.is(got, want);
  if (!ok) expect({ reader, input, got }).toEqual({ reader, input, got: want });
}

describe('every reader switched to the registry answers what efcc896 answered', () => {
  it('the corpus is the bendTau TABLE plus the extra strings, and it is walked in full', () => {
    expect(CORPUS.length).toBe(45);
    expect(CORPUS).toEqual(expect.arrayContaining(OWN_PROPERTY_NAMES));
  });

  for (const smooth of [true, false]) {
    it(`mode strings, lane default ${smooth ? 'smooth' : 'linear'}: cleanMode, canonicalMode, modeOf, keyMode, segmentMode, segmentModeString, segmentTau, easeOf, both mirrorModes, easeLabel`, () => {
      let n = 0;
      const tr = { smooth };
      for (const m of CORPUS) {
        const k = keyOf(m), s = show(m);
        same('util.cleanMode', s, cleanMode(m), oldCleanMode(m));
        same('canonicalMode', s, canonicalMode(m), oldCleanMode(m));
        same('util.modeOf', s, modeOf(k), oldModeOf(k));
        same('kfEdit.keyMode', s, keyMode(k, tr), oldKeyMode(k, tr));
        same('segmentMode', s, segmentMode(k, smooth), oldSegmentMode(k, smooth));
        same('segmentModeString', s, segmentModeString(k, smooth), oldSegmentModeString(k, smooth));
        same('kfEdit.segmentTau', s, segmentTau(k, tr), oldSegmentTau(k, tr));
        same('easeClip.easeOf', s, easeOf(k, tr), oldEaseOf(k, tr));
        same('util.mirrorMode', s, utilMirrorMode(m as string), oldUtilMirrorMode(m as string));
        same('kfEdit.mirrorMode', s, kfEditMirrorMode(m as string), oldKfEditMirrorMode(m as string));
        same('easeClip.easeLabel', s, easeLabel(m as string), oldEaseLabel(m as string));
        // the kind a key plays as: what segmentMode made of a mode the key does carry
        if (m) same('modeKindOf ?? linear', s, modeKindOf(m) ?? 'linear', oldSegmentMode(k, smooth));
        n++;
      }
      expect(n).toBe(CORPUS.length);
    });

    it(`segments, lane default ${smooth ? 'smooth' : 'linear'}: segProgress and segValue at u ∈ {0, 1e-9, ¼, ½, 0.999, 1} (and before, and on a sub-floor segment)`, () => {
      let n = 0;
      for (const m of CORPUS) {
        const s = show(m);
        for (const u of US) {
          same('util.segProgress', `${s} u=${u}`, segProgress(m as string, u), oldSegProgress(m as string, u));
          // a 4-beat segment, a 1e-7-beat one (under the 1e-6 divisor floor), and a beat at or before its start
          const k0 = keyOf(m, 2, 0.2), k1: KfPoint = [6, 0.9], k1short: KfPoint = [2 + 1e-7, 0.9];
          for (const [a, b, x] of [[k0, k1, 2 + 4 * u], [k0, k1short, 2 + 1e-7 * u], [k0, k1, 2 - u]] as [KfPoint, KfPoint, number][]) {
            same('util.segValue', `${s} b=${x}`, segValue(a, b, x, smooth), oldSegValue(a, b, x, smooth));
            n++;
          }
        }
      }
      expect(n).toBe(CORPUS.length * US.length * 3);
    });
  }

  it('the CURVE LAB points branch of unitCurveKeys keeps only the named modes, as its Set did', () => {
    for (const m of CORPUS) {
      const pts = [keyOf(m, 0.2, 0.3), [0.5, 0.9, 'smooth'] as KfPoint, keyOf(m, 0.8, 0.6)];
      same('waves.unitCurveKeys', show(m), unitCurveKeys({ kind: 'points', name: 'p', pts }), oldUnitPoints(pts));
    }
  });

  it('glyphOfMode is the canvas glyph table — except the four own-property names, which are no mode (the pinned difference)', () => {
    for (const m of CORPUS) {
      if (OWN_PROPERTY_NAMES.includes(m as string)) continue;
      same('glyphOfMode', show(m), glyphOfMode(m as string), oldGlyphOf(m as string));
    }
    for (const m of OWN_PROPERTY_NAMES) {
      expect(glyphOfMode(m)).toBe('');
      expect(typeof oldGlyphOf(m)).not.toBe('string');                     // the old table's prototype member, not a glyph
      expect(namedMode(m)).toBeUndefined();
      expect(isNamedMode(m)).toBe(false);
      expect(modeKindOf(m)).toBeNull();
    }
    expect(glyphOfMode('bend:0.35')).toBe('⌒');
    expect(glyphOfMode('bend:0.0003')).toBe('');
    expect(glyphOfMode(undefined)).toBe('');
  });

  it('namedMode / isNamedMode / modeKindOf: the five named modes, a valid bend, nothing else', () => {
    for (const m of CORPUS) {
      const named = typeof m === 'string' && NAMED.includes(m);
      expect({ m, name: namedMode(m)?.name }).toEqual({ m, name: named ? m : undefined });
      expect({ m, is: isNamedMode(m) }).toEqual({ m, is: named });
      const kind = named ? m : Number.isNaN(oldBendTau(m)) ? null : 'bend';
      expect({ m, kind: modeKindOf(m) }).toEqual({ m, kind });
    }
  });
});

describe('the registry itself', () => {
  it('lists the five named modes in menu order with their kind, curvature and mirror — no new NAMED mode; the evaluator is eval.3 (0.26.0: the EASE kind)', () => {
    expect(MODE_REGISTRY.map((d) => d.name)).toEqual(NAMED);
    expect(MODE_REGISTRY.map((d) => d.kind)).toEqual(NAMED);
    expect(MODE_REGISTRY.map((d) => d.tau)).toEqual([0, null, null, -1, 1]);
    expect(MODE_REGISTRY.map((d) => d.mirror)).toEqual(['linear', 'smooth', 'stepped', 'easeout', 'easein']);
    expect(MODE_REGISTRY.map((d) => d.maxSlope)).toEqual([1, 1.5, 0, 3, 3]);
    for (const d of MODE_REGISTRY) {
      expect(namedMode(d.name)).toBe(d);
      expect(namedMode(d.mirror)!.mirror).toBe(d.name);                  // mirroring twice is the mode itself
    }
    expect(Object.isFrozen(MODE_REGISTRY)).toBe(true);
    expect(MODE_REGISTRY.every((d) => Object.isFrozen(d))).toBe(true);
    expect(EVALUATOR_VERSION).toBe('strukture.eval.3');
  });

  it('a curvature is the bend it plays as: easeUnit(bend, τ) IS the named mode, bit for bit, for linear, ease-in and ease-out', () => {
    for (const d of MODE_REGISTRY) {
      if (d.tau == null) continue;
      for (let i = 0; i <= 1000; i++) {
        const u = i / 1000;
        if (!Object.is(easeUnit('bend', d.tau, u), easeUnit(d.kind, 0, u))) expect({ mode: d.name, u }).toBe('bit-identical');
      }
    }
  });

  it('the mirror plays the mode backwards: 1 − P(1 − u) = P_mirror(u) within 1e-15 (stepped holds, so it has no curve to mirror)', () => {
    for (const d of MODE_REGISTRY) {
      if (d.kind === 'stepped') continue;
      const mirror = namedMode(d.mirror)!;
      for (let i = 0; i <= 1000; i++) {
        const u = i / 1000;
        expect(Math.abs((1 - easeUnit(d.kind, 0, 1 - u)) - easeUnit(mirror.kind, 0, u))).toBeLessThanOrEqual(1e-15);
      }
    }
  });

  it('maxSlope is the steepest easeSlope over u ∈ [0, 1] — stepped exempt: easeSlope gives its progress, and it plays flat', () => {
    for (const d of MODE_REGISTRY) {
      if (d.kind === 'stepped') { expect(d.maxSlope).toBe(0); continue; }
      const [q2, q1, q0] = easeSlope(d.kind, 0);
      let max = -Infinity;
      for (let i = 0; i <= 10000; i++) { const u = i / 10000; max = Math.max(max, q2 * u * u + q1 * u + q0); }
      expect({ mode: d.name, max }).toEqual({ mode: d.name, max: d.maxSlope });
    }
  });
});

describe('the UI table (engine/modeUi.ts)', () => {
  it('MODE_UI without its key IS efcc896\'s INTERP_MODES, and kfEdit.INTERP_MODES is too — same order, shape and glyphs', () => {
    expect(MODE_UI.map(({ mode, label, glyph }) => ({ mode, label, glyph }))).toEqual(OLD_INTERP_MODES);
    expect(INTERP_MODES).toEqual(OLD_INTERP_MODES);
    expect(INTERP_MODES.map((m) => Object.keys(m))).toEqual(OLD_INTERP_MODES.map((m) => Object.keys(m)));
    expect(MODE_UI.map((m) => m.key)).toEqual(['1', '2', '3', '4', '5']);
    expect(MODE_UI.map((m) => m.mode)).toEqual(MODE_REGISTRY.map((d) => d.name));
    for (const m of MODE_UI) expect(glyphOfMode(m.mode)).toBe(OLD_MODE_GLYPH[m.mode]);
  });

  it('MODE_LIST_TEXT is the registry in menu order, then the bend, then the ease (0.26.0)', () => {
    expect(MODE_LIST_TEXT).toBe('linear, smooth, stepped, easein, easeout, bend:<τ> or ease:<s0>,<s1>');
    expect(MODE_LIST_TEXT).toBe(`${MODE_REGISTRY.map((d) => d.name).join(', ')}, bend:<τ> or ease:<s0>,<s1>`);
  });
});

describe('the three MCP texts spell the list through MODE_LIST_TEXT — the words of e357446 with the 0.26.0 list spliced in, re-frozen', () => {
  const fakeAnalysis = () => ({ dur: 20, beatDur: 0.5, bpm: 120, beats: [0], downbeats: [0], sections: [], totalBeats: 40 }) as unknown as Analysis;
  beforeEach(() => {
    useApp.setState({ songs: [], activeSong: 0 });
    usePrefs.setState({ mcpDev: false });
    const i = useApp.getState().addSong({ name: 'Modes', dur: 20, bpm: 120, nEv: 0, source: '' });
    const song = useApp.getState().songs[i];
    const d = songDataFor(song.id);
    d.analysis = fakeAnalysis();
    d.kfTracks = [{ id: 'kt1', name: 'Wash', addr: '', color: '#fff', smooth: true, keys: [[0, 0], [10, 1]] }];
    d.paramGroups = [];
    setActiveSong(song.id);
    useProject.setState({ dirty: false });
  });

  it('get_keyframes and set_keyframes describe the modes word for word as efcc896 did, the list aside', () => {
    const desc = (name: string) => TOOLS.find((t) => t.name === name)!.description;
    expect(desc('get_keyframes')).toBe(GET_KEYFRAMES_TEXT);
    expect(desc('set_keyframes')).toBe(SET_KEYFRAMES_TEXT);
    expect(GET_KEYFRAMES_TEXT).toContain(MODE_LIST_TEXT);
    expect(SET_KEYFRAMES_TEXT).toContain(MODE_LIST_TEXT);
  });

  it('an unknown mode is refused with the same words', async () => {
    const r = (await handleMcpRequest('tools/call', { name: 'set_keyframes', arguments: { track: 'Wash', keys: [[1, 0.5, 'wobble']] } })) as { content: { text: string }[]; isError: boolean };
    expect(r.isError).toBe(true);
    expect(r.content[0].text).toContain(oldUnknownMode('wobble'));
    expect(oldUnknownMode('wobble')).toContain(MODE_LIST_TEXT);
    expect(E.kfTracks[0].keys).toEqual([[0, 0], [10, 1]]);
  });
});

// (a type-level pin: the registry's names are the NamedMode union, and the UI table's modes are its members)
const _typecheck: NamedMode[] = MODE_UI.map((m) => m.mode);
void _typecheck;
