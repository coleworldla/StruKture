import { beforeEach, describe, expect, it } from 'vitest';
import { activeMappings, addMapping, addMappingTo, addResolume, autoAddress, collectOutputs, DEFAULT_MAPPINGS, mappings, otherSongRouteCount, destFor, parseDmxAddr, pinUnsetRoutes, removeMapping, resetMappingAddress, routeActive, routeArg, routeArgType, routeArgValue, routeScope, routeSources, routeVal, routeValues, routingStreaming, setMappings, setRouteArgType, setRouteScope, sourceSlug, targetSlug, updateMapping, zeroPackets, routeSourceMissing, routesReading, setRouteSource, warnRoutesLosingSource } from './routing';
import { DEFAULT_ROUTE_ROWS, isFactoryRoute } from './routing';
import { createHash } from 'node:crypto';
import { oscTag } from './oscOutgoing';
import { useApp, type Song } from '@/store/app';
import { E, setActiveSong } from './state';
import { RT_ZERO, setExternalVals } from './realtime';
import { livePushFrame, liveSpec, useLive } from './live';
import { useSettings, defaultSettings } from '@/settings/settings';
import type { Analysis } from './analysis';

function fakeAnalysis(): Analysis {
  const n = 300;
  const C = {} as Analysis['C'];
  for (const k of ['full', 'low', 'bass', 'mid', 'high', 'pitch', 'energy', 'brightness', 'vocal', 'density'] as const) C[k] = new Float32Array(n).fill(0.5);
  return {
    dur: 10, sr: 44100, C, pitchData: new Float32Array(0), wpk: new Float32Array(0), flux: new Float32Array(n), bpm: 120, beatDur: 0.5,
    beats: [0, 0.5, 1], downbeats: [0], events: { KICK: [], SNARE: [], HAT: [] }, allEvents: [], sections: [], bassNotes: [], totalBeats: 20,
  } as Analysis;
}

beforeEach(() => {
  E.A = fakeAnalysis();
  E.kfTracks = [{ id: 'kt1', name: 'Beam', addr: '/beam/intensity', color: '#fff', smooth: true, keys: [[0, 1], [10, 1]] }, { id: 'kt2', name: '', addr: '', color: '#fff', smooth: true, keys: [[0, 1]] }];
  useSettings.getState().replace(defaultSettings());
  setMappings(DEFAULT_MAPPINGS());
});

