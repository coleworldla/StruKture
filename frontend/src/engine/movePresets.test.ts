import { describe, expect, it } from 'vitest';
import { getMovePreset, MOVE_PRESET_CATEGORIES, movePresetAccuracy, movePresetMatches, movePresets, type MovePreset } from './movePresets';
import { validateReuseLibrary } from './reuseValidation';
import { prepareMove, type ReuseSongContext } from './movesLibrary';
import { bakeLane } from './lightactBake';
import { EVALUATOR_VERSION, sampleKeys, type EvalSnapshot } from './parameterEvaluation';
import { ANIMATION_CURVES, RATE_CURVE_TOL, RATE_FUNCTIONS, type AnimationName, type RateName } from './rateCurves';
import { CUT_UNIT_BEATS } from './kfGen/util';
import type { KfTrack } from './state';

const lane = (id: string, name: string): KfTrack => ({ id, name, keys: [[0, .37], [96, .37]], addr: '', color: '#fff', smooth: false });
const context = (tracks: KfTrack[]): ReuseSongContext => ({ songId: 'preset-test', tracks, groups: [], songEnd: 96, snap: false });
const HANDMADE = ['Fades', 'Envelopes', 'Pulses', 'Rhythms', 'Builds', 'Drops', 'Motion', 'Multi-lane looks'];
/** the catalog, as MOVE LIBRARY and get_moves get it (built on first use [0.58.0]) */
const MOVE_PRESETS = movePresets();
const preset = (name: string) => MOVE_PRESETS.find(p => p.move.name === name)!;
const keysOf = (p: MovePreset, i = 0) => p.move.clip.lanes[i].clip!.keys;

