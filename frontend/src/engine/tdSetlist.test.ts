/**
 * TOUCHDESIGNER BRIDGE — scene setup with TouchDesigner: the set list goes to the component on connect and whenever it
 * changes (FILLER slots aside, one send at a time), a component too old for it is said once, a scene COMP someone gave
 * a song in TouchDesigner is taken once StruKture's own choice reached it — no clock compared — (undoably, saved, in
 * the LOG, never twice), and ADD SCENES FOR ALL SONGS makes a scene COMP for every song without one.
 */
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
import { allSongData, setActiveSong, songDataFor, type KfTrack } from './state';
import { undo } from './notes';
import { useProject } from './projectStore';
import { sanitizeTdRecord, tdSceneOverlaps, tdStartSec } from './tdBridge';
import { setTdHttp } from './tdApi';
import type { TdSetlistEntry } from './tdProtocol';
import {
  addTdScenesForAll, assignSceneComp, connectTd, disconnectTd, installTdWatch, newSceneComp, setSceneComp, setTdSettings, tdBindingsOutsideInTd, tdBindingsOutsideOf, tdForeignLanes, tdRecord, tdSceneOverlapOf,
  tdSceneOverlapsNow, tdSceneOverlapWarnings, tdSetlistRows, tdSetListLengths, TdLiveError, TD_SETLIST_SOON_MS, useTouchDesigner,
} from './tdStore';

const fakeAnalysis = (dur: number): Analysis => ({ dur, beatDur: 0.5, bpm: 120, beats: [0], downbeats: [0], sections: [], totalBeats: dur * 2 } as unknown as Analysis);
const tdLog = () => logEntries().filter((e) => e.src === 'touchdesigner').map((e) => e.msg);
const posts = () => host.requests.filter((r) => r.method === 'POST' && r.url.endsWith('/setlist'));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let host: FakeTd;
const ids: string[] = [];

function addSong(name: string, sha: string, tc: string, scene: string | null): string {
  const i = useApp.getState().addSong({ name, dur: 20, bpm: 120, nEv: 0, source: `C:/Music/${name}.wav`, tcOffset: tc, fingerprint: { sha256: sha.repeat(64), size: 1, durationSec: 20 } }, { activate: false });
  const id = useApp.getState().songs[i].id;
  const d = songDataFor(id);
  d.analysis = fakeAnalysis(20);
  d.kfTracks = [];
  d.paramGroups = [];
  if (scene) d.touchdesigner = { sceneComp: scene, bindings: [] };
  return id;
}
const entry = (id: string, sceneComp: string | null, assignedBy: 'td' | 'strukture', assignedAt: string | null): TdSetlistEntry => {
  const s = useApp.getState().songs.find((x) => x.id === id)!;
  return { id, name: s.name, order: 0, startTc: s.tcOffset, sceneComp, assignedBy, assignedAt };
};

beforeEach(() => {
  standby = false;
  clearLog();
  setFileStore(new MemoryFileStore());
  useSettings.setState({ set: { ...defaultSettings(), fps: '30' } });
  useApp.setState({ songs: [], activeSong: 0 });
  allSongData().clear();
  setActiveSong(null);
  host = installTdHost();
  setTdSettings({ host: '127.0.0.1', port: 47940, pin: '', autoConnect: false });
  useTouchDesigner.setState({ connected: false, status: null, error: '', busy: null, progress: null, selected: null, inspects: {}, thumbs: {}, lastBake: null, lastBakeAll: null, lastAddScenes: null, lastNewScene: null });
  ids.length = 0;
  ids.push(addSong('Paper Moons', 'a', '01:00:00:00', '/project1/scenes/paper_moons'));
  useApp.getState().addSong({ name: 'Interlude', dur: null, bpm: null, nEv: 0, source: '', filler: { bars: 8, bpm: 120 } as never }, { activate: false });
  ids.push(addSong('Night Signal', 'b', '01:00:15:00', null), addSong('Glass Harbor', 'c', '01:00:40:00', null));
  setActiveSong(ids[1]);
  // a project open and loaded: its set list is the show's
  useProject.setState({ dirty: false, started: true, loading: false });
});
afterEach(() => { disconnectTd(); host.uninstall(); });

