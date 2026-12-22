import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

let standby = false;
vi.mock('./backupGate', async (orig) => ({ ...(await orig<typeof import('./backupGate')>()), isStandbyNow: () => standby }));

import { clearLog, logEntries } from '@/log/log';
import { setFileStore } from '@/persist/fs';
import { MemoryFileStore } from '@/persist/fsMemory';
import { useApp } from '@/store/app';
import { defaultSettings, useSettings } from '@/settings/settings';
import { fakeComp, fakeFloat, installTdHost, type FakeTd } from '@/test/tdHost';
import type { Analysis } from './analysis';
import { allSongData, E, setActiveSong, songDataFor, type KfTrack } from './state';
import { undo, undoDepth } from './notes';
import { useProject } from './projectStore';
import { TD_PROTOCOL, type TdPar, type TdScenePayload } from './tdProtocol';
import { base64Float32, TD_TARGET, tdSceneReference } from './tdBake';
import { captureSnapshot } from './lightactExport';
import { evaluateScalarSorted, snapshotConstant } from './parameterEvaluation';
import {
  bakeTdAll, bakeTdSong, connectTd, createTdLanes, disconnectTd, inspectTdOp, linkLane, plannedRemovals, previewInTd, removeTdScene, sendTdTimes, setSceneComp, setStartTc, setTarget,
  setTdSettings, setTdThumbnail, shortenTdLaneNames, tdBindings, tdRecord, tdSongStates, tdTimesDiffer, TdLiveError, unlinkLane, useTouchDesigner,
} from './tdStore';
import { setMoods, trackKey } from './moods';
import { tdPreviewOf, tdStartSec } from './tdBridge';

const fakeAnalysis = (dur: number): Analysis => ({ dur, beatDur: 0.5, bpm: 120, beats: [0], downbeats: [0], sections: [], totalBeats: dur * 2 } as unknown as Analysis);
const tdLog = () => logEntries().filter((e) => e.src === 'touchdesigner').map((e) => e.msg);
const lanes = (): KfTrack[] => [
  { id: 'k1', name: 'geo1 › tx [-2..2]', addr: '', color: '#fff', smooth: false, keys: [[0, 0, 'linear'], [8, 1, 'smooth'], [16, 0.25, 'stepped'], [24, 0.75, 'linear']] },
  { id: 'k2', name: 'geo1 › display', addr: '', color: '#fff', smooth: false, keys: [[0, 0.2, 'stepped'], [10, 0.8, 'stepped']] },
  { id: 'k3', name: 'Speed', addr: '', color: '#fff', smooth: false, keys: [[0, 0.5]] },
];
let host: FakeTd;
const ids: string[] = [];

function addSong(name: string, sha: string, tc: string, opened = true): string {
  const i = useApp.getState().addSong({ name, dur: 20, bpm: 120, nEv: 0, source: `C:/Music/${name}.wav`, tcOffset: tc, fingerprint: { sha256: sha.repeat(64), size: 1, durationSec: 20 } }, { activate: false });
  const id = useApp.getState().songs[i].id;
  const d = songDataFor(id);
  if (opened) d.analysis = fakeAnalysis(20);
  d.kfTracks = lanes();
  d.paramGroups = [];
  d.touchdesigner = { sceneComp: `/project1/scenes/${name.toLowerCase().replace(/ /g, '_')}`, target: '/project1/scene', bindings: [] };
  return id;
}

function inspectable(): void {
  const text: TdPar = { ...fakeFloat('label'), style: 'Str', kind: null, drivable: false, reason: 'a text parameter takes words, not a number' };
  const toggle: TdPar = { ...fakeFloat('display'), style: 'Toggle', kind: 'toggle' };
  const menu: TdPar = { ...fakeFloat('mode'), style: 'Menu', kind: 'menu', menuNames: ['calm', 'build', 'drop'], menuLabels: ['Calm', 'Build', 'Drop'] };
  host.ops.set('/project1/scene', fakeComp('/project1/scene', [fakeFloat('opacity')], [{ path: '/project1/scene/geo1', name: 'geo1', type: 'geometryCOMP' }]));
  host.ops.set('/project1/scene/geo1', fakeComp('/project1/scene/geo1', [fakeFloat('tx', { normMin: -5, normMax: 5 }), toggle, menu, text], []));
  host.ops.set('/project1/scenes/paper_moons', fakeComp('/project1/scenes/paper_moons'));
}

beforeEach(() => {
  standby = false;
  clearLog();
  setFileStore(new MemoryFileStore());
  useSettings.setState({ set: { ...defaultSettings(), fps: '30' } });
  useApp.setState({ songs: [], activeSong: 0 });
  allSongData().clear();
  setActiveSong(null);
  host = installTdHost();
  inspectable();
  setTdSettings({ host: '127.0.0.1', port: 47940, pin: '', autoConnect: false });
  useTouchDesigner.setState({ connected: false, status: null, error: '', busy: null, progress: null, selected: null, inspects: {}, thumbs: {}, lastBake: null, lastBakeAll: null });
  ids.length = 0;
  ids.push(addSong('Paper Moons', 'a', '01:00:00:00'), addSong('Night Signal', 'b', '01:05:00:00'), addSong('Glass Harbor', 'c', '01:10:00:00'));
  setActiveSong(ids[0]);
});
afterEach(() => { disconnectTd(); host.uninstall(); vi.useRealTimers(); });

