import { beforeEach, describe, expect, it } from 'vitest';
import { intShare, intText, wholeNumber, validateRouteInts, type RouteInts } from './routeInts';
import { mappings, restoreMappings, routeArg, routeIntsOf, routeLive, setMappings, updateMapping, zeroPackets, type Mapping } from './routing';
import { releaseRouteOverride, setRouteOverride } from './gateRuntime';
import { useSettings } from '@/settings/settings';

const WIDTH: RouteInts = { addr: '/la/width', min: 256, max: 3840 };
const SHAPE: RouteInts = { addr: '/la/shape', pick: [0, 1, 2, 3, 4, 5] };
const route = (o: Partial<Mapping>): Mapping => ({ id: 'm1', src: 'KEY·Width', curve: 'energy', color: '#fff', target: 'LightAct', addr: '/la/width', kind: 'OSC', on: true, argType: 'i', ...o });

describe('an INT route that sends a control\'s own whole numbers [0.71.0]', () => {
  beforeEach(() => setMappings([]));

  it('a slider: 0 to 1 is min to max, rounded — as LightAct plays the same lane from a key', () => {
    expect([0, 0.5, 1, -1, 2].map((v) => wholeNumber(v, WIDTH))).toEqual([256, 2048, 3840, 256, 3840]);
    expect(wholeNumber(0.3, WIDTH)).toBe(1331);                                    // 256 + 0.3 × 3584 = 1331.2
    expect(wholeNumber(0.25, { addr: '/x', min: -8, max: 8 })).toBe(-4);
  });

  it('a menu: 0 to 1 cut into as many equal parts as it has entries — the bands the lane shows', () => {
    expect([0, 0.16, 0.17, 0.5, 0.99, 1].map((v) => wholeNumber(v, SHAPE))).toEqual([0, 0, 1, 3, 5, 5]);
    expect([0, 0.49, 0.5, 1].map((v) => wholeNumber(v, { addr: '/x', pick: [7, 2] }))).toEqual([7, 7, 2, 2]);   // the entries the lane was bound to, in its order
  });

  it('without numbers of its own an INT route is 0 / 1, as it always was', () => {
    expect([0, 0.49, 0.5, 1].map((v) => wholeNumber(v))).toEqual([0, 0, 1, 1]);
    expect(routeArg(0.7, 'i')).toEqual({ i: 1 });
    expect(routeArg(0.5, 'i', WIDTH)).toEqual({ i: 2048 });
    expect(routeArg(0.5, 'f', WIDTH)).toEqual({ f: 0.5 });
  });

  it('the share stands on the number it means, and taking it twice changes nothing', () => {
    for (const ints of [WIDTH, SHAPE, undefined]) for (let i = 0; i <= 200; i++) {
      const once = intShare(i / 200, ints);
      expect(intShare(once, ints)).toBe(once);
      expect(wholeNumber(once, ints)).toBe(wholeNumber(i / 200, ints));
    }
  });

  it('the numbers belong to the address they were read for: another address, a FLOAT route or another kind has none', () => {
    setMappings([route({ ints: WIDTH })]);
    expect(routeIntsOf(mappings()[0])).toEqual(WIDTH);
    updateMapping('m1', { addr: '/la/other' });
    expect(routeIntsOf(mappings()[0])).toBeUndefined();
    updateMapping('m1', { addr: '/la/width' });
    expect(routeIntsOf(mappings()[0])).toEqual(WIDTH);
    expect(routeIntsOf(route({ ints: WIDTH, argType: 'f' }))).toBeUndefined();
    expect(routeIntsOf(route({ ints: WIDTH, kind: 'DMX' }))).toBeUndefined();
  });

  it('an OVERRIDE is a share too, and PANIC sends the lowest number, never a 0 the control does not have', () => {
    useSettings.setState((s) => ({ set: { ...s.set, dests: [{ name: 'LightAct', host: '127.0.0.1', port: 8010, on: true }] as never } }));
    setMappings([route({ ints: WIDTH })]);
    setRouteOverride('m1', 0.5);
    expect(routeLive(mappings()[0], 0, 0, false).value).toBe(0.5);                  // the meter's 0 to 1; the wire gets 2048
    releaseRouteOverride('m1', 'by hand');
    expect(zeroPackets(false).map((p) => p.args)).toEqual([[{ i: 256 }]]);
  });

  it('a project brings them back; numbers that make no sense are left out', () => {
    restoreMappings([route({ ints: WIDTH })]);
    expect(mappings()[0].ints).toEqual(WIDTH);
    expect(validateRouteInts(SHAPE)).toEqual(SHAPE);
    for (const bad of [null, 3, {}, { addr: '/x' }, { addr: '/x', min: 0 }, { addr: '/x', min: 4, max: 4 }, { addr: '/x', min: 0.5, max: 3 }, { addr: '/x', min: -5e8, max: 5e8 }, { addr: '/x', pick: [1] }, { addr: '/x', pick: [1, 'a'] }, { min: 0, max: 3 }]) expect(validateRouteInts(bad)).toBeUndefined();
  });

  it('says what it sends', () => {
    expect([intText(WIDTH), intText(SHAPE), intText()]).toEqual(['256 to 3840', '6 entries', '0 / 1']);
  });
});
