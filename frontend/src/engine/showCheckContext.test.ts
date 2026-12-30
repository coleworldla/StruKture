import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fetchNeeds, readShowContext, resetShowContextForTest } from './showCheckContext';
import { markProjectClean, markSaveFailed, useProject } from './projectStore';
import { useApp } from '@/store/app';
import { allSongData, E, setActiveSong, songDataFor } from './state';
import { DEFAULT_MAPPINGS, setMappings } from './routing';
import { defaultSettings, useSettings } from '@/settings/settings';
import { defaultTransportApps } from '@/settings/transportPresets';
import { DEFAULT_ENGINES, startTimecodePolling, useTimecode } from './timecode';
import { clearLog, log } from '@/log/log';
import { useImport } from './importQueue';
import { useAudioOutput } from './audioOutput';
import { artnetStats } from './artnet';
import { rate, useTransport } from './clock';
import { usePrefs } from '@/persist/prefs';
import { bumpKeyframes, refreshKeyframes } from './keyframes';
import { fxData, FX_SONG_ID, showCtx } from './showChecks/fixtures';
import { TIMECODE_CHECKS } from './showChecks/timecode';
import { isSkip } from './showChecks/util';
import { useResolumeTimeline } from './resolumeTimeline';
import type { ResolumeCatalog } from './resolumeTimelineTypes';
import type { Analysis } from './analysis';
import { useLibrary, type LibraryEntry } from './libraryStore';
import { AN_CACHE_V, ANALYSIS_CACHE_FILE, type SongRecord } from './library';

const compile = vi.hoisted(() => ({ issues: [] as string[], calls: 0 }));
vi.mock('./resolumeRuntime', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./resolumeRuntime')>()),
  compileActiveResolumeProgram: () => { compile.calls++; return { program: null, issues: [...compile.issues] }; },
}));
// the machine slice, made to throw on demand [0.40.0]
const machine = vi.hoisted(() => ({ fail: false }));
vi.mock('./machineContext', async (importOriginal) => {
  const real = await importOriginal<typeof import('./machineContext')>();
  return { ...real, readMachineSlice: async (c: Parameters<typeof real.readMachineSlice>[0]) => { if (machine.fail) throw new Error('the readings could not be put together'); return real.readMachineSlice(c); } };
});

const GiB = 1024 ** 3;
const SPECIAL = { ok: true, documents: 'C:\\Users\\fx\\Documents', defaultHome: 'C:\\Users\\fx\\Documents\\StruKture', localAppData: 'C:\\Users\\fx\\AppData\\Local' };
/**
 * A desktop host that answers the timecode snapshot and, from 0.40.0, the drives (each asked path present on C:\, 400 GiB
 * free), its special folders and the processor load (20 % over the minute). `over` replaces an answer; every call is kept.
 */
function fakeHost(over: Record<string, (args: unknown[]) => unknown> = {}, snapshot: unknown = { engines: [] }) {
  const calls: { name: string; args: unknown[] }[] = [];
  const answers: Record<string, (args: unknown[]) => unknown> = {
    timecodeSnapshot: () => snapshot,
    fsVolumes: (args) => ({ ok: true, volumes: (args[0] as string[]).map((p) => ({ path: p, present: true, root: 'C:\\', label: 'Windows', kind: 'fixed', freeBytes: 400 * GiB, totalBytes: 953 * GiB })) }),
    fsSpecialPaths: () => SPECIAL,
    machineLoad: () => ({ ok: true, cpu: { now: 0.1, avg10: 0.15, avg60: 0.2, peak60: 0.5, seconds: 60 }, cores: 8 }),
    ...over,
  };
  window.__JUCE__ = { backend: { emitEvent: vi.fn(), addEventListener: vi.fn(), invoke: vi.fn((name: string, args: unknown[]) => { calls.push({ name, args }); return answers[name] ? answers[name](args) : {}; }) } };
  return calls;
}

/** 0.39.0 SHOW CHECK's context reader over the real stores: what a check sees of a show. */
const opts = { deep: false, operator: false, hidden: false };
const analysis = () => ({ dur: 20, beats: [], downbeats: [], sections: [], events: { KICK: [], SNARE: [], HAT: [] } }) as unknown as Analysis;

