import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readShowContext, resetShowContextForTest } from './showCheckContext';
import { emptyIntegrations } from './showChecks/derive';
import { useApp } from '@/store/app';
import { defaultSettings, useSettings } from '@/settings/settings';
import { setFileStore } from '@/persist/fs';
import { MemoryFileStore } from '@/persist/fsMemory';
import { allSongData, setActiveSong, songDataFor, type KfTrack } from './state';
import type { Analysis } from './analysis';
import { fakeComp, fakeFloat, installTdHost, type FakeTd } from '@/test/tdHost';
import { bakeTdSong, connectTd, disconnectTd, setStartTc, setTdSettings, useTouchDesigner } from './tdStore';

/**
 * SHOW CHECK's TOUCHDESIGNER BRIDGE reader (showCheckContext readIntegrations): the store's last status of the
 * Strukture Timeline component, what StruKture read of its operators and each song's record, read into the slice the
 * eight INTEGRATIONS checks look at — only in the desktop app, only once the bridge was used or the project gives a
 * song a scene, never a request or a write.
 */
const opts = { deep: false, operator: false, hidden: false };
const fakeAnalysis = (dur: number): Analysis => ({ dur, beatDur: 0.5, bpm: 120, beats: [0], downbeats: [0], sections: [], totalBeats: dur * 2 } as unknown as Analysis);
const lanes = (): KfTrack[] => [{ id: 'k1', name: 'geo1 › tx [-2..2]', addr: '', color: '#fff', smooth: false, keys: [[0, 0, 'linear'], [8, 1, 'smooth'], [16, 0.25, 'linear']] }];
let host: FakeTd;
const ids: string[] = [];
/** every lane here binds under the TARGET /project1/scene, outside the songs' scene COMPs */
const outside = (songs: string[]) => songs.map((songId) => ({ songId, lanes: ['geo1 › tx [-2..2]'], td: 0 }));

function addSong(name: string, sha: string, tc: string, scene = true): string {
  const i = useApp.getState().addSong({ name, dur: 20, bpm: 120, nEv: 0, source: `C:/Music/${name}.wav`, tcOffset: tc, fingerprint: { sha256: sha.repeat(64), size: 1, durationSec: 20 } }, { activate: false });
  const id = useApp.getState().songs[i].id;
  const d = songDataFor(id);
  d.analysis = fakeAnalysis(20);
  d.kfTracks = lanes();
  d.paramGroups = [];
  d.touchdesigner = { ...(scene ? { sceneComp: `/project1/scenes/${name.toLowerCase().replace(/ /g, '_')}` } : {}), target: '/project1/scene', bindings: [] };
  return id;
}

beforeEach(() => {
  resetShowContextForTest();
  window.__JUCE__ = { backend: { emitEvent: () => undefined, addEventListener: () => undefined, invoke: () => undefined } };
  setFileStore(new MemoryFileStore());
  useSettings.setState({ set: { ...defaultSettings(), fps: '30' } });
  useApp.setState({ songs: [], activeSong: 0 });
  allSongData().clear();
  setActiveSong(null);
  host = installTdHost();
  host.ops.set('/project1/scene', fakeComp('/project1/scene', [], [{ path: '/project1/scene/geo1', name: 'geo1', type: 'geometryCOMP' }]));
  host.ops.set('/project1/scene/geo1', fakeComp('/project1/scene/geo1', [fakeFloat('tx', { normMin: -5, normMax: 5 })], []));
  host.ops.set('/project1/scenes', fakeComp('/project1/scenes', [], ['paper_moons', 'night_signal', 'glass_harbor', 'low_tide'].map((n) => ({ path: `/project1/scenes/${n}`, name: n, type: 'baseCOMP' }))));
  setTdSettings({ host: '127.0.0.1', port: 47940, pin: '', autoConnect: false });
  useTouchDesigner.setState({ connected: false, status: null, error: '', busy: null, progress: null, selected: null, inspects: {}, thumbs: {}, lastBake: null, lastBakeAll: null, rev: 0 });
  ids.length = 0;
  ids.push(addSong('Paper Moons', 'a', '01:00:00:00'), addSong('Night Signal', 'b', '01:05:00:00'), addSong('Glass Harbor', 'c', '01:10:00:00'), addSong('Low Tide', 'd', '01:15:00:00'));
});
afterEach(() => {
  disconnectTd();
  host.uninstall();
  delete window.__JUCE__;
  useApp.setState({ songs: [], activeSong: 0 });
});