describe('OSC route addresses', () => {
  it('follow /strukture/<destination>/<source>', () => {
    expect(targetSlug('TouchDesigner')).toBe('TD');
    expect(targetSlug('Unreal Engine')).toBe('UE');
    expect(targetSlug('Disguise')).toBe('d3');
    expect(targetSlug('My Laser Server')).toBe('my_laser_server');
    expect(targetSlug('strukture_origin')).toBe('strukture_origin');   // a destination named in Settings keeps its name ("origin" is not "rig")
    expect(targetSlug('Custom app')).toBe('custom_app');               // no more collapsing to 'app' [0.17.41]
    expect(targetSlug('Lighting rig')).toBe('rig');
    expect(targetSlug('Lightact')).toBe('lightact');
    expect(targetSlug('Notchbook')).toBe('notchbook');                 // whole words only
    expect(sourceSlug('bass', 'AN·BASS')).toBe('an_bass');
    expect(sourceSlug('density', 'AN·DRUM ENERGY')).toBe('an_drum_energy');
    expect(sourceSlug('rt:energy', 'RT·energy')).toBe('rt_energy');
    expect(sourceSlug('sn:0', 'NOTE·Drums')).toBe('note_drums');
    expect(sourceSlug('an:b1', 'BAND·KICK')).toBe('band_kick');
    expect(autoAddress({ curve: 'bass', src: 'AN·BASS', target: 'TouchDesigner' })).toBe('/strukture/TD/an_bass');
    expect(autoAddress({ curve: 'kf:kt1', src: 'KEY·Beam', target: 'TouchDesigner' })).toBe('/beam/intensity');   // the lane's own address wins
    expect(autoAddress({ curve: 'kf:kt2', src: 'KEY·Track 2', target: 'Notch' })).toBe('/strukture/notch/key_track_2');
    expect(DEFAULT_MAPPINGS()[0].addr).toBe('/strukture/TD/an_drum_energy');
  });

  it('a SONG route carries the song in its auto address; the chip adds and removes it, a typed address stays [0.17.40]', () => {
    useApp.setState({ songs: [{ id: 's1', name: 'STRATA_TC_01150000' } as Song, { id: 's2', name: 'Face Card' } as Song], activeSong: 0 });
    expect(autoAddress({ curve: 'bass', src: 'AN·BASS', target: 'TouchDesigner', songId: 's1' })).toBe('/strukture/TD/strata/an_bass');
    expect(autoAddress({ curve: 'bass', src: 'AN·BASS', target: 'TouchDesigner', songId: 's2' })).toBe('/strukture/TD/facecard/an_bass');
    expect(autoAddress({ curve: 'bass', src: 'AN·BASS', target: 'TouchDesigner', songId: null })).toBe('/strukture/TD/an_bass');
    expect(autoAddress({ curve: 'kf:kt1', src: 'KEY·Beam', target: 'TouchDesigner', songId: 's1' })).toBe('/beam/intensity');   // a lane's own address stays
    E.songId = 's1';
    const m = addMapping();                                             // + ROUTE with STRATA active
    expect(m.addr).toBe('/strukture/TD/strata/an_energy');
    setRouteScope(m.id, null);                                          // ALL: the song segment goes
    expect(mappings().find((x) => x.id === m.id)!.addr).toBe('/strukture/TD/an_energy');
    setRouteScope(m.id, 's2');                                          // SONG again, another song
    expect(mappings().find((x) => x.id === m.id)!.addr).toBe('/strukture/TD/facecard/an_energy');
    updateMapping(m.id, { addr: '/my/own' });                           // typed by hand: the chip leaves it alone
    setRouteScope(m.id, null);
    expect(mappings().find((x) => x.id === m.id)!.addr).toBe('/my/own');
    resetMappingAddress(m.id);                                          // ↺ brings the scheme back (ALL now)
    expect(mappings().find((x) => x.id === m.id)!.addr).toBe('/strukture/TD/an_energy');
    E.songId = null;
    useApp.setState({ songs: [], activeSong: 0 });
  });

  it('✕ removes a route and its last value; the others keep their order [0.17.46]', () => {
    const before = mappings().map((m) => m.id);
    const gone = before[1];
    removeMapping(gone);
    expect(mappings().map((m) => m.id)).toEqual(before.filter((id) => id !== gone));
    expect(routeValues.has(gone)).toBe(false);
    removeMapping('no-such-route');                                     // a stale id is a no-op
    expect(mappings()).toHaveLength(before.length - 1);
  });

  it('destFor says whether the target had a destination of its own name [0.17.40]', () => {
    const set = useSettings.getState().set;
    useSettings.getState().replace({ ...set, dests: [{ on: true, name: 'Lightact', host: '192.168.2.100', port: '30263' }, { on: true, name: 'strukture_origin', host: '192.168.2.100', port: '3000' }, { on: false, name: 'Resolume Arena', host: '10.0.1.24', port: '7000' }] });
    expect(destFor('strukture_origin')).toEqual({ host: '192.168.2.100', port: 3000, name: 'strukture_origin', byName: true });
    expect(destFor('LightAct')).toMatchObject({ port: 30263, byName: true });
    expect(destFor('Resolume Arena')).toMatchObject({ name: 'Lightact', port: 30263, byName: false });   // off → falls back to the first enabled
    useSettings.getState().replace({ ...set, dests: [] });
    expect(destFor('Resolume Arena')).toBeNull();
  });

  it('auto-name for MIDI and DMX picks the next free CC / channel, and ↺ re-arms an edited route', () => {
    addMapping();
    const m = mappings()[mappings().length - 1];
    updateMapping(m.id, { kind: 'MIDI' });
    expect(mappings().find((x) => x.id === m.id)!.addr).toBe('MIDI CC 1 · ch 1');          // CC 74 is taken by the default Notch route, 1 is free
    addMapping();
    const m2 = mappings()[mappings().length - 1];
    updateMapping(m2.id, { kind: 'MIDI' });
    expect(mappings().find((x) => x.id === m2.id)!.addr).toBe('MIDI CC 2 · ch 1');
    updateMapping(m2.id, { kind: 'DMX' });
    expect(mappings().find((x) => x.id === m2.id)!.addr).toBe('Art-Net U1 · Ch 1');         // Ch 12 is taken by the default lighting route
    updateMapping(m2.id, { addr: '/typed/by/hand' });
    updateMapping(m2.id, { kind: 'OSC' });
    expect(mappings().find((x) => x.id === m2.id)!.addr).toBe('/typed/by/hand');            // hand-edited addresses stay
    resetMappingAddress(m2.id);
    expect(mappings().find((x) => x.id === m2.id)!.addr).toBe('/strukture/TD/an_energy');
    updateMapping(m2.id, { target: 'Notch' });
    expect(mappings().find((x) => x.id === m2.id)!.addr).toBe('/strukture/notch/an_energy'); // … and follow changes again after ↺
    expect(parseDmxAddr('Art-Net U2 · Ch 40')).toEqual({ universe: 2, ch: 40 });
  });

  it('regenerate on source / destination change until the address is typed by hand', () => {
    addMapping();
    const m = mappings()[mappings().length - 1];
    expect(m.addr).toBe('/strukture/TD/an_energy');
    updateMapping(m.id, { target: 'Resolume Arena' });
    expect(mappings().find((x) => x.id === m.id)!.addr).toBe('/strukture/resolume/an_energy');
    updateMapping(m.id, { curve: 'rt:low', src: 'RT·low' });
    expect(mappings().find((x) => x.id === m.id)!.addr).toBe('/strukture/resolume/rt_low');
    updateMapping(m.id, { addr: '/composition/master' });
    updateMapping(m.id, { target: 'Notch' });
    expect(mappings().find((x) => x.id === m.id)!.addr).toBe('/composition/master');
  });
});