beforeEach(() => {
  delete window.__JUCE__;
  resetShowContextForTest();
  useSettings.getState().replace(defaultSettings());
  useTimecode.setState({ engines: DEFAULT_ENGINES() });
  useApp.setState({ songs: [], activeSong: 0, ready: true, midiLearn: null });
  useImport.setState({ running: false });
  useAudioOutput.setState({ sink: '', error: '', tcSink: '', tcError: '' });
  artnetStats.error = '';
  allSongData().clear();
  setActiveSong(null);
  useLibrary.setState({ entries: [], scannedAt: 0, complete: true });
  for (const name of ['One', 'Two']) useApp.getState().addSong({ name, dur: 20, bpm: 120, nEv: 0, source: `C:\\Music\\${name}.wav` }, { activate: false });
  const [one] = useApp.getState().songs;
  songDataFor(one.id).analysis = analysis();
  useApp.setState({ activeSong: 0 });
  setActiveSong(one.id);
  setMappings(DEFAULT_MAPPINGS());
  useProject.setState({ booted: true, started: true, loading: false, path: 'C:\\Shows\\R.struk', name: 'R', dirty: false, savedAt: Date.now(), lastSaveError: '', lastSaveErrorAt: 0 });
});

describe('readShowContext', () => {
  it('a fresh show in the browser: the songs, the example routes as factory, no slice failed', async () => {
    const c = await readShowContext(opts);
    expect(c.failed).toEqual({});
    expect(c.native).toBe(false);
    expect(c.songs.list.map((s) => [s.i, s.name, s.missing])).toEqual([[0, 'One', false], [1, 'Two', false]]);
    expect(c.songs).toMatchObject({ playingId: useApp.getState().songs[0].id, activeOk: true, mismatch: null, importing: false, importPending: false });
    expect(Object.keys(c.songs.data)).toEqual([useApp.getState().songs[0].id]);   // no data made for the other song
    expect(allSongData().size).toBe(1);
    expect(c.routes.factoryOn).toBe(4);
    expect(c.routes.userOn).toEqual([]);
    expect(c.routes).toMatchObject({ streaming: false, maxUniverses: 64, artnetErrorSeen: null });
    expect(c.tc.engines).toHaveLength(8);
    expect(c.tc).toMatchObject({ gen: 0, ownMtcPort: '@strukture', ownMtcName: 'StruKture MTC' });
    expect(c.project).toMatchObject({ name: 'R', started: true, saveFailure: null });
    expect(c.integrations.lightact).toBeNull();
    expect(c.decks.essSongs).toEqual({});
  });

  it('the highlighted song that was never loaded is not the one that plays; its routes\' lanes are not judged then', async () => {
    useApp.setState({ activeSong: 1 });
    setMappings([...DEFAULT_MAPPINGS(), { id: 'kf1', src: 'KEY·Gone', curve: 'kf:nope', color: '#fff', target: 'TouchDesigner', addr: '/x', kind: 'OSC', on: true, songId: null }]);
    const c = await readShowContext(opts);
    // not decoded and not ⚠ NO AUDIO: no decode was tried (one that fails marks the song missing), so none is named
    expect(c.songs.mismatch).toMatchObject({ reason: 'not-loaded', name: 'Two', playingName: 'One' });
    expect(c.routes.all.find((r) => r.id === 'kf1')!.sourceMissing).toBe(false);
    useApp.setState({ activeSong: 0 });
    const ok = await readShowContext(opts);
    expect(ok.songs.activeOk).toBe(true);
    expect(ok.routes.all.find((r) => r.id === 'kf1')).toMatchObject({ sourceMissing: true, factory: false, inSet: true, active: true });
    expect(ok.routes.userOn.map((r) => r.id)).toEqual(['kf1']);
  });

  it('the first song of an import into an empty set list, still analysing, is pending — not a mismatch; once the import is over it is', async () => {
    useApp.setState({ songs: [], activeSong: 0 });
    allSongData().clear();
    setActiveSong(null);
    useImport.setState({ running: true });
    const i = useApp.getState().addSong({ name: 'New', dur: 20, bpm: null, nEv: null, source: 'C:\\Music\\New.wav' }, { activate: false });
    songDataFor(useApp.getState().songs[i].id).buffer = {} as AudioBuffer;
    useApp.getState().setJob(i, 'analyze', 'RUNNING…');
    const c = await readShowContext(opts);
    expect(c.songs).toMatchObject({ importing: true, importPending: true, mismatch: null, activeOk: true });
    expect(c.songs.list[0].analyzing).toBe(true);
    // the import stopped with the job left RUNNING… (its analysis threw): the song never became active
    useImport.setState({ running: false });
    const after = await readShowContext(opts);
    expect(after.songs.list[0].analyzing).toBe(false);
    expect(after.songs.mismatch).toMatchObject({ reason: 'analysis', name: 'New', playingName: 'no song' });
  });

  it('the song library is read through each song\'s own record: one of other audio under its id is neither its cached analysis nor a file it loads', async () => {
    const A = 'a'.repeat(64), B = 'b'.repeat(64);
    const record = (id: string, sha: string, path: string): LibraryEntry => ({
      dir: `C:\\Library\\${id}_${sha.slice(0, 4)}`, recordPath: `C:\\Library\\${id}_${sha.slice(0, 4)}\\song.json`,
      record: { id, fingerprint: { sha256: sha, size: 22, durationSec: 20 }, audio: { path, name: 'x.wav' }, analysisCache: { v: AN_CACHE_V, file: ANALYSIS_CACHE_FILE } } as SongRecord,
    });
    useApp.getState().updateSong(0, { fingerprint: { sha256: A, size: 22, durationSec: 20 } });
    const [one, two] = useApp.getState().songs;
    // an older build's relink left a record of other audio under One's id: its analysis and its file are another song's
    const other = record(one.id, B, 'D:\\Else\\Other.wav');
    useLibrary.setState({ entries: [other], scannedAt: 1 });
    const c = await readShowContext(opts);
    expect(c.library.cached[one.id]).toBe(false);
    expect(c.library.candidates[one.id]).toEqual(['C:\\Music\\One.wav']);
    // One's own record beside it, listed first (an id-keyed map kept the last): its analysis and last known location count
    useLibrary.setState({ entries: [record(one.id, A, 'D:\\Moved\\One.wav'), other] });
    const own = await readShowContext(opts);
    expect(own.library.cached[one.id]).toBe(true);
    expect(own.library.candidates[one.id]).toEqual(['C:\\Music\\One.wav', 'D:\\Moved\\One.wav']);
    // a song not hashed yet cannot tell: it has the one record under its id, and none when two are
    useLibrary.setState({ entries: [record(two.id, B, 'D:\\Moved\\Two.wav')] });
    expect((await readShowContext(opts)).library).toMatchObject({ cached: { [two.id]: true }, candidates: { [two.id]: ['C:\\Music\\Two.wav', 'D:\\Moved\\Two.wav'] } });
    useLibrary.setState({ entries: [record(two.id, A, 'D:\\Else\\A.wav'), record(two.id, B, 'D:\\Moved\\Two.wav')] });
    expect((await readShowContext(opts)).library).toMatchObject({ cached: { [two.id]: false }, candidates: { [two.id]: ['C:\\Music\\Two.wav'] } });
  });

  it('a save that failed counts until a good save — the project store keeps it, so LOG › CLEAR (or 500 newer lines) does not lose it', async () => {
    const why = 'the folder is read-only and that is all there is to it, really, nothing more to add here';
    useProject.setState({ dirty: true });
    markSaveFailed(why);
    log('error', 'project', `save failed · ${why}`);
    clearLog();
    for (let k = 0; k < 600; k++) log('info', 'timecode', `re-aligned ${k}`);
    const c = await readShowContext(opts);
    expect(c.project.saveFailure?.reason).toBe(why.slice(0, 80));
    expect(c.project.saveFailure!.at).toBeGreaterThanOrEqual(c.pageStart);
    expect(c.project.dirty).toBe(true);
    // a "save failed" LOG line alone (an old session's, restored at boot) is no failure of this show
    markProjectClean('C:\\Shows\\R.struk', 'R');
    log('error', 'project', 'save failed · an old disk');
    expect((await readShowContext(opts)).project.saveFailure).toBeNull();
  });

  it('LightAct play addresses are read only while a LightAct app is on; ESSENTIA analyses only while an ESS· route is', async () => {
    const apps = defaultTransportApps().map((a) => (a.preset === 'lightact' ? { ...a, on: true } : a));
    useSettings.getState().replace({ ...defaultSettings(), transportApps: apps });
    setMappings([...DEFAULT_MAPPINGS(), { id: 'e1', src: 'ESS·ONSET', curve: 'ess:onset', color: '#fff', target: 'TouchDesigner', addr: '/e', kind: 'OSC', on: true, songId: null }]);
    const c = await readShowContext(opts);
    expect(c.integrations.lightact).toEqual({ read: false, mismatched: [] });
    // the decks slice is the desktop app's
    expect(c.decks.essSongs).toEqual({});
    expect(E.songId).toBe(useApp.getState().songs[0].id);
  });

  it('LIGHTACT API: the songs with no sure timeline, only while the link has a project open and the row is this computer\'s', async () => {
    fakeHost();
    const { useLightactApi } = await import('./lightactApiStore');
    const rowAt = (host: string) => useSettings.getState().replace({ ...defaultSettings(), transportApps: defaultTransportApps().map((a) => (a.preset === 'lightact' ? { ...a, on: true, host } : a)) });
    const read = async () => (await readShowContext(opts)).integrations.lightactApi;
    const link = { state: 'connected' as const, project: { path: 'C:/Shows/Northline.la', name: 'Northline' }, timelines: [{ id: 2, name: 'No song of this set', duration: 9 }] };
    try {
      rowAt('127.0.0.1');
      expect(await read()).toBeNull();
      useLightactApi.setState(link);
      const ids = useApp.getState().songs.filter((s) => !s.filler).map((s) => s.id);
      expect(ids.length).toBeGreaterThan(0);
      expect(await read()).toEqual({ none: ids, several: [], confirm: [], cues: [], drives: false });
      rowAt('10.0.1.50');
      expect(await read()).toBeNull();
      rowAt('127.0.0.1');
      useLightactApi.setState({ timelines: [] });          // LightAct is still opening it
      expect(await read()).toBeNull();
      useLightactApi.setState({ project: null });
      expect(await read()).toBeNull();
    } finally { useLightactApi.setState({ state: 'off', project: null, timelines: [], sections: [] }); }
  });

  it('LIGHTACT API: a row set to API sends no OSC, and is told of while nothing can go to it', async () => {
    fakeHost();
    const { useLightactApi } = await import('./lightactApiStore');
    const rowIs = (over: object) => useSettings.getState().replace({ ...defaultSettings(), transportApps: defaultTransportApps().map((a) => (a.preset === 'lightact' ? { ...a, on: true, host: '127.0.0.1', via: 'api' as const, ...over } : a)) });
    const read = async () => { const c = await readShowContext(opts); return { ...c.integrations, app: c.routes.apps.find((a) => a.preset === 'lightact')! }; };
    const link = { state: 'connected' as const, reason: '', project: { path: 'C:/Shows/Northline.la', name: 'Northline' }, timelines: [{ id: 2, name: 'No song of this set', duration: 9 }] };
    try {
      rowIs({}); useLightactApi.setState(link);
      let r = await read();
      expect(r.app).toMatchObject({ api: true, sends: [] });
      expect(r.lightact).toBeNull();
      expect(r.lightactApi?.drives).toBe(true);
      expect(r.lightactApiBlocked).toEqual([]);
      // the cue triggers of a row on API fire a section by its cue number
      const id = useApp.getState().songs.find((s) => !s.filler)!.id, cue = (n: string) => rowIs({ songCues: { [id]: [{ id: 'c1', at: 1, cue: n }, { id: 'c2', at: 2, cue: '' }] } });
      useLightactApi.setState({ sections: [{ id: 31, timelineId: 2, name: 'Verse', start: 0, end: 9, cueX: 1, cueY: 2, cueZ: 3 }] });
      cue('1.2.3'); expect((await read()).lightactApi?.cues).toEqual([]);
      cue('4.5.6'); expect((await read()).lightactApi?.cues).toEqual([id]);
      rowIs({ via: undefined, songCues: { [id]: [{ id: 'c1', at: 1, cue: '4.5.6' }] } });
      expect((await read()).lightactApi?.cues).toEqual([]);
      rowIs({});
      useLightactApi.setState({ state: 'down', reason: 'lost', project: null, timelines: [] });
      r = await read();
      expect(r.lightactApiBlocked).toEqual([{ appId: r.app.id, name: r.app.name, why: expect.stringContaining('not connected') }]);
      // STRUKTURE SYNC LOCK: how it stands on each row that has it
      expect(r.lightactLock).toEqual([]);
      rowIs({ syncLock: true });
      expect((await read()).lightactLock).toEqual([{ appId: r.app.id, name: r.app.name, phase: '', timeline: '', off: null }]);
      const { useSyncLock } = await import('./lightactSync');
      useSyncLock.setState({ rows: { [r.app.id]: { phase: 'lost', songId: id, off: 0.4, fixes: 3 } } });
      expect((await read()).lightactLock).toMatchObject([{ phase: 'lost', off: 0.4 }]);
      useSyncLock.setState({ rows: {} });
      rowIs({ syncLock: true, chase: true });
      expect((await read()).lightactLock).toEqual([]);
      rowIs({ host: '10.0.1.50' });
      expect((await read()).lightactApiBlocked[0].why).toContain('another computer');
      rowIs({ chase: true });
      expect((await read()).lightactApiBlocked).toEqual([]);
    } finally { useLightactApi.setState({ state: 'off', reason: '', project: null, timelines: [], sections: [] }); }
  });

  it('disguise LIVE counts as on while it waits for a song that can run it: a Designer that is gone is still named [0.64.0]', async () => {
    fakeHost();                                                 // (the desktop app reads the bridges)
    const { useDisguise } = await import('./disguiseStore');
    try {
      useDisguise.setState({ connected: false, live: false, liveWaiting: 'Interlude is a FILLER', rev: 1 });
      expect((await readShowContext(opts)).integrations.disguise).toMatchObject({ connected: false, live: true, liveForMs: 0 });
    } finally { useDisguise.setState({ liveWaiting: '', rev: 0 }); }
  });

  it('the music output\'s error is the current choice\'s: one left from an earlier device does not count once it is the system default', async () => {
    // a saved USB interface that was unplugged at open (or a host with no output picking): the apply failed, nothing moved
    useAudioOutput.setState({ sink: '', error: 'Requested device not found' });
    useSettings.getState().update('outDev', 'usb-1');
    expect((await readShowContext(opts)).audio).toMatchObject({ outSink: 'usb-1', error: 'Requested device not found', appliedSink: '' });
    // back to System default: applyOutputDevice skips that apply (nothing was ever set), so the store keeps the old error
    useSettings.getState().update('outDev', 'default');
    expect(useAudioOutput.getState().error).toBe('Requested device not found');
    expect((await readShowContext(opts)).audio).toMatchObject({ outSink: 'default', error: '' });
    // once the context was moved, a failure to go back to the default is real
    useAudioOutput.setState({ sink: 'usb-1', error: 'the default could not be set' });
    expect((await readShowContext(opts)).audio.error).toBe('the default could not be set');
  });

  it('the LTC output\'s error likewise: a host that cannot route LTC still plays it on the system default when that is the choice', async () => {
    useAudioOutput.setState({ tcSink: '', tcError: 'this host cannot route the timecode output (AudioContext.setSinkId missing)' });
    const c = await readShowContext(opts);
    expect(c.audio).toMatchObject({ tcSink: 'default', tcError: '', tcAppliedSink: '' });
    // this page (jsdom) has no AudioContext.setSinkId: it cannot pick an output at all
    expect(c.audio.canPick).toBe(false);
    useSettings.getState().update('tcOutDev', 'cable-1');
    expect((await readShowContext(opts)).audio.tcError).toMatch(/cannot route/);
  });

  it('page LTC: what it plays per song with the LTC source as set, and so which TC offsets timecode out reads', async () => {
    useSettings.getState().replace({ ...defaultSettings(), tcOutOn: true, tcOutSource: 'file', fps: '25' });
    useApp.getState().updateSong(0, { channel: 'left' });
    useApp.getState().updateSong(1, { channel: 'right' });
    const c = await readShowContext(opts);
    const [a, b] = useApp.getState().songs.map((s) => s.id);
    expect(c.tc.ltcModes).toEqual({ [a]: 'file', [b]: 'file' });
    expect(c.tc).toMatchObject({ tcOutAny: false, rates: [], offsetsRead: { [a]: false, [b]: false } });
    useSettings.getState().update('tcOutSource', 'generate');
    expect((await readShowContext(opts)).tc).toMatchObject({ tcOutAny: true, rates: ['25'], offsetsRead: { [a]: true, [b]: true } });
  });

  it('a standing Art-Net send error: where DMX went when SHOW CHECK first saw it, so a host changed since reads as changed', async () => {
    useSettings.getState().update('dmxHost', '10.0.0.50');
    artnetStats.error = 'DMX: host unreachable';
    const first = await readShowContext(opts);
    expect(first.routes.artnetErrorSeen).toMatchObject({ target: '10.0.0.50:6454' });
    // nothing streams (stopped): the error stays as the last send left it, for the host it went to
    useSettings.getState().update('dmxHost', '10.0.0.60');
    const later = await readShowContext(opts);
    expect(later.routes.artnet.host).toBe('10.0.0.60');
    expect(later.routes).toMatchObject({ streaming: false, artnetErrorSeen: { target: '10.0.0.50:6454' } });
    artnetStats.error = '';
    expect((await readShowContext(opts)).routes.artnetErrorSeen).toBeNull();
  });

  it('Art-Net timecode under SILENT: a host changed while stopped is tried by the configure that sets it — once the host sends there, a failure is the new host\'s', async () => {
    const tcOut = TIMECODE_CHECKS.find((d) => d.id === 'tc-artnet-out')!;
    const failed = { state: 'error', sentCount: 0, lastError: 'Art-Net UDP send failed', lastSentAgeMs: null };
    const sendsTo = (host: string, port = 6454) => useTimecode.setState({ outServices: { mtc: '', artnet: { host, port } } });
    useSettings.getState().replace({ ...defaultSettings(), anTcOut: true, anHost: '10.0.0.7', tcHold: false });
    useTimecode.setState({ out: { engine: 0, timecode: '', mtc: null, artnet: failed } });
    sendsTo('10.0.0.7');
    try {
      expect((await readShowContext(opts)).tc.outErrorSeen.artnet).toMatchObject({ target: '10.0.0.7:6454' });
      // the operator types 10.0.0.8 while stopped; until its configure lands the host still sends to the old one
      useSettings.getState().update('anHost', '10.0.0.8');
      const pending = await readShowContext(opts);
      expect(pending.tc.outErrorSeen.artnet).toMatchObject({ target: '10.0.0.7:6454' });
      expect(isSkip(tcOut.run(pending))).toBe(true);
      // the configure applied it and sent its locate there — under SILENT too — which failed with the same text
      sendsTo('10.0.0.8');
      const tried = await readShowContext(opts);
      expect(tried.tc.outErrorSeen.artnet).toMatchObject({ target: '10.0.0.8:6454', idleMs: 0 });
      expect(tcOut.run(tried)).toMatchObject({ reason: 'send' });
      // the host rounds and clamps the port it is given: 70000 is sent to 65535, and that is this target
      useSettings.getState().update('anPort', '70000');
      sendsTo('10.0.0.8', 65535);
      expect((await readShowContext(opts)).tc.outErrorSeen.artnet).toMatchObject({ target: '10.0.0.8:70000' });
    } finally {
      useTimecode.setState({ out: null, outServices: { mtc: '', artnet: null } });
    }
  });

  it('the MTC service\'s own output state is read from the timecode snapshot and kept', async () => {
    const snapshot = { engines: [], protocolStates: { mtc: { outputState: 'error' }, artnet: { outputHost: '10.0.0.7', outputPort: 6454 } } };
    fakeHost({}, snapshot);
    const stop = startTimecodePolling();
    try {
      await vi.waitFor(() => expect(useTimecode.getState().outServices).toEqual({ mtc: 'error', artnet: { host: '10.0.0.7', port: 6454 } }));
    } finally { stop(); delete window.__JUCE__; }
    expect((await readShowContext(opts)).tc.mtcOutState).toBe('error');
    useTimecode.setState({ outServices: { mtc: '', artnet: null } });
  });

  it('a standing send error\'s idle time counts from the last read that saw sends going out, not from when it was first seen', async () => {
    // a whole-number clock: the ages come out exact
    const t0 = Math.ceil(performance.now()) + 1000;
    const spy = vi.spyOn(performance, 'now');
    const at = (ms: number) => spy.mockReturnValue(t0 + ms);
    try {
      artnetStats.error = 'DMX: host unreachable';
      // first seen while stopped: nothing tried since that sight
      at(0);
      expect((await readShowContext(opts)).routes.artnetErrorSeen).toMatchObject({ ageMs: 0, idleMs: 0 });
      at(20_000);
      expect((await readShowContext(opts)).routes.artnetErrorSeen).toMatchObject({ ageMs: 20_000, idleMs: 20_000 });
      // playing: ROUTING streams, every send tries it again
      useTransport.setState({ playing: true });
      at(60_000);
      expect((await readShowContext(opts)).routes).toMatchObject({ streaming: true, artnetErrorSeen: { ageMs: 60_000, idleMs: 0 } });
      // stopped since: a minute and a half idle, the error itself two and a half minutes old
      useTransport.setState({ playing: false });
      at(150_000);
      expect((await readShowContext(opts)).routes.artnetErrorSeen).toMatchObject({ ageMs: 150_000, idleMs: 90_000 });
    } finally {
      spy.mockRestore();
      useTransport.setState({ playing: false });
    }
  });
});

