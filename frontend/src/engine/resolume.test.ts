import { describe, expect, it } from 'vitest';
import { countIn, oscValueHint, walkComposition } from './resolume';

/** a slice of what Arena 7 answers on GET /api/v1/composition */
const ARENA = {
  id: 1,
  name: { id: 2, valuetype: 'ParamString', value: 'Tour 2026' },
  master: { id: 3, valuetype: 'ParamRange', value: 1, min: 0, max: 1 },
  speed: { id: 4, valuetype: 'ParamRange', value: 0.5, min: 0, max: 1 },
  tempocontroller: { tempo: { id: 5, valuetype: 'ParamRange', value: 120, min: 20, max: 500 }, resync: { id: 6, valuetype: 'ParamTrigger' } },
  video: {
    effects: [{ id: 7, name: 'Exposure', bypassed: { id: 8, valuetype: 'ParamBoolean', value: false }, opacity: { id: 9, valuetype: 'ParamRange', value: 1, min: 0, max: 1 } }],
    mixer: { blendmode: { id: 10, valuetype: 'ParamChoice', value: 'Alpha', options: ['Alpha', 'Add', 'Screen', 'Multiply'] } },
  },
  layers: [
    {
      id: 11, name: { id: 12, valuetype: 'ParamString', value: 'BG' },
      video: { opacity: { id: 13, valuetype: 'ParamRange', value: 1, min: 0, max: 1 } },
      clips: [
        { id: 14, name: { id: 15, valuetype: 'ParamString', value: 'Intro' }, transport: { position: { id: 16, valuetype: 'ParamRange', value: 0, min: 0, max: 1 } } },
        { id: 17, name: { id: 18, valuetype: 'ParamString', value: '' } },
      ],
    },
    { id: 19, name: { id: 20, valuetype: 'ParamString', value: 'FX' }, video: { opacity: { id: 21, valuetype: 'ParamRange', value: 0.4, min: 0, max: 1 } }, clips: [] },
  ],
  columns: [{ id: 22, name: { id: 23, valuetype: 'ParamString', value: 'A' } }],
};

describe('RESOLUME — the composition as OSC addresses [0.17.35]', () => {
  it("walks the REST tree into Arena's OSC addresses (1-based, effects by name), skipping ids", () => {
    const ps = walkComposition(ARENA);
    const by = Object.fromEntries(ps.map((p) => [p.address, p]));
    expect(by['/composition/master']).toMatchObject({ type: 'ParamRange', min: 0, max: 1, label: 'Composition' });
    expect(by['/composition/tempocontroller/tempo']).toMatchObject({ type: 'ParamRange', min: 20, max: 500 });
    expect(by['/composition/layers/1/video/opacity']).toMatchObject({ type: 'ParamRange', label: 'Composition › Layer 1 · BG' });
    expect(by['/composition/layers/2/video/opacity'].value).toBe(0.4);
    expect(by['/composition/layers/1/clips/1/transport/position'].label).toBe('Composition › Layer 1 · BG › Clip 1 · Intro');
    expect(by['/composition/video/effects/exposure/opacity']).toBeTruthy();
    expect(by['/composition/video/mixer/blendmode'].options).toEqual(['Alpha', 'Add', 'Screen', 'Multiply']);
    expect(ps.some((p) => /\/id$/.test(p.address) || /\/id\//.test(p.address))).toBe(false);
    expect(new Set(ps.map((p) => p.address)).size).toBe(ps.length);            // no duplicates
  });

  it('adds the triggers Arena answers on objects: clip connect / select, layer select / clear, column connect', () => {
    const by = Object.fromEntries(walkComposition(ARENA).map((p) => [p.address, p]));
    for (const a of ['/composition/layers/1/clips/1/connect', '/composition/layers/1/clips/1/select', '/composition/layers/1/clips/2/connect', '/composition/layers/1/select', '/composition/layers/2/clear', '/composition/columns/1/connect'])
      expect(by[a], a).toMatchObject({ type: 'trigger', synthetic: true });
    expect(oscValueHint(by['/composition/layers/1/clips/1/connect'])).toBe('int 1');
  });

  it('tells what to send per parameter type', () => {
    const by = Object.fromEntries(walkComposition(ARENA).map((p) => [p.address, p]));
    expect(oscValueHint(by['/composition/master'])).toBe('float 0–1');
    expect(oscValueHint(by['/composition/tempocontroller/tempo'])).toBe('float 20–500');
    expect(oscValueHint(by['/composition/tempocontroller/resync'])).toBe('int 1');
    expect(oscValueHint(by['/composition/video/effects/exposure/bypassed'])).toBe('int 0 / 1');
    expect(oscValueHint(by['/composition/video/mixer/blendmode'])).toContain('int 0–3');
    expect(oscValueHint(by['/composition/name'])).toBe('string');
  });

  it('counts layers and clips for the caption; nothing in, nothing out', () => {
    expect(countIn(ARENA, 'layers')).toBe(2);
    expect(countIn(ARENA, 'clips')).toBe(2);
    expect(walkComposition(null)).toEqual([]);
    expect(walkComposition({})).toEqual([]);
  });
});