describe('SET LIST to TouchDesigner', () => {
  it('connect sends every set-list song but the FILLER: order, Start TC, start as TIMECODE OUT counts it, length, scene COMP', async () => {
    await connectTd();
    expect(posts()).toHaveLength(1);
    const lengths = tdSetListLengths();
    expect(host.received).toEqual([
      { id: ids[0], name: 'Paper Moons', order: 0, startTc: '01:00:00:00', startSec: tdStartSec('01:00:00:00', '30'), length: lengths[ids[0]], sceneComp: '/project1/scenes/paper_moons' },
      { id: ids[1], name: 'Night Signal', order: 1, startTc: '01:00:15:00', startSec: 3615, length: lengths[ids[1]], sceneComp: null },
      { id: ids[2], name: 'Glass Harbor', order: 2, startTc: '01:00:40:00', startSec: 3640, length: lengths[ids[2]], sceneComp: null },
    ]);
    // Paper Moons runs into Night Signal's Start TC: its length stops there
    expect(lengths[ids[0]]).toBe(15);
    expect(tdSetlistRows()).toEqual(host.received);
    expect(useTouchDesigner.getState().setlistSentAt).toEqual(expect.any(String));
    expect(useTouchDesigner.getState().setlistTooOld).toBe(false);
  });

  it('every set-list change sends it again, once for a burst, one send at a time; nothing changed sends nothing', async () => {
    installTdWatch();
    await connectTd();
    expect(posts()).toHaveLength(1);
    let release: () => void = () => undefined;
    host.intercept('setlist', () => new Promise<void>((r) => { release = r; }));
    // (the set list: Paper Moons, the FILLER, Night Signal, Glass Harbor)
    useApp.getState().setSongTcOffset(2, '01:00:16:00');
    useApp.getState().setSongTcOffset(2, '01:00:17:00');
    await sleep(TD_SETLIST_SOON_MS + 150);
    expect(posts()).toHaveLength(2);
    // a change while that send waits for TouchDesigner: one more after it, never two at once
    setSceneComp(ids[2], '/project1/scenes/glass');
    await sleep(TD_SETLIST_SOON_MS + 150);
    expect(posts()).toHaveLength(2);
    host.intercept('setlist', null);
    release();
    await vi.waitFor(() => expect(posts()).toHaveLength(3));
    expect(host.received!.map((s) => [s.name, s.startTc, s.sceneComp])).toEqual([
      ['Paper Moons', '01:00:00:00', '/project1/scenes/paper_moons'], ['Night Signal', '01:00:17:00', null], ['Glass Harbor', '01:00:40:00', '/project1/scenes/glass'],
    ]);
    // a change that leaves the set list as TouchDesigner has it sends nothing
    useApp.getState().setSongTcOffset(2, '01:00:17:00');
    await sleep(TD_SETLIST_SOON_MS + 150);
    expect(posts()).toHaveLength(3);
  });

  // [0.64.0]
  it('a send TouchDesigner did not answer while it still counts as connected goes out again with the next poll', async () => {
    installTdWatch();
    await connectTd();
    setTdHttp(async (req) => (req.url.endsWith('/setlist') ? { ok: false, status: 0, body: '', error: 'timed out' } : host.http(req)));
    useApp.getState().setSongTcOffset(2, '01:00:16:00');
    await sleep(TD_SETLIST_SOON_MS + 100);
    expect(host.received!.find((s) => s.id === ids[1])?.startTc).toBe('01:00:15:00');
    expect(useTouchDesigner.getState().connected).toBe(true);
    setTdHttp(host.http);
    await vi.waitFor(() => expect(host.received!.find((s) => s.id === ids[1])?.startTc).toBe('01:00:16:00'), { timeout: 2000 });
    // and once taken it is not sent again
    const n = posts().length;
    await sleep(1200);
    expect(posts()).toHaveLength(n);
  });

  it('a component too old for the set list is said once — GET COMPONENT — and asked again only on the next connect', async () => {
    installTdWatch();
    host.noSetlist = true;
    await connectTd();
    expect(useTouchDesigner.getState().connected).toBe(true);
    expect(useTouchDesigner.getState().setlistTooOld).toBe(true);
    const tooOld = () => tdLog().filter((m) => /too old/.test(m));
    expect(tooOld()).toEqual(['SET LIST — the Strukture Timeline component in TouchDesigner is too old to take the set list (and to give StruKture the scene COMPs set there) — GET COMPONENT (⚙ CONNECTION) and load the new one into the project']);
    setSceneComp(ids[1], '/project1/scenes/night');
    useApp.getState().setSongTcOffset(3, '01:00:41:00');
    await sleep(TD_SETLIST_SOON_MS + 150);
    expect(posts()).toHaveLength(1);
    expect(tooOld()).toHaveLength(1);
    expect(useTouchDesigner.getState().actionError).toBeNull();
    // the new component loaded: the next connect sends it
    host.noSetlist = false;
    disconnectTd();
    await connectTd();
    expect(posts()).toHaveLength(2);
    expect(useTouchDesigner.getState().setlistTooOld).toBe(false);
    expect(host.received!.find((s) => s.id === ids[1])!.sceneComp).toBe('/project1/scenes/night');
  });

  it('no project, a project loading or a set list of no songs sends nothing: TouchDesigner keeps the last one', async () => {
    installTdWatch();
    // StruKture started with no project (the start screen) and AUTO CONNECT reached TouchDesigner
    const songs = useApp.getState().songs;
    useApp.setState({ songs: [] });
    useProject.setState({ started: false, loading: false });
    await connectTd();
    await sleep(TD_SETLIST_SOON_MS + 150);
    expect(posts()).toHaveLength(0);
    // a project opening: its songs arrive while it loads — still nothing
    useProject.setState({ started: true, loading: true });
    useApp.setState({ songs });
    await sleep(TD_SETLIST_SOON_MS + 150);
    expect(posts()).toHaveLength(0);
    // loaded: its set list goes over
    useProject.setState({ loading: false });
    await vi.waitFor(() => expect(posts()).toHaveLength(1));
    expect(host.received!.map((s) => s.name)).toEqual(['Paper Moons', 'Night Signal', 'Glass Harbor']);
    // a TouchDesigner scene assignment is taken only from a loaded project
    useProject.setState({ loading: true });
    host.setlist = [entry(ids[1], '/project1/scenes/night_td', 'td', new Date(Date.now() + 60000).toISOString())];
    await sleep(700);
    expect(tdRecord(ids[1])?.sceneComp).toBeUndefined();
    host.setlist = undefined;
    useProject.setState({ loading: false });
    await sleep(TD_SETLIST_SOON_MS + 150);
    // the set list emptied (every song removed, or only a FILLER left): nothing is sent, TouchDesigner keeps the last
    useApp.setState({ songs: songs.filter((s) => s.filler) });
    await sleep(TD_SETLIST_SOON_MS + 150);
    expect(posts()).toHaveLength(1);
    expect(host.received).toHaveLength(3);
    // and a reconnect without a project sends nothing either
    useProject.setState({ started: false });
    disconnectTd();
    await connectTd();
    expect(posts()).toHaveLength(1);
  });

  it('a STANDBY computer sends no set list', async () => {
    standby = true;
    await connectTd();
    expect(posts()).toHaveLength(0);
  });
});

