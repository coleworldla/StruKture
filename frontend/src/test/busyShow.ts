/**
 * Test-only: a show with everything SHOW CHECK looks at switched on, in the real stores [0.39.0] — timecode out on
 * every path and timecode in that chases, LTC in and out, user routes of every kind and source, TRANSPORT apps,
 * DECK SYNC with MIX and FOLLOW, Ableton Link, ESSENTIA LISTEN, a RESOLUME TIMELINE arrangement, NOTCH BRIDGE TEST
 * LIVE, the UNREAL BRIDGE with TEST LIVE [0.41.0], the SHOTZ BRIDGE [0.51.0], the TOUCHDESIGNER BRIDGE connected to a
 * component that runs on its own clock and holds a scene of a song no longer in the set list, the AudioSlice plugin, OSC COMMANDS › INCOMING, the MCP server, and every playback state that needs the
 * operator — most of it broken, so nearly every check gates in and many find something. BEAT GATES and LIVE OVERRIDE
 * [0.42.0]: an ON·BEAT route on the analysed songs, a MIDI NOTE route and one OVERRIDE standing (set in routeOverrides).
 *
 * It goes on top of the show the test made (two songs or more in the set list) and returns the undo for the stores
 * the test's own reset does not cover. `BUSY_HOST` answers the reads SHOW CHECK may make of the host.
 */
import { useApp } from '@/store/app';
import { defaultSettings, useSettings } from '@/settings/settings';
import { newTransportApp } from '@/settings/transportPresets';
import { songDataFor } from '@/engine/state';
import { DEFAULT_MAPPINGS, setMappings, type Mapping } from '@/engine/routing';
import { routeOverrides } from '@/engine/routeOverride';
import { DEFAULT_ENGINES, useTimecode } from '@/engine/timecode';
import { useMidi } from '@/engine/midi';
import { useTransport } from '@/engine/clock';
import { useStems } from '@/engine/stems';
import { usePerform } from '@/engine/perform';
import { useDeckSync } from '@/engine/deckSync';
import { useRealtime } from '@/engine/realtime';
import { parseLtcStatus, useLtcStatus } from '@/engine/ltcStatus';
import { useMcp } from '@/engine/mcpStore';
import { useNotch } from '@/engine/notchStore';
import { useResolumeTimeline } from '@/engine/resolumeTimeline';
import { useLibrary } from '@/engine/libraryStore';
import { useProject } from '@/engine/projectStore';
import { usePrefs } from '@/persist/prefs';
import { useEssentia } from '@/engine/essentia';
import { noteBridgeRtt, noteCapture, noteEssentia, noteFrame, noteOscInDropped, resetMachineHealthForTest } from '@/engine/machineHealth';
import { useUnreal } from '@/engine/unrealStore';
import { useUnrealLink } from '@/engine/unrealLink';
import { useBlender } from '@/engine/blenderStore';
import { useBlenderLink } from '@/engine/blenderLink';
import { goldenStatus } from '@/test/unrealHost';
import { useDisguise } from '@/engine/disguiseStore';
import { useShotzLink } from '@/engine/shotzBridgeLink';
import { useTouchDesigner } from '@/engine/tdStore';
import { useLightactApi } from '@/engine/lightactApiStore';
import { TD_PROTOCOL, type TdStatus } from '@/engine/tdProtocol';

const GiB = 1024 ** 3;

/**
 * What the host answers: one MIDI port each way, a sender that was refused, one adapter, every file gone — and [0.40.0]
 * every drive the show writes to on C:\ with 1.5 GiB free of 476 GiB, the processors 97 % busy over the minute.
 */
export function BUSY_HOST(name: string, args: unknown[] = []): unknown {
  if (name === 'timecodeListMtcDevices') return { inputs: [{ name: 'Port In' }], outputs: [{ name: 'Port Out' }] };
  if (name === 'oscListSenders') return [{ host: '10.0.0.9', port: 9000, msgsSent: 3, lastError: 'refused', lastErrorMs: Date.now() - 1000 }];
  if (name === 'netInterfaces') return [{ name: 'Ethernet', address: '192.168.1.5', prefix: 24, kind: 'ethernet', up: true }];
  if (name === 'fsStat') return { ok: true, exists: false };
  if (name === 'fsVolumes') return { ok: true, volumes: ((args[0] as string[] | undefined) ?? []).map((path) => ({ path, present: true, root: 'C:\\', label: 'Windows', kind: 'fixed', freeBytes: 1.5 * GiB, totalBytes: 476 * GiB })) };
  if (name === 'machineLoad') return { ok: true, cpu: { now: 0.99, avg10: 0.98, avg60: 0.97, peak60: 1, seconds: 60 }, cores: 8 };
  if (name === 'fsSpecialPaths') return { ok: true, defaultHome: 'C:\\Users\\busy\\Documents\\StruKture', localAppData: 'C:\\Users\\busy\\AppData\\Local' };
  return undefined;
}

