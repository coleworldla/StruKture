import { describe, expect, it } from 'vitest';
import { applyBlockRanges, autoBindRows, buildPackage, buildProvenance, captureSnapshot, carryPreset, checkExport, checkTimeline, exportLanes, findDestination, findTimeline, healRows, newPreset, projectLineage, prunePreset, rowStaleReason, samePath } from './lightactExport';
import { bakeLane, BAKER_VERSION, float32 } from './lightactBake';
import type { KfTrack, ParameterGroup } from './state';
import type { LaBindingReport, LaCatalog, LaVariable, LightActExportPreset } from './lightactTypes';

const BUILD = '4.16.0-0-geeb329161';
const SHA = 'f'.repeat(64);
const BLOCK = 'b'.repeat(64);
const GUID = '1B8FDD6A-0000';
const D = float32(8);
const ATTR = { opacity: 'Current Value::Attributes::A1', x: 'Value::Attributes::A2', y: 'Value::Attributes::A3' };

const variable = (id: number, name: string, o: Partial<LaVariable> = {}): LaVariable => ({ id, name, variable_group_id: 102, variable_group_name: 'Notch', native_type: 1, curves: [{ id: id + 1, index: 0, native_type: 1 }], import_supported: true, unsupported_reason: null, ...o });
const catalog = (o: Partial<LaCatalog> = {}): LaCatalog => ({
  schema: 'lightact.curve-targets.v1', project_sha256: SHA, lightact_version: BUILD, writer_version: BUILD, notes: [],
  groups: [{ id: 1, name: 'Show', timelines: [{ id: 10, name: 'Fathom', tracks: [
    { id: 11, name: 'Track 1', index: 0, layers: [] },
    { id: 12, name: 'Track 3', index: 1, layers: [{ id: 100, name: 'Notch', start_seconds: 0, duration_seconds: 8, runtime_duration_seconds: D, variables: [
      variable(1001, 'block_a_opacity'), variable(1003, 'block_a_x'), variable(1005, 'block_a_y'), variable(1007, 'block_b_x'), variable(1009, 'block_b_y'),
      variable(1011, 'Background', { native_type: 2, import_supported: false, unsupported_reason: 'Only existing Float variables are validated; native vector/color variables need a tested adapter.' }),
    ] }] },
  ] }] }], ...o,
});
const direct = (id: number, name: string, attr: string) => ({ variable_id: id, variable_name: name, status: 'direct' as const, targets: [{ node_id: 150, attribute_id: attr, input_name: name }], evidence: `node 150 ${name}` });
const report = (o: Partial<LaBindingReport> = {}): LaBindingReport => ({
  schema: 'strukture.lightact-bindings.v1', project_sha256: SHA, layer_id: 100, warnings: [],
  notch_nodes: [{ node_id: 150, name: 'Play Notch Block', asset_id: 300, block_path: 'Block.dfxdll', block_resolved_path: 'C:/Show/Assets/Notch/Block.dfxdll', block_exists: true, block_sha256: BLOCK, block_size: 9, composition_index: 1, composition_guid: GUID, composition_name: 'Fathom', inputs: [] }],
  variables: [direct(1001, 'block_a_opacity', ATTR.opacity), direct(1003, 'block_a_x', ATTR.x), direct(1005, 'block_a_y', ATTR.y), direct(1007, 'block_b_x', 'Value::Attributes::B1'), direct(1009, 'block_b_y', 'Value::Attributes::B2'),
    { variable_id: 1011, variable_name: 'Background', status: 'direct', targets: [{ node_id: 150, attribute_id: 'Background::Shader::S1', input_name: 'Background' }], evidence: '' }],
  ...o,
});
const lane = (id: string, name: string, keys: KfTrack['keys'] = [[0, 0.2], [8, 0.8]]): KfTrack => ({ id, name, addr: '', color: '#fff', smooth: true, keys });
const tracks = [lane('op', 'block_a_opacity'), lane('px', 'pos X'), lane('py', 'pos Y'), lane('by', 'by'), lane('paper', 'paper'), lane('empty', 'unused', [])];
const notch = (propertyUniqueId: string, more: Partial<{ blockSha256: string; compositionGuid: string }> = {}) => ({ blockSha256: BLOCK, compositionGuid: GUID, propertyUniqueId, componentIndex: 0, ...more });
const groups: ParameterGroup[] = [
  { id: 'g1', label: 'block_a_opacity', kind: 'float', linkKeyEdits: false, components: [{ id: 'c1', label: '', scalarTrackId: 'op', units: '', authoredRange: [0, 1], constantValue: 1, notchBinding: notch(ATTR.opacity) }] },
  { id: 'g2', label: 'Card position', kind: 'vec2', linkKeyEdits: false, components: [
    { id: 'c2', label: 'X', scalarTrackId: 'px', units: '', authoredRange: [0, 1], constantValue: 0.5, notchBinding: notch(ATTR.x) },
    { id: 'c3', label: 'Y', scalarTrackId: 'py', units: '', authoredRange: [0, 1], constantValue: 0.5, notchBinding: notch(ATTR.y) }] },
];
const row = (id: string, sourceTrackId: string, variableId: number, variableName = '') => ({ id, sourceTrackId, variableId, curveId: variableId + 1, variableName });
const preset = (o: Partial<LightActExportPreset> = {}): LightActExportPreset => ({
  ...newPreset('C:/Show/Show.la', 'lp1'), destination: { groupId: 1, timelineId: 10, trackId: 12, layerId: 100 },
  rows: [row('r1', 'op', 1001, 'block_a_opacity'), row('r2', 'px', 1003, 'block_a_x'), row('r3', 'py', 1005, 'block_a_y'), row('r4', 'by', 1007, 'block_b_x'), row('r5', 'by', 1009, 'block_b_y')],
  excludedTrackIds: ['paper'], ...o,
});
const input = (o: Partial<Parameters<typeof checkExport>[0]> = {}) => ({ catalog: catalog(), report: report(), preset: preset(), tracks, groups, songDurationSeconds: 8, ...o });
const codes = (c: ReturnType<typeof checkExport>, severity = 'error') => c.issues.filter((i) => i.severity === severity).map((i) => i.code);