describe('what a send tick emits', () => {
  it('sends only enabled OSC routes — no keyframe lanes, no realtime lanes unless switched on', () => {
    const out = collectOutputs(1, 30, { natOsc: false, blackout: false });
    const addrs = out.packets.map((p) => p.address);
    expect(addrs).toEqual(['/strukture/TD/an_drum_energy', '/strukture/UE/an_bass', '/strukture/d3/an_brightness']);   // HIGH route is off, MIDI/DMX are not OSC
    expect(addrs.some((a) => a.startsWith('/beam') || a.includes('/realtime/'))).toBe(false);
    expect(out.midi).toEqual([[0xb0, 74, 64]]);
    expect(out.packets.every((p) => p.args.length === 1 && 'f' in p.args[0] && p.args[0].f === 0.5)).toBe(true);
    const withLanes = collectOutputs(1, 30, { natOsc: true, blackout: false });
    expect(withLanes.packets.filter((p) => p.address.includes('/realtime/'))).toHaveLength(11);
    const black = collectOutputs(1, 30, { natOsc: false, blackout: true });
    expect(black.packets.map((p) => p.args)).toEqual([[{ f: 0 }], [{ f: 0 }], [{ f: 0 }]]);   // BLACKOUT zeros are floats too
  });

  it('a route at exactly 0 and exactly 1 leaves as an OSC float — the type is the row\'s FLOAT / INT choice, never the value', () => {
    // a keyframe lane held at a level — a card's opacity after a cut to 1 or to 0, the case LightAct dropped while whole values left as int32
    const hold = (v: number) => { E.kfTracks = [{ id: 'cut', name: 'Card', addr: '/la/card/opacity', color: '#fff', smooth: true, keys: [[0, v], [16, v]] }]; };
    hold(1);
    const m = addMapping(null);
    updateMapping(m.id, { curve: 'kf:cut', src: 'KEY·Card' });
    const sent = () => collectOutputs(1, 30, { natOsc: false, blackout: false }).packets.find((p) => p.address === '/la/card/opacity')!.args;
    expect(routeArgType(mappings().find((x) => x.id === m.id)!)).toBe('f');     // a new route is FLOAT
    expect(sent()).toEqual([{ f: 1 }]);
    expect(sent().map(oscTag)).toEqual(['f']);                                    // the tag OscRouter writes for it
    hold(0);
    expect(sent()).toEqual([{ f: 0 }]);
    expect(sent().map(oscTag)).toEqual(['f']);
    expect(oscTag(1)).toBe('i');                                                  // what a bare 1 / 0 left as before: the bug
    expect(oscTag(0)).toBe('i');

    setRouteArgType(m.id, 'i');                                                   // the INT chip
    expect(sent()).toEqual([{ i: 0 }]);
    expect(sent().map(oscTag)).toEqual(['i']);
    hold(1);
    expect(sent()).toEqual([{ i: 1 }]);
    hold(0.3);
    expect(sent()).toEqual([{ i: 0 }]);                                           // INT rounds the 0–1 value: 0.3 → 0 …
    expect(routeValues.get(m.id)).toBe(0);                                        // the viewer reports what left, not the source level
    hold(0.5);
    expect(sent()).toEqual([{ i: 1 }]);                                           // … 0.5 → 1
    expect(routeValues.get(m.id)).toBe(1);

    setRouteArgType(m.id, 'f');
    expect(sent()).toEqual([{ f: 0.5 }]);
    expect(routeArg(1)).toEqual({ f: 1 });                                        // float unless told otherwise
    expect(routeArgType({})).toBe('f');
    expect(routeArgType({ argType: 'x' as unknown as 'f' })).toBe('f');           // only a saved 'i' is INT
  });

  it('the realtime lanes and PANIC zeros are typed too: lanes always float, a route\'s zero in the route\'s type', () => {
    const lanes = collectOutputs(1, 30, { natOsc: true, blackout: true }).packets.filter((p) => p.address.includes('/realtime/'));
    expect(lanes).toHaveLength(11);
    expect(lanes.every((p) => p.args.length === 1 && oscTag(p.args[0]) === 'f')).toBe(true);
    const osc = mappings().filter((x) => x.kind === 'OSC');
    setRouteArgType(osc[1].id, 'i');
    const zeros = zeroPackets(true);
    expect(zeros).toHaveLength(osc.length + 11);                                  // every OSC route (on or off) + the lanes
    expect(zeros.find((p) => p.address === osc[0].addr)!.args).toEqual([{ f: 0 }]);
    expect(zeros.find((p) => p.address === osc[1].addr)!.args).toEqual([{ i: 0 }]);
    expect(zeros.filter((p) => p.address.includes('/realtime/')).every((p) => oscTag(p.args[0]) === 'f')).toBe(true);
    expect(zeroPackets(false)).toHaveLength(osc.length);
  });

  it('routes a keyframe lane only when the ROUTING panel routes it', () => {
    addMapping();
    const m = mappings()[mappings().length - 1];
    updateMapping(m.id, { curve: 'kf:kt1', src: 'KEY·Beam' });
    const out = collectOutputs(1, 30, { natOsc: false, blackout: false });
    expect(out.packets.map((p) => p.address)).toContain('/beam/intensity');
  });
});

describe('a route whose source is gone [0.19.1]', () => {
  const kfRoute = () => {
    addMapping();
    const m = mappings()[mappings().length - 1];
    updateMapping(m.id, { curve: 'kf:kt2', src: 'KEY·Track 2' });
    return mappings().find((x) => x.id === m.id)!;
  };
  const sent = (addr: string) => collectOutputs(1, 30, { natOsc: false, blackout: false }).packets.filter((p) => p.address === addr);

  it('sends nothing — not a 0 — once its keyframe lane is deleted, and sends again when the lane is back (undo)', () => {
    const m = kfRoute();
    expect(routeSourceMissing(m.curve)).toBe(false);
    expect(sent(m.addr).map((p) => p.args)).toEqual([[{ f: 1 }]]);
    const lane = E.kfTracks.pop()!;
    expect(routeSourceMissing(m.curve)).toBe(true);
    const out = collectOutputs(1, 30, { natOsc: false, blackout: false });
    expect(out.packets.some((p) => p.address === m.addr)).toBe(false);
    expect(out.shown.some((x) => x.addr === m.addr)).toBe(false);
    expect(routeValues.has(m.id)).toBe(false);
    // the other routes are untouched by it
    expect(out.packets.length).toBeGreaterThan(0);
    E.kfTracks.push(lane);
    expect(sent(m.addr)).toHaveLength(1);
  });

  it('a lane that is there and silent still sends its 0; a notes lane past the list and a removed band are missing', () => {
    const m = kfRoute();
    E.kfTracks[1].keys = [[0, 0]];
    expect(sent(m.addr).map((p) => p.args)).toEqual([[{ f: 0 }]]);
    expect(routeSourceMissing('sn:' + E.lanes.length)).toBe(true);
    expect(routeSourceMissing('an:nope')).toBe(true);
    expect(routeSourceMissing('energy')).toBe(false);
    expect(routeSourceMissing('rt:energy')).toBe(false);
  });

  it('deleting a routed lane is said in the LOG once, for the routes that read it', () => {
    const m = kfRoute();
    expect(routesReading(m.curve).map((x) => x.id)).toEqual([m.id]);
    expect(warnRoutesLosingSource([m.curve])).toBe(1);
    expect(warnRoutesLosingSource(['kf:someone-else'])).toBe(0);
  });

  it('the picker re-points a route: an automatic address follows the source, or stays when asked (and then stops following)', () => {
    const m = kfRoute();
    const auto = m.addr;
    expect(auto).toMatch(/key_track_2$/);
    // follows: the old behaviour
    let next = setRouteSource(m.id, { v: 'kf:kt1', name: 'KEY·Beam', color: '#0f0' })!;
    expect(next.curve).toBe('kf:kt1');
    expect(next.addr).toBe('/beam/intensity');
    expect(next.addrAuto).not.toBe(false);
    // stays: a lane replaces another, the receiver keeps listening on the old address
    updateMapping(m.id, { curve: 'kf:kt2', src: 'KEY·Track 2' });
    expect(mappings().find((x) => x.id === m.id)!.addr).toBe(auto);
    next = setRouteSource(m.id, { v: 'kf:kt1', name: 'KEY·Beam', color: '#0f0' }, true)!;
    expect(next).toMatchObject({ curve: 'kf:kt1', src: 'KEY·Beam', color: '#0f0', addr: auto, addrAuto: false });
    expect(sent(auto).map((p) => p.args)).toEqual([[{ f: 1 }]]);
    // ↺ lets it follow again
    resetMappingAddress(m.id);
    expect(mappings().find((x) => x.id === m.id)).toMatchObject({ addr: '/beam/intensity', addrAuto: true });
    expect(setRouteSource('nope', { v: 'energy', name: 'AN·ENERGY', color: '#fff' })).toBeNull();
  });
});