describe('built-in move presets', () => {
  it('ships 155 distinct bounded phrases: the eight hand-made categories of 12 and manimgx’s Eases, Timing curves and Animations', () => {
    expect(MOVE_PRESETS).toHaveLength(155);
    expect(MOVE_PRESET_CATEGORIES).toEqual([...HANDMADE, 'Eases', 'Timing curves', 'Animations']);
    expect(new Set(MOVE_PRESETS.map(p => p.move.id)).size).toBe(155);
    expect(new Set(MOVE_PRESETS.map(p => p.move.name)).size).toBe(155);
    for (const category of HANDMADE) expect(MOVE_PRESETS.filter(p => p.category === category)).toHaveLength(12);
    expect(MOVE_PRESETS.filter(p => p.category === 'Eases')).toHaveLength(30);
    expect(MOVE_PRESETS.filter(p => p.category === 'Timing curves')).toHaveLength(14);
    expect(MOVE_PRESETS.filter(p => p.category === 'Animations')).toHaveLength(15);
    // the same phrase twice only where manimgx names a curve a hand-made preset already is, or names one curve twice
    const bySignature = new Map<string, string[]>();
    for (const p of MOVE_PRESETS) {
      const sig = JSON.stringify([p.move.clip.frame.to, p.move.clip.lanes.map(l => [l.name, l.clip?.keys])]);
      bySignature.set(sig, [...(bySignature.get(sig) ?? []), p.move.name]);
    }
    const dupes = [...bySignature.values()].filter(n => n.length > 1).map(n => [...n].sort()).sort((a, b) => a[0].localeCompare(b[0]));
    expect(dupes).toEqual([['Ease in cubic', 'Late rise'], ['Ease out circ', 'Slow into'], ['Ease out cubic', 'Quick open'], ['Linear', 'Linear open']]);
    expect(validateReuseLibrary({ schema: 1, moves: MOVE_PRESETS.map(p => p.move), templates: [] }).ok).toBe(true);
    for (const preset of MOVE_PRESETS) {
      expect(getMovePreset(preset.move.id)).toBe(preset);
      expect(preset.description.length).toBeGreaterThan(20);
      expect(!!preset.source, preset.move.name).toBe(!HANDMADE.includes(preset.category));
      const c = preset.move.clip;
      expect(c.frame.from).toBe(0); expect(c.frame.to).toBeGreaterThanOrEqual(1); expect(c.frame.to).toBeLessThanOrEqual(32);
      expect(c.lanes.reduce((n, l) => n + l.clip!.keys.length, 0)).toBeLessThan(512);
      for (const l of c.lanes) {
        expect(l.extent).toEqual({ from: 0, to: c.frame.to });
        expect(l.clip!.keys[0][0]).toBe(0); expect(l.clip!.keys.at(-1)![0]).toBe(c.frame.to);
        for (const [i, key] of l.clip!.keys.entries()) {
          expect(Number.isFinite(key[0]) && Number.isFinite(key[1])).toBe(true);
          expect(key[0]).toBeGreaterThanOrEqual(0); expect(key[0]).toBeLessThanOrEqual(c.frame.to);
          expect(key[1]).toBeGreaterThanOrEqual(0); expect(key[1]).toBeLessThanOrEqual(1);
          // a manimgx curve never lays a cut: keys under CUT_UNIT_BEATS apart are one cut to KEYFRAMES — 21 thousandths, the lattice's gap
          if (preset.source && i) expect(Math.round(key[0] * 1000) - Math.round(l.clip!.keys[i - 1][0] * 1000), preset.move.name).toBeGreaterThanOrEqual(Math.ceil((CUT_UNIT_BEATS + 5e-4) * 1000 - 1e-9));
        }
      }
    }
    expect(getMovePreset('not-a-preset')).toBeUndefined();
  });

  it('materializes every phrase on existing lanes without changing its frozen source or outside span', () => {
    const original = JSON.stringify(MOVE_PRESETS);
    for (const { move } of MOVE_PRESETS) {
      const single = move.clip.lanes.length === 1;
      const tracks = move.clip.lanes.map((l, i) => lane(`dest-${i}`, single ? 'Anything selected' : l.name));
      const plan = prepareMove(context(tracks), move, { kind: 'playhead', beat: 8, ...(single && { targetTrackId: tracks[0].id }) });
      if ('refused' in plan) throw new Error(`${move.name}: ${plan.refused}`);
      expect(plan.unplaced, move.name).toEqual([]);
      for (const l of move.clip.lanes) {
        const written = plan.tracks.find(t => t.id === plan.trackMap[l.id])!;
        expect(sampleKeys(written.keys, 7, false), move.name).toBeCloseTo(.37, 9);
        expect(sampleKeys(written.keys, 9 + move.clip.frame.to, false), move.name).toBeCloseTo(.37, 9);
        for (let i = 1; i < 32; i++) {
          const t = move.clip.frame.to * i / 32;
          expect(sampleKeys(written.keys, 8 + t, false), move.name).toBeCloseTo(sampleKeys(l.clip!.keys, t, false), 4);
        }
      }
      expect(tracks.every(t => t.keys.length === 2)).toBe(true);
      plan.tracks[0].keys[0][1] = .123;
    }
    expect(JSON.stringify(MOVE_PRESETS)).toBe(original);
    expect(Object.isFrozen(MOVE_PRESETS)).toBe(true);
    expect(Object.isFrozen(MOVE_PRESETS[0].move.clip.lanes[0].clip!.keys[0])).toBe(true);
    expect(() => { MOVE_PRESETS[0].move.name = 'Changed'; }).toThrow();
    expect(() => { MOVE_PRESETS[0].move.clip.lanes[0].clip!.keys[0][1] = .5; }).toThrow();
  });

  it('exports representative curves, holds and multi-lane looks with the existing baker error bound', () => {
    const hard = ['Ease out elastic', 'Ease out bounce', 'Ease in circ', 'Wiggle swing', 'Wiggle', 'Broadcast', 'Apply wave', 'Blink'];
    for (const p of [...MOVE_PRESET_CATEGORIES.map(c => MOVE_PRESETS.find(q => q.category === c)!), ...hard.map(preset)]) {
      const { move } = p;
      const tracks = move.clip.lanes.map(l => ({ ...lane(l.id, l.name), keys: l.clip!.keys }));
      const snapshot: EvalSnapshot = { evaluatorVersion: EVALUATOR_VERSION, songId: 'test', songTitle: 'Preset', capturedAt: '', durationSeconds: move.clip.frame.to * .5, timing: { beatDur: .5 }, tracks, groups: [], moods: [] };
      for (const tr of tracks) {
        const result = bakeLane(snapshot, tr.id, { durationSeconds: snapshot.durationSeconds, errorTarget: 1e-4 });
        expect(result.nativeKeys.length, move.name).toBeGreaterThan(0);
        expect(result.maxErrorInitial, move.name).toBeLessThanOrEqual(1e-4);
        expect(result.maxErrorAfterOneSave, move.name).toBeLessThanOrEqual(1e-4);
      }
    }
  });
});

