/**
 * NOTCH BRIDGE [0.34.0] — what does not need the helper: CREATE LANES (names, the first key on the saved value, one
 * undo step, what is skipped), the lanes' links in notch_status, the notch_ tools' refusals, FOLLOW THE MODEL opening
 * the panel, and the live link's body for the song as it plays.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { handleMcpRequest, resetFollowReads } from './mcp';
import { undo, undoDepth } from './notes';
import { E, setActiveSong, songDataFor } from './state';
import { useApp } from '@/store/app';
import { usePrefs } from '@/persist/prefs';
import { hasPanel } from '@/dock/tree';
import { useMoods } from './moods';
import type { Analysis } from './analysis';
import type { NotchInspect, NotchProperty } from './notchBridge';
import { notchBindings, notchSong, progressLine, useNotch } from './notchStore';
import { notchLanesBody } from './notchBridge';

function fakeAnalysis(): Analysis {
  const n = 600;
  const flat = new Float32Array(n).fill(0.5);
  const C = { full: flat, low: flat, bass: flat, mid: flat, high: flat, pitch: flat, energy: flat, brightness: flat, vocal: flat, density: flat };
  return { dur: 20, sr: 44100, C, pitchData: new Float32Array(0), wpk: new Float32Array(0), flux: new Float32Array(n), bpm: 120, beatDur: 0.5, beats: [0], downbeats: [0], events: { KICK: [], SNARE: [], HAT: [] }, allEvents: [], sections: [], bassNotes: [], totalBeats: 40 } as unknown as Analysis;
}
const prop = (name: string, o: Partial<NotchProperty> = {}): NotchProperty => ({ group: 'Attributes', name, channels: 1, value: '0.500000', keys: 0, wholeNumber: false, ambiguous: false, exposed: null, range: [0, 1], rangeFrom: 'default 0..1', drivenBy: [], ...o });
const INSPECT: NotchInspect = {
  helper: 'test', project: 'C:\\Shows\\Main.dfx', build: '1.0.2.024', composition: 'Comp',
  compositions: [{
    name: 'Comp', lengthSeconds: 30, nodes: 3, root: { node: 'Root', backgroundColour: '0,0,0,1', compositionAlpha: '1.000000', opaque: true }, linkNodes: ['StruKture Link'],
    nodeList: [
      { node: 'Orbit Camera', guid: 'E2', visible: true, properties: [prop('Camera Distance', { value: '10.000000', range: [16, 6], rangeFrom: 'exposed range' }), prop('Position', { channels: 3 })] },
      { node: 'Bloom', guid: 'E4', visible: true, properties: [prop('Amount', { group: 'Pre', ambiguous: true, value: '0.25' }), prop('Amount', { group: 'Post', ambiguous: true })] },
    ],
  }],
};

const call = async (name: string, args: Record<string, unknown> = {}) => {
  const r = (await handleMcpRequest('tools/call', { name, arguments: args })) as { content: { text: string }[]; isError: boolean };
  return { isError: r.isError, value: r.isError ? r.content[0].text : JSON.parse(r.content[0].text) };
};
const isOpen = (key: Parameters<typeof hasPanel>[1]) => { const d = useApp.getState().dock; return !!d.floats[key] || hasPanel(d.layout, key); };

beforeEach(() => {
  useApp.setState({ songs: [], activeSong: 0 });
  useApp.getState().choosePreset('STUDIO');
  usePrefs.setState({ mcpFollow: false, mcpDev: false });
  useMoods.setState({ moods: [] });
  const i = useApp.getState().addSong({ name: 'Glow', dur: 20, bpm: 120, nEv: 0, source: 'C:\\Music\\glow.wav' });
  const song = useApp.getState().songs[i];
  const d = songDataFor(song.id);
  d.analysis = fakeAnalysis();
  d.kfTracks = [{ id: 'kt1', name: 'Beam', addr: '', color: '#fff', smooth: true, keys: [[0, 0]] }];
  d.paramGroups = [];
  setActiveSong(song.id);
  useNotch.setState({ project: INSPECT.project, composition: 'Comp', inspect: INSPECT, busy: null, reports: {}, picked: {}, confirm: null, error: '' });
});

describe('notch_link_lanes (CREATE LANES)', () => {
  it('names each lane for its property and range, keys it on the saved value, in one undo step', async () => {
    const depth = undoDepth();
    const r = await call('notch_link_lanes', { properties: [{ node: 'Orbit Camera', property: 'Camera Distance' }, { node: 'bloom', group: 'Pre', property: 'amount', lo: 0, hi: 2 }] });
    expect(r.isError).toBe(false);
    expect(r.value.created.map((c: { name: string }) => c.name)).toEqual(['Orbit Camera › Camera Distance [16..6]', 'Bloom › Pre › Amount [0..2]']);
    expect(undoDepth()).toBe(depth + 1);
    const cam = E.kfTracks.find((t) => t.name.startsWith('Orbit Camera'))!;
    expect(cam.keys).toEqual([[0, 0.6, 'linear']]);                      // 10 on 16..6
    expect(E.kfTracks.find((t) => t.name.startsWith('Bloom'))!.keys[0][1]).toBeCloseTo(0.125, 12);
    // the lanes link: the same rule the helper bakes with
    expect(notchBindings().bindings.map((b) => [b.node, b.group, b.property, b.lo, b.hi])).toEqual([['Orbit Camera', 'Attributes', 'Camera Distance', 16, 6], ['Bloom', 'Pre', 'Amount', 0, 2]]);
    undo();
    expect(E.kfTracks.map((t) => t.name)).toEqual(['Beam']);
  });

  it('skips what a lane drives already or is not one number, and says what it did not find', async () => {
    await call('notch_link_lanes', { properties: [{ node: 'Orbit Camera', property: 'Camera Distance' }] });
    const r = await call('notch_link_lanes', { properties: [{ node: 'Orbit Camera', property: 'Camera Distance', lo: 0, hi: 1 }, { node: 'Orbit Camera', property: 'Position' }, { node: 'Bloom', property: 'Amount' }, { node: 'Nope', property: 'X' }] });
    expect(r.value.created).toEqual([]);
    expect(r.value.skipped.map((s: { why: string }) => s.why)).toEqual(['a lane drives it already', '3 channels — a lane drives a one-channel number']);
    expect(r.value.notFound).toEqual(['Bloom › Amount', 'Nope › X']);
    expect((await call('notch_link_lanes', { properties: [{ node: 'Bloom', group: 'Post', property: 'Amount', lo: 1 }] })).isError).toBe(true);
  });

  it('FOLLOW THE MODEL opens the NOTCH BRIDGE panel: the first notch_status (never the LOG), every write [0.41.0]', async () => {
    resetFollowReads();
    usePrefs.setState({ mcpFollow: true });
    expect(isOpen('notch')).toBe(false);
    await call('notch_status');
    await new Promise((r) => setTimeout(r, 30));
    expect(isOpen('notch')).toBe(true);
    expect(isOpen('log')).toBe(false);
    // closed by the operator, a model polling notch_status leaves the workspace as it is
    useApp.getState().closePanel('notch');
    const dock = JSON.stringify(useApp.getState().dock);
    for (let k = 0; k < 3; k++) await call('notch_status');
    await new Promise((r) => setTimeout(r, 30));
    expect(JSON.stringify(useApp.getState().dock)).toBe(dock);
    // a write shows its panel again
    await call('notch_link_lanes', { properties: [{ node: 'Orbit Camera', property: 'Camera Distance' }] });
    await new Promise((r) => setTimeout(r, 30));
    expect(isOpen('notch')).toBe(true);
  });
});

describe('notch_status and the steps outside the app', () => {
  it('reports the project, the links, the lanes that name nothing and where the outputs go', async () => {
    E.kfTracks.push({ id: 'kt2', name: 'Orbit Camera › Camera Distance [16..6]', addr: '', color: '#fff', smooth: false, keys: [[0, 0.6, 'linear']] }, { id: 'kt3', name: 'Ghost › Glow', addr: '', color: '#fff', smooth: true, keys: [] });
    const s = (await call('notch_status')).value;
    expect(s.composition).toBe('Comp');
    expect(s.bindings).toEqual([expect.objectContaining({ lane: 'Orbit Camera › Camera Distance [16..6]', lo: 16, hi: 6, rangeFrom: 'lane name' })]);
    expect(s.unmatchedLanes).toEqual(['Ghost › Glow']);
    expect(s.outputs).toEqual({ work: 'C:\\Shows\\Main_WORK.dfx', baked: 'C:\\Shows\\Main_BAKED.dfx', render: 'C:\\Shows\\Main_BAKED.mp4' });
    expect(s.live.on).toBe(false);
  });

  it('refuses where the helper is not (a browser) and checks its arguments', async () => {
    expect((await call('notch_prepare')).value).toMatch(/desktop app/);
    expect((await call('notch_render', { codec: 'gif' })).value).toMatch(/codec must be one of/);
    expect((await call('notch_bake', { fps: 0 })).value).toMatch(/fps must be/);
    expect((await call('notch_status', { nope: 1 })).isError).toBe(true);
  });
});

describe('the RENDER progress line', () => {
  it('says the share of frames done, the frame, the time so far and, after a few frames, the time left', () => {
    const t0 = 1_000_000;
    expect(progressLine({ progress: 0.01, stage: 'opacity probe', startedAt: t0 }, t0 + 5000)).toEqual({ pct: 1, text: '1 % · opacity probe' });
    // the first frame came at 20 s (after the probe), 300 of 600 done at 80 s: 60 s for 300 frames, 60 s left
    const p = { progress: 0.49, stage: 'rendering frame 300 of 600', startedAt: t0, firstFrameAt: t0 + 20_000, firstFrame: 1, frame: 300, frames: 600 };
    expect(progressLine(p, t0 + 80_000)).toEqual({ pct: 50, text: '50 % · frame 300 of 600 · 1:20 · about 1:00 left' });
    expect(progressLine({ ...p, frame: 3 }, t0 + 21_000).text).toBe('0 % · frame 3 of 600 · 0:21');           // too early to say
    expect(progressLine({ ...p, frame: 600 }, t0 + 140_000).text).toBe('100 % · frame 600 of 600 · 2:20');
    expect(progressLine({ progress: 0.92, stage: "adding the song's audio" }, t0).text).toBe("92 % · adding the song's audio");
    expect(progressLine(null, t0)).toEqual({ pct: 0, text: '' });
  });
});

describe('the live link body', () => {
  it('is the active song with its linked lanes, and moves with an edit', () => {
    E.kfTracks.push({ id: 'kt2', name: 'Orbit Camera › Camera Distance [16..6]', addr: '', color: '#fff', smooth: false, keys: [[0, 0.6, 'linear'], [8, 1]] });
    const song = notchSong()!;
    expect(song).toMatchObject({ name: 'Glow', durationSec: 20, beatDur: 0.5, audioPath: 'C:\\Music\\glow.wav' });
    const a = notchLanesBody(song, E.kfTracks, notchBindings().bindings, []);
    const body = JSON.parse(a.body);
    expect(body.lanes).toEqual([{ id: 'kt2', name: 'Orbit Camera › Camera Distance [16..6]', keys: [[0, 0.6, 'linear'], [8, 1, 'linear']] }]);
    expect(body.song.audioPath).toBeUndefined();
    E.kfTracks[1].keys[1][1] = 0.5;
    expect(notchLanesBody(song, E.kfTracks, notchBindings().bindings, []).version).not.toBe(a.version);
  });
});
