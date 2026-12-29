import { beforeEach, describe, expect, it } from 'vitest';
import { laneForEntry, oscArgTypeFor, planOscLinks, routesForLinks, type OscLinkSong } from './lightactOsc';
import { addRoutes, mappings, setMappings, type Mapping } from './routing';
import type { LaOscIn, LaVariable } from './lightactTypes';

const entry = (address: string, variable_id: number | null, variable: string | null, o: Partial<LaOscIn> = {}): LaOscIn => ({
  address, label: '', variable_id, component: 0, regenerate: true, group_id: 749, timeline_id: 1036, timeline: 'Strata', track_id: 1040, layer_id: 12162, layer: 'Notch',
  variable_group: 'Notch', variable, native_type: 1, current_value: 0.5, ...o,
});
// the show's own lines: LightAct spells reveal_thresh as revealthresh in the address — it is read, not rebuilt
const OSC_IN: LaOscIn[] = [
  entry('/la/lv/Strata/Notch/Gamma', 371, 'Gamma'),
  entry('/la/lv/Strata/Notch/revealthresh', 876, 'reveal_thresh'),
  entry('/la/lv/Strata/Notch/bloomamt', 893, 'bloom_amt'),
  entry('/la/lv/Strata/Notch/Opacity', 12189, 'Opacity', { variable_group: 'Render' }),
  entry('/la/lv/Strata/Notch/BlendMode', 866, 'Blend Mode', { native_type: 2 }),
  entry('/la/lv/Fathom/Notch/bloomamt', 2222, 'bloom_amt', { timeline_id: 984, timeline: 'Fathom', layer_id: 14189 }),
  entry('/la/gv/master', 42, null, { group_id: null, timeline_id: null, timeline: null, track_id: null, layer_id: null, layer: null, variable_group: null, native_type: null, current_value: null }),
];
const strata: OscLinkSong = {
  id: 's_strata', name: 'STRATA_TC_01150000', timelineId: 1036,
  lanes: [{ id: 'kt1', name: 'reveal_thresh', color: '#f00' }, { id: 'kt2', name: 'bloom_amt ', color: '#0f0' }, { id: 'kt3', name: 'Notch_opacity ', color: '#00f' }, { id: 'kt4', name: 'Content Opacity', color: '#ff0' }, { id: 'kt5', name: 'Blend Mode', color: '#0ff' }],
  bound: [],
};
const route = (o: Partial<Mapping>): Mapping => ({ id: 'map1', src: 'AN·ENERGY', curve: 'energy', color: '#fff', target: 'LightAct', addr: '/x', kind: 'OSC', on: true, ...o });

