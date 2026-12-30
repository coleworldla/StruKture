/** SEND TO OPEN LIGHTACT: a copy of what LightAct has open, the export of every song into it, and LightAct opening the result. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LaBindingReport, LaCatalog } from './lightactTypes';
import type { HelperRunner, HelperRunOptions } from './lightactJob';

const SHOW = 'C:/Shows/Northline.la';
const OUT = 'C:/Shows/Northline__curves_20261229T192519045Z_d71407a4.la';

/** the native link's side: what was asked of it, and how each transfer ends */
const asked: Record<string, unknown>[] = [];
let ends: Record<string, { state: string; why?: string; detail?: string }> = {};
let refuses: Record<string, unknown> | null = null;
let running: { n: number; do: string } | null = null;
/** what LightAct has open, as the link reads it; it sees a new project only after `late` more looks */
let link = { revision: 1, project: null as { path: string; name: string; file?: string } | null };
let late = 0;
vi.mock('@/bridge/juce', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/bridge/juce')>(),
  isNative: () => true,
  invoke: async (name: string, args: unknown[] = []) => {
    if (name === 'lightactApiTransfer') {
      const request = args[0] as Record<string, string>;
      asked.push(request);
      if (refuses) return refuses;
      running = { n: asked.length, do: request.do };
      if (request.do === 'save' && (ends.save?.state ?? 'done') === 'done') await files.writeText(request.to, 'the copy');
      return { ok: true, n: running.n };
    }
    if (name === 'lightactApiStatus' && running?.do === 'open' && (ends.open?.state ?? 'done') === 'done' && link.project?.path !== OUT && late-- <= 0) link = { revision: link.revision + 1, project: { path: OUT, name: 'Northline' } };
    if (name === 'lightactApiStatus') return { state: 'connected', ...link, transfer: running ? { ...running, why: '', detail: '', ...(ends[running.do] ?? { state: 'done' }) } : undefined };
    return {};
  },
}));

const exported: string[] = [];
let exportEnds: 'complete' | 'failed' | 'cancelled' = 'complete';
vi.mock('./lightactStore', async (importOriginal) => {
  const real = await importOriginal<typeof import('./lightactStore')>();
  return {
    ...real,
    // the bake and the helper's transaction have their own tests: here it is which project they are run on
    runExportAll: async () => {
      const s = real.useLightAct.getState();
      exported.push(`${s.catalog!.project_path} ← ${real.batchSongs().map((x) => x.id === 'x' ? '' : useApp.getState().songs.find((y) => y.id === x.id)!.name).join(', ')}`);
      if (exportEnds === 'complete') await files.writeText(OUT, 'the export');
      real.useLightAct.setState({ batch: { state: exportEnds, jobId: 'j', songs: real.batchSongs().map((x) => ({ songId: x.id })), nativeKeys: 24, bakeMs: 1, auditPassed: true, milestones: { opened: false },
        artifacts: exportEnds === 'complete' ? { outputPath: OUT, backupPath: 'b', provenancePath: 'p' } : null, ...(exportEnds === 'complete' ? {} : { error: { code: 'INTERNAL', message: 'The disk is full.' } }) } as never });
    },
  };
});
const logged: string[] = [];
vi.mock('@/log/log', async (importOriginal) => ({ ...await importOriginal<typeof import('@/log/log')>(), log: (level: string, _s: string, msg: string) => { logged.push(`${level} ${msg}`); } }));

const { setFileStore } = await import('@/persist/fs');
const { MemoryFileStore } = await import('@/persist/fsMemory');
const { useApp } = await import('@/store/app');
const { E, songDataFor, setActiveSong } = await import('./state');
const { useTransport } = await import('./clock');
const { batchSongs, bindRow, checkLightActProject, chooseDestination, closeLightActExport, readProject, selectSong, setLightActRunner, setSongSkipped, useLightAct } = await import('./lightactStore');
const { holdLightactApi, startLightactApi, stopLightactApi, useLightactApi } = await import('./lightactApiStore');
const { openAlready, sendBlocked, sendToLightAct } = await import('./lightactSend');
const { handleMcpRequest } = await import('./mcp');
const { useLightActTimelines } = await import('./lightactTimelinesStore');
const { resetBackupGateForTest, setPageHolds } = await import('./backupGate');
const { installBackupHost, uninstallBackupHost } = await import('@/test/backupTestKit');

