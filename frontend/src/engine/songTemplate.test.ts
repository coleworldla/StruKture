import { describe, expect, it } from 'vitest';
import { captureTemplate, planTemplate, type TemplateTarget } from './songTemplate';
import type { KfTrack, ParameterGroup } from './state';
import type { Mapping } from './routing';
import { newPreset } from './lightactExport';
import type { LaCatalog, LaVariable } from './lightactTypes';

const lane = (id: string, name = id, keyed = false): KfTrack => ({ id, name, addr: '', color: '#fff', smooth: false, keys: keyed ? [[0, 0, 'ease:0.12345678912345678,2.718281828459045'], [40, 1]] : [] });
const target = (songId: string, tracks: KfTrack[] = []): TemplateTarget => ({ songId, name: songId, tracks, groups: [], profiles: [], presets: [], pendingBindings: [], mappings: [], endBeat: 16, sourceKeys: ['energy'] });
const route = (id: string, songId: string | null): Mapping => ({ id, songId, curve: 'kf:src', src: 'KEY·Fade', color: '#fff', target: 'app', addr: '/manual', kind: 'OSC', on: true, addrAuto: false });
let serial = 0;
const newId = (prefix: string) => `${prefix}_${++serial}`;

describe('materialized song templates', () => {
  it('captures SONG routes and semantic bindings without native IDs, and defaults to layout only', () => {
    const src = target('source', [lane('src', 'Fade', true)]); src.mappings = [route('song', 'source'), route('global', null)];
    const t = captureTemplate(src, { id: 't', name: 'Layout', now: 1 });
    expect(t.tracks[0].keys).toEqual([]); expect(t.routes).toHaveLength(1); expect(t.routes[0].sourceLaneId).toBe('src'); expect(t.routes[0].route).not.toHaveProperty('songId');
    expect(src.tracks[0].keys).toHaveLength(2);
  });
  it('copies precise keys at their original beats, remaps routes and becomes idempotent', () => {
    const src = target('source', [lane('src', 'Fade', true)]); src.mappings = [route('song', 'source')];
    const t = captureTemplate(src, { id: 't', name: 'Layout', now: 1, includeKeys: true });
    const p = planTemplate(t, [target('dest')], { includeKeys: true, overwrite: false, newId });
    expect(p.songs[0].tracks[0].keys).toEqual(src.tracks[0].keys); expect(p.warnings.join(' ')).toMatch(/past/);
    expect(p.routes[0]).toMatchObject({ songId: 'dest', curve: `kf:${p.songs[0].tracks[0].id}`, addr: '/manual' });
    const again = { ...target('dest'), ...p.songs[0], mappings: p.routes };
    const q = planTemplate(t, [again], { includeKeys: true, overwrite: true, newId });
    expect(q.songs[0].changed).toBe(false); expect(q.routes).toEqual(p.routes);
  });
  it('protects the complete parameter if one matched component has keys and skips duplicate-name ambiguity', () => {
    const src = target('source', [lane('x', 'Position X'), lane('y', 'Position Y')]);
    src.groups = [{ id: 'g', label: 'Position', kind: 'vec2', linkKeyEdits: true, components: src.tracks.map((t, i) => ({ id: `c${i}`, scalarTrackId: t.id, label: i ? 'Y' : 'X', units: '', authoredRange: [0, 1], constantValue: .5 })) } as ParameterGroup];
    const t = captureTemplate(src, { id: 't', name: 'Layout', now: 1 });
    const dest = target('dest', [lane('existing', 'Position X', true)]);
    const p = planTemplate(t, [dest], { includeKeys: false, overwrite: false, newId });
    expect(p.songs[0].tracks).toEqual(dest.tracks); expect(p.songs[0].groups).toEqual([]); expect(p.skipped.join(' ')).toMatch(/keys/);
    const plain = captureTemplate(target('s', [lane('s', 'Same')]), { id: 'p', name: 'Plain', now: 1 });
    const ambiguous = planTemplate(plain, [target('d', [lane('a', 'Same'), lane('b', 'Same')])], { includeKeys: false, overwrite: true, newId });
    expect(ambiguous.songs[0].tracks).toHaveLength(2); expect(ambiguous.skipped.join(' ')).toMatch(/ambiguous/);
  });
  it('keeps unavailable LightAct bindings pending, separate from exportable presets', () => {
    const t = captureTemplate(target('s', [lane('x')]), { id: 't', name: 'Layout', now: 1 });
    t.bindings = [{ id: 'binding', sourceLaneId: 'x', controlName: 'Opacity' }];
    const p = planTemplate(t, [target('d')], { includeKeys: false, overwrite: false, newId });
    expect(p.songs[0].presets).toEqual([]); expect(p.songs[0].pendingBindings[0].binding.controlName).toBe('Opacity'); expect(p.warnings.join(' ')).toMatch(/pending/);
  });
  it('resolves controls and choices from destination names, never source numeric IDs, and reports ambiguity', () => {
    const t = captureTemplate(target('s', [lane('x')]), { id: 't', name: 'Layout', now: 1 });
    t.bindings = [{ id: 'binding', sourceLaneId: 'x', controlName: 'Mapping', choices: [{ name: 'Second' }] }];
    const variable = (id: number, name: string): LaVariable => ({ id, name, variable_group_id: 1, variable_group_name: 'Controls', native_type: 89, curves: [{ id: id * 10, index: 0, native_type: 89 }], import_supported: true, unsupported_reason: null, reference: { options: [{ id: 909, name: 'Second' }, { id: 888, name: 'First' }], current: 888 } });
    const destination = target('d'); const preset = newPreset('C:/destination.la', 'preset'); preset.destination = { groupId: 1, timelineId: 2, trackId: 3, layerId: 4 }; destination.presets = [preset];
    const layer = { id: 4, name: 'Destination', start_seconds: 0, duration_seconds: 20, runtime_duration_seconds: 20, variables: [variable(1, 'Unrelated'), variable(2, 'Mapping')] };
    destination.catalog = { project_path: preset.projectPath, groups: [{ id: 1, name: 'Show', timelines: [{ id: 2, name: 'Song', tracks: [{ id: 3, name: 'Track', index: 0, layers: [layer] }] }] }] } as LaCatalog;
    const plan = planTemplate(t, [destination], { includeKeys: false, overwrite: true, newId });
    expect(plan.songs[0].presets[0].rows[0]).toMatchObject({ variableId: 2, curveId: 20, layerId: 4, choices: [{ id: 909, name: 'Second' }] });
    expect(plan.songs[0].pendingBindings).toEqual([]);
    const again = { ...destination, ...plan.songs[0], mappings: plan.routes };
    expect(planTemplate(t, [again], { includeKeys: false, overwrite: true, newId }).songs[0].changed).toBe(false);
    destination.catalog.groups[0].timelines[0].tracks[0].layers.push({ ...layer, id: 5 });
    const ambiguous = planTemplate(t, [destination], { includeKeys: false, overwrite: true, newId });
    expect(ambiguous.songs[0].presets[0].rows).toEqual([]); expect(ambiguous.songs[0].pendingBindings).toHaveLength(1);
  });
  it('reuses automatic MIDI addresses and remaps global note-source indices by unique names', () => {
    const source = target('s', [lane('src', 'Fade')]); source.mappings = [{ ...route('r', 's'), kind: 'MIDI', addrAuto: true, addr: 'MIDI CC 1 · ch 1' }, { ...route('n', 's'), curve: 'sn:0', src: 'NOTE·Drums' }];
    const t = captureTemplate(source, { id: 't', name: 'Layout', now: 1 });
    const dest = { ...target('d'), sourceKeys: ['sn:2'], sourceNames: { 'sn:2': 'NOTE·Drums' } };
    const p = planTemplate(t, [dest], { includeKeys: false, overwrite: true, newId }); expect(p.routes.some((r) => r.curve === 'sn:2')).toBe(true);
    const again = { ...dest, ...p.songs[0], mappings: p.routes };
    const q = planTemplate(t, [again], { includeKeys: false, overwrite: true, newId }); expect(q.routes).toEqual(p.routes); expect(q.songs[0].changed).toBe(false);
  });
  it('refuses aggregate written-key overflow and malformed response data before producing a plan', () => {
    const t = captureTemplate(target('s', [lane('src', 'Fade', true)]), { id: 't', name: 'Layout', now: 1, includeKeys: true });
    t.tracks[0].keys = Array.from({ length: 100001 }, (_, i) => [i, 0]);
    expect(() => planTemplate(t, [target('a'), target('b')], { includeKeys: true, overwrite: false, newId })).toThrow(/200,000/);
    t.tracks[0].keys = []; t.routes = [{ id: 'r', sourceLaneId: 'src', sourceKey: 'kf:src', sourceName: 'Fade', route: { src: 'KEY·Fade', color: '#fff', target: 'app', kind: 'OSC', on: true, addr: '/x', response: { version: 5 } as never } }];
    expect(() => planTemplate(t, [target('a')], { includeKeys: false, overwrite: false, newId })).toThrow(/response/i);
  });
});
