/** MATCH TIMECODE: the set list's TC offsets beside the Start TCs of the project LightAct has open, and either one taken over by the other. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LaCatalog, LaCue } from './lightactTypes';
import type { HelperRunner, HelperRunOptions } from './lightactJob';

const SHOW = 'C:\\Shows\\Northline.la';
const OUT = 'C:/Shows/Northline__curves_20261230T192519045Z_d71407a4.la';

const asked: Record<string, string>[] = [];
let ends: Record<string, { state: string; why?: string; detail?: string }> = {};
let running: { n: number; do: string } | null = null;
let link = { revision: 1, project: { path: SHOW, name: 'Northline' } as { path: string; name: string } | null };
vi.mock('@/bridge/juce', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/bridge/juce')>(),
  isNative: () => true,
  invoke: async (name: string, args: unknown[] = []) => {
    if (name === 'lightactApiTransfer') {
      const request = args[0] as Record<string, string>;
      asked.push(request);
      running = { n: asked.length, do: request.do };
      if (request.do === 'save' && !ends.save) await files.writeText(request.to, 'the copy');
      if (request.do === 'open' && !ends.open) link = { revision: link.revision + 1, project: { path: OUT, name: 'Northline' } };
      return { ok: true, n: running.n };
    }
    if (name === 'lightactApiStatus') return { state: 'connected', ...link, transfer: running ? { ...running, why: '', detail: '', ...(ends[running.do] ?? { state: 'done' }) } : undefined };
    return {};
  },
}));
const logged: string[] = [];
vi.mock('@/log/log', async (importOriginal) => ({ ...await importOriginal<typeof import('@/log/log')>(), log: (level: string, _s: string, msg: string) => { logged.push(`${level} ${msg}`); } }));

const { setFileStore } = await import('@/persist/fs');
const { MemoryFileStore } = await import('@/persist/fsMemory');
const { useApp } = await import('@/store/app');
const { useTransport } = await import('./clock');
const { defaultSettings, useSettings } = await import('@/settings/settings');
const { setLightActRunner, useLightAct, readProject } = await import('./lightactStore');
const { startLightactApi, stopLightactApi, useLightactApi, holdLightactApi } = await import('./lightactApiStore');
const { sendBlocked } = await import('./lightactSend');
const { checkLightActProject } = await import('./lightactStore');
const { matchOf } = await import('./lightactApiStore');
const { allSongData, songDataFor } = await import('./state');
const { lightactToSetList, readIsCurrent, readTimecodes, setListToLightact, tcLabelOf, timecodeBlocked, timecodeRows, toLightact, toSetList, useLightactTimecode } = await import('./lightactTimecode');

let files = new MemoryFileStore();
const cue = (id: number, seconds: number, tc: number | null): LaCue => ({ id, osc_id: id + 1, name: `s${id}`, seconds, length: 10, numbers: null, ours: false, tc_mode: tc === null ? 0 : 1, tc_seconds: tc ?? 0 });
/** each timeline's sections in what LightAct has open: its Start TC is on the first */
let cues: Record<number, LaCue[]> = {};
const NAMES: Record<number, string> = { 10: 'Glass Harbor', 20: 'Night Signal', 30: 'Paper Moons', 40: 'Low Tide', 50: 'Low Tide' };
const catalogOf = (path: string): LaCatalog => ({
  schema: 'lightact.curve-targets.v1', project_path: path, project_sha256: '1'.repeat(64), lightact_version: '4.18.0-0-g6cea7f2ce', writer_version: '4.18.0-0-g6cea7f2ce', notes: [],
  groups: [{ id: 1, name: 'Show', timelines: Object.entries(NAMES).map(([id, name]) => ({ id: Number(id), name, tracks: [] })) }],
  timelines: Object.entries(NAMES).map(([id, name]) => ({ group_id: 1, group: 'Show', timeline_id: Number(id), name, length_seconds: 200, cues: cues[Number(id)] ?? [cue(Number(id) + 1, 0, null)] })),
  timeline_format: { measured: true, evidence: null, builds: [], writable: true, time_tolerance: { relative: 2 ** -24, absolute: 1e-8 }, note: null },
} as unknown as LaCatalog);
const requests: { command: string; project: string; bundle?: { timelines: Record<string, unknown>[]; timeline_order: unknown[] } }[] = [];
let fails = '';
let meanwhile: Record<string, () => void> = {};
const helper: HelperRunner = {
  available: async () => ({ ok: true }),
  readText: async () => '',
  run: async <T,>(request: Record<string, unknown>, o: HelperRunOptions = {}) => {
    const command = String(request.command), bundle = o.files?.['package.json'] ? JSON.parse(o.files['package.json']) : undefined;
    requests.push({ command, project: String(request.project), ...(bundle && { bundle }) });
    meanwhile[command]?.();
    if (command === fails) throw Object.assign(new Error('The disk is full.'), { code: 'INTERNAL' });
    if (command === 'catalog') return catalogOf(String(request.project)) as T;
    if (command === 'open-layer') return { path: 'C:/Temp/job/open.lay' } as T;
    if (command === 'export') {
      await files.writeText(OUT, 'the new project');
      return { job_id: 'j', source_path: request.project, output_path: OUT, backup_path: 'b', timelines: bundle.timelines.map((t: Record<string, unknown>) => ({ kind: 'timeline', action: 'retime', song: t.song, song_id: t.song_id, group_id: 1, timeline_id: t.timeline_id, name: t.timeline_name, tc_start_seconds: t.tc_start_seconds, tc_from_seconds: t.tc_from_seconds, moved: [] })) } as T;
    }
    return { reports: [] } as T;
  },
};
const app = () => useSettings.getState().set.transportApps.find((a) => a.id === 'tapp_lightact')!;
const songs = () => useApp.getState().songs;
const said = () => useLightactTimecode.getState().said;
const rows = () => timecodeRows(useLightactTimecode.getState().read, songs(), useSettings.getState().set.fps);
const short = () => rows().map((r) => `${r.song} | ${r.setList || '-'} | ${r.lightact || '-'} | ${r.state}`);
const copies = async () => (await files.list('C:/Shows')).map((e) => e.name).filter((n) => n.includes('__curves_') && !OUT.endsWith(n));
let leave = () => {};

