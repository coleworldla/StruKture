/**
 * BLENDER BRIDGE panel [0.72.0] — every state says what it is and what to do next (a browser, off with SWITCH ON, not
 * listening, waiting for the Blender on this computer or on another one, connected), LINKED LANES, NEW LANES from the
 * scene, BAKE and its question, a model's row focus, and every control's help (auditHoverHelp).
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as mockFeed from '@/test/unrealFeedMock';
import { goldenStatus, installBlenderHost, removeUnrealHost, type FakeUnrealHost } from '@/test/unrealHost';

vi.mock('@/engine/unrealFeed', () => ({ startUnrealFeed: vi.fn(() => () => undefined), flushUnrealFeed: vi.fn(), unrealTransportState: vi.fn() }));
vi.mock('@/engine/blenderFeed', () => ({ startBlenderFeed: vi.fn(() => () => undefined), flushBlenderFeed: vi.fn((o?: { baked?: boolean }) => mockFeed.testFlushUnrealFeed(o)), blenderTransportState: vi.fn() }));
vi.mock('@/engine/lanesFeedSource', () => ({ currentLanesFeed: vi.fn((id: string | null, o?: { kind?: 'keys' | 'baked' | 'raw' }) => mockFeed.testCurrentLanesFeed(id, o)), moodsBodyFor: vi.fn() }));

import { BlenderBridgeCaption, BlenderBridgePanel } from './BlenderBridge';
import { useApp } from '@/store/app';
import { usePrefs } from '@/persist/prefs';
import { defaultSettings, useSettings } from '@/settings/settings';
import { allSongData, E, setActiveSong, songDataFor } from '@/engine/state';
import { useMoods } from '@/engine/moods';
import { useTransport } from '@/engine/clock';
import { focusBlenderRow } from '@/engine/viewFocus';
import { resetBlenderLinkForTest, useBlenderLink } from '@/engine/blenderLink';
import { resetBlenderStoreForTest, useBlender } from '@/engine/blenderStore';
import { normalizeBindings, normalizeInspect } from '@/engine/unrealBridge';
import { auditHoverHelp } from '@/shell/hoverHelpContent';
import type { Analysis } from '@/engine/analysis';
import type { UnrealBridgeStatus } from '@/engine/unrealProtocol';

let host: HTMLDivElement;
let root: Root;
let ue: FakeUnrealHost;
let songId = '';

const ROWS = [
  { laneId: 'kt1', lane: 'Cube › Transform › Location Z [0..3]', target: 'Cube › Transform › Location Z', actor: 'Cube', component: 'Transform', property: 'Location Z', lo: 0, hi: 3, rangeFrom: 'name', status: 'ok', value: 1.5 },
  { laneId: 'kt2', lane: 'Ghost › X', target: '', actor: 'Ghost', property: 'X', lo: 0, hi: 1, rangeFrom: 'default', status: 'no-actor', value: null, note: 'no object named Ghost' },
  { laneId: 'kt3', lane: 'Suzanne › Subdivision › Levels [0..4]', target: 'Suzanne › Subdivision › Levels', actor: 'Suzanne', property: 'Levels', lo: 0, hi: 4, rangeFrom: 'name', status: 'problem', value: null, integer: true, note: 'a driver sets it' },
];
const SCENE = {
  ok: true, project: 'paper_moons.blend', level: 'Stage', levelVersion: '4', truncated: false,
  actors: [
    { name: 'Lamp', label: 'Lamp', class: 'LIGHT', path: 'objects/Lamp', mobility: '', hidden: true, components: [
      { name: 'Light', class: '', root: false, properties: [
        { name: 'Power', path: 'energy', type: 'float', value: 500, lo: 0, hi: null, suggested: [0, 1000], integer: false, keyable: true, units: 'W', ambiguous: true, note: '' },
        { name: 'Radius', path: 'radius', type: 'float', value: 0.1, lo: 0, hi: null, suggested: [0, 1], integer: false, keyable: false, units: 'm', ambiguous: true, note: 'a driver sets it' }] }] },
    { name: 'Cube', label: 'Cube', class: 'MESH', path: 'objects/Cube', mobility: '', hidden: false, components: [
      { name: 'Transform', class: '', root: true, properties: [{ name: 'Location Z', path: 'location[2]', type: 'float', value: 0, lo: null, hi: null, suggested: [-1, 1], integer: false, keyable: true, units: 'm', ambiguous: true, note: '' }] }] },
  ],
};

const show = () => act(() => root.render(<><BlenderBridgeCaption /><BlenderBridgePanel /></>));
const text = () => host.textContent ?? '';
const audit = () => auditHoverHelp(host).map((x) => `${x.help.title}: ${x.help.description}`);
const button = (label: string) => [...host.querySelectorAll('button')].find((b) => b.textContent?.startsWith(label)) as HTMLButtonElement;
const status = (patch: Partial<UnrealBridgeStatus> = {}): UnrealBridgeStatus => {
  const g = goldenStatus();
  return { ...g, port: 47980, interface: '127.0.0.1', interfaceName: 'this computer', addresses: ['127.0.0.1'], beacon: { ...g.beacon, port: 47989 }, lastRefused: null, requests: [],
    primary: { ...g.primary!, host: 'EDIT-PC', address: '127.0.0.1', project: 'paper_moons.blend', level: 'Stage', levelVersion: '4', engine: '5.2.1', plugin: '0.1.0', helloAgoSec: 0.3 }, ...patch };
};
function native(st: UnrealBridgeStatus | null, prefs: Record<string, unknown> = {}) {
  ue = installBlenderHost();
  usePrefs.setState({ blenderBridge: { on: true, iface: '127.0.0.1', ifaceName: '', port: 47980, beacon: true, allowRouted: false, ...prefs } });
  useBlenderLink.setState({ status: st });
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  resetBlenderLinkForTest();
  try { localStorage.removeItem('strukture-blender-v1'); } catch { /* none */ }
  resetBlenderStoreForTest();
  removeUnrealHost();
  useSettings.setState({ set: defaultSettings() });
  usePrefs.setState({ blenderBridge: { on: false, iface: '', ifaceName: '', port: 47980, beacon: true, allowRouted: false } });
  useTransport.setState({ playing: false });
  useMoods.setState({ moods: [] });
  allSongData().clear();
  useApp.setState({ songs: [], activeSong: 0 });
  const i = useApp.getState().addSong({ name: 'Glow', dur: 20, bpm: 120, nEv: 0, source: 'C:\\Music\\glow.wav', fingerprint: { sha256: 'c'.repeat(64), size: 9, durationSec: 20 } });
  songId = useApp.getState().songs[i].id;
  const d = songDataFor(songId);
  const flat = new Float32Array(600).fill(0.5);
  d.analysis = { dur: 20, sr: 44100, C: { full: flat, low: flat, bass: flat, mid: flat, high: flat, pitch: flat, energy: flat, brightness: flat, vocal: flat, density: flat }, pitchData: new Float32Array(0), wpk: new Float32Array(0), flux: flat,
    bpm: 120, beatDur: 0.5, beats: [0], downbeats: [0], events: { KICK: [], SNARE: [], HAT: [] }, allEvents: [], sections: [] } as unknown as Analysis;
  d.kfTracks = ROWS.map((r) => ({ id: r.laneId, name: r.lane, addr: '', color: '#fff', smooth: true, keys: [[0, 0.5]] }));
  d.paramGroups = [];
  setActiveSong(songId);
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); resetBlenderLinkForTest(); removeUnrealHost(); vi.unstubAllGlobals(); });

