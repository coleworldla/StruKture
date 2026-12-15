import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DISABLED_WHILE_PLAYING, runShowFix } from './showCheckActions';
import { SHOW_ACTIONS, type ShowAction, type ShowFix } from './showCheckStore';
import { useProject } from './projectStore';
import { useTransport } from './clock';
import { useStems } from './stems';
import { useApp } from '@/store/app';
import { defaultSettings, useSettings } from '@/settings/settings';
import { DEFAULT_ENGINES, useTimecode, type TcEngine } from './timecode';
import { useRealtime } from './realtime';
import { useEssentia } from './essentia';
import { useResolumeTimeline } from './resolumeTimeline';
import { allSongData, songDataFor } from './state';
import { logEntries } from '@/log/log';
import type { Analysis } from './analysis';

/**
 * 0.39.0 SHOW CHECK's fix buttons: each calls the function the app's own button calls — only while the state it
 * fixes still holds — refuses while playing where it would restart the music, logs one line and looks again.
 */
const fn = vi.hoisted(() => ({
  saveProject: vi.fn(async () => true), saveProjectAs: vi.fn(async () => true), relinkFor: vi.fn(async () => undefined),
  loadSong: vi.fn(), activateSong: vi.fn(async () => undefined), toggleLoop: vi.fn(), setRateV: vi.fn(), toggleStemSolo: vi.fn(),
  initMidi: vi.fn(), started: { v: false }, reopenMtcOut: vi.fn(async () => undefined), startRealtimeCapture: vi.fn(async () => true),
  pushConfig: vi.fn(async () => undefined), setDeckSync: vi.fn(), setListen: vi.fn(), analyzeAllEss: vi.fn(async () => ({})),
  connectResolumeTimeline: vi.fn(async () => undefined), setResolumeLive: vi.fn(async () => true), setOscSource: vi.fn(), showInApp: vi.fn(async () => ({ opened: [], focused: [], notes: [] })),
  showCheckSoon: vi.fn(), timeLyricsToVoice: vi.fn(async () => 12),
  native: { v: false }, hostCalls: [] as unknown[][],
}));
// the host bridge: off as in a browser, unless a test turns it on (then its calls are recorded, and answered ok)
vi.mock('@/bridge/juce', async (orig) => {
  const real = await orig<typeof import('@/bridge/juce')>();
  return { ...real, isNative: () => fn.native.v || real.isNative(), invoke: (async (name: string, args: unknown[] = []) => { if (!fn.native.v) return real.invoke(name, args); fn.hostCalls.push([name, ...args]); return { ok: true }; }) as typeof real.invoke };
});
vi.mock('./project', () => ({ saveProject: fn.saveProject, saveProjectAs: fn.saveProjectAs }));
vi.mock('@/shell/Drawer', () => ({ relinkFor: fn.relinkFor }));
vi.mock('./songs', async (orig) => ({ ...(await orig<typeof import('./songs')>()), loadSong: fn.loadSong, activateSong: fn.activateSong }));
vi.mock('./clock', async (orig) => ({ ...(await orig<typeof import('./clock')>()), toggleLoop: fn.toggleLoop, setRateV: fn.setRateV }));
vi.mock('./stems', async (orig) => ({ ...(await orig<typeof import('./stems')>()), toggleStemSolo: fn.toggleStemSolo }));
vi.mock('./midi', async (orig) => ({ ...(await orig<typeof import('./midi')>()), initMidi: fn.initMidi, midiStarted: () => fn.started.v }));
vi.mock('./timecode', async (orig) => ({ ...(await orig<typeof import('./timecode')>()), reopenMtcOut: fn.reopenMtcOut }));
vi.mock('./realtime', async (orig) => ({ ...(await orig<typeof import('./realtime')>()), startRealtimeCapture: fn.startRealtimeCapture }));
vi.mock('./deckSync', async (orig) => ({ ...(await orig<typeof import('./deckSync')>()), pushConfig: fn.pushConfig, setDeckSync: fn.setDeckSync }));
vi.mock('./essentia', async (orig) => ({ ...(await orig<typeof import('./essentia')>()), setListen: fn.setListen, analyzeAllEss: fn.analyzeAllEss }));
vi.mock('./resolumeTimeline', async (orig) => ({ ...(await orig<typeof import('./resolumeTimeline')>()), connectResolumeTimeline: fn.connectResolumeTimeline, setResolumeLive: fn.setResolumeLive }));
vi.mock('./oscCommands', async (orig) => ({ ...(await orig<typeof import('./oscCommands')>()), setOscSource: fn.setOscSource }));
vi.mock('./mcpView', () => ({ showInApp: fn.showInApp }));
vi.mock('./showCheck', () => ({ showCheckSoon: fn.showCheckSoon }));
vi.mock('./lyrics', async (orig) => ({ ...(await orig<typeof import('./lyrics')>()), timeLyricsToVoice: fn.timeLyricsToVoice, voiceTimingAvailability: () => ({ ok: true, reason: '' }) }));

const fix = (act: ShowAction, over: Partial<ShowFix> = {}): ShowFix => ({ label: act.toUpperCase(), help: `Does ${act} — the same as its own button in the app.`, act, ...over });
const lines = () => logEntries().filter((e) => e.src === 'show check');
const S = () => useSettings.getState().set;

beforeEach(() => {
  for (const f of Object.values(fn)) if (typeof f === 'function') (f as ReturnType<typeof vi.fn>).mockClear();
  fn.started.v = false;
  useSettings.getState().replace(defaultSettings());
  useTransport.setState({ playing: false, rateV: 100, loopOn: false });
  useStems.setState({ solo: null });
  useApp.setState({ songs: [], activeSong: 0, midiLearn: null });
  useProject.setState({ dirty: false });
  useTimecode.setState({ engines: DEFAULT_ENGINES() });
  useRealtime.setState({ capturing: false, snapshot: null });
  useEssentia.setState({ batch: null });
  useResolumeTimeline.setState({ host: '', status: null, live: false, busy: false });
  allSongData().clear();
});

/** a song's lyrics, as the transcriber timed them (never timed to the voice) */
const LYRICS = (): import('./lyricsTypes').Lyrics => ({ v: 1, lang: 'en', engine: 'faster-whisper', model: 'large-v3', createdAt: '2026-09-08T00:00:00Z', source: { stem: 'vocals', path: 'C:/v.wav', sha256: 'a' }, lines: [{ s: 1, e: 2, text: 'hi', words: [{ w: 'hi', s: 1, e: 2 }] }] });

/** [action, the bad state, the function it calls, args] — every action that calls one function */
const CASES: [ShowAction, () => void, () => ReturnType<typeof vi.fn>, ShowFix['args']?][] = [
  ['save', () => useProject.setState({ dirty: true }), () => fn.saveProject],
  ['loop-off', () => useTransport.setState({ loopOn: true }), () => fn.toggleLoop],
  ['listen-off', () => useStems.setState({ solo: 'DRUMS' }), () => fn.toggleStemSolo],
  ['tempo-unity', () => useTransport.setState({ rateV: 105 }), () => fn.setRateV],
  ['midi-start', () => { fn.started.v = false; }, () => fn.initMidi],
  ['mtc-reopen', () => useSettings.getState().replace({ ...defaultSettings(), mtcOut: 'Port A' }), () => fn.reopenMtcOut],
  ['capture-start', () => useRealtime.setState({ capturing: false }), () => fn.startRealtimeCapture],
  ['decksync-retry', () => useSettings.getState().replace({ ...defaultSettings(), deckSync: { ...defaultSettings().deckSync, on: true } }), () => fn.pushConfig],
  ['decksync-adapter-auto', () => useSettings.getState().replace({ ...defaultSettings(), deckSync: { ...defaultSettings().deckSync, iface: '10.0.0.5' } }), () => fn.setDeckSync],
  ['ess-listen-off', () => useSettings.getState().replace({ ...defaultSettings(), essentia: { ...defaultSettings().essentia, listen: true } }), () => fn.setListen],
  ['ess-analyze-all', () => useEssentia.setState({ batch: null }), () => fn.analyzeAllEss],
  ['arena-connect', () => useResolumeTimeline.setState({ host: '127.0.0.1', status: null }), () => fn.connectResolumeTimeline],
  ['arena-live-on', () => useResolumeTimeline.setState({ status: { connected: true, connecting: false, armed: false, generation: 1, positionSec: 0, playing: false, error: '' }, live: false }), () => fn.setResolumeLive],
  ['time-lyrics', () => { songDataFor('song_t').lyrics = LYRICS(); }, () => fn.timeLyricsToVoice, { songId: 'song_t' }],
];
/** the same actions with the state already fixed */
const GOOD: Partial<Record<ShowAction, () => void>> = {
  save: () => useProject.setState({ dirty: false }), 'loop-off': () => useTransport.setState({ loopOn: false }), 'listen-off': () => useStems.setState({ solo: null }),
  'tempo-unity': () => useTransport.setState({ rateV: 100 }), 'midi-start': () => { fn.started.v = true; }, 'mtc-reopen': () => useSettings.getState().replace(defaultSettings()),
  'capture-start': () => useRealtime.setState({ capturing: true, snapshot: { active: true, status: 'running' } }), 'decksync-retry': () => useSettings.getState().replace(defaultSettings()),
  'decksync-adapter-auto': () => useSettings.getState().replace(defaultSettings()), 'ess-listen-off': () => useSettings.getState().replace(defaultSettings()),
  'ess-analyze-all': () => useEssentia.setState({ batch: { running: true } as never }), 'arena-connect': () => useResolumeTimeline.setState({ host: '' }),
  'arena-live-on': () => useResolumeTimeline.setState({ live: true }),
  'time-lyrics': () => { songDataFor('song_t').lyrics = { ...LYRICS(), aligned: { matched: 0, total: 1, timed: 1 } }; },
};