beforeEach(async () => {
  asked.length = 0; requests.length = 0; logged.length = 0; ends = {}; running = null; fails = ''; meanwhile = {};
  cues = { 10: [cue(11, 0, 3600)], 20: [cue(21, 0, 7200.4), cue(22, 60, null)], 30: [cue(31, 0, null)], 40: [cue(41, 0, 9000)] };
  files = new MemoryFileStore(); setFileStore(files); await files.writeText('C:/Shows/Northline.la', 'the show');
  setLightActRunner(helper);
  useLightAct.setState({ catalog: null, exportOpen: false, saved: null, job: null, send: { step: null, said: null } });
  allSongData().clear();
  useTransport.setState({ playing: false });
  useSettings.setState({ set: { ...defaultSettings(), fps: '30' } });
  useSettings.getState().updateTransportApp('tapp_lightact', { on: true, host: '127.0.0.1' });
  useApp.setState({ activeSong: 0, songs: [
    { id: 'a', name: 'Glass Harbor', tcOffset: '01:00:00:00' }, { id: 'b', name: 'Night Signal', tcOffset: '02:30:00:00' }, { id: 'c', name: 'Paper Moons', tcOffset: '03:00:00:00' },
    { id: 'd', name: 'Low Tide', tcOffset: '04:00:00:00' }, { id: 'e', name: 'Mara Vell' }, { id: 'f', name: 'Changeover', filler: { loopBars: 4 } }] as never });
  link = { revision: link.revision + 1, project: { path: SHOW, name: 'Northline' } };
  useLightactTimecode.setState({ step: null, said: null, read: null });
  startLightactApi(); leave = holdLightactApi();
  useLightactApi.setState({ state: 'connected', reason: '', detail: '', stalled: false, ...link, timelines: Object.entries(NAMES).map(([id, name]) => ({ id: Number(id), name, duration: 200 })), sections: [] });
});
afterEach(() => { leave(); stopLightactApi(); setLightActRunner(null); setFileStore(null); useApp.setState({ songs: [] }); });