describe('BLENDER BRIDGE panel', () => {
  it('a browser says where it runs', () => {
    show();
    expect(text()).toContain('The BLENDER BRIDGE runs in the StruKture desktop app.');
    expect(host.querySelector('[data-blender-row="live"]')).toBeNull();
    expect(audit()).toEqual([]);
  });

  it('off: SWITCH ON is the one thing to press, and it serves this computer', async () => {
    native(null, { on: false, iface: '' });
    show();
    expect(text()).toContain('The bridge is off. Switched on, it serves the Blender on this computer, port 47980.');
    expect(text()).not.toContain('switch it on in Settings');                  // the button is right there
    expect(audit()).toEqual([]);
    await act(async () => { button('SWITCH ON').click(); await vi.waitFor(() => expect(ue.status.running).toBe(true)); });
    expect(usePrefs.getState().blenderBridge).toMatchObject({ on: true, iface: '127.0.0.1' });
  });

  it('not listening: why, and the way to its Settings page', () => {
    native(status({ running: false, error: 'port 47980 is already in use on this computer', errorCode: 'port-in-use', primary: null }));
    show();
    expect(host.querySelector('.ub-error')?.textContent).toContain('port 47980 is already in use');
    act(() => button('SETTINGS › BLENDER BRIDGE').click());
    expect(useApp.getState()).toMatchObject({ settingsOpen: true, stTab: 'blender' });
    useApp.getState().openSettings(false);
    expect(audit()).toEqual([]);
  });

  it('waiting: on this computer no token is asked for; for another computer the token and the address are there', () => {
    native(status({ primary: null }));
    show();
    expect(text()).toContain('It connects by itself.');
    expect(button('📁 REVEAL ADD-ON')).toBeTruthy();
    expect(text()).not.toContain('TOKEN');
    expect(audit()).toEqual([]);
    act(() => native(status({ primary: null, interface: '192.168.1.5', interfaceName: 'Ethernet 2', addresses: ['192.168.1.5', '127.0.0.1'], lastRefused: { address: '192.168.1.30', code: 'auth', agoSec: 12.2, count: 3 } }), { iface: '192.168.1.5', ifaceName: 'Ethernet 2' }));
    show();
    expect(text()).toContain('type the address 192.168.1.5, port 47980');
    expect(button('COPY TOKEN')).toBeTruthy();
    expect(text()).toContain('Last refused: 192.168.1.30');
    expect(text()).not.toMatch(/unreal/i);
    expect(audit()).toEqual([]);
  });

  it('connected: the file, what each lane drives with why not, and nothing speaks of Unreal', () => {
    native(status());
    useBlender.setState({ bindings: { ...normalizeBindings({ v: 1, type: 'bindings', rev: 1, song: songId, lanesVersion: 'k1', rows: ROWS }, Date.now()) } });
    show();
    for (const s of ['paper_moons.blend', 'Stage', '5.2.1', 'StruKture Link 0.1.0', 'EDIT-PC · 127.0.0.1']) expect(text()).toContain(s);
    const rows = [...host.querySelectorAll('[data-blender-lane]')];
    expect(rows.map((r) => r.querySelector('.ub-chip')?.textContent)).toEqual(['OK', 'NOT FOUND', 'PROBLEM']);
    expect(rows[0].textContent).toContain('0..3');
    expect(rows[1].querySelector('.ub-chip')?.getAttribute('data-help')).toContain('no object named Ghost');
    expect(rows[2].querySelector('.ub-chip')?.getAttribute('data-help')).toContain('a driver sets it');
    const said = [text(), ...[...host.querySelectorAll('[data-help]')].flatMap((e) => ['data-help', 'data-help-title', 'data-help-disabled', 'title'].map((a) => e.getAttribute(a) ?? ''))].join('\n');
    expect(said).not.toMatch(/unreal|\bactors?\b|level sequence|\/Game\//i);
    expect(audit()).toEqual([]);
  });

  it('NEW LANES: a value a lane drives and one Blender does not key cannot be ticked; the ticked one becomes a lane', () => {
    native(status());
    useBlender.setState({
      inspect: { ...normalizeInspect(SCENE, Date.now()) },
      bindings: { ...normalizeBindings({ v: 1, type: 'bindings', rev: 1, song: songId, lanesVersion: 'k1', rows: ROWS }, Date.now()) },
    });
    show();
    const boxes = () => Object.fromEntries([...host.querySelectorAll('.ub-prop')].map((r) => [r.querySelector('.ub-pname')!.textContent, r.querySelector('input') as HTMLInputElement]));
    expect(Object.entries(boxes()).map(([k, b]) => [k, b.disabled])).toEqual([['Transform › Location Z', true], ['Light › Power', false], ['Light › Radius', true]]);
    expect(button('NEW LANES').disabled).toBe(true);
    act(() => boxes()['Light › Power'].click());
    expect(audit()).toEqual([]);
    act(() => button('NEW LANES (1)').click());
    expect(E.kfTracks.at(-1)).toMatchObject({ name: 'Lamp › Light › Power [0..1000]' });
    expect(E.kfTracks.at(-1)!.keys[0][1]).toBe(0.5);
    expect(text()).toContain('1 lane made');
  });

  it('BAKE: the question shows the add-on\'s words with REPLACE and KEEP', () => {
    native(status());
    const message = '2 linked values already have keyframes made or changed in Blender: Cube › Location Z, Lamp › Power';
    useBlender.setState({ confirm: { songId, assetPath: 'Stage', message, existing: { songId: '', songName: '', project: '', bakedAt: '', lanesVersion: '', editedInSequencer: true, revision: '' } } as never });
    show();
    expect(host.querySelector('[data-blender-row="bake"]')!.textContent).toContain(message);
    expect(button('REPLACE')).toBeTruthy();
    act(() => button('KEEP').click());
    expect(useBlender.getState().confirm).toBeNull();
    expect(audit()).toEqual([]);
  });

  it('a model\'s focus flashes its row', () => {
    native(status());
    show();
    act(() => { focusBlenderRow('bake'); });
    expect(host.querySelector('[data-blender-row="bake"]')!.className).toContain('ub-flash');
    expect(host.querySelector('[data-blender-row="live"]')!.className).not.toContain('ub-flash');
  });
});