describe('checkExport', () => {
  it('passes a fully proven setup: verified identities, a plain lane wired straight in, fan-out, an explicit exclusion', () => {
    const c = checkExport(input());
    expect(c.issues).toEqual([]);
    expect(c.ok).toBe(true);
    expect(c.breadcrumb).toBe('Show › Fathom › Track 3 › Notch');                  // selected by id, shown as a breadcrumb
    expect(c.rows.map((r) => r.verdict)).toEqual(['verified', 'verified', 'verified', 'wired', 'wired']);   // `by` carries no Notch identity: its destination is proven, its source has nothing to cross-check
    expect(c.rows[0].text).toMatch(/verified: block_a_opacity → Notch block_a_opacity of Fathom/);
    expect(c.expectedBlocks).toEqual([{ path: 'C:/Show/Assets/Notch/Block.dfxdll', sha256: BLOCK }]);
    expect(c.excludedLanes.map((l) => l.label)).toEqual(['paper']);
    expect(exportLanes(tracks, groups).find((l) => l.track.id === 'empty')!.intended).toBe(false);   // an empty plain lane is nobody's intention
  });

  it('a lane with keys and no destination is left out and named — like a source with no route — never a block [0.19.2]', () => {
    const c = checkExport(input({ preset: preset({ excludedTrackIds: [] }) }));
    expect(c.ok).toBe(true);
    expect(c.unboundLanes.map((l) => l.label)).toEqual(['paper']);
    expect(c.issues).toEqual([expect.objectContaining({ severity: 'warning', trackId: 'paper', message: expect.stringMatching(/paper has no destination: it is left out.*tick exclude/) })]);
    expect(checkExport(input()).unboundLanes).toEqual([]);                          // excluded on purpose is not "unbound"
    expect(checkExport(input({ preset: preset({ rows: [] }) })).ok).toBe(false);    // but an export of nothing is still nothing
  });

  it('takes the builds the writer lists: 4.16.5 exports with a note that its Save is unchecked, an unlisted build or none is refused [0.31.0]', () => {
    const B5 = '4.16.5-0-g99f45723d';
    const listed = { supported_writer_versions: [BUILD, B5] };
    const pending = checkExport(input({ catalog: catalog({ ...listed, lightact_version: B5, writer_version: B5, writer_evidence: 'native_save_pending' }) }));
    expect(pending.ok).toBe(true);
    expect(pending.issues).toEqual([expect.objectContaining({ code: 'UNSUPPORTED_LIGHTACT_BUILD', severity: 'warning', message: expect.stringMatching(/LightAct 4\.16\.5-0-g99f45723d .* open the new project in LightAct, check it plays, and save it once/) })]);
    expect(checkExport(input({ catalog: catalog({ ...listed, writer_evidence: 'native_save_verified' }) })).issues).toEqual([]);
    for (const c of [catalog({ ...listed, lightact_version: '4.17.0-0-gabcdef123', writer_version: null, writer_evidence: null }), catalog({ ...listed, lightact_version: null, writer_version: null })]) {
      const refused = checkExport(input({ catalog: c }));
      expect(refused.ok).toBe(false);
      expect(refused.issues).toContainEqual(expect.objectContaining({ code: 'UNSUPPORTED_LIGHTACT_BUILD', severity: 'error', message: expect.stringContaining(`takes ${BUILD} and ${B5} only`) }));
    }
  });

  it('names the control and the fix for every way a destination can be wrong', () => {
    expect(codes(checkExport(input({ catalog: catalog({ lightact_version: '4.17.0' }) })))).toContain('UNSUPPORTED_LIGHTACT_BUILD');
    expect(codes(checkExport(input({ preset: preset({ destination: { groupId: 1, timelineId: 10, trackId: 12, layerId: 999 } }) })))).toEqual(['AMBIGUOUS_DESTINATION']);
    const moved = catalog(); moved.groups[0].timelines[0].tracks[1].layers[0].start_seconds = 4;
    expect(codes(checkExport(input({ catalog: moved })))).toContain('NONZERO_LAYER_START');
    expect(codes(checkExport(input({ report: report({ project_sha256: '0'.repeat(64) }) })))).toContain('STALE_PROJECT');
    expect(codes(checkExport(input({ preset: preset({ rows: [...preset().rows, row('r6', 'paper', 1001)], excludedTrackIds: [] }) })))).toEqual(['DUPLICATE_DESTINATION']);
    const bg = checkExport(input({ preset: preset({ rows: [...preset().rows, row('r6', 'paper', 1011, 'Background')], excludedTrackIds: [] }) }));
    expect(bg.issues[0]).toMatchObject({ code: 'UNSUPPORTED_NATIVE_TYPE', rowId: 'r6', message: expect.stringMatching(/paper → Background: Only existing Float variables/) });   // an Integer target behind a 0–1 XML range
    const reused = checkExport(input({ preset: preset({ rows: [{ ...row('r1', 'op', 1001), curveId: 4242 }, ...preset().rows.slice(1)] }) }));
    expect(reused.issues[0]).toMatchObject({ code: 'AMBIGUOUS_DESTINATION', message: expect.stringMatching(/its curve changed/) });
    const gone = checkExport(input({ preset: preset({ rows: [row('r1', 'op', 15610, 'block_a_opacity'), ...preset().rows.slice(1)] }) }));
    expect(gone.issues[0].message).toMatch(/is not on this layer any more.*pick the control again/);
    // an id LightAct handed to another control is as wrong as a missing one — and would be silent for a plain lane
    const reusedId = checkExport(input({ preset: preset({ rows: [...preset().rows.slice(0, 3), row('r4', 'by', 1007, 'Brightness'), preset().rows[4]] }) }));
    expect(reusedId.issues[0]).toMatchObject({ code: 'AMBIGUOUS_DESTINATION', rowId: 'r4', message: expect.stringMatching(/id 1007 was “Brightness”.*is “block_b_x” now/) });
  });

  it('a Notch lane that is not proven to reach Notch is exported with a warning that says so — evidence, not a lock [0.19.2]', () => {
    const multiply = { node_id: 160, node_type: 19, node_name: 'Multiply', input_name: '' };
    const indirect = report({ variables: report().variables.map((v) => (v.variable_id === 1005 ? { ...v, status: 'indirect' as const, targets: [], consumers: [multiply], evidence: 'read by Multiply - not wired straight into a Play Notch input' } : v)) });
    const c = checkExport(input({ report: indirect }));
    expect(c.ok).toBe(true);
    expect(c.rows[2]).toMatchObject({ kind: 'notch-exposed', verdict: 'unverified' });
    expect(c.issues).toEqual([expect.objectContaining({ severity: 'warning', code: 'UNRESOLVED_NOTCH_BINDING', rowId: 'r3', message: expect.stringMatching(/block_a_y is not proven to reach Notch unchanged — read by Multiply.*written to this control all the same/) })]);
    expect(c.rows[0].verdict).toBe('verified');                                     // the proof the other rows have is still shown
    expect(c.expectedBlocks).toHaveLength(1);                                       // and still guards the block they were proven against
    // a row saved as VARIABLE by 0.19.0 / 0.19.1 still loads and goes out on what the graph shows
    const withdrawn = checkExport(input({ report: indirect, preset: preset({ rows: preset().rows.map((r) => (r.id === 'r3' ? { ...r, asVariable: true } : r)) }) }));
    expect(withdrawn.rows[2]).toMatchObject({ kind: 'layer-variable', verdict: 'wired', text: expect.stringMatching(/drives an input of Multiply/) });
    // no graph at all: every Notch row is unproven, none is refused
    const blind = checkExport(input({ report: null }));
    expect(blind.ok).toBe(true);
    expect(blind.rows.filter((r) => r.kind === 'notch-exposed').every((r) => r.verdict === 'unverified')).toBe(true);
  });

  it('an ordinary layer control needs no Notch: video opacity goes out on the evidence of what it drives', () => {
    const video = catalog();
    video.groups[0].timelines[0].tracks[0].layers = [{ id: 400, name: 'Clip', start_seconds: 0, duration_seconds: 8, runtime_duration_seconds: D, variables: [
      variable(4001, 'Opacity', { variable_group_name: 'Render', current_value: 1 }), variable(4003, 'Unread', { variable_group_name: 'Render' }), variable(4005, 'Driven', { variable_group_name: 'Render' }),
    ] }];
    const evidence: LaBindingReport = { schema: 'strukture.lightact-bindings.v1', project_sha256: SHA, layer_id: 400, warnings: [], notch_nodes: [], variables: [
      { variable_id: 4001, variable_name: 'Opacity', status: 'not_notch', targets: [], evidence: '', overwritten: false, consumers: [{ node_id: 470, node_type: 13, node_name: 'Larger', input_name: 'Input' }, { node_id: 450, node_type: 5, node_name: 'Render Texture', input_name: 'Opacity' }] },
      { variable_id: 4003, variable_name: 'Unread', status: 'not_notch', targets: [], evidence: '', overwritten: false, consumers: [] },
      { variable_id: 4005, variable_name: 'Driven', status: 'not_notch', targets: [], evidence: 'an enabled layer connection writes to this variable from another layer', overwritten: true, consumers: [{ node_id: 450, node_type: 5, node_name: 'Render Texture', input_name: 'Opacity' }] },
    ] };
    const lanes = [lane('fade', 'Clip opacity'), lane('misc', 'misc'), lane('dr', 'driven')];
    const p = preset({ destination: { groupId: 1, timelineId: 10, trackId: 11, layerId: 400 }, rows: [row('v1', 'fade', 4001, 'Opacity'), row('v2', 'misc', 4003, 'Unread'), row('v3', 'dr', 4005, 'Driven')], excludedTrackIds: [] });
    const c = checkExport({ catalog: video, report: evidence, preset: p, tracks: lanes, groups: [], songDurationSeconds: 8 });
    expect(c.ok).toBe(true);                                                          // no Notch profile, no block, nothing to bypass
    expect(c.rows.map((r) => [r.kind, r.verdict])).toEqual([['layer-variable', 'wired'], ['layer-variable', 'custom'], ['layer-variable', 'custom']]);
    expect(c.rows[0].text).toBe('Opacity drives Input of Larger and Opacity of Render Texture');
    expect(c.rows[1].text).toMatch(/nothing in the layer's graph reads this control.*not certified/);
    expect(codes(c, 'warning')).toEqual(['UNRESOLVED_NOTCH_BINDING']);                // the overwritten control: exported, with a warning that names it
    expect(c.issues[0].message).toMatch(/driven → Driven: something else in the project writes this control/);
    expect(c.expectedBlocks).toEqual([]);
    // the same control on a clip placed later is refused, not shifted
    video.groups[0].timelines[0].tracks[0].layers[0].start_seconds = 4;
    expect(codes(checkExport({ catalog: video, report: evidence, preset: p, tracks: lanes, groups: [], songDurationSeconds: 8 }))).toContain('NONZERO_LAYER_START');
  });

  it('a Notch identity that does not match the destination is REMAPPED — your routing, said on the row — never a block [0.19.2]', () => {
    const otherBlock = groups.map((g) => (g.id === 'g1' ? { ...g, components: [{ ...g.components[0], notchBinding: notch(ATTR.opacity, { blockSha256: 'c'.repeat(64) }) }] } : g));
    const b = checkExport(input({ groups: otherBlock }));
    expect(b.ok).toBe(true);
    expect(b.rows[0].verdict).toBe('remapped');
    expect(b.issues[0]).toMatchObject({ severity: 'warning', code: 'STALE_BLOCK', message: expect.stringMatching(/another revision of the block/) });
    expect(b.expectedBlocks).toHaveLength(1);                                       // the verified rows still pin the block they were proven against
    const otherId = groups.map((g) => (g.id === 'g1' ? { ...g, components: [{ ...g.components[0], notchBinding: notch('Value::Attributes::A1') }] } : g));   // the disabled "ghost" id of the same effect
    const i = checkExport(input({ groups: otherId }));
    expect(i.ok).toBe(true);
    expect(i.rows[0]).toMatchObject({ verdict: 'remapped', text: expect.stringMatching(/wired straight into Notch input block_a_opacity.*made from the Notch property “Value::Attributes::A1”.*feeds “Current Value::Attributes::A1”/) });
    const otherComp = groups.map((g) => (g.id === 'g1' ? { ...g, components: [{ ...g.components[0], notchBinding: notch(ATTR.opacity, { compositionGuid: 'OTHER' }) }] } : g));
    expect(checkExport(input({ groups: otherComp })).issues[0]).toMatchObject({ severity: 'warning', message: expect.stringMatching(/not the composition this lane was made from/) });
    // any lane to any control: the X lane sent to the opacity control, the opacity lane left out
    const crossed = checkExport(input({ preset: preset({ rows: [row('r2', 'px', 1001, 'block_a_opacity')], excludedTrackIds: ['paper', 'op', 'py', 'by'] }) }));
    expect(crossed.ok).toBe(true);
    expect(crossed.rows[0].verdict).toBe('remapped');
  });

  it('never trims or stretches: a longer layer needs the explicit hold, a longer song only warns', () => {
    const c = checkExport(input({ songDurationSeconds: 8 - 0.001666 }));
    expect(codes(c)).toEqual(['DURATION_MISMATCH']);
    expect(c.issues[0].message).toMatch(/1\.666 ms longer than the song.*Hold the last value/);
    expect(checkExport(input({ songDurationSeconds: 8 - 0.001666, preset: preset({ holdToLayerEnd: true }) })).ok).toBe(true);
    const longer = checkExport(input({ songDurationSeconds: 9 }));
    expect(longer.ok).toBe(true);
    expect(codes(longer, 'warning')).toEqual(['DURATION_MISMATCH']);
  });

  it('a colour group needs its semantics stated', () => {
    const colour: ParameterGroup[] = [{ id: 'gc', label: 'Tint', kind: 'color', linkKeyEdits: false, components: ['op', 'px', 'py', 'by'].map((t, i) => ({ id: 'cc' + i, label: 'RGBA'[i], scalarTrackId: t, units: '', authoredRange: [0, 1] as [number, number], constantValue: 0 })) }];
    const p = preset({ rows: [row('r1', 'op', 1001), row('r2', 'px', 1003), row('r3', 'py', 1005), row('r4', 'by', 1007)] });
    expect(codes(checkExport(input({ groups: colour, preset: p })))).toEqual(Array(4).fill('UNSUPPORTED_NATIVE_TYPE'));
    colour[0].colorSemantics = { space: 'sRGB', alpha: 'straight' };
    expect(checkExport(input({ groups: colour, preset: p })).ok).toBe(true);
  });
});

describe('checkTimeline — every layer of the timeline is a destination [0.19.2]', () => {
  // the Notch layer on Track 3, plus on Track 1 a clip that is a little longer and one placed later
  const wide = () => {
    const c = catalog();
    c.groups[0].timelines[0].tracks[0].layers = [
      { id: 200, name: 'Clip', start_seconds: 0, duration_seconds: 9, runtime_duration_seconds: float32(9), variables: [variable(3001, 'Opacity', { variable_group_name: 'Render' })] },
      { id: 210, name: 'Late', start_seconds: 4, duration_seconds: 4, runtime_duration_seconds: float32(4), variables: [variable(3101, 'Opacity', { variable_group_name: 'Render' })] },
    ];
    return c;
  };
  const clipReport: LaBindingReport = { ...report({ variables: [{ variable_id: 3001, variable_name: 'Opacity', status: 'not_notch' as const, targets: [], consumers: [{ node_id: 5, node_type: 5, node_name: 'Render Texture', input_name: 'Opacity' }], evidence: '' }] }), layer_id: 200, notch_nodes: [] };
  const reports = new Map<number, LaBindingReport | null>([[100, report()], [200, clipReport]]);
  const onLayer = (r: ReturnType<typeof row>, layerId: number) => ({ ...r, layerId });
  const both = (extra: ReturnType<typeof onLayer>[] = []) => preset({ rows: [...preset().rows.map((r) => onLayer(r, 100)), onLayer(row('r6', 'paper', 3001, 'Opacity'), 200), ...extra], excludedTrackIds: [], holdToLayerEnd: true });

  it('lists the layers of a timeline by ids, with how each reads among them', () => {
    expect(findTimeline(wide(), { groupId: 1, timelineId: 10 })!.layers.map((l) => [l.layer.id, l.label])).toEqual([[200, 'Track 1 › Clip'], [210, 'Track 1 › Late'], [100, 'Track 3 › Notch']]);
    expect(findTimeline(wide(), { groupId: 1, timelineId: 99 })).toBeNull();
  });

  it('checks each layer that has a binding against its own graph and its own length, and the lanes once for the whole export', () => {
    const c = checkTimeline({ ...input({ catalog: wide(), preset: both() }), reports });
    expect(c.ok).toBe(true);
    expect(c.layers.map((l) => [l.label, l.check.rows.length, l.check.holdSeconds])).toEqual([['Track 1 › Clip', 1, 1], ['Track 3 › Notch', 5, 0]]);
    expect(c.holdSeconds).toBe(1);                                                  // the longest hold any layer needs
    expect(c.rows.map((r) => [r.row.id, r.layerLabel, r.verdict])).toEqual([['r1', 'Track 3 › Notch', 'verified'], ['r2', 'Track 3 › Notch', 'verified'], ['r3', 'Track 3 › Notch', 'verified'], ['r4', 'Track 3 › Notch', 'wired'], ['r5', 'Track 3 › Notch', 'wired'], ['r6', 'Track 1 › Clip', 'wired']]);
    expect(c.unboundLanes).toEqual([]);                                             // paper goes to the clip: bound on ANY layer is bound
    expect(c.issues).toEqual([]);
    expect(c.expectedBlocks).toHaveLength(1);
    // without the hold, only the longer layer is in the way — and it is named
    const noHold = checkTimeline({ ...input({ catalog: wide(), preset: { ...both(), holdToLayerEnd: false } }), reports });
    expect(noHold.issues).toEqual([expect.objectContaining({ code: 'DURATION_MISMATCH', layerId: 200, message: expect.stringMatching(/^Track 1 › Clip: The layer is 1\.000 s longer than the song/) })]);
  });

  it('a layer that cannot be written blocks the export and is named; layers without a binding are not looked at', () => {
    const late = checkTimeline({ ...input({ catalog: wide(), preset: both([onLayer(row('r7', 'empty', 3101, 'Opacity'), 210)]) }), reports });
    expect(late.ok).toBe(false);
    expect(late.issues.filter((i) => i.severity === 'error').map((i) => [i.code, i.layerId])).toEqual([['NONZERO_LAYER_START', 210]]);
    expect(late.issues[0].message).toMatch(/Track 1 › Late starts at 4 s/);
    const notchOnly = checkTimeline({ ...input({ catalog: wide() }), reports });   // rows without a layer: the preset's destination layer
    expect(notchOnly.ok).toBe(true);
    expect(notchOnly.layers.map((l) => l.layerId)).toEqual([100]);
    expect(checkTimeline({ ...input({ catalog: wide(), preset: preset({ rows: [] }) }), reports }).issues.filter((i) => i.severity === 'error').map((i) => i.message)).toEqual(['Nothing is bound yet. Pick a LightAct control for at least one lane.']);
  });
});

describe('CHOICE bindings — a control that points at an object [0.19.4]', () => {
  const options = [{ id: 7001, name: 'Stage centre' }, { id: 7002, name: 'IMAG left' }];
  const withMapping = () => {
    const c = catalog();
    c.groups[0].timelines[0].tracks[1].layers[0].variables.push(variable(1013, 'Mapping', { native_type: 89, import_supported: false, unsupported_reason: 'Only existing Float variables are validated', reference: { options, current: 7001, keyed: false } }));
    return c;
  };
  const choiceRow = (choices: typeof options | undefined) => ({ ...row('r6', 'paper', 1013, 'Mapping'), choices });

  it('binds a lane to a Mapping as a choice between objects of the project; it never goes into the Float package', () => {
    const c = checkExport(input({ catalog: withMapping(), preset: preset({ rows: [...preset().rows, choiceRow(options)], excludedTrackIds: [] }) }));
    expect(c.ok).toBe(true);
    expect(c.rows[5]).toMatchObject({ verdict: 'choice', kind: 'layer-variable', text: expect.stringMatching(/Mapping switches between Stage centre · IMAG left — hard cuts.*2 equal bands/) });
    const snapshot = captureSnapshot({ songId: 's', songTitle: 'S', durationSeconds: 8, beatDur: 0.5, tracks, groups, moods: [] });
    const baked = new Map(['op', 'px', 'py', 'by'].map((id) => [id, bakeLane(snapshot, id, { durationSeconds: D, errorTarget: 1e-4 })]));
    const pkg = buildPackage(withMapping(), c, preset(), baked);
    expect(JSON.stringify(pkg)).not.toMatch(/1013|Mapping/);
    expect(checkExport(input({ catalog: withMapping(), preset: preset({ rows: [...preset().rows, choiceRow([options[1]])], excludedTrackIds: [] }) })).rows[5].text).toBe('Mapping is set to IMAG left for the whole layer');
  });

  it('reads a choice by the name the project gives it NOW: a row saved when a blend was only a number shows the blend [0.20.3]', () => {
    const c = catalog();
    const blends = [{ id: 0, name: 'Normal' }, { id: 1, name: 'Add' }, { id: 2, name: '2' }];
    c.groups[0].timelines[0].tracks[1].layers[0].variables.push(variable(1014, 'Blend mode', { native_type: 2, import_supported: false, reference: { kind: 'enum', options: blends, current: 0, keyed: false, min: 0, max: 2 } }));
    const saved = { ...row('r7', 'paper', 1014, 'Blend mode'), choices: [{ id: 1, name: '1' }, { id: 0, name: '0' }, { id: 2, name: '2' }] };   // as 0.20.2 saved it
    const checked = checkExport(input({ catalog: c, preset: preset({ rows: [...preset().rows, saved], excludedTrackIds: [] }) }));
    expect(checked.ok).toBe(true);
    expect(checked.rows[5].text).toMatch(/Blend mode switches between Add · Normal · Blend mode 2 — hard cuts/);   // an entry still without a name keeps its number
  });

  it('says what is missing: no choice yet, a mapping that is gone, keys LightAct already plays, a value control given choices', () => {
    const none = checkExport(input({ catalog: withMapping(), preset: preset({ rows: [...preset().rows, choiceRow([])], excludedTrackIds: [] }) }));
    expect(none.issues[0]).toMatchObject({ severity: 'error', rowId: 'r6', message: expect.stringMatching(/pick what the lane switches between — Mapping points at an object/) });
    const gone = checkExport(input({ catalog: withMapping(), preset: preset({ rows: [...preset().rows, choiceRow([options[0], { id: 9999, name: 'Old wall' }])], excludedTrackIds: [] }) }));
    expect(gone.issues[0].message).toMatch(/“Old wall” is not in this project any more/);
    const keyed = withMapping();
    keyed.groups[0].timelines[0].tracks[1].layers[0].variables[6].reference!.keyed = true;
    const replaced = checkExport(input({ catalog: keyed, preset: preset({ rows: [...preset().rows, choiceRow(options)], excludedTrackIds: [] }) }));
    expect(replaced.ok).toBe(true);
    expect(replaced.issues).toEqual([expect.objectContaining({ severity: 'warning', message: expect.stringMatching(/already plays keys on this Mapping.*replaced by the lane.s switches/) })]);
    const wrong = checkExport(input({ catalog: withMapping(), preset: preset({ rows: [{ ...preset().rows[0], choices: options }, ...preset().rows.slice(1)] }) }));
    expect(wrong.issues[0].message).toMatch(/a choice binding needs a control that points at an object/);
  });
});

describe('healRows — a row follows its control [0.19.2]', () => {
  // a reloaded block: LightAct re-created the Notch controls under new ids and handed an old id to another control
  const reloaded = () => {
    const c = catalog();
    const layer = c.groups[0].timelines[0].tracks[1].layers[0];
    layer.variables = [variable(2001, 'block_a_opacity'), variable(2003, 'block_a_x'), variable(2005, 'block_a_y'), variable(2007, 'block_b_x'), variable(2009, 'block_b_y'), variable(1007, 'Brightness'),
      variable(2011, 'Contrast'), variable(2013, 'Contrast', { variable_group_name: 'Color adjustment' })];
    const r = report({ variables: [direct(2001, 'block_a_opacity', ATTR.opacity), direct(2003, 'block_a_x', ATTR.x), direct(2005, 'block_a_y', ATTR.y), direct(2007, 'block_b_x', 'Value::Attributes::B1'), direct(2009, 'block_b_y', 'Value::Attributes::B2'), direct(1007, 'Brightness', 'Value::Attributes::BR')] });
    return { layer, r, c };
  };
  const lanesOf = () => exportLanes(tracks, groups);

  it('says why a row is stale: a control that is gone, an id that changed hands, a curve that changed', () => {
    const { layer } = reloaded();
    expect(rowStaleReason(row('r1', 'op', 1001, 'block_a_opacity'), layer)).toMatch(/not on this layer any more/);
    expect(rowStaleReason(row('r4', 'by', 1007, 'block_b_x'), layer)).toMatch(/id 1007 was “block_b_x” and is “Brightness” now/);
    expect(rowStaleReason({ ...row('r9', 'op', 2001, 'block_a_opacity'), curveId: 7 }, layer)).toMatch(/curve of “block_a_opacity” changed/);
    expect(rowStaleReason(row('r9', 'op', 2001, 'block_a_opacity'), layer)).toBe('');
    expect(rowStaleReason(row('r9', 'op', 2001), layer)).toBe('');                  // a row with no recorded name is judged by its ids alone
  });

  it('re-points every stale row at the free control of the same name, keeps the fan-out, and the result verifies', () => {
    const { layer, r, c } = reloaded();
    const healed = healRows(lanesOf(), layer, r, preset().rows);
    expect(healed.rows.map((x) => [x.id, x.variableId, x.curveId, x.variableName])).toEqual([['r1', 2001, 2002, 'block_a_opacity'], ['r2', 2003, 2004, 'block_a_x'], ['r3', 2005, 2006, 'block_a_y'], ['r4', 2007, 2008, 'block_b_x'], ['r5', 2009, 2010, 'block_b_y']]);
    expect(healed.notes.every((n) => n.how === 'name')).toBe(true);
    expect(healed.rows[0].variableGroup).toBe('Notch');
    const check = checkExport(input({ catalog: c, report: r, preset: preset({ rows: healed.rows }) }));
    expect(check.ok).toBe(true);
    expect(check.rows.slice(0, 3).map((x) => x.verdict)).toEqual(['verified', 'verified', 'verified']);
    expect(check.issues).toEqual([]);                                               // nothing stays red beside a working binding
  });

  it('falls back on the Notch identity when the name changed, tells two controls of one name apart by group, and drops what it cannot place', () => {
    const { layer, r } = reloaded();
    layer.variables[0] = variable(2001, 'Block A opacity');                         // renamed in the block
    const rows = [row('r1', 'op', 1001, 'block_a_opacity'), { ...row('r6', 'paper', 1500, 'Contrast'), variableGroup: 'Color adjustment' }, row('r7', 'paper', 1600, 'Vanished')];
    const healed = healRows(lanesOf(), layer, r, rows);
    expect(healed.rows.map((x) => [x.id, x.variableId])).toEqual([['r1', 2001], ['r6', 2013]]);
    expect(healed.notes).toEqual([
      expect.objectContaining({ trackId: 'op', how: 'identity', now: 'Block A opacity · 2001' }),
      expect.objectContaining({ trackId: 'paper', how: 'name', now: 'Contrast · 2013' }),
      expect.objectContaining({ trackId: 'paper', how: 'dropped', was: 'Vanished' }),
    ]);
    // two free controls of the name and no group recorded: nothing is guessed
    expect(healRows(lanesOf(), layer, r, [row('r6', 'paper', 1500, 'Contrast')]).rows).toEqual([]);
    // a control another row already holds is not taken twice
    expect(healRows(lanesOf(), layer, r, [row('ok', 'px', 2003, 'block_a_x'), row('r2', 'paper', 1003, 'block_a_x')]).rows.map((x) => x.id)).toEqual(['ok']);
    // rows that are fine are left exactly as they were
    const fine = [row('ok', 'px', 2003, 'block_a_x')];
    expect(healRows(lanesOf(), layer, r, fine).rows).toEqual(fine);
  });

  it('a dropped row frees its lane for the identity auto-bind', () => {
    const { layer, r } = reloaded();
    layer.variables[0] = variable(2001, 'Block A opacity');
    const healed = healRows(lanesOf(), layer, null, [row('r1', 'op', 1001, 'block_a_opacity')]);   // no graph read: the identity cannot be used here
    expect(healed.rows).toEqual([]);
    const auto = autoBindRows(lanesOf(), layer, r, healed.rows, () => 'new');
    expect(auto.rows.find((x) => x.sourceTrackId === 'op')).toMatchObject({ variableId: 2001 });
  });
});

describe('autoBindRows', () => {
  it('binds by verified identity only; a matching name is a hint', () => {
    let n = 0;
    const lanes = exportLanes([...tracks, lane('bx', 'block_b_x')], groups);
    const out = autoBindRows(lanes, findDestination(catalog(), preset().destination)!.layer, report(), [], () => `row${++n}`);
    expect(out.rows.map((r) => [r.sourceTrackId, r.variableId, r.curveId])).toEqual([['op', 1001, 1002], ['px', 1003, 1004], ['py', 1005, 1006]]);
    expect(out.hints.map((h) => [h.sourceTrackId, h.variable.id])).toEqual([['bx', 1007]]);       // same name, no identity: offered, not applied
    // no evidence, another block, or a variable already taken → nothing automatic
    expect(autoBindRows(lanes, findDestination(catalog(), preset().destination)!.layer, null, [], () => 'x').rows).toEqual([]);
    const other = report(); other.notch_nodes[0].block_sha256 = 'c'.repeat(64);
    expect(autoBindRows(lanes, findDestination(catalog(), preset().destination)!.layer, other, [], () => 'x').rows).toEqual([]);
    expect(autoBindRows(lanes, findDestination(catalog(), preset().destination)!.layer, report(), [row('r0', 'paper', 1001)], () => 'x').rows.map((r) => r.sourceTrackId)).toEqual(['px', 'py']);
  });
});

describe('buildPackage and the provenance', () => {
  const snapshot = captureSnapshot({ songId: 's1', songTitle: 'Fathom', durationSeconds: 8, beatDur: 0.5, tracks, groups, moods: [] });
  const check = checkExport(input());
  const baked = new Map(['op', 'px', 'py', 'by'].map((id) => [id, bakeLane(snapshot, id, { durationSeconds: D, errorTarget: 1e-4 })]));

  it('emits a whole vector as its kind and everything else as floats, with nothing but the schema\'s fields', () => {
    const pkg = buildPackage(catalog(), check, preset(), baked);
    expect(Object.keys(pkg)).toEqual(['schema', 'target', 'duration_seconds', 'value_space', 'parameters']);
    expect(pkg.target).toEqual({ project_sha256: SHA, lightact_version: BUILD, group_id: 1, timeline_id: 10, track_id: 12, layer_id: 100 });
    expect(pkg.duration_seconds).toBe(D);
    expect(pkg.parameters.map((p) => [p.name, p.kind, p.components.map((c) => [c.name, c.variable_id, c.curve_id])])).toEqual([
      ['block_a_opacity', 'float', [['value', 1001, 1002]]],
      ['Card position', 'vec2', [['X', 1003, 1004], ['Y', 1005, 1006]]],
      ['block_b_x', 'float', [['value', 1007, 1008]]],                                                  // one lane, two controls: the same keys twice
      ['block_b_y', 'float', [['value', 1009, 1010]]],
    ]);
    expect(pkg.parameters[2].components[0].keys).toBe(pkg.parameters[3].components[0].keys);
    expect(pkg.parameters[0].components[0].keys[0][0]).toBe(0);
    expect(pkg.parameters[0].components[0].keys.at(-1)![0]).toBe(D);
    expect(() => buildPackage(catalog(), check, preset(), new Map())).toThrow(/was not baked/);
  });

  it('records the source, the evidence and the fidelity — and keeps the show offset out of curve time', () => {
    const p = buildProvenance({ appVersion: '0.19.0', bakerVersion: BAKER_VERSION, projectName: 'Northline Tour', snapshot, showOffset: '01:45:00:00', catalog: catalog(), check, preset: preset(), report: report(), baked, bakeMs: 12.3 }) as Record<string, any>;
    expect(p.source).toMatchObject({ song: 'Fathom', durationSeconds: 8, showOffset: '01:45:00:00', timeDomain: 'song-local seconds from 0' });
    expect(p.destination).toMatchObject({ projectSha256: SHA, layerId: 100, breadcrumb: 'Show › Fathom › Track 3 › Notch', runtimeDurationSeconds: D });
    expect(p.bindings).toHaveLength(5);
    expect(p.bindings[0]).toMatchObject({ lane: 'block_a_opacity', variableId: 1001, kind: 'notch-exposed', verdict: 'verified', notch: { propertyUniqueId: ATTR.opacity, blockSha256: BLOCK } });
    expect(p.bindings[3]).toMatchObject({ lane: 'by', kind: 'layer-variable', verdict: 'wired', notchClaimWithdrawn: false });
    expect(p.excludedLanes).toEqual([{ trackId: 'paper', lane: 'paper', keys: 2 }]);
    expect(p.fidelity.maxErrorAfterOneSave).toBeLessThanOrEqual(1e-4);
    expect(p.fidelity.lanes).toHaveLength(4);
    expect(p.performance.nativeKeys).toBe(baked.get('op')!.nativeKeyCount + baked.get('px')!.nativeKeyCount + baked.get('py')!.nativeKeyCount + 2 * baked.get('by')!.nativeKeyCount);
    expect(JSON.stringify(p)).not.toContain('6300');                                                   // 01:45:00 is never turned into seconds on a key
  });

  it('the snapshot is a copy: editing the song afterwards does not reach it', () => {
    const live = [lane('a', 'a', [[0, 0.1], [4, 0.9, 'easein']])];
    const s = captureSnapshot({ songId: 's', songTitle: 't', durationSeconds: 8, beatDur: 0.5, tempoMap: [{ start: 0, bpm: 120 }], tracks: live, groups: [], moods: [{ id: 'm', name: 'Calm', color: '#fff', weight: 0.5, mods: { 'name:a': { gain: 0.5, offset: 0, invert: false } } }] });
    live[0].keys[0][1] = 0.99;
    live[0].keys.push([6, 0]);
    expect(s.tracks[0].keys).toEqual([[0, 0.1], [4, 0.9, 'easein']]);
    expect(s.moods).toEqual([{ weight: 0.5, mods: { 'name:a': { gain: 0.5, offset: 0, invert: false } } }]);
  });
});

describe('presets', () => {
  it('match a project path whatever the slashes or case, and drop rows whose lane is gone', () => {
    expect(samePath('C:\\Shows\\Show.la', 'c:/shows/show.la')).toBe(true);
    expect(samePath('C:/Shows/Show.la', 'C:/Shows/Other.la')).toBe(false);
    const p = prunePreset(preset(), tracks.filter((t) => t.id !== 'by' && t.id !== 'paper'));
    expect(p.rows.map((r) => r.id)).toEqual(['r1', 'r2', 'r3']);
    expect(p.excludedTrackIds).toEqual([]);
  });

  it('a project\'s own name: the `__curves_<job>` tails an export adds are not part of it [0.22.8]', () => {
    expect(projectLineage('C:/Shows/v2/Show__curves_20260920T033434372Z_77d7a37b.la')).toEqual({ folder: 'c:/shows/v2/', stem: 'show' });
    // an export of an export, and the 12-digit stamps of the older ones
    expect(projectLineage('C:\\Shows\\Show__curves_20260919T033608659Z_f0ae641d__curves_20260920T045558873Z_b5662308.la').stem).toBe('show');
    expect(projectLineage('C:/Shows/Show__curves_20260918T191124682437Z_46aeed70.la').stem).toBe('show');
    expect(projectLineage('C:/Shows/Show__v3.la').stem).toBe('show__v3');            // a name the user typed is a name
    expect(projectLineage('C:/Shows/Show.la').stem).toBe('show');
  });

  it('carries the bindings of the project the song was working in, newest of the closest kin first [0.22.8]', () => {
    const at = (projectPath: string, updatedAt: string, o: Partial<LightActExportPreset> = {}) => ({ ...preset(), id: projectPath, projectPath, updatedAt, ...o });
    const target = 'C:/Shows/v2/Show__curves_20260920T033434372Z_77d7a37b.la';
    const saved = [
      at('C:/Shows/v1/Other.la', '2026-09-20T23:00:00Z'),                              // the newest, but neither its folder nor its name
      at('C:/Shows/v2/Show.la', '2026-09-20T04:00:00Z'),                               // what this file was exported FROM
      at('C:/Shows/v2/Later.la', '2026-09-20T22:00:00Z'),
    ];
    expect(carryPreset(saved, target, 'lp9')!.from.projectPath).toBe('C:/Shows/v2/Show.la');
    // the newest of the same folder when nothing shares the name, and the newest anywhere when nothing shares the folder
    expect(carryPreset([saved[0], saved[2]], target, 'lp9')!.from.projectPath).toBe('C:/Shows/v2/Later.la');
    expect(carryPreset([saved[0]], target, 'lp9')!.from.projectPath).toBe('C:/Shows/v1/Other.la');
    // the carried preset is this file's own: new id, new path, its own rows
    const out = carryPreset(saved, target, 'lp9')!;
    expect(out.preset).toMatchObject({ id: 'lp9', projectPath: target, destination: saved[1].destination });
    expect(out.preset.rows.map((r) => r.variableId)).toEqual(saved[1].rows.map((r) => r.variableId));
    expect(out.preset.rows[0]).not.toBe(saved[1].rows[0]);
    // nothing to carry: a project the song is already bound to, and presets without rows
    expect(carryPreset(saved, 'C:\\Shows\\v2\\Show__curves_20260920T033434372Z_77d7a37b.la'.replace(/\\/g, '/'), 'lp9')).not.toBeNull();
    expect(carryPreset([at(target, '2026-09-20T23:00:00Z')], target, 'lp9')).toBeNull();
    expect(carryPreset(saved.map((p) => ({ ...p, rows: [] })), target, 'lp9')).toBeNull();
    expect(carryPreset([], target, 'lp9')).toBeNull();
  });
});

describe('a Notch block\'s whole number: the range LightAct drops comes from the block [0.22.2]', () => {
  // LightAct makes the control rangeless (and again at every block reload); the wiring report carries what the block's author said
  const wired = (block_range: { min: number; max: number; stored: number | null } | null, more: Partial<LaBindingReport['notch_nodes'][0]['inputs'][0]> = {}) => report({
    notch_nodes: [{ ...report().notch_nodes[0], inputs: [{ attribute_id: 'Background::Shader::S1', name: 'Background', source: 'variable', variable_id: 1011, evidence: 'getter', pin_type: 2, active_export_in_block: true, block_range, ...more }] }],
  });
  const background = (c: LaCatalog) => c.groups[0].timelines[0].tracks[1].layers[0].variables[5];

  it('opens the control as a choice of the block\'s values, marked so the export sets the range', () => {
    const c = catalog();
    background(c).current_value = 2;
    expect(applyBlockRanges(c, [wired({ min: 0, max: 3, stored: 2 })])).toBe(1);
    expect(background(c).reference).toEqual({ kind: 'enum', options: [0, 1, 2, 3].map((n) => ({ id: n, name: String(n) })), current: 2, keyed: false, min: 0, max: 3, fromBlock: true });
    // bound like any choice, with the note that the export sets the range
    const chosen = { ...row('r9', 'paper', 1011, 'Background'), choices: [{ id: 0, name: '0' }, { id: 3, name: '3' }] };
    const checked = checkExport(input({ catalog: c, report: wired({ min: 0, max: 3, stored: 2 }), preset: preset({ rows: [...preset().rows, chosen], excludedTrackIds: [] }) }));
    expect(checked.ok).toBe(true);
    expect(checked.rows.find((r) => r.row.id === 'r9')).toMatchObject({ verdict: 'choice', text: expect.stringMatching(/Background switches between Background 0 · Background 3/) });
    expect(checked.issues.filter((i) => i.rowId === 'r9')).toEqual([expect.objectContaining({ severity: 'warning', message: expect.stringMatching(/LightAct gave this Notch parameter no range; the block says 0–3, and the export sets that/) })]);
    expect(applyBlockRanges(c, [wired({ min: 0, max: 3, stored: 2 })])).toBe(0);                          // read again: nothing left to open
  });

  it('is taken only where it can be trusted — otherwise the control says what is wrong, and stays closed', () => {
    const closed = (r: Parameters<typeof wired>[0], now: number | null, more = {}) => { const c = catalog(); background(c).current_value = now; const n = applyBlockRanges(c, [wired(r, more)]); return { n, v: background(c) }; };
    expect(closed({ min: 0, max: 1, stored: 2 }, 2)).toMatchObject({ n: 0, v: { unsupported_reason: expect.stringMatching(/the block gives it 0 to 1 but stores 2 — its author left the exposed range unset.*Set the parameter's Range in Notch/) } });
    expect(closed({ min: 0, max: 3, stored: 1 }, 7).v.unsupported_reason).toMatch(/gives it 0 to 3 but it is 7 in LightAct/);
    expect(closed({ min: 0, max: 0.5, stored: 0 }, 0).v.unsupported_reason).toMatch(/not a short list of whole numbers/);
    expect(closed({ min: 0, max: 500, stored: 0 }, 0).v.unsupported_reason).toMatch(/not a short list of whole numbers/);
    for (const untouched of [closed(null, 0), closed({ min: 0, max: 3, stored: 1 }, 1, { pin_type: 1 }), closed({ min: 0, max: 3, stored: 1 }, 1, { source: 'other', variable_id: null })]) {
      expect(untouched.n).toBe(0);
      expect(untouched.v.reference).toBeUndefined();
      expect(untouched.v.unsupported_reason).toMatch(/^Only existing Float variables/);                  // nothing known: the helper's reason stands
    }
    // a control that has a range of its own (the helper made it a choice), and a Float, are never touched
    const c = catalog();
    background(c).reference = { kind: 'enum', options: [{ id: 0, name: '0' }, { id: 1, name: '1' }], current: 0, min: 0, max: 1 };
    expect(applyBlockRanges(c, [wired({ min: 0, max: 3, stored: 1 })])).toBe(0);
    expect(background(c).reference!.max).toBe(1);
  });
});