describe('seconds as a TC offset', () => {
  it('counts frames as the set list does, and reads back to the same frame', () => {
    expect(tcLabelOf(3600, '30')).toBe('01:00:00:00');
    expect(tcLabelOf(7200.4, '30')).toBe('02:00:00:12');
    expect(tcLabelOf(7200.4, '25')).toBe('02:00:00:10');
    expect(tcLabelOf(3600.9999, '30')).toBe('01:00:01:00');
    expect(tcLabelOf(3600, '29.97 DF')).toBe('01:00:00;00');
    expect(tcLabelOf(3660, '29.97 DF')).toBe('01:01:00;02');          // a label drop-frame does not skip
    expect(tcLabelOf(90000, '30')).toBe('');                          // no time of day
  });
});

describe('MATCH TIMECODE', () => {
  it('reads what LightAct has open from a copy, and leaves nothing behind', async () => {
    await readTimecodes(app());
    expect(asked.map((x) => x.do)).toEqual(['save']);
    expect(asked[0].project).toBe(SHOW);
    expect(requests.map((r) => r.command)).toEqual(['catalog']);
    expect(await copies()).toEqual([]);
    expect(short()).toEqual([
      'Glass Harbor | 01:00:00:00 | 01:00:00:00 | same', 'Night Signal | 02:30:00:00 | 02:00:00:12 | differs', 'Paper Moons | 03:00:00:00 | - | differs',
      'Low Tide | 04:00:00:00 | - | out', 'Mara Vell | - | - | out',
    ]);
    expect(rows()[3].why).toMatch(/timeline/);
    expect(toLightact(rows()).map((r) => r.song)).toEqual(['Night Signal', 'Paper Moons']);
    expect(toSetList(rows()).map((r) => r.song)).toEqual(['Night Signal']);       // LightAct has none for the other: nothing is emptied
    expect(useLightactTimecode.getState().step).toBeNull();
  });
  it('follows the set list as it is typed, and is nothing for another project', async () => {
    await readTimecodes(app());
    useApp.getState().setSongTcOffset(1, '02:00:00:12');
    expect(rows()[1].state).toBe('same');
    expect(timecodeRows(null, songs(), '30')).toEqual([]);
  });
  it('a pick on the row settles which timeline is the song\'s', async () => {
    useSettings.getState().updateTransportApp('tapp_lightact', { songTimelines: { d: { 'c:/shows/northline.la': { id: 40, name: 'Low Tide' } } } });
    await readTimecodes(app());
    expect(short()[3]).toBe('Low Tide | 04:00:00:00 | 02:30:00:00 | differs');
  });
  it('a TC offset of zero is no timecode to LightAct: never written there, and taken over from it', async () => {
    useApp.getState().setSongTcOffset(1, '00:00:00:00'); useApp.getState().setSongTcOffset(2, '00:00:00:00');
    await readTimecodes(app());
    expect(short().slice(1, 3)).toEqual(['Night Signal | 00:00:00:00 | 02:00:00:12 | differs', 'Paper Moons | 00:00:00:00 | - | out']);
    expect(toLightact(rows())).toEqual([]);
    expect(toSetList(rows()).map((r) => r.song)).toEqual(['Night Signal']);
  });
  it('a Start TC on a later section only: said, and nothing is written there', async () => {
    cues[20] = [cue(21, 0, null), cue(22, 60, 7200)];
    await readTimecodes(app());
    expect(rows()[1]).toMatchObject({ state: 'out', lightact: '' });
    expect(rows()[1].why).toMatch(/later section/);
  });

  it('SET LIST → LIGHTACT: a fresh copy, only the Start TCs that differ, no new order, and LightAct opens it', async () => {
    await readTimecodes(app());
    asked.length = 0; requests.length = 0;
    await setListToLightact(app());
    expect(asked.map((x) => x.do)).toEqual(['save', 'open']);
    expect(asked[1]).toMatchObject({ project: SHOW, to: OUT, saved: asked[0].to });
    const bundle = requests.find((r) => r.command === 'export')!.bundle!;
    expect(bundle.timelines.map((t) => [t.song, t.timeline_id, t.tc_from_seconds, t.tc_start_seconds])).toEqual([['Night Signal', 20, 7200.4, 9000], ['Paper Moons', 30, null, 10800]]);
    expect(bundle.timeline_order).toEqual([]);
    expect(said()).toMatchObject({ ok: true });
    expect(said()!.text).toContain('2 Start TCs');
    expect(short().slice(0, 3)).toEqual(['Glass Harbor | 01:00:00:00 | 01:00:00:00 | same', 'Night Signal | 02:30:00:00 | 02:30:00:00 | same', 'Paper Moons | 03:00:00:00 | 03:00:00:00 | same']);
    expect(await copies()).toEqual([]);
    expect(logged.some((l) => /Night Signal.*02:00:00:12.*02:30:00:00/.test(l))).toBe(true);
    expect(useLightactApi.getState().project!.path).toBe(OUT);
  });
  it('when they match already, LightAct does not open anything', async () => {
    useApp.setState({ songs: songs().slice(0, 1) });
    await setListToLightact(app());
    expect(asked.map((x) => x.do)).toEqual(['save']);
    expect(said()).toMatchObject({ ok: true });
    expect(await copies()).toEqual([]);
  });
  it('the LIGHTACT BRIDGE that reads this show goes on with the new project; one that reads another is left alone', async () => {
    await readProject('C:/Shows/Northline.la');
    await setListToLightact(app());
    expect(useLightAct.getState().catalog!.project_path).toBe(OUT);
    link = { revision: link.revision + 1, project: { path: SHOW, name: 'Northline' } };
    useLightactApi.setState(link);
    await readProject('C:/Other/Paper.la');
    await setListToLightact(app());
    expect(useLightAct.getState().catalog!.project_path).toBe('C:/Other/Paper.la');
  });
  it('a timeline that is the song\'s by the bindings of the BRIDGE stays the song\'s in the new project, also with the BRIDGE closed', async () => {
    songDataFor('d').lightactPresets = [{ id: 'lp1', projectPath: 'c:/shows/Northline.la', destination: { groupId: 1, timelineId: 40, trackId: 0, layerId: 0 }, rows: [], excludedTrackIds: [], updatedAt: '' }] as never;
    await setListToLightact(app());
    expect(said()).toMatchObject({ ok: true });
    useLightactApi.setState({ timelines: Object.entries(NAMES).map(([id, name]) => ({ id: Number(id), name, duration: 200 })) });
    expect(useLightactApi.getState().project!.path).toBe(OUT);
    expect(matchOf(app(), 'd')).toMatchObject({ how: 'binding', timeline: { id: 40 } });
    expect(songDataFor('d').lightactPresets).toHaveLength(2);
    expect(songDataFor('a').lightactPresets ?? []).toHaveLength(0);
  });
  it('a song that comes into the set list while LightAct is read is not matched by a guess, and not written', async () => {
    meanwhile = { catalog: () => { if (!songs().some((s) => s.id === 'n')) useApp.setState({ songs: [...songs(), { id: 'n', name: 'Paper Moons', tcOffset: '05:00:00:00' }] as never }); } };
    await setListToLightact(app());
    const written = requests.filter((r) => r.command === 'export').at(-1)!.bundle!.timelines;
    expect(written.map((t) => t.song_id)).not.toContain('n');
    expect(rows().find((r) => r.songId === 'n')).toMatchObject({ state: 'out', why: 'was not in the set list when LightAct was read' });
  });
  it('one at a time with SEND TO OPEN LIGHTACT and the BRIDGE\'s own jobs, and its copy is no newer show to the BRIDGE', async () => {
    await readProject('C:/Shows/Northline.la');
    useLightAct.setState({ exportOpen: true });
    const seen: string[] = [], looks: string[] = [];
    meanwhile = { catalog: () => { seen.push(sendBlocked()); void checkLightActProject().then((r) => looks.push(r)); } };
    await readTimecodes(app());
    expect(seen).toEqual([expect.stringMatching(/TIMECODE/)]);
    expect(looks).toEqual(['none']);
    expect(useLightAct.getState().saved).toBeNull();
    expect(sendBlocked()).not.toMatch(/TIMECODE/);
    meanwhile = {}; asked.length = 0;
    useLightAct.setState({ job: { state: 'writing_copy', progress: 0.5, message: '' } });
    expect(timecodeBlocked()).toMatch(/LIGHTACT BRIDGE/);
    await setListToLightact(app());
    expect(asked).toEqual([]);
    expect(useLightAct.getState().job).not.toBeNull();
    useLightAct.setState({ job: null });
    expect(timecodeBlocked()).toBe('');
  });
  it('an export the BRIDGE starts meanwhile keeps its place: the BRIDGE is not sent to the new project under it', async () => {
    await readProject('C:/Shows/Northline.la');
    meanwhile = { 'open-layer': () => useLightAct.setState({ job: { state: 'evaluating', progress: 0, message: '' } }) };
    await setListToLightact(app());
    expect(said()).toMatchObject({ ok: true });
    expect(useLightAct.getState().job).toMatchObject({ state: 'evaluating' });
    expect(useLightAct.getState().catalog!.project_path).toBe('C:/Shows/Northline.la');
  });
  it('LightAct on a mapped drive: the list is still there after it', async () => {
    link = { revision: link.revision + 1, project: { path: 'S:\\Northline.la', name: 'Northline' } };
    useLightactApi.setState(link);
    await setListToLightact(app());
    expect(readIsCurrent(useLightactTimecode.getState().read, `S:/${OUT.split('/').at(-1)}`)).toBe(true);
  });
  it('what goes wrong is said, nothing after it is done, and the copy goes', async () => {
    ends = { save: { state: 'failed', why: 'playing', detail: 'Glass Harbor' } };
    await readTimecodes(app());
    expect(said()).toEqual({ ok: false, text: '"Glass Harbor" plays in LightAct. Stop it there, then try again.' });
    ends = {}; fails = 'export';
    await setListToLightact(app());
    expect(said()).toEqual({ ok: false, text: 'The disk is full.' });
    expect(asked.map((x) => x.do)).toEqual(['save', 'save']);
    expect(await copies()).toEqual([]);
    fails = ''; ends = { open: { state: 'failed', why: 'changed' } };
    await setListToLightact(app());
    expect(said()!.text).toMatch(/changed in LightAct/);
    expect(useLightactTimecode.getState().step).toBeNull();
  });
  it('another show opened in StruKture meanwhile: LightAct is told nothing more', async () => {
    meanwhile = { export: () => useApp.setState({ songs: [{ id: 'z', name: 'Other' }] as never }) };
    await setListToLightact(app());
    expect(asked.map((x) => x.do)).toEqual(['save']);
    expect(said()!.ok).toBe(false);
  });

  it('LIGHTACT → SET LIST: the TC offsets that differ, the old ones in the LOG; LightAct hears nothing', async () => {
    await readTimecodes(app());
    asked.length = 0;
    lightactToSetList();
    expect(songs().map((s) => s.tcOffset ?? '')).toEqual(['01:00:00:00', '02:00:00:12', '03:00:00:00', '04:00:00:00', '', '']);
    expect(asked).toEqual([]);
    expect(logged.some((l) => /Night Signal.*02:30:00:00.*02:00:00:12/.test(l))).toBe(true);
    expect(said()).toMatchObject({ ok: true });
  });

  it('LIGHTACT → SET LIST: not from a project that is not open any more', async () => {
    await readTimecodes(app());
    useLightactApi.setState({ project: { path: 'C:/Shows/Other.la', name: 'Other' } });
    const was = songs().map((s) => s.tcOffset);
    lightactToSetList();
    expect(songs().map((s) => s.tcOffset)).toEqual(was);
    expect(said()).toEqual({ ok: false, text: expect.stringMatching(/another project/) });
  });
  it('drop-frame: a whole minute has the label ;02, and that is the same time', () => {
    const read = { project: SHOW, songs: { a: { timeline: 'Glass Harbor', seconds: 3900, why: '' } } };
    for (const tcOffset of ['01:05:00;02', '01:05:00:02']) expect(timecodeRows(read, [{ id: 'a', name: 'Glass Harbor', tcOffset }] as never, '29.97 DF')[0]).toMatchObject({ lightact: '01:05:00;02', state: 'same' });
  });
  it('not while StruKture plays, nor with no project open: it says why and asks LightAct nothing', async () => {
    useTransport.setState({ playing: true });
    expect(timecodeBlocked()).toMatch(/Stop StruKture first/);
    await readTimecodes(app()); await setListToLightact(app());
    expect(asked).toEqual([]);
    expect(said()!.ok).toBe(false);
    useTransport.setState({ playing: false });
    useLightactApi.setState({ project: null });
    expect(timecodeBlocked()).toMatch(/no project open/);
    useLightactApi.setState({ project: { path: SHOW, name: 'Northline' } });
    expect(timecodeBlocked()).toBe('');
  });
});
