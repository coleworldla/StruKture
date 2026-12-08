/**
 * UNREAL BRIDGE panel [0.41.0] — every state says what it is (a browser, off, off with no network, not listening,
 * waiting with the last refusal, paired, a TEST CLIENT, watchers), every control says what it does (auditHoverHelp), the
 * BINDINGS table, MOODS UP, REPLACE?, Unreal's notes, TEST LIVE AGAIN, and a model's row focus.
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as mockFeed from '@/test/unrealFeedMock';
import { goldenStatus, installUnrealHost, removeUnrealHost } from '@/test/unrealHost';

vi.mock('@/engine/unrealFeed', () => ({
  startUnrealFeed: vi.fn(() => () => undefined),
  flushUnrealFeed: vi.fn((o?: { baked?: boolean }) => mockFeed.testFlushUnrealFeed(o)),
  unrealTransportState: vi.fn(),
}));
vi.mock('@/engine/lanesFeedSource', () => ({
  currentLanesFeed: vi.fn((id: string | null, o?: { kind?: 'keys' | 'baked' | 'raw' }) => mockFeed.testCurrentLanesFeed(id, o)),
  moodsBodyFor: vi.fn(),
}));

import { UnrealBridgeCaption, UnrealBridgePanel } from './UnrealBridge';
import { useApp } from '@/store/app';
import { usePrefs } from '@/persist/prefs';
import { defaultSettings, useSettings } from '@/settings/settings';
import { allSongData, setActiveSong, songDataFor } from '@/engine/state';
import { setMoodWeight, useMoods } from '@/engine/moods';
import { useTransport } from '@/engine/clock';
import { useViewFocus } from '@/engine/viewFocus';
import { resetUnrealLinkForTest, useUnrealLink } from '@/engine/unrealLink';
import { resetUnrealStoreForTest, useUnreal } from '@/engine/unrealStore';
import { normalizeBindings, normalizeInspect } from '@/engine/unrealBridge';
import { auditHoverHelp } from '@/shell/hoverHelpContent';
import type { Analysis } from '@/engine/analysis';
import type { UnrealBridgeStatus } from '@/engine/unrealProtocol';

let host: HTMLDivElement;
let root: Root;
let songId = '';

function fakeAnalysis(): Analysis {
  const n = 600;
  const flat = new Float32Array(n).fill(0.5);
  const C = { full: flat, low: flat, bass: flat, mid: flat, high: flat, pitch: flat, energy: flat, brightness: flat, vocal: flat, density: flat };
  return { dur: 20, sr: 44100, C, pitchData: new Float32Array(0), wpk: new Float32Array(0), flux: new Float32Array(n), bpm: 120, beatDur: 0.5, beats: [0], downbeats: [0], events: { KICK: [], SNARE: [], HAT: [] }, allEvents: [], sections: [], bassNotes: [], totalBeats: 40 } as unknown as Analysis;
}

const ROWS = [
  { laneId: 'kt1', lane: 'Cube 8 › Location Z [0..300]', target: 'Cube 8 › RelativeLocation.Z', actor: 'Cube 8', property: 'Location Z', lo: 0, hi: 300, rangeFrom: 'name', status: 'ok', value: 60 },
  { laneId: 'kt2', lane: 'Ghost › X', target: '', actor: 'Ghost', property: 'X', lo: 0, hi: 1, rangeFrom: 'default', status: 'no-actor', value: null },
  { laneId: 'kt3', lane: 'Lamp › Intensity [0..8]', target: 'Lamp › Intensity', actor: 'Lamp', property: 'Intensity', lo: 0, hi: 8, rangeFrom: 'name', status: 'problem', value: null, note: 'a Static light' },
  { laneId: 'kt4', lane: 'Empty', target: 'Cube 8 › Scale', actor: 'Cube 8', property: 'Scale', lo: 0, hi: 2, rangeFrom: 'group', status: 'no-keys', value: null, groupId: 'pg1' },
  { laneId: 'kt5', lane: 'Floating', target: '', actor: '', property: '', lo: 0, hi: 1, rangeFrom: 'default', status: 'unbound', value: null, groupId: 'pg1', integer: true },
];

const status = (patch: Partial<UnrealBridgeStatus> = {}): UnrealBridgeStatus => ({ ...goldenStatus(), lastRefused: null, requests: [], ...patch });
const show = () => act(() => root.render(<><UnrealBridgeCaption /><UnrealBridgePanel /></>));
const text = () => host.textContent ?? '';
const audit = () => auditHoverHelp(host).map((x) => `${x.help.title}: ${x.help.description}`);

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  resetUnrealLinkForTest();
  try { localStorage.removeItem('strukture-unreal-v1'); } catch { /* none */ }
  resetUnrealStoreForTest();
  removeUnrealHost();
  useSettings.setState({ set: defaultSettings() });
  usePrefs.setState({ unrealBridge: { on: false, iface: '', ifaceName: '', port: 47930, beacon: true, allowRouted: false } });
  useTransport.setState({ playing: false });
  useMoods.setState({ moods: [] });
  allSongData().clear();
  useApp.setState({ songs: [], activeSong: 0 });
  const i = useApp.getState().addSong({ name: 'Glow', dur: 20, bpm: 120, nEv: 0, source: 'C:\\Music\\glow.wav', fingerprint: { sha256: 'c'.repeat(64), size: 9, durationSec: 20 } });
  songId = useApp.getState().songs[i].id;
  const d = songDataFor(songId);
  d.analysis = fakeAnalysis();
  d.kfTracks = ROWS.map((r) => ({ id: r.laneId, name: r.lane, addr: '', color: '#fff', smooth: true, keys: r.laneId === 'kt4' || r.laneId === 'kt5' ? [] : [[0, 0.5]] }));
  d.paramGroups = [];
  setActiveSong(songId);
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  resetUnrealLinkForTest();
  removeUnrealHost();
  vi.unstubAllGlobals();
});