describe('TOUCHDESIGNER BRIDGE store — CONNECT', () => {
  it('connect fills status and polls', async () => {
    vi.useFakeTimers();
    const st = await connectTd();
    expect(st.rate).toBe(60);
    expect(useTouchDesigner.getState().connected).toBe(true);
    expect(useTouchDesigner.getState().status?.component).toMatch(/Strukture Timeline/);
    expect(tdLog()[0]).toMatch(/^CONNECT — Strukture Timeline 1\.0 in TouchDesigner 2025\.33230 · 60 fps/);
    const before = host.requests.filter((r) => r.url.includes('/status')).length;
    await vi.advanceTimersByTimeAsync(1600);
    expect(host.requests.filter((r) => r.url.includes('/status')).length).toBeGreaterThanOrEqual(before + 3);
  });

  it('three missed polls disconnect with a message', async () => {
    vi.useFakeTimers();
    await connectTd();
    host.down();
    await vi.advanceTimersByTimeAsync(1000);
    expect(useTouchDesigner.getState().connected).toBe(true);
    await vi.advanceTimersByTimeAsync(600);
    expect(useTouchDesigner.getState().connected).toBe(false);
    expect(useTouchDesigner.getState().error).toBe('TouchDesigner stopped answering');
    expect(tdLog().some((m) => /TouchDesigner stopped answering/.test(m))).toBe(true);
    // it comes back on its own
    host.up();
    await vi.advanceTimersByTimeAsync(600);
    expect(useTouchDesigner.getState().connected).toBe(true);
  });

  it('every connect reads the bound operators, so a scene COMP or operator deleted in TouchDesigner shows', async () => {
    await connectTd();
    await vi.waitFor(() => expect(Object.keys(useTouchDesigner.getState().inspects)).toEqual(expect.arrayContaining(['/project1/scene', '/project1/scene/geo1'])));
    expect(tdBindings(ids[0]).rows.every((r) => !r.problem)).toBe(true);
    disconnectTd();
    host.ops.delete('/project1/scene/geo1');
    host.ops.set('/project1/scene', fakeComp('/project1/scene', [fakeFloat('opacity')], []));
    await connectTd();
    await vi.waitFor(() => expect(useTouchDesigner.getState().inspects['/project1/scene/geo1']).toBeUndefined());
    expect(tdBindings(ids[0]).rows.map((r) => r.problem)).toEqual(['no-op', 'no-op']);
  });

  it('a HOST typed with :port sets the PORT; a model\'s connect leaves AUTO CONNECT as it was', async () => {
    setTdSettings({ host: '10.0.0.5:47941' });
    expect(useTouchDesigner.getState()).toMatchObject({ host: '10.0.0.5', port: 47941 });
    setTdSettings({ host: '127.0.0.1', port: 47940 });
    await connectTd(false, { byModel: true });
    expect(useTouchDesigner.getState().autoConnect).toBe(false);
  });

  it('polls during a long bake do not count as misses', async () => {
    vi.useFakeTimers();
    await connectTd();
    useTouchDesigner.setState({ busy: 'bake' });
    host.down();
    await vi.advanceTimersByTimeAsync(3000);
    expect(useTouchDesigner.getState().connected).toBe(true);
    useTouchDesigner.setState({ busy: null });
    await vi.advanceTimersByTimeAsync(3000);
    expect(useTouchDesigner.getState().connected).toBe(false);
  });

  // [0.64.0] an answer (or a failure) that was on its way when the connection ended says nothing about the next one
  it('DISCONNECT with a status poll on its way stays disconnected, whether that poll answers or fails, and writes nothing', async () => {
    vi.useFakeTimers();
    for (const late of ['answers', 'fails'] as const) {
      host.up();
      useProject.setState({ dirty: false, started: true, loading: false });
      await connectTd();
      let release: () => void = () => undefined;
      host.intercept('status', () => new Promise<void>((r) => { release = r; }));
      await vi.advanceTimersByTimeAsync(600);
      disconnectTd();
      const sent = host.requests.length;
      if (late === 'fails') host.down();
      host.intercept('status', null);
      release();
      await vi.advanceTimersByTimeAsync(5000);
      expect(useTouchDesigner.getState()).toMatchObject({ connected: false, autoConnect: false, error: '' });
      expect(host.requests.length).toBe(sent);
      expect(tdLog().filter((m) => /answers again|stopped answering/.test(m))).toEqual([]);
    }
    useProject.setState({ started: false });
  });

  it('DISCONNECT while CONNECT waits for its answer calls that CONNECT off: no connection, no AUTO CONNECT, no poll', async () => {
    vi.useFakeTimers();
    let release: () => void = () => undefined;
    host.intercept('status', () => new Promise<void>((r) => { release = r; }));
    const waiting = connectTd().then(() => 'connected', (e: Error) => e.message);
    await vi.advanceTimersByTimeAsync(10);
    disconnectTd();
    host.intercept('status', null);
    release();
    await vi.advanceTimersByTimeAsync(3000);
    expect(await waiting).toMatch(/called off/);
    expect(useTouchDesigner.getState()).toMatchObject({ connected: false, autoConnect: false, busy: null, error: '' });
    expect(host.requests).toHaveLength(1);
  });

  it('DISCONNECT and CONNECT again while a poll is still on its way leaves one poll running, and the next DISCONNECT ends it', async () => {
    vi.useFakeTimers();
    await connectTd();
    let release: () => void = () => undefined;
    host.intercept('status', () => new Promise<void>((r) => { release = r; }));
    await vi.advanceTimersByTimeAsync(600);
    disconnectTd();
    host.intercept('status', null);
    await connectTd();
    release();
    await vi.advanceTimersByTimeAsync(0);
    const polls = () => host.requests.filter((r) => r.url.includes('/status')).length;
    const n = polls();
    await vi.advanceTimersByTimeAsync(5000);
    expect(polls() - n).toBe(10);
    disconnectTd();
    const stopped = host.requests.length;
    await vi.advanceTimersByTimeAsync(5000);
    expect(host.requests.length).toBe(stopped);
    expect(useTouchDesigner.getState().connected).toBe(false);
  });

  it('another HOST or PORT while the old one still owes an answer: that answer is dropped, and the new one is asked at once', async () => {
    vi.useFakeTimers();
    await connectTd();
    let release: () => void = () => undefined;
    host.intercept('status', (req) => (req.url.includes(':47940') ? new Promise<void>((r) => { release = r; }) : undefined));
    await vi.advanceTimersByTimeAsync(600);
    setTdSettings({ port: 47941 });
    release();
    await vi.advanceTimersByTimeAsync(0);
    expect(useTouchDesigner.getState()).toMatchObject({ connected: false, status: null });
    // (the next old answer never comes: the new port does not wait for it)
    setTdSettings({ port: 47940 });
    await vi.advanceTimersByTimeAsync(600);
    setTdSettings({ port: 47941 });
    await vi.advanceTimersByTimeAsync(600);
    expect(useTouchDesigner.getState().connected).toBe(true);
    expect(host.requests.at(-1)?.url).toContain(':47941');
  });

  it('a PIN set in the settings goes to a TouchDesigner on this computer too; a local PIN refusal says to enter it', async () => {
    host.pin = '4821';
    await expect(connectTd()).rejects.toThrow('TouchDesigner listens on all adapters: enter its PIN');
    expect(useTouchDesigner.getState().error).toBe('TouchDesigner listens on all adapters: enter its PIN');
    setTdSettings({ pin: '4821' });
    await connectTd();
    expect(host.requests[host.requests.length - 1].headers?.['X-Strukture-Pin']).toBe('4821');
  });
});

describe('TOUCHDESIGNER BRIDGE store — songs, Start TC, lanes', () => {
  it('setStartTc writes the set-list TC offset', () => {
    setStartTc(ids[1], '01:06:30;15');
    expect(useApp.getState().songs[1].tcOffset).toBe('01:06:30:15');
    expect(tdLog()[0]).toBe('START TC — Night Signal at 01:06:30:15');
  });

  it('SCENE COMP and TARGET take absolute paths only', async () => {
    expect(() => setSceneComp(ids[0], 'scenes/paper_moons')).toThrow(/full TouchDesigner path from the root/);
    await expect(setTarget(ids[0], 'scene')).rejects.toThrow(/full TouchDesigner path from the root/);
    expect(tdRecord(ids[0])!.sceneComp).toBe('/project1/scenes/paper_moons');
  });

  it('setStartTc refuses frame 30 at 30 fps', () => {
    expect(() => setStartTc(ids[1], '01:06:30:30')).toThrow('START TC must be HH:MM:SS:FF at 30');
    expect(() => setStartTc(ids[1], '1:6:30')).toThrow('START TC must be HH:MM:SS:FF at 30');
    expect(useApp.getState().songs[1].tcOffset).toBe('01:05:00:00');
  });

  it('createTdLanes makes short-named, LINKED lanes in one undo step and refuses a text par', async () => {
    await connectTd();
    await setTarget(ids[0], '/project1/scene');
    await inspectTdOp('/project1/scene/geo1');
    const depth = undoDepth();
    E.kfTracks.length = 0;
    const made = createTdLanes(ids[0], 'geo1', ['tx', 'mode', 'label', 'display']);
    // geo1 is not in the scene COMP: by its path under the TARGET, never absolute, never a range
    expect(made.created.map((c) => c.name)).toEqual(['geo1 › tx', 'geo1 › mode', 'geo1 › display']);
    expect(made.skipped).toEqual([{ par: 'label', why: 'a text parameter takes words, not a number' }]);
    expect(tdRecord(ids[0])!.bindings.map((b) => [b.laneId, b.op, b.par, b.kind, b.lo, b.hi, b.menu ?? null])).toEqual([
      [made.created[0].laneId, '/project1/scene/geo1', 'tx', 'float', -5, 5, null],
      [made.created[1].laneId, '/project1/scene/geo1', 'mode', 'menu', 0, 2, ['calm', 'build', 'drop']],
      [made.created[2].laneId, '/project1/scene/geo1', 'display', 'toggle', 0, 1, null],
    ]);
    expect(tdBindings(ids[0]).rows.map((r) => r.from)).toEqual(['saved', 'saved', 'saved']);
    expect(undoDepth()).toBe(depth + 1);
    expect(E.kfTracks.map((t) => t.keys[0])).toEqual([[0, 0, 'linear'], [0, 1 / 6, 'stepped'], [0, 0.25, 'stepped']]);
    expect(tdLog().some((m) => m === 'CREATE LANES — skipped label: a text parameter takes words, not a number')).toBe(true);
    expect(() => createTdLanes(ids[0], 'geo1', ['label'])).toThrow(/label: a text parameter takes words/);
    undo();
    expect(E.kfTracks).toEqual([]);
  });

  it('CREATE LANES from the scene COMP: "<scene> › <label>", "<scene> › <path> › <label>"; a taken name gets the par\'s name; a driven par is skipped; each name binds back', async () => {
    await connectTd();
    const sc = '/project1/scenes/paper_moons';
    host.ops.set(sc, fakeComp(sc, [fakeFloat('hue', { label: 'Hue' }), fakeFloat('tx', { label: 'Translate', normMin: -1 }), fakeFloat('ty', { label: 'Translate' })], [{ path: `${sc}/noise`, name: 'noise', type: 'noiseTOP' }]));
    host.ops.set(`${sc}/noise`, fakeComp(`${sc}/noise`, [fakeFloat('period', { label: 'Period', normMax: 4 })]));
    for (const p of [sc, `${sc}/noise`, '/project1/scene', '/project1/scene/geo1']) await inspectTdOp(p);
    // a lane of the song's own already has the name the Hue lane would get, LINKED to something else
    songDataFor(ids[0]).kfTracks.push({ id: 'k9', name: 'paper_moons › Hue', addr: '', color: '#fff', smooth: false, keys: [[0, 0.5]] });
    linkLane(ids[0], 'k9', '/project1/scene', 'opacity');
    const a = createTdLanes(ids[0], sc, ['hue', 'tx', 'ty']);
    expect(a.created.map((c) => c.name)).toEqual(['paper_moons › Hue (hue)', 'paper_moons › Translate (tx)', 'paper_moons › Translate (ty)']);
    const b = createTdLanes(ids[0], `${sc}/noise`, ['Period']);
    expect(b.created.map((c) => [c.name, c.op, c.par])).toEqual([['paper_moons › noise › Period', `${sc}/noise`, 'period']]);
    expect(tdLog()).toContain(`CREATE LANES — 1 in Paper Moons: paper_moons › noise › Period → ${sc}/noise › period`);
    // a parameter a lane drives already (geo1 › tx [-2..2], by its name) is not made twice
    expect(() => createTdLanes(ids[0], 'geo1', ['tx'])).toThrow('nothing to make — tx: the lane geo1 › tx [-2..2] drives it already');
    // UNLINKed, each short name still binds by itself to the same parameter
    const made = [...a.created, ...b.created];
    for (const c of made) unlinkLane(ids[0], c.laneId);
    expect(tdBindings(ids[0]).rows.filter((r) => made.some((c) => c.laneId === r.lane.id)).map((r) => [r.from, r.binding.op, r.binding.par, r.binding.lo, r.binding.hi, r.problem])).toEqual([
      ['name', sc, 'hue', 0, 1, undefined], ['name', sc, 'tx', -1, 1, undefined], ['name', sc, 'ty', 0, 1, undefined], ['name', `${sc}/noise`, 'period', 0, 4, undefined],
    ]);
  });

  it('SHORTEN LANE NAMES: old lanes keep their bindings, stored, and take short names — the bake after is the same channels, keys and values; one undo step', async () => {
    const sc = '/project1/scenes/paper_moons';
    host.ops.set(sc, fakeComp(sc, [fakeFloat('hue', { label: 'Hue', normMax: 3 })]));
    const kf = songDataFor(ids[0]).kfTracks;
    kf.push(
      { id: 'k4', name: '/project1/scene › opacity [0..0.5]', addr: '', color: '#fff', smooth: false, keys: [[0, 0, 'linear'], [16, 1, 'linear']] },
      { id: 'k5', name: `${sc} › hue [0..2]`, addr: '', color: '#fff', smooth: false, keys: [[0, 1, 'linear'], [12, 0.25, 'smooth']] },
    );
    await connectTd();
    expect((await bakeTdSong(ids[0])).ok).toBe(true);
    const channels = () => host.scenes.get(ids[0])!.channels.map(({ lane: _lane, ...c }) => c);
    const before = channels();
    expect(before.map((c) => [c.op, c.par, c.kind])).toEqual([['/project1/scene/geo1', 'tx', 'float'], ['/project1/scene/geo1', 'display', 'toggle'], ['/project1/scene', 'opacity', 'float'], [sc, 'hue', 'float']]);
    const depth = undoDepth();
    const r = await shortenTdLaneNames(ids[0]);
    expect(r.renamed.map((x) => [x.from, x.to])).toEqual([['geo1 › tx [-2..2]', 'geo1 › tx'], ['/project1/scene › opacity [0..0.5]', 'scene › opacity'], [`${sc} › hue [0..2]`, 'paper_moons › Hue']]);
    expect(r.linked).toEqual(['geo1 › display']);
    expect(kf.map((t) => t.name)).toEqual(['geo1 › tx', 'geo1 › display', 'Speed', 'scene › opacity', 'paper_moons › Hue']);
    expect(undoDepth()).toBe(depth + 1);
    // each binding as it bound by its name: range, kind
    expect(tdRecord(ids[0])!.bindings.map((b) => [b.laneId, b.op, b.par, b.kind, b.lo, b.hi])).toEqual([
      ['k1', '/project1/scene/geo1', 'tx', 'float', -2, 2], ['k4', '/project1/scene', 'opacity', 'float', 0, 0.5], ['k5', sc, 'hue', 'float', 0, 2], ['k2', '/project1/scene/geo1', 'display', 'toggle', 0, 1],
    ]);
    expect(tdLog()).toContain(`SHORTEN LANE NAMES — Paper Moons: geo1 › tx [-2..2] → geo1 › tx, /project1/scene › opacity [0..0.5] → scene › opacity, ${sc} › hue [0..2] → paper_moons › Hue · 1 kept their names, now LINKED`);
    // the same bake under the new names
    expect((await bakeTdSong(ids[0])).ok).toBe(true);
    expect(channels()).toEqual(before);
    expect(host.scenes.get(ids[0])!.channels.map((c) => c.lane)).toEqual(['geo1 › tx', 'geo1 › display', 'scene › opacity', 'paper_moons › Hue']);
    // again: nothing to do
    expect(await shortenTdLaneNames(ids[0])).toEqual({ renamed: [], linked: [], skipped: [] });
    expect(tdLog()).toContain('SHORTEN LANE NAMES — nothing to shorten in Paper Moons');
    // undo gives the names back; the stored bindings bind the same
    undo();
    expect(E.kfTracks.map((t) => t.name)).toEqual(['geo1 › tx [-2..2]', 'geo1 › display', 'Speed', '/project1/scene › opacity [0..0.5]', `${sc} › hue [0..2]`]);
    expect(tdBindings(ids[0]).rows.map((x) => [x.binding.par, x.binding.lo, x.binding.hi])).toEqual([['tx', -2, 2], ['display', 0, 1], ['opacity', 0, 0.5], ['hue', 0, 2]]);
  });

  it('SHORTEN LANE NAMES leaves a lane whose operator TouchDesigner does not list, and a short name another lane has gets the par\'s name', async () => {
    const kf = songDataFor(ids[0]).kfTracks;
    kf.push({ id: 'k6', name: 'geo9 › tx', addr: '', color: '#fff', smooth: false, keys: [[0, 0]] }, { id: 'k7', name: 'geo1 › tx', addr: '', color: '#fff', smooth: false, keys: [[0, 0]] });
    await connectTd();
    await inspectTdOp('/project1/scene');
    linkLane(ids[0], 'k7', '/project1/scene', 'opacity');
    const r = await shortenTdLaneNames(ids[0]);
    expect(r.renamed.map((x) => [x.from, x.to])).toEqual([['geo1 › tx [-2..2]', 'geo1 › tx (tx)']]);
    expect(r.skipped).toEqual([{ lane: 'geo9 › tx', reason: 'TouchDesigner has no operator /project1/scene/geo9' }]);
    expect(kf.find((t) => t.id === 'k6')!.name).toBe('geo9 › tx');
    // the renamed lane keeps driving tx; the one LINKED under a name of its own is not touched
    expect(tdBindings(ids[0]).rows.find((x) => x.lane.id === 'k1')!.binding).toMatchObject({ op: '/project1/scene/geo1', par: 'tx', lo: -2, hi: 2 });
    expect(kf.find((t) => t.id === 'k7')!.name).toBe('geo1 › tx');
  });

  it('linkLane saves a binding with the parameter’s kind and range; a text parameter is refused', async () => {
    await connectTd();
    await setTarget(ids[0], '/project1/scene');
    expect(useTouchDesigner.getState().inspects['/project1/scene']?.children).toHaveLength(1);
    await inspectTdOp('/project1/scene/geo1');
    const b = linkLane(ids[0], 'k3', 'geo1', 'mode');
    expect(b).toMatchObject({ laneId: 'k3', op: '/project1/scene/geo1', par: 'mode', kind: 'menu', lo: 0, hi: 2, menu: ['calm', 'build', 'drop'] });
    expect(tdRecord(ids[0])?.bindings).toHaveLength(1);
    expect(() => linkLane(ids[0], 'k3', 'geo1', 'label')).toThrow(/a text parameter takes words/);
  });
});

describe('TOUCHDESIGNER BRIDGE store — BAKE', () => {
  it('bakeTdSong sends keys, verifies and stamps BAKED', async () => {
    await connectTd();
    const r = await bakeTdSong(ids[0]);
    expect(r.ok).toBe(true);
    expect(r.channels).toBe(2);
    expect(r.verified!.samples).toBe(20 * 60 + 1);                      // every frame of a 20 s song
    expect(r.verified!.maxDifference).toBeLessThanOrEqual(TD_TARGET);
    const p = host.scenes.get(ids[0])!;
    expect(p.scene).toMatchObject({ name: 'Paper Moons', order: 0, startTc: '01:00:00:00', startSec: 3600, fps: '30', rate: 60, length: 20, sceneComp: '/project1/scenes/paper_moons', target: '/project1/scene' });
    expect(p.channels.map((c) => [c.id, c.op, c.par, c.kind, c.lane])).toEqual([['c1', '/project1/scene/geo1', 'tx', 'float', 'geo1 › tx [-2..2]'], ['c2', '/project1/scene/geo1', 'display', 'toggle', 'geo1 › display']]);
    expect(p.channels[1].keys.map((k) => k[1])).toEqual([0, 1, 1]);
    const stamp = tdRecord(ids[0])!.bake!;
    expect(stamp).toMatchObject({ version: p.scene.bakeVersion, channels: 2, startTc: '01:00:00:00', verified: true });
    expect(tdSongStates()[ids[0]]).toBe('BAKED');
    expect(tdSongStates()[ids[1]]).toBe('NOT BAKED');
    expect(tdLog()).toContain(`baked Paper Moons — 2 channels, ${r.keys} keys, worst ${r.worstError.toExponential(1)}`);
    expect(r.warnings).toBeUndefined();
  });

  it('what TouchDesigner noticed about a scene it took is in the bake report and the LOG; the scene is BAKED all the same', async () => {
    await connectTd();
    host.replyWarnings = ['out1 renders at 1280×720, the output at 1920×1080: it is scaled'];
    const r = await bakeTdSong(ids[0]);
    expect(r.ok).toBe(true);
    expect(r.warnings).toEqual(['out1 renders at 1280×720, the output at 1920×1080: it is scaled']);
    expect(useTouchDesigner.getState().lastBake!.warnings).toEqual(r.warnings);
    expect(tdLog()).toContain('BAKE Paper Moons — TouchDesigner: out1 renders at 1280×720, the output at 1920×1080: it is scaled');
    expect(tdSongStates()[ids[0]]).toBe('BAKED');
    // a scene of no lanes too
    songDataFor(ids[1]).kfTracks = [];
    expect((await bakeTdSong(ids[1])).warnings).toEqual(r.warnings);
  });

  it('a lane over target bakes nothing and names the lane', async () => {
    await connectTd();
    host.ops.get('/project1/scene/geo1')!.pars.push(fakeFloat('seed', { normMin: 1e6, normMax: 1e6 + 1 }));
    songDataFor(ids[0]).kfTracks.push({ id: 'k4', name: 'geo1 › seed [1000000..1000001]', addr: '', color: '#fff', smooth: false, keys: [[0, 0, 'linear'], [16, 1, 'linear']] });
    const r = await bakeTdSong(ids[0]);
    expect(r.ok).toBe(false);
    expect(r.refused.map((x) => x.lane)).toEqual(['geo1 › seed [1000000..1000001]']);
    expect(r.error).toMatch(/^geo1 › seed \[1000000\.\.1000001\]: TouchDesigner/);
    expect(host.scenes.size).toBe(0);
    expect(host.requests.some((q) => q.url.includes('/scene'))).toBe(false);
  });

  it('a lane TouchDesigner cannot take is left out: the rest plays, the scene is INCOMPLETE (never BAKED) and names it', async () => {
    await connectTd();
    songDataFor(ids[0]).kfTracks.push({ id: 'k4', name: 'geo1 › ty', addr: '', color: '#fff', smooth: false, keys: [[0, 0, 'linear'], [8, 1, 'linear']] });
    const r = await bakeTdSong(ids[0]);
    expect(r.ok).toBe(false);
    expect(r.refused).toEqual([{ lane: 'geo1 › ty', reason: '/project1/scene/geo1 has no parameter ty' }]);
    expect(r.error).toMatch(/^1 bound lane was left out, so TouchDesigner plays Paper Moons without it \(INCOMPLETE\): geo1 › ty: /);
    // the rest went over and was read back
    expect(host.scenes.get(ids[0])!.channels.map((c) => c.lane)).toEqual(['geo1 › tx [-2..2]', 'geo1 › display']);
    expect(r.verified!.maxDifference).toBeLessThanOrEqual(TD_TARGET);
    expect(tdRecord(ids[0])!.bake).toMatchObject({ verified: false, leftOut: [{ lane: 'geo1 › ty' }], lanes: { c1: 'geo1 › tx [-2..2]', c2: 'geo1 › display' } });
    expect(tdSongStates()[ids[0]]).toBe('INCOMPLETE');
    expect(useTouchDesigner.getState().actionError?.text).toBe(r.error);
    expect(tdLog()).toContain(`BAKE Paper Moons — ${r.error}`);
    // the lane taken out: the next bake is complete
    songDataFor(ids[0]).kfTracks.pop();
    expect((await bakeTdSong(ids[0])).ok).toBe(true);
    expect(tdSongStates()[ids[0]]).toBe('BAKED');
  });

  it('a song with a scene and no linked lane bakes a scene of no lanes: its COMP switches on', async () => {
    await connectTd();
    // the open song's lanes, in place
    const tracks = songDataFor(ids[0]).kfTracks;
    tracks.splice(0, tracks.length, { id: 'k3', name: 'Speed', addr: '', color: '#fff', smooth: false, keys: [[0, 0.5]] });
    expect(tdSongStates()[ids[0]]).toBe('NO LANES');
    const r = await bakeTdSong(ids[0]);
    expect(r).toMatchObject({ ok: true, channels: 0, keys: 0, verified: null });
    expect(host.scenes.get(ids[0])).toMatchObject({ channels: [], scene: { sceneComp: '/project1/scenes/paper_moons', startTc: '01:00:00:00' } });
    expect(host.requests.some((q) => q.url.includes('/verify'))).toBe(false);
    expect(tdLog()).toContain('baked Paper Moons — no lane is linked: its scene COMP /project1/scenes/paper_moons switches on from its Start TC');
    // the state chip keeps saying there is nothing to animate
    expect(tdSongStates()[ids[0]]).toBe('NO LANES');
  });

  it('a scene ends where the set list ends the song: at the next song\'s Start TC, even when that song has no scene', async () => {
    await connectTd();
    // Night Signal starts 15 s into Paper Moons' 20 s, and has no scene
    setStartTc(ids[1], '01:00:15:00');
    setSceneComp(ids[1], '');
    await bakeTdSong(ids[0]);
    expect(host.scenes.get(ids[0])!.scene.length).toBe(15);
    expect(tdSongStates()[ids[0]]).toBe('BAKED');
    // the next song moves on: TouchDesigner's length is the set list's no more — SEND TIMES sends it, no bake
    setStartTc(ids[1], '01:00:18:00');
    expect(tdSongStates()[ids[0]]).toBe('STALE');
    expect(tdTimesDiffer()[ids[0]]).toEqual({ length: [15, 18] });
    const scenesBefore = host.requests.filter((q) => q.url.endsWith('/scene')).length;
    await sendTdTimes();
    expect(host.scenes.get(ids[0])!.scene.length).toBe(18);
    expect(host.requests.filter((q) => q.url.endsWith('/scene')).length).toBe(scenesBefore);
    expect(tdSongStates()[ids[0]]).toBe('BAKED');
  });

  it('MOODS are never baked: a fader ride or a mood on a bound lane leaves the scene BAKED and the keys as the song keeps them', async () => {
    await connectTd();
    await bakeTdSong(ids[0]);
    const keys = host.scenes.get(ids[0])!.channels[0].keys;
    const tx = songDataFor(ids[0]).kfTracks[0];
    setMoods([{ id: 'm1', name: 'Low Tide', color: '#fff', weight: 0.8, mods: { [trackKey(tx)]: { gain: 0.5, offset: 0.1, invert: true } } }]);
    expect(tdSongStates()[ids[0]]).toBe('BAKED');
    setMoods([{ id: 'm1', name: 'Low Tide', color: '#fff', weight: 0.2, mods: { [trackKey(tx)]: { gain: 0.5, offset: 0.1, invert: true } } }]);
    expect(tdSongStates()[ids[0]]).toBe('BAKED');
    await bakeTdSong(ids[0]);
    expect(host.scenes.get(ids[0])!.channels[0].keys).toEqual(keys);
    setMoods([]);
  });

  it('while TouchDesigner plays the show a bake waits for confirmLive, and says why', async () => {
    await connectTd();
    host.clock = { ...host.clock, state: 'LOCKED', held: false, tc: '01:00:05:00' };
    const err = await bakeTdSong(ids[0]).catch((e) => e);
    expect(err).toBeInstanceOf(TdLiveError);
    expect(err.code).toBe('LIVE');
    expect(err.message).toMatch(/^TouchDesigner is playing the show — show timecode runs \(LOCKED at 01:00:05:00\): a bake holds TouchDesigner's main thread .* drop frames/);
    expect(host.scenes.size).toBe(0);
    expect(useTouchDesigner.getState().busy).toBeNull();
    expect(tdLog().some((l) => l.startsWith('BAKE Paper Moons — TouchDesigner is playing the show'))).toBe(true);
    // StruKture stopped under HOLD: not running
    host.clock = { ...host.clock, held: true };
    expect((await bakeTdSong(ids[0])).ok).toBe(true);
    host.clock = { ...host.clock, held: false };
    expect((await bakeTdSong(ids[1], { confirmLive: true })).ok).toBe(true);
    // its internal show clock playing counts too
    host.clock = { ...host.clock, source: 'internal' as never, state: 'INTERNAL', playing: true };
    await expect(bakeTdSong(ids[0])).rejects.toBeInstanceOf(TdLiveError);
    await expect(bakeTdAll({ confirmRemove: false })).rejects.toBeInstanceOf(TdLiveError);
    expect((await bakeTdAll({ confirmRemove: false, confirmLive: true })).reports.every((x) => x.ok)).toBe(true);
  });

  it('bakeTdSong refuses on STANDBY', async () => {
    await connectTd();
    standby = true;
    await expect(bakeTdSong(ids[0])).rejects.toThrow('this computer is STANDBY — BAKE from the LIVE computer');
    await expect(bakeTdAll({ confirmRemove: true })).rejects.toThrow('this computer is STANDBY — BAKE from the LIVE computer');
    expect(host.scenes.size).toBe(0);
  });

  it('a song not opened this session is refused like LightAct', async () => {
    await connectTd();
    const closed = addSong('Low Tide', 'd', '01:20:00:00', false);
    const r = await bakeTdSong(closed);
    expect(r.ok).toBe(false);
    expect(r.error).toBe('Low Tide has not been opened in this session and has no saved tempo map, so its beat length is not known yet. Open the song once (double-click it in the set list), then come back.');
  });

  it('a song without a scene COMP is refused', async () => {
    await connectTd();
    setSceneComp(ids[1], '');
    const r = await bakeTdSong(ids[1]);
    expect(r).toMatchObject({ ok: false, error: 'Night Signal has no scene in TouchDesigner — ADD SCENE first' });
  });

  it('a lane edit during a bake leaves the song STALE', async () => {
    await connectTd();
    host.intercept('scene', () => { songDataFor(ids[0]).kfTracks[0].keys[1][1] = 0.4; });
    const r = await bakeTdSong(ids[0]);
    expect(r.ok).toBe(true);
    expect(r.verified!.maxDifference).toBeLessThanOrEqual(TD_TARGET);
    expect(tdRecord(ids[0])!.bake!.verified).toBe(true);
    expect(tdSongStates()[ids[0]]).toBe('STALE');
  });

  it('a TouchDesigner at another rate gets the bake at its rate, and a held scene of another rate is STALE', async () => {
    await connectTd();
    await bakeTdSong(ids[0]);
    host.rate = 50;
    await connectTd();
    expect(tdSongStates()[ids[0]]).toBe('STALE');
    await bakeTdSong(ids[0]);
    expect(host.scenes.get(ids[0])!.scene.rate).toBe(50);
    expect(tdSongStates()[ids[0]]).toBe('BAKED');
  });
});

describe('TOUCHDESIGNER BRIDGE store — BAKE ALL, times, thumbnails', () => {
  const stray = (): TdScenePayload => ({
    protocol: TD_PROTOCOL, channels: [],
    scene: { id: 'song_gone', name: 'Old Song', order: 9, startTc: '02:00:00:00', startSec: 7200, fps: '30', rate: 60, length: 10, sceneComp: '/project1/scenes/old', target: null, bakeVersion: 'x', bakedAt: '', baker: '', worstError: 0, thumbAt: null },
  });

  it('bakeTdAll asks before removing', async () => {
    host.scenes.set('song_gone', stray());
    await connectTd();
    expect(plannedRemovals()).toEqual([{ id: 'song_gone', name: 'Old Song' }]);
    const r = await bakeTdAll({ confirmRemove: false });
    expect(r).toEqual({ reports: [], removed: [], skipped: [], stoppedAt: 'confirm' });
    expect([...host.scenes.keys()]).toEqual(['song_gone']);
  });

  it('bakeTdAll removes, bakes in order and sends times', async () => {
    host.scenes.set('song_gone', stray());
    const filler = useApp.getState().addSong({ name: 'Interlude', dur: null, bpm: null, nEv: 0, source: '', filler: { bars: 8, bpm: 120 } as never }, { activate: false });
    const fillerId = useApp.getState().songs[filler].id;
    await connectTd();
    setSceneComp(ids[2], '');
    const r = await bakeTdAll({ confirmRemove: true });
    expect(r.removed).toEqual(['song_gone']);
    expect(r.reports.map((x) => [x.songId, x.ok])).toEqual([[ids[0], true], [ids[1], true]]);
    expect(r.skipped).toEqual([{ songId: ids[2], reason: 'no scene: ADD SCENE' }, { songId: fillerId, reason: 'a filler has no lanes to bake' }]);
    expect(r.stoppedAt).toBeUndefined();
    expect([...host.scenes.keys()].sort()).toEqual([ids[0], ids[1]].sort());
    expect(host.scenes.get(ids[1])!.scene.order).toBe(1);
    // (the set list goes over on its own: on connect and after a change — tdSetlist.test.ts)
    const posts = host.requests.filter((q) => q.method !== 'GET').map((q) => new URL(q.url).pathname.split('/').pop()).filter((p) => p !== 'setlist');
    expect(posts[0]).toBe('scene');
    expect(posts[posts.length - 1]).toBe('times');
    expect(tdSongStates()[ids[1]]).toBe('BAKED');
    expect(useTouchDesigner.getState().lastBakeAll).toEqual(r);
  });

  it('bakeTdAll stops at the first unreachable song', async () => {
    await connectTd();
    let first = true;
    host.intercept('verify', () => { if (first) { first = false; host.down(); } });
    const r = await bakeTdAll({ confirmRemove: true });
    expect(r.reports.map((x) => x.songId)).toEqual([ids[0]]);
    expect(r.reports[0].ok).toBe(true);
    expect(r.stoppedAt).toBe(ids[1]);
    expect(host.scenes.has(ids[1])).toBe(false);
    expect(tdSongStates()[ids[1]]).not.toBe('BAKED');
    expect(host.requests.some((q) => q.url.endsWith('/times'))).toBe(false);
  });

  it('BAKE ALL that cannot send the times says so (timesError) and asks for SEND TIMES', async () => {
    await connectTd();
    host.failNext('times', 'INTERNAL', 0, 'the Web Server DAT stopped');
    const r = await bakeTdAll({ confirmRemove: false });
    expect(r.reports.every((x) => x.ok)).toBe(true);
    expect(r.timesError).toBeTruthy();
    expect(useTouchDesigner.getState().actionError?.text).toMatch(/did not go over: .* — SEND TIMES$/);
    expect(tdLog().at(-1)).toMatch(/the set list's times did not go over: .* — SEND TIMES$/);
  });

  it('REMOVE takes the busy claim: not while a bake runs', async () => {
    await connectTd();
    await bakeTdSong(ids[0]);
    useTouchDesigner.setState({ busy: 'bake' });
    await expect(removeTdScene(ids[0])).rejects.toThrow('the TOUCHDESIGNER BRIDGE is busy (BAKE)');
    expect(host.scenes.has(ids[0])).toBe(true);
    useTouchDesigner.setState({ busy: null });
  });

  it('sendTdTimes updates TD’s Start TCs', async () => {
    await connectTd();
    await bakeTdSong(ids[0]);
    await bakeTdSong(ids[1]);
    setStartTc(ids[1], '01:07:00:00');
    expect(tdSongStates()[ids[1]]).toBe('STALE');
    const r = await sendTdTimes();
    expect(r).toEqual({ updated: [ids[0], ids[1]], unknown: [] });
    expect(host.scenes.get(ids[1])!.scene).toMatchObject({ startTc: '01:07:00:00', startSec: 4020, order: 1 });
    expect(useTouchDesigner.getState().status?.scenes.find((x) => x.id === ids[1])?.startTc).toBe('01:07:00:00');
    // the Start TC is not part of the bake version: the moved scene is BAKED again without new keys
    expect(tdSongStates()[ids[1]]).toBe('BAKED');
  });

  it('Start TCs go out as the frame TIMECODE OUT sends at the song\'s first sample, drop-frame counted (bake and TIMES)', async () => {
    useSettings.setState({ set: { ...useSettings.getState().set, fps: '29.97 DF' } });
    host.rate = 30000 / 1001;
    setStartTc(ids[0], '01:03:20:10');
    await connectTd();
    await bakeTdSong(ids[0]);
    const r = 30000 / 1001;
    // the frame count of 01:03:20;10 (its label frames, less the 2 × (63 − 6) dropped) over 30000/1001 — not 3800 + 10/29.97
    expect(host.scenes.get(ids[0])!.scene.startSec).toBeCloseTo((((63 * 60) + 20) * 30 + 10 - 2 * (63 - 6)) / r, 9);
    expect(host.scenes.get(ids[0])!.scene.startSec).toBe(tdStartSec('01:03:20:10', '29.97 DF'));
    setStartTc(ids[0], '01:20:00:00');
    await sendTdTimes();
    expect(host.scenes.get(ids[0])!.scene.startSec).toBeCloseTo((80 * 60 * 30 - 2 * (80 - 8)) / r, 9);
  });

  it('removeTdScene takes a scene out of TouchDesigner', async () => {
    await connectTd();
    await bakeTdSong(ids[0]);
    await removeTdScene(ids[0]);
    expect(host.scenes.has(ids[0])).toBe(false);
    expect(tdSongStates()[ids[0]]).toBe('NOT BAKED');
  });

  it('setTdThumbnail waits for the new grab', async () => {
    await connectTd();
    await bakeTdSong(ids[0]);
    host.clock = { ...host.clock, state: 'LOCKED', held: true };
    host.thumbs.set(ids[0], { at: 2, data: 'b2xk' });
    host.thumbDelayMs = 300;
    await setTdThumbnail(ids[0], 7.5);
    const t = useTouchDesigner.getState().thumbs[ids[0]];
    expect(t.at).toBe(7.5);
    expect(t.dataUrl).toMatch(/^data:image\/jpeg;base64,/);
    expect(t.dataUrl).not.toContain('b2xk');
    expect(tdRecord(ids[0])!.thumbAt).toBe(7.5);
  });

  it('a refused thumbnail grab shows TouchDesigner’s reason as the action\'s, never as the connection\'s error', async () => {
    await connectTd();
    await bakeTdSong(ids[0]);
    host.clock = { ...host.clock, state: 'FREEWHEEL' };
    await expect(setTdThumbnail(ids[0])).rejects.toThrow('show timecode is running: a thumbnail waits until StruKture stops');
    expect(useTouchDesigner.getState().actionError).toEqual({ action: 'THUMBNAIL Paper Moons', text: 'show timecode is running: a thumbnail waits until StruKture stops' });
    expect(useTouchDesigner.getState().error).toBe('');
    expect(tdLog()).toContain('THUMBNAIL Paper Moons — show timecode is running: a thumbnail waits until StruKture stops');
    expect(useTouchDesigner.getState().busy).toBeNull();
    // the poll goes on: the connection stays clean, the refusal stays the action's until the next action
    await new Promise((r) => setTimeout(r, 700));
    expect(useTouchDesigner.getState()).toMatchObject({ connected: true, error: '' });
    host.clock = { ...host.clock, state: 'LOCKED', held: true };
    await setTdThumbnail(ids[0], 6);
    expect(useTouchDesigner.getState().actionError).toBeNull();
  });

  it('previewInTd previews a scene and gives TouchDesigner back to its show clock; ending none is a no-op', async () => {
    await connectTd();
    await bakeTdSong(ids[0]);
    host.clock = { ...host.clock, source: 'internal', state: 'INTERNAL' };
    expect(await previewInTd(ids[0], 4)).toEqual({});
    expect(host.preview).toEqual({ id: ids[0], at: 4, play: false });
    // TouchDesigner's status says what it previews: it survives a song switch in StruKture
    expect(tdPreviewOf(useTouchDesigner.getState().status)).toEqual({ id: ids[0], time: 4, playing: false });
    expect(await previewInTd(null)).toEqual({ ended: true });
    expect(host.preview).toBeNull();
    expect(tdLog()).toContain('PREVIEW — Paper Moons ended: TouchDesigner\'s show clock drives again');
    const sent = host.requests.filter((q) => q.url.endsWith('/preview')).length;
    expect(await previewInTd(null)).toEqual({ ended: false });
    expect(host.requests.filter((q) => q.url.endsWith('/preview')).length).toBe(sent);
    expect(tdLog()).toContain('PREVIEW — none is running: nothing to end');
  });
});

describe('TOUCHDESIGNER BRIDGE store — the layout and reference curves a bake sends', () => {
  it('the layout is the KEYFRAMES tree of the bound lanes: nested groups, order, names and colours', async () => {
    await connectTd();
    const d = songDataFor(ids[0]);
    // Northline Tour › Glass Harbor (collapsed) holds tx; Northline Tour holds display; Low Tide holds only the unbound Speed
    d.kfGroups!.push({ id: 'g1', name: 'Northline Tour', color: '#7dd8ff' }, { id: 'g2', name: 'Glass Harbor', color: '#ff8a3d', parent: 'g1', collapsed: true }, { id: 'g3', name: 'Low Tide', color: '#6ee7b7' });
    d.kfTracks[0].group = 'g2';
    d.kfTracks[0].color = '#ff4d8f';
    d.kfTracks[1].group = 'g1';
    d.kfTracks[2].group = 'g3';
    await bakeTdSong(ids[0]);
    const p = host.scenes.get(ids[0]) as TdScenePayload;
    expect(p.layout).toEqual({
      groups: [
        { id: 'g1', name: 'Northline Tour', color: '#7dd8ff', parent: null, order: 0, collapsed: false },
        { id: 'g2', name: 'Glass Harbor', color: '#ff8a3d', parent: 'g1', order: 1, collapsed: true },
      ],
      lanes: [
        { channel: 'c1', laneId: 'k1', name: 'geo1 › tx [-2..2]', color: '#ff4d8f', group: 'g2', order: 2 },
        { channel: 'c2', laneId: 'k2', name: 'geo1 › display', color: '#fff', group: 'g1', order: 3 },
      ],
    });
  });

  it('the reference decodes to the lanes in TouchDesigner\'s units at every frame, holding past the song\'s end', async () => {
    await connectTd();
    await bakeTdSong(ids[0]);
    const p = host.scenes.get(ids[0]) as TdScenePayload;
    const ref = p.reference!;
    expect(ref).toMatchObject({ rate: 60, start: 0 });
    expect(ref.step).toBeUndefined();
    // the closing key: on a whole second after the 20 s song, so 0 … rate × that second
    const close = p.channels[0].keys[p.channels[0].keys.length - 1][0];
    const tx = base64Float32(ref.channels.c1), display = base64Float32(ref.channels.c2);
    expect(tx.length).toBe(Math.floor(60 * close) + 1);
    expect(display.length).toBe(tx.length);
    // the lane as the bake reads it, mapped onto -2..2
    const tracks = songDataFor(ids[0]).kfTracks.slice(0, 2);
    const snap = captureSnapshot({ songId: ids[0], songTitle: 'Paper Moons', durationSeconds: 20, beatDur: 0.5, tracks, groups: [], moods: [] });
    const lane = snap.tracks.find((t) => t.id === 'k1')!;
    const at = (k: number) => -2 + 4 * evaluateScalarSorted(lane, snap.timing, snap.moods, Math.min(k, 1200) / 60, snapshotConstant(snap, 'k1'));
    for (const k of [0, 1, 37, 240, 479, 480, 481, 719, 1199, 1200, 1201, tx.length - 1]) expect(Math.abs(tx[k] - at(k)), `frame ${k}`).toBeLessThanOrEqual(1e-6);
    // keys straight from the lane: 0 at beat 0, 1 at beat 8 (4 s), 0.25 from beat 16 (8 s)
    expect([tx[0], tx[240], tx[480]]).toEqual([-2, 2, -1]);
    // a toggle as TouchDesigner gets it: 0 before beat 10 (5 s), 1 after it
    expect([display[0], display[299], display[301], display[display.length - 1]]).toEqual([0, 0, 1, 1]);
  });

  it('a reference over the size guard goes at every 2nd, then 4th frame, and says so', () => {
    const frame = (k: number) => k / 100;
    const full = tdSceneReference([{ id: 'c1', frame, clamp: null }], { rate: 60, durationSec: 20, closingTime: 21 });
    expect(full.step).toBeUndefined();
    expect(base64Float32(full.channels.c1).length).toBe(1261);
    const half = tdSceneReference([{ id: 'c1', frame, clamp: null }], { rate: 60, durationSec: 20, closingTime: 21, maxB64: 4000 });
    expect(half.step).toBe(2);
    const h = base64Float32(half.channels.c1);
    expect(h.length).toBe(631);
    expect(Math.abs(h[100] - frame(200))).toBeLessThanOrEqual(1e-6);
    const quarter = tdSceneReference([{ id: 'c1', frame, clamp: [0, 5] }, { id: 'c2', frame, clamp: null }], { rate: 60, durationSec: 20, closingTime: 21, maxB64: 4000 });
    expect(quarter.step).toBe(4);
    const q = base64Float32(quarter.channels.c1);
    expect(q.length).toBe(316);
    expect(Math.abs(q[75] - frame(300))).toBeLessThanOrEqual(1e-6);
    // clamped as the parameter clamps; past the song's last frame (1200) the value holds
    expect(q[315]).toBe(Math.fround(5));
    expect(Math.abs(base64Float32(quarter.channels.c2)[315] - frame(1200))).toBeLessThanOrEqual(1e-6);
    // every bound of the guard: one channel's reference within it
    expect(4 * Math.ceil((4 * 316) / 3) * 2).toBeLessThanOrEqual(4000);
  });
});