/**
 * A minute of machine health with everything going wrong [0.40.0]: 12 s of streaming frames with two untagged 1.5 s
 * pauses while playing, 25 host answers of 500 ms, 12 incoming OSC messages dropped, the capture's stream losing 6
 * gaps after it settled, ESSENTIA LISTEN dropping a second of audio.
 */
function busyMachine(): void {
  const now = performance.now();
  resetMachineHealthForTest(now - 60_000);
  // a frame every 50 ms (t = the last one), and a pause of `ms` before the next
  let t = now - 50_000;
  noteFrame(t, true, true);
  const frames = (ms: number) => { for (const end = t + ms; t < end;) { t += 50; noteFrame(t, true, true); } };
  const pause = (ms: number) => { t += ms; noteFrame(t, true, true); };
  frames(5000); pause(1500);
  frames(5000); pause(1500);
  frames(2000);
  // the host answers, after the frames (no frame gap masks them)
  for (let k = 0; k < 25; k++) { const t0 = now - 30_000 + k * 400; noteBridgeRtt('timecodeSnapshot', t0, t0 + 500); }
  noteOscInDropped(12, now - 10_000);
  const snap = (discontinuities: number) => ({ active: true, deviceName: 'Capture In', levelDb: -20, analysisStreamGeneration: 1, discontinuities, queueOverflowDroppedFrames: 0, xruns: 0, callbackLoad: 0.5 });
  noteCapture(snap(0), now - 20_000);
  noteCapture(snap(6), now - 5_000);
  noteEssentia({ dropped: 0, generation: 1, sampleRate: 48000 }, now - 20_000);
  noteEssentia({ dropped: 48000, generation: 1, sampleRate: 48000 }, now - 5_000);
}

/**
 * The UNREAL BRIDGE on [0.41.0]: listening on an adapter Windows files as Public, its beacon on, TEST LIVE on with
 * StruKture Link paired and driving the panel but not drawing for 4 s, and every song baked before its lanes changed
 * (a stamp with no keys version is stale at once). The status is the golden one (scripts/tests/unreal_bridge_status.json).
 */
function busyUnreal(songIds: string[]): void {
  const g = goldenStatus();
  usePrefs.setState({ unrealBridge: { on: true, iface: '192.168.1.5', ifaceName: 'Ethernet 2', port: 47930, beacon: true, allowRouted: false } } as never);
  useUnrealLink.setState({ status: { ...g, running: true, interfaceCategory: 'public', primary: { ...g.primary!, fake: false, helloAgoSec: 0.4, appliedAgoMs: 4000 } } });
  useUnreal.setState({ live: true });
  for (const id of songIds) {
    songDataFor(id).unreal = {
      lanes: [], bake: {
        at: '2026-10-20T14:02:11Z', assetPath: '/Game/StruKture/StruKture_Busy', revision: '1', lanes: [], keysVersion: '', lanesKey: '', lanesVersion: '',
        fps: { num: 30, den: 1, df: false, label: '30' }, fpsChoice: 'project', startAt: 'song', moods: [], worstError: 0, gapToPlayback: null, frames: 600, audio: false,
      },
    };
  }
}

/** The BLENDER BRIDGE the same way [0.72.0]: TEST LIVE on, Blender connected and not moving, every song's bake stale. */
function busyBlender(songIds: string[]): void {
  const g = goldenStatus();
  usePrefs.setState({ blenderBridge: { on: true, iface: '192.168.1.5', ifaceName: 'Ethernet 2', port: 47980, beacon: true, allowRouted: false } } as never);
  useBlenderLink.setState({ status: { ...g, port: 47980, running: true, interfaceCategory: 'public', primary: { ...g.primary!, fake: false, helloAgoSec: 0.4, appliedAgoMs: 4000 } } });
  useBlender.setState({ live: true });
  for (const id of songIds) {
    const bake = songDataFor(id).unreal?.bake;
    if (bake) songDataFor(id).blender = { lanes: [], bake: { ...bake, assetPath: 'Stage' } };
  }
}