describe('scene COMPs given in TouchDesigner', () => {
  // the component's own merge (tl_core.merge_setlist): an assignment made in TouchDesigner stands while StruKture sends
  // what it sent before; StruKture sending the same COMP takes it; another COMP wins
  /** what TouchDesigner holds for the song, as its last status said */
  const held = (id: string) => useTouchDesigner.getState().status?.setlist?.find((e) => e.id === id);
  const tdClockBehind = '2001-01-01T00:00:00.000Z';

  it('one made after StruKture\'s choice reached TouchDesigner is taken, whatever its clock says: saved, undoable, in the LOG and sent back; undone it is not taken again', async () => {
    host.merge = true;
    setSceneComp(ids[1], '/project1/scenes/night_old');
    const mine = tdRecord(ids[1])!.sceneAssignedAt!;
    await connectTd();
    useProject.setState({ dirty: false });
    // TouchDesigner's clock is years behind StruKture's: it is taken all the same (no clock is compared)
    host.assignInTd(ids[1], '/project1/scenes/night_signal', tdClockBehind);
    await vi.waitFor(() => expect(tdRecord(ids[1])?.sceneComp).toBe('/project1/scenes/night_signal'), { timeout: 3000 });
    expect(tdRecord(ids[1])).toMatchObject({ sceneAssignedBy: 'td', sceneAssignedAt: tdClockBehind, tdSeen: `${tdClockBehind}|/project1/scenes/night_signal` });
    expect(tdRecord(ids[0])!.sceneAssignedBy).toBeUndefined();
    expect(useProject.getState().dirty).toBe(true);
    expect(tdLog()).toContain('TouchDesigner gave Night Signal the scene /project1/scenes/night_signal');
    // it survives a save: the record keeps who gave it, when, and that it was seen
    expect(sanitizeTdRecord(JSON.parse(JSON.stringify(tdRecord(ids[1]))), [])).toMatchObject({ sceneAssignedBy: 'td', sceneAssignedAt: tdClockBehind, tdSeen: `${tdClockBehind}|/project1/scenes/night_signal` });
    // sent back: TouchDesigner holds it as StruKture's now
    await vi.waitFor(() => expect(held(ids[1])).toMatchObject({ sceneComp: '/project1/scenes/night_signal', assignedBy: 'strukture' }));
    // Ctrl+Z in the song gives StruKture's back (what it saw kept), and it is not taken again
    expect(undo()).toBe(true);
    expect(tdRecord(ids[1])).toMatchObject({ sceneComp: '/project1/scenes/night_old', sceneAssignedAt: mine, tdSeen: `${tdClockBehind}|/project1/scenes/night_signal` });
    expect(tdRecord(ids[1])!.sceneAssignedBy).toBeUndefined();
    await vi.waitFor(() => expect(held(ids[1])).toMatchObject({ sceneComp: '/project1/scenes/night_old', assignedBy: 'strukture' }));
    await sleep(1200);
    expect(tdRecord(ids[1])!.sceneComp).toBe('/project1/scenes/night_old');
    expect(tdLog().filter((m) => m.startsWith('TouchDesigner gave'))).toHaveLength(1);
  });

  it('given back before StruKture sent it (TouchDesigner keeps its own while StruKture sends what it sent before): after a restart StruKture says it took it, then sends its own — never taken twice', async () => {
    host.merge = true;
    setSceneComp(ids[1], '/project1/scenes/night_old');
    await connectTd();
    disconnectTd();
    // StruKture took TouchDesigner's, the user undid it before the set list went, StruKture restarted: the saved record
    // still knows the assignment it saw
    host.assignInTd(ids[1], '/project1/scenes/night_td', tdClockBehind);
    songDataFor(ids[1]).touchdesigner!.tdSeen = `${tdClockBehind}|/project1/scenes/night_td`;
    const before = posts().length;
    await connectTd();
    await vi.waitFor(() => expect(held(ids[1])).toMatchObject({ sceneComp: '/project1/scenes/night_old', assignedBy: 'strukture' }), { timeout: 3000 });
    // StruKture's own first (TouchDesigner keeps its entry), then the acknowledgement, then its own again (which wins)
    const sent = posts().slice(before).map((r) => (JSON.parse(r.body!) as { songs: { id: string; sceneComp: string | null }[] }).songs.find((s) => s.id === ids[1])!.sceneComp);
    expect(sent).toEqual(['/project1/scenes/night_old', '/project1/scenes/night_td', '/project1/scenes/night_old']);
    expect(tdRecord(ids[1])!.sceneComp).toBe('/project1/scenes/night_old');
    expect(tdLog().some((m) => m.startsWith('TouchDesigner gave'))).toBe(false);
    expect(tdLog()).toContain('SET LIST — TouchDesigner still gives Night Signal /project1/scenes/night_td, taken once and given back: StruKture sends its own (/project1/scenes/night_old)');
  });

  it('StruKture\'s own change not sent yet wins over one made in TouchDesigner meanwhile, though TouchDesigner stamps it later; nor StruKture\'s own entries, nor on STANDBY', async () => {
    host.merge = true;
    await connectTd();
    // a change in StruKture waits to go (TouchDesigner slow) while someone assigns in TouchDesigner, its clock ahead
    let release: () => void = () => undefined;
    host.intercept('setlist', () => new Promise<void>((r) => { release = r; }));
    setSceneComp(ids[2], '/project1/scenes/glass_mine');
    host.assignInTd(ids[2], '/project1/scenes/glass_td', new Date(Date.now() + 3600000).toISOString());
    await sleep(TD_SETLIST_SOON_MS + 700);
    expect(tdRecord(ids[2])!.sceneComp).toBe('/project1/scenes/glass_mine');
    host.intercept('setlist', null);
    release();
    await vi.waitFor(() => expect(held(ids[2])).toMatchObject({ sceneComp: '/project1/scenes/glass_mine', assignedBy: 'strukture' }), { timeout: 3000 });
    expect(tdLog().some((m) => m.startsWith('TouchDesigner gave'))).toBe(false);
    // StruKture's own entries (assignedBy strukture) are never taken
    disconnectTd();
    host.merge = false;
    host.setlist = [entry(ids[1], '/project1/scenes/night_x', 'strukture', new Date(Date.now() + 60000).toISOString())];
    await connectTd();
    await sleep(700);
    expect(tdRecord(ids[1])?.sceneComp).toBeUndefined();
    // one made in TouchDesigner, but this computer is STANDBY: the LIVE computer takes it; LIVE again, this one does
    disconnectTd();
    standby = true;
    host.setlist = [entry(ids[1], '/project1/scenes/night_td', 'td', tdClockBehind)];
    await connectTd();
    await sleep(700);
    expect(tdRecord(ids[1])?.sceneComp).toBeUndefined();
    standby = false;
    await vi.waitFor(() => expect(tdRecord(ids[1])).toMatchObject({ sceneComp: '/project1/scenes/night_td', sceneAssignedBy: 'td' }), { timeout: 3000 });
  });

  it('a song with no scene takes TouchDesigner\'s; StruKture assigning again makes it StruKture\'s', async () => {
    host.merge = true;
    await connectTd();
    host.assignInTd(ids[0], '/project1/scenes/paper_alt');
    await vi.waitFor(() => expect(tdRecord(ids[0])).toMatchObject({ sceneComp: '/project1/scenes/paper_alt', sceneAssignedBy: 'td' }), { timeout: 3000 });
    setSceneComp(ids[0], '/project1/scenes/paper_moons');
    expect(tdRecord(ids[0])!.sceneAssignedBy).toBeUndefined();
    await vi.waitFor(() => expect(held(ids[0])).toMatchObject({ sceneComp: '/project1/scenes/paper_moons', assignedBy: 'strukture' }), { timeout: 3000 });
    await sleep(700);
    expect(tdRecord(ids[0])!.sceneComp).toBe('/project1/scenes/paper_moons');
  });
});
describe('a song given another scene COMP: its lanes move along', () => {
  const OLD = '/project1/scenes/paper_moons';
  const NEW = '/project1/scenes/paper_v2';
  const lane = (id: string, name: string): KfTrack => ({ id, name, addr: '', color: '#fff', smooth: false, keys: [[0, 0, 'linear'], [8, 1, 'linear']] });
  const names = () => songDataFor(ids[0]).kfTracks.map((x) => x.name);
  const ops = () => tdRecord(ids[0])!.bindings.map((b) => [b.id, b.op]);
  beforeEach(() => {
    const d = songDataFor(ids[0]);
    d.kfTracks = [lane('k1', 'paper_moons › Hue'), lane('k2', 'Glow'), lane('k3', 'Dimmer'), lane('k4', 'Mara Vell Glow')];
    d.touchdesigner = {
      sceneComp: OLD, bindings: [
        { id: 'b2', laneId: 'k2', op: `${OLD}/glow1`, par: 'amount', kind: 'float', lo: 0, hi: 1 },
        { id: 'b3', laneId: 'k3', op: '/project1/lights/l1', par: 'dimmer', kind: 'float', lo: 0, hi: 1 },
        { id: 'b4', laneId: 'k4', op: `${OLD}/glow2`, par: 'amount', kind: 'float', lo: 0, hi: 1 },
      ],
    };
    setActiveSong(ids[0]);
  });

  it('TouchDesigner away: one undo step moves the lanes bound inside the old COMP, unchecked, StruKture\'s names follow, the user\'s stay; the LOG says it', () => {
    setSceneComp(ids[0], NEW);
    expect(tdRecord(ids[0])!.sceneComp).toBe(NEW);
    expect(names()).toEqual(['paper_v2 › Hue', 'Glow', 'Dimmer', 'Mara Vell Glow']);
    expect(ops()).toEqual([['b2', `${NEW}/glow1`], ['b3', '/project1/lights/l1'], ['b4', `${NEW}/glow2`]]);
    expect(tdLog()).toContain(`SCENE — Paper Moons: 3 lanes now drive ${NEW} (3 unchecked: TouchDesigner did not answer — BAKE reads them)`);
    expect(useTouchDesigner.getState().lastRepoint).toMatchObject({
      songId: ids[0], from: OLD, to: NEW, left: [], renamed: [{ from: 'paper_moons › Hue', to: 'paper_v2 › Hue' }],
      moved: [{ lane: 'paper_v2 › Hue', to: NEW, par: 'Hue', checked: false }, { lane: 'Glow', checked: false }, { lane: 'Mara Vell Glow', checked: false }],
    });
    // the lane outside the scene COMP is the one SHOW CHECK names
    expect(tdBindingsOutsideOf(ids[0])).toEqual([{ lane: 'Dimmer', op: '/project1/lights/l1' }]);
    // one Ctrl+Z gives the scene COMP, the names and the bindings back — what changed since in the record (a TARGET, a
    // bake stamp) does not stop it and stays
    songDataFor(ids[0]).touchdesigner!.target = '/project1/scenes/paper_v2';
    expect(undo()).toBe(true);
    expect(tdRecord(ids[0])!.sceneComp).toBe(OLD);
    expect(tdRecord(ids[0])!.target).toBe('/project1/scenes/paper_v2');
    expect(names()).toEqual(['paper_moons › Hue', 'Glow', 'Dimmer', 'Mara Vell Glow']);
    expect(ops()).toEqual([['b2', `${OLD}/glow1`], ['b3', '/project1/lights/l1'], ['b4', `${OLD}/glow2`]]);
  });

  it('TouchDesigner answering is asked first: a parameter the new COMP lacks keeps its lane on the old one, said in the LOG', async () => {
    host.ops.set(NEW, fakeComp(NEW, [fakeFloat('Hue')], [{ path: `${NEW}/glow1`, name: 'glow1', type: 'glowTOP' }]));
    host.ops.set(`${NEW}/glow1`, fakeComp(`${NEW}/glow1`, []));
    await connectTd();
    await assignSceneComp(ids[0], NEW);
    expect(names()).toEqual(['paper_v2 › Hue', 'Glow', 'Dimmer', 'Mara Vell Glow']);
    expect(ops()).toEqual([['b2', `${OLD}/glow1`], ['b3', '/project1/lights/l1'], ['b4', `${OLD}/glow2`]]);
    const r = useTouchDesigner.getState().lastRepoint!;
    expect(r.moved).toEqual([{ lane: 'paper_v2 › Hue', from: OLD, to: NEW, par: 'Hue', checked: true }]);
    expect(r.left).toEqual([
      { lane: 'Glow', op: `${OLD}/glow1`, par: 'amount', reason: `${NEW}/glow1 has no parameter amount` },
      { lane: 'Mara Vell Glow', op: `${OLD}/glow2`, par: 'amount', reason: `TouchDesigner has no operator ${NEW}/glow2` },
    ]);
    expect(tdLog()).toEqual(expect.arrayContaining([
      `SCENE — Paper Moons: 1 lane now drives ${NEW}`,
      `SCENE — Paper Moons: Glow still drives ${OLD}/glow1 › amount — ${NEW}/glow1 has no parameter amount`,
    ]));
    // what stays outside the new scene COMP now is named
    expect(tdBindingsOutsideOf(ids[0]).map((x) => x.lane)).toEqual(['Glow', 'Dimmer', 'Mara Vell Glow']);
  });

  it('one given in TouchDesigner moves the lanes too; TouchDesigner\'s own count of channels outside a scene is read', async () => {
    host.merge = true;
    host.ops.set(NEW, fakeComp(NEW, [fakeFloat('Hue')]));
    await connectTd();
    host.assignInTd(ids[0], NEW);
    await vi.waitFor(() => expect(tdRecord(ids[0])?.sceneComp).toBe(NEW), { timeout: 3000 });
    expect(names()[0]).toBe('paper_v2 › Hue');
    expect(tdLog()).toEqual(expect.arrayContaining([`TouchDesigner gave Paper Moons the scene ${NEW}`, expect.stringMatching(/^SCENE — Paper Moons: 1 lane now drives \/project1\/scenes\/paper_v2/)]));
    // (TouchDesigner says it has none of glow1, glow2 there: they stay)
    expect(useTouchDesigner.getState().lastRepoint!.left.map((l) => l.lane)).toEqual(['Glow', 'Mara Vell Glow']);
    expect(tdBindingsOutsideInTd(ids[0])).toBe(0);
    host.scenes.set(ids[0], { protocol: 'strukture-td/1', scene: { id: ids[0], name: 'Paper Moons', order: 0, startTc: '01:00:00:00', startSec: 3600, fps: '30', rate: 60, length: 15, sceneComp: NEW, target: null, bakeVersion: 'v', bakedAt: '', baker: 't', worstError: 0, thumbAt: null }, channels: [] } as never);
    const real = host.http;
    setTdHttp(async (req) => {
      const r = await real(req);
      if (!req.url.includes('/status')) return r;
      const st = JSON.parse(r.body) as { scenes: { id: string; bindingsOutside?: unknown }[] };
      for (const s of st.scenes) if (s.id === ids[0]) s.bindingsOutside = ['/project1/fx', '/project1/lights/l1'];
      return { ...r, body: JSON.stringify(st) };
    });
    await vi.waitFor(() => expect(tdBindingsOutsideInTd(ids[0])).toBe(2), { timeout: 3000 });
    setTdHttp(host.http);
  });

  it('a TARGET in the old scene COMP moves with it: same undo step, same LOG line, checked with TouchDesigner; one outside stays', async () => {
    songDataFor(ids[0]).touchdesigner!.target = `${OLD}/orbit`;
    songDataFor(ids[0]).kfTracks.push(lane('k5', 'orbit › rz'));
    host.ops.set(NEW, fakeComp(NEW, [fakeFloat('Hue')], [{ path: `${NEW}/orbit`, name: 'orbit', type: 'geometryCOMP' }]));
    host.ops.set(`${NEW}/orbit`, fakeComp(`${NEW}/orbit`, [fakeFloat('rz')]));
    await connectTd();
    await assignSceneComp(ids[0], NEW);
    expect(tdRecord(ids[0])!.target).toBe(`${NEW}/orbit`);
    // the lane named under the TARGET follows it by itself: no binding stored for it
    expect(tdRecord(ids[0])!.bindings.some((b) => b.laneId === 'k5')).toBe(false);
    expect(useTouchDesigner.getState().lastRepoint!.target).toEqual({ from: `${OLD}/orbit`, to: `${NEW}/orbit`, checked: true });
    expect(tdLog()).toContain(`SCENE — Paper Moons: 2 lanes now drive ${NEW}; TARGET now ${NEW}/orbit`);
    expect(undo()).toBe(true);
    expect(tdRecord(ids[0])).toMatchObject({ sceneComp: OLD, target: `${OLD}/orbit` });
    // TouchDesigner away: what it listed before still counts (the TARGET, two lanes), the rest moves unchecked
    disconnectTd();
    setSceneComp(ids[0], NEW);
    expect(tdRecord(ids[0])!.target).toBe(`${NEW}/orbit`);
    expect(tdLog()).toContain(`SCENE — Paper Moons: 4 lanes now drive ${NEW} (2 unchecked: TouchDesigner did not answer — BAKE reads them); TARGET now ${NEW}/orbit`);
    useTouchDesigner.setState({ inspects: {} });
    expect(undo()).toBe(true);
    setSceneComp(ids[0], NEW);
    expect(useTouchDesigner.getState().lastRepoint!.target).toEqual({ from: `${OLD}/orbit`, to: `${NEW}/orbit`, checked: false });
    expect(tdLog().at(-1)).toMatch(/; TARGET now \/project1\/scenes\/paper_v2\/orbit \(unchecked\)$/);
    // a TARGET outside the old scene COMP stays
    songDataFor(ids[0]).touchdesigner!.target = '/project1/rig';
    setSceneComp(ids[0], '/project1/scenes/paper_v3');
    expect(tdRecord(ids[0])!.target).toBe('/project1/rig');
    expect(useTouchDesigner.getState().lastRepoint!.target).toBeUndefined();
  });

  it('lanes named for another song\'s scene COMP that bind to nothing are named (copied without their bindings)', () => {
    setSceneComp(ids[1], '/project1/scenes/night_signal');
    songDataFor(ids[0]).kfTracks.push(lane('k5', 'night_signal › geo1 › tx'), lane('k6', 'nowhere › geo1 › tx'));
    expect(tdForeignLanes(ids[0])).toEqual(['night_signal › geo1 › tx']);
    expect(tdForeignLanes(ids[1])).toEqual([]);
  });
});