describe('readIntegrations › touchdesigner', () => {
  it('empty when the panel was never used and no song has a scene', async () => {
    for (const id of ids) songDataFor(id).touchdesigner = { target: '/project1/scene', bindings: [] };
    const c = await readShowContext(opts);
    expect(c.failed.integrations).toBeUndefined();
    expect(c.integrations.touchdesigner).toEqual(emptyIntegrations().touchdesigner);
    expect(host.requests).toEqual([]);
  });

  it('a project whose songs have scenes is read before the panel is opened: not connected, no request', async () => {
    const c = await readShowContext(opts);
    expect(c.integrations.touchdesigner).toEqual({ used: true, connected: false, clock: null, clockSource: null, clockElsewhere: {}, stale: [], incomplete: [], notBaked: [], missing: [], timesDiffer: [], strays: [], showRate: null, overlaps: [], gpuHot: null, bindingsOutside: outside(ids) });
    expect(host.requests).toEqual([]);
  });

  it('scene COMPs inside each other come from the songs\' own scene COMPs: TouchDesigner away, a FILLER aside', async () => {
    songDataFor(ids[1]).touchdesigner!.sceneComp = '/project1/scenes';
    useApp.getState().addSong({ name: 'Juno Hale Walk-in', dur: null, bpm: 120, nEv: 0, source: '', filler: { bars: 4, bpm: 120 } }, { activate: false });
    const filler = useApp.getState().songs.find((s) => s.filler)!.id;
    songDataFor(filler).touchdesigner = { sceneComp: '/project1/scenes/walk_in', bindings: [] };
    const c = await readShowContext(opts);
    expect(c.integrations.touchdesigner.connected).toBe(false);
    expect(c.integrations.touchdesigner.overlaps).toEqual([{ outer: ids[1], inner: [ids[0], ids[2], ids[3]] }]);
    expect(host.requests).toEqual([]);
  });
  it('used but not answering: connected false, nothing listed (what TouchDesigner holds is not known)', async () => {
    host.down();
    await expect(connectTd()).rejects.toThrow(/did not answer/);
    const c = await readShowContext(opts);
    expect(c.integrations.touchdesigner).toEqual({ used: true, connected: false, clock: null, clockSource: null, clockElsewhere: {}, stale: [], incomplete: [], notBaked: [], missing: [], timesDiffer: [], strays: [], showRate: null, overlaps: [], gpuHot: null, bindingsOutside: outside(ids) });
  });

  it('lists stale, not baked and differing songs in set-list order', async () => {
    await connectTd();
    // Paper Moons and Glass Harbor baked; then Paper Moons' lanes change and Glass Harbor's Start TC moves
    await bakeTdSong(ids[2]);
    await bakeTdSong(ids[0]);
    songDataFor(ids[0]).kfTracks[0].keys[1][1] = 0.4;
    setStartTc(ids[2], '01:11:00:00');
    // a song without a scene COMP is not one TouchDesigner should hold
    songDataFor(ids[3]).touchdesigner = { target: '/project1/scene', bindings: [] };
    const before = host.requests.length;
    const c = await readShowContext(opts);
    expect(c.integrations.touchdesigner).toEqual({
      used: true, connected: true, clock: 'LOST', clockSource: 'timecode', clockElsewhere: {},
      stale: [ids[0]], incomplete: [], notBaked: [ids[1]], missing: [], timesDiffer: [ids[2]], strays: [],
      // the pretend component's Show Rate is 60, the set list's timecode 30
      showRate: { td: 60, show: 30 }, overlaps: [], gpuHot: null, bindingsOutside: outside(ids.slice(0, 3)),
    });
    // SHOW CHECK only reads: no request went to TouchDesigner
    expect(host.requests.slice(before).filter((q) => !q.url.endsWith('/status'))).toEqual([]);
    // a scene baked at another rate than TouchDesigner runs at now is stale
    host.rate = 50;
    await connectTd();
    expect((await readShowContext(opts)).integrations.touchdesigner.stale).toEqual([ids[0], ids[2]]);
    // at the set list's rate there is nothing to say of the Show Rate
    host.rate = 30;
    await connectTd();
    expect((await readShowContext(opts)).integrations.touchdesigner.showRate).toBeNull();
  });

  it('a graphics card at its limit is gpuHot, in figures; TouchDesigner\'s overlap report joins StruKture\'s while it answers', async () => {
    host.gpu = {
      controlCook: true, unload: true, method: 'progressive', budgetMs: 2, prerollSec: 4, delayFrames: 2, scenes: [],
      card: { name: 'Test Card', source: 'nvml', loadPct: 40, vramUsedGb: 22, vramTotalGb: 24, tempC: 86, powerW: null },
    };
    host.sceneOverlaps = [{ song: ids[0], comp: '/project1/scenes/paper_moons', contains: [ids[1]] }];
    await connectTd();
    const t = (await readShowContext(opts)).integrations.touchdesigner;
    expect(t.gpuHot).toEqual({ why: ['VRAM 22.0 of 24.0 GB', '86 °C'] });
    expect(t.overlaps).toEqual([{ outer: ids[0], inner: [ids[1]] }]);
    host.gpu = { ...host.gpu, card: { ...host.gpu.card!, vramUsedGb: 8, tempC: 60 } };
    await connectTd();
    expect((await readShowContext(opts)).integrations.touchdesigner.gpuHot).toBeNull();
  });

  it('lanes driving operators outside their song\'s scene COMP: by StruKture\'s own bindings, TouchDesigner away too; TouchDesigner\'s count while it answers', async () => {
    // Paper Moons' lane bound inside its scene COMP, Night Signal's and Glass Harbor's not; Low Tide's no scene
    songDataFor(ids[0]).touchdesigner!.target = '/project1/scenes/paper_moons';
    songDataFor(ids[3]).touchdesigner = { target: '/project1/scene', bindings: [] };
    expect((await readShowContext(opts)).integrations.touchdesigner.bindingsOutside).toEqual(outside([ids[1], ids[2]]));
    // TouchDesigner counts channels outside Paper Moons' scene (a count, or a list) — read only while it answers
    await connectTd();
    await bakeTdSong(ids[0]);
    disconnectTd();
    const s = useTouchDesigner.getState();
    useTouchDesigner.setState({ connected: true, status: { ...s.status!, scenes: s.status!.scenes.map((x) => (x.id === ids[0] ? { ...x, bindingsOutside: 2 } : x)) } });
    expect((await readShowContext(opts)).integrations.touchdesigner.bindingsOutside).toEqual([{ songId: ids[0], lanes: [], td: 2 }, ...outside([ids[1], ids[2]])]);
    useTouchDesigner.setState({ connected: true, status: { ...s.status!, scenes: s.status!.scenes.map((x) => (x.id === ids[0] ? { ...x, bindingsOutside: ['/project1/fx', '/project1/lights/l1', '/project1/scene/geo1'] } : x)) } });
    expect((await readShowContext(opts)).integrations.touchdesigner.bindingsOutside[0]).toEqual({ songId: ids[0], lanes: [], td: 3 });
    useTouchDesigner.setState({ connected: false });
    expect((await readShowContext(opts)).integrations.touchdesigner.bindingsOutside).toEqual(outside([ids[1], ids[2]]));
  });

  it('a bake that left a lane out is INCOMPLETE, naming the lane; a song with a scene and no lane counts as not baked', async () => {
    await connectTd();
    songDataFor(ids[0]).kfTracks.push({ id: 'k2', name: 'geo1 › ty', addr: '', color: '#fff', smooth: false, keys: [[0, 0, 'linear'], [8, 1, 'linear']] });
    const r = await bakeTdSong(ids[0]);
    expect(r.ok).toBe(false);
    songDataFor(ids[1]).kfTracks = [];
    const t = (await readShowContext(opts)).integrations.touchdesigner;
    expect(t.incomplete).toEqual([{ songId: ids[0], lanes: ['geo1 › ty'] }]);
    expect(t.stale).toEqual([]);
    expect(t.notBaked).toEqual([ids[1], ids[2], ids[3]]);
  });

  it('scenes of songs no longer in the set list: listed by id, with the set-list song whose time one plays into', async () => {
    await connectTd();
    await bakeTdSong(ids[1]);
    useApp.getState().removeSong(1);
    await connectTd();
    expect((await readShowContext(opts)).integrations.touchdesigner.strays).toEqual([{ id: ids[1], overlaps: null }]);
    // Paper Moons moved to start just before the stray scene: TouchDesigner could play the old scene in its time
    setStartTc(ids[0], '01:04:55:00');
    expect((await readShowContext(opts)).integrations.touchdesigner.strays).toEqual([{ id: ids[1], overlaps: ids[0] }]);
  });

  it('missing names the song and what is missing', async () => {
    await connectTd();
    await bakeTdSong(ids[0]);
    // the poll stopped (it would read the pretend component's status over the one set here), still connected
    disconnectTd();
    const s = useTouchDesigner.getState();
    // what StruKture last read: the scenes root without Night Signal's COMP, geo1 without tx; TouchDesigner's own count for Glass Harbor
    useTouchDesigner.setState({
      connected: true,
      inspects: {
        ...s.inspects,
        '/project1/scenes': fakeComp('/project1/scenes', [], [{ path: '/project1/scenes/paper_moons', name: 'paper_moons', type: 'baseCOMP' }, { path: '/project1/scenes/glass_harbor', name: 'glass_harbor', type: 'baseCOMP' }, { path: '/project1/scenes/low_tide', name: 'low_tide', type: 'baseCOMP' }]),
        '/project1/scene/geo1': fakeComp('/project1/scene/geo1', [], []),
      },
      status: { ...s.status!, scenes: [...s.status!.scenes, { ...s.status!.scenes[0], id: ids[2], name: 'Glass Harbor', startTc: '01:10:00:00', missing: ['c1', 'c2'] }] },
    });
    const c = await readShowContext(opts);
    expect(c.integrations.touchdesigner.missing).toEqual([
      { songId: ids[0], what: 'the parameter /project1/scene/geo1 › tx (lane geo1 › tx [-2..2])' },
      { songId: ids[1], what: 'the scene COMP /project1/scenes/night_signal' },
      { songId: ids[1], what: 'the parameter /project1/scene/geo1 › tx (lane geo1 › tx [-2..2])' },
      { songId: ids[2], what: 'the parameter /project1/scene/geo1 › tx (lane geo1 › tx [-2..2])' },
      { songId: ids[3], what: 'the parameter /project1/scene/geo1 › tx (lane geo1 › tx [-2..2])' },
    ]);
    // geo1 read again with tx: only TouchDesigner's own count is left, for the scene that reports it
    useTouchDesigner.setState({ inspects: { ...useTouchDesigner.getState().inspects, '/project1/scene/geo1': fakeComp('/project1/scene/geo1', [fakeFloat('tx')], []) } });
    expect((await readShowContext(opts)).integrations.touchdesigner.missing).toEqual([
      { songId: ids[1], what: 'the scene COMP /project1/scenes/night_signal' },
      { songId: ids[2], what: '2 bound parameters of its scene' },
    ]);
  });

  it('in the browser: the idle slice', async () => {
    await connectTd();
    delete window.__JUCE__;
    const c = await readShowContext(opts);
    expect(c.integrations.touchdesigner).toEqual(emptyIntegrations().touchdesigner);
  });
});