/** the SHOTZ BRIDGE on for the show network's adapter, not listening: another program holds its port [0.51.0] */
function busyShotz(): void {
  usePrefs.setState({ shotzBridge: { on: true, iface: '192.168.1.5', ifaceName: 'Ethernet 2', port: 47970, allowRouted: false } } as never);
  useShotzLink.setState({ status: { running: false, errorCode: 'port-in-use', error: 'port 47970 is already in use', port: 47970, interface: '192.168.1.5', interfaceName: 'Ethernet 2', interfaceCategory: 'private', adapterDown: false } as never });
}

/**
 * The TOUCHDESIGNER BRIDGE connected [Strukture Timeline]: the component on Clock Source Internal while StruKture sends
 * timecode, holding one scene of a song no longer in the set list; every song with a scene COMP and a lane bound by its
 * name, none of them baked.
 */
function busyTouchDesigner(songIds: string[]): void {
  for (const id of songIds) {
    songDataFor(id).touchdesigner = { sceneComp: `/project1/scenes/${id}`, target: '/project1/scene', bindings: [] };
    songDataFor(id).kfTracks = [...songDataFor(id).kfTracks, { id: `td_${id}`, name: '/project1/scene/geo1 › tx [0..1]', addr: '', color: '#ffffff', smooth: false, keys: [[0, 0, 'linear'], [8, 1, 'linear']] }];
  }
  const status: TdStatus = {
    ok: true, protocol: TD_PROTOCOL, component: 'Strukture Timeline 1.0', td: '2025.33230', project: 'northline_tour.toe', projectSaved: true, name: 'strukture_timeline', rate: 60,
    clock: { source: 'internal', state: 'INTERNAL', held: false, tc: null, fps: '30', seconds: 12, dropouts: 0 }, active: null, next: null,
    scenes: [{
      id: 'song_gone', name: 'Low Tide', order: 0, startTc: '02:00:00:00', startSec: 7200, length: 20, rate: 60, sceneComp: '/project1/scenes/low_tide', target: null,
      bakeVersion: 'x', bakedAt: '2026-12-13T10:00:00Z', baker: 'strukture.td-bake.1', worstError: 0, channels: 1, keys: 2, thumb: false, thumbAt: null, editedInTd: false, missing: ['c1'],
    }],
    overridden: [], status: 'Clock Source is Internal',
  };
  useTouchDesigner.setState({ connected: true, status, rev: 1 });
}

let seq = 0;
const route =(over: Partial<Mapping>): Mapping => ({ id: `busy${++seq}`, src: 'AN·ENERGY', curve: 'energy', color: '#ffffff', target: 'Wall', addr: `/busy/${seq}`, kind: 'OSC', on: true, songId: null, ...over });

/** Everything on, on top of the test's show; returns the undo. */
export function busyShow(): () => void {
  const stores = [useMidi, useTransport, useStems, usePerform, useDeckSync, useRealtime, useLtcStatus, useMcp, useNotch, useResolumeTimeline, useLibrary, usePrefs, useEssentia, useUnreal, useUnrealLink, useBlender, useBlenderLink, useDisguise, useShotzLink, useTouchDesigner, useLightactApi] as { getState(): unknown; setState(s: unknown, replace?: boolean): void }[];
  const saved = stores.map((s) => s.getState());
  const S = defaultSettings();
  useSettings.getState().replace({
    ...S, mtcOut: 'Port Gone', anTcOut: true, anHost: '10.0.0', tcOutOn: true, tcOutSource: 'file', tcOutDev: 'gone', outDev: 'gone-too', outCh: 'right',
    natOsc: true, autosave: false, tcAutoPlay: true, midiOut: 'None',
    dests: [{ on: true, name: 'Wall', host: '10.0.0.9', port: 'abc' }, { on: true, name: 'Floor', host: '172.16.0.4', port: '70000' }],
    transportApps: [newTransportApp('Timeline app', 'lightact', '10.0.0.20', '7000', true), newTransportApp('Half host', 'generic', '10.0', '9000', true)],
    deckSync: { ...S.deckSync, on: true, follow: true, mix: true, iface: '10.9.9.9', join: true },
    abletonLink: { ...S.abletonLink, on: true },
    essentia: { ...S.essentia, listen: true },
  });
  // ENG 2 MTC and ENG 3 LTC in, chasing (Auto-play); every song at the same TC offset, music on the left
  useTimecode.setState({ engines: DEFAULT_ENGINES().map((en, i) => (i === 1 ? { ...en, on: true, follow: true } : i === 2 ? { ...en, on: true } : en)) });
  const songs = useApp.getState().songs;
  useApp.setState({ midiLearn: 'tempo', songs: songs.map((s) => ({ ...s, tcOffset: '01:00:00:00', channel: 'left', fingerprint: { sha256: `sha_${s.id}`, size: 1, durationSec: 20 } })) });
  for (const s of songs) songDataFor(s.id).resolume = { schema: 1, deckId: 'deck_a', rows: [], placements: [{ id: 'clip_a' } as never], effectWindows: [], bindings: [] };
  // [0.42.0] ON·BEAT opens on every analysed song's beats (its own GATE); the kick plays a MIDI NOTE; the ESS·RMS route is overridden
  const overridden = route({ src: 'ESS·RMS', curve: 'ess:rms' });
  setMappings([
    ...DEFAULT_MAPPINGS(),
    route({ target: 'Nowhere', addr: ' /x' }), overridden, route({ src: 'DECK·LOW', curve: 'deck:low' }),
    route({ src: 'DECK ESS·RMS', curve: 'deckess:1:rms' }), route({ src: 'AS·KICK', curve: 'ext:audioslice.kick' }), route({ src: 'LYRIC', curve: 'lyric:word' }),
    route({ src: 'KF', curve: 'kf:gone' }), route({ kind: 'DMX', target: 'Rig', addr: 'Art-Net U3 · Ch 1' }), route({ kind: 'MIDI', target: 'Synth', addr: 'MIDI CC 20 · ch 1' }),
    route({ src: 'ON·BEAT', curve: 'on:beat' }), route({ src: 'AN·KICK', curve: 'kick', kind: 'MIDI', target: 'Drums', addr: 'MIDI NOTE 36 · ch 10' }),
  ]);
  const overrides = new Map(routeOverrides);
  routeOverrides.set(overridden.id, { value: 0.5, by: 'ui', at: Date.now(), wire: null });
  useMidi.setState({ map: { tempo: { type: 'cc', ch: 0, cc: 74 } } });
  useTransport.setState({ loopOn: true, loopA: 1, loopB: 5, rateV: 105 });
  useStems.setState({ solo: 'DRUMS' });
  usePerform.setState({ blackout: true });
  useDeckSync.setState({ snap: { state: 'running', running: true, enabled: true, joined: false, devices: [{}], decks: [] } as never, snapAt: performance.now() - 30000 });
  useRealtime.setState({ capturing: true, snapshot: { active: false, status: 'capture idle' } as never });
  useLtcStatus.setState({ ltc: parseLtcStatus({ state: 'offline', captureActive: true }) });
  usePrefs.setState({ mcpEnabled: true, mcpDev: true, oscInOn: true, audioslice: { on: true, listenPort: 9100 } } as never);
  useMcp.setState({ rev: 1, running: true, port: 47410 } as never);
  useNotch.setState({ live: true } as never);
  useResolumeTimeline.setState({ host: '10.0.0.7', status: { connected: true, connecting: false, armed: false, generation: 1, positionSec: 0, playing: false, error: '' }, live: false });
  useProject.setState({ dirty: true });
  // ESSENTIA LISTEN running at 120 % of real time, and a minute of this computer going wrong [0.40.0]
  useEssentia.setState({ enabled: true, cpu: 120 });
  busyUnreal(songs.map((s) => s.id));
  busyBlender(songs.map((s) => s.id));
  // DISGUISE BRIDGE [0.50.0]: LIVE and FOLLOW (API) on, Designer gone quiet (its bake check needs a read track: not in use here)
  useDisguise.setState({ connected: false, live: true, liveAt: 1, follow: 'api', rev: 1 } as never);
  // LIGHTACT API: the LightAct row's host is this computer, its LightAct has a project open with none of the songs
  useLightactApi.setState({ state: 'connected', project: { path: 'C:/Shows/Northline.la', name: 'Northline' }, timelines: [{ id: 2, name: 'No song of this set', duration: 600 }], own: ['10.0.0.20'] });
  busyShotz();
  busyTouchDesigner(songs.map((s) => s.id));
  busyMachine();
  return () => {
    stores.forEach((s, i) => s.setState(saved[i], true)); resetMachineHealthForTest();
    routeOverrides.clear();
    for (const [id, e] of overrides) routeOverrides.set(id, e);
  };
}