describe('this computer [0.40.0]', () => {
  const ctx = (over: Parameters<typeof showCtx>[0] = {}) => showCtx({ project: { path: 'C:\\Shows\\Fixture.struk' }, needs: { disk: null, load: null } }, over);
  const both = new Set(['disk', 'load'] as const);
  beforeEach(() => { machine.fail = false; usePrefs.setState({ home: 'C:\\Users\\fx\\Documents\\StruKture' }); });

  it('the drives: the home, the show and the system on C: are one drive; the answer is reused within 30 s', async () => {
    const calls = fakeHost();
    const c = ctx();
    await fetchNeeds(c, both, { budgetMs: 2000 });
    expect(c.needs.disk?.volumes).toEqual([{
      root: 'C:\\', label: 'Windows', kind: 'fixed', present: true, freeBytes: 400 * GiB, totalBytes: 953 * GiB, roles: ['home', 'project', 'system'],
      paths: { home: 'C:\\Users\\fx\\Documents\\StruKture', project: 'C:\\Shows\\Fixture.struk', system: 'C:\\Users\\fx\\AppData\\Local' },
    }]);
    expect(calls.filter((x) => x.name === 'fsVolumes').map((x) => x.args)).toEqual([[['C:\\Users\\fx\\Documents\\StruKture', 'C:\\Shows', 'C:\\Users\\fx\\AppData\\Local']]]);
    expect(c.needs.timedOut).toEqual([]);
    // a second run within 30 s: no new ask (the special folders are asked once too)
    const again = ctx();
    await fetchNeeds(again, both, { budgetMs: 2000 });
    expect(again.needs.disk?.volumes[0].roles).toEqual(['home', 'project', 'system']);
    expect(calls.filter((x) => x.name === 'fsVolumes')).toHaveLength(1);
    expect(calls.filter((x) => x.name === 'fsSpecialPaths')).toHaveLength(1);
    // a deep run asks again
    await fetchNeeds(ctx({ deep: true }), both, { budgetMs: 2000 });
    expect(calls.filter((x) => x.name === 'fsVolumes')).toHaveLength(2);
  });

  it('no home set yet: the default one is asked, and the prefs are not written', async () => {
    usePrefs.setState({ home: '' });
    const calls = fakeHost();
    const c = ctx();
    await fetchNeeds(c, both, { budgetMs: 2000 });
    expect((calls.find((x) => x.name === 'fsVolumes')!.args[0] as string[])[0]).toBe(SPECIAL.defaultHome);
    expect(c.needs.disk?.volumes[0].paths.home).toBe(SPECIAL.defaultHome);
    expect(usePrefs.getState().home).toBe('');
  });

  it('a drive read that does not answer in time is late; one that fails is not read', async () => {
    fakeHost({ fsVolumes: () => new Promise(() => undefined) });
    await import('./showChecks/machine');   // loaded before the clock stops: only the host is late
    vi.useFakeTimers();
    try {
      const c = ctx();
      const run = fetchNeeds(c, both, { budgetMs: 2000 });
      await vi.advanceTimersByTimeAsync(2100);
      await run;
      expect(c.needs.disk).toBeNull();
      expect(c.needs.timedOut).toContain('disk');
      expect(c.needs.load).not.toBeNull();
    } finally { vi.useRealTimers(); }
    resetShowContextForTest();
    fakeHost({ fsVolumes: () => ({ ok: false, error: 'busy' }) });
    const failed = ctx();
    await fetchNeeds(failed, both, { budgetMs: 2000 });
    expect(failed.needs.disk).toBeNull();
    expect(failed.needs.timedOut).toEqual([]);
  });

  it('the special folders not answering: the home from the prefs is still asked; asked again next time', async () => {
    const calls = fakeHost({ fsSpecialPaths: () => ({ ok: false, error: 'no' }) });
    const c = ctx();
    await fetchNeeds(c, both, { budgetMs: 2000 });
    expect(c.needs.disk?.volumes[0].roles).toEqual(['home', 'project']);
    await fetchNeeds(ctx({ deep: true }), both, { budgetMs: 2000 });
    expect(calls.filter((x) => x.name === 'fsSpecialPaths')).toHaveLength(2);
  });

  it('the load: fractions clamped to 0..1, whole seconds and cores; ok:false is not read', async () => {
    fakeHost({ machineLoad: () => ({ ok: true, cpu: { now: 1.4, avg10: -0.2, avg60: 0.2, peak60: 2, seconds: 59.6 }, cores: 8.2 }) });
    const c = ctx();
    await fetchNeeds(c, both, { budgetMs: 2000 });
    expect(c.needs.load).toEqual({ now: 1, avg10: 0, avg60: 0.2, peak60: 1, seconds: 60, cores: 8 });
    resetShowContextForTest();
    fakeHost({ machineLoad: () => ({ ok: false, error: 'unsupported' }) });
    const no = ctx();
    await fetchNeeds(no, both, { budgetMs: 2000 });
    expect(no.needs.load).toBeNull();
  });

  it('an older host without fsVolumes or machineLoad: not asked at all', async () => {
    const emitEvent = vi.fn();
    window.__JUCE__ = { backend: { emitEvent, addEventListener: vi.fn() }, initialisationData: { __juce__functions: ['oscListSenders', 'timecodeSnapshot', 'fsSpecialPaths'] } };
    const c = await readShowContext(opts);
    expect(c.hostHas).toEqual({ oscListSenders: true, fsVolumes: false, machineLoad: false });
    await fetchNeeds(c, both, { budgetMs: 2000 });
    expect(emitEvent.mock.calls.map((x) => (x[1] as { name?: string })?.name).filter((n) => n === 'fsVolumes' || n === 'machineLoad' || n === 'fsSpecialPaths')).toEqual([]);
    expect(c.needs).toMatchObject({ disk: null, load: null, timedOut: [] });
  });

  it('readShowContext: the exact transport rate, the timecode outputs\' dots and the machine slice', async () => {
    const c = await readShowContext(opts);
    expect(c.transport.rate).toBe(rate());
    expect(c.transport.followPitchPercent).toBeNull();
    // the TIMECODE OUT dots (tcHealthSummary): every output, all off in a fresh show (showCheckContextTc.test.ts reads them in full)
    expect(c.tc.health.map((o) => `${o.id}:${o.sync}`)).toEqual(['ltc:off', 'mtc:off', 'artnet:off']);
    // machine health's window: the minute the page was visible, at most (machineContext.test.ts reads it in full)
    expect(c.machine).toMatchObject({ pauses: [], capture: { load: -1 }, heavy: [], sendIntervalMs: 66 });
    expect(c.machine.windowMs).toBeLessThanOrEqual(60_000);
    expect(c.decks.ess.cpu).toBe(0);
    expect(c.failed.machine).toBeUndefined();
    machine.fail = true;
    const broken = await readShowContext(opts);
    expect(broken.failed.machine).toBe('the readings could not be put together');
    expect(broken.machine.windowMs).toBe(0);
  });
});