function native(st: UnrealBridgeStatus | null, prefs: Partial<ReturnType<typeof usePrefs.getState>['unrealBridge']> = {}) {
  installUnrealHost();
  usePrefs.setState({ unrealBridge: { on: true, iface: '192.168.1.5', ifaceName: 'Ethernet 2', port: 47930, beacon: true, allowRouted: false, ...prefs } });
  useUnrealLink.setState({ status: st });
}

describe('UNREAL BRIDGE panel — every state', () => {
  it('a browser: the strip, where it runs, the footer', () => {
    show();
    expect(text()).toContain('The UNREAL BRIDGE runs in the StruKture desktop app.');
    expect(text()).toContain('Unreal Engine · runs in the desktop app');
    expect(host.querySelector('[data-unreal-row="live"]')).toBeNull();
    expect(text()).toContain('TEST LIVE saves nothing it moves — switch it off and the actors go back');
    expect(audit()).toEqual([]);
  });

  it('an older host says it is one', () => {
    installUnrealHost({ older: true });
    show();
    expect(text()).toContain('This StruKture host has no UNREAL BRIDGE — it is an older build; update StruKture.');
    expect(audit()).toEqual([]);
  });

  it('off, and off with no network picked', () => {
    native(null, { on: false, iface: '' });
    show();
    expect(text()).toContain('UNREAL BRIDGE off — pick the show network and switch it on in Settings › UNREAL BRIDGE');
    expect(text()).toContain('The bridge stays off until you switch it on. It listens on the network you pick, port 47930.');
    expect(text()).toContain('Unreal Engine · off — Settings › UNREAL BRIDGE');
    const toggle = host.querySelector('[data-unreal-row="live"] .mini-toggle') as HTMLElement;
    expect(toggle.getAttribute('aria-disabled')).toBe('true');
    expect(toggle.getAttribute('data-help-disabled')).toBe('Switch the bridge on in Settings › UNREAL BRIDGE first.');
    expect(audit()).toEqual([]);
    act(() => { usePrefs.setState({ unrealBridge: { ...usePrefs.getState().unrealBridge, iface: '192.168.1.5' } }); });
    show();
    expect(text()).toContain('UNREAL BRIDGE off — switch it on in Settings › UNREAL BRIDGE');
    const btn = [...host.querySelectorAll('button')].find((b) => b.textContent === 'SETTINGS › UNREAL BRIDGE')!;
    act(() => btn.click());
    expect(useApp.getState()).toMatchObject({ settingsOpen: true, stTab: 'unreal' });
    useApp.getState().openSettings(false);
  });

  it('not listening: why, and the way to Settings', () => {
    native(status({ running: false, error: 'port 47930 is already in use on this computer', errorCode: 'port-in-use', primary: null }));
    show();
    expect(host.querySelector('.ub-error')?.textContent).toBe('not listening — port 47930 is already in use on this computer');
    expect(text()).toContain('Unreal Engine · not listening');
    expect(audit()).toEqual([]);
  });

  it('waiting, with the token hint, COPY TOKEN and the last refusal', () => {
    native(status({ primary: null, lastRefused: { address: '192.168.1.30', code: 'auth', agoSec: 12.2, count: 3 } }));
    show();
    expect(text()).toContain('In Unreal: Tools › StruKture Link › UNREAL BRIDGE — under Token, Paste the bridge token; leave Address on auto (or Pick FOH-LAPTOP under StruKture computers heard, or type 192.168.1.5:47930); Connect.');
    expect(text()).toContain('TOKEN …ZB8R');
    expect(text()).not.toContain('7K3Q');
    expect(text()).toContain('Last refused: 192.168.1.30 — wrong bridge token (copy it again from Settings › UNREAL BRIDGE), 12 s ago (3 tries)');
    expect(text()).toContain('waiting for Unreal on Ethernet 2 192.168.1.5:47930');
    expect([...host.querySelectorAll('button')].some((b) => b.textContent === 'COPY TOKEN')).toBe(true);
    expect(audit()).toEqual([]);
  });

  it('paired: its cells; a TEST CLIENT; watchers; Unreal still on another song', () => {
    const st = status();
    native({ ...st, primary: { ...st.primary!, song: 'song_other' } });
    useApp.getState().addSong({ id: 'song_other', name: 'Intro', dur: 10, bpm: 120, nEv: 0, source: 'C:\\x.wav' });
    show();
    expect(text()).toContain('Unreal STAGE-PC · Poptober › /Game/Maps/Main');
    for (const k of ['PROJECT', 'UNREAL', 'PLUGIN', 'HEARD', 'FROM', 'BRIDGE', 'CLOCK']) expect([...host.querySelectorAll('.ub-k')].map((e) => e.textContent)).toContain(k);
    expect(text()).toContain('STAGE-PC · 192.168.1.20');
    expect(text()).toContain('Ethernet 2 192.168.1.5:47930 · beacon UDP 47939');
    // the sync quality, never the raw offset (-12.31 ms in the golden status) [P8]
    expect(text()).toContain('CLOCKRTT 0.42 ms · drift measuring');
    expect(text()).not.toContain('-12.3');
    expect(text()).toContain('Unreal still has the lanes of Intro — the active song\'s arrive in a moment');
    expect(text()).not.toContain('TEST CLIENT');
    expect(audit()).toEqual([]);
    const w = { ...st.primary!, id: 4, role: 'watcher' as const, host: 'NODE-2', address: '192.168.1.21', fake: true };
    act(() => { useUnrealLink.setState({ status: { ...st, primary: { ...st.primary!, fake: true }, watchers: [w] } }); });
    show();
    expect(text()).toContain('TEST CLIENT');
    expect(text()).toContain('+1 WATCHING');
    expect(text()).toContain('NODE-2 (TEST CLIENT)');
    expect(audit()).toEqual([]);
  });
});

