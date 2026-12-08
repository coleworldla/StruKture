/**
 * Settings the generators share (MIN / MAX, a cycle in beats, a seed …) and typed reads of a
 * generator's settings. `resolveParams` has already filled every key with a value of the right
 * type, so the reads only guard against a generator asking for a key it did not declare.
 */
import type { CurvePayload } from '../curveTypes';
import type { GenParams, ParamDef } from './types';

/** Beats per cycle / per step the chips offer. */
export const CYCLES: readonly number[] = [0.25, 0.5, 1, 2, 4, 8, 16, 32, 64];
export const STEPS_BEATS: readonly number[] = [1 / 16, 1 / 8, 1 / 4, 1 / 2, 1, 2];
export const RATES: readonly number[] = [1 / 32, 1 / 16, 1 / 8, 1 / 4, 1 / 2, 1, 2];

/** 0.25 → 1/4, 4 → 4 */
export const beatFmt = (c: number) => (c < 1 ? `1/${Math.round(1 / c)}` : String(Math.round(c * 1000) / 1000));
export const beatsFmt = (v: number) => `${Math.round(v * 100) / 100} b`;
export const pctFmt = (v: number) => `${Math.round(v * 100)}%`;
export const signedFmt = (v: number) => (v > 0 ? `+${v.toFixed(2)}` : v.toFixed(2));

export const num = (p: GenParams, k: string, d = 0): number => { const v = p[k]; return typeof v === 'number' && Number.isFinite(v) ? v : d; };
export const bool = (p: GenParams, k: string, d = false): boolean => { const v = p[k]; return typeof v === 'boolean' ? v : d; };
export const str = (p: GenParams, k: string, d = ''): string => { const v = p[k]; return typeof v === 'string' ? v : d; };
export const arr = (p: GenParams, k: string): number[] => { const v = p[k]; return Array.isArray(v) ? v.filter((x) => Number.isFinite(x)) : []; };
export const curveOf = (p: GenParams, k: string): CurvePayload | null => { const v = p[k]; return v && typeof v === 'object' && !Array.isArray(v) && 'kind' in v ? v : null; };

/** MIN / MAX: where a generator's 0 and 1 land on the lane. */
export const pMin = (d = 0): ParamDef => ({ type: 'range', key: 'min', label: 'MIN', default: d, min: 0, max: 1, step: 0.01 });
export const pMax = (d = 1): ParamDef => ({ type: 'range', key: 'max', label: 'MAX', default: d, min: 0, max: 1, step: 0.01 });
export const pCycle = (d = 4, label = 'CYCLE'): ParamDef => ({ type: 'beats', key: 'cycleBeats', label, default: d, options: CYCLES, fmt: beatFmt, hint: 'beats per cycle' });
export const pPhase = (): ParamDef => ({ type: 'range', key: 'phase', label: 'PHASE', default: 0, min: 0, max: 1, step: 0.01, fmt: pctFmt, hint: 'how far into its cycle the shape starts' });
export const pSeed = (d = 1): ParamDef => ({ type: 'seed', key: 'seed', label: 'SEED', default: d, hint: 'the same seed makes the same shape on every apply' });
export const pBend = (d = 0, label = 'BEND'): ParamDef => ({ type: 'range', key: 'bend', label, default: d, min: -1, max: 1, step: 0.05, fmt: signedFmt, hint: '− eases in (slow, then fast) · + eases out' });
export const pStep = (d = 0.25, label = 'STEP'): ParamDef => ({ type: 'beats', key: 'step', label, default: d, options: STEPS_BEATS, fmt: beatFmt, hint: 'beats per step' });
export const pDecay = (d = 0.5, label = 'DECAY'): ParamDef => ({ type: 'range', key: 'decay', label, default: d, min: 0, max: 1, step: 0.05, fmt: pctFmt, hint: '0 = a hard gate · more = each hit fades over that much of its step' });
export const pDirection = (): ParamDef => ({ type: 'chips', key: 'dir', label: 'DIRECTION', default: 'up', options: [['up', 'UP'], ['down', 'DOWN'], ['updown', 'UP-DOWN']] });