describe('fetchNeeds — the Arena program LIVE would send', () => {
  const arranged = (deep: boolean, playing = false) => showCtx({ deep, transport: { playing }, songs: { data: { [FX_SONG_ID]: fxData({ arranged: true }) } }, integrations: { arena: { connected: true, arranged: [FX_SONG_ID] } } });
  beforeEach(() => { compile.issues = ['clip 3 has no layer']; compile.calls = 0; useResolumeTimeline.setState({ catalog: null }); });

  it('Arena\'s catalog read again since the compile (a fix made in Arena): the next run while stopped compiles again, deep or not; while playing it says so', async () => {
    // each read of Arena (a connect, a composition, deck or phase read) is a new catalog
    const read = () => useResolumeTimeline.setState({ catalog: { deckId: 'deck_1' } as unknown as ResolumeCatalog });
    read();
    await fetchNeeds(arranged(true), new Set(['arenaCompile']), { budgetMs: 2000 });
    expect(compile.calls).toBe(1);
    // the operator selects the deck in Arena while the song plays: nothing is compiled while playing
    compile.issues = [];
    read();
    const playing = arranged(false, true);
    await fetchNeeds(playing, new Set(), { budgetMs: 2000 });
    expect(compile.calls).toBe(1);
    expect(playing.needs).toMatchObject({ arenaIssues: ['clip 3 has no layer'], arenaIssuesStale: false, arenaCatalogMoved: true });
    // stopped: the 30 s timer, a chip click or a fix's re-run compiles it again — the refusal is gone
    const stopped = arranged(false);
    await fetchNeeds(stopped, new Set(), { budgetMs: 2000 });
    expect(compile.calls).toBe(2);
    expect(stopped.needs).toMatchObject({ arenaIssues: [], arenaIssuesStale: false, arenaCatalogMoved: false });
    // nothing moved since: no compile on a routine run
    await fetchNeeds(arranged(false), new Set(), { budgetMs: 2000 });
    expect(compile.calls).toBe(2);
    // a catalog that moved for a compile that came back clean is compiled again too: a refusal can start in Arena
    compile.issues = ['clip 3: clip transport must be Timeline'];
    read();
    const again = arranged(false);
    await fetchNeeds(again, new Set(), { budgetMs: 2000 });
    expect(compile.calls).toBe(3);
    expect(again.needs).toMatchObject({ arenaIssues: ['clip 3: clip transport must be Timeline'], arenaCatalogMoved: false });
  });

  it('a refusal a deep run compiled is handed back to the normal runs after it, for the same song — not lost until the next deep run', async () => {
    const deep = arranged(true);
    await fetchNeeds(deep, new Set(['arenaCompile']), { budgetMs: 2000 });
    expect(compile.calls).toBe(1);
    expect(deep.needs).toMatchObject({ arenaIssues: ['clip 3 has no layer'], arenaIssuesStale: false });
    // the 30 s timer, a chip click, the +800 ms run after a fix: arenaCompile is deep-only, so not asked for
    const normal = arranged(false);
    await fetchNeeds(normal, new Set(), { budgetMs: 2000 });
    expect(compile.calls).toBe(1);
    expect(normal.needs).toMatchObject({ arenaIssues: ['clip 3 has no layer'], arenaIssuesStale: false });
    // still after 30 s (the timer's own period): the cache only tells a deep run when to compile again
    const now = performance.now();
    const spy = vi.spyOn(performance, 'now').mockReturnValue(now + 31000);
    try {
      const late = arranged(false);
      await fetchNeeds(late, new Set(), { budgetMs: 2000 });
      expect(late.needs.arenaIssues).toEqual(['clip 3 has no layer']);
    } finally { spy.mockRestore(); }
  });

  it('a KEYFRAMES change since makes it stale (it may be gone) until a deep run compiles again; another song has none', async () => {
    await fetchNeeds(arranged(true), new Set(['arenaCompile']), { budgetMs: 2000 });
    refreshKeyframes();
    const normal = arranged(false);
    await fetchNeeds(normal, new Set(), { budgetMs: 2000 });
    expect(normal.needs).toMatchObject({ arenaIssues: ['clip 3 has no layer'], arenaIssuesStale: true });
    compile.issues = [];
    bumpKeyframes();
    const deep = arranged(true);
    await fetchNeeds(deep, new Set(['arenaCompile']), { budgetMs: 2000 });
    expect(compile.calls).toBe(2);
    expect(deep.needs).toMatchObject({ arenaIssues: [], arenaIssuesStale: false });
    // E on another song: the compile was not of it
    const other = showCtx({ songs: { playingId: 'song_other', data: { song_other: fxData({ arranged: true }) } }, integrations: { arena: { connected: true } } });
    await fetchNeeds(other, new Set(), { budgetMs: 2000 });
    expect(other.needs.arenaIssues).toBeNull();
  });
});