describe('ADD SCENES FOR ALL SONGS', () => {
  it('every song without a scene gets a new COMP named after it, one at a time; made, skipped and failed reported and logged', async () => {
    await connectTd();
    host.failNext('scenecomp', 'REFUSED', 1, 'Scenes Root is not a COMP');
    const r = await addTdScenesForAll();
    expect(r.made).toEqual([{ songId: ids[1], name: 'Night Signal', path: '/project1/scenes/Night_Signal' }]);
    expect(r.skipped).toEqual([{ songId: ids[0], name: 'Paper Moons', reason: 'it has a scene COMP: /project1/scenes/paper_moons' }]);
    expect(r.failed).toEqual([{ songId: ids[2], name: 'Glass Harbor', error: 'Scenes Root is not a COMP' }]);
    expect(tdRecord(ids[1])!.sceneComp).toBe('/project1/scenes/Night_Signal');
    expect(tdRecord(ids[2])?.sceneComp).toBeUndefined();
    const made = host.requests.filter((q) => q.url.endsWith('/scenecomp')).map((q) => JSON.parse(q.body!) as { name: string; template?: boolean });
    expect(made.map((b) => b.name)).toEqual(['Night Signal', 'Glass Harbor']);
    expect(made.every((b) => b.template === undefined)).toBe(true);
    expect(tdLog()).toEqual(expect.arrayContaining([
      'SCENE — Night Signal shows /project1/scenes/Night_Signal', 'ADD SCENES — Glass Harbor: Scenes Root is not a COMP', 'ADD SCENES — 1 made · 1 skipped · 1 failed',
    ]));
    expect(useTouchDesigner.getState()).toMatchObject({ busy: null, lastAddScenes: r });
    // the new scene COMP goes to TouchDesigner with the set list
    await vi.waitFor(() => expect(host.received!.find((s) => s.id === ids[1])!.sceneComp).toBe('/project1/scenes/Night_Signal'));
    // again: the one that failed is made, template: false asks for an empty COMP
    const again = await addTdScenesForAll({ template: false });
    expect(again.made.map((x) => x.name)).toEqual(['Glass Harbor']);
    expect(again.skipped.map((x) => x.name)).toEqual(['Paper Moons', 'Night Signal']);
    expect(JSON.parse(host.requests.filter((q) => q.url.endsWith('/scenecomp')).pop()!.body!)).toMatchObject({ name: 'Glass Harbor', template: false });
  });

  it('a component that says what it made a COMP from, and what it noticed: in the report, the LOG and lastNewScene', async () => {
    await connectTd();
    host.echoTemplate = true;
    host.replyWarnings = ['Template COMP is empty: made a Base COMP'];
    const r = await addTdScenesForAll({ template: 'custom' });
    expect(r.made).toEqual([
      { songId: ids[1], name: 'Night Signal', path: '/project1/scenes/Night_Signal', template: 'custom', warnings: ['Template COMP is empty: made a Base COMP'] },
      { songId: ids[2], name: 'Glass Harbor', path: '/project1/scenes/Glass_Harbor', template: 'custom', warnings: ['Template COMP is empty: made a Base COMP'] },
    ]);
    expect(tdLog()).toEqual(expect.arrayContaining(['NEW SCENE Night Signal — TouchDesigner: Template COMP is empty: made a Base COMP', 'NEW SCENE Glass Harbor — TouchDesigner: Template COMP is empty: made a Base COMP']));
    expect(useTouchDesigner.getState().lastNewScene).toEqual({ songId: ids[2], path: '/project1/scenes/Glass_Harbor', template: 'custom', warnings: ['Template COMP is empty: made a Base COMP'] });
    // an older component: the path alone
    host.echoTemplate = false;
    delete host.replyWarnings;
    setSceneComp(ids[2], '');
    expect((await addTdScenesForAll({ template: '2d' })).made).toEqual([{ songId: ids[2], name: 'Glass Harbor', path: '/project1/scenes/Glass_Harbor_2' }]);
  });

  it('NEW SCENE COMP waits for confirmLive while TouchDesigner plays the show, as ADD SCENES does', async () => {
    await connectTd();
    host.clock = { ...host.clock, state: 'LOCKED', held: false, tc: '01:00:02:00' };
    const err = await newSceneComp(ids[1]).catch((e) => e);
    expect(err).toBeInstanceOf(TdLiveError);
    expect(err.message).toMatch(/^TouchDesigner is playing the show — show timecode runs \(LOCKED at 01:00:02:00\): making a scene COMP holds TouchDesigner's main thread/);
    expect(host.requests.some((q) => q.url.endsWith('/scenecomp'))).toBe(false);
    expect(useTouchDesigner.getState().actionError?.text).toMatch(/confirm to make it now$/);
    expect((await newSceneComp(ids[1], undefined, { confirmLive: true })).path).toBe('/project1/scenes/Night_Signal');
    expect(tdRecord(ids[1])!.sceneComp).toBe('/project1/scenes/Night_Signal');
  });

  it('a component that takes only true and false (1.2.0) refusing a 2D / 3D / CUSTOM template is asked for its own, and StruKture says so', async () => {
    await connectTd();
    setTdHttp(async (req) => {
      const body = req.body ? JSON.parse(req.body) as { template?: unknown } : {};
      if (req.url.endsWith('/scenecomp') && typeof body.template === 'string') return { ok: false, status: 400, body: JSON.stringify({ ok: false, code: 'BAD_REQUEST', message: 'template must be true or false' }) };
      return host.http(req);
    });
    const made = await newSceneComp(ids[1], '3d');
    setTdHttp(host.http);
    expect(made.path).toBe('/project1/scenes/Night_Signal');
    expect(made.note).toMatch(/^this Strukture Timeline takes no 3D template \("template must be true or false"\), so it made the COMP from its Template COMP/);
    const sent = host.requests.filter((q) => q.url.endsWith('/scenecomp')).map((q) => (JSON.parse(q.body!) as { template?: unknown }).template);
    expect(sent).toEqual([true]);
    expect(tdLog()).toContain(`NEW SCENE Night Signal — ${made.note}`);
    expect(useTouchDesigner.getState().lastNewScene).toMatchObject({ songId: ids[1], note: made.note });
    // anything else it refuses is an error, as before
    host.failNext('scenecomp', 'BAD_REQUEST', 0, 'name must be a string');
    await expect(newSceneComp(ids[2], '2d')).rejects.toThrow('name must be a string');
  });

  it('while TouchDesigner plays the show it waits for confirmLive; STANDBY refuses; TouchDesigner gone stops it', async () => {
    await connectTd();
    host.clock = { ...host.clock, state: 'FREEWHEEL', tc: '01:00:03:00' };
    const err = await addTdScenesForAll().catch((e) => e);
    expect(err).toBeInstanceOf(TdLiveError);
    expect(err.message).toMatch(/^TouchDesigner is playing the show — show timecode runs \(FREEWHEEL at 01:00:03:00\): making scene COMPs holds TouchDesigner's main thread/);
    expect(host.requests.some((q) => q.url.endsWith('/scenecomp'))).toBe(false);
    expect(useTouchDesigner.getState().actionError?.text).toMatch(/confirm to make them now$/);
    const r = await addTdScenesForAll({ confirmLive: true });
    expect(r.made).toHaveLength(2);

    standby = true;
    await expect(addTdScenesForAll()).rejects.toThrow('this computer is STANDBY — only the LIVE computer writes to TouchDesigner');
    standby = false;

    setSceneComp(ids[1], '');
    setSceneComp(ids[2], '');
    host.clock = { ...host.clock, state: 'LOST' };
    // TouchDesigner answers its status, then nothing more
    setTdHttp(async (req) => (req.url.endsWith('/scenecomp') ? { ok: false, status: 0, body: '', error: 'connection refused' } : host.http(req)));
    const gone = await addTdScenesForAll();
    setTdHttp(host.http);
    expect(gone.made).toEqual([]);
    expect(gone.failed.map((x) => x.name)).toEqual(['Night Signal']);
    expect(gone.stoppedAt).toBe(ids[1]);
  });
});

describe('scene COMPs inside each other', () => {
  it('a scene COMP holding another song\'s is taken, with a warning each way: setSceneComp returns it, the LOG says it', async () => {
    const w = setSceneComp(ids[1], '/project1/scenes');
    expect(tdRecord(ids[1])!.sceneComp).toBe('/project1/scenes');
    expect(w).toEqual([
      'the scene COMP of Night Signal, /project1/scenes, contains the scene of Paper Moons (/project1/scenes/paper_moons) — TouchDesigner switches a scene COMP off while its song does not play, which can black out the scene inside it: give each song a COMP of its own, side by side',
    ]);
    expect(tdLog()).toContain(`SCENE — ${w[0]}`);
    expect(tdSceneOverlapOf(ids[0])).toEqual({ contains: [], inside: [ids[1]] });
    expect(tdSceneOverlapWarnings(ids[0])[0]).toMatch(/^the scene COMP of Paper Moons, \/project1\/scenes\/paper_moons, is inside the scene of Night Signal \(\/project1\/scenes\) — /);
    // a third inside it: one warning naming both
    expect(setSceneComp(ids[2], '/project1/scenes/glass')[0]).toMatch(/^the scene COMP of Glass Harbor, \/project1\/scenes\/glass, is inside the scene of Night Signal/);
    expect(tdSceneOverlapWarnings(ids[1])[0]).toContain('contains the scene of Paper Moons (/project1/scenes/paper_moons) and Glass Harbor (/project1/scenes/glass)');
    expect(tdSceneOverlapsNow()).toEqual([{ outer: ids[1], inner: [ids[0], ids[2]] }]);
    // one COMP shared, or a name that only starts the same, is no overlap
    expect(setSceneComp(ids[1], '/project1/scenes/paper_moons')).toEqual([]);
    expect(setSceneComp(ids[2], '/project1/scenes/paper_moons_2')).toEqual([]);
    expect(tdSceneOverlapsNow()).toEqual([]);
    // a path written with a trailing slash is the same COMP
    expect(tdSceneOverlaps([{ id: 'a', sceneComp: '/project1/show/' }, { id: 'b', sceneComp: '/project1/show/b' }, { id: 'c', sceneComp: '/project1/show' }, { id: 'd', sceneComp: null }]))
      .toEqual([{ outer: 'a', inner: ['b'] }, { outer: 'c', inner: ['b'] }]);
  });

  it('TouchDesigner\'s own report counts too while it answers: the set-list songs it names, together with StruKture\'s', async () => {
    setSceneComp(ids[1], '/project1/night');
    host.sceneOverlaps = [{ song: ids[1], comp: '/project1/night', contains: [ids[2], 'song_gone'] }];
    expect(tdSceneOverlapsNow()).toEqual([]);
    await connectTd();
    expect(tdSceneOverlapsNow()).toEqual([{ outer: ids[1], inner: [ids[2]] }]);
    expect(tdSceneOverlapOf(ids[2])).toEqual({ contains: [], inside: [ids[1]] });
    // an assignment's own warnings are StruKture's: what TouchDesigner said before it heard of the change is not repeated
    expect(tdSceneOverlapWarnings(ids[2])).toEqual([]);
    expect(tdSceneOverlapsNow(false)).toEqual([]);
    disconnectTd();
    expect(tdSceneOverlapsNow()).toEqual([]);
  });

  it('one given in TouchDesigner is taken too, and the LOG warns', async () => {
    host.setlist = [entry(ids[1], '/project1', 'td', new Date(Date.now() + 60000).toISOString())];
    await connectTd();
    await vi.waitFor(() => expect(tdRecord(ids[1])?.sceneComp).toBe('/project1'));
    expect(tdLog()).toEqual(expect.arrayContaining([
      'TouchDesigner gave Night Signal the scene /project1',
      expect.stringMatching(/^SCENE — the scene COMP of Night Signal, \/project1, contains the scene of Paper Moons \(\/project1\/scenes\/paper_moons\) — /),
    ]));
  });
});