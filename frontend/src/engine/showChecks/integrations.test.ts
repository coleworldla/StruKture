import { describe, expect, it } from 'vitest';
import { INTEGRATIONS_CHECKS, SHOTZ_GUIDE } from './integrations';
import { engines, factoryRoutes, fxData, fxRoute, fxSong, FX_SONG_ID, NATIVE_SENTINEL, nativeSentinels, showCtx, type DeepPartial } from './fixtures';
import { isSkip } from './util';
import type { RawFinding, ShowCtx, ShowRoute, Skip } from './types';
import { SHOW_ACTIONS, type ShowFix } from '../showCheckStore';
import { DISABLED_WHILE_PLAYING } from '../showCheckActions';
import { PANEL_KEYS } from '@/dock/tree';
import { SETTINGS_TABS } from '@/settings/settings';
import { isGenericHelp } from '@/shell/hoverHelpContent';
import { UNREAL_BEACON_PORT, UNREAL_BRIDGE_DEFAULT_PORT, UNREAL_HEARD_SEC, UNREAL_ROWS } from '../unrealProtocol';
import { emptyIntegrations } from './derive';
import { SHOTZ_BRIDGE_DEFAULT_PORT } from '../shotzBridgeProtocol';
import { SHOTZ_BRIDGE_GUIDE_ANCHOR } from '@/settings/shotzBridgeSettings';
import { AREA_SUMMARIES } from './index';

/**
 * 0.39.0 SHOW CHECK › INTEGRATIONS — Arena, NOTCH BRIDGE TEST LIVE, the AudioSlice lanes, OSC COMMANDS › INCOMING;
 * UNREAL BRIDGE [0.41.0] — its listener, TEST LIVE, the actors Unreal cannot find, the bakes the lanes moved on from;
 * the SHOTZ BRIDGE [0.51.0] — its listener and the other computer under BACKUP; and the TOUCHDESIGNER BRIDGE [Strukture
 * Timeline] — TouchDesigner answering, stale and unbaked scenes, what it does not have, its clock, Start TCs.
 */

type Over = DeepPartial<ShowCtx>;
type Arena = ShowCtx['integrations']['arena'];
type Slice = ShowCtx['integrations']['audioSlice'];
type Unreal = ShowCtx['integrations']['unreal'];
type Shotz = ShowCtx['integrations']['shotz'];
type Td = ShowCtx['integrations']['touchdesigner'];

const def = (id: string) => {
  const d = INTEGRATIONS_CHECKS.find((x) => x.id === id);
  if (!d) throw new Error(`no check ${id}`);
  return d;
};
/** gate, then run: 'gated' when the feature is not in use */
function check(id: string, ...overs: Over[]): RawFinding | Skip | null | 'gated' {
  const c = showCtx(...overs);
  const d = def(id);
  return d.gate(c) ? d.run(c) : 'gated';
}
function finding(id: string, ...overs: Over[]): RawFinding & { sev: string } {
  const r = check(id, ...overs);
  if (r === null || r === 'gated' || isSkip(r)) throw new Error(`${id} found nothing: ${JSON.stringify(r)}`);
  return { ...r, sev: r.severity ?? def(id).severity };
}

const SONG_B = fxSong({ id: 'song_b', name: 'Song B', source: 'C:\\Music\\Song B.wav' });
const withRoutes = (...rs: ShowRoute[]): Over => ({ routes: { all: [...factoryRoutes(), ...rs] } });
const arena = (a: Partial<Arena>): Over => ({ integrations: { arena: { arranged: [FX_SONG_ID], ...a } } });
/** the playing song has Arena clips (in its data, as the reader finds them) */
const ARRANGED: Over = { songs: { data: { [FX_SONG_ID]: fxData({ arranged: true }) } } };
const CONNECTED: Over[] = [ARRANGED, arena({ host: '127.0.0.1', connected: true, catalog: true })];
/** AudioSlice on, its port open, answering, set up and sending */
const slice = (a: Partial<Slice> = {}): Over => ({ integrations: { audioSlice: { on: true, port: 9100, portOpen: true, reachable: true, lastOscAgeMs: 100, keepingUp: true, ourOutput: { port: 9100, lanes: 40, expected: 40 }, ...a } } });
const AS_ROUTE = fxRoute({ curve: 'ext:audioslice.kick_hit', src: 'AS·KICK HIT' });
/** UNREAL BRIDGE on and listening on the show switch's adapter (a Private network, its beacon out), nothing paired [0.41.0] */
const unreal = (u: Partial<Unreal> = {}): Over => ({
  integrations: { unreal: { on: true, running: true, errorCode: '', port: 47930, address: '192.168.1.10', interfaceName: 'Ethernet 2', category: 'private', beaconOn: true, beaconRunning: true, beaconPort: 47939, ...u } },
});
/** BLENDER BRIDGE on for the Blender on this computer, nothing connected [0.72.0] */
const blender = (b: Partial<Unreal> = {}): Over => ({
  integrations: { blender: { on: true, running: true, errorCode: '', port: 47980, address: '127.0.0.1', interfaceName: 'this computer', category: '', beaconOn: true, beaconRunning: true, beaconPort: 47989, ...b } },
});
/** TEST LIVE on, StruKture Link paired and driving the panel: heard, following and drawing */
const UE_LIVE: Partial<Unreal> = { live: true, paired: true, heardAgoSec: 0.4, following: true, applying: true, appliedAgoMs: 16 };
const LANE_A = { id: 'kt1', name: 'BEAM' };
const LANE_B = { id: 'kt2', name: 'WASH' };
const LANE_C = { id: 'kt3', name: 'SM_Cube8 › Location Z' };
const SONG_C = fxSong({ id: 'song_c', name: 'Song C', source: 'C:\\Music\\Song C.wav' });
const THREE_SONGS: Over = { songs: { list: [fxSong(), SONG_B, SONG_C] } };
/** the SHOTZ BRIDGE on and listening on the show switch's adapter, a Private network [0.51.0] */
const shotz = (z: Partial<Shotz> = {}): Over => ({
  integrations: { shotz: { on: true, running: true, errorCode: '', port: 47970, address: '192.168.1.10', interfaceName: 'Ethernet 2', category: 'private', adapterDown: false, ...z } },
});
/** the TOUCHDESIGNER BRIDGE used this session, TouchDesigner answering and locked, nothing wrong yet */
const td = (t: Partial<Td> = {}): Over => ({ integrations: { touchdesigner: { used: true, connected: true, clock: 'LOCKED', ...t } } });
/** StruKture's timecode out carries the songs' TC offsets */
const TC_OUT: Over = { tc: { tcOutAny: true } };
/** BACKUP on, this computer LIVE (a STANDBY would gate out the TEST LIVE checks) */
const BACKUP_LIVE: Over = { backup: { on: true, role: 'live' } };

// ---- the shape every finding keeps

const TARGET_KEYS = ['panel', 'lane', 'cue', 'fromBeat', 'toBeat', 'settings', 'logFilter', 'move', 'route', 'guide', 'setList', 'setListTc', 'unrealRow', 'blenderRow'];
const TABS: string[] = SETTINGS_TABS.map(([v]) => v);

function expectFix(fix: ShowFix, where: string): void {
  expect(fix.label, where).toBe(fix.label.toUpperCase());
  expect(fix.help.length, `${where}: ${fix.help}`).toBeGreaterThanOrEqual(30);
  expect(isGenericHelp(fix.help), where).toBe(false);
  expect(!!(fix.act || fix.show), where).toBe(true);
  for (const k of Object.keys(fix.show ?? {})) expect(TARGET_KEYS, where).toContain(k);
  if (fix.show?.settings) expect(TABS, where).toContain(fix.show.settings);
  if (fix.show?.panel) expect(PANEL_KEYS, where).toContain(fix.show.panel);
  if (fix.show?.unrealRow) {
    expect(UNREAL_ROWS, where).toContain(fix.show.unrealRow);
    expect(fix.show.panel ?? 'unreal', where).toBe('unreal');
  }
  if (fix.show?.blenderRow) {
    expect(UNREAL_ROWS, where).toContain(fix.show.blenderRow);
    expect(fix.show.panel, where).toBe('blender');
  }
  if (fix.act) {
    expect(SHOW_ACTIONS, where).toContain(fix.act);
    if (DISABLED_WHILE_PLAYING.has(fix.act)) expect(fix.disabledWhilePlaying, where).toMatch(/^Stop the transport first — /);
  }
  if (fix.disabledWhilePlaying !== undefined) expect(fix.disabledWhilePlaying.length, where).toBeGreaterThan(0);
}

