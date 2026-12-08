/** Pure, frozen live-route processing. No stores, preset lookups, clocks or export binding reads. */
import { curveFn, curveName, type CurvePayload } from './curveTypes';
import { EASINGS, RECIPES, SN_CURVES, type CurvePreset } from './curveMath';
import { modeKindOf, segmentValueAt } from './parameterEvaluation';
import type { KfPoint } from './state';

export type RouteResponseShape = { kind: 'ease'; mode: string } | { kind: 'curve'; payload: Exclude<CurvePayload, { kind: 'behavior' }> };
export interface RouteResponse { version: 1; enabled: boolean; shape: RouteResponseShape; min: number; max: number; invert: boolean; deadband: number }
export interface CompiledRouteResponse { readonly label: string; readonly value: (input: number) => number }
export const RESPONSE_POINT_CAP = 4096;
export const defaultRouteResponse = (): RouteResponse => ({ version: 1, enabled: true, shape: { kind: 'ease', mode: 'linear' }, min: 0, max: 1, invert: false, deadband: 0 });

function object(v: unknown): Record<string, unknown> {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error('RESPONSE needs an object');
  return v as Record<string, unknown>;
}
function name(v: unknown): string {
  if (typeof v !== 'string' || !v.trim() || v.length > 256) throw new Error('RESPONSE shape name is missing or too long');
  return v;
}
function unit(v: unknown): number {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > 1) throw new Error('RESPONSE values must be finite numbers from 0 to 1');
  return v;
}
function mode(v: unknown): string {
  if (typeof v !== 'string' || v.length > 128 || !modeKindOf(v)) throw new Error('RESPONSE has an invalid ease mode');
  return v;
}
function points(v: unknown): KfPoint[] {
  if (!Array.isArray(v) || v.length < 1 || v.length > RESPONSE_POINT_CAP) throw new Error(`RESPONSE needs 1–${RESPONSE_POINT_CAP} points`);
  let prev = -1;
  return v.map((k) => {
    if (!Array.isArray(k) || k.length < 2 || k.length > 3) throw new Error('RESPONSE has a malformed point');
    const x = unit(k[0]), y = unit(k[1]);
    if (x < prev) throw new Error('RESPONSE point positions must be ordered');
    prev = x;
    return k[2] === undefined ? [x, y] : [x, y, mode(k[2])];
  });
}
function bezier(v: unknown): [number, number, number, number] {
  if (!Array.isArray(v) || v.length !== 4) throw new Error('RESPONSE needs four Bezier coordinates');
  return v.map(unit) as [number, number, number, number];
}
function easing(v: unknown): string {
  const n = name(v);
  if (!EASINGS.some((e) => e.name === n && e.fn)) throw new Error(`Unknown RESPONSE easing: ${n}`);
  return n;
}
function recipe(v: unknown): string {
  const n = name(v);
  if (!(SN_CURVES as readonly string[]).includes(n)) throw new Error(`Unknown RESPONSE recipe: ${n}`);
  return n;
}
function preset(v: unknown): CurvePreset {
  const p = object(v);
  const n = name(p.name);
  if (p.kind === 'note') {
    const kf = p.kf == null ? undefined : points(p.kf);
    return { name: n, kind: 'note', curve: recipe(p.curve ?? 'pluck'), ...(kf ? { kf } : {}) };
  }
  if (p.kind !== 'lane') throw new Error('RESPONSE preset must be a scalar note or lane shape');
  const e = name(p.easing ?? 'ramp');
  if (e === 'BEZIER') return { name: n, kind: 'lane', easing: e, bez: bezier(p.bez) };
  if (e === 'CUSTOM' || e === 'MANUAL') return { name: n, kind: 'lane', easing: e, manual: points(p.manual) };
  if (!EASINGS.some((x) => x.name === e && x.fn) && !(RECIPES as readonly string[]).includes(e) && !(SN_CURVES as readonly string[]).includes(e)) throw new Error(`Unknown RESPONSE preset easing: ${e}`);
  return { name: n, kind: 'lane', easing: e };
}
function shape(v: unknown): RouteResponseShape {
  const s = object(v);
  if (s.kind === 'ease') return { kind: 'ease', mode: mode(s.mode) };
  if (s.kind !== 'curve') throw new Error('RESPONSE shape must be ease or curve');
  const p = object(s.payload);
  let payload: RouteResponseShape & { kind: 'curve' };
  switch (p.kind) {
    case 'easing': payload = { kind: 'curve', payload: { kind: 'easing', name: easing(p.name) } }; break;
    case 'recipe': payload = { kind: 'curve', payload: { kind: 'recipe', name: recipe(p.name) } }; break;
    case 'bezier': payload = { kind: 'curve', payload: { kind: 'bezier', name: name(p.name), bez: bezier(p.bez) } }; break;
    case 'points': payload = { kind: 'curve', payload: { kind: 'points', name: name(p.name), pts: points(p.pts) } }; break;
    case 'preset': payload = { kind: 'curve', payload: { kind: 'preset', preset: preset(p.preset) } }; break;
    default: throw new Error('RESPONSE requires a scalar curve; analysis behaviors are not supported');
  }
  return payload;
}
function freeze<T>(v: T): T {
  if (v && typeof v === 'object') { Object.values(v).forEach(freeze); Object.freeze(v); }
  return v;
}