describe('with no song loaded', () => {
  it('realtime lanes still route from live capture; song-bound sources read 0', () => {
    E.A = null;
    E.kfTracks = [];
    setExternalVals({ ...RT_ZERO(), energy: 0.7, low: 0.2 });
    expect(routeVal('rt:energy', 0, 0)).toBeCloseTo(0.7);
    expect(routeVal('rt:low', 0, 0)).toBeCloseTo(0.2);
    expect(routeVal('energy', 0, 0)).toBe(0);
    expect(routeVal('kick', 0, 0)).toBe(0);
    expect(routeVal('sn:0', 0, 0)).toBe(0);
    addMapping();
    const m = mappings()[mappings().length - 1];
    updateMapping(m.id, { curve: 'rt:energy', src: 'RT·energy' });
    const out = collectOutputs(0, 0, { natOsc: false, blackout: false });
    expect(routeArgValue(out.packets.find((p) => p.address === '/strukture/TD/rt_energy')!.args[0])).toBeCloseTo(0.7);
    expect(out.packets.find((p) => p.address === '/strukture/UE/an_bass')?.args).toEqual([{ f: 0 }]);   // silent, and still a float
    expect(routingStreaming(false)).toBe(true);                       // capture is live → stream
    // the analysis curves stay in the source picker so routes can be built before a song is loaded
    expect(routeSources().filter((s) => s.group === 'analysis')).toHaveLength(9);
    setExternalVals(null);
    expect(routingStreaming(false)).toBe(false);
  });

  it('LIVE ANALYSIS bands route from the live spectrum without a song', () => {
    E.A = null;
    useLive.setState({ running: true });
    liveSpec.fill(1);                                                  // full scale in every live band
    livePushFrame(1000);
    expect(routeVal('an:b1', 0, 0)).toBeCloseTo(1);                    // KICK band, thr −14 dB, level 0 dB
    expect(routingStreaming(false)).toBe(true);
    liveSpec.fill(0);
    livePushFrame(2000);
    useLive.setState({ running: false });
    expect(routeVal('an:b1', 0, 0)).toBe(0);                           // no song, live stopped → nothing
  });

  it('a route pinned to a song sends only while that song is active; ALL routes always do [0.17.35]', () => {
    E.songId = 'song-a';
    const a = addMapping();                                            // + ROUTE pins to the active song
    updateMapping(a.id, { addr: '/song/a' });
    expect(a.songId).toBe('song-a');
    const all = addMapping(null);
    updateMapping(all.id, { addr: '/every/song' });
    expect(all.songId).toBeUndefined();
    expect(routeActive(a, 'song-a')).toBe(true);
    expect(routeActive(a, 'song-b')).toBe(false);
    expect(routeActive(all, 'song-b')).toBe(true);
    expect(activeMappings('song-b').map((m) => m.id)).not.toContain(a.id);
    expect(otherSongRouteCount('song-b')).toBe(1);
    expect(otherSongRouteCount('song-a')).toBe(0);
    const sends = (address: string) => collectOutputs(0, 0, { natOsc: false, blackout: false }).packets.some((p) => p.address === address);
    expect(sends('/song/a')).toBe(true);
    expect(sends('/every/song')).toBe(true);
    E.songId = 'song-b';                                               // the next song plays: the song-a route is silent
    expect(sends('/song/a')).toBe(false);
    expect(sends('/every/song')).toBe(true);
    expect(routeValues.has(all.id)).toBe(true);                        // the network viewer reads the last value per route
    setRouteScope(a.id, null);                                         // the ALL chip frees it
    expect(sends('/song/a')).toBe(true);
    setRouteScope(a.id, 'song-b');
    expect(mappings().find((m) => m.id === a.id)!.songId).toBe('song-b');
    // the RESOLUME panel's → ROUTE: a pinned route with the address typed by Arena
    const rz = addMappingTo('Resolume Arena', '/composition/layers/1/video/opacity');
    expect(rz).toMatchObject({ target: 'Resolume Arena', addr: '/composition/layers/1/video/opacity', addrAuto: false, songId: 'song-b', on: true });
    updateMapping(rz.id, { target: 'TouchDesigner' });                 // a typed address survives a target change
    expect(mappings().find((m) => m.id === rz.id)!.addr).toBe('/composition/layers/1/video/opacity');
    E.songId = null;
  });

  it('routes with no scope pin themselves to the song that becomes active; ALL is a choice that sticks [0.17.36]', () => {
    setMappings(DEFAULT_MAPPINGS());
    expect(mappings().every((m) => routeScope(m) === 'unset')).toBe(true);
    setActiveSong('song-a');                                           // the activation listener pins them
    expect(mappings().every((m) => m.songId === 'song-a')).toBe(true);
    setRouteScope(mappings()[0].id, null);                             // ALL by choice
    expect(routeScope(mappings()[0])).toBe('all');
    expect(mappings()[0].songId).toBeNull();
    const late = addMapping(null);                                     // added with no song → unset
    expect(routeScope(late)).toBe('unset');
    setActiveSong('song-b');
    expect(mappings().find((m) => m.id === late.id)!.songId).toBe('song-b');
    expect(mappings()[0].songId).toBeNull();                            // ALL stays ALL
    expect(mappings()[1].songId).toBe('song-a');                        // a pinned route keeps its song
    expect(pinUnsetRoutes('song-c')).toBe(0);
    expect(activeMappings('song-b').map((m) => m.id)).toEqual([mappings()[0].id, late.id]);
    setActiveSong(null);
  });
});