describe('LightAct OSC IN → routes', () => {
  beforeEach(() => setMappings([]));

  it('finds the lane by the control\'s name — with the layer in front where that is what the lane is called — and never picks between two', () => {
    expect(laneForEntry(OSC_IN[1], strata)).toEqual({ lane: strata.lanes[0], by: 'name' });                 // reveal_thresh ↔ reveal_thresh
    expect(laneForEntry(OSC_IN[2], strata)).toEqual({ lane: strata.lanes[1], by: 'name' });                 // a trailing space in the lane's name
    expect(laneForEntry(OSC_IN[3], strata)).toEqual({ lane: strata.lanes[2], by: 'name' });                 // Notch › Opacity ↔ Notch_opacity, not "Content Opacity"
    expect(laneForEntry(OSC_IN[0], strata)).toBeNull();                                                     // no lane called Gamma
    const twice: OscLinkSong = { ...strata, lanes: [...strata.lanes, { id: 'kt9', name: 'Bloom Amt', color: '#123' }] };
    expect(laneForEntry(OSC_IN[2], twice)).toBeNull();                                                      // two lanes fit: picked by hand
  });

  it('prefers the lane the song\'s EXPORT bindings already tie to that very control — a stale id under another name is not proof', () => {
    const bound: OscLinkSong = { ...strata, bound: [{ trackId: 'kt4', variableId: 371, variableName: 'Gamma' }, { trackId: 'kt4', variableId: 876, variableName: 'something_else' }] };
    expect(laneForEntry(OSC_IN[0], bound)).toEqual({ lane: strata.lanes[3], by: 'binding' });               // Gamma has no lane of its name, but one is bound to it
    expect(laneForEntry(OSC_IN[1], bound)).toEqual({ lane: strata.lanes[0], by: 'name' });                  // id 876 now carries another name in the binding: falls back to the name
  });

  it('plans every line: the song by its timeline, READY / NO LANE / NO SONG / GLOBAL, and ROUTED once a route sends there', () => {
    const rows = planOscLinks({ osc_in: OSC_IN }, [strata], [route({ addr: '/la/lv/Strata/Notch/bloomamt', songId: 's_strata', src: 'KEY·bloom_amt' }), route({ id: 'map2', addr: '/la/lv/Strata/Notch/revealthresh', songId: 'another_song' })]);
    expect(rows.map((r) => r.status)).toEqual(['no-lane', 'ready', 'linked', 'ready', 'ready', 'no-song', 'global']);
    expect(rows[1].route).toBeNull();                                                                       // a route of ANOTHER song to that address is not this song's
    expect(rows[2].route?.src).toBe('KEY·bloom_amt');
    expect([rows[4].argType, rows[1].argType]).toEqual(['i', 'f']);                                         // a whole number leaves as an int
    expect([oscArgTypeFor(3), oscArgTypeFor(null)]).toEqual(['i', 'f']);
    expect(planOscLinks(null, [strata], [])).toEqual([]);
    expect(planOscLinks({}, [strata], [])).toEqual([]);                                                     // a helper older than the list
  });

  it('LINK makes one route per READY line: that lane, LightAct\'s address as it is, that song only', () => {
    const rows = planOscLinks({ osc_in: OSC_IN }, [strata], []);
    const made = addRoutes(routesForLinks(rows, 'LightAct show'));
    expect(made.map((m) => [m.src, m.curve, m.addr, m.songId, m.target, m.addrAuto, m.argType])).toEqual([
      ['KEY·reveal_thresh', 'kf:kt1', '/la/lv/Strata/Notch/revealthresh', 's_strata', 'LightAct show', false, undefined],
      ['KEY·bloom_amt', 'kf:kt2', '/la/lv/Strata/Notch/bloomamt', 's_strata', 'LightAct show', false, undefined],
      ['KEY·Notch_opacity', 'kf:kt3', '/la/lv/Strata/Notch/Opacity', 's_strata', 'LightAct show', false, undefined],
      ['KEY·Blend Mode', 'kf:kt5', '/la/lv/Strata/Notch/BlendMode', 's_strata', 'LightAct show', false, 'i'],
    ]);
    expect(new Set(mappings().map((m) => m.id)).size).toBe(4);                                              // ids of their own
    // pressed again: everything is ROUTED, nothing is made twice
    const again = planOscLinks({ osc_in: OSC_IN }, [strata], mappings());
    expect(again.filter((r) => r.status === 'ready')).toEqual([]);
    expect(addRoutes(routesForLinks(again, 'LightAct show'))).toEqual([]);
    expect(mappings()).toHaveLength(4);
  });

  it('LINK gives a whole number the control\'s own numbers: LightAct takes 1200, not a share of its range [0.71.0]', () => {
    const variable = (id: number, o: Partial<LaVariable>): LaVariable => ({ id, name: `v${id}`, variable_group_id: 1, variable_group_name: 'TD', native_type: 2, curves: [], import_supported: true, unsupported_reason: null, ...o });
    const options = (n: number) => Array.from({ length: n }, (_, i) => ({ id: i, name: `e${i}` }));
    const vars = [variable(1, { range: { min: 256, max: 3840, whole: true } }), variable(2, { reference: { kind: 'enum', options: options(3), current: 0, min: 0, max: 2, menu: true } }),
      variable(3, { native_type: 3, reference: { kind: 'enum', options: options(2), current: 0, min: 0, max: 1 } }), variable(4, { native_type: 1, range: { min: -180, max: 180, whole: false } }), variable(5, {})];
    const names = ['Width', 'Surface', 'Play', 'Orbit', 'Loose'];
    const osc_in = names.map((n, i) => entry(`/pop/${n.toLowerCase()}`, i + 1, n, { native_type: vars[i].native_type }));
    const groups = [{ id: 749, name: 'G', timelines: [{ id: 1036, name: 'Strata', tracks: [{ id: 1040, name: 'T', index: 0, layers: [{ id: 12162, name: 'Notch', start_seconds: 0, duration_seconds: 8, runtime_duration_seconds: 8, variables: vars }] }] }] }];
    const song: OscLinkSong = { ...strata, lanes: names.map((n, i) => ({ id: `k${i + 1}`, name: n, color: '#fff' })), bound: [] };
    const made = (s: OscLinkSong) => routesForLinks(planOscLinks({ osc_in, groups }, [s], []), 'LightAct show').map((m) => [m.src, m.argType, m.ints]);
    expect(made(song)).toEqual([
      ['KEY·Width', 'i', { addr: '/pop/width', min: 256, max: 3840 }],
      ['KEY·Surface', 'i', { addr: '/pop/surface', pick: [0, 1, 2] }],
      ['KEY·Play', 'i', undefined],                                            // a switch: 0 / 1, as an INT route sends by itself
      ['KEY·Orbit', undefined, undefined],                                     // a wide slider takes the lane's own 0 to 1
      ['KEY·Loose', 'i', undefined],
    ]);
    // a lane bound to some of the entries, in its own order, sends those
    expect(made({ ...song, bound: [{ trackId: 'k2', variableId: 2, variableName: 'Surface', choices: [2, 0] }] })[1]).toEqual(['KEY·Surface', 'i', { addr: '/pop/surface', pick: [2, 0] }]);
  });
});