/** Validation is also the copy boundary: presets and points never retain references to their source library. */
export function validateRouteResponse(value: unknown): { ok: true; response: RouteResponse } | { ok: false; error: string } {
  try {
    const r = object(value);
    if (r.version !== 1) throw new Error('Unsupported RESPONSE version');
    if (typeof r.enabled !== 'boolean' || typeof r.invert !== 'boolean') throw new Error('RESPONSE enabled and invert must be booleans');
    const min = unit(r.min), max = unit(r.max), deadband = unit(r.deadband);
    if (min > max) throw new Error('RESPONSE MIN cannot exceed MAX');
    if (deadband > 0.99) throw new Error('RESPONSE dead zone cannot exceed 0.99');
    return { ok: true, response: freeze({ version: 1, enabled: r.enabled, shape: shape(r.shape), min, max, invert: r.invert, deadband }) };
  } catch (e) { return { ok: false, error: e instanceof Error ? e.message : 'Invalid RESPONSE' }; }
}

export function responseShapeName(s: RouteResponseShape): string { return s.kind === 'ease' ? s.mode : curveName(s.payload); }

/** Compile only when configuration changes. Disabled routes use the exact existing value, even outside 0–1. */
export function compileRouteResponse(response?: RouteResponse): CompiledRouteResponse | undefined {
  if (!response?.enabled) return undefined;
  const parsed = validateRouteResponse(response);
  if (!parsed.ok) throw new Error(parsed.error);
  const r = parsed.response;
  const start: KfPoint = [0, 0, r.shape.kind === 'ease' ? r.shape.mode : 'linear'];
  const end: KfPoint = [1, 1];
  const f = r.shape.kind === 'ease' ? (u: number) => segmentValueAt(start, end, u, false) : curveFn(r.shape.payload)!;
  const label = `${responseShapeName(r.shape)} · ${r.min}–${r.max}${r.invert ? ' · inverted' : ''}${r.deadband ? ` · dead zone ${r.deadband}` : ''}`;
  return Object.freeze({ label, value: (input: number) => {
    const x = Number.isFinite(input) ? Math.max(0, Math.min(1, input)) : 0;
    const u = x <= r.deadband ? 0 : (x - r.deadband) / (1 - r.deadband);
    const y = Math.max(0, Math.min(1, f(u)));
    return r.min + (r.max - r.min) * (r.invert ? 1 - y : y);
  } });
}

export function responseValue(input: number, compiled?: CompiledRouteResponse): number { return compiled ? compiled.value(input) : input; }
