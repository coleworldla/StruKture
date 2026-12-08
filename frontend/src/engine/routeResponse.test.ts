import { describe, expect, it } from 'vitest';
import { compileRouteResponse, responseValue, validateRouteResponse, type RouteResponse } from './routeResponse';

const base = (): RouteResponse => ({ version: 1, enabled: true, shape: { kind: 'ease', mode: 'linear' }, min: 0, max: 1, invert: false, deadband: 0 });

describe('frozen route responses', () => {
  it('bypasses disabled and absent responses without rounding, clamping or replacing special values', () => {
    for (const v of [-2, -0, 0.123456789012345, 1.3, NaN, Infinity]) {
      expect(Object.is(responseValue(v), v)).toBe(true);
      expect(Object.is(responseValue(v, compileRouteResponse({ ...base(), enabled: false })), v)).toBe(true);
    }
  });
  it('orders dead zone, shape, inversion, then range; clamps only enabled inputs', () => {
    const compiled = compileRouteResponse({ ...base(), deadband: 0.2, shape: { kind: 'ease', mode: 'easein' }, invert: true, min: 0.1, max: 0.9 });
    expect(responseValue(-1, compiled)).toBe(0.9);
    expect(responseValue(0.2, compiled)).toBe(0.9);
    expect(responseValue(0.6, compiled)).toBeCloseTo(0.8, 14);
    expect(responseValue(2, compiled)).toBeCloseTo(0.1, 14);
    expect(Number.isFinite(responseValue(NaN, compiled))).toBe(true);
  });
  it('preserves custom ease digits and uses exact segment behavior', () => {
    const mode = 'ease:0.123456789012345,2.765432109876543';
    const parsed = validateRouteResponse({ ...base(), shape: { kind: 'ease', mode } });
    expect(parsed).toMatchObject({ ok: true, response: { shape: { mode } } });
    const f = compileRouteResponse({ ...base(), shape: { kind: 'ease', mode } });
    expect(responseValue(0.5, f)).toBeCloseTo(0.1697530848919753, 14);
  });
  it('deeply snapshots presets and point arrays before compiling', () => {
    const input = { ...base(), shape: { kind: 'curve', payload: { kind: 'preset', preset: { kind: 'lane', name: 'Mine', easing: 'CUSTOM', manual: [[0, 0], [1, 0.8]] } } } };
    const parsed = validateRouteResponse(input);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const compiled = compileRouteResponse(parsed.response);
    input.shape.payload.preset.manual[1][1] = 0.1;
    expect(responseValue(0.5, compiled)).toBe(0.4);
    expect(Object.isFrozen(parsed.response.shape)).toBe(true);
  });
  it('rejects behavior, unknown names, malformed slopes/points, nonfinite and inverted bounds', () => {
    const invalid = [
      { version: 2 }, { enabled: 1 }, { min: -0.1 }, { min: 0.8, max: 0.2 }, { max: Infinity }, { deadband: 1 },
      { shape: { kind: 'ease', mode: 'ease:bad,1' } },
      { shape: { kind: 'curve', payload: { kind: 'behavior', lane: 'energy' } } },
      { shape: { kind: 'curve', payload: { kind: 'recipe', name: 'missing' } } },
      { shape: { kind: 'curve', payload: { kind: 'points', name: 'bad', pts: [[1, 0], [0, 1]] } } },
      { shape: { kind: 'curve', payload: { kind: 'bezier', name: 'bad', bez: [0.2, NaN, 0.8, 1] } } },
    ];
    for (const patch of invalid) expect(validateRouteResponse({ ...base(), ...patch }).ok).toBe(false);
  });
});