describe('UNREAL BRIDGE panel — TEST LIVE, BINDINGS, MOODS UP, BAKE', () => {
  it('TEST LIVE: the line Unreal reports, and TEST LIVE AGAIN after an unclean stop', () => {
    native(status());
    useUnreal.setState({ live: true });
    show();
    expect(host.querySelector('.ub-live-line')?.textContent).toBe('STAGE-PC · 5 lanes applied · 1 missing · 60 fps · FEED 0.4 ms · APPLIED 1.2 ms');
    expect(text()).toContain('LIVE · Unreal STAGE-PC');
    act(() => { useUnreal.setState({ live: false, liveAgain: true }); });
    show();
    const again = [...host.querySelectorAll('button')].find((b) => b.textContent === 'TEST LIVE AGAIN');
    expect(again).toBeTruthy();
    expect(audit()).toEqual([]);
  });

  it('BINDINGS: every status chip, groups together, VALUE now and what Unreal applied', () => {
    native(status());
    useUnreal.setState({ bindings: normalizeBindings({ rev: 3, song: songId, rows: ROWS }, Date.now()) });
    show();
    const chips = [...host.querySelectorAll('[data-unreal-row="bindings"] tbody .ub-chip')].map((c) => c.textContent);
    expect(chips).toEqual(['OK', 'NO ACTOR', 'PROBLEM', '▣', 'NO KEYS', '▣', 'NOT BOUND']);
    const lanes = [...host.querySelectorAll('[data-unreal-row="bindings"] tbody tr')].map((r) => r.getAttribute('data-unreal-lane'));
    expect(lanes).toEqual(['kt1', 'kt2', 'kt3', 'kt4', 'kt5']);
    const first = host.querySelector('tr[data-unreal-lane="kt1"]')!;
    const cells = [...first.querySelectorAll('td')].map((td) => td.textContent);
    expect(cells[2]).toBe('0..300');
    expect(cells[5]).toBe('150.000');                                      // 0.5 of 0..300 at the playhead
    expect(cells[6]).toBe('60.000 · 0.9 s ago');
    expect(host.querySelector('tr[data-unreal-lane="kt3"] .ub-chip.warn')?.getAttribute('data-help')).toBe('Unreal found the actor but cannot drive the property: a Static light.');
    expect(audit()).toEqual([]);
  });

  it('BINDINGS empty states', () => {
    native(status({ primary: null }));
    show();
    expect(text()).toContain('Unreal reports its bindings here once it is paired.');
    act(() => { useUnrealLink.setState({ status: status() }); });
    show();
    expect(text()).toContain('waiting for Unreal\'s bindings…');
    act(() => { useUnreal.setState({ bindings: normalizeBindings({ rev: 1, song: songId, rows: [] }, Date.now()) }); });
    show();
    expect(text()).toContain('No lane of Glow names an Unreal actor yet — CREATE LANES below, or name a lane “Actor › Property [lo..hi]”.');
  });

  it('MOODS UP shows a mood that reshapes a bound lane, and goes when its fader is at 0', () => {
    native(status());
    useUnreal.setState({ bindings: normalizeBindings({ rev: 3, song: songId, rows: ROWS }, Date.now()) });
    useMoods.setState({ moods: [{ id: 'm1', name: 'Chaos', color: '#f80', weight: 0, mods: { 'name:cube 8 › location z [0..300]': { gain: 1.6, offset: -0.2, invert: false } } }] });
    show();
    expect(host.querySelector('.ub-moods')).toBeNull();
    act(() => setMoodWeight('m1', 0.3));
    expect(host.querySelector('.ub-moods')?.textContent).toBe('MOODS UP · in what Unreal plays and bakes: Chaos 30 % — 1 lane. Unreal gets what StruKture plays now — pull a fader to 0 to bake the keys alone.');
    expect(audit()).toEqual([]);
    act(() => setMoodWeight('m1', 0));
    expect(host.querySelector('.ub-moods')).toBeNull();
  });

  it('CREATE LANES lists the level; the bound property says its lane; a Static actor and a Stationary actor\'s transform say they change in the editor only — a Stationary light\'s intensity does not', () => {
    native(status());
    useUnreal.setState({ inspect: normalizeInspect({ project: 'Poptober', level: '/Game/Maps/Main', levelVersion: '7', actors: [
      { name: 'SM_Cube8', label: 'Cube 8', path: '/G.SM_Cube8', mobility: 'Movable', components: [{ name: 'Mesh', properties: [{ name: 'Location Z', value: 150, suggested: [0, 300], units: 'cm' }, { name: 'Count', value: 3, integer: true, note: 'StruKture Link rounds it' }] }] },
      { name: 'Lamp', label: 'Lamp', path: '/G.Lamp', mobility: 'Static', hidden: true, components: [{ name: 'Light', properties: [{ name: 'Intensity', value: 4 }] }] },
      { name: 'Spot', label: 'Spot', path: '/G.Spot', mobility: 'Stationary', components: [{ name: 'Light', properties: [{ name: 'Intensity', value: 2 }, { name: 'Rotation Yaw', value: 0 }] }] },
    ] }, Date.now()) });
    show();
    const create = host.querySelector('[data-unreal-row="create"]')!;
    expect(create.textContent).toContain('Poptober › /Game/Maps/Main');
    expect(create.textContent).toContain('◆ Cube 8 › Location Z [0..300]');
    expect(create.textContent).toContain('WHOLE NUMBER');
    expect(create.textContent).toContain('hidden');
    // a Static actor changes in no game or render; a Stationary one only keeps its place (its light's intensity animates)
    const mobility = [...create.querySelectorAll('.ub-chip.warn')].filter((e) => e.textContent !== 'NOTE').map((e) => [e.textContent, e.getAttribute('data-help-title'), e.getAttribute('data-help')]);
    expect(mobility).toEqual([
      ['STATIC', 'STATIC', 'Its mobility is Static: it changes in the editor, but not in a game or a render — set it to Movable in its Details panel, then RE-READ.'],
      ['STATIONARY', 'STATIONARY', 'Its mobility is Stationary: its Location, Rotation and Scale move in the editor, but not in a game or a render — set it to Movable in its Details panel, then RE-READ.'],
    ]);
    const box = create.querySelector('.ub-prop.bound input[type="checkbox"]') as HTMLInputElement;
    expect(box.disabled).toBe(true);
    expect(box.getAttribute('data-help')).toBe('A lane drives it already: Cube 8 › Location Z [0..300].');
    expect(audit()).toEqual([]);
    act(() => { useUnrealLink.setState({ status: { ...status(), primary: { ...status().primary!, levelVersion: '8' } } }); });
    show();
    expect(create.textContent).toContain('the level changed in Unreal — RE-READ');
  });

  it('BAKE: the confirm bar with the asset\'s metadata; a report with Unreal\'s notes and OPEN IN UNREAL; the stamp line', () => {
    native(status());
    useUnreal.setState({ bindings: normalizeBindings({ rev: 3, song: songId, rows: ROWS }, Date.now()) });
    useUnreal.setState({ confirm: { assetPath: '/Game/StruKture/StruKture_Glow', existing: { songId: 's', songName: 'Intro', project: 'Poptober', bakedAt: '2020-01-02T03:04:05Z', lanesVersion: 'v', editedInSequencer: true, revision: '3' }, run: {} as never } });
    show();
    expect(host.querySelector('.ub-confirm')?.textContent).toContain('/Game/StruKture/StruKture_Glow exists in Unreal — it holds Intro from Poptober, baked 2020-01-0');
    expect(host.querySelector('.ub-confirm')?.textContent).toContain(', edited in Sequencer since. Replace it?');
    expect(audit()).toEqual([]);
    act(() => { useUnreal.setState({ confirm: null, reports: { [songId]: { songId, at: new Date().toISOString(), ok: true, lines: ['/Game/StruKture/StruKture_Glow — 1 lane baked', 'against what StruKture plays: the same (no mood clamps inside a segment)'], notes: ['PointLight1 is Static'], assetPath: '/Game/StruKture/StruKture_Glow' } } }); });
    songDataFor(songId).unreal = { lanes: ['kt1'], bake: { at: new Date().toISOString(), assetPath: '/Game/StruKture/StruKture_Glow', revision: '3', lanes: ['kt1'], keysVersion: '', lanesKey: '', lanesVersion: 'v', fps: { num: 30, den: 1, df: false, label: '30' }, fpsChoice: 'project', startAt: 'song', moods: [], worstError: 0, gapToPlayback: 0, frames: 600, audio: false } };
    show();
    expect([...host.querySelectorAll('.ub-report-note')].map((e) => e.textContent)).toEqual(['Unreal: PointLight1 is Static']);
    expect([...host.querySelectorAll('button')].some((b) => b.textContent === 'OPEN IN UNREAL')).toBe(true);
    expect(host.querySelector('.ub-stamp')?.textContent).toMatch(/^baked \d\d:\d\d · the lanes changed since — BAKE again$/);
    expect(audit()).toEqual([]);
  });

  it('BAKE is disabled with its reason; INCLUDE AUDIO off and disabled for a timecode-side song', () => {
    native(status({ primary: null }));
    show();
    const bake = [...host.querySelectorAll('[data-unreal-row="bake"] button')].find((b) => b.textContent === 'BAKE') as HTMLButtonElement;
    expect(bake.disabled).toBe(true);
    expect(bake.getAttribute('data-help-disabled')).toBe('No Unreal drives the panel — connect StruKture Link first.');
    act(() => { useApp.setState((s) => ({ songs: s.songs.map((x) => ({ ...x, channel: 'left' as const })) })); });
    act(() => { useUnrealLink.setState({ status: status() }); });
    act(() => { useUnreal.setState({ bindings: normalizeBindings({ rev: 3, song: songId, rows: ROWS }, Date.now()) }); });
    show();
    const audio = [...host.querySelectorAll('[data-unreal-row="bake"] input[type="checkbox"]')][0] as HTMLInputElement;
    expect(audio.checked).toBe(false);
    expect(audio.disabled).toBe(true);
    expect(audio.getAttribute('data-help-disabled')).toBe('Glow carries timecode on its right side — Unreal would play it with the music. Bake without audio and import the music side in Unreal.');
    const b2 = [...host.querySelectorAll('[data-unreal-row="bake"] button')].find((b) => b.textContent === 'BAKE') as HTMLButtonElement;
    expect(b2.disabled).toBe(false);
    expect(audit()).toEqual([]);
  });
});

describe('a model points at a row', () => {
  it('the row scrolls into view, flashes, and the focus is taken', () => {
    const scroll = vi.fn();
    Element.prototype.scrollIntoView = scroll;
    native(status());
    show();
    act(() => useViewFocus.setState({ unreal: { row: 'bake' } }));
    expect(useViewFocus.getState().unreal).toBeNull();
    expect(host.querySelector('[data-unreal-row="bake"]')?.classList.contains('ub-flash')).toBe(true);
    expect(host.querySelector('[data-unreal-row="live"]')?.classList.contains('ub-flash')).toBe(false);
    expect(scroll).toHaveBeenCalledWith({ block: 'nearest' });
  });
});