let files = new MemoryFileStore();
/** the timelines a project has when it is read, by its path; the show's when it is not listed */
let without: Record<string, string> = {};
const read: string[] = [];
const requests: Record<string, unknown>[] = [];
/** what happens in StruKture or LightAct when that command reaches the helper */
let meanwhile: Record<string, (project: string) => void> = {};
/** the timelines whose Opacity has another name in the project LightAct has open */
let renamed: string[] = [];
/** LightAct has another build open than the export knows */
let newer = false;
const catalogOf = (path: string): LaCatalog => ({
  schema: 'lightact.curve-targets.v1', project_path: path.replace(/^Z:\//, 'C:/Shows/'), project_sha256: '1'.repeat(64), lightact_version: newer && path !== SHOW ? '9.9.9' : '4.18.0-0-g6cea7f2ce', writer_version: '4.18.0-0-g6cea7f2ce', notes: [],
  groups: [{ id: 1, name: 'Show', timelines: [['Glass Harbor', 10], ['Night Signal', 20]].filter(([name]) => name !== without[path]).map(([name, id]) => ({
    id, name, tracks: [{ id: Number(id) + 1, name: 'Track 1', index: 0, layers: [{ id: Number(id) * 10, name: 'Clip', start_seconds: 0, duration_seconds: 8, runtime_duration_seconds: 8,
      variables: [{ id: Number(id) * 100 + (path !== SHOW && renamed.includes(String(name)) ? 5 : 0), name: path !== SHOW && renamed.includes(String(name)) ? 'Fader' : 'Opacity', variable_group_id: 1, variable_group_name: 'Render', native_type: 1, curves: [{ id: Number(id) * 100 + 1, index: 0, native_type: 1 }], import_supported: true, unsupported_reason: null, current_value: 1 },
        { id: Number(id) * 100 + 10, name: 'Scale X', variable_group_id: 1, variable_group_name: 'Render', native_type: 1, curves: [{ id: Number(id) * 100 + 11, index: 0, native_type: 1 }], import_supported: true, unsupported_reason: null, current_value: 1 }] }] }],
  })) }],
} as unknown as LaCatalog);
const helper: HelperRunner = {
  available: async () => ({ ok: true }),
  readText: async () => '',
  run: async <T,>(request: Record<string, unknown>, o: HelperRunOptions = {}) => {
    requests.push({ ...request, files: Object.keys(o.files ?? {}) });
    meanwhile[String(request.command)]?.(String(request.project));
    if (request.command === 'catalog') { read.push(String(request.project)); return catalogOf(String(request.project)) as T; }
    if (request.command === 'open-layer') return { path: 'C:/Temp/job/open.lay' } as T;
    return { reports: (request.layer_ids as number[]).map((id) => ({ schema: 'strukture.lightact-bindings.v1', project_sha256: '1'.repeat(64), layer_id: id, warnings: [], notch_nodes: [], variables: [] }) as unknown as LaBindingReport) } as T;
  },
};

const open = (path: string | null) => {
  link = { revision: link.revision + 1, project: path === null ? null : { path, name: 'Northline' } };
  useLightactApi.setState({ state: 'connected', reason: '', detail: '', stalled: false, ...link, timelines: [{ id: 10, name: 'Glass Harbor', duration: 8 }], sections: [] });
};
let leave = () => {};
const said = () => useLightAct.getState().send.said;
const copyOf = () => String(asked.find((x) => x.do === 'save')!.to);
const presetsOf = (name: string) => (songDataFor(useApp.getState().songs.find((s) => s.name === name)!.id).lightactPresets ?? []).map((p) => p.projectPath);

beforeEach(async () => {
  asked.length = 0; read.length = 0; requests.length = 0; exported.length = 0; logged.length = 0;
  ends = {}; refuses = null; running = null; late = 0; without = {}; exportEnds = 'complete'; meanwhile = {}; renamed = [];
  files = new MemoryFileStore();
  setFileStore(files);
  await files.writeText(SHOW, 'the show');
  setLightActRunner(helper);
  closeLightActExport();
  useLightAct.setState({ skipped: [], batch: null, send: { step: null, said: null } });
  useTransport.setState({ playing: false });
  useApp.setState({ songs: [], activeSong: 0 });
  for (const name of ['Glass Harbor', 'Night Signal']) {
    const i = useApp.getState().addSong({ name, dur: 8, bpm: 120, nEv: 0, source: '' });
    const d = songDataFor(useApp.getState().songs[i].id);
    d.analysis = { dur: 8, beatDur: 0.5, bpm: 120 } as never;
    d.kfTracks = [{ id: `lane_${name}`, name: 'fade', addr: '', color: '#fff', smooth: true, keys: [[0, 0.2], [8, 0.8]] }] as never;
    d.lightactPresets = [];
  }
  const [a, b] = useApp.getState().songs;
  setActiveSong(a.id);
  await readProject(SHOW);
  await chooseDestination({ groupId: 1, timelineId: 10, trackId: 11, layerId: 100 });
  bindRow('lane_Glass Harbor', 1000);
  await selectSong(b.id);
  await chooseDestination({ groupId: 1, timelineId: 20, trackId: 21, layerId: 200 });
  bindRow('lane_Night Signal', 2000);
  await selectSong(a.id);
  startLightactApi();
  leave = holdLightactApi();                       // the open panel
  open('C:\\Shows\\Northline.la');
  asked.length = 0; read.length = 0; requests.length = 0;
});
afterEach(() => { leave(); stopLightactApi(); setLightActRunner(null); setFileStore(null); });

describe('SEND TO OPEN LIGHTACT', () => {
  it('starts from two songs that are ready', () => {
    expect(batchSongs()).toHaveLength(2);
    expect(sendBlocked()).toBe('');
  });

  it('LightAct saves a copy, every song goes into it, and LightAct opens the result', async () => {
    await sendToLightAct();
    expect(asked.map((x) => x.do)).toEqual(['save', 'open']);
    expect(asked[0].project).toBe('C:\\Shows\\Northline.la');
    expect(copyOf()).toMatch(/^C:\/Shows\/Northline__curves_\d{8}T\d{9}Z_[0-9a-f]{8}\.la$/);
    expect(exported).toEqual([`${copyOf()} ← Glass Harbor, Night Signal`]);
    expect(requests.find((r) => r.command === 'open-layer')).toMatchObject({ project: OUT, out: { $file: 'open.lay' }, files: ['open.lay'] });
    expect(asked[1]).toEqual({ do: 'open', project: 'C:\\Shows\\Northline.la', to: OUT, layer: 'C:/Temp/job/open.lay', saved: copyOf() });
    expect(said()).toMatchObject({ ok: true });
    expect(said()!.text).toContain('2 songs');
    expect(useLightAct.getState().send.step).toBeNull();
  });

  it('the panel goes on with the project LightAct has open now, bindings included; the copy is gone', async () => {
    await sendToLightAct();
    expect(useLightAct.getState().catalog!.project_path).toBe(OUT);
    expect(batchSongs()).toHaveLength(2);
    expect((await files.stat(copyOf())).exists).toBe(false);
    expect((await files.stat(SHOW)).exists).toBe(true);
    for (const name of ['Glass Harbor', 'Night Signal']) expect(presetsOf(name)).toEqual([SHOW, OUT]);
    expect(useLightAct.getState().batch!.milestones.opened).toBe(true);
  });

  it('is over when the link reads the new project: another send right after it goes to that one', async () => {
    late = 3;
    await sendToLightAct();
    expect(useLightactApi.getState().project!.path).toBe(OUT);
    await sendToLightAct();
    expect(asked[2]).toMatchObject({ do: 'save', project: OUT });
  });

  it('LightAct has an export of this show open: that one is taken, not the file the panel reads', async () => {
    const later = 'C:/Shows/Northline__curves_20261228T101010101Z_0a1b2c3d.la';
    open(later);
    expect(sendBlocked()).toBe('');
    await sendToLightAct();
    expect(asked[0]).toMatchObject({ do: 'save', project: later });
    expect(copyOf()).toMatch(/^C:\/Shows\/Northline__curves_\d{8}T\d{9}Z_[0-9a-f]{8}\.la$/);
  });

  it('a song without its tick stays out, as in EXPORT ALL', async () => {
    setSongSkipped(useApp.getState().songs[1].id, true);
    await sendToLightAct();
    expect(exported[0]).toMatch(/← Glass Harbor$/);
  });

  it('a song that was ready and is not in what LightAct has open: nothing is exported, nothing is opened', async () => {
    const real = helper.run;
    helper.run = (async (request: Record<string, unknown>, o?: HelperRunOptions) => { if (request.command === 'catalog' && request.project !== SHOW) without[String(request.project)] = 'Night Signal'; return real(request, o); }) as HelperRunner['run'];
    try { await sendToLightAct(); } finally { helper.run = real; }
    expect(exported).toEqual([]);
    expect(asked.map((x) => x.do)).toEqual(['save']);
    expect(said()).toMatchObject({ ok: false });
    expect(said()!.text).toContain('Night Signal');
    expect(useLightAct.getState().catalog!.project_path).toBe(SHOW);
    expect((await files.stat(copyOf())).exists).toBe(false);
    expect(presetsOf('Glass Harbor')).toEqual([SHOW]);
  });

  it('a control a lane is bound to was renamed in LightAct: the song is not sent with that lane missing', async () => {
    const song = useApp.getState().songs[1];
    songDataFor(song.id).kfTracks.push({ id: 'second', name: 'glow', addr: '', color: '#fff', smooth: true, keys: [[0, 0], [8, 1]] } as never);
    await selectSong(song.id);
    bindRow('second', 2010);
    await selectSong(useApp.getState().songs[0].id);
    renamed = ['Night Signal'];
    await sendToLightAct();
    expect(exported).toEqual([]);
    expect(asked.map((x) => x.do)).toEqual(['save']);
    expect(said()!.text).toMatch(/Night Signal.*fade.*Opacity/);
    expect(said()!.text).toContain('Nothing was sent');
    expect(songDataFor(song.id).lightactPresets!.map((p) => [p.projectPath, p.rows.length])).toEqual([[SHOW, 2]]);
  });

  it('a song that cannot go into what LightAct has open: the reason is the one the panel would give', async () => {
    newer = true;
    try { await sendToLightAct(); } finally { newer = false; }
    expect(exported).toEqual([]);
    expect(said()!.text).toMatch(/9\.9\.9/);
    expect(said()!.text).not.toMatch(/bind it again/);
  });

  it('PLAY pressed during the export: LightAct opens nothing, its picture would stop', async () => {
    meanwhile['open-layer'] = () => { useTransport.setState({ playing: true }); };
    await sendToLightAct();
    expect(asked.map((x) => x.do)).toEqual(['save']);
    expect(said()!.text).toMatch(/StruKture plays/);
    expect(said()!.text).toContain('OPEN COPY IN LIGHTACT');
  });

  it('something changed in LightAct meanwhile: it says so, and to try again', async () => {
    ends = { open: { state: 'failed', why: 'changed' } };
    await sendToLightAct();
    expect(said()!.ok).toBe(false);
    expect(said()!.text).toMatch(/changed in LightAct.*[Tt]ry again/);
    expect(said()!.text).not.toContain('OPEN COPY');
  });

  it('another project is read in the panel meanwhile: nothing is exported into that one', async () => {
    const real = helper.run;
    let once = true;
    helper.run = (async (request: Record<string, unknown>, o?: HelperRunOptions) => {
      const answer = await real(request, o);
      if (request.command === 'catalog' && request.project !== SHOW && once) { once = false; void readProject('C:/Shows/Low Tide.la'); }
      return answer;
    }) as HelperRunner['run'];
    try { await sendToLightAct(); } finally { helper.run = real; }
    expect(exported.filter((x) => x.includes('Low Tide'))).toEqual([]);
    expect(asked.filter((x) => x.do === 'open' && x.to !== OUT)).toEqual([]);
  });

  it('another show is opened in StruKture meanwhile: it ends there, and that show is left alone', async () => {
    meanwhile['open-layer'] = () => { useApp.setState({ songs: [], activeSong: 0 }); useApp.getState().addSong({ name: 'Low Tide', dur: 8, bpm: 120, nEv: 0, source: '' }); };
    await sendToLightAct();
    expect(asked.map((x) => x.do)).toEqual(['save']);
    expect(said()!.text).toMatch(/[Aa]nother show/);
    expect(read).toEqual([copyOf()]);                      // no project was read for the other show
    expect((await files.stat(copyOf())).exists).toBe(true);
    expect(useLightAct.getState().send.step).toBeNull();
  });

  it('the show folder is reached by a mapped drive in LightAct: the same project, and LightAct opens the new one the same way', async () => {
    link = { revision: link.revision + 1, project: { path: 'Z:/Northline.la', name: 'Northline', file: SHOW } };
    useLightactApi.setState({ ...link });
    expect(sendBlocked()).toBe('');
    await sendToLightAct();
    expect(asked[0]).toMatchObject({ do: 'save', project: 'Z:/Northline.la' });
    expect(copyOf()).toMatch(/^Z:\/Northline__curves_/);
    expect(asked[1]).toMatchObject({ do: 'open', project: 'Z:/Northline.la', to: OUT.replace('C:/Shows', 'Z:') });
    expect(requests.find((r) => r.command === 'open-layer')).toMatchObject({ project: OUT.replace('C:/Shows', 'Z:') });
    for (const name of ['Glass Harbor', 'Night Signal']) expect(presetsOf(name)).toEqual([SHOW, OUT]);
  });

  it('LightAct plays, or could not save: nothing is read or exported, and it says why', async () => {
    ends = { save: { state: 'failed', why: 'playing', detail: 'Glass Harbor' } };
    await sendToLightAct();
    expect(asked).toHaveLength(1);
    expect(read).toEqual([]);
    expect(exported).toEqual([]);
    expect(said()!.text).toMatch(/Glass Harbor.*plays/);
  });

  it('the export fails or is cancelled: LightAct opens nothing and the panel is back on its project', async () => {
    for (const how of ['failed', 'cancelled'] as const) {
      asked.length = 0; exportEnds = how;
      await sendToLightAct();
      expect(asked.map((x) => x.do)).toEqual(['save']);
      expect(said()!.ok).toBe(false);
      expect(useLightAct.getState().catalog!.project_path).toBe(SHOW);
      expect((await files.stat(copyOf())).exists).toBe(false);
    }
  });

  it('LightAct does not open it: said once, not sent again, and the new project is there to open by hand', async () => {
    ends = { open: { state: 'failed', why: 'not-opened' } };
    await sendToLightAct();
    expect(asked.map((x) => x.do)).toEqual(['save', 'open']);
    expect(said()!.ok).toBe(false);
    expect(said()!.text).toContain('OPEN COPY IN LIGHTACT');
    expect((await files.stat(OUT)).exists).toBe(true);
    expect(useLightAct.getState().batch!.milestones.opened).toBe(false);
    expect(logged.some((l) => l.startsWith('warn'))).toBe(true);
  });

  it('what LightAct has open already is not offered to be opened once more: that would start a second LightAct', async () => {
    expect(openAlready(OUT)).toBe(false);
    await sendToLightAct();
    expect(openAlready(OUT)).toBe(true);
    expect(openAlready(undefined)).toBe(false);
    useLightactApi.setState({ state: 'down' });
    expect(openAlready(OUT)).toBe(false);
  });

  it('the host refuses at once: that is the answer', async () => {
    refuses = { ok: false, held: 'standby', error: 'STANDBY - SEND TO OPEN LIGHTACT runs on the LIVE computer' };
    await sendToLightAct();
    expect(said()).toMatchObject({ ok: false });
    expect(said()!.text).toContain('STANDBY');
  });

  it('a second click while it runs does nothing', async () => {
    await Promise.all([sendToLightAct(), sendToLightAct()]);
    expect(asked.map((x) => x.do)).toEqual(['save', 'open']);
  });

  it('says what is in the way before anything is sent', async () => {
    const blocked = async (why: RegExp) => { expect(sendBlocked()).toMatch(why); await sendToLightAct(); expect(asked).toEqual([]); };
    open('C:/Shows/Other.la'); await blocked(/another project/);
    open(null); await blocked(/no project/);
    open(''); await blocked(/save/i);
    useLightactApi.setState({ state: 'down', reason: 'closed' }); await blocked(/not open on this computer/);
    open(SHOW);
    useTransport.setState({ playing: true }); await blocked(/stop/i);
    useTransport.setState({ playing: false });
    for (const s of useApp.getState().songs) setSongSkipped(s.id, true);
    await blocked(/no song/i);
  });

  describe('over MCP: lightact_send [0.72.1]', () => {
    const call = async (args: Record<string, unknown> = {}, name = 'lightact_send') => {
      const r = (await handleMcpRequest('tools/call', { name, arguments: args })) as { content: { text: string }[]; isError: boolean };
      return { isError: r.isError, value: r.isError ? r.content[0].text : JSON.parse(r.content[0].text) };
    };

    it('without send it says what it would do, and nothing is asked of LightAct', async () => {
      const r = await call();
      expect(r.isError).toBe(false);
      expect(r.value).toMatchObject({ sent: false, open: 'C:\\Shows\\Northline.la', songs: ['Glass Harbor', 'Night Signal'], leftOut: [], blocked: null });
      expect(r.value.says).toMatch(/copy.*picture stops/);
      expect(asked).toEqual([]);
      expect(exported).toEqual([]);
    });

    it('send: true does what the button does, and answers when LightAct has the new project open', async () => {
      const r = await call({ send: true });
      expect(r.isError).toBe(false);
      expect(asked.map((x) => x.do)).toEqual(['save', 'open']);
      expect(exported).toEqual([`${copyOf()} ← Glass Harbor, Night Signal`]);
      expect(r.value).toMatchObject({ sent: true, open: OUT, songs: ['Glass Harbor', 'Night Signal'], keys: 24, backup: 'b' });
      expect(r.value.says).toBe(said()!.text);
    });

    it('a song nobody opened in the panel yet goes too', async () => {
      closeLightActExport();
      useLightAct.setState({ sessions: {}, songId: null, catalog: null, preset: null, check: null });
      expect((await call()).value.songs).toEqual(['Glass Harbor', 'Night Signal']);
    });

    it('a STANDBY is not even asked what it would do: that readies the songs, and the LIVE computer edits the show', async () => {
      closeLightActExport();
      useLightAct.setState({ sessions: {}, songId: null, catalog: null, preset: null, check: null });
      const before = JSON.stringify(useApp.getState().songs.map((x) => songDataFor(x.id).lightactPresets));
      installBackupHost({ role: 'standby', designation: 'BACKUP' });
      setPageHolds({}, 'standby', 3);
      try {
        expect((await call()).value).toMatch(/STANDBY/);
        expect((await call({ send: true })).value).toMatch(/STANDBY/);
      } finally { uninstallBackupHost(); resetBackupGateForTest(); }
      expect(JSON.stringify(useApp.getState().songs.map((x) => songDataFor(x.id).lightactPresets))).toBe(before);
      expect(read).toEqual([]);
      expect(asked).toEqual([]);
    });

    it('a song that was put right since the panel looked at it counts, before and after the send', async () => {
      const second = useApp.getState().songs[1], d = songDataFor(second.id);
      const long = (dur: number) => { d.analysis = { ...d.analysis, dur } as never; useApp.setState((s) => ({ songs: s.songs.map((x) => (x.id === second.id ? { ...x, dur } : x)) })); };
      long(4);
      useLightAct.setState((s) => ({ sessions: Object.fromEntries(Object.entries(s.sessions).filter(([id]) => id !== second.id)) }));
      expect((await call()).value.leftOut).toHaveLength(1);
      long(8);
      expect((await call()).value).toMatchObject({ songs: ['Glass Harbor', 'Night Signal'], leftOut: [] });
      expect((await call({ send: true })).value).toMatchObject({ songs: ['Glass Harbor', 'Night Signal'], leftOut: [] });
    });

    it('a send that takes longer than a caller can wait: it says so, goes on, and lightact_status has its end', async () => {
      ends = { save: { state: 'working' } };
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      try {
        const answer = call({ send: true });
        await vi.advanceTimersByTimeAsync(241_000);
        const r = await answer;
        expect(r.isError).toBe(false);
        expect(r.value).toMatchObject({ sent: null, started: true, step: 'saving' });
        expect(r.value.says).toMatch(/still runs.*lightact_status/);
        expect((await call({ send: true })).value).toMatch(/runs already/);
        ends = {};
        await vi.advanceTimersByTimeAsync(5000);
        expect((await call({}, 'lightact_status')).value.send).toMatchObject({ step: null, ok: true });
      } finally { vi.useRealTimers(); }
      expect(asked.map((x) => x.do)).toEqual(['save', 'open']);
    });

    it('lightact_status answers while the copy is read, whatever song the panel is on then', async () => {
      const [first, second] = useApp.getState().songs;
      await selectSong(second.id);
      useLightAct.setState({ exportOpen: true, send: { step: 'reading', said: null } });
      const r = await call({}, 'lightact_status');
      expect(r.value.send.step).toBe('reading');
      expect(useLightAct.getState().songId).toBe(second.id);
      expect(E.songId).toBe(first.id);
    });

    it('CREATE TIMELINES writes a project: nothing goes out meanwhile, by the button neither', async () => {
      useLightActTimelines.setState({ job: { state: 'writing_copy', progress: 0.5, message: 'writing' } as never });
      try {
        expect(sendBlocked()).toMatch(/is writing a project/);
        for (const name of ['lightact_send', 'lightact_export']) expect((await call(name === 'lightact_send' ? { send: true } : {}, name)).value).toMatch(/is writing a project/);
      } finally { useLightActTimelines.setState({ job: null }); }
      expect(asked).toEqual([]);
    });

    it('lightact_options: another song is opened while the project is read: neither is changed', async () => {
      const [first, second] = useApp.getState().songs;
      const holds = () => [first, second].map((x) => songDataFor(x.id).lightactPresets!.at(-1)!.holdToLayerEnd);
      const before = holds();
      useLightAct.setState({ catalog: null });
      const real = helper.run;
      helper.run = (async (request: Record<string, unknown>, o?: HelperRunOptions) => { if (request.command === 'catalog') setActiveSong(second.id); return real(request, o); }) as HelperRunner['run'];
      try { expect(await call({ hold: !before[0] }, 'lightact_options')).toEqual({ isError: true, value: expect.stringContaining('another song was opened') }); } finally { helper.run = real; }
      expect(holds()).toEqual(before);
    });

    it('a song that stays behind is named, with the reason', async () => {
      setSongSkipped(useApp.getState().songs[1].id, true);
      expect((await call()).value).toMatchObject({ songs: ['Glass Harbor'], leftOut: [{ song: 'Night Signal', why: 'not ticked in LIGHTACT BRIDGE' }] });
      setSongSkipped(useApp.getState().songs[1].id, false);
      const d = songDataFor(useApp.getState().songs[1].id);
      d.analysis = { ...d.analysis, dur: 4 } as never;
      useApp.setState((s) => ({ songs: s.songs.map((x, i) => (i === 1 ? { ...x, dur: 4 } : x)) }));
      useLightAct.setState((s) => ({ sessions: Object.fromEntries(Object.entries(s.sessions).filter(([id]) => id !== useApp.getState().songs[1].id)) }));
      const r = await call();
      expect(r.value.songs).toEqual(['Glass Harbor']);
      expect(r.value.leftOut).toEqual([{ song: 'Night Signal', why: expect.stringContaining('longer than the song') }]);
    });

    it('lightact_options { hold, songs: "all" }: every ticked song whose layer is longer goes out, the view and the unticked ones stay', async () => {
      const [first, second] = useApp.getState().songs;
      const holds = () => [first, second].map((x) => songDataFor(x.id).lightactPresets!.at(-1)!.holdToLayerEnd);
      const both = async (hold: boolean) => (await call({ hold, songs: 'all' }, 'lightact_options')).value;
      expect((await both(false)).songs).toEqual(['Glass Harbor', 'Night Signal']);
      expect(holds()).toEqual([false, false]);
      for (const x of [first, second]) { const d = songDataFor(x.id); d.analysis = { ...d.analysis, dur: 4 } as never; }
      useApp.setState((s) => ({ songs: s.songs.map((x) => ({ ...x, dur: 4 })) }));
      setActiveSong(first.id);                                      // the open song's length is the engine's
      useLightAct.setState({ sessions: {}, songId: null, preset: null, check: null });
      expect((await call()).value).toMatchObject({ songs: [], leftOut: [{ song: 'Glass Harbor' }, { song: 'Night Signal' }] });
      const r = await both(true);
      expect(r).toMatchObject({ hold: true, ready: true, songs: ['Glass Harbor', 'Night Signal'], exportAll: ['Glass Harbor', 'Night Signal'] });
      expect(holds()).toEqual([true, true]);
      expect(useLightAct.getState().songId).toBe(first.id);
      setSongSkipped(second.id, true);
      expect((await both(false)).songs).toEqual(['Glass Harbor']);
      expect(holds()).toEqual([false, true]);
      expect((await call({ hold: true, songs: 'some' }, 'lightact_options')).value).toContain('songs is active or all');
    });

    it('what is in the way is said both times, and nothing goes out', async () => {
      useTransport.setState({ playing: true });
      expect((await call()).value.blocked).toMatch(/Stop StruKture first/);
      const r = await call({ send: true });
      expect(r).toEqual({ isError: true, value: expect.stringMatching(/^nothing was sent: Stop StruKture first/) });
      expect(asked).toEqual([]);
      expect((await call({ send: 'yes' })).value).toContain('send is true or false');
      expect((await call({ go: true })).value).toBe('unknown argument: go');
    });

    it('it goes wrong on the way: that is an error, in the words the panel has', async () => {
      ends = { open: { state: 'failed', why: 'changed' } };
      const r = await call({ send: true });
      expect(r.isError).toBe(true);
      expect(r.value).toBe(said()!.text);
      expect(asked.map((x) => x.do)).toEqual(['save', 'open']);
    });

    it('while it runs a second one is refused, and lightact_status says how far it is', async () => {
      useLightAct.setState({ exportOpen: true, send: { step: 'exporting', said: null } });
      expect((await call({}, 'lightact_status')).value.send).toEqual({ step: 'exporting', said: null, ok: null });
      expect((await call({ send: true })).value).toMatch(/runs already/);
      expect(asked).toEqual([]);
      useLightAct.setState({ send: { step: null, said: { ok: false, text: 'No.' } } });
      expect((await call({}, 'lightact_status')).value.send).toEqual({ step: null, said: 'No.', ok: false });
    });

    it('an export that runs is waited for', async () => {
      useLightAct.setState({ exportOpen: true, job: { state: 'writing_copy', progress: 0.5, message: 'writing' } as never });
      expect((await call({ send: true })).value).toMatch(/an export is running/);
      expect(asked).toEqual([]);
    });
  });

  it('the copy LightAct saves meanwhile is not announced as a newer save of the show', async () => {
    useLightAct.setState({ exportOpen: true, send: { step: 'saving', said: null } });
    expect(await checkLightActProject()).toBe('none');
  });
});