describe('manimgx presets play the curves they claim [0.58.0]', () => {
  const READS = 8000;
  /** the largest |lane − reference| over READS + 1 even reads of the move (and none within 1e-9 beat of a Blink step) */
  const gap = (keys: readonly (readonly [number, number, string?])[], L: number, ref: (t: number) => number) => {
    let worst = 0;
    for (let i = 0; i <= READS; i++) {
      const b = L * i / READS;
      worst = Math.max(worst, Math.abs(sampleKeys(keys as [number, number, string?][], b, false) - ref(b / L)));
    }
    return worst;
  };

  it('every rate function: the lane is manimgx’s curve, mapped into 0…1, within the bound it states (exact where it says so)', () => {
    const curves = MOVE_PRESETS.filter(p => p.source?.kind === 'rate function');
    expect(curves).toHaveLength(44);
    expect(new Set(curves.map(p => p.source!.name))).toEqual(new Set(Object.keys(RATE_FUNCTIONS)));
    for (const p of curves) {
      const f = RATE_FUNCTIONS[p.source!.name as RateName], [lo, hi] = p.source!.range!, L = p.move.clip.frame.to;
      expect(L).toBe(4);
      const measured = gap(keysOf(p), L, t => (f(t) - lo) / (hi - lo));
      expect(measured, p.move.name).toBeLessThanOrEqual(p.source!.within + 1e-12);
      // the curve itself stays inside its stated range: the lane’s 0…1 holds all of it
      for (let i = 0; i <= 2000; i++) { const v = f(i / 2000); expect(v >= lo - 1e-9 && v <= hi + 1e-9, p.move.name).toBe(true); }
    }
    // exact: pieces of a cubic; within 0.01% (the LightAct export's own bound): every curve a key can follow
    const exact = curves.filter(p => p.source!.within === 0).map(p => p.source!.name).sort();
    expect(exact).toEqual(['ease_in_cubic', 'ease_in_out_cubic', 'ease_in_out_quad', 'ease_in_quad', 'ease_out_cubic', 'ease_out_quad', 'lingering', 'linear', 'smoothstep'].sort());
    const looser = curves.filter(p => p.source!.within > RATE_CURVE_TOL).map(p => [p.source!.name, p.source!.within]);
    expect(looser.map(([n]) => n).sort()).toEqual(['ease_in_bounce', 'ease_in_circ', 'ease_in_out_bounce', 'ease_in_out_circ', 'ease_out_bounce', 'ease_out_circ', 'slow_into'].sort());
    for (const [name, within] of looser) expect(within, String(name)).toBeLessThanOrEqual(String(name).includes('bounce') ? 7e-4 : 0.015);
  });

  it('every vertical curve is within 0.01% outside its steepest 1/32 beat', () => {
    for (const name of ['Ease in circ', 'Ease out circ', 'Ease in-out circ', 'Slow into']) {
      const p = preset(name), f = RATE_FUNCTIONS[p.source!.name as RateName], L = 4;
      // the 1/32 beat the guide and the descriptions name: at the end, the start, or either side of the middle
      const W = 1 / 32, steep = p.source!.name === 'ease_in_circ' ? [L - W, L] : p.source!.name === 'ease_in_out_circ' ? [L / 2 - W, L / 2 + W] : [0, W];
      let worst = 0;
      for (let i = 0; i <= READS; i++) { const b = L * i / READS; if (b > steep[0] && b < steep[1]) continue; worst = Math.max(worst, Math.abs(sampleKeys(keysOf(p), b, false) - f(b / L))); }
      expect(worst, name).toBeLessThanOrEqual(RATE_CURVE_TOL);
    }
  });

  it('every animation: each lane carries the scalar manimgx moves, at its run time (a second is two beats), within the bound it states', () => {
    const anims = MOVE_PRESETS.filter(p => p.source?.kind === 'animation');
    expect(anims.map(p => p.source!.name).sort()).toEqual([...Object.keys(ANIMATION_CURVES), 'Blink'].sort());
    for (const p of anims) {
      const name = p.source!.name;
      if (name === 'Blink') continue;
      const spec = ANIMATION_CURVES[name as AnimationName], L = p.move.clip.frame.to;
      expect(L, name).toBe(spec.seconds * 2);
      expect(p.move.clip.lanes.map(l => l.name), name).toEqual(spec.lanes.map(l => l.role));
      spec.lanes.forEach((l, i) => expect(gap(keysOf(p, i), L, l.f), `${name} ${l.role}`).toBeLessThanOrEqual(p.source!.within + 1e-12));
      expect(p.source!.within, name).toBeLessThanOrEqual(4e-4);
    }
    // Blink: on half a second, off half, on again — a square wave, exactly, read away from its two steps
    const blink = preset('Blink');
    expect(blink.move.clip.frame.to).toBe(3); expect(blink.source!.within).toBe(0);
    for (let i = 0; i <= 3000; i++) {
      const b = 3 * i / 3000;
      if (Math.abs(b - 1) < 1e-9 || Math.abs(b - 2) < 1e-9) continue;
      expect(sampleKeys(keysOf(blink), b, false)).toBe(b < 1 || b > 2 ? 1 : 0);
    }
    expect(['Write', 'Rotating', 'Blink'].map(n => preset(n).source!.within)).toEqual([0, 0, 0]);
  });

  it('leaves the hand-made presets’ search as it was in 0.57.0: a plain substring, words never run together', () => {
    const before = (p: MovePreset, q: string) => `${p.move.name} ${p.category} ${p.description}`.toLowerCase().includes(q.toLowerCase());
    const handmade = MOVE_PRESETS.filter(p => !p.source);
    for (const q of ['pan', 'arc', 'dim', 'hit', 'the', 'two', 'ease', 'fade', 'bar', 'gate', 'open', 'look', 'tilt', 'and', 'kick', 'rise', 'swing', 'downbeat']) {
      expect(handmade.filter(p => movePresetMatches(p, 'ALL', q)).map(p => p.move.name), q).toEqual(handmade.filter(p => before(p, q)).map(p => p.move.name));
    }
    expect(MOVE_PRESETS.filter(p => movePresetMatches(p, 'ALL', 'arc')).map(p => p.move.name)).toEqual(['Breathing arch']);
    expect(MOVE_PRESETS.filter(p => movePresetMatches(p, 'ALL', 'pan')).map(p => p.move.name)).not.toContain('Dip and recover');
  });

  it('is one catalog, built once: the same frozen array every call', () => {
    expect(movePresets()).toBe(movePresets());
    expect(Object.isFrozen(movePresets())).toBe(true);
    expect(getMovePreset('builtin:move:anim-flash')?.move.name).toBe('Flash');
  });

  it('the aliases ARE the hand-made phrases: the same keys, so either name places the same curve', () => {
    for (const [a, b] of [['Ease in cubic', 'Late rise'], ['Ease out cubic', 'Quick open'], ['Linear', 'Linear open'], ['Slow into', 'Ease out circ']]) {
      expect(keysOf(preset(a)), a).toEqual(keysOf(preset(b)));
    }
  });

  it('are found by their manimgx names, any spelling, and by category — MOVE LIBRARY’s and get_moves’ one test', () => {
    const find = (q: string, c = 'ALL') => MOVE_PRESETS.filter(p => movePresetMatches(p, c, q)).map(p => p.move.name);
    expect(find('easeOutBounce')).toEqual(['Ease out bounce']);
    expect(find('ease_out_bounce')).toEqual(['Ease out bounce']);
    expect(find('ease out bounce')).toEqual(['Ease out bounce']);
    expect(find('ShowPassingFlash')).toEqual(['Show passing flash']);
    expect(find('bounce', 'Eases')).toEqual(['Ease in bounce', 'Ease out bounce', 'Ease in-out bounce']);
    expect(find('wiggle')).toEqual(['Wiggle swing', 'Wiggle']);
    expect(find('manimgx')).toHaveLength(59);
    expect(find('', 'animations')).toHaveLength(15);
    expect(find('GrowFromCenter')).toEqual(['Fade in']);                        // it moves by FadeIn's curve
    expect(find('pulse', 'Eases')).toEqual([]);
    expect(find('ease-out-bounce')).toEqual(['Ease out bounce']);
    expect(find('thereandback')).toEqual(['There and back', 'There and back with pause']);
    expect(movePresetAccuracy(preset('Ease in quad').source!)).toBe('exact');
    expect(movePresetAccuracy(preset('Ease in sine').source!)).toBe('within 0.01%');
    expect(movePresetAccuracy(preset('Ease out bounce').source!)).toMatch(/^within 0\.0[4-7]\d?%$/);
  });
});