function expectShape(id: string, f: RawFinding): void {
  expect(f.detail.length, `${id}: ${f.detail}`).toBeGreaterThanOrEqual(40);
  expect(f.detail, id).not.toMatch(/#[0-9a-f]{3,8}\b/i);
  expect((f.title ?? def(id).title).length, id).toBeGreaterThan(0);
  expect(f.fix, id).not.toBeNull();
  if (f.fix) expectFix(f.fix, id);
  if (f.also) expectFix(f.also, `${id} also`);
  for (const s of f.subjects ?? []) {
    expect(s.id, id).toMatch(/^[a-z]+:.+/);
    expect(s.label.length, id).toBeGreaterThan(0);
    if (s.fix) expectFix(s.fix, `${id} › ${s.label}`);
  }
}

/** One context per branch of every check: each must find something (the shape and sentinel tests run over them). */
const SCENES: [string, Over[]][] = [
  ['arena-not-connected', [ARRANGED, arena({})]],
  ['arena-not-connected', [ARRANGED, arena({ host: '192.168.1.40', statusError: 'Arena did not answer on 192.168.1.40:8080.' })]],
  ['arena-live-off', [...CONNECTED]],
  ['arena-live-off', [...CONNECTED, { transport: { playing: true } }]],
  ['arena-live-off', [...CONNECTED, arena({ connected: true, deckConflict: 'The timeline is on deck Deck B.', conflictDeck: 'Deck B' })]],
  ['arena-live-off', [...CONNECTED, { needs: { arenaIssues: ['Clip 1: two clips overlap on one Arena layer.'] } }]],
  ['arena-live-off', [...CONNECTED, { needs: { arenaIssues: ['Clip 1: two clips overlap on one Arena layer.'], arenaIssuesStale: true } }]],
  ['arena-live-off', [...CONNECTED, { transport: { playing: true }, needs: { arenaIssues: ['Clip 1: two clips overlap on one Arena layer.'], arenaCatalogMoved: true } }]],
  ['notch-live-not-reading', [{ integrations: { notch: { live: true, link: { running: false, error: 'port in use', notchConnected: false } } } }]],
  ['notch-live-not-reading', [{ integrations: { notch: { live: true, link: { running: true, error: '', notchConnected: false } } } }]],
  ['audioslice-lanes-down', [slice({ portOpen: false })]],
  ['audioslice-lanes-down', [slice({ reachable: false, lastOscAgeMs: 5000, ourOutput: null }), withRoutes(AS_ROUTE)]],
  ['audioslice-lanes-down', [slice({ lastOscAgeMs: 5000, ourOutput: null })]],
  ['audioslice-lanes-down', [slice({ keepingUp: false })]],
  ['osc-incoming-down', [{ integrations: { oscIn: { prefOn: true, on: false, port: 9001, portOpen: false } } }]],
  // UNREAL BRIDGE [0.41.0]
  ['unreal-bridge-not-listening', [unreal({ running: false, errorCode: 'interface-missing' })]],
  ['unreal-bridge-not-listening', [unreal({ running: false, errorCode: 'port-in-use' })]],
  ['unreal-bridge-not-listening', [unreal({ running: false, errorCode: 'port-reserved', port: 47939 })]],
  ['unreal-bridge-not-listening', [unreal({ running: false, errorCode: 'no-interface', address: '', interfaceName: '' })]],
  ['unreal-bridge-not-listening', [unreal({ running: false, errorCode: 'listen-failed' })]],
  ['unreal-bridge-not-listening', [unreal({ category: 'public' })]],
  ['unreal-bridge-not-listening', [unreal({ beaconRunning: false })]],
  ['unreal-live-not-reading', [unreal({ ...UE_LIVE, appliedAgoMs: 7400 })]],
  ['unreal-live-not-reading', [unreal({ ...UE_LIVE, following: false })]],
  ['unreal-live-not-reading', [unreal({ ...UE_LIVE, applying: false, idleMs: 9000, idleWhy: 'lanes' })]],
  ['unreal-live-not-reading', [unreal({ ...UE_LIVE, applying: false, idleMs: 9000, idleWhy: 'no-song' })]],
  ['unreal-live-not-reading', [unreal({ ...UE_LIVE, applying: false, idleMs: 9000, idleWhy: 'unreal' })]],
  ['unreal-live-not-reading', [unreal({ ...UE_LIVE, fake: true })]],
  ['unreal-live-not-reading', [unreal({ live: true, refusedCode: 'auth', refusedAgoSec: 4 })]],
  ['unreal-live-not-reading', [unreal({ live: true, refusedCode: 'auth-network', refusedAgoSec: 4 })]],
  ['unreal-live-not-reading', [unreal({ live: true, refusedCode: 'version', refusedAgoSec: 4 })]],
  ['unreal-live-not-reading', [unreal({ live: true, refusedCode: 'auth-timeout', refusedAgoSec: 4 })]],
  ['unreal-live-not-reading', [unreal({ live: true })]],
  ['unreal-missing-actors', [unreal({ ...UE_LIVE, missing: [LANE_A] })]],
  ['unreal-missing-actors', [unreal({ ...UE_LIVE, missing: [LANE_A, LANE_B, LANE_C] })]],
  ['unreal-bake-stale', [unreal({ baked: [{ songId: FX_SONG_ID, stale: 'lanes', at: '14:02' }] })]],
  ['unreal-bake-stale', [unreal({ baked: [{ songId: FX_SONG_ID, stale: 'fps', at: '2026-10-16' }] })]],
  ['unreal-bake-stale', [THREE_SONGS, unreal({ baked: [{ songId: 'song_c', stale: 'fps', at: '14:02' }, { songId: FX_SONG_ID, stale: 'lanes', at: '13:40' }] })]],
  // BLENDER BRIDGE [0.72.0]
  ['blender-bridge-not-listening', [blender({ running: false, errorCode: 'interface-missing' })]],
  ['blender-bridge-not-listening', [blender({ running: false, errorCode: 'port-in-use' })]],
  ['blender-bridge-not-listening', [blender({ running: false, errorCode: 'no-interface', address: '', interfaceName: '' })]],
  ['blender-bridge-not-listening', [blender({ running: false, errorCode: 'listen-failed' })]],
  ['blender-bridge-not-listening', [blender({ category: 'public', address: '192.168.1.10', interfaceName: 'Ethernet 2' })]],
  ['blender-live-not-following', [blender({ ...UE_LIVE, appliedAgoMs: 7400 })]],
  ['blender-live-not-following', [blender({ ...UE_LIVE, applying: false, idleMs: 9000, idleWhy: 'lanes' })]],
  ['blender-live-not-following', [blender({ ...UE_LIVE, applying: false, idleMs: 9000, idleWhy: 'no-song' })]],
  ['blender-live-not-following', [blender({ ...UE_LIVE, applying: false, idleMs: 9000, idleWhy: 'unreal' })]],
  ['blender-live-not-following', [blender({ ...UE_LIVE, fake: true })]],
  ['blender-live-not-following', [blender({ live: true, refusedCode: 'auth', refusedAgoSec: 4 })]],
  ['blender-live-not-following', [blender({ live: true, refusedCode: 'version', refusedAgoSec: 4 })]],
  ['blender-live-not-following', [blender({ live: true, refusedCode: 'auth-network', refusedAgoSec: 4 })]],
  ['blender-live-not-following', [blender({ live: true })]],
  ['blender-missing-values', [blender({ ...UE_LIVE, missing: [LANE_A] })]],
  ['blender-missing-values', [blender({ ...UE_LIVE, missing: [LANE_A, LANE_B, LANE_C] })]],
  ['blender-bake-stale', [blender({ baked: [{ songId: FX_SONG_ID, stale: 'lanes', at: '14:02' }] })]],
  ['blender-bake-stale', [blender({ baked: [{ songId: FX_SONG_ID, stale: 'fps', at: '2026-10-16' }] })]],
  ['blender-bake-stale', [THREE_SONGS, blender({ baked: [{ songId: 'song_c', stale: 'fps', at: '14:02' }, { songId: FX_SONG_ID, stale: 'lanes', at: '13:40' }] })]],
  // DISGUISE BRIDGE [0.50.0]
  ['disguise-not-connected', [{ integrations: { disguise: { live: true, connected: false } } }]],
  ['disguise-not-connected', [{ integrations: { disguise: { follow: 'api', connected: false } } }]],
  ['disguise-live-not-receiving', [{ integrations: { disguise: { live: true, connected: true, oscReceiving: false, liveForMs: 8000 } } }]],
  ['disguise-bake-stale', [{ integrations: { disguise: { bakeStale: true, bakedSongId: FX_SONG_ID } } }]],
  // SHOTZ BRIDGE [0.51.0]
  ['shotz-bridge-not-listening', [shotz({ running: false, errorCode: 'interface-missing' })]],
  ['shotz-bridge-not-listening', [shotz({ running: false, errorCode: 'port-in-use' })]],
  ['shotz-bridge-not-listening', [shotz({ running: false, errorCode: 'port-refused', port: 47930 })]],
  ['shotz-bridge-not-listening', [shotz({ running: false, errorCode: 'no-interface', address: '', interfaceName: '' })]],
  ['shotz-bridge-not-listening', [shotz({ running: false, errorCode: 'listen-failed' })]],
  ['shotz-bridge-not-listening', [shotz({ adapterDown: true })]],
  ['shotz-bridge-not-listening', [shotz({ category: 'public' })]],
  ['shotz-bridge-backup', [shotz(), BACKUP_LIVE]],
  // TOUCHDESIGNER BRIDGE [Strukture Timeline]
  ['td-not-connected', [td({ connected: false, clock: null })]],
  ['td-bake-stale', [td({ stale: [FX_SONG_ID] })]],
  ['td-bake-stale', [THREE_SONGS, td({ stale: ['song_c', FX_SONG_ID] })]],
  ['td-bake-incomplete', [td({ incomplete: [{ songId: FX_SONG_ID, lanes: ['Hue'] }] })]],
  ['td-bake-incomplete', [THREE_SONGS, td({ incomplete: [{ songId: 'song_c', lanes: ['Hue', 'Glow'] }, { songId: FX_SONG_ID, lanes: ['geo1 › tx'] }] })]],
  ['td-song-not-baked', [td({ notBaked: [FX_SONG_ID] })]],
  ['td-song-not-baked', [THREE_SONGS, td({ notBaked: ['song_b', 'song_c'] })]],
  ['td-stray-scenes', [td({ strays: [{ id: 'song_gone', overlaps: null }] })]],
  ['td-stray-scenes', [THREE_SONGS, td({ strays: [{ id: 'song_gone', overlaps: 'song_b' }, { id: 'song_older', overlaps: null }] })]],
  ['td-scene-missing', [td({ missing: [{ songId: FX_SONG_ID, what: 'the scene COMP /project1/scenes/paper_moons' }] })]],
  ['td-scene-missing', [THREE_SONGS, td({ missing: [{ songId: 'song_c', what: 'the parameter /project1/scene/geo1 › tx (lane Hue)' }, { songId: FX_SONG_ID, what: '2 bound parameters of its scene' }] })]],
  ['td-scene-overlap', [THREE_SONGS, td({ overlaps: [{ outer: 'song_b', inner: [FX_SONG_ID, 'song_c'] }] })]],
  ['td-scene-overlap', [THREE_SONGS, td({ connected: false, clock: null, overlaps: [{ outer: 'song_b', inner: ['song_c'] }] })]],
  ['td-bindings-outside-scene', [THREE_SONGS, td({ bindingsOutside: [{ songId: 'song_b', lanes: ['Hue', 'Glow'], td: 0 }] })]],
  ['td-bindings-outside-scene', [THREE_SONGS, td({ connected: false, clock: null, bindingsOutside: [{ songId: 'song_c', lanes: [], td: 2 }] })]],
  ['td-gpu-hot', [td({ gpuHot: { why: ['load 96 %', '88 °C'] } })]],
  ['td-no-timecode', [td({ clock: 'LOST', clockSource: 'artnet' })]],
  ['td-no-timecode', [TC_OUT, td({ clock: 'FREEWHEEL', clockSource: 'artnet' })]],
  ['td-no-timecode', [td({ clock: 'LOST', clockSource: 'timecode' })]],
  ['td-not-locked', [TC_OUT, td({ clock: 'INTERNAL' })]],
  ['td-not-locked', [TC_OUT, td({ clock: 'LOST' })]],
  ['td-not-locked', [TC_OUT, td({ clock: 'FREEWHEEL' })]],
  ['td-times-differ', [td({ timesDiffer: [FX_SONG_ID] })]],
  ['td-times-differ', [THREE_SONGS, td({ timesDiffer: ['song_b', FX_SONG_ID] })]],
  ['td-show-rate', [td({ showRate: { td: 60, show: 30 } })]],
];

describe('INTEGRATIONS — every check', () => {
  it('a fresh show (and the browser build) uses none of it: every check is gated out', () => {
    for (const d of INTEGRATIONS_CHECKS) expect([d.id, d.gate(showCtx())]).toEqual([d.id, false]);
    const everything: Over[] = [...CONNECTED, slice(), {
      integrations: { notch: { live: true }, oscIn: { prefOn: true }, unreal: { on: true, live: true, paired: true, baked: [{ songId: FX_SONG_ID, stale: 'lanes', at: '14:02' }] },
        blender: { on: true, live: true, paired: true, baked: [{ songId: FX_SONG_ID, stale: 'lanes', at: '14:02' }] },
        disguise: { live: true, follow: 'api', bakeStale: true, bakedSongId: FX_SONG_ID } },
    }, shotz(), td(), BACKUP_LIVE];
    for (const d of INTEGRATIONS_CHECKS) expect([d.id, d.gate(showCtx(...everything))]).toEqual([d.id, true]);
    for (const d of INTEGRATIONS_CHECKS) expect([d.id, d.gate(showCtx(...everything, { native: false }))]).toEqual([d.id, false]);
  });

  it('every branch finds something, in the shape the panel and get_show_check need', () => {
    for (const [id, overs] of SCENES) expectShape(id, finding(id, ...overs));
    expect(new Set(SCENES.map(([id]) => id))).toEqual(new Set(INTEGRATIONS_CHECKS.map((d) => d.id)));
  });

  it('never echoes the host\'s own texts (NOTCH BRIDGE\'s link, AudioSlice) — Arena\'s connect error is the one it shows', () => {
    let seen = 0;
    for (const overs of [...SCENES.map(([, o]) => o), [{ integrations: { notch: { live: true } } }]]) {
      const c = showCtx(nativeSentinels(), ...overs);
      for (const d of INTEGRATIONS_CHECKS) {
        if (!d.gate(c)) continue;
        const r = d.run(c);
        if (!r) continue;
        seen++;
        expect([d.id, JSON.stringify(r).includes(NATIVE_SENTINEL)]).toEqual([d.id, false]);
      }
    }
    expect(seen).toBeGreaterThan(SCENES.length);
    expect(finding('notch-live-not-reading', nativeSentinels()).reason).toBe('port');
    // UNREAL BRIDGE's native error text: the code says what failed, the text never shows
    const ue = finding('unreal-bridge-not-listening', nativeSentinels());
    expect([ue.reason, ue.detail.includes(NATIVE_SENTINEL)]).toEqual(['port', false]);
  });

  it('the INTEGRATIONS "Checked:" line names UNREAL BRIDGE, its TEST LIVE and the songs baked into Unreal [0.41.0]', () => {
    const line = (...overs: Over[]) => AREA_SUMMARIES(showCtx(...overs)).find((l) => l.area === 'INTEGRATIONS')!.what;
    expect(line()).toBeNull();
    expect(line(unreal())).toBe('UNREAL BRIDGE');
    expect(line(unreal({ live: true, baked: [{ songId: FX_SONG_ID, stale: false, at: '14:02' }, { songId: 'song_b', stale: 'lanes', at: '13:40' }] }))).toBe('UNREAL BRIDGE · Unreal TEST LIVE · Unreal bakes (2 songs)');
    // after Notch, before the AudioSlice lanes; a bake stamp counts with the bridge off
    expect(line({ integrations: { notch: { live: true }, unreal: { baked: [{ songId: FX_SONG_ID, stale: false, at: '14:02' }] } } }, slice())).toBe('Notch TEST LIVE · Unreal bakes (1 song) · AudioSlice lanes');
  });

  it('the INTEGRATIONS "Checked:" line names the SHOTZ BRIDGE while it is switched on, after the UNREAL BRIDGE [0.51.0]', () => {
    const line = (...overs: Over[]) => AREA_SUMMARIES(showCtx(...overs)).find((l) => l.area === 'INTEGRATIONS')!.what;
    expect(line(shotz())).toBe('SHOTZ BRIDGE');
    expect(line(shotz({ on: false }))).toBeNull();
    expect(line(unreal(), shotz(), slice())).toBe('UNREAL BRIDGE · SHOTZ BRIDGE · AudioSlice lanes');
  });
});

describe('arena-not-connected', () => {
  it('gated: no song has Arena clips, or the browser', () => {
    expect(check('arena-not-connected')).toBe('gated');
    expect(check('arena-not-connected', ARRANGED, arena({}), { native: false })).toBe('gated');
  });
  it('arranged songs, Arena not connected → problem with the songs as subjects; no host → OPEN RESOLUME BROWSER', () => {
    const f = finding('arena-not-connected', ARRANGED, arena({}));
    expect(f.sev).toBe('problem');
    expect(f.detail).toBe('Song One launches clips or drives parameters in Arena, but StruKture is not connected, so nothing reaches Arena. Nothing connects at start — CONNECT after every launch.');
    expect(f.subjects?.map((s) => [s.id, s.songId, s.fix?.show])).toEqual([[`song:${FX_SONG_ID}`, FX_SONG_ID, { setList: FX_SONG_ID }]]);
    expect(f.fix).toMatchObject({ label: 'OPEN RESOLUME BROWSER', show: { panel: 'resolumeBrowser' } });
    expect(f.fix?.act).toBeUndefined();
    const two = finding('arena-not-connected', { songs: { list: [fxSong(), SONG_B] } }, arena({ arranged: ['song_b', FX_SONG_ID] }));
    expect(two.detail).toContain('Song One and Song B launch clips or drive parameters in Arena');
    expect(two.subjects?.map((s) => s.songId)).toEqual([FX_SONG_ID, 'song_b']);
  });
  it('a host to connect to → CONNECT; the connection\'s own error is appended', () => {
    const f = finding('arena-not-connected', ARRANGED, arena({ host: '192.168.1.40', statusError: 'Arena did not answer on 192.168.1.40:8080.' }));
    expect(f.fix).toEqual({ label: 'CONNECT', help: 'Connect to Arena at 192.168.1.40 — the same as CONNECT in RESOLUME BROWSER.', act: 'arena-connect' });
    expect(f.detail).toMatch(/ Arena's last answer: Arena did not answer on 192\.168\.1\.40:8080\.$/);
    const long = finding('arena-not-connected', ARRANGED, arena({ statusError: 'x'.repeat(200) })).detail;
    expect(long.endsWith(`${'x'.repeat(79)}….`)).toBe(true);
  });
  it('near miss: connected or connecting — an error left from before says nothing on its own', () => {
    expect(check('arena-not-connected', ...CONNECTED)).toBeNull();
    expect(check('arena-not-connected', ARRANGED, arena({ connecting: true }))).toBeNull();
    expect(check('arena-not-connected', ...CONNECTED, arena({ connected: true, statusError: 'Arena is still restoring its controls.' }))).toBeNull();
  });
  it('settles 10 s', () => { expect(def('arena-not-connected').graceMs).toBe(10000); });
});

describe('arena-live-off', () => {
  it('gated: not connected, the playing song has no Arena clips, or the highlighted song is not the one that plays', () => {
    expect(check('arena-live-off', ARRANGED, arena({}))).toBe('gated');
    expect(check('arena-live-off', ...CONNECTED, arena({ connected: true, arranged: ['song_b'] }))).toBe('gated');
    expect(check('arena-live-off', ...CONNECTED, { songs: { list: [fxSong(), SONG_B], active: 1, data: { song_b: fxData({ decoded: false, analysed: false }) } } })).toBe('gated');
    expect(check('arena-live-off', ...CONNECTED, { songs: { playingId: null } })).toBe('gated');
    expect(check('arena-live-off', ...CONNECTED, { native: false })).toBe('gated');
  });
  it('(c) LIVE off → warning, a problem while playing; LIVE ON then RESOLUME TIMELINE', () => {
    const f = finding('arena-live-off', ...CONNECTED);
    expect([f.sev, f.reason, f.title]).toEqual(['warning', 'off', 'RESOLUME TIMELINE LIVE is off for Song One']);
    expect(f.detail).toBe('LIVE is off for Song One, so its Arena clips will not launch — switch LIVE on for this song.');
    expect(f.fix).toMatchObject({ label: 'LIVE ON', act: 'arena-live-on', show: { panel: 'resolumeTimeline' } });
    expect(f.fix?.help).toContain('Arm Arena for Song One — the same as LIVE in RESOLUME TIMELINE');
    expect(finding('arena-live-off', ...CONNECTED, { transport: { playing: true } }).sev).toBe('problem');
  });
  it('(a) the clips are on a deck Arena has not selected → problem, OPEN RESOLUME TIMELINE', () => {
    const f = finding('arena-live-off', ...CONNECTED, arena({ connected: true, deckConflict: 'The timeline is on deck Deck B.', conflictDeck: 'Deck B' }));
    expect([f.sev, f.reason]).toEqual(['problem', 'deck']);
    expect(f.detail).toContain('LIVE cannot go on: Song One\'s clips are on Arena deck Deck B, which is not selected in Arena.');
    expect(f.fix).toMatchObject({ label: 'OPEN RESOLUME TIMELINE', show: { panel: 'resolumeTimeline' } });
    expect(f.fix?.act).toBeUndefined();
    expect(finding('arena-live-off', ...CONNECTED, arena({ connected: true, deckConflict: 'x', conflictDeck: 'another deck' })).detail).toContain('are on another Arena deck,');
  });
  it('(b) a program LIVE would refuse (the deep compile) → problem, the first issue named', () => {
    const f = finding('arena-live-off', ...CONNECTED, { needs: { arenaIssues: ['Clip 1: two clips overlap on one Arena layer.', 'Fade: effect window is outside the song.'] } });
    expect([f.sev, f.reason]).toEqual(['problem', 'refused']);
    expect(f.detail).toBe('LIVE would be refused for Song One: Clip 1: two clips overlap on one Arena layer (and 1 more issue). Fix it in RESOLUME TIMELINE, then switch LIVE on.');
    expect(f.fix?.act).toBeUndefined();
    // compiled clean, or not compiled: LIVE ON is offered
    expect(finding('arena-live-off', ...CONNECTED, { needs: { arenaIssues: [] } }).reason).toBe('off');
    expect(finding('arena-live-off', ...CONNECTED, { needs: { arenaIssues: null } }).reason).toBe('off');
    expect(def('arena-live-off').needs).toEqual(['arenaCompile']);
  });
  it('(b) between deep runs the last compile comes back: the refusal stays a problem (never "switch LIVE on"), and says when KEYFRAMES changed since', () => {
    const issues = ['Clip 1: two clips overlap on one Arena layer.'];
    // a timer run, a chip click or a fix's re-run: not deep, the same song, the same compile
    const routine = finding('arena-live-off', ...CONNECTED, { deep: false, needs: { arenaIssues: issues, arenaIssuesStale: false } });
    expect([routine.sev, routine.reason]).toEqual(['problem', 'refused']);
    expect(routine.fix).toMatchObject({ label: 'OPEN RESOLUME TIMELINE' });
    expect(routine.fix?.act).toBeUndefined();
    // KEYFRAMES changed since that compile (an edit, or only a redraw): it may be fixed — still a problem until a compile says so
    const stale = finding('arena-live-off', ...CONNECTED, { needs: { arenaIssues: issues, arenaIssuesStale: true } });
    expect([stale.sev, stale.reason, stale.title]).toEqual(['problem', 'refused', 'RESOLUME TIMELINE LIVE is off for Song One']);
    expect(stale.detail).toBe('At the last check LIVE would have been refused for Song One: Clip 1: two clips overlap on one Arena layer. KEYFRAMES changed since, which may have fixed it — CHECK NOW while stopped compiles it again; if it still holds, fix it in RESOLUME TIMELINE, then switch LIVE on.');
    expect(stale.fix).toEqual(routine.fix);
    // the key the panel and ACKNOWLEDGE use does not move between the two
    expect([stale.sev, stale.subjects]).toEqual([routine.sev, routine.subjects]);
  });
  it('(b) Arena\'s catalog read again since that compile (a fix made in Arena): NOT CHECKED until the next run while stopped compiles it — while playing, still a problem that says so', () => {
    const issues = ['Clip 1: clip transport must be Timeline.'];
    const moved = { needs: { arenaIssues: issues, arenaCatalogMoved: true } };
    // stopped: the next run compiles it again; until then the old reason is not said, nor "switch LIVE on"
    const r = check('arena-live-off', ...CONNECTED, moved);
    expect(r !== 'gated' && isSkip(r) ? r.skip : r).toBe('Arena\'s composition changed since LIVE was last checked for Song One, which may have fixed what it would refuse — the next check while stopped compiles it again');
    // playing: nothing is compiled, and LIVE is off for a song that plays — a problem either way
    const playing = finding('arena-live-off', ...CONNECTED, moved, { transport: { playing: true } });
    expect([playing.sev, playing.reason]).toEqual(['problem', 'refused']);
    expect(playing.detail).toBe('At the last check LIVE would have been refused for Song One: Clip 1: clip transport must be Timeline. Arena\'s composition changed since, which may have fixed it — it is checked again once the transport stops; if it still holds, fix it in RESOLUME TIMELINE, then switch LIVE on.');
    expect(playing.fix).toMatchObject({ label: 'OPEN RESOLUME TIMELINE' });
    // the same key as the refusal it was
    const before = finding('arena-live-off', ...CONNECTED, { needs: { arenaIssues: issues } }, { transport: { playing: true } });
    expect([playing.sev, playing.subjects]).toEqual([before.sev, before.subjects]);
  });
  it('near miss: LIVE on, busy, or arming', () => {
    expect(check('arena-live-off', ...CONNECTED, arena({ connected: true, live: true }))).toBeNull();
    expect(check('arena-live-off', ...CONNECTED, arena({ connected: true, busy: true }))).toBeNull();
    expect(check('arena-live-off', ...CONNECTED, arena({ connected: true, arming: true }))).toBeNull();
  });
  it('settles 10 s, and starts over at every song change (LIVE turns itself off then)', () => {
    expect(def('arena-live-off')).toMatchObject({ graceMs: 10000, resetOnSongChange: true });
  });
});

describe('notch-live-not-reading', () => {
  const notch = (link: ShowCtx['integrations']['notch']['link']): Over => ({ integrations: { notch: { live: true, link } } });
  it('gated: TEST LIVE off, or the browser', () => {
    expect(check('notch-live-not-reading', { integrations: { notch: { live: false, link: { running: false, error: '', notchConnected: false } } } })).toBe('gated');
    expect(check('notch-live-not-reading', notch(null), { native: false })).toBe('gated');
  });
  it('the link did not open (its port), or no Notch read it in 3 s → warning, OPEN NOTCH BRIDGE', () => {
    const port = finding('notch-live-not-reading', notch({ running: false, error: 'bind failed', notchConnected: false }));
    expect([port.sev, port.reason]).toEqual(['warning', 'port']);
    expect(port.detail).toBe('TEST LIVE is on, but its port 47910 is held by another program, so the lanes do not reach Notch. Open the _WORK copy with its StruKture Link node (NOTCH BRIDGE › PREPARE makes it).');
    expect(port.fix).toMatchObject({ label: 'OPEN NOTCH BRIDGE', show: { panel: 'notch' } });
    const unread = finding('notch-live-not-reading', notch({ running: true, error: '', notchConnected: false }));
    expect(unread.reason).toBe('unread');
    expect(unread.detail).toContain('no Notch has read it in the last 3 s');
  });
  it('near miss: Notch reads it, or no link status yet', () => {
    expect(check('notch-live-not-reading', notch({ running: true, error: '', notchConnected: true }))).toBeNull();
    expect(check('notch-live-not-reading', notch(null))).toBeNull();
  });
  it('settles 10 s, live', () => { expect(def('notch-live-not-reading')).toMatchObject({ graceMs: 10000, live: true }); });
});

describe('audioslice-lanes-down', () => {
  it('gated: the AudioSlice lanes off, or the browser', () => {
    expect(check('audioslice-lanes-down', slice({ on: false, portOpen: false }))).toBe('gated');
    expect(check('audioslice-lanes-down', slice({ portOpen: false }), { native: false })).toBe('gated');
  });
  it('(a) the listen port is not open — and INCOMING on the same port says so', () => {
    const f = finding('audioslice-lanes-down', slice({ portOpen: false }));
    expect([f.sev, f.reason]).toEqual(['warning', 'port']);
    expect(f.detail).toBe('StruKture\'s listen port 9100 is not open, so no AudioSlice lane can arrive.');
    expect(f.fix).toMatchObject({ label: 'OPEN SETTINGS › PLUGINS', show: { settings: 'plugins' } });
    expect(finding('audioslice-lanes-down', slice({ portOpen: false }), { integrations: { oscIn: { prefOn: true, port: 9100 } } }).detail).toContain(' — OSC COMMANDS › INCOMING uses the same port.');
    expect(finding('audioslice-lanes-down', slice({ portOpen: false }), { integrations: { oscIn: { prefOn: true, port: 9001 } } }).detail).not.toContain('INCOMING');
  });
  it('severity: a route on an AudioSlice lane → problem, and it says the routes send 0', () => {
    const f = finding('audioslice-lanes-down', slice({ portOpen: false }), withRoutes(AS_ROUTE));
    expect(f.sev).toBe('problem');
    expect(f.detail).toContain('Meanwhile 1 route on AudioSlice lanes sends 0.');
    // another plugin's lane, or a route that is off, does not raise it
    expect(finding('audioslice-lanes-down', slice({ portOpen: false }), withRoutes(fxRoute({ curve: 'ext:other.kick', src: 'X·KICK' }))).sev).toBe('warning');
    expect(finding('audioslice-lanes-down', slice({ portOpen: false }), withRoutes(fxRoute({ curve: 'ext:audioslice.kick_hit', src: 'AS·KICK HIT', on: false }))).sev).toBe('warning');
  });
  it('(b) AudioSlice not answering and no lanes for 2 s', () => {
    expect(finding('audioslice-lanes-down', slice({ reachable: false, lastOscAgeMs: 2000, ourOutput: null })).detail).toBe('AudioSlice is not running — no answer and no lanes.');
    // lanes still arriving: its API may just be off
    expect(check('audioslice-lanes-down', slice({ reachable: false, lastOscAgeMs: 1999, ourOutput: null }))).toBeNull();
  });
  it('(c) AudioSlice answers but sends StruKture nothing: no output group, another port, lanes missing', () => {
    for (const ourOutput of [null, { port: 9200, lanes: 40, expected: 40 }, { port: 9100, lanes: 12, expected: 40 }]) {
      const f = finding('audioslice-lanes-down', slice({ lastOscAgeMs: 5000, ourOutput }));
      expect([f.reason, f.detail]).toEqual(['setup', 'AudioSlice runs, but is not set up to send StruKture\'s lanes — CONFIGURE AUDIOSLICE in Settings › PLUGINS.']);
    }
    // set up and quiet: nothing to say (silence before the music is normal)
    expect(check('audioslice-lanes-down', slice({ lastOscAgeMs: 5000 }))).toBeNull();
    // not set up, but lanes arrive
    expect(check('audioslice-lanes-down', slice({ ourOutput: null }))).toBeNull();
  });
  it('(d) AudioSlice falling behind', () => {
    const f = finding('audioslice-lanes-down', slice({ keepingUp: false }));
    expect([f.sev, f.reason]).toEqual(['warning', 'behind']);
    expect(check('audioslice-lanes-down', slice({ keepingUp: false, reachable: null }))).toBeNull();
  });
  it('near miss: everything arriving', () => { expect(check('audioslice-lanes-down', slice())).toBeNull(); });
  it('settles 10 s (the status is polled every 2.5 s), live', () => { expect(def('audioslice-lanes-down')).toMatchObject({ graceMs: 10000, live: true }); });
});

describe('osc-incoming-down', () => {
  const incoming = (o: Partial<ShowCtx['integrations']['oscIn']>): Over => ({ integrations: { oscIn: { prefOn: true, on: true, port: 9001, portOpen: true, ...o } } });
  it('gated: INCOMING switched off, or the browser', () => {
    expect(check('osc-incoming-down', incoming({ prefOn: false, on: false }))).toBe('gated');
    expect(check('osc-incoming-down', incoming({ on: false }), { native: false })).toBe('gated');
  });
  it('the preference on, the receiver not open → warning, OPEN OSC COMMANDS on INCOMING', () => {
    const f = finding('osc-incoming-down', incoming({ on: false, portOpen: false }));
    expect(f.sev).toBe('warning');
    expect(f.detail).toBe('Commands other devices send to StruKture on UDP 9001 are not heard — the port did not open, and another program may hold it. Pick another port in OSC COMMANDS › INCOMING.');
    expect(f.fix).toMatchObject({ label: 'OPEN OSC COMMANDS', act: 'osc-incoming-view' });
    expect(check('osc-incoming-down', incoming({ portOpen: false }))).not.toBeNull();
    expect(finding('osc-incoming-down', incoming({ on: false, port: 9100 }), slice()).detail).toContain(', or the AudioSlice lanes use the same port.');
  });
  it('near miss: listening', () => { expect(check('osc-incoming-down', incoming({}))).toBeNull(); });
  it('settles 10 s', () => { expect(def('osc-incoming-down')).toMatchObject({ graceMs: 10000 }); });
});

// ---- UNREAL BRIDGE [0.41.0]

const UE_SETTINGS = { label: 'OPEN SETTINGS › UNREAL BRIDGE', help: 'Open Settings › UNREAL BRIDGE, where the bridge\'s network, port and beacon are set and its Status line says what failed.', show: { settings: 'unreal' } };
const UE_CONNECTION = { label: 'OPEN UNREAL BRIDGE', help: 'Open UNREAL BRIDGE at its connection row: the address Unreal connects to, the token to copy, and the last connection it refused.', show: { panel: 'unreal', unrealRow: 'connection' } };
const UE_LIVE_ROW = { label: 'OPEN UNREAL BRIDGE', help: 'Open UNREAL BRIDGE at TEST LIVE, where the line says what Unreal reports once a second.', show: { panel: 'unreal', unrealRow: 'live' } };

describe('UNREAL BRIDGE — the slice', () => {
  it('idle by default, with the protocol\'s ports (the pure registry keeps its own copy of the numbers)', () => {
    expect(emptyIntegrations().unreal).toEqual({
      on: false, running: false, errorCode: '', error: '', port: UNREAL_BRIDGE_DEFAULT_PORT, address: '', interfaceName: '', category: '',
      beaconOn: false, beaconRunning: false, beaconWaiting: false, beaconPort: UNREAL_BEACON_PORT,
      live: false, paired: false, fake: false, heardAgoSec: Infinity, following: false, applying: false, appliedAgoMs: Infinity, idleMs: 0, idleWhy: '', refusedAgoSec: Infinity, refusedCode: '', missing: [], baked: [],
    });
  });
  it('"heard" is the protocol\'s UNREAL_HEARD_SEC, in TEST LIVE and for the missing actors', () => {
    expect(check('unreal-live-not-reading', unreal({ ...UE_LIVE, heardAgoSec: UNREAL_HEARD_SEC }))).toBeNull();
    expect(finding('unreal-live-not-reading', unreal({ ...UE_LIVE, heardAgoSec: UNREAL_HEARD_SEC + 0.01 })).detail).toContain(`said hello in the last ${UNREAL_HEARD_SEC} s,`);
    expect(check('unreal-missing-actors', unreal({ ...UE_LIVE, heardAgoSec: UNREAL_HEARD_SEC, missing: [LANE_A] }))).not.toBeNull();
    expect(check('unreal-missing-actors', unreal({ ...UE_LIVE, heardAgoSec: UNREAL_HEARD_SEC + 0.01, missing: [LANE_A] }))).toBeNull();
  });
});

describe('unreal-bridge-not-listening', () => {
  const ID = 'unreal-bridge-not-listening';
  const down = (u: Partial<Unreal>) => finding(ID, unreal({ running: false, ...u }));
  it('gated: the bridge switched off (even with an error left), or the browser', () => {
    expect(check(ID, unreal({ on: false, running: false, errorCode: 'port-in-use' }))).toBe('gated');
    expect(check(ID, unreal({ running: false, errorCode: 'port-in-use' }), { native: false })).toBe('gated');
  });
  it('the adapter it was set to has no address now → warning, reason adapter', () => {
    const f = down({ errorCode: 'interface-missing' });
    expect([f.sev, f.reason, f.title ?? def(ID).title]).toEqual(['warning', 'adapter', 'UNREAL BRIDGE is not listening']);
    expect(f.detail).toBe('The UNREAL BRIDGE is switched on for the network adapter at 192.168.1.10, but this computer has no such address now (the cable is out, or the network gave it another one), so no Unreal can connect. StruKture tries again every 5 s — plug the cable in, or pick the show network\'s adapter in Settings › UNREAL BRIDGE.');
    expect(f.fix).toEqual(UE_SETTINGS);
    // no address left in the status: the adapter by its name
    expect(down({ errorCode: 'interface-missing', address: '' }).detail).toContain('switched on for the network adapter Ethernet 2, but');
    expect(down({ errorCode: 'interface-missing', address: '', interfaceName: '' }).detail).toContain('switched on for a network adapter, but');
  });
  it('another program answers on the port → reason port, the same port to type in StruKture Link', () => {
    const f = down({ errorCode: 'port-in-use', port: 47931 });
    expect([f.sev, f.reason]).toEqual(['warning', 'port']);
    expect(f.detail).toBe('The UNREAL BRIDGE is switched on, but another program already answers on port 47931, so no Unreal can reach StruKture there. StruKture tries again every 5 s — close that program, or pick another port in Settings › UNREAL BRIDGE and type the same one in StruKture Link.');
    expect(f.fix).toEqual(UE_SETTINGS);
  });
  it('the port is its own beacon\'s → reason port', () => {
    const f = down({ errorCode: 'port-reserved', port: 47939 });
    expect([f.sev, f.reason]).toEqual(['warning', 'port']);
    expect(f.detail).toBe('The UNREAL BRIDGE is set to port 47939, which its own beacon uses, so it does not listen. Pick another port in Settings › UNREAL BRIDGE.');
  });
  it('no network picked → reason network', () => {
    const f = down({ errorCode: 'no-interface', address: '', interfaceName: '' });
    expect([f.sev, f.reason]).toEqual(['warning', 'network']);
    expect(f.detail).toBe('The UNREAL BRIDGE is switched on but no network is picked, so it does not listen. Pick the show network in Settings › UNREAL BRIDGE.');
  });
  it('any other failure (listen-failed, or no code yet) → reason port, on the adapter or on any adapter', () => {
    const f = down({ errorCode: 'listen-failed' });
    expect([f.sev, f.reason]).toEqual(['warning', 'port']);
    expect(f.detail).toBe('The UNREAL BRIDGE is switched on, but port 47930 did not open on the adapter at 192.168.1.10 — another program may hold it — so no Unreal can connect. StruKture tries again every 5 s — or pick another port in Settings › UNREAL BRIDGE, and type the same one in StruKture Link.');
    expect(down({ errorCode: '', address: '' }).detail).toContain('did not open on any adapter — another program');
    // no code yet: nothing is tried again
    expect(down({ errorCode: '' }).detail).toMatch(/ so no Unreal can connect\. Pick another port in Settings/);
  });
  it('listening on a Public network → info, its own title, what to allow in Windows Security', () => {
    const f = finding(ID, unreal({ category: 'public' }));
    expect([f.sev, f.reason, f.title]).toEqual(['info', 'public', 'UNREAL BRIDGE listens on a Public network']);
    expect(f.detail).toBe('The bridge listens on Ethernet 2, which Windows files as a Public network: unless StruKture is allowed on Public networks, the Unreal computer\'s connection times out. Allow it under Windows Security › Firewall & network protection › Allow an app through firewall › StruKture.');
    expect(f.fix).toEqual(UE_SETTINGS);
    expect(finding(ID, unreal({ category: 'public', interfaceName: '' })).detail).toContain('The bridge listens on the adapter at 192.168.1.10, which Windows');
    // the Public network is said before a beacon that is not sending
    expect(finding(ID, unreal({ category: 'public', beaconRunning: false })).reason).toBe('public');
  });
  it('the beacon switched on but not going out → info, the address Unreal can still type', () => {
    const f = finding(ID, unreal({ beaconRunning: false }));
    expect([f.sev, f.reason, f.title]).toEqual(['info', 'beacon', 'UNREAL BRIDGE beacon is not sending']);
    expect(f.detail).toBe('The bridge listens, but its beacon on UDP 47939 is not going out, so StruKture Link\'s list does not show this computer. Unreal can still connect to the address typed in: 192.168.1.10:47930.');
    expect(finding(ID, unreal({ beaconRunning: false, address: '' })).detail).toMatch(/ Unreal can still connect to the address typed in: this computer's address, port 47930\.$/);
    // waiting for the Mac's Local Network permission, or switched off: nothing to say
    expect(check(ID, unreal({ beaconRunning: false, beaconWaiting: true }))).toBeNull();
    expect(check(ID, unreal({ beaconOn: false, beaconRunning: false }))).toBeNull();
  });
  it('near miss: listening on a Private, Domain or unknown network with the beacon out', () => {
    expect(check(ID, unreal())).toBeNull();
    expect(check(ID, unreal({ category: 'domain' }))).toBeNull();
    expect(check(ID, unreal({ category: '' }))).toBeNull();
  });
  it('settles 10 s; never echoes the native error text', () => {
    expect(def(ID)).toMatchObject({ graceMs: 10000 });
    expect(def(ID).live).toBeUndefined();
    expect(JSON.stringify(down({ errorCode: 'listen-failed', error: 'StruKture could not listen on 192.168.1.10:47930. Choose another port' }))).not.toContain('could not listen');
  });
});

// ---- SHOTZ BRIDGE [0.51.0]

const SHOTZ_SETTINGS = { label: 'SHOTZ BRIDGE GUIDE', help: 'Open the USER GUIDE at the SHOTZ BRIDGE: Settings › SHOTZ BRIDGE sets its network and port, and its Status line says what failed.', show: { guide: SHOTZ_GUIDE } };

describe('SHOTZ BRIDGE — the slice', () => {
  it('a fresh slice: off, nothing running, the default port', () => {
    expect(emptyIntegrations().shotz).toEqual({ on: false, running: false, errorCode: '', port: 47970, address: '', interfaceName: '', category: '', adapterDown: false });
    expect(emptyIntegrations().shotz.port).toBe(SHOTZ_BRIDGE_DEFAULT_PORT);
  });
  it('a fix opens the guide\'s chapter, the one Settings › SHOTZ BRIDGE names (MCP\'s show tool has no SHOTZ tab)', () => {
    expect(SHOTZ_GUIDE).toBe(SHOTZ_BRIDGE_GUIDE_ANCHOR);
  });
});

describe('shotz-bridge-not-listening', () => {
  const ID = 'shotz-bridge-not-listening';
  const down = (z: Partial<Shotz>) => finding(ID, shotz({ running: false, ...z }));
  it('gated: the bridge switched off (even with an error left), or the browser; listening on a Private network finds nothing', () => {
    expect(check(ID, shotz({ on: false, running: false, errorCode: 'port-in-use' }))).toBe('gated');
    expect(check(ID, shotz({ running: false, errorCode: 'port-in-use' }), { native: false })).toBe('gated');
    expect(check(ID, shotz())).toBeNull();
    expect(def(ID)).toMatchObject({ severity: 'warning', reads: ['integrations'], graceMs: 10000 });
  });
  it('the adapter it was set to has no address now → warning, reason adapter, the adapter by its address, else its name', () => {
    const f = down({ errorCode: 'interface-missing' });
    expect([f.sev, f.reason, f.title ?? def(ID).title]).toEqual(['warning', 'adapter', 'SHOTZ BRIDGE is not listening']);
    expect(f.detail).toBe('The SHOTZ BRIDGE is switched on for the network adapter at 192.168.1.10, but this computer has no such address now (the cable is out, or the network gave it another one), so no SHOTZ can connect. StruKture tries again every 5 s — plug the cable in, or pick the show network\'s adapter in Settings › SHOTZ BRIDGE.');
    expect(f.fix).toEqual(SHOTZ_SETTINGS);
    expect(down({ errorCode: 'interface-missing', address: '' }).detail).toContain('switched on for the network adapter Ethernet 2, but');
    expect(down({ errorCode: 'interface-missing', address: '', interfaceName: '' }).detail).toContain('switched on for a network adapter, but');
  });
  it('another program answers on the port → reason port, the same port to type in SHOTZ', () => {
    const f = down({ errorCode: 'port-in-use', port: 47971 });
    expect([f.sev, f.reason]).toEqual(['warning', 'port']);
    expect(f.detail).toBe('The SHOTZ BRIDGE is switched on, but another program already answers on port 47971, so no SHOTZ can reach StruKture there. StruKture tries again every 5 s — close that program, or pick another port in Settings › SHOTZ BRIDGE and type the same one in SHOTZ.');
  });
  it('a port another part of StruKture uses → reason port, Status says whose', () => {
    const f = down({ errorCode: 'port-refused', port: 47930 });
    expect([f.sev, f.reason]).toEqual(['warning', 'port']);
    expect(f.detail).toBe('The SHOTZ BRIDGE is set to port 47930, which another part of StruKture or a program beside it uses, so it does not listen. Pick another port in Settings › SHOTZ BRIDGE — its Status says whose port it is — and type the same one in SHOTZ.');
  });
  it('no network picked → reason network', () => {
    const f = down({ errorCode: 'no-interface', address: '', interfaceName: '' });
    expect([f.sev, f.reason, f.detail]).toEqual(['warning', 'network', 'The SHOTZ BRIDGE is switched on but no network is picked, so it does not listen. Pick the network in Settings › SHOTZ BRIDGE.']);
  });
  it('any other failure (listen-failed, or no code yet) → reason port; only listen-failed is tried again', () => {
    const f = down({ errorCode: 'listen-failed' });
    expect([f.sev, f.reason]).toEqual(['warning', 'port']);
    expect(f.detail).toBe('The SHOTZ BRIDGE is switched on, but port 47970 did not open — another program may hold it — so no SHOTZ can connect. StruKture tries again every 5 s — or pick another port in Settings › SHOTZ BRIDGE, and type the same one in SHOTZ.');
    expect(down({ errorCode: '' }).detail).toMatch(/ so no SHOTZ can connect\. Pick another port in Settings/);
  });
  it('listening, but the adapter went down → warning, reason adapter: only this computer reaches it', () => {
    const f = finding(ID, shotz({ adapterDown: true }));
    expect([f.sev, f.reason]).toEqual(['warning', 'adapter']);
    expect(f.detail).toBe('The SHOTZ BRIDGE listens, but the network adapter at 192.168.1.10 went down (the cable is out, or the network gave it another address), so only a SHOTZ on this computer can connect until it is back. StruKture listens there again by itself — plug the cable in, or pick the show network\'s adapter in Settings › SHOTZ BRIDGE.');
  });
  it('listening on a Public network → info, its own title, what to allow in Windows Security', () => {
    const f = finding(ID, shotz({ category: 'public' }));
    expect([f.sev, f.reason, f.title]).toEqual(['info', 'public', 'SHOTZ BRIDGE listens on a Public network']);
    expect(f.detail).toBe('The bridge listens on Ethernet 2, which Windows files as a Public network: unless StruKture is allowed on Public networks, the SHOTZ computer\'s connection times out. Allow it under Windows Security › Firewall & network protection › Allow an app through firewall › StruKture.');
    expect(f.fix).toEqual(SHOTZ_SETTINGS);
  });
  it('the native error text never shows: only the code, the port and the adapter', () => {
    const f = finding(ID, shotz({ running: false, errorCode: 'listen-failed' }), nativeSentinels());
    expect(f.detail.includes(NATIVE_SENTINEL)).toBe(false);
  });
});

describe('shotz-bridge-backup', () => {
  const ID = 'shotz-bridge-backup';
  it('gated: BACKUP off, the bridge off, or the browser', () => {
    expect(check(ID, shotz())).toBe('gated');
    expect(check(ID, shotz({ on: false }), BACKUP_LIVE)).toBe('gated');
    expect(check(ID, shotz(), BACKUP_LIVE, { native: false })).toBe('gated');
  });
  it('BACKUP and the bridge on → info on either computer: switch it on on the other one too, with the same token', () => {
    for (const role of ['live', 'standby'] as const) {
      const f = finding(ID, shotz(), { backup: { on: true, role } });
      expect([f.sev, f.reason, f.title ?? def(ID).title]).toEqual(['info', 'backup', 'SHOTZ BRIDGE with BACKUP: switch it on on the other computer too']);
      expect(f.detail).toBe('BACKUP is on, and each computer runs its own SHOTZ BRIDGE: BACKUP copies none of its settings and does not take it over. Switch it on on the other computer too, with the same token (⧉ COPY TOKEN here, Set token there), and add both computers in SHOTZ, so SHOTZ follows whichever is LIVE.');
      expect(f.fix).toEqual({ label: 'SHOTZ BRIDGE GUIDE', help: 'Open the USER GUIDE at the SHOTZ BRIDGE: its With BACKUP steps give both computers one token — ⧉ COPY TOKEN here, Set token there.', show: { guide: SHOTZ_GUIDE } });
    }
    // a bridge that does not listen is shotz-bridge-not-listening's, and this one still says it
    expect(finding(ID, shotz({ running: false, errorCode: 'port-in-use' }), BACKUP_LIVE).reason).toBe('backup');
  });
});

describe('unreal-live-not-reading', () => {
  const ID = 'unreal-live-not-reading';
  it('gated: TEST LIVE off, or the browser', () => {
    expect(check(ID, unreal({ ...UE_LIVE, live: false, appliedAgoMs: 9000 }))).toBe('gated');
    expect(check(ID, unreal({ live: true }), { native: false })).toBe('gated');
  });
  it('a bridge that does not listen is said by unreal-bridge-not-listening, not here', () => {
    const c = unreal({ live: true, running: false, errorCode: 'port-in-use' });
    expect(check(ID, c)).toBeNull();
    expect(finding('unreal-bridge-not-listening', c).reason).toBe('port');
  });
  it('connected but not drawing for over 3 s → warning, OPEN UNREAL BRIDGE at TEST LIVE', () => {
    const f = finding(ID, unreal({ ...UE_LIVE, appliedAgoMs: 7400 }));
    expect([f.sev, f.reason, f.title ?? def(ID).title]).toEqual(['warning', 'not-drawing', 'UNREAL BRIDGE TEST LIVE: Unreal is not reading StruKture']);
    expect(f.detail).toBe('TEST LIVE is on and Unreal is connected, but it has not drawn the lanes for 7 s — the editor is busy (a level load, a shader compile or a dialog) — so the actors do not move with the music. Look at the Unreal computer.');
    expect(f.fix).toEqual(UE_LIVE_ROW);
    expect(check(ID, unreal({ ...UE_LIVE, appliedAgoMs: 3000 }))).toBeNull();
    // never drawn at all (no apply reported since it connected) counts as not drawing, without a number of seconds
    const never = finding(ID, unreal({ ...UE_LIVE, appliedAgoMs: Infinity }));
    expect([never.reason, never.detail.includes('Infinity')]).toEqual(['not-drawing', false]);
    expect(never.detail).toContain('but it has not drawn the lanes since it connected — the editor is busy');
  });
  it('connected, Follow off in StruKture Link → warning, the same fix', () => {
    const f = finding(ID, unreal({ ...UE_LIVE, following: false }));
    expect([f.sev, f.reason]).toEqual(['warning', 'not-following']);
    expect(f.detail).toBe('TEST LIVE is on and Unreal is connected, but StruKture Link is not following StruKture (its Follow is off in Unreal), so the actors do not move with the music. Switch Follow on in StruKture Link.');
    expect(f.fix).toEqual(UE_LIVE_ROW);
    // Follow off is said first: a plugin that does not follow applies nothing, so its last apply grows old — not a busy editor
    expect(finding(ID, unreal({ ...UE_LIVE, following: false, appliedAgoMs: 5000 })).reason).toBe('not-following');
    expect(finding(ID, unreal({ ...UE_LIVE, following: false, applying: false, appliedAgoMs: Infinity })).reason).toBe('not-following');
  });
  it('an Unreal whose hello says it does not apply the lanes (live false) is never "not drawing"', () => {
    expect(finding(ID, unreal({ ...UE_LIVE, applying: false, appliedAgoMs: 9000, idleMs: 9000, idleWhy: 'unreal' })).reason).toBe('not-applying');
    expect(finding(ID, unreal({ ...UE_LIVE, applying: true, appliedAgoMs: 9000 })).reason).toBe('not-drawing');
  });
  it('following but applying none of the lanes for over 3 s (its hello not live) → warning "not applying", with why — never healthy, never a busy editor', () => {
    const lanes = finding(ID, unreal({ ...UE_LIVE, applying: false, appliedAgoMs: 9000, idleMs: 9000, idleWhy: 'lanes' }));
    expect([lanes.sev, lanes.reason]).toEqual(['warning', 'not-applying']);
    expect(lanes.detail).toBe('TEST LIVE is on and Unreal follows, but it has applied none of the lanes for 9 s — the lanes of the song that plays have not reached it (they are over 4 MB as JSON, or still on their way) — so the actors hold their pose. The LOG under unreal says when a song\'s lanes are too big: fewer keys or fewer lanes.');
    expect(lanes.fix).toEqual(UE_LIVE_ROW);
    expect(finding(ID, unreal({ ...UE_LIVE, applying: false, idleMs: 4000, idleWhy: 'no-song' })).detail).toBe('TEST LIVE is on and Unreal follows, but it has applied none of the lanes for 4 s — no song is open in StruKture, so there are no lanes to play — so the actors hold their pose. Open a song in the set list.');
    expect(finding(ID, unreal({ ...UE_LIVE, applying: false, idleMs: 4000, idleWhy: 'unreal' })).detail).toBe('TEST LIVE is on and Unreal follows, but it has applied none of the lanes for 4 s — StruKture Link says it is not applying them (no clock sample yet, or a setting of its own) — so the actors hold their pose. Look at StruKture Link on the Unreal computer.');
    // 3 s and under: a song switch's held pose, TEST LIVE just on
    expect(check(ID, unreal({ ...UE_LIVE, applying: false, idleMs: 3000, idleWhy: 'lanes' }))).toBeNull();
    // Follow off is said first
    expect(finding(ID, unreal({ ...UE_LIVE, following: false, applying: false, idleMs: 9000, idleWhy: 'unreal' })).reason).toBe('not-following');
    // a test client that applies nothing is said so too: the warning, not the note
    expect(finding(ID, unreal({ ...UE_LIVE, fake: true, applying: false, idleMs: 9000, idleWhy: 'unreal' })).reason).toBe('not-applying');
  });
  it('the test client drives the panel → info at once (no 10 s wait), OPEN UNREAL BRIDGE at its connection row', () => {
    const f = finding(ID, unreal({ ...UE_LIVE, fake: true }));
    expect([f.sev, f.reason]).toEqual(['info', 'test-client']);
    expect(f.detail).toBe('TEST LIVE is on, but the Unreal driving the panel is the test client (unreal_bridge_fake.py), which moves nothing. Close it on the Unreal computer and connect StruKture Link.');
    expect(f.fix).toMatchObject({ label: 'OPEN UNREAL BRIDGE', show: { panel: 'unreal', unrealRow: 'connection' } });
    const grace = def(ID).graceMs as (r: RawFinding) => number;
    expect([grace(f), grace(finding(ID, unreal({ ...UE_LIVE, appliedAgoMs: 7400 })))]).toEqual([0, 10000]);
  });
  it('refused in the last 30 s: the wrong token → OPEN SETTINGS where the token is, with COPY', () => {
    const f = finding(ID, unreal({ live: true, refusedCode: 'auth', refusedAgoSec: 4 }));
    expect([f.sev, f.reason]).toEqual(['warning', 'refused']);
    expect(f.detail).toBe('TEST LIVE is on, but the Unreal that tried to connect was refused — its bridge token is not this computer\'s — so the lanes do not reach Unreal. Paste the token from Settings › UNREAL BRIDGE into StruKture Link.');
    expect(f.fix).toEqual({ label: 'OPEN SETTINGS › UNREAL BRIDGE', help: 'Open Settings › UNREAL BRIDGE, where the bridge token is shown with COPY — StruKture Link on the Unreal computer needs it once.', show: { settings: 'unreal' } });
  });
  it('refused: not on the show network → Allow routed computers, in Settings', () => {
    const f = finding(ID, unreal({ live: true, refusedCode: 'auth-network', refusedAgoSec: 30 }));
    expect(f.reason).toBe('refused');
    expect(f.detail).toBe('TEST LIVE is on, but the Unreal that tried to connect was refused — it is not on the show network — so the lanes do not reach Unreal. Connect it to the show network, or tick Allow routed computers in Settings › UNREAL BRIDGE if it reaches StruKture through a router or VPN.');
    expect(f.fix).toMatchObject({ label: 'OPEN SETTINGS › UNREAL BRIDGE', show: { settings: 'unreal' } });
    expect(f.fix?.help).toContain('Allow routed computers');
  });
  it('refused: another protocol version → update one side; the connection row', () => {
    const f = finding(ID, unreal({ live: true, refusedCode: 'version', refusedAgoSec: 4 }));
    expect(f.detail).toBe('TEST LIVE is on, but the Unreal that tried to connect was refused — its StruKture Link speaks another version of the bridge — so the lanes do not reach Unreal. Update StruKture Link or StruKture so both are of the same release.');
    expect(f.fix).toEqual(UE_CONNECTION);
  });
  it('refused for another reason → the reason as a clause, the LOG named', () => {
    const phrases: [Unreal['refusedCode'], string][] = [
      ['auth-timeout', 'it did not finish pairing within 4 s'],
      ['auth-wait', 'it sent too many wrong tokens and waits 60 s'],
      ['busy', 'eight Unreal computers are watching already'],
      ['too-big', 'its first line was over 4 KB'],
      ['bad-json', 'what it sent was not the bridge\'s JSON'],
    ];
    for (const [code, phrase] of phrases) {
      const f = finding(ID, unreal({ live: true, refusedCode: code, refusedAgoSec: 12 }));
      expect([code, f.reason, f.detail]).toEqual([code, 'refused', `TEST LIVE is on, but the Unreal that tried to connect was refused (${phrase}), so the lanes do not reach Unreal. The LOG under unreal says what happened.`]);
      expect(f.fix).toEqual(UE_CONNECTION);
    }
  });
  it('no hello in 3 s and no recent refusal → silent, with the address to connect to', () => {
    const f = finding(ID, unreal({ live: true }));
    expect([f.sev, f.reason]).toEqual(['warning', 'silent']);
    expect(f.detail).toBe('TEST LIVE is on, but no Unreal has said hello in the last 3 s, so the lanes do not reach Unreal. In Unreal: Tools › StruKture Link › UNREAL BRIDGE — Paste the bridge token and Connect to 192.168.1.10:47930.');
    expect(f.fix).toEqual(UE_CONNECTION);
    expect(finding(ID, unreal({ live: true, address: '' })).detail).toMatch(/ In Unreal: Tools › StruKture Link › UNREAL BRIDGE — Paste the bridge token and Connect to this computer, port 47930\.$/);
    // a refusal older than 30 s is history
    expect(finding(ID, unreal({ live: true, refusedCode: 'auth', refusedAgoSec: 31 })).reason).toBe('silent');
    // paired, but its last hello is over 3 s old: what is said of no Unreal at all (or the refusal since)
    expect(finding(ID, unreal({ ...UE_LIVE, heardAgoSec: 3.5 })).reason).toBe('silent');
    expect(finding(ID, unreal({ ...UE_LIVE, heardAgoSec: 6, refusedCode: 'auth', refusedAgoSec: 2 })).reason).toBe('refused');
  });
  it('near miss: paired, heard, following and drawing', () => {
    expect(check(ID, unreal(UE_LIVE))).toBeNull();
    expect(check(ID, unreal({ ...UE_LIVE, heardAgoSec: 3 }))).toBeNull();
    // a refusal of another computer while the primary reads says nothing
    expect(check(ID, unreal({ ...UE_LIVE, refusedCode: 'auth', refusedAgoSec: 1 }))).toBeNull();
  });
  it('settles 10 s (the test client at once), live', () => {
    expect(def(ID).live).toBe(true);
    const grace = def(ID).graceMs as (r: RawFinding) => number;
    for (const reason of ['not-drawing', 'not-following', 'not-applying', 'refused', 'silent']) expect([reason, grace({ reason, detail: '', fix: null })]).toEqual([reason, 10000]);
  });
});

describe('unreal-missing-actors', () => {
  const ID = 'unreal-missing-actors';
  it('gated: the bridge off, no Unreal paired, a test client driving the panel, or the browser', () => {
    expect(check(ID, unreal({ ...UE_LIVE, on: false, missing: [LANE_A] }))).toBe('gated');
    expect(check(ID, unreal({ missing: [LANE_A] }))).toBe('gated');
    expect(check(ID, unreal({ ...UE_LIVE, fake: true, missing: [LANE_A] }))).toBe('gated');
    expect(check(ID, unreal({ ...UE_LIVE, missing: [LANE_A] }), { native: false })).toBe('gated');
  });
  it('one lane → warning, the lane as a subject that selects it in KEYFRAMES, OPEN UNREAL BRIDGE at BINDINGS', () => {
    const f = finding(ID, unreal({ ...UE_LIVE, missing: [LANE_A] }));
    expect([f.sev, f.title ?? def(ID).title]).toEqual(['warning', 'Unreal cannot find the actors of some lanes']);
    expect(f.detail).toBe('Unreal finds no actor for the lane BEAM in its level, so that lane moves nothing — in TEST LIVE or in a bake. Rename the lane to an actor the level has (CREATE LANES lists them), or open the level that has it.');
    expect(f.subjects).toEqual([{ id: 'lane:kt1', label: 'BEAM', fix: { label: 'SHOW LANE', help: 'Select the lane BEAM in KEYFRAMES — rename it there to an actor of Unreal\'s level.', show: { lane: 'kt1' } } }]);
    expect(f.fix).toEqual({ label: 'OPEN UNREAL BRIDGE', help: 'Open UNREAL BRIDGE at its BINDINGS: every lane Unreal binds, what it drives and the ones whose actor it cannot find.', show: { panel: 'unreal', unrealRow: 'bindings' } });
  });
  it('several lanes → counted and named, one subject each', () => {
    const f = finding(ID, unreal({ ...UE_LIVE, missing: [LANE_A, LANE_B, LANE_C] }));
    expect(f.detail).toBe('Unreal finds no actor for 3 lanes — BEAM, WASH (+1 more) — in its level, so they move nothing, in TEST LIVE or in a bake. Rename them to actors the level has (CREATE LANES lists them), or open the level that has them.');
    expect(f.subjects?.map((s) => [s.id, s.fix?.show])).toEqual([['lane:kt1', { lane: 'kt1' }], ['lane:kt2', { lane: 'kt2' }], ['lane:kt3', { lane: 'kt3' }]]);
    expect(finding(ID, unreal({ ...UE_LIVE, missing: [LANE_A, LANE_B] })).detail).toContain('for 2 lanes — BEAM and WASH — in its level');
  });
  it('near miss: every lane found, or Unreal not heard in 3 s (its last list may be old)', () => {
    expect(check(ID, unreal(UE_LIVE))).toBeNull();
    expect(check(ID, unreal({ ...UE_LIVE, heardAgoSec: 4, missing: [LANE_A] }))).toBeNull();
    // TEST LIVE off: the lanes still move nothing in a bake
    expect(finding(ID, unreal({ ...UE_LIVE, live: false, missing: [LANE_A] })).subjects).toHaveLength(1);
  });
  it('settles 10 s, live, and starts over at every song change', () => {
    expect(def(ID)).toMatchObject({ graceMs: 10000, live: true, resetOnSongChange: true });
  });
});

describe('DISGUISE BRIDGE checks [0.50.0]', () => {
  const dg = (d: Partial<ShowCtx['integrations']['disguise']>): Over => ({ integrations: { disguise: d } });
  it('not connected: said only while LIVE or FOLLOW (API) needs Designer, and never on a STANDBY computer', () => {
    expect(check('disguise-not-connected', dg({ live: false, follow: 'timecode', connected: false }))).toBe('gated');
    expect(check('disguise-not-connected', dg({ live: true, connected: true }))).toBeNull();
    const f = finding('disguise-not-connected', dg({ live: true, follow: 'api', connected: false }));
    expect(f.detail).toContain('LIVE and FOLLOW are on');
    expect(f.fix?.show).toEqual({ panel: 'disguise' });
  });
  it('LIVE not received: only after five seconds of LIVE, only when the OSC device says it hears nothing', () => {
    expect(check('disguise-live-not-receiving', dg({ live: true, connected: true, oscReceiving: false, liveForMs: 3000 }))).toBeNull();
    expect(check('disguise-live-not-receiving', dg({ live: true, connected: true, oscReceiving: null, liveForMs: 9000 }))).toBeNull();
    expect(check('disguise-live-not-receiving', dg({ live: true, connected: true, oscReceiving: true, liveForMs: 9000 }))).toBeNull();
    expect(finding('disguise-live-not-receiving', dg({ live: true, connected: true, oscReceiving: false, liveForMs: 9000 })).detail).toContain('Disguise Bridge');
  });
  it('bake stale: names the song, BAKE again', () => {
    expect(check('disguise-bake-stale', dg({ bakeStale: false, bakedSongId: FX_SONG_ID }))).toBe('gated');
    const f = finding('disguise-bake-stale', dg({ bakeStale: true, bakedSongId: FX_SONG_ID }));
    expect(f.detail).toContain('BAKE again in DISGUISE BRIDGE');
  });
});

describe('TOUCHDESIGNER BRIDGE checks [Strukture Timeline]', () => {
  const TD_IDS = ['td-not-connected', 'td-bake-stale', 'td-bake-incomplete', 'td-song-not-baked', 'td-stray-scenes', 'td-scene-missing', 'td-scene-overlap', 'td-bindings-outside-scene', 'td-gpu-hot', 'td-no-timecode', 'td-not-locked', 'td-times-differ', 'td-show-rate'];
  it('thirteen, in INTEGRATIONS after DISGUISE BRIDGE\'s, each opening TOUCHDESIGNER BRIDGE — or Settings › TIMECODE for the timecode StruKture does not send', () => {
    const ids = INTEGRATIONS_CHECKS.map((d) => d.id);
    expect(ids.slice(ids.indexOf('disguise-bake-stale') + 1, ids.indexOf('disguise-bake-stale') + 14)).toEqual(TD_IDS);
    expect(TD_IDS.map((id) => def(id).severity)).toEqual(['warning', 'warning', 'problem', 'warning', 'warning', 'problem', 'problem', 'problem', 'warning', 'problem', 'problem', 'problem', 'warning']);
    for (const [id, overs] of SCENES.filter(([x]) => TD_IDS.includes(x))) {
      const f = finding(id, ...overs);
      expect([id, f.fix?.show]).toEqual([id, f.reason === 'timecode' && id === 'td-no-timecode' ? { settings: 'tc' } : { panel: 'touchdesigner' }]);
    }
  });
  it('gated: the bridge not used this session, the browser, or a STANDBY computer', () => {
    for (const id of TD_IDS) {
      expect([id, check(id, TC_OUT, td({ used: false, connected: false, clock: null }))]).toEqual([id, 'gated']);
      expect([id, check(id, TC_OUT, td({ clock: 'LOST' }), { native: false })]).toEqual([id, 'gated']);
      expect([id, check(id, TC_OUT, td({ clock: 'LOST' }), { backup: { on: true, role: 'standby' } })]).toEqual([id, 'gated']);
    }
    // used, answering, everything in order: nothing to say
    for (const id of TD_IDS) expect([id, check(id, TC_OUT, td())]).toEqual([id, null]);
  });
  it('scene COMPs inside each other: a problem named song by song, from StruKture\'s own assignments, TouchDesigner answering or not', () => {
    const f = finding('td-scene-overlap', THREE_SONGS, td({ overlaps: [{ outer: 'song_b', inner: [FX_SONG_ID, 'song_c'] }] }));
    expect(f.subjects?.map((x) => x.songId)).toEqual([FX_SONG_ID, 'song_b', 'song_c']);
    expect(f.detail).toBe('In TOUCHDESIGNER BRIDGE the scene COMP of Song B holds the scene COMP of Song One and Song C. TouchDesigner switches a scene COMP off while its song does not play, which switches off the scene inside it too — that scene can go black while it plays. Give each song a scene COMP of its own, side by side (songs may share one), then BAKE them.');
    expect(f.fix?.show).toEqual({ panel: 'touchdesigner' });
    expect(finding('td-scene-overlap', THREE_SONGS, td({ connected: false, clock: null, overlaps: [{ outer: 'song_b', inner: ['song_c'] }] })).detail).toContain('the scene COMP of Song B holds the scene COMP of Song C.');
    // a song no longer in the set list is not counted
    expect(check('td-scene-overlap', THREE_SONGS, td({ overlaps: [{ outer: 'song_gone', inner: ['song_c'] }] }))).toBeNull();
  });
  it('lanes driving operators outside their song\'s scene COMP: a problem naming the songs and lanes, never a TouchDesigner path; TouchDesigner\'s count when StruKture\'s bindings say nothing', () => {
    const f = finding('td-bindings-outside-scene', THREE_SONGS, td({ bindingsOutside: [{ songId: 'song_b', lanes: ['Hue', 'Glow'], td: 0 }, { songId: 'song_c', lanes: [], td: 1 }] }));
    expect(f.subjects?.map((x) => x.songId)).toEqual(['song_b', 'song_c']);
    expect(f.detail).toBe('In TOUCHDESIGNER BRIDGE lanes of Song B (Hue and Glow); Song C (1 channel, as TouchDesigner counts them) drive operators outside their song\'s scene COMP. TouchDesigner cooks and shows a song\'s scene COMP while it plays and can switch other COMPs off, so what those lanes drive may not cook or be on screen — the scene plays without them. Put those operators inside the scene COMP and LINK the lanes to them (giving a song another scene COMP moves its lanes along), then BAKE.');
    expect(f.detail).not.toContain('/');
    expect(f.fix?.show).toEqual({ panel: 'touchdesigner' });
    // many lanes: three named, the rest counted
    expect(finding('td-bindings-outside-scene', THREE_SONGS, td({ bindingsOutside: [{ songId: 'song_b', lanes: ['A', 'B', 'C', 'D', 'E'], td: 0 }] })).detail).toContain('Song B (A, B, C and 2 more)');
    // a song no longer in the set list, or nothing outside: nothing to say
    expect(check('td-bindings-outside-scene', THREE_SONGS, td({ bindingsOutside: [{ songId: 'song_gone', lanes: ['Hue'], td: 0 }] }))).toBeNull();
    expect(check('td-bindings-outside-scene', THREE_SONGS, td({ bindingsOutside: [{ songId: 'song_b', lanes: [], td: 0 }] }))).toBeNull();
  });
  it('a graphics card past load 90 %, VRAM 90 % or 85 °C is a warning saying which, in figures', () => {
    const f = finding('td-gpu-hot', td({ gpuHot: { why: ['load 96 %', 'VRAM 22.1 of 23.9 GB'] } }));
    expect(f.detail).toBe('The graphics card TouchDesigner renders the scenes on runs at its limit — load 96 %, VRAM 22.1 of 23.9 GB — so the show output can drop frames or stall. Let TouchDesigner unload scenes that do not play (its GPU settings), lighten the heaviest scenes, or cool the computer.');
    expect(f.fix?.show).toEqual({ panel: 'touchdesigner' });
    expect(check('td-gpu-hot', td({ gpuHot: null }))).toBeNull();
    expect(check('td-gpu-hot', td({ gpuHot: { why: [] } }))).toBeNull();
  });
  it('a Show Rate off the set list\'s timecode rate says both rates and what to do; not while TouchDesigner does not answer', () => {
    const f = finding('td-show-rate', td({ showRate: { td: 60, show: 30 } }));
    expect(f.detail).toBe('The Strukture Timeline in TouchDesigner bakes and plays its scenes at 60 fps (its Show Rate), but the set list\'s timecode runs at 30, so its scenes step on another frame grid than the timecode StruKture sends. Set SHOW RATE 30 in TouchDesigner (SETTINGS › CLOCK), press MATCH there so it cooks one frame a show frame, then BAKE ALL in TOUCHDESIGNER BRIDGE.');
    expect(finding('td-show-rate', td({ showRate: { td: 30, show: 29.97 } })).detail).toMatch(/^.* at 30 fps \(its Show Rate\), but the set list's timecode runs at 29\.97, .* Set SHOW RATE 29\.97 in TouchDesigner/);
    expect(check('td-show-rate', td({ connected: false, clock: null, showRate: { td: 60, show: 30 } }))).toBeNull();
  });

  it('stale, not baked and differing Start TCs name the songs in set-list order', () => {
    const stale = finding('td-bake-stale', THREE_SONGS, td({ stale: ['song_c', FX_SONG_ID] }));
    expect(stale.subjects?.map((x) => x.songId)).toEqual([FX_SONG_ID, 'song_c']);
    expect(stale.detail).toMatch(/^The scenes of Song One and Song C in TouchDesigner are not what their lanes make now — .*another frame rate.* BAKE them again, or BAKE ALL, in TOUCHDESIGNER BRIDGE\.$/);
    expect(stale.detail).not.toContain('moods');
    expect(finding('td-song-not-baked', td({ notBaked: [FX_SONG_ID] })).detail).toBe('Song One has a scene in TOUCHDESIGNER BRIDGE, but TouchDesigner does not hold it, so nothing of it plays there when its timecode comes (a song with no linked lane still bakes: its scene COMP switches on). BAKE it in TOUCHDESIGNER BRIDGE.');
    const times = finding('td-times-differ', THREE_SONGS, td({ timesDiffer: ['song_b', FX_SONG_ID] }));
    expect(times.detail).toContain('Song One and Song B at other times than the set list');
    expect(times.detail).toContain('on into the next song');
    expect(times.fix?.help).toContain('SEND TIMES');
    expect(times.fix?.help).toContain('length');
    // a song no longer in the set list is not named
    expect(check('td-bake-stale', td({ stale: ['song_gone'] }))).toBeNull();
  });
  it('incomplete names the songs and the lanes their last bake left out — a problem, never BAKED', () => {
    const one = finding('td-bake-incomplete', td({ incomplete: [{ songId: FX_SONG_ID, lanes: ['Hue', 'geo1 › tx'] }] }));
    expect(one.severity ?? def('td-bake-incomplete').severity).toBe('problem');
    expect(one.detail).toBe('The last bake of Song One left bound lanes out — Hue and geo1 › tx — because TouchDesigner could not take them, so its scene plays without them. Fix them in TouchDesigner or LINK them again, then BAKE in TOUCHDESIGNER BRIDGE.');
    expect(one.fix?.show).toEqual({ panel: 'touchdesigner' });
    const many = finding('td-bake-incomplete', THREE_SONGS, td({ incomplete: [{ songId: 'song_c', lanes: ['Glow'] }, { songId: FX_SONG_ID, lanes: ['Hue'] }] }));
    expect(many.subjects?.map((x) => x.songId)).toEqual([FX_SONG_ID, 'song_c']);
    expect(many.detail).toContain('Song One (Hue); Song C (Glow)');
    expect(check('td-bake-incomplete', td({ incomplete: [{ songId: 'song_gone', lanes: ['Hue'] }] }))).toBeNull();
  });
  it('stray scenes: a warning, a problem when one would play into a set-list song\'s time — never TouchDesigner\'s names', () => {
    const held = finding('td-stray-scenes', td({ strays: [{ id: 'song_gone', overlaps: null }] }));
    expect(held.severity ?? def('td-stray-scenes').severity).toBe('warning');
    expect(held.detail).toContain('TouchDesigner holds a scene of a song no longer in the set list');
    expect(held.detail).toContain('BAKE ALL');
    expect(held.detail).not.toContain('song_gone');
    const into = finding('td-stray-scenes', THREE_SONGS, td({ strays: [{ id: 'song_gone', overlaps: 'song_b' }, { id: 'song_older', overlaps: null }] }));
    expect(into.severity).toBe('problem');
    expect(into.subjects?.map((x) => x.songId)).toEqual(['song_b']);
    expect(into.detail).toContain('2 scenes of songs no longer in the set list, and one starts inside the time of Song B');
    expect(into.fix?.help).toContain('REMOVE');
  });
  it('scene missing names the song and what TouchDesigner does not have', () => {
    const one = finding('td-scene-missing', td({ missing: [{ songId: FX_SONG_ID, what: 'the scene COMP /project1/scenes/paper_moons' }, { songId: FX_SONG_ID, what: 'the TARGET /project1/scene' }] }));
    expect(one.detail).toBe('TouchDesigner does not have what the scene of Song One uses — the scene COMP /project1/scenes/paper_moons; the TARGET /project1/scene — so that part of the scene does not play. Add it in TouchDesigner, or pick or LINK it again in TOUCHDESIGNER BRIDGE, then BAKE.');
    expect(one.subjects?.map((x) => x.id)).toEqual([`song:${FX_SONG_ID}`]);
    const many = finding('td-scene-missing', THREE_SONGS, td({ missing: [1, 2, 3, 4].map((k) => ({ songId: k % 2 ? 'song_c' : FX_SONG_ID, what: `the operator /project1/geo${k} (lane L${k})` })) }));
    expect(many.detail).toContain('the scenes of 2 songs use — Song One: the operator /project1/geo2 (lane L2); Song One: the operator /project1/geo4 (lane L4); Song C: the operator /project1/geo1 (lane L1) (+1 more)');
  });
  it('not locked: only while StruKture sends timecode with the TC offsets — not when stopped under SILENT', () => {
    expect(check('td-not-locked', td({ clock: 'LOST' }))).toBeNull();
    expect(check('td-not-locked', TC_OUT, td({ clock: 'LOCKED' }))).toBeNull();
    expect(check('td-not-locked', TC_OUT, td({ clock: 'LOST' }), { S: { tcHold: false } })).toBeNull();
    expect(finding('td-not-locked', TC_OUT, td({ clock: 'LOST' }), { S: { tcHold: false }, transport: { playing: true } }).reason).toBe('lost');
    expect(finding('td-not-locked', TC_OUT, td({ clock: 'INTERNAL' })).detail).toContain('Set its Clock Source to Timecode');
    expect(finding('td-not-locked', TC_OUT, td({ clock: 'FREEWHEEL' })).detail).toContain('(FREEWHEEL)');
    expect(def('td-not-locked')).toMatchObject({ graceMs: 5000, live: true });
  });
  // [0.63.1] TIMECODE OUT is saved with each project and starts off: a new project left the component waiting (LOST)
  // while SHOW CHECK read OK, because td-not-locked only speaks while StruKture sends timecode
  it('no timecode: an ART-NET component waiting while StruKture sends no Art-Net timecode is a problem, with TURN ON ART-NET TC OUT', () => {
    const f = finding('td-no-timecode', td({ clock: 'LOST', clockSource: 'artnet' }));
    expect(f.sev).toBe('problem');
    expect(f.reason).toBe('artnet');
    expect(f.detail).toBe('The Strukture Timeline in TouchDesigner reads Art-Net timecode, but StruKture sends none — ART-NET OUT is off (each project keeps its own TIMECODE OUT, and a new project starts with it off) or no Generator runs — so its scenes do not follow the show. Switch Art-Net timecode out on, to the computer TouchDesigner runs on. If another device is the show\'s clock, nothing of it has reached TouchDesigner either.');
    expect(f.fix).toMatchObject({ label: 'TURN ON ART-NET TC OUT', act: 'td-artnet-tc-on', show: { panel: 'touchdesigner' } });
    expect(f.fix?.help).toContain('Generator');
    // sending LTC or MTC does not feed an ART-NET clock: still said, and td-not-locked leaves it to this one
    expect(finding('td-no-timecode', TC_OUT, { S: { tcOutOn: true, mtcOut: 'StruKture MTC' } }, td({ clock: 'FREEWHEEL', clockSource: 'artnet' })).reason).toBe('artnet');
    expect(def('td-not-locked').suppressedBy).toContain('td-no-timecode');
    // Art-Net timecode out on, a Generator running (the fresh show's ENG 1), a host it can send to: nothing to say here
    expect(check('td-no-timecode', TC_OUT, { S: { anTcOut: true, anHost: '127.0.0.1' } }, td({ clock: 'LOST', clockSource: 'artnet' }))).toBeNull();
    // on, but no Generator switched on, or no host to send to: none goes out
    const noGen: Over = { tc: { engines: engines(Object.fromEntries([0, 1, 2, 3, 4, 5, 6, 7].map((i) => [i, { on: false }]))) }, S: { anTcOut: true, anHost: '127.0.0.1' } };
    expect(check('td-no-timecode', noGen, td({ clock: 'LOST', clockSource: 'artnet' }))).not.toBeNull();
    expect(check('td-no-timecode', { S: { anTcOut: true, anHost: '' } }, td({ clock: 'LOST', clockSource: 'artnet' }))).not.toBeNull();
    expect(def('td-no-timecode')).toMatchObject({ graceMs: 5000, live: true });
  });
  it('no timecode: an LTC / MTC component waiting while StruKture sends no timecode at all opens Settings › TIMECODE', () => {
    const f = finding('td-no-timecode', td({ clock: 'LOST', clockSource: 'timecode' }));
    expect(f.reason).toBe('timecode');
    expect(f.detail).toBe('The Strukture Timeline in TouchDesigner reads LTC or MTC through its Timecode OP, but StruKture sends no timecode — every TIMECODE OUT is off (each project keeps its own, and a new project starts with them off) — so its scenes do not follow the show. Switch LTC OUT or MTC OUT on in Settings › TIMECODE, to the audio cable or MIDI port its Timecode OP reads. If another device is the show\'s clock, nothing of it has reached TouchDesigner either.');
    expect(f.fix).toMatchObject({ label: 'OPEN SETTINGS › TIMECODE', show: { settings: 'tc' } });
    expect(f.fix?.act).toBeUndefined();
    // LTC OUT on — the song files' own timecode side too (SOURCE FILE: tcOutAny reads it as no offsets sent): something goes out
    expect(check('td-no-timecode', { S: { tcOutOn: true, tcOutSource: 'file' } }, td({ clock: 'LOST', clockSource: 'timecode' }))).toBeNull();
    // StruKture sends timecode with the offsets: which reaches the Timecode OP it cannot tell — td-not-locked says it
    expect(check('td-no-timecode', { S: { mtcOut: 'StruKture MTC' } }, td({ clock: 'LOST', clockSource: 'timecode' }))).toBeNull();
    expect(finding('td-not-locked', { S: { mtcOut: 'StruKture MTC' } }, td({ clock: 'LOST', clockSource: 'timecode' })).reason).toBe('lost');
  });
  it('no timecode: nothing to say while locked, on its own clock, reading a CHOP or not answering — or while another device is the show\'s clock', () => {
    expect(check('td-no-timecode', td({ clock: 'LOCKED', clockSource: 'artnet' }))).toBeNull();
    expect(check('td-no-timecode', td({ clock: 'INTERNAL', clockSource: 'internal' }))).toBeNull();
    expect(check('td-no-timecode', td({ clock: 'INTERNAL', clockSource: 'project' }))).toBeNull();
    expect(check('td-no-timecode', td({ clock: 'LOST', clockSource: 'chop' }))).toBeNull();
    expect(check('td-no-timecode', td({ connected: false, clock: null, clockSource: null }))).toBeNull();
    // a desk's Art-Net timecode was seen feeding it this session: its stopping is the desk's
    expect(check('td-no-timecode', td({ clock: 'LOST', clockSource: 'artnet', clockElsewhere: { artnet: true } }))).toBeNull();
    expect(check('td-no-timecode', td({ clock: 'LOST', clockSource: 'artnet', clockElsewhere: { timecode: true } }))).not.toBeNull();
    // StruKture chases house timecode (an input engine on with FOLLOW): the house is the clock
    expect(check('td-no-timecode', { tc: { engines: engines({ 1: { on: true, follow: true } }) } }, td({ clock: 'LOST', clockSource: 'artnet' }))).toBeNull();
    // DECK SYNC follows the players, and StruKture's TIMECODE OUT is still the clock TouchDesigner should read
    expect(check('td-no-timecode', { ds: { follow: true, on: true } }, td({ clock: 'LOST', clockSource: 'artnet' }))).not.toBeNull();
  });
  it('not locked on an ART-NET clock names where StruKture\'s Art-Net goes, not a Timecode OP', () => {
    const f = finding('td-not-locked', TC_OUT, { S: { anTcOut: true, anHost: '192.168.1.50', anPort: '6454' } }, td({ clock: 'LOST', clockSource: 'artnet' }));
    expect(f.detail).toContain('Check that ART-NET OUT sends to the computer TouchDesigner runs on — it sends to 192.168.1.50:6454');
    expect(f.detail).not.toContain('Timecode OP');
  });
  it('the INTEGRATIONS "Checked:" line names TOUCHDESIGNER BRIDGE while TouchDesigner answers', () => {
    const line = (...overs: Over[]) => AREA_SUMMARIES(showCtx(...overs)).find((l) => l.area === 'INTEGRATIONS')!.what;
    expect(line(td())).toBe('TOUCHDESIGNER BRIDGE');
    expect(line(td({ connected: false }))).toBeNull();
    expect(line(td(), shotz())).toBe('TOUCHDESIGNER BRIDGE · SHOTZ BRIDGE');
  });
});

describe('unreal-bake-stale', () => {
  const ID = 'unreal-bake-stale';
  const baked = (b: Unreal['baked'], ...overs: Over[]) => [...overs, { integrations: { unreal: { baked: b } } }];
  it('gated: no song baked into Unreal, or the browser; the bridge itself may be off', () => {
    expect(check(ID)).toBe('gated');
    expect(check(ID, ...baked([{ songId: FX_SONG_ID, stale: 'lanes', at: '14:02' }]), { native: false })).toBe('gated');
    expect(finding(ID, ...baked([{ songId: FX_SONG_ID, stale: 'lanes', at: '14:02' }])).reason).toBe('lanes');
  });
  it('one song whose lanes changed → warning, the song as a subject, OPEN UNREAL BRIDGE at BAKE', () => {
    const f = finding(ID, ...baked([{ songId: FX_SONG_ID, stale: 'lanes', at: '14:02' }]));
    expect([f.sev, f.reason, f.title ?? def(ID).title]).toEqual(['warning', 'lanes', 'Lanes changed after their bake into Unreal']);
    // Song One is the song the transport holds, the one BAKE bakes: just BAKE again
    expect(f.detail).toBe('The lanes of Song One changed after its bake into Unreal at 14:02, so its Level Sequence plays the old animation. BAKE again in UNREAL BRIDGE.');
    expect(f.subjects).toEqual([{ id: `song:${FX_SONG_ID}`, label: 'Song One', songId: FX_SONG_ID, fix: { label: 'OPEN IN SET LIST', help: 'Open Song One in SET LIST with its ⋯ menu — make it the active song, then BAKE in UNREAL BRIDGE.', show: { setList: FX_SONG_ID } } }]);
    expect(f.fix).toEqual({ label: 'OPEN UNREAL BRIDGE', help: 'Open UNREAL BRIDGE at its BAKE row, which writes the active song\'s lanes into a Level Sequence in Unreal again.', show: { panel: 'unreal', unrealRow: 'bake' } });
  });
  it('one song baked at another TIMECODE rate → reason fps', () => {
    const f = finding(ID, ...baked([{ songId: FX_SONG_ID, stale: 'fps', at: '2026-10-16' }]));
    expect([f.sev, f.reason]).toEqual(['warning', 'fps']);
    expect(f.detail).toBe('Song One was baked into Unreal at 2026-10-16 at the frame rate TIMECODE had then; TIMECODE runs at another rate now, so its keys sit between the show\'s frames. BAKE again in UNREAL BRIDGE.');
  });
  it('a song that is not the active one: make it the active song, then BAKE again [0.41.0]', () => {
    const two = { songs: { list: [fxSong(), SONG_B] } };
    const f = finding(ID, ...baked([{ songId: 'song_b', stale: 'lanes', at: '13:40' }], two));
    expect(f.detail).toBe('The lanes of Song B changed after its bake into Unreal at 13:40, so its Level Sequence plays the old animation. Make Song B the active song and BAKE again in UNREAL BRIDGE.');
    expect(finding(ID, ...baked([{ songId: 'song_b', stale: 'fps', at: '13:40' }], two)).detail).toMatch(/between the show's frames\. Make Song B the active song and BAKE again in UNREAL BRIDGE\.$/);
  });
  it('each song\'s bake is an episode of its own, so a new bake that went stale again starts the finding over [0.41.0]', () => {
    const one = finding(ID, ...baked([{ songId: FX_SONG_ID, stale: 'lanes', at: '14:02', bakedAt: '2026-10-21T14:02:10.000Z' }]));
    expect(one.episodes).toEqual([`${FX_SONG_ID}@2026-10-21T14:02:10.000Z`]);
    // a second bake in the same minute is another episode
    expect(finding(ID, ...baked([{ songId: FX_SONG_ID, stale: 'lanes', at: '14:02', bakedAt: '2026-10-21T14:02:40.000Z' }])).episodes).toEqual([`${FX_SONG_ID}@2026-10-21T14:02:40.000Z`]);
    const two = finding(ID, ...baked([{ songId: 'song_b', stale: 'lanes', at: '13:40', bakedAt: 'b1' }, { songId: FX_SONG_ID, stale: 'fps', at: '14:02', bakedAt: 'a1' }], { songs: { list: [fxSong(), SONG_B] } }));
    expect(two.episodes).toEqual([`${FX_SONG_ID}@a1`, 'song_b@b1']);
  });
  it('several songs → named in set-list order; another frame rate among them is said', () => {
    const f = finding(ID, ...baked([{ songId: 'song_c', stale: 'fps', at: '14:02' }, { songId: FX_SONG_ID, stale: 'lanes', at: '13:40' }], THREE_SONGS));
    expect(f.reason).toBe('songs');
    expect(f.detail).toBe('The lanes of Song One and Song C changed after their bakes into Unreal, or were baked at another frame rate, so their Level Sequences play the old animation. Make each the active song and BAKE again in UNREAL BRIDGE.');
    expect(f.subjects?.map((s) => s.songId)).toEqual([FX_SONG_ID, 'song_c']);
    const lanes = finding(ID, ...baked([{ songId: 'song_b', stale: 'lanes', at: '14:02' }, { songId: 'song_c', stale: 'lanes', at: '14:05' }, { songId: FX_SONG_ID, stale: 'lanes', at: '13:40' }], THREE_SONGS));
    expect(lanes.detail).toBe('The lanes of Song One, Song B (+1 more) changed after their bakes into Unreal, so their Level Sequences play the old animation. Make each the active song and BAKE again in UNREAL BRIDGE.');
    expect(lanes.subjects).toHaveLength(3);
  });
  it('near miss: every bake up to date, or the stale stamp is of a song no longer in the set list', () => {
    expect(check(ID, ...baked([{ songId: FX_SONG_ID, stale: false, at: '14:02' }]))).toBeNull();
    expect(check(ID, ...baked([{ songId: 'song_gone', stale: 'lanes', at: '14:02' }]))).toBeNull();
    // only the stale one of two is named
    const one = finding(ID, ...baked([{ songId: FX_SONG_ID, stale: false, at: '14:02' }, { songId: 'song_b', stale: 'lanes', at: '13:40' }], { songs: { list: [fxSong(), SONG_B] } }));
    expect(one.subjects?.map((s) => s.songId)).toEqual(['song_b']);
    expect(one.detail).toContain('The lanes of Song B changed after its bake into Unreal at 13:40,');
  });
  it('counts at once, as the BAKE row says BAKE again at once', () => {
    expect(def(ID)).toMatchObject({ graceMs: 0 });
    expect(def(ID).reads).toEqual(['songs', 'integrations']);
  });
});
