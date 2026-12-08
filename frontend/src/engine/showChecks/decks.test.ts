import { describe, expect, it } from 'vitest';
import { DECKS_CHECKS } from './decks';
import { engines, factoryRoutes, fxRoute, fxSong, FX_SONG_ID, NATIVE_SENTINEL, nativeSentinels, showCtx, type DeepPartial } from './fixtures';
import { isSkip } from './util';
import type { RawFinding, ShowCtx, ShowRoute, Skip } from './types';
import { SHOW_ACTIONS, type ShowFix } from '../showCheckStore';
import { DISABLED_WHILE_PLAYING } from '../showCheckActions';
import type { NetInterface } from '../oscViewerStore';
import { PANEL_KEYS } from '@/dock/tree';
import { SETTINGS_TABS } from '@/settings/settings';
import { isGenericHelp } from '@/shell/hoverHelpContent';
import { emptyMachine } from './derive';
import { evaluateShowChecks } from '../showCheck';

/** 0.39.0 SHOW CHECK › DECKS & LIVE — DECK SYNC, the capture and what reads it, MIX, Ableton Link, ESSENTIA. */

type Over = DeepPartial<ShowCtx>;
type Snap = NonNullable<ShowCtx['decks']['snap']>;

const def = (id: string) => {
  const d = DECKS_CHECKS.find((x) => x.id === id);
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
const grace = (id: string, f: RawFinding) => { const g = def(id).graceMs ?? 0; return typeof g === 'function' ? g(f) : g; };

const snap = (over: Partial<Snap> = {}): Snap => ({ state: 'online', running: true, enabled: true, joined: true, devices: 2, decks: [{ player: 1, mix: false }, { player: 2, mix: false }], ...over });
const net = (address: string, up = true): NetInterface => ({ name: 'Ethernet', description: '', address, prefix: 24, gateway: '', up, kind: 'ethernet', linkLocal: false });
const route = (curve: string, src: string, over: Partial<ShowRoute> = {}) => fxRoute({ curve, src, ...over });
const withRoutes = (...rs: ShowRoute[]): Over => ({ routes: { all: [...factoryRoutes(), ...rs] } });
const SONG_B = fxSong({ id: 'song_b', name: 'Song B', source: 'C:\\Music\\Song B.wav' });
const TWO_SONGS: Over = { songs: { list: [fxSong(), SONG_B] } };

/** DECK SYNC on, two players on the network, a fresh snapshot */
const DS_ON: Over = { ds: { on: true }, decks: { snap: snap(), snapAgeMs: 100 } };
const NO_PLAYERS: Over = { decks: { snap: snap({ devices: 0, decks: [] }) } };
const CAPTURE_OFF: Over = { decks: { capture: { capturing: false, active: null, status: '', inputChannels: 0, source: 'system_loopback', devices: [] } } };
const CAPTURING: Over = { decks: { capture: { capturing: true, active: true, status: 'running', inputChannels: 2, source: 'system_loopback', devices: [] } } };
/** machine health's capture: the Windows system-audio tap, running, nothing lost */
const CAP0 = { ...emptyMachine().capture, running: true, sinceMs: 30_000 };
/** the capture lost audio in the last minute */
const lost = (n: Partial<typeof CAP0>): Over => ({ machine: { capture: { ...CAP0, ...n } } });
/** LTC OUT through StruKture's own audio engine, sending to an interface */
const LTC_NATIVE: Over = { S: { tcOutOn: true }, tc: { nltc: true, nativeLtc: { status: { state: 'running', device: 'LTC Interface', deviceType: 'ASIO', sampleRate: 48000, outputLatencyMs: 5, channels: 2, channel: 0, error: '', renderedFrames: 4800 } } } };
/** ESSENTIA LISTEN running at `cpu` % of real time */
const ESS_ON = (cpu: number): Over => ({ es: { listen: true }, decks: { ess: { available: true, enabled: true, hearing: true, status: '', cpu } } });

// ---- the shape every finding keeps

const TARGET_KEYS = ['panel', 'lane', 'cue', 'fromBeat', 'toBeat', 'settings', 'logFilter', 'move', 'route', 'guide', 'setList', 'setListTc', 'unrealRow'];
const TABS: string[] = SETTINGS_TABS.map(([v]) => v);

function expectFix(fix: ShowFix, where: string): void {
  expect(fix.label, where).toBe(fix.label.toUpperCase());
  expect(fix.help.length, `${where}: ${fix.help}`).toBeGreaterThanOrEqual(30);
  expect(isGenericHelp(fix.help), where).toBe(false);
  expect(!!(fix.act || fix.show), where).toBe(true);
  for (const k of Object.keys(fix.show ?? {})) expect(TARGET_KEYS, where).toContain(k);
  if (fix.show?.settings) expect(TABS, where).toContain(fix.show.settings);
  if (fix.show?.panel) expect(PANEL_KEYS, where).toContain(fix.show.panel);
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
  ['ds-ports-busy', [DS_ON, { decks: { snap: snap({ state: 'error', running: false }) } }]],
  ['ds-not-listening', [{ ds: { on: true } }]],
  ['ds-not-listening', [DS_ON, { decks: { snapAgeMs: 8000 } }]],
  ['ds-not-listening', [DS_ON, { decks: { snap: snap({ running: false }) } }]],
  ['ds-adapter-down', [DS_ON, { ds: { iface: '10.0.0.5' }, needs: { nets: [net('192.168.1.20')] } }]],
  ['ds-no-players', [DS_ON, NO_PLAYERS]],
  ['ds-no-players', [DS_ON, NO_PLAYERS, { ds: { follow: false } }, withRoutes(route('deck:f:low', 'DECK·LOW'))]],
  ['ds-no-players', [DS_ON, NO_PLAYERS, { ds: { follow: false } }]],
  ['ds-not-joined', [DS_ON, { decks: { snap: snap({ joined: false }) } }]],
  ['ds-follow-misset', [DS_ON, { ds: { mode: 'mix' } }]],
  ['ds-follow-misset', [DS_ON, { ds: { mode: 'player', player: 3 } }]],
  ['ds-follow-misset', [{ ds: { mix: true, mode: 'player', player: 3 } }]],
  ['ds-songs-unlinked', [DS_ON]],
  ['live-capture-needed', [CAPTURE_OFF, withRoutes(route('rt:energy', 'RT·energy'))]],
  ['live-capture-needed', [CAPTURE_OFF, { ds: { mix: true }, es: { listen: true } }]],
  ['live-capture-needed', [CAPTURE_OFF, { decks: { liveRunning: true, capture: { status: 'model_error' } } }]],
  ['live-capture-needed', [CAPTURE_OFF, { tc: { engines: engines({ 1: { on: true, src: 'LTC (audio in)', follow: true } }) }, decks: { capture: { source: 'dev:Interface', devices: ['dev:Other'] } } }]],
  ['mix-not-hearing', [CAPTURING, { ds: { mix: true }, decks: { mix: { listening: false, status: 'the recogniser could not start' } } }]],
  ['mix-not-hearing', [CAPTURING, { ds: { mix: true, mixChannels: 12 }, decks: { mix: { listening: true, status: '' } } }]],
  ['link-not-working', [{ lk: { on: true, mode: 'lead' }, decks: { link: { built: false, peers: 0, error: '' } } }]],
  ['link-not-working', [{ lk: { on: true }, decks: { link: { built: null, peers: 0, error: 'Ableton Link · the host does not answer (x)' } } }]],
  ['link-not-working', [{ lk: { on: true, mode: 'lead' }, decks: { link: { built: true, peers: 0, error: '' } } }]],
  ['link-not-working', [{ lk: { on: true }, decks: { link: { built: true, peers: 0, error: '' } } }]],
  ['ess-listen-down', [{ es: { listen: true }, decks: { ess: { available: false, enabled: false, hearing: false, status: '' } } }]],
  ['ess-listen-down', [{ es: { listen: true }, decks: { ess: { available: true, enabled: false, hearing: false, status: 'the host does not answer · x' } } }]],
  ['ess-songs-unanalysed', [TWO_SONGS, withRoutes(route('ess:centroid', 'ESS·CENTROID')), { decks: { essSongs: { [FX_SONG_ID]: 'ok', song_b: 'none' } } }]],
  ['ess-songs-unanalysed', [withRoutes(route('ess:centroid', 'ESS·CENTROID')), { es: { listen: true }, decks: { essSongs: { [FX_SONG_ID]: 'none' } } }]],
  ['ess-songs-unanalysed', [withRoutes(route('deckess:f:key', 'DECK·KEY')), { decks: { essSongs: { [FX_SONG_ID]: 'none' } } }]],
  ['ess-songs-unanalysed', [withRoutes(route('deckess:f:key', 'DECK·KEY')), { es: { deckFallback: false }, decks: { essSongs: { [FX_SONG_ID]: 'none' } } }]],
  // this computer [0.40.0]
  ['sys-capture-glitch', [CAPTURING, { es: { listen: true } }, lost({ gaps: 3 })]],
  ['sys-capture-glitch', [CAPTURING, { ds: { mix: true, follow: true, mode: 'mix' }, routes: { streaming: true } }, lost({ gaps: 2, overflows: 2, xruns: 2 })]],
  ['sys-audio-load', [CAPTURING, { machine: { capture: { ...CAP0, running: true, juce: true, device: 'Interface', load: 0.75 } } }]],
  ['sys-audio-load', [LTC_NATIVE, { routes: { streaming: true }, machine: { ltcOut: { load: 0.2, xruns: 3 } } }]],
  ['ess-cpu-high', [ESS_ON(85)]],
  ['ess-cpu-high', [ESS_ON(120), withRoutes(route('ess:rms', 'ESS·RMS')), { routes: { streaming: true }, machine: { essDroppedSec: 1.25 } }]],
];

describe('ds-songs-unlinked [0.59.10]', () => {
  const songs = (...list: Partial<import('./types').ShowSong>[]): Over => ({ songs: { list: list.map((s, i) => fxSong({ i, id: `s${i}`, name: `Song ${i + 1}`, ...s })) } });
  it('names the set-list songs DECK SYNC knows only by their own names — never a linked one, a filler or a song with no audio', () => {
    const f = finding('ds-songs-unlinked', DS_ON, songs({ djLinked: true }, {}, { filler: true }, { missing: true }, {}));
    expect(f.title).toBe('2 set-list songs are not linked to the DJ\'s tracks');
    expect(f.subjects!.map((s) => s.label)).toEqual(['Song 2', 'Song 5']);
    expect(f.detail).toMatch(/^DECK SYNC knows Song 2 and Song 5 only by their own name and length\. .*IMPORT REKORDBOX XML.*ARM its deck in DECK VIEWER\.$/);
    expect([f.fix!.label, f.also!.label]).toEqual(['OPEN DECK SYNC', 'OPEN DECK VIEWER']);
    expect(check('ds-songs-unlinked', DS_ON, songs({ djLinked: true }, { djLinked: true }))).toBeNull();
  });
  it('only while DECK SYNC FOLLOW reads players: not with FOLLOW off, DECK SYNC off (MIX alone) or in the browser', () => {
    expect(check('ds-songs-unlinked', DS_ON, { ds: { follow: false } })).toBe('gated');
    expect(check('ds-songs-unlinked', { ds: { mix: true } })).toBe('gated');
    expect(check('ds-songs-unlinked', DS_ON, { native: false })).toBe('gated');
  });
});

describe('DECKS & LIVE — every check', () => {
  it('a fresh show (and the browser build) uses none of it: every check is gated out', () => {
    for (const d of DECKS_CHECKS) expect([d.id, d.gate(showCtx())]).toEqual([d.id, false]);
    const everything: Over = { ds: { on: true, mix: true, iface: '10.0.0.5' }, lk: { on: true }, es: { listen: true }, decks: { snap: snap(), capture: { capturing: true } }, ...withRoutes(route('ess:centroid', 'ESS·CENTROID'), route('rt:energy', 'RT·energy')) };
    for (const d of DECKS_CHECKS) expect([d.id, d.gate(showCtx(everything, { native: false }))]).toEqual([d.id, false]);
  });

  it('every branch finds something, in the shape the panel and get_show_check need', () => {
    for (const [id, overs] of SCENES) expectShape(id, finding(id, ...overs));
    // every check has at least one scene
    expect(new Set(SCENES.map(([id]) => id))).toEqual(new Set(DECKS_CHECKS.map((d) => d.id)));
  });

  it('never echoes the host\'s own texts (DECK SYNC, Link, MIX, ESSENTIA)', () => {
    const scenes: Over[][] = [
      ...SCENES.map(([, overs]) => [nativeSentinels(), ...overs]),
      [nativeSentinels(), { lk: { on: true } }],
      [nativeSentinels(), { es: { listen: true } }],
      [nativeSentinels(), CAPTURING, { ds: { mix: true }, decks: { mix: { listening: false } } }],
    ];
    let seen = 0;
    for (const overs of scenes) {
      const c = showCtx(...overs);
      for (const d of DECKS_CHECKS) {
        if (!d.gate(c)) continue;
        const r = d.run(c);
        if (!r) continue;
        seen++;
        expect([d.id, JSON.stringify(r).includes(NATIVE_SENTINEL)]).toEqual([d.id, false]);
      }
    }
    expect(seen).toBeGreaterThan(SCENES.length);
    // the sentinel reached the checks that read those fields
    expect(finding('link-not-working', nativeSentinels(), { lk: { on: true } }).reason).toBe('host');
    expect(finding('ess-listen-down', nativeSentinels(), { es: { listen: true } }).reason).toBe('start');
  });
});

describe('ds-ports-busy', () => {
  it('gated: DECK SYNC off, or the browser', () => {
    expect(check('ds-ports-busy', { decks: { snap: snap({ state: 'error' }) } })).toBe('gated');
    expect(check('ds-ports-busy', DS_ON, { native: false })).toBe('gated');
  });
  it('the host could not bind the ports → problem, RETRY DECK SYNC (waits for a stop) then DECK SYNC', () => {
    const f = finding('ds-ports-busy', DS_ON, { decks: { snap: snap({ state: 'error', running: false }) } });
    expect(f.sev).toBe('problem');
    expect(f.fix).toMatchObject({ label: 'RETRY DECK SYNC', act: 'decksync-retry', show: { panel: 'decksync' }, disabledWhilePlaying: 'Stop the transport first — it re-opens the DJ network.' });
    expect(f.detail).toContain('Another program on this computer holds DECK SYNC\'s network ports');
  });
  it('near miss: online, or no snapshot yet', () => {
    expect(check('ds-ports-busy', DS_ON)).toBeNull();
    expect(check('ds-ports-busy', { ds: { on: true } })).toBeNull();
  });
  it('settles 3 s, live', () => {
    expect(def('ds-ports-busy')).toMatchObject({ graceMs: 3000, live: true });
  });
});

describe('ds-not-listening', () => {
  it('gated: DECK SYNC off', () => {
    expect(check('ds-not-listening')).toBe('gated');
    expect(check('ds-not-listening', { native: false, ds: { on: true } })).toBe('gated');
  });
  it('no snapshot yet, a stale one, or a service that is not running → problem with RETRY DECK SYNC', () => {
    const never = finding('ds-not-listening', { ds: { on: true } });
    expect(never.detail).toContain('no update from its network service yet');
    expect(never.fix).toMatchObject({ act: 'decksync-retry', label: 'RETRY DECK SYNC' });
    expect(never.fix?.show).toBeUndefined();
    expect(finding('ds-not-listening', DS_ON, { decks: { snapAgeMs: 8400 } }).detail).toContain('for 8 s');
    const stopped = finding('ds-not-listening', DS_ON, { decks: { snap: snap({ enabled: false }) } });
    expect([stopped.sev, stopped.reason]).toEqual(['problem', 'stopped']);
    expect(stopped.detail).toContain('network service is not running');
  });
  it('near miss: running and enabled within 5 s', () => {
    expect(check('ds-not-listening', DS_ON)).toBeNull();
    expect(check('ds-not-listening', DS_ON, { decks: { snapAgeMs: 5000 } })).toBeNull();
  });
  it('quiet while the ports are busy; settles 10 s, live', () => {
    expect(def('ds-not-listening')).toMatchObject({ suppressedBy: ['ds-ports-busy'], graceMs: 10000, live: true });
  });
});

describe('ds-adapter-down', () => {
  const FIXED: Over = { ds: { iface: '10.0.0.5' } };
  it('gated: DECK SYNC off, or AUTO adapter; it asks for the adapters', () => {
    expect(check('ds-adapter-down', FIXED)).toBe('gated');
    expect(check('ds-adapter-down', DS_ON)).toBe('gated');
    expect(def('ds-adapter-down').needs).toEqual(['nets']);
  });
  it('gated: JOIN off — listening only, DECK SYNC hears every adapter and never uses the chosen one', () => {
    // ProDjLinkService binds its ports to every adapter; the chosen one is only where it joins from
    expect(check('ds-adapter-down', DS_ON, FIXED, { ds: { join: false }, needs: { nets: [net('192.168.1.20')] } })).toBe('gated');
  });
  it('no connected adapter has the address → problem, ADAPTER AUTO (waits for a stop) then DECK SYNC', () => {
    const f = finding('ds-adapter-down', DS_ON, FIXED, { needs: { nets: [net('192.168.1.20'), net('10.0.0.5', false)] } });
    expect(f.sev).toBe('problem');
    expect(f.detail).toBe('DECK SYNC joins the players through 10.0.0.5, which no connected adapter has now, so it cannot join them: no track names or beat grids, and songs are matched by length alone. The players\' network is unplugged or on another adapter — plug it in, or let DECK SYNC pick the adapter.');
    expect(f.fix).toMatchObject({ label: 'ADAPTER AUTO', act: 'decksync-adapter-auto', show: { panel: 'decksync' }, disabledWhilePlaying: 'Stop the transport first — it re-opens the DJ network.' });
  });
  it('near miss: the adapter is up, or the host listed none', () => {
    expect(check('ds-adapter-down', DS_ON, FIXED, { needs: { nets: [net('10.0.0.5')] } })).toBeNull();
    expect(check('ds-adapter-down', DS_ON, FIXED, { needs: { nets: [] } })).toBeNull();
  });
  it('the adapters not read → NOT CHECKED, never a pass', () => {
    expect(check('ds-adapter-down', DS_ON, FIXED, { needs: { nets: null } })).toEqual({ skip: 'the host did not answer in time — CHECK NOW again' });
  });
  it('settles 15 s', () => { expect(def('ds-adapter-down').graceMs).toBe(15000); });
});

describe('ds-no-players', () => {
  it('gated: DECK SYNC off, no snapshot, or the ports failed', () => {
    expect(check('ds-no-players', NO_PLAYERS)).toBe('gated');
    expect(check('ds-no-players', { ds: { on: true } })).toBe('gated');
    expect(check('ds-no-players', DS_ON, { decks: { snap: snap({ state: 'error', devices: 0, decks: [] }) } })).toBe('gated');
  });
  it('FOLLOW on ON AIR without MIX → problem: FOLLOW cannot start the show', () => {
    const f = finding('ds-no-players', DS_ON, NO_PLAYERS);
    expect([f.sev, f.reason]).toEqual(['problem', 'follow']);
    expect(f.detail).toBe('No player or mixer is heard on the network, so FOLLOW cannot start the show from the decks. Power the players and cable this computer to their switch (or the mixer\'s LINK port).');
    expect(f.fix).toMatchObject({ label: 'OPEN DECK SYNC', show: { panel: 'decksync' } });
    const both = finding('ds-no-players', DS_ON, NO_PLAYERS, withRoutes(route('deckess:f:key', 'DECK·KEY')));
    expect(both.detail).toContain('so FOLLOW cannot start the show from the decks and the DECK· routes send 0.');
  });
  it('severity: DECK· routes without FOLLOW → warning; nothing reading the decks → info; MIX covers FOLLOW', () => {
    const routes = finding('ds-no-players', DS_ON, NO_PLAYERS, { ds: { follow: false } }, withRoutes(route('deck:f:low', 'DECK·LOW')));
    expect(routes.sev).toBe('warning');
    expect(routes.detail).toContain(', so the DECK· routes send 0.');
    expect(finding('ds-no-players', DS_ON, NO_PLAYERS, { ds: { follow: false } }).sev).toBe('info');
    expect(finding('ds-no-players', DS_ON, NO_PLAYERS, { ds: { mix: true } }).sev).toBe('info');
    expect(finding('ds-no-players', DS_ON, NO_PLAYERS, { ds: { mode: 'mix', mix: true } }).sev).toBe('info');
    // a DECK· route that is off does not count
    expect(finding('ds-no-players', DS_ON, NO_PLAYERS, { ds: { follow: false } }, withRoutes(route('deck:f:low', 'DECK·LOW', { on: false }))).sev).toBe('info');
  });
  it('FOLLOW on a player: what MIX hears never stands in for a player, so no players is a problem with MIX on too', () => {
    const f = finding('ds-no-players', DS_ON, NO_PLAYERS, { ds: { mix: true, mode: 'player', player: 2 } });
    expect([f.sev, f.reason]).toEqual(['problem', 'follow']);
    expect(f.detail).toBe('No player or mixer is heard on the network, so FOLLOW cannot start the show from the decks. FOLLOW is set to player 2: what LISTEN TO THE MIX hears stands in only for ON AIR and MASTER. Power the players and cable this computer to their switch (or the mixer\'s LINK port).');
  });
  it('the DECK· routes MIX feeds still send: the followed deck under ON AIR, MASTER or MIX, and MIX\'s own decks', () => {
    const noFollow: Over = { ds: { follow: false, mix: true } };
    for (const mode of ['onair', 'master', 'mix'] as const) {
      expect([mode, finding('ds-no-players', DS_ON, NO_PLAYERS, noFollow, { ds: { mode } }, withRoutes(route('deck:f:low', 'DECK·LOW'))).sev]).toEqual([mode, 'info']);
    }
    expect(finding('ds-no-players', DS_ON, NO_PLAYERS, noFollow, withRoutes(route('deck:21:low', 'MIX·LOW'), route('deckess:22:key', 'MIX 2·KEY'))).sev).toBe('info');
    // a player's own source, or the followed deck under PLAYER: nothing without players
    const own = finding('ds-no-players', DS_ON, NO_PLAYERS, noFollow, withRoutes(route('deck:2:low', 'DECK 2·LOW')));
    expect([own.sev, own.reason]).toEqual(['warning', 'routes']);
    expect(finding('ds-no-players', DS_ON, NO_PLAYERS, noFollow, { ds: { mode: 'player' } }, withRoutes(route('deck:f:low', 'DECK·LOW'))).sev).toBe('warning');
    // FOLLOW on ON AIR with MIX: FOLLOW and the followed deck's routes both run on what MIX hears
    expect(finding('ds-no-players', DS_ON, NO_PLAYERS, { ds: { mix: true } }, withRoutes(route('deck:f:low', 'DECK·LOW'))).sev).toBe('info');
  });
  it('MIX\'s own decks need LISTEN TO THE MIX: with it off the MIX· routes send 0 too — a warning, not a pass', () => {
    const mixRoutes = withRoutes(route('deck:21:low', 'MIX·LOW'), route('deckess:22:key', 'MIX 2·KEY'));
    const f = finding('ds-no-players', DS_ON, NO_PLAYERS, { ds: { follow: false, mix: false } }, mixRoutes);
    expect([f.sev, f.reason]).toEqual(['warning', 'routes']);
    expect(f.detail).toBe('No player or mixer is heard on the network, so the DECK· routes send 0. The MIX· routes read what LISTEN TO THE MIX hears, and it is off. Power the players and cable this computer to their switch (or the mixer\'s LINK port).');
    // with MIX on they read what it hears: no player needed
    expect(finding('ds-no-players', DS_ON, NO_PLAYERS, { ds: { follow: false, mix: true } }, mixRoutes).sev).toBe('info');
    // a player's own route says nothing of MIX
    expect(finding('ds-no-players', DS_ON, NO_PLAYERS, { ds: { follow: false } }, withRoutes(route('deck:2:low', 'DECK 2·LOW'))).detail).not.toContain('LISTEN TO THE MIX');
  });
  it('near miss: a device on the network, or a player deck; MIX\'s own decks are not players', () => {
    expect(check('ds-no-players', DS_ON, { decks: { snap: snap({ devices: 1, decks: [] }) } })).toBeNull();
    expect(check('ds-no-players', DS_ON, { decks: { snap: snap({ devices: 0, decks: [{ player: 2, mix: false }] }) } })).toBeNull();
    expect(finding('ds-no-players', DS_ON, { decks: { snap: snap({ devices: 0, decks: [{ player: 21, mix: true }] }) } }).sev).toBe('problem');
  });
  it('settles 15 s, holds 12 s (a player drops 10 s after its last packet), quiet behind the three above, live', () => {
    expect(def('ds-no-players')).toMatchObject({ graceMs: 15000, holdMs: 12000, live: true, suppressedBy: ['ds-ports-busy', 'ds-not-listening', 'ds-adapter-down'] });
  });
});

describe('ds-not-joined', () => {
  it('gated: JOIN off, or nobody heard', () => {
    expect(check('ds-not-joined', DS_ON, { ds: { join: false }, decks: { snap: snap({ joined: false }) } })).toBe('gated');
    expect(check('ds-not-joined', DS_ON, { decks: { snap: snap({ joined: false, devices: 0 }) } })).toBe('gated');
    expect(check('ds-not-joined', { decks: { snap: snap({ joined: false }) } })).toBe('gated');
  });
  it('players heard, not joined → warning pointing at NETWORK', () => {
    const f = finding('ds-not-joined', DS_ON, { decks: { snap: snap({ joined: false }) } });
    expect(f.sev).toBe('warning');
    expect(f.detail).toContain('set PLAYER № to AUTO or a free number');
    expect(f.fix?.show).toEqual({ panel: 'decksync' });
  });
  it('near miss: joined', () => { expect(check('ds-not-joined', DS_ON)).toBeNull(); });
  it('settles 15 s, quiet behind the three above, live', () => {
    expect(def('ds-not-joined')).toMatchObject({ graceMs: 15000, live: true, suppressedBy: ['ds-ports-busy', 'ds-not-listening', 'ds-adapter-down'] });
  });
});

describe('ds-follow-misset', () => {
  it('gated: FOLLOW off, or neither DECK SYNC nor MIX on', () => {
    expect(check('ds-follow-misset', DS_ON, { ds: { follow: false, mode: 'mix' } })).toBe('gated');
    expect(check('ds-follow-misset', { ds: { mode: 'mix' } })).toBe('gated');
    expect(check('ds-follow-misset', DS_ON, { native: false, ds: { mode: 'mix' } })).toBe('gated');
  });
  it('(a) FOLLOW MIX without LISTEN TO THE MIX → problem at once', () => {
    const f = finding('ds-follow-misset', DS_ON, { ds: { mode: 'mix' } });
    expect([f.sev, f.reason]).toEqual(['problem', 'mix']);
    expect(f.detail).toContain('LISTEN TO THE MIX is off');
    expect(grace('ds-follow-misset', f)).toBe(0);
  });
  it('(b) FOLLOW a player that is not on the network → warning after 20 s', () => {
    const f = finding('ds-follow-misset', DS_ON, { ds: { mode: 'player', player: 3 } });
    expect([f.sev, f.reason]).toEqual(['warning', 'player']);
    expect(f.detail).toContain('FOLLOW is set to player 3, which is not on the network — DECK SYNC sees players 1 and 2');
    expect(grace('ds-follow-misset', f)).toBe(20000);
    expect(finding('ds-follow-misset', DS_ON, { ds: { mode: 'player', player: 3 }, decks: { snap: snap({ decks: [{ player: 2, mix: false }, { player: 21, mix: true }] }) } }).detail).toContain('sees player 2 —');
  });
  it('(c) FOLLOW on a player with MIX alone (DECK SYNC off) → problem at once: no player is read, and MIX never stands in for one', () => {
    const f = finding('ds-follow-misset', { ds: { mix: true, mode: 'player', player: 3 }, decks: { snap: snap() } });
    expect([f.sev, f.reason]).toEqual(['problem', 'player-mix']);
    expect(f.detail).toBe('FOLLOW is set to player 3, but DECK SYNC is off, so no player is read — and what LISTEN TO THE MIX hears stands in only for ON AIR and MASTER, never for a player. Set FOLLOW to MIX, ON AIR or MASTER, or switch DECK SYNC on.');
    expect(grace('ds-follow-misset', f)).toBe(0);
  });
  it('near miss: the player is there, no player at all (ds-no-players says it), MIX on, ON AIR, or MIX only on ON AIR', () => {
    expect(check('ds-follow-misset', DS_ON, { ds: { mode: 'player', player: 2 } })).toBeNull();
    expect(check('ds-follow-misset', DS_ON, NO_PLAYERS, { ds: { mode: 'player', player: 3 } })).toBeNull();
    expect(check('ds-follow-misset', DS_ON, { ds: { mode: 'mix', mix: true } })).toBeNull();
    expect(check('ds-follow-misset', DS_ON)).toBeNull();
    expect(check('ds-follow-misset', { ds: { mix: true }, decks: { snap: snap() } })).toBeNull();
  });
  it('live', () => { expect(def('ds-follow-misset').live).toBe(true); });
});

describe('live-capture-needed', () => {
  it('gated: nothing reads the capture — the realtime lanes to a destination (S.natOsc) alone do not', () => {
    expect(check('live-capture-needed', CAPTURE_OFF)).toBe('gated');
    expect(check('live-capture-needed', CAPTURE_OFF, { S: { natOsc: true } })).toBe('gated');
    expect(check('live-capture-needed', CAPTURE_OFF, { native: false, ds: { mix: true } })).toBe('gated');
    // a build without Essentia: LISTEN reads nothing (ess-listen-down says so)
    expect(check('live-capture-needed', CAPTURE_OFF, { es: { listen: true }, decks: { ess: { available: false } } })).toBe('gated');
    // an LTC engine that is off
    expect(check('live-capture-needed', CAPTURE_OFF, { tc: { engines: engines({ 1: { on: false, src: 'LTC (audio in)' } }) } })).toBe('gated');
  });
  it('RT· routes only → warning: START CAPTURE, the routes fall back to the songs', () => {
    const f = finding('live-capture-needed', CAPTURE_OFF, withRoutes(route('rt:energy', 'RT·energy')));
    expect([f.sev, f.reason]).toEqual(['warning', 'off']);
    expect(f.title).toBe('The audio capture is off — RT· routes need it');
    expect(f.detail).toBe('RT· routes read the live input, but the capture is not running. Until it runs, RT· routes read each song\'s analysis.');
    expect(f.fix).toEqual({ label: 'START CAPTURE', help: 'Start the audio capture on the Settings › AUDIO input — the same as ● CAPTURE in REALTIME.', act: 'capture-start' });
    expect(f.subjects?.map((s) => [s.id, s.fix?.show])).toEqual([['uses:rt', { panel: 'routing' }]]);
  });
  it('severity: MIX as the deck source, LIVE ANALYSIS, or an LTC engine that chases → problem', () => {
    const mix = finding('live-capture-needed', CAPTURE_OFF, { ds: { mix: true } });
    expect(mix.sev).toBe('problem');
    expect(mix.title).toBe('The audio capture is off — DECK SYNC › MIX needs it');
    expect(mix.detail).toContain('MIX asks for the capture once and never again.');
    expect(finding('live-capture-needed', CAPTURE_OFF, { ds: { mix: true, follow: true, on: true, mode: 'mix' } }).sev).toBe('problem');
    expect(finding('live-capture-needed', CAPTURE_OFF, { decks: { liveRunning: true } }).sev).toBe('problem');
    expect(finding('live-capture-needed', CAPTURE_OFF, { tc: { engines: engines({ 1: { on: true, src: 'LTC (audio in)', follow: true } }) } }).sev).toBe('problem');
    expect(finding('live-capture-needed', CAPTURE_OFF, { S: { tcAutoPlay: true }, tc: { engines: engines({ 2: { on: true, src: 'LTC' } }) } }).sev).toBe('problem');
    // MIX with DECK SYNC on and FOLLOW on ON AIR: the players lead; an LTC engine that only reads; ESSENTIA LISTEN
    expect(finding('live-capture-needed', CAPTURE_OFF, { ds: { mix: true, on: true } }).sev).toBe('warning');
    // FOLLOW on a player never follows what MIX hears (ds-follow-misset says FOLLOW is dead): MIX drives nothing then
    expect(finding('live-capture-needed', CAPTURE_OFF, { ds: { mix: true, mode: 'player' } }).sev).toBe('warning');
    expect(finding('live-capture-needed', CAPTURE_OFF, { ds: { mix: true, follow: false } }).sev).toBe('warning');
    expect(finding('live-capture-needed', CAPTURE_OFF, { tc: { engines: engines({ 1: { on: true, src: 'LTC (audio in)' } }) } }).sev).toBe('warning');
    const ess = finding('live-capture-needed', CAPTURE_OFF, { es: { listen: true } });
    expect(ess.sev).toBe('warning');
    expect(ess.detail).toContain('ESSENTIA asks for the capture once and never again. Until it runs, ESS· routes read each song\'s analysis.');
  });
  it('several readers: named in the title and as subjects, each opening its panel', () => {
    const f = finding('live-capture-needed', CAPTURE_OFF, { ds: { mix: true }, es: { listen: true }, decks: { liveRunning: true } });
    expect(f.title).toBe('The audio capture is off — DECK SYNC › MIX, ESSENTIA LISTEN and LIVE ANALYSIS need it');
    expect(f.detail).toContain('MIX and ESSENTIA ask for the capture once and never again.');
    expect(f.detail).not.toContain('Until it runs');
    expect(f.subjects?.map((s) => [s.id, s.fix?.label, s.fix?.show?.panel])).toEqual([['uses:mix', 'OPEN DECK SYNC', 'decksync'], ['uses:essentia', 'OPEN ESSENTIA', 'essentia'], ['uses:live', 'OPEN LIVE ANALYSIS', 'live']]);
  });
  it('why: the model failed → Settings › MODELS & PROJECT; the input is gone → Settings › AUDIO; otherwise off', () => {
    const model = finding('live-capture-needed', CAPTURE_OFF, { ds: { mix: true }, decks: { capture: { status: 'model_error' } } });
    expect(model.reason).toBe('model');
    expect(model.detail).toContain('will not start: its analysis model failed to load');
    expect(model.fix).toMatchObject({ label: 'OPEN SETTINGS › MODELS & PROJECT', show: { settings: 'models' } });
    expect(model.fix?.act).toBeUndefined();
    const input = finding('live-capture-needed', CAPTURE_OFF, { ds: { mix: true }, decks: { capture: { source: 'dev:Interface', devices: ['dev:Other'] } } });
    expect(input.reason).toBe('input');
    expect(input.fix).toMatchObject({ label: 'OPEN SETTINGS › AUDIO', show: { settings: 'audio' } });
    // the device list not listed yet: never asked for here, so the input is not judged
    expect(finding('live-capture-needed', CAPTURE_OFF, { ds: { mix: true }, decks: { capture: { source: 'dev:Interface', devices: [] } } }).reason).toBe('off');
    expect(check('live-capture-needed', CAPTURING, { ds: { mix: true }, decks: { capture: { active: false } } })).not.toBeNull();
  });
  it('near miss: the capture runs (or has not reported yet)', () => {
    expect(check('live-capture-needed', CAPTURING, { ds: { mix: true } })).toBeNull();
    expect(check('live-capture-needed', CAPTURING, { ds: { mix: true }, decks: { capture: { active: null } } })).toBeNull();
  });
  it('settles 15 s (LTC arms the capture on its own), live', () => {
    expect(def('live-capture-needed')).toMatchObject({ graceMs: 15000, live: true });
  });
});

describe('mix-not-hearing', () => {
  const MIX: Over[] = [CAPTURING, { ds: { mix: true } }];
  it('gated: MIX off, or the capture off (live-capture-needed says it)', () => {
    expect(check('mix-not-hearing', CAPTURING, { decks: { mix: { listening: false, status: 'the recogniser could not start' } } })).toBe('gated');
    expect(check('mix-not-hearing', CAPTURE_OFF, { ds: { mix: true } })).toBe('gated');
  });
  it('(a) the recogniser did not start, or the host does not answer → problem', () => {
    const f = finding('mix-not-hearing', ...MIX, { decks: { mix: { listening: false, status: 'the recogniser could not start' } } });
    expect([f.sev, f.reason]).toEqual(['problem', 'recogniser']);
    expect(f.fix).toMatchObject({ label: 'OPEN DECK SYNC', show: { panel: 'decksync' } });
    expect(finding('mix-not-hearing', ...MIX, { decks: { mix: { listening: false, status: 'the host does not answer · timeout' } } }).detail).not.toContain('timeout');
  });
  it('(b) INPUTS the capture does not have → problem, naming them', () => {
    const f = finding('mix-not-hearing', ...MIX, { ds: { mixChannels: 12 }, decks: { mix: { listening: true } } });
    expect(f.reason).toBe('inputs');
    expect(f.detail).toContain('MIX listens to inputs 3+4, which the capture does not have (it opened 2 inputs)');
    expect(finding('mix-not-hearing', ...MIX, { ds: { mixChannels: 4 }, decks: { capture: { inputChannels: 1 }, mix: { listening: true } } }).detail).toContain('MIX listens to input 3, which the capture does not have (it opened 1 input)');
  });
  it('near miss: waiting for the capture, listening, ALL inputs, inputs it has, or the channel count not known', () => {
    expect(check('mix-not-hearing', ...MIX, { decks: { mix: { listening: false, status: 'waiting for the capture' } } })).toBeNull();
    expect(check('mix-not-hearing', ...MIX, { decks: { mix: { listening: true, status: '' } } })).toBeNull();
    expect(check('mix-not-hearing', ...MIX, { ds: { mixChannels: 0 } })).toBeNull();
    expect(check('mix-not-hearing', ...MIX, { ds: { mixChannels: 6 } })).toBeNull();
    expect(check('mix-not-hearing', ...MIX, { ds: { mixChannels: 12 }, decks: { capture: { inputChannels: 0 } } })).toBeNull();
    expect(check('mix-not-hearing', ...MIX, { ds: { mixChannels: 0x8000 }, decks: { capture: { inputChannels: 32 } } })).toBeNull();
  });
  it('settles 15 s, live', () => { expect(def('mix-not-hearing')).toMatchObject({ graceMs: 15000, live: true }); });
});

describe('link-not-working', () => {
  const link = (l: Partial<ShowCtx['decks']['link']>): Over => ({ decks: { link: { built: true, peers: 0, error: '', ...l } } });
  it('gated: Link off', () => {
    expect(check('link-not-working', link({ built: false }))).toBe('gated');
    expect(check('link-not-working', { native: false, lk: { on: true } }, link({ built: false }))).toBe('gated');
  });
  it('(a) not in this build: problem in LEAD, warning in FOLLOW, settles 5 s', () => {
    const lead = finding('link-not-working', { lk: { on: true, mode: 'lead' } }, link({ built: false }));
    expect([lead.sev, lead.title]).toEqual(['problem', 'Ableton Link LEAD: not in this build']);
    expect(lead.detail).toBe('This build of StruKture has no Ableton Link — other apps lose StruKture\'s clock.');
    expect(grace('link-not-working', lead)).toBe(5000);
    const follow = finding('link-not-working', { lk: { on: true } }, link({ built: false }));
    expect([follow.sev, follow.title, follow.detail]).toEqual(['warning', 'Ableton Link FOLLOW: not in this build', 'This build of StruKture has no Ableton Link.']);
  });
  it('(b) the host does not answer: problem in LEAD, warning in FOLLOW — its message is not shown', () => {
    const lead = finding('link-not-working', { lk: { on: true, mode: 'lead' } }, link({ built: null, error: 'Ableton Link · the host does not answer (bridge gone)' }));
    expect([lead.sev, lead.reason, lead.title]).toEqual(['problem', 'host', 'Ableton Link LEAD: the host does not answer']);
    expect(lead.detail).not.toContain('bridge gone');
    expect(grace('link-not-working', lead)).toBe(5000);
    expect(finding('link-not-working', { lk: { on: true } }, link({ error: 'x' })).sev).toBe('warning');
  });
  it('(c) alone in the session: LEAD warning; FOLLOW warning with MIX (it takes its tempo from Link), else a note; settles 20 s', () => {
    const lead = finding('link-not-working', { lk: { on: true, mode: 'lead' } }, link({}));
    expect([lead.sev, lead.title]).toEqual(['warning', 'Ableton Link LEAD: no other app in the session']);
    expect(grace('link-not-working', lead)).toBe(20000);
    const mix = finding('link-not-working', { lk: { on: true }, ds: { mix: true } }, link({}));
    expect(mix.sev).toBe('warning');
    expect(mix.detail).toContain('so MIX has no tempo to take');
    const alone = finding('link-not-working', { lk: { on: true } }, link({}));
    expect(alone.sev).toBe('info');
    expect(alone.detail).not.toContain('MIX');
  });
  it('near miss: a peer in the session, or no state yet', () => {
    expect(check('link-not-working', { lk: { on: true } }, link({ peers: 1 }))).toBeNull();
    expect(check('link-not-working', { lk: { on: true } }, link({ built: null }))).toBeNull();
  });
  it('live', () => { expect(def('link-not-working').live).toBe(true); });
});

describe('ess-listen-down', () => {
  const ess = (e: Partial<ShowCtx['decks']['ess']>): Over => ({ es: { listen: true }, decks: { ess: { available: true, enabled: false, hearing: false, status: '', ...e } } });
  it('gated: LISTEN off', () => {
    expect(check('ess-listen-down', { decks: { ess: { available: false } } })).toBe('gated');
    expect(check('ess-listen-down', ess({ available: false }), { native: false })).toBe('gated');
  });
  it('(a) no Essentia in this build → LISTEN OFF; a problem when ESS· routes read it', () => {
    const f = finding('ess-listen-down', ess({ available: false }));
    expect([f.sev, f.reason]).toEqual(['warning', 'build']);
    expect(f.fix).toMatchObject({ label: 'LISTEN OFF', act: 'ess-listen-off' });
    expect(finding('ess-listen-down', ess({ available: false }), withRoutes(route('ess:centroid', 'ESS·CENTROID'))).sev).toBe('problem');
    // DECK ESS· routes read the songs' analyses, not LISTEN
    expect(finding('ess-listen-down', ess({ available: false }), withRoutes(route('deckess:f:key', 'DECK·KEY'))).sev).toBe('warning');
  });
  it('(b) LISTEN did not start → OPEN ESSENTIA', () => {
    const f = finding('ess-listen-down', ess({ status: 'the host does not answer · gone' }), withRoutes(route('ess:centroid', 'ESS·CENTROID')));
    expect([f.sev, f.reason]).toEqual(['problem', 'start']);
    expect(f.fix).toMatchObject({ label: 'OPEN ESSENTIA', show: { panel: 'essentia' } });
    expect(f.detail).not.toContain('gone');
  });
  it('the normal states give nothing: the capture off, no audio yet, running, not reported yet', () => {
    expect(check('ess-listen-down', ess({ status: 'the capture is off — start it in REALTIME (or wait: LISTEN starts it)' }))).toBeNull();
    expect(check('ess-listen-down', ess({ status: 'no audio from the capture yet — it arrives once something plays (system audio sends nothing while silent)' }))).toBeNull();
    expect(check('ess-listen-down', ess({ enabled: true, status: 'no audio from the capture yet' }))).toBeNull();
    expect(check('ess-listen-down', ess({ enabled: true, hearing: true }))).toBeNull();
    expect(check('ess-listen-down', ess({ available: null }))).toBeNull();
  });
  it('settles 10 s, live', () => { expect(def('ess-listen-down')).toMatchObject({ graceMs: 10000, live: true }); });
});

describe('ess-songs-unanalysed', () => {
  const ESS_ROUTE = route('ess:centroid', 'ESS·CENTROID');
  const DECK_ROUTE = route('deckess:f:key', 'DECK·KEY');
  it('gated: no ESS· / DECK ESS· route, or the browser', () => {
    expect(check('ess-songs-unanalysed', { decks: { essSongs: { [FX_SONG_ID]: 'none' } } })).toBe('gated');
    expect(check('ess-songs-unanalysed', withRoutes(ESS_ROUTE), { native: false })).toBe('gated');
    expect(check('ess-songs-unanalysed', withRoutes(route('ess:centroid', 'ESS·CENTROID', { on: false })))).toBe('gated');
    expect(def('ess-songs-unanalysed').needs).toEqual(['essSongs']);
  });
  it('ESS· routes over a song ESSENTIA has no analysis of → warning, the songs as subjects, ANALYZE ALL (waits for a stop)', () => {
    const f = finding('ess-songs-unanalysed', TWO_SONGS, withRoutes(ESS_ROUTE), { decks: { essSongs: { [FX_SONG_ID]: 'none', song_b: 'none' } } });
    expect([f.sev, f.title]).toEqual(['warning', 'ESS· routes play 2 songs ESSENTIA has not analysed']);
    expect(f.detail).toBe('During Song One and Song B those routes send 0: ESSENTIA has no analysis of them (or it was made from different audio). Run ANALYZE ALL before doors.');
    expect(f.subjects?.map((s) => [s.id, s.songId, s.fix?.show])).toEqual([[`song:${FX_SONG_ID}`, FX_SONG_ID, { setList: FX_SONG_ID }], ['song:song_b', 'song_b', { setList: 'song_b' }]]);
    expect(f.fix).toMatchObject({ label: 'ANALYZE ALL', act: 'ess-analyze-all', show: { panel: 'essentia' }, disabledWhilePlaying: 'Stop the transport first — it is a heavy job.' });
    // LISTEN on in a build without Essentia: the routes read the songs (ess-listen-down says LISTEN cannot run)
    expect(finding('ess-songs-unanalysed', withRoutes(ESS_ROUTE), { es: { listen: true }, decks: { ess: { available: false }, essSongs: { [FX_SONG_ID]: 'none' } } })).toMatchObject({ sev: 'warning', reason: 'ess' });
  });
  it('ESS· routes with LISTEN on follow the live input: a note, the same whether LISTEN hears the capture this moment or not', () => {
    // `hearing` is false in every silence (before doors, between songs): the finding must not come and go with it
    const seen = [false, true].map((hearing) => finding('ess-songs-unanalysed', TWO_SONGS, withRoutes(ESS_ROUTE), { es: { listen: true }, decks: { ess: { available: true, enabled: true, hearing, status: '' }, essSongs: { [FX_SONG_ID]: 'none', song_b: 'ok' } } }));
    for (const f of seen) {
      expect([f.sev, f.reason, f.title]).toEqual(['info', 'ess-listen', 'ESS· routes have no song analysis to fall back on for 1 song']);
      expect(f.detail).toBe('ESS· routes follow ESSENTIA LISTEN live. Whenever it hears nothing (the capture off or silent) they read the playing song\'s analysis instead, and ESSENTIA has none of Song One (or one made from different audio), so they send 0 then. ANALYZE ALL gives it one.');
      expect(f.subjects?.map((s) => s.id)).toEqual([`song:${FX_SONG_ID}`]);
    }
    expect(seen[0]).toEqual(seen[1]);
    // LISTEN's state not reported yet: it is meant to run, so the same note
    expect(finding('ess-songs-unanalysed', withRoutes(ESS_ROUTE), { es: { listen: true }, decks: { ess: { available: null }, essSongs: { [FX_SONG_ID]: 'none' } } }).sev).toBe('info');
    // DECK ESS· without PLAYER FALLBACK still counts beside it, and leads
    const deck = finding('ess-songs-unanalysed', withRoutes(ESS_ROUTE, DECK_ROUTE), { es: { listen: true, deckFallback: false }, decks: { essSongs: { [FX_SONG_ID]: 'none' } } });
    expect([deck.sev, deck.reason]).toEqual(['warning', 'deck']);
  });
  it('DECK ESS· only: a note with PLAYER FALLBACK, a warning without', () => {
    const fb = finding('ess-songs-unanalysed', withRoutes(DECK_ROUTE), { decks: { essSongs: { [FX_SONG_ID]: 'none' } } });
    expect([fb.sev, fb.title]).toEqual(['info', 'DECK ESS· routes play 1 song ESSENTIA has not analysed']);
    expect(fb.detail).toContain('PLAYER FALLBACK');
    const off = finding('ess-songs-unanalysed', withRoutes(DECK_ROUTE), { es: { deckFallback: false }, decks: { essSongs: { [FX_SONG_ID]: 'none' } } });
    expect(off.sev).toBe('warning');
    expect(off.detail).toContain('When a deck plays Song One, its DECK ESS· routes send 0');
    // an ESS· route on the other song only: the unanalysed one is reached by DECK ESS· alone
    const pinned = route('ess:centroid', 'ESS·CENTROID', { songId: FX_SONG_ID });
    expect(finding('ess-songs-unanalysed', TWO_SONGS, withRoutes(pinned, DECK_ROUTE), { decks: { essSongs: { [FX_SONG_ID]: 'ok', song_b: 'none' } } }).sev).toBe('info');
    expect(finding('ess-songs-unanalysed', TWO_SONGS, withRoutes(pinned, DECK_ROUTE), { decks: { essSongs: { [FX_SONG_ID]: 'none', song_b: 'none' } } }).sev).toBe('warning');
  });
  it('the scope: a pinned route reads its own song; songs with NO AUDIO are left to song-no-audio', () => {
    const pinned = route('ess:centroid', 'ESS·CENTROID', { songId: 'song_b' });
    expect(check('ess-songs-unanalysed', TWO_SONGS, withRoutes(pinned), { decks: { essSongs: { [FX_SONG_ID]: 'none', song_b: 'ok' } } })).toBeNull();
    expect(check('ess-songs-unanalysed', { songs: { list: [fxSong(), { ...SONG_B, missing: true }] } }, withRoutes(ESS_ROUTE), { decks: { essSongs: { [FX_SONG_ID]: 'ok', song_b: 'none' } } })).toBeNull();
  });
  it('analyses not read yet → NOT CHECKED (press CHECK NOW); all analysed → nothing', () => {
    expect(check('ess-songs-unanalysed', TWO_SONGS, withRoutes(ESS_ROUTE), { decks: { essSongs: { [FX_SONG_ID]: 'ok', song_b: 'unknown' } } })).toEqual({ skip: 'ESSENTIA analyses of 1 song are not read yet — press CHECK NOW' });
    expect(check('ess-songs-unanalysed', TWO_SONGS, withRoutes(ESS_ROUTE))).toEqual({ skip: 'ESSENTIA analyses of 2 songs are not read yet — press CHECK NOW' });
    expect(check('ess-songs-unanalysed', TWO_SONGS, withRoutes(ESS_ROUTE), { decks: { essSongs: { [FX_SONG_ID]: 'ok', song_b: 'ok' } } })).toBeNull();
    // one known to be missing counts, even while another is not read yet
    expect(finding('ess-songs-unanalysed', TWO_SONGS, withRoutes(ESS_ROUTE), { decks: { essSongs: { [FX_SONG_ID]: 'none', song_b: 'unknown' } } }).subjects).toHaveLength(1);
  });
  it('no settle: what the files say holds', () => {
    expect(def('ess-songs-unanalysed').graceMs).toBeUndefined();
    expect(def('ess-songs-unanalysed').live).toBeUndefined();
  });
});

// ---------- this computer [0.40.0] ----------

const MINIMISED = 'the window is minimised — live readings pause while it is';
const ackKey = (id: string, f: RawFinding & { sev: string }) => `${id}|${f.sev}|${(f.subjects ?? []).map((s) => s.id).sort().join(',')}`;

describe('sys-capture-glitch', () => {
  const ESS: Over = { es: { listen: true } };
  it('in use while the capture runs for something that reads it', () => {
    expect(check('sys-capture-glitch', lost({ gaps: 5 }))).toBe('gated');
    expect(check('sys-capture-glitch', CAPTURING, lost({ gaps: 5 }))).toBe('gated');
    expect(check('sys-capture-glitch', CAPTURING, ESS, lost({ gaps: 5 }), { native: false })).toBe('gated');
    expect(def('sys-capture-glitch')).toMatchObject({ graceMs: 0, live: true, reads: ['machine', 'decks', 'settings', 'timecode', 'routes'] });
  });

  it('one lost in the minute, or a capture machine health has not seen running: nothing', () => {
    expect(check('sys-capture-glitch', CAPTURING, ESS, lost({ gaps: 1 }))).toBeNull();
    expect(check('sys-capture-glitch', CAPTURING, ESS, lost({ running: false, gaps: 9 }))).toBeNull();
  });

  it('two or more: a warning naming each loss, who reads the input, and what it does to them', () => {
    const f = finding('sys-capture-glitch', CAPTURING, ESS, lost({ gaps: 3 }));
    expect([f.sev, f.title ?? def('sys-capture-glitch').title]).toEqual(['warning', 'The audio capture is losing audio']);
    expect(f.detail).toBe('In the last minute the capture lost audio 3 times: Windows\' system-audio tap reported 3 gaps. ESSENTIA LISTEN reads the live input — its live values jump. Another program taking the sound card, a device change or a computer that is too busy causes it.');
    expect(f.fix).toMatchObject({ label: 'OPEN REALTIME', show: { panel: 'realtime' } });
    expect(f.also).toMatchObject({ label: 'OPEN SETTINGS › AUDIO', show: { settings: 'audio' } });
    const dev = finding('sys-capture-glitch', CAPTURING, ESS, { ds: { mix: true } }, lost({ juce: true, device: 'Interface', overflows: 4, xruns: 1 }));
    expect(dev.detail).toBe('In the last minute the capture lost audio 5 times: StruKture\'s live analysis fell behind and dropped 4 frames and the input device (Interface) lost 1 buffer. DECK SYNC › MIX and ESSENTIA LISTEN read the live input — MIX can lose the song it recognised. Another program taking the sound card, a device change or a computer that is too busy causes it.');
    // an input device's gaps on the Mac are the capture input's
    expect(finding('sys-capture-glitch', { mac: true }, CAPTURING, ESS, lost({ juce: true, gaps: 2 })).detail).toContain(': the capture input reported 2 gaps.');
  });

  it('five or more while the capture starts the songs (LTC in that chases, or MIX for FOLLOW) and the show streams: a problem', () => {
    const LTC: Over = { tc: { engines: engines({ 2: { on: true, src: 'LTC (audio in)', follow: true } }) }, routes: { streaming: true } };
    const p = finding('sys-capture-glitch', CAPTURING, LTC, lost({ gaps: 5 }));
    expect([p.sev, p.title, p.reason]).toEqual(['problem', 'The audio capture is losing audio while it starts the songs', 'starts']);
    expect(p.detail).toContain('LTC timecode in reads the live input — LTC timecode in can lose lock, and FOLLOW jumps.');
    expect(finding('sys-capture-glitch', CAPTURING, LTC, lost({ gaps: 4 })).sev).toBe('warning');
    expect(finding('sys-capture-glitch', CAPTURING, LTC, { routes: { streaming: false } }, lost({ gaps: 8 })).sev).toBe('warning');
    expect(finding('sys-capture-glitch', CAPTURING, ESS, { routes: { streaming: true } }, lost({ gaps: 8 })).sev).toBe('warning');
  });

  it('the live-capture-needed severity still reads the same drives (one helper for both)', () => {
    const LTC: Over = { tc: { engines: engines({ 2: { on: true, src: 'LTC (audio in)', follow: true } }) } };
    expect(finding('live-capture-needed', CAPTURE_OFF, LTC).sev).toBe('problem');
    expect(finding('live-capture-needed', CAPTURE_OFF, { ds: { mix: true, follow: true, mode: 'mix' } }).sev).toBe('problem');
    expect(finding('live-capture-needed', CAPTURE_OFF, ESS).sev).toBe('warning');
  });
});

describe('sys-audio-load', () => {
  const capLoad = (load: number, device = 'Interface'): Over => ({ machine: { capture: { ...CAP0, juce: true, device, load } } });
  const ltc = (load: number, xruns = 0): Over => ({ machine: { ltcOut: { load, xruns } } });
  const END = ' Close programs the show does not need.';

  it('in use while the capture runs or LTC OUT goes through StruKture\'s audio engine', () => {
    expect(check('sys-audio-load', capLoad(0.95))).toBe('gated');
    expect(check('sys-audio-load', { tc: { nltc: true } }, ltc(0.95))).toBe('gated');
    expect(check('sys-audio-load', CAPTURING, capLoad(0.95), { native: false })).toBe('gated');
    expect(check('sys-audio-load', CAPTURING, capLoad(0.95))).not.toBe('gated');
    expect(check('sys-audio-load', LTC_NATIVE, ltc(0.95))).not.toBe('gated');
    const d = def('sys-audio-load');
    expect([d.holdMs, d.live, grace('sys-audio-load', { detail: '', fix: null, reason: 'xruns' }), grace('sys-audio-load', { detail: '', fix: null, reason: 'load' })]).toEqual([30000, true, 0, 10000]);
  });

  it('nothing measurable — the Windows system-audio tap (−1) — or under 70 %: nothing', () => {
    expect(check('sys-audio-load', CAPTURING, lost({}))).toBeNull();
    expect(check('sys-audio-load', CAPTURING, capLoad(0.69))).toBeNull();
    expect(check('sys-audio-load', LTC_NATIVE, ltc(0.5))).toBeNull();
  });

  it('70 % of a time slot: a warning; 90 % while the show streams: a problem', () => {
    const w = finding('sys-audio-load', CAPTURING, capLoad(0.75));
    expect([w.sev, w.title ?? def('sys-audio-load').title, w.reason]).toEqual(['warning', 'StruKture\'s audio engine is falling behind', 'load']);
    expect(w.detail).toBe(`The capture input (Interface) takes 75 % of its time slot in StruKture's audio engine — at 100 % it misses one and the sound breaks.${END}`);
    expect(w.fix).toMatchObject({ label: 'OPEN REALTIME', show: { panel: 'realtime' } });
    const p = finding('sys-audio-load', CAPTURING, capLoad(0.93), { routes: { streaming: true } });
    expect([p.sev, p.title, p.reason]).toEqual(['problem', 'StruKture\'s audio engine is falling behind while the show runs', 'load']);
    expect(finding('sys-audio-load', CAPTURING, capLoad(0.93)).sev).toBe('warning');
    // both engines over the line
    const both = finding('sys-audio-load', CAPTURING, LTC_NATIVE, capLoad(0.8), ltc(0.72));
    expect(both.detail).toBe(`The capture input (Interface) takes 80 % and LTC OUT (LTC Interface) takes 72 % of their time slot in StruKture's audio engine — at 100 % it misses one and the sound breaks.${END}`);
    expect(both.fix).toMatchObject({ label: 'OPEN SETTINGS › TIMECODE', show: { settings: 'tc' } });
  });

  it('LTC OUT breaking while it sends: a warning from one, a problem from three while the show streams', () => {
    const one = finding('sys-audio-load', LTC_NATIVE, ltc(0.3, 1));
    expect([one.sev, one.reason]).toEqual(['warning', 'xruns']);
    expect(one.detail).toBe(`LTC OUT to LTC Interface broke once in the last minute: a follower reading it can lose lock for a moment (the TIMECODE panel's IN SYNC dot shows each jump it makes).${END}`);
    expect(one.fix).toMatchObject({ label: 'OPEN SETTINGS › TIMECODE' });
    const three = finding('sys-audio-load', LTC_NATIVE, ltc(0.3, 3), { routes: { streaming: true } });
    expect([three.sev, three.reason]).toEqual(['problem', 'xruns']);
    expect(three.detail).toContain('broke 3 times in the last minute');
    // stopped under SILENT nothing is sent: the xruns are not a follower's
    expect(check('sys-audio-load', LTC_NATIVE, { S: { tcHold: false } }, ltc(0.3, 3))).toBeNull();
    expect(finding('sys-audio-load', LTC_NATIVE, { S: { tcHold: false }, transport: { playing: true } }, ltc(0.3, 3)).sev).toBe('warning');
    // a device that is not running sends nothing
    expect(check('sys-audio-load', LTC_NATIVE, { tc: { nativeLtc: { status: { state: 'error' } } } }, ltc(-1, 3))).toBeNull();
  });
});

describe('ess-cpu-high', () => {
  const SEC = (s: number): Over => ({ machine: { essDroppedSec: s } });

  it('in use while LISTEN is on; quiet while LISTEN does not run (ess-listen-down speaks then)', () => {
    expect(check('ess-cpu-high', { decks: { ess: { enabled: true, cpu: 120 } } })).toBe('gated');
    expect(check('ess-cpu-high', ESS_ON(120), { native: false })).toBe('gated');
    expect(check('ess-cpu-high', ESS_ON(120), { decks: { ess: { enabled: false } } })).toBeNull();
    expect(check('ess-cpu-high', ESS_ON(79))).toBeNull();
  });

  it('80 % of real time: a warning after 15 s', () => {
    const f = finding('ess-cpu-high', ESS_ON(85.4));
    expect([f.sev, f.reason, f.title ?? def('ess-cpu-high').title]).toEqual(['warning', 'near', 'ESSENTIA LISTEN cannot keep up with the live input']);
    expect(f.detail).toBe('ESSENTIA needs 85 % of real time to analyse the capture. Above 100 % it falls behind and ESS· routes lag the music. Close programs the show does not need.');
    expect(grace('ess-cpu-high', f)).toBe(15000);
    expect(f.fix).toMatchObject({ label: 'OPEN ESSENTIA', show: { panel: 'essentia' } });
    expect(f.also).toMatchObject({ label: 'LISTEN OFF', act: 'ess-listen-off' });
  });

  it('100 % or dropped audio: behind at once — a problem while ESS· routes stream', () => {
    const w = finding('ess-cpu-high', ESS_ON(70), SEC(1.25), { machine: { heavy: ['analysing the set list in ESSENTIA'] } });
    expect([w.sev, w.reason]).toEqual(['warning', 'behind']);
    expect(grace('ess-cpu-high', w)).toBe(0);
    expect(w.detail).toBe('ESSENTIA needs 70 % of real time to analyse the capture, and it dropped 1.3 s of audio in the last minute, so it falls behind: ESS· routes lag the music and skip. StruKture itself is analysing the set list in ESSENTIA right now. Close programs the show does not need, or switch LISTEN off — ESS· routes then read each song\'s analysis.');
    const routes = withRoutes(route('ess:rms', 'ESS·RMS'));
    const p = finding('ess-cpu-high', ESS_ON(120), routes, { routes: { streaming: true } });
    expect([p.sev, p.title]).toEqual(['problem', 'ESS· routes lag the music — ESSENTIA LISTEN cannot keep up']);
    expect(finding('ess-cpu-high', ESS_ON(120), routes).sev).toBe('warning');
    expect(finding('ess-cpu-high', ESS_ON(120), { routes: { streaming: true } }).sev).toBe('warning');
  });
});

describe('the machine checks in DECKS & LIVE', () => {
  const ids = ['sys-capture-glitch', 'sys-audio-load', 'ess-cpu-high'];
  it('titles carry no number; ACKNOWLEDGE keys stay the same when only the numbers change', () => {
    for (const [id, overs] of SCENES.filter(([i]) => ids.includes(i))) {
      const f = finding(id, ...overs);
      expect([id, /\d/.test(f.title ?? def(id).title)]).toEqual([id, false]);
    }
    const a = finding('sys-capture-glitch', CAPTURING, { es: { listen: true } }, lost({ gaps: 3 }));
    const b = finding('sys-capture-glitch', CAPTURING, { es: { listen: true } }, lost({ gaps: 4, overflows: 9 }));
    expect(ackKey('sys-capture-glitch', a)).toBe(ackKey('sys-capture-glitch', b));
    expect(ackKey('ess-cpu-high', finding('ess-cpu-high', ESS_ON(82)))).toBe(ackKey('ess-cpu-high', finding('ess-cpu-high', ESS_ON(91))));
  });

  it('minimised: NOT CHECKED, the live readings pause', () => {
    const c = showCtx(CAPTURING, LTC_NATIVE, ESS_ON(120), lost({ gaps: 3 }), { hidden: true });
    const ev = evaluateShowChecks(DECKS_CHECKS.filter((d) => ids.includes(d.id)), c, { mem: new Map(), acks: {} });
    expect(ev.notChecked.map((n) => [n.id, n.why])).toEqual(ids.map((id) => [id, MINIMISED]));
  });
});