describe('each action calls its function only while the bad state holds', () => {
  for (const [act, bad, called, args] of CASES) {
    it(act, async () => {
      bad();
      const n = lines().length;
      expect(await runShowFix(fix(act, { args }), 'The finding')).toBe(true);
      expect(called()).toHaveBeenCalledTimes(1);
      expect(lines().slice(n).map((e) => [e.level, e.msg])).toEqual([['info', `${act.toUpperCase()} — The finding`]]);
      GOOD[act]!();
      called().mockClear();
      expect(await runShowFix(fix(act, { args }), 'The finding')).toBe(false);
      expect(called()).not.toHaveBeenCalled();
    });
  }

  it('save-as always opens the save dialog; relink and load-song act on the song named', async () => {
    expect(await runShowFix(fix('save-as'))).toBe(true);
    expect(fn.saveProjectAs).toHaveBeenCalledTimes(1);
    useApp.getState().addSong({ name: 'One', dur: 10, bpm: 120, nEv: 0, source: 'C:\\a.wav', id: 'song_one' }, { activate: false });
    useApp.getState().addSong({ name: 'Two', dur: 10, bpm: 120, nEv: 0, source: 'C:\\b.wav', id: 'song_two' }, { activate: false });
    useApp.setState({ activeSong: 0 });
    expect(await runShowFix(fix('relink', { args: { songId: 'song_two' } }))).toBe(true);
    expect(fn.relinkFor).toHaveBeenCalledWith(1);
    expect(await runShowFix(fix('relink', { args: { songId: 'song_gone' } }))).toBe(false);
    expect(await runShowFix(fix('load-song', { args: { songId: 'song_two' } }))).toBe(true);
    expect(fn.loadSong).toHaveBeenCalledWith(1);
    // the highlighted song that did not load: activated again (loadSong ignores the active song)
    expect(await runShowFix(fix('load-song', { args: { songId: 'song_one' } }))).toBe(true);
    expect(fn.activateSong).toHaveBeenCalledWith(0);
    songDataFor('song_two').analysis = {} as Analysis;
    fn.loadSong.mockClear();
    expect(await runShowFix(fix('load-song', { args: { songId: 'song_two' } }))).toBe(false);
    expect(fn.loadSong).not.toHaveBeenCalled();
  });

  it('settings actions: Output channels MUSIC, LTC SOURCE AUTO, SEND LTC TO the cable (device, then every channel)', async () => {
    useSettings.getState().replace({ ...defaultSettings(), outCh: 'left', tcOutSource: 'file', tcOutOn: true, tcOutDev: 'default', outDev: 'default', tcOutCh: '1' });
    expect(await runShowFix(fix('output-music'))).toBe(true);
    expect(S().outCh).toBe('music');
    expect(await runShowFix(fix('ltc-source-auto'))).toBe(true);
    expect(S().tcOutSource).toBe('auto');
    expect(await runShowFix(fix('ltc-to-cable', { args: { device: { id: 'cable1', name: 'Strukture TC Out' } } }))).toBe(true);
    expect(S()).toMatchObject({ tcOutDev: 'cable1', tcOutCh: 'both' });
    // LTC no longer shares the music's output: nothing to do
    expect(await runShowFix(fix('ltc-to-cable', { args: { device: { id: 'cable2', name: 'Other' } } }))).toBe(false);
    expect(S().tcOutDev).toBe('cable1');
    expect(await runShowFix(fix('output-music'))).toBe(false);
  });

  it('TURN ON ART-NET TIMECODE OUT [0.63.1]: Art-Net timecode out and a Generator on, to the computer TouchDesigner runs on — once', async () => {
    const { useTouchDesigner } = await import('./tdStore');
    const { outputEngineIndex } = await import('./timecode');
    useTouchDesigner.setState({ host: '192.168.1.20' });
    useTimecode.setState({ engines: DEFAULT_ENGINES().map((e) => ({ ...e, on: false })) });
    expect(S().anTcOut).toBe(false);
    const n = lines().length;
    expect(await runShowFix(fix('td-artnet-tc-on', { show: { panel: 'touchdesigner' } }), 'TouchDesigner waits for timecode StruKture does not send')).toBe(true);
    expect(S()).toMatchObject({ anTcOut: true, anHost: '192.168.1.20' });
    expect(outputEngineIndex()).toBeGreaterThanOrEqual(0);
    expect(fn.showInApp).toHaveBeenCalledWith({ panel: 'touchdesigner' });
    expect(lines().slice(n).map((e) => e.msg)).toEqual(['TD-ARTNET-TC-ON — TouchDesigner waits for timecode StruKture does not send']);
    // already sending: nothing to do
    expect(await runShowFix(fix('td-artnet-tc-on'))).toBe(false);
  });

  it('CANCEL LEARN, OPEN OSC COMMANDS', async () => {
    useApp.setState({ midiLearn: 'tempo' });
    expect(await runShowFix(fix('learn-off'))).toBe(true);
    expect(useApp.getState().midiLearn).toBeNull();
    expect(await runShowFix(fix('learn-off'))).toBe(false);
    expect(await runShowFix(fix('osc-incoming-view'))).toBe(true);
    expect(fn.setOscSource).toHaveBeenCalledWith('incoming');
    expect(fn.showInApp).toHaveBeenCalledWith({ panel: 'resolume' });
  });
});