describe('route ids [0.17.49]', () => {
  const saved = (id: string, addr: string, songId?: string) => ({ id, src: 'AN·ENERGY', curve: 'energy', color: '#fff', target: 'LightAct', addr, kind: 'OSC' as const, on: true, addrAuto: false, songId });

  it('a new route never takes the id of a loaded one, even after the app restarted its counter', () => {
    // a project saved by an earlier session already carries every id the fresh counter would hand out
    const taken = Array.from({ length: 400 }, (_, i) => saved('map' + (i + 1), '/saved/' + i));
    setMappings(taken);
    const a = addMapping(null);
    const b = addMappingTo('Resolume Arena', '/composition/master', null);
    addResolume();
    const ids = mappings().map((m) => m.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(taken.some((m) => m.id === a.id)).toBe(false);
    expect(taken.some((m) => m.id === b.id)).toBe(false);
  });

  it('routes sharing an id (a project saved by 0.17.48 or earlier) come apart on load, the first keeping its id', () => {
    setMappings([saved('map7', '/one'), saved('map7', '/two'), saved('map7', '/three'), saved('map8', '/four')]);
    const ids = mappings().map((m) => m.id);
    expect(ids[0]).toBe('map7');
    expect(ids[3]).toBe('map8');
    expect(new Set(ids).size).toBe(4);
    removeMapping(ids[1]);                                                 // ✕ on the second removes that one only
    expect(mappings().map((m) => m.addr)).toEqual(['/one', '/three', '/four']);
    updateMapping(mappings()[1].id, { on: false });                       // and an edit reaches one route
    expect(mappings().map((m) => m.on)).toEqual([true, false, true]);
  });

  it('RESOLUME routes pin to the active song like + ROUTE', () => {
    E.songId = 'song-x';
    setMappings([]);
    addResolume();
    expect(mappings().length).toBe(5);
    expect(mappings().every((m) => m.songId === 'song-x')).toBe(true);
    E.songId = null;
  });
});

describe('a new project\'s example routes [0.39.0]', () => {
  it('DEFAULT_MAPPINGS, now built from DEFAULT_ROUTE_ROWS, makes exactly what it made before (ids aside), its ids in one run', () => {
    const made = DEFAULT_MAPPINGS();
    const rows = JSON.stringify(made.map(({ id: _id, ...m }) => m));
    // the 0.38.1 output, as a fingerprint (its names are not typed here)
    expect(createHash('sha256').update(rows).digest('hex')).toBe('56ba10c078c1e260a5163f2e60e080ef90dd5fb297442fc64e0cbcccba21d47c');
    const n = made.map((m) => Number(m.id.slice(3)));
    expect(n).toEqual(n.map((_v, i) => n[0] + i));
    expect(made.map((m) => m.on)).toEqual(DEFAULT_ROUTE_ROWS.map((r) => r.on));
  });

  it('isFactoryRoute: the four rows that ship on, untouched; not after an edit, not the two that ship off switched on', () => {
    const made = DEFAULT_MAPPINGS();
    const on = made.filter((m) => m.on);
    expect(on).toHaveLength(4);
    expect(on.every(isFactoryRoute)).toBe(true);
    // pinned to the song that became active (pinUnsetRoutes): still the example
    expect(on.every((m) => isFactoryRoute({ ...m, songId: 'song_a' }))).toBe(true);
    const osc = on.find((m) => m.kind === 'OSC')!, midi = on.find((m) => m.kind === 'MIDI')!;
    expect(isFactoryRoute({ ...osc, addr: '/my/own', addrAuto: false })).toBe(false);
    expect(isFactoryRoute({ ...midi, addr: 'MIDI CC 20 · ch 1' })).toBe(false);
    expect(isFactoryRoute({ ...osc, curve: 'energy' })).toBe(false);
    expect(isFactoryRoute({ ...osc, target: `${osc.target} 2` })).toBe(false);
    expect(isFactoryRoute({ ...osc, argType: 'i' })).toBe(false);
    expect(isFactoryRoute({ ...osc, response: { enabled: true } as never })).toBe(false);
    expect(isFactoryRoute({ ...osc, on: false })).toBe(false);
    expect(made.filter((m) => !m.on).map((m) => isFactoryRoute({ ...m, on: true }))).toEqual([false, false]);
  });
});
