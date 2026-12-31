/**
 * LIGHTACT BRIDGE over MCP [0.59.4] — the lightact_ tools against a scripted helper reading a project shaped like Cole's
 * PixelmapTest.la: they are listed, they read the project's params as CREATE LANES lists them, make and bind lanes
 * through the same store (LOG lines included), refuse what cannot be done with the reason, and FOLLOW THE MODEL opens
 * the panel.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { handleMcpRequest, resetFollowReads } from './mcp';
import { E, setActiveSong, songDataFor } from './state';
import { closeLightActExport, setLightActRunner, useLightAct } from './lightactStore';
import { float32 } from './lightactBake';
import { useApp } from '@/store/app';
import { usePrefs } from '@/persist/prefs';
import { hasPanel } from '@/dock/tree';
import { clearLog, logEntries } from '@/log/log';
import type { Analysis } from './analysis';
import type { LaCatalog, LaVariable } from './lightactTypes';
import type { HelperRunner } from './lightactJob';

const SHA = '7'.repeat(64);
const LA = 'C:/Show/PixelmapTest.la';
const v = (id: number, group: string, name: string, current: number | null, o: Partial<LaVariable> = {}): LaVariable =>
  ({ id, name, variable_group_id: 1, variable_group_name: group, native_type: 1, curves: [{ id: id + 1, index: 0, native_type: 1 }], import_supported: true, unsupported_reason: null, current_value: current, lightact_keys: { keys: 2, plays: false, varies: false }, ...o } as LaVariable);
const mapping = (id: number, current: number) => v(id, 'Render', 'Mapping', null, { native_type: 89, import_supported: false, unsupported_reason: 'Only existing Float variables are validated.', lightact_keys: null, reference: { options: [{ id: 71, name: 'NATIVE_OUTPUT1' }, { id: 72, name: 'NATIVE_OUTPUT2' }], current } });
const layer = (id: number, name: string, variables: LaVariable[]) => ({ id, name, start_seconds: 0, duration_seconds: 20, runtime_duration_seconds: float32(20), variables });
const catalog = (): LaCatalog => ({
  schema: 'lightact.curve-targets.v1', project_path: LA, project_sha256: SHA, lightact_version: '4.16.5', writer_version: '4.16.5', notes: [],
  groups: [{ id: 1, name: 'Group 1', timelines: [
    { id: 2, name: 'pixelmap', tracks: [
      { id: 10, name: 'Track 1', index: 0, layers: [layer(334, 'NATIVE_OUTPUT1', [v(401, 'Render', 'Opacity', 0.35), mapping(402, 71)])] },
      { id: 11, name: 'Track 4', index: 3, layers: [layer(5266, 'Pixel map strobe', [v(5294, 'Strobe', 'Opacity', 0), v(5340, 'Strobe', 'Flash length', 0.5), mapping(5350, 72),
        v(5360, 'Tempo', 'BPM', 120, { import_supported: false, unsupported_reason: 'Only the measured 0..1 Float range is supported.' })])] },
    ] },
    { id: 3, name: 'encore', tracks: [{ id: 12, name: 'Track 1', index: 0, layers: [layer(900, 'Logo', [v(901, 'Render', 'Opacity', 1)])] }] },
  ] }],
} as LaCatalog);
let reads = 0;
const runner: HelperRunner = {
  available: async () => ({ ok: true }),
  readText: async () => '',
  run: async <T,>(request: Record<string, unknown>) => {
    if (request.command === 'catalog') { reads += 1; return catalog() as T; }
    return { schema: 'strukture.lightact-bindings-set.v1', project_sha256: SHA, reports: ((request.layer_ids as number[]) ?? [request.layer_id]).map((layer_id) => ({ schema: 'strukture.lightact-bindings.v1', project_sha256: SHA, layer_id, warnings: [], notch_nodes: [], variables: [] })) } as T;
  },
} as HelperRunner;

const call = async (name: string, args: Record<string, unknown> = {}) => {
  const r = (await handleMcpRequest('tools/call', { name, arguments: args })) as { content: { text: string }[]; isError: boolean };
  return { isError: r.isError, value: r.isError ? r.content[0].text : JSON.parse(r.content[0].text) };
};
const isOpen = (key: Parameters<typeof hasPanel>[1]) => { const d = useApp.getState().dock; return !!d.floats[key] || hasPanel(d.layout, key); };

beforeEach(() => {
  clearLog();
  reads = 0;
  setLightActRunner(runner);
  closeLightActExport();
  useLightAct.setState({ sessions: {}, songId: null, skipped: [], catalog: null, preset: null, check: null, error: '', job: null, result: null, batch: null });
  useApp.setState({ songs: [], activeSong: 0 });
  const i = useApp.getState().addSong({ name: 'pixelmap', dur: 20, bpm: 120, nEv: 0, source: '' });
  const id = useApp.getState().songs[i].id;
  const d = songDataFor(id);
  d.analysis = { dur: 20, beatDur: 0.5, bpm: 120, beats: [0], downbeats: [0], sections: [], totalBeats: 40 } as unknown as Analysis;
  d.kfTracks = [{ id: 'own', name: 'fade', addr: '', color: '#fff', smooth: true, keys: [[0, 0, 'smooth'], [16, 1, 'smooth']] }];
  d.paramGroups = [];
  d.lightactPresets = [];
  setActiveSong(id);
});

describe('lightact_ tools', () => {
  it('are listed', async () => {
    const r = (await handleMcpRequest('tools/list', {})) as { tools: { name: string }[] };
    expect(r.tools.map((t) => t.name).filter((n) => n.startsWith('lightact_'))).toEqual(['lightact_status', 'lightact_inspect', 'lightact_create_lanes', 'lightact_options', 'lightact_export', 'lightact_send']);
  });

  it('lightact_status before a project: says so and how to read one', async () => {
    const r = await call('lightact_status');
    expect(r.isError).toBe(false);
    expect(r.value.project).toBeNull();
    expect(r.value.hint).toContain('lightact_inspect { project');
  });

  it('lightact_inspect without a project the panel knows: an error that says to pass one', async () => {
    const r = await call('lightact_inspect');
    expect(r.isError).toBe(true);
    expect(r.value).toContain('lightact_inspect { project }');
  });

  it('lightact_inspect reads the project and lists track › layer › param as CREATE LANES does — values, choices, why not', async () => {
    const r = await call('lightact_inspect', { project: LA });
    expect(r.isError).toBe(false);
    expect(r.value.timeline).toEqual({ id: 2, path: 'Group 1 › pixelmap' });                  // named like the song
    expect(r.value.counts).toEqual({ params: 6, canTakeALane: 5, withALane: 0, listed: 5 });
    expect(r.value.tracks.map((t: { track: number; layers: { layer: string }[] }) => `T${t.track} ${t.layers.map((l) => l.layer).join(',')}`)).toEqual(['T1 NATIVE_OUTPUT1', 'T4 Pixel map strobe']);
    const strobe = r.value.tracks[1].layers[0].params;
    expect(strobe.find((p: { id: number }) => p.id === 5340)).toEqual({ id: 5340, param: 'Strobe › Flash length', laneName: 'Pixel map strobe › Flash length', kind: 'value', value: 0.5, lane: null, canMakeLane: true });
    expect(strobe.find((p: { id: number }) => p.id === 5350)).toMatchObject({ kind: 'choice', options: ['NATIVE_OUTPUT1', 'NATIVE_OUTPUT2'], now: 'NATIVE_OUTPUT2', canMakeLane: true });
    // a filter looks through everything — the BPM shows, with LightAct's reason
    const bpm = await call('lightact_inspect', { filter: 'bpm' });
    expect(bpm.value.tracks[0].layers[0].params[0]).toMatchObject({ id: 5360, canMakeLane: false, why: 'Only the measured 0..1 Float range is supported.' });
    expect((await call('lightact_inspect', { filter: 't1' })).value.tracks.map((t: { track: number }) => t.track)).toEqual([1]);
    expect(reads).toBe(1);                                                                       // the project the panel has is not read again
  });

  it('the project that was asked for stays: the panel, opened for the call, does not go on to the song\'s last one [0.72.2]', async () => {
    const OLDER = 'C:/Show/Older.la', asked: string[] = [];
    const later = () => new Promise((r) => setTimeout(r, 30));
    const closed = async () => { await later(); closeLightActExport(); useLightAct.setState({ catalog: null, preset: null }); asked.length = 0; };
    setLightActRunner({
      ...runner,
      available: async () => { await new Promise((r) => setTimeout(r, 5)); return { ok: true }; },    // the host answers this after the project was asked for
      run: async <T,>(request: Record<string, unknown>) => {
        const r = await runner.run<T>(request);
        if (request.command !== 'catalog') return r;
        asked.push(String(request.project));
        return { ...r, project_path: request.project } as T;
      },
    });
    await call('lightact_inspect', { project: LA });
    await call('lightact_inspect', { project: OLDER }); await closed();                              // the song worked in Older.la last
    expect((await call('lightact_inspect', { project: LA })).isError).toBe(false);
    await later();
    expect(asked).toEqual([LA]);
    expect((await call('lightact_status')).value.project.path).toBe(LA);
    // none is named: the song's last one, read once
    await closed();
    await call('lightact_inspect'); await later();
    expect(asked).toEqual([LA]);
  });

  it('lightact_inspect { timeline } picks another of the project\'s timelines', async () => {
    await call('lightact_inspect', { project: LA });
    const r = await call('lightact_inspect', { timeline: 'encore' });
    expect(r.value.timeline).toEqual({ id: 3, path: 'Group 1 › encore' });
    expect((await call('lightact_inspect', { timeline: 'nope' })).value).toContain('no timeline "nope"');
  });

  it('lightact_create_lanes: lanes from params — a value at its saved value, a Mapping as a CHOICE narrowed to the options given — bound, one undo step', async () => {
    await call('lightact_inspect', { project: LA });
    const r = await call('lightact_create_lanes', { create: [{ layer: 'Pixel map strobe', param: 'Flash length' }, { layer: 'T4', param: 'Mapping', choices: ['NATIVE_OUTPUT2', 'NATIVE_OUTPUT1'] }, { param: 'Opacity' }, { layer: 'T4', param: 'BPM' }] });
    expect(r.isError).toBe(false);
    expect(r.value.created).toEqual(['Pixel map strobe › Flash length', 'Pixel map strobe › Mapping']);
    expect(r.value.problems).toEqual([
      '"Opacity" is on 2 layers (NATIVE_OUTPUT1 › Opacity, Pixel map strobe › Opacity) — add layer, or pass id',
      'Pixel map strobe › BPM cannot take a lane: Only the measured 0..1 Float range is supported.',
    ]);
    const rows = useLightAct.getState().preset!.rows;
    const lane = (n: string) => E.kfTracks.find((t) => t.name === n)!.id;
    expect(rows.find((x) => x.sourceTrackId === lane('Pixel map strobe › Flash length'))!.variableId).toBe(5340);
    expect(rows.find((x) => x.sourceTrackId === lane('Pixel map strobe › Mapping'))!.choices).toEqual([{ id: 72, name: 'NATIVE_OUTPUT2' }, { id: 71, name: 'NATIVE_OUTPUT1' }]);
    expect(r.value.bindings.map((b: { lane: string; verdict: string }) => `${b.lane} ${b.verdict}`)).toEqual(['Pixel map strobe › Flash length custom', 'Pixel map strobe › Mapping choice']);
    expect(logEntries().some((e) => e.src === 'keyframes' && e.msg.startsWith('CREATE LANES: 2 lanes made'))).toBe(true);
    expect(logEntries().some((e) => e.src === 'mcp' && e.msg.includes('lightact_create_lanes'))).toBe(true);
    // made again: already driven, said
    expect((await call('lightact_create_lanes', { create: [{ id: 5340 }] })).value.problems[0]).toContain('drives it already');
  });

  it('lightact_create_lanes { links, unlink }: an existing lane bound to a param, then unbound', async () => {
    await call('lightact_inspect', { project: LA });
    const r = await call('lightact_create_lanes', { links: [{ lane: 'fade', layer: 'NATIVE_OUTPUT1', param: 'Render › Opacity' }] });
    expect(r.value.linked).toEqual(['fade → NATIVE_OUTPUT1 › Opacity']);
    expect(useLightAct.getState().preset!.rows.map((x) => [x.sourceTrackId, x.variableId])).toEqual([['own', 401]]);
    const u = await call('lightact_create_lanes', { unlink: ['fade'] });
    expect(u.value.unlinked).toEqual(['fade (Opacity)']);
    expect(useLightAct.getState().preset!.rows).toEqual([]);
    expect((await call('lightact_create_lanes', { links: [{ lane: 'fade', id: 401, choices: ['x'] }] })).value.problems[0]).toContain('is a value, not a CHOICE');
  });

  it('lightact_export refuses what cannot go out yet, and names why', async () => {
    await call('lightact_inspect', { project: LA });
    const one = await call('lightact_export');
    expect(one.isError).toBe(true);
    expect(one.value).toContain('cannot go out yet');
    expect((await call('lightact_export', { what: 'all' })).value).toContain('no song is ready for EXPORT ALL');
    expect((await call('lightact_export', { what: 'everything' })).value).toContain('song, all or package');
  });

  it('lightact_export waits while SEND TO OPEN LIGHTACT runs: it would write from the copy that goes again', async () => {
    await call('lightact_inspect', { project: LA });
    useLightAct.setState({ send: { step: 'opening', said: null } });
    try { for (const what of ['song', 'all', 'package']) expect((await call('lightact_export', { what })).value).toContain('SEND TO OPEN LIGHTACT'); }
    finally { useLightAct.setState({ send: { step: null, said: null } }); }
  });

  it('lightact_options { hold }: a layer longer than the song no longer stops the export [0.72.1]', async () => {
    const id = E.songId!, d = songDataFor(id);
    d.analysis = { ...d.analysis, dur: 12, totalBeats: 24 } as unknown as Analysis;          // the layer is 20 s
    useApp.setState((s) => ({ songs: s.songs.map((x) => ({ ...x, dur: 12 })) }));
    setActiveSong(id);
    await call('lightact_inspect', { project: LA });
    await call('lightact_create_lanes', { links: [{ lane: 'fade', layer: 'NATIVE_OUTPUT1', param: 'Opacity' }] });
    const off = await call('lightact_options', { hold: false });
    expect(off.value).toMatchObject({ hold: false, ready: false });
    expect(off.value.inTheWay[0]).toContain('Hold the last value to the layer end');
    expect((await call('lightact_status')).value.hold).toBe(false);
    const on = await call('lightact_options', { hold: true });
    expect(on).toEqual({ isError: false, value: { songs: ['pixelmap'], hold: true, ready: true, inTheWay: [], exportAll: ['pixelmap'] } });
    expect((await call('lightact_status')).value.hold).toBe(true);
    expect(songDataFor(E.songId!).lightactPresets!.at(-1)!.holdToLayerEnd).toBe(true);        // kept with the song, as the panel's tick is
    expect(d.kfTracks[0].keys).toEqual([[0, 0, 'smooth'], [16, 1, 'smooth']]);
  });

  it('lightact_options says what it cannot do', async () => {
    expect((await call('lightact_status')).value.hold).toBeNull();
    expect((await call('lightact_options', { hold: true })).value).toContain('lightact_inspect { project }');
    await call('lightact_inspect', { project: LA });
    expect((await call('lightact_options', {})).value).toContain('hold: true or false');
    expect((await call('lightact_options', { hold: 'on' })).value).toContain('hold: true or false');
    useLightAct.setState({ send: { step: 'opening', said: null } });
    try { expect((await call('lightact_options', { hold: true })).value).toContain('SEND TO OPEN LIGHTACT'); }
    finally { useLightAct.setState({ send: { step: null, said: null } }); }
  });

  it('FOLLOW THE MODEL opens LIGHTACT BRIDGE on a write', async () => {
    resetFollowReads();
    usePrefs.setState({ mcpFollow: true });
    expect(isOpen('lightact')).toBe(false);
    await call('lightact_inspect', { project: LA });
    await call('lightact_create_lanes', { create: [{ id: 5294 }] });
    await new Promise((r) => setTimeout(r, 30));
    expect(isOpen('lightact')).toBe(true);
    usePrefs.setState({ mcpFollow: false });
  });
});