describe('RE-OPEN MTC PORT', () => {
  it('with no Generator on nothing can open the port: it does nothing and the LOG says why — never "re-opened"', async () => {
    useSettings.getState().replace({ ...defaultSettings(), mtcOut: 'Port A' });
    useTimecode.setState({ engines: DEFAULT_ENGINES().map((en) => ({ ...en, on: false })) });
    const n = lines().length;
    expect(await runShowFix(fix('mtc-reopen'), 'MTC is not going out')).toBe(false);
    expect(fn.reopenMtcOut).not.toHaveBeenCalled();
    expect(lines().slice(n).map((e) => [e.level, e.msg])).toEqual([['info', 'MTC-REOPEN — no Generator engine is switched on, so the MTC port is not opened — switch one on in TIMECODE, and MTC opens its port with it']]);
    // a Generator on: it re-opens
    useTimecode.setState({ engines: DEFAULT_ENGINES() });
    expect(await runShowFix(fix('mtc-reopen'), 'MTC is not going out')).toBe(true);
    expect(fn.reopenMtcOut).toHaveBeenCalledTimes(1);
  });
});

describe('SWITCH ON A GENERATOR', () => {
  const engines = (patch: Record<number, Partial<TcEngine>>): TcEngine[] => DEFAULT_ENGINES().map((en, i) => ({ ...en, on: false, ...patch[i] }));
  it('switches on a Generator already in a slot; else turns the first slot that is off into one; never an input engine that is on', async () => {
    useTimecode.setState({ engines: engines({ 0: { src: 'MTC (MIDI device)', on: true }, 2: { src: 'Generator', on: false } }) });
    expect(await runShowFix(fix('generator-on'))).toBe(true);
    expect(useTimecode.getState().engines.map((e) => [e.src, e.on]).slice(0, 3)).toEqual([['MTC (MIDI device)', true], ['MTC', false], ['Generator', true]]);
    expect(await runShowFix(fix('generator-on'))).toBe(false);   // one is on now
    useTimecode.setState({ engines: engines({ 0: { src: 'LTC (audio in)', on: true }, 1: { src: 'Art-Net', on: true } }) });
    expect(await runShowFix(fix('generator-on'))).toBe(true);
    expect(useTimecode.getState().engines.map((e) => [e.src, e.on]).slice(0, 3)).toEqual([['LTC (audio in)', true], ['Art-Net', true], ['Generator', true]]);
    useTimecode.setState({ engines: DEFAULT_ENGINES().map((en) => ({ ...en, on: true, src: 'Art-Net' })) });
    expect(await runShowFix(fix('generator-on'))).toBe(false);
    expect(useTimecode.getState().engines.every((e) => e.src === 'Art-Net')).toBe(true);
  });
});

