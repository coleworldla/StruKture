/**
 * Make a route from a live value [0.42.0] (D10): what the route menu plans for each kind — the address + ROUTE gives,
 * ALL for the live sources and the ON· sources, SONG for a song's own, ALL with no song, the GATE draft a MIDI NOTE route
 * gets from a source that opens nothing — and what addRouteFrom makes: that route, its `(from …)` LOG line, and ROUTING
 * asked to flash it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const live = vi.hoisted(() => ({ ess: false }));
vi.mock('./mcpView', () => ({ showInApp: vi.fn(async () => ({ opened: [], focused: [], notes: [] })) }));
vi.mock('./essentia', async (orig) => ({ ...(await orig<typeof import('./essentia')>()), essLive: () => live.ess }));

import { addRouteFrom, routeFromLive, routeFromPlan, routeFromScope, routeMenuSources, sourceForKey, ROUTE_FROM_KINDS } from './routeFrom';
import { compiledGateOf, mappings, setMappings, type Mapping, type RouteSource } from './routing';
import { newGateDraft } from './routeGate';
import { showInApp } from './mcpView';
import { allSongData, E, setActiveSong } from './state';
import { useApp, type Song } from '@/store/app';
import { defaultSettings, useSettings } from '@/settings/settings';
import { logEntries } from '@/log/log';

const song: Song = { id: 'song_a', name: 'Night Drive', dur: 10, bpm: 124, nEv: null, tcOffset: '00:00:00:00', source: 'C:\\Show\\Night Drive.wav', jobs: { stems: '—', analyze: '—', midi: '—', cues: '—' } };
const src = (v: string, name: string): RouteSource => ({ v, name, color: '#ff4d8f', group: 'test' });
const ENERGY = src('energy', 'AN·ENERGY');
const RT = src('rt:energy', 'RT·energy');
const route = (patch: Partial<Mapping>): Mapping => ({ id: 'x', src: 'AN·BASS', curve: 'bass', color: '#fff', target: 'TouchDesigner', addr: '/x', kind: 'OSC', on: true, songId: null, ...patch });
const lastLog = () => logEntries().at(-1)!.msg;

beforeEach(() => {
  useSettings.getState().replace(defaultSettings());
  allSongData().clear();
  setActiveSong(null);
  useApp.setState({ songs: [song], activeSong: 0 });
  E.kfTracks = [{ id: 'dim', name: 'Dimmer', addr: '', color: '#ff4d8f', smooth: false, keys: [[0, 0.5]] }];
  E.lanes = [{ name: 'Drums', color: '#ff5c33' }];
  E.bands = [];
  setMappings([]);
  live.ess = false;
  vi.mocked(showInApp).mockClear();
});

afterEach(() => { setActiveSong(null); });

describe('routeFromPlan — what each kind makes', () => {
  it('with no song every route is for every song: OSC at its automatic address, the next free CC, note and channel', () => {
    const p = Object.fromEntries(ROUTE_FROM_KINDS.map((k) => [k, routeFromPlan(ENERGY, k, 'ROUTING')]));
    expect(p['OSC']).toMatchObject({ addr: '/strukture/TD/an_energy', target: 'TouchDesigner', scope: 'all', gate: null, text: 'OSC · TouchDesigner · every song' });
    expect(p['OSC'].help).toBe('Add an OSC route from AN·ENERGY to TouchDesigner at its automatic address, for every song. It flashes in ROUTING.');
    expect(p['MIDI CC']).toMatchObject({ addr: 'MIDI CC 1 · ch 1', scope: 'all', gate: null, text: 'MIDI CC 1 · ch 1 · every song' });
    expect(p['MIDI CC'].help).toBe('Add a MIDI CC route from AN·ENERGY: its value as CC 1 on channel 1, for every song. It flashes in ROUTING.');
    expect(p['DMX']).toMatchObject({ addr: 'Art-Net U1 · Ch 1', scope: 'all', gate: null, text: 'DMX · Art-Net U1 · Ch 1 · every song' });
    expect(p['DMX'].help).toBe('Add a DMX route from AN·ENERGY on Art-Net U1 · Ch 1, for every song. It broadcasts Art-Net as soon as it is on.');
    expect(p['MIDI NOTE']).toMatchObject({ addr: 'MIDI NOTE 36 · ch 10', scope: 'all', text: 'MIDI NOTE 36 · ch 10 · every beat' });
    expect(p['MIDI NOTE'].help).toBe('Add a MIDI NOTE route from AN·ENERGY: a note at each GATE opening (every beat), velocity from the value, for every song. Notes are never sent while Settings › MIDI › Output device is None.');
  });

  it('takes the next free CC, note and channel past the routes there are', () => {
    setMappings([
      route({ id: 'cc', kind: 'MIDI', addr: 'MIDI CC 1 · ch 1' }),
      route({ id: 'n', kind: 'MIDI', addr: 'MIDI NOTE 36 · ch 10' }),
      route({ id: 'd', kind: 'DMX', addr: 'Art-Net U1 · Ch 1' }),
    ]);
    expect(routeFromPlan(ENERGY, 'MIDI CC', 'ROUTING').addr).toBe('MIDI CC 2 · ch 1');
    expect(routeFromPlan(ENERGY, 'MIDI NOTE', 'ROUTING').addr).toBe('MIDI NOTE 37 · ch 10');
    expect(routeFromPlan(ENERGY, 'DMX', 'ROUTING').addr).toBe('Art-Net U1 · Ch 2');
  });

  it('a MIDI NOTE route from a level source gets the GATE draft (every beat, ½ beat); from a kick, an ON· source, a NOTE· lane or a live pulse none', () => {
    const level = routeFromPlan(ENERGY, 'MIDI NOTE', 'ROUTING');
    expect(level.gate).toEqual(newGateDraft({ curve: 'energy', kind: 'MIDI', addr: level.addr }));
    expect(level.gate).toMatchObject({ enabled: true, length: { n: 0.5, unit: 'beat' }, repeat: { every: { n: 1, unit: 'beat' }, offsetBeats: 0 } });
    expect(Object.isFrozen(level.gate)).toBe(true);
    const none: [RouteSource, string][] = [
      [src('kick', 'AN·KICK'), 'each kick'], [src('on:beat', 'ON·BEAT'), 'every beat'], [src('on:section', 'ON·SECTION'), 'each section start'],
      [src('sn:0', 'NOTE·Drums'), 'each note'], [src('ess:onset', 'ESS·ONSET'), 'each onset'], [src('deck:2:hit', 'DECK 2·HIT'), 'each hit'],
    ];
    for (const [s, opens] of none) {
      const p = routeFromPlan(s, 'MIDI NOTE', 'REALTIME');
      expect(p.gate).toBeNull();
      expect(p.text).toBe(`MIDI NOTE 36 · ch 10 · ${opens}`);
    }
    // the other kinds never carry one
    for (const k of ['OSC', 'MIDI CC', 'DMX'] as const) expect(routeFromPlan(ENERGY, k, 'ROUTING').gate).toBeNull();
  });
});

describe('routeFromScope — ALL for live sources and ON·, SONG for a song\'s own', () => {
  beforeEach(() => setActiveSong('song_a'));

  it('live-only sources and the ON· sources follow whatever song plays; a song\'s lanes and analysis stay with it', () => {
    const all = ['rt:energy', 'ext:audioslice.kick', 'deck:2:level', 'deck:f:beat', 'deckess:3:onset', 'deckess:f:key', 'on:beat', 'on:section'];
    for (const v of all) expect([v, routeFromScope({ v }, 'REALTIME')]).toEqual([v, 'all']);
    const song = ['energy', 'kick', 'kf:dim', 'sn:0', 'ess:centroid', 'phase:beat', 'lyric:word'];
    for (const v of song) expect([v, routeFromScope({ v }, 'KEYFRAMES')]).toEqual([v, 'song']);
    // a band is live from LIVE ANALYSIS, the song's spectrogram anywhere else
    expect(routeFromScope({ v: 'an:b1' }, 'LIVE ANALYSIS')).toBe('all');
    expect(routeFromScope({ v: 'an:b1' }, 'ROUTING')).toBe('song');
    // ESSENTIA is live while LISTEN hears the capture
    live.ess = true;
    expect(routeFromScope({ v: 'ess:centroid' }, 'ESSENTIA')).toBe('all');
    expect(routeFromLive({ v: 'ess:centroid' }, 'ESSENTIA')).toBe(true);
    live.ess = false;
    expect(routeFromLive({ v: 'on:beat' }, 'REALTIME')).toBe(false);
  });

  it('the plan says which: a song\'s own for that song only, a live source for every song (a live source), ON· for every song', () => {
    const kf = routeFromPlan(src('kf:dim', 'KEY·Dimmer'), 'OSC', 'KEYFRAMES');
    expect(kf).toMatchObject({ scope: 'song', addr: '/strukture/TD/nightdrive/key_dimmer', text: 'OSC · TouchDesigner · this song only' });
    expect(kf.help).toBe('Add an OSC route from KEY·Dimmer to TouchDesigner at its automatic address, for Night Drive only. It flashes in ROUTING.');
    const rt = routeFromPlan(RT, 'MIDI CC', 'REALTIME');
    expect(rt).toMatchObject({ scope: 'all', text: 'MIDI CC 1 · ch 1 · every song' });
    expect(rt.help).toContain(', for every song (a live source). It flashes in ROUTING.');
    expect(routeFromPlan(src('on:bar', 'ON·BAR'), 'DMX', 'REALTIME').help).toBe('Add a DMX route from ON·BAR on Art-Net U1 · Ch 1, for every song. It broadcasts Art-Net as soon as it is on.');
  });
});

describe('addRouteFrom — the route, its LOG line, ROUTING flashes it', () => {
  it('makes what the plan said for every kind, logs `(from …)` and asks ROUTING to flash the new id', () => {
    setActiveSong('song_a');
    for (const kind of ROUTE_FROM_KINDS) {
      const plan = routeFromPlan(RT, kind, 'REALTIME');
      const m = addRouteFrom(RT, kind, 'REALTIME');
      expect([kind, m.addr, m.songId, m.curve, m.src]).toEqual([kind, plan.addr, null, 'rt:energy', 'RT·energy']);
      expect(lastLog()).toBe(`route added · RT·energy → ${plan.addr} · every song (from REALTIME)`);
      expect(vi.mocked(showInApp)).toHaveBeenLastCalledWith({ route: m.id });
    }
    expect(mappings().map((m) => [m.kind, m.addr])).toEqual([
      ['OSC', '/strukture/TD/rt_energy'], ['MIDI', 'MIDI CC 1 · ch 1'], ['MIDI', 'MIDI NOTE 36 · ch 10'], ['DMX', 'Art-Net U1 · Ch 1'],
    ]);
  });

  it('a song\'s source makes a SONG route; with no song the same source is for every song', () => {
    setActiveSong('song_a');
    const kf = addRouteFrom(src('kf:dim', 'KEY·Dimmer'), 'OSC', 'KEYFRAMES');
    expect([kf.songId, kf.addr]).toEqual(['song_a', '/strukture/TD/nightdrive/key_dimmer']);
    expect(lastLog()).toBe('route added · KEY·Dimmer → /strukture/TD/nightdrive/key_dimmer · this song only (from KEYFRAMES)');
    setActiveSong(null);
    const sn = addRouteFrom(src('sn:0', 'NOTE·Drums'), 'MIDI CC', 'SIGNAL NOTES');
    expect(sn.songId).toBeNull();
    expect(lastLog()).toBe('route added · NOTE·Drums → MIDI CC 1 · ch 1 · every song (from SIGNAL NOTES)');
  });

  it('a MIDI NOTE route from a level source carries the GATE draft, and it opens every beat; from a kick it plays the kick\'s own', () => {
    const m = addRouteFrom(ENERGY, 'MIDI NOTE', 'ROUTING');
    expect(m.gate).toMatchObject({ length: { n: 0.5, unit: 'beat' }, repeat: { every: { n: 1, unit: 'beat' }, offsetBeats: 0 } });
    expect(compiledGateOf(m)?.trigger).toMatchObject({ kind: 'repeat', every: 1 });
    expect(compiledGateOf(m)?.label).toBe('every beat · ½ beat · NOTES');
    const k = addRouteFrom(src('kick', 'AN·KICK'), 'MIDI NOTE', 'ROUTING');
    expect(k.gate).toBeUndefined();
    expect(k.addr).toBe('MIDI NOTE 37 · ch 10');
    expect(compiledGateOf(k)?.label).toBe('each kick · ¼ beat · NOTES');
  });
});

describe('the sources a value offers', () => {
  it('sourceForKey finds the picker\'s own entry; routeMenuSources keeps the order given, leaves out what is not listed, and picks', () => {
    expect(sourceForKey('kf:dim')).toEqual({ v: 'kf:dim', name: 'KEY·Dimmer', color: '#ff4d8f', group: 'keyframes' });
    expect(sourceForKey('kf:gone')).toBeNull();
    const s = routeMenuSources(['on:beat', 'kf:gone', 'phase:beat'], 'phase:beat');
    expect(s.sources.map((x) => x.name)).toEqual(['ON·BEAT', 'PHASE·BEAT']);
    expect(s.pick).toBe(1);
    expect(routeMenuSources(['rt:energy'], 'nothing').pick).toBe(0);
  });
});