describe('while the transport plays', () => {
  it('the actions that restart the music, change the song, re-open the DJ network or start a heavy job refuse — whatever the button says', async () => {
    expect([...DISABLED_WHILE_PLAYING].sort()).toEqual(['decksync-adapter-auto', 'decksync-retry', 'ess-analyze-all', 'load-song', 'output-music', 'relink', 'tempo-unity', 'time-lyrics']);
    useTransport.setState({ playing: true, rateV: 110 });
    expect(await runShowFix(fix('tempo-unity'))).toBe(false);
    expect(fn.setRateV).not.toHaveBeenCalled();
    useTransport.setState({ loopOn: true });
    // a button marked disabledWhilePlaying refuses too
    expect(await runShowFix(fix('loop-off', { disabledWhilePlaying: 'Stop the transport first — it restarts the music.' }))).toBe(false);
    expect(await runShowFix(fix('loop-off'))).toBe(true);
    expect(fn.toggleLoop).toHaveBeenCalledTimes(1);
  });
});

describe('after a fix', () => {
  it('SHOW CHECK looks again at +800 ms, and at +3 s for the slow ones; the fix view is shown after the action', async () => {
    useTransport.setState({ loopOn: true });
    await runShowFix(fix('loop-off', { show: { panel: 'perform' } }));
    expect(fn.showCheckSoon.mock.calls).toEqual([[800]]);
    expect(fn.showInApp).toHaveBeenCalledWith({ panel: 'perform' });
    fn.showCheckSoon.mockClear();
    useSettings.getState().replace({ ...defaultSettings(), mtcOut: 'Port A' });
    await runShowFix(fix('mtc-reopen'));
    expect(fn.showCheckSoon.mock.calls).toEqual([[800], [3000]]);
    fn.showCheckSoon.mockClear();
    await runShowFix({ label: 'OPEN TIMECODE', help: 'Open the TIMECODE panel at its engines.', show: { panel: 'timecode' } });
    expect(fn.showCheckSoon.mock.calls).toEqual([[800]]);
  });
  it('there is no action that releases BLACKOUT', () => {
    expect(SHOW_ACTIONS.some((a) => /black/i.test(a))).toBe(false);
    expect(SHOW_ACTIONS).toHaveLength(25);                              // 0.63.1: td-artnet-tc-on
  });
});

describe('SHOW FOLDER', () => {
  it('shows the folder of a song.json the library cannot read in File Explorer; in the browser the LOG line says where it is', async () => {
    const DIR = 'C:\\StruKture\\Songs\\Night Drive';
    // the browser: nothing to call — the line names the folder, so the click is never answered by a success it did not have
    let n = lines().length;
    expect(await runShowFix(fix('reveal-folder', { label: 'SHOW FOLDER', args: { path: DIR } }), 'A song.json cannot be read')).toBe(false);
    expect(lines().slice(n).map((e) => e.msg)).toEqual([`SHOW FOLDER — the folder is ${DIR} — open it in File Explorer (this page cannot)`]);
    expect(fn.hostCalls).toEqual([]);
    // the desktop app: the host's revealPath, as Settings › REVEAL SONG LIBRARY calls it
    fn.native.v = true;
    try {
      n = lines().length;
      expect(await runShowFix(fix('reveal-folder', { label: 'SHOW FOLDER', args: { path: DIR } }), 'A song.json cannot be read')).toBe(true);
      expect(fn.hostCalls).toEqual([['revealPath', DIR]]);
      expect(lines().slice(n).map((e) => e.msg)).toEqual(['SHOW FOLDER — A song.json cannot be read']);
      // nothing named: nothing to do
      expect(await runShowFix(fix('reveal-folder', { label: 'SHOW FOLDER' }))).toBe(false);
    } finally { fn.native.v = false; fn.hostCalls.length = 0; }
  });
});

describe('a FILLER as the active entry [0.58.0 review]', () => {
  it('LOOP OFF switches a song\'s loop off itself: the transport refuses ↻ LOOP then, but switching it off sets no loop point', async () => {
    const { setTransportGuard } = await import('./clock');
    const { fillerTransportRefusal } = await import('./fillers');
    setTransportGuard((a) => (a === 'LOOP' ? 'a FILLER loops its own LOOP bars (its ⋯); loop points belong to songs' : null));
    try {
      useTransport.setState({ loopOn: true });
      const n = lines().length;
      expect(await runShowFix(fix('loop-off'), 'LOOP is on')).toBe(true);
      expect(useTransport.getState().loopOn).toBe(false);
      expect(fn.toggleLoop).not.toHaveBeenCalled();
      expect(lines().slice(n).map((e) => [e.level, e.msg])).toEqual([['info', 'LOOP-OFF — LOOP is on']]);
    } finally { setTransportGuard(fillerTransportRefusal); }
  });
});
