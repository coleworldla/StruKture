import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cueTriggerPackets, registerTransportOwner, resetCueTriggers, sendTransport, setTransportSender, startTransportOut, transportArgs, transportPackets, transportOutTick, type OutPacket } from './transportOut';
import { E } from './state';
import type { Analysis } from './analysis';
import { defaultSettings, useSettings } from '@/settings/settings';
import { TRANSPORT_PRESETS, defaultTransportApps, lightactActionAddr, lightactAddr, lightactCueAddr, lightactTimeline, resolveSongAddress, songActionAddr, songAddressToken, SONG_TOKEN } from '@/settings/transportPresets';
import { useApp } from '@/store/app';
import { pause, play, seekTo, useTransport } from './clock';

let sent: OutPacket[][] = [];

beforeEach(() => {
  useSettings.getState().replace(defaultSettings());
  sent = [];
  setTransportSender((p) => sent.push(p));
});

afterEach(() => { setTransportSender(null); pause(); });

const on = (ids: string[], patch: Record<string, unknown> = {}) => {
  const set = useSettings.getState().set;
  useSettings.getState().replace({ ...set, transportApps: set.transportApps.map((a) => (ids.includes(a.id) ? { ...a, on: true, ...patch } : a)) });
};

describe('transport control over OSC', () => {
  it('lets a dedicated timeline own one destination without suppressing other hosts or apps', () => {
    const apps = defaultTransportApps().map(a => ({ ...a, on: true }));
    const managed = apps.find(a => a.preset === 'resolume')!;
    const secondArena = { ...managed, id: 'other-arena', host: '192.168.1.77' };
    const available = [...apps, secondArena];
    const before = transportPackets('bpm', 120, available);
    const release = registerTransportOwner(a => a.preset === 'resolume' && a.host === managed.host);
    try {
      const during = transportPackets('bpm', 120, available);
      expect(during).toEqual(before.filter(p => !(p.host === managed.host && p.address === managed.addr.bpm)));
      expect(during.some(p => p.host === secondArena.host && p.address === managed.addr.bpm)).toBe(true);
    } finally { release(); }
    expect(transportPackets('bpm', 120, available)).toEqual(before);
  });
  it('follows tempo boundaries, loop returns and playback rate without repeating unchanged BPM', () => {
    const previous = E.A;
    E.A = { beatDur: 0.5, tempoMap: [{ start: 0, bpm: 120 }, { start: 10, bpm: 90 }] } as Analysis;
    const previousRate = useTransport.getState().rateV;
    useTransport.setState({ rateV: 100 });
    on(['tapp_td']);
    const stop = startTransportOut();
    try {
      transportOutTick(9, true); transportOutTick(10, true); transportOutTick(11, true);
      transportOutTick(2, true);
      useTransport.setState({ rateV: 150 }); transportOutTick(12, true);
      expect(sent.flat().filter((p) => p.address.endsWith('/bpm')).map((p) => p.args[0])).toEqual([120, 90, 120, 135]);
    } finally { stop(); E.A = previous; useTransport.setState({ rateV: previousRate }); }
  });
  it('starts with every app off and presets that fill the addresses', () => {
    expect(defaultTransportApps().every((a) => !a.on)).toBe(true);
    expect(transportPackets('play')).toEqual([]);
    expect(TRANSPORT_PRESETS.generic.addr.play).toBe('/strukture/transport/play');
    expect(TRANSPORT_PRESETS.disguise.addr.play).toBe('/d3/showcontrol/play');
    expect(TRANSPORT_PRESETS.resolume.addr.bpm).toBe('/composition/tempocontroller/tempo');
    expect(TRANSPORT_PRESETS.lightact.addr).toEqual({ play: '/la/playctrl/timeline/1/play', pause: '/la/playctrl/timeline/1/pause', stop: '/la/playctrl/timeline/1/stop', seek: '', time: '', bpm: '', song: '', layer: '' });
    expect(defaultTransportApps().find((a) => a.id === 'tapp_notch')?.preset).toBe('notch');
    expect(defaultTransportApps().find((a) => a.id === 'tapp_lightact')?.preset).toBe('lightact');
  });

  it('LightAct: timeline-numbered addresses with an int argument on every message, no seek / time', () => {
    expect(lightactAddr(2).play).toBe('/la/playctrl/timeline/2/play');
    expect(lightactTimeline(lightactAddr(7))).toBe('7');
    expect(lightactTimeline({ ...lightactAddr(7), play: '/custom/play' })).toBeNull();
    on(['tapp_lightact'], { addr: lightactAddr(2) });
    expect(transportPackets('play')).toEqual([{ host: '10.0.1.50', port: 8010, address: '/la/playctrl/timeline/2/play', args: [1] }]);
    expect(transportPackets('pause')[0].address).toBe('/la/playctrl/timeline/2/pause');
    expect(transportPackets('stop')[0].args).toEqual([1]);
    expect(transportPackets('seek', 12)).toEqual([]);
    expect(transportPackets('time', 12)).toEqual([]);
  });

  it('per-song address overrides win over the timeline template; empty = not sent; a full cue address goes verbatim', () => {
    const i = useApp.getState().addSong({ name: 'Edited', dur: 100, bpm: 120, nEv: 0, source: '' });
    const id = useApp.getState().songs[i].id;
    useApp.setState({ activeSong: i });
    on(['tapp_lightact'], { perSong: true, addr: lightactAddr(SONG_TOKEN), songValues: { [id]: '2' }, songAddr: { [id]: { play: '/my/renamed/play', stop: '' } } });
    expect(transportPackets('play')[0].address).toBe('/my/renamed/play');
    expect(transportPackets('pause')[0].address).toBe('/la/playctrl/timeline/2/pause');   // no override: the template
    expect(transportPackets('stop')).toEqual([]);                                          // '' = not sent
    const app = useSettings.getState().set.transportApps.find((a) => a.id === 'tapp_lightact')!;
    expect(songActionAddr(app, id, 'play', '2')).toBe('/my/renamed/play');
    expect(songActionAddr(app, id, 'playloop', '2')).toBe('/la/playctrl/timeline/2/playloop');
    expect(songActionAddr(app, id, 'playloop', '')).toBe('');
    expect(lightactCueAddr('/la/playctrl/cue/renamed')).toBe('/la/playctrl/cue/renamed');
    useApp.setState({ songs: [], activeSong: -1 });
  });

  it('LightAct cue triggers fire once as the playhead crosses their time, not on a seek past them, never while TC CHASE', () => {
    const i = useApp.getState().addSong({ name: 'Cued', dur: 100, bpm: 120, nEv: 0, source: '' });
    const id = useApp.getState().songs[i].id;
    useApp.setState({ activeSong: i });
    on(['tapp_lightact'], { perSong: true, addr: lightactAddr(SONG_TOKEN), songValues: { [id]: '2' }, songCues: { [id]: [{ id: 'c1', cue: '83.69.67', at: 10, name: 'Verse' }, { id: 'c2', cue: ' 1.2.3 ', at: 20 }, { id: 'c3', cue: '', at: 30 }, { id: 'c0', cue: '9.9.9', at: 0, name: 'Go' }] } });
    expect(lightactCueAddr('83.69.67')).toBe('/la/playctrl/cue/83.69.67');
    expect(lightactActionAddr('2', 'playloop')).toBe('/la/playctrl/timeline/2/playloop');
    expect(cueTriggerPackets(9.9, 10).packets.map((p) => p.address)).toEqual(['/la/playctrl/cue/83.69.67']);
    expect(cueTriggerPackets(9.9, 10).packets[0].args).toEqual([1]);
    expect(cueTriggerPackets(10, 10.5).packets).toEqual([]);                       // already fired
    expect(cueTriggerPackets(5, 35).packets.map((p) => p.address)).toEqual(['/la/playctrl/cue/83.69.67', '/la/playctrl/cue/1.2.3']); // an empty id is never sent
    on(['tapp_lightact'], { chase: true });
    expect(cueTriggerPackets(9.9, 10).packets).toEqual([]);
    on(['tapp_lightact'], { chase: false });
    // through the tick: armed on the first tick, fired on the crossing, re-armed after a seek
    sent = [];
    resetCueTriggers();
    transportOutTick(9, true);
    transportOutTick(9.5, true);
    transportOutTick(10.1, true);
    transportOutTick(10.2, true);
    expect(sent.flat().map((p) => p.address)).toEqual(['/la/playctrl/cue/83.69.67']);
    sent = [];
    resetCueTriggers();                                                            // a seek past cue 2 does not fire it
    transportOutTick(25, true);
    transportOutTick(25.1, true);
    expect(sent).toEqual([]);
    transportOutTick(2, false);                                                    // paused: nothing, and re-armed
    transportOutTick(19.9, true);
    transportOutTick(20, true);
    expect(sent.flat().map((p) => p.address)).toEqual(['/la/playctrl/cue/1.2.3']);
    sent = [];
    resetCueTriggers();                                                            // play from the top: the cue at 0:00.00 fires
    transportOutTick(0, true);
    transportOutTick(0.02, true);
    expect(sent.flat().map((p) => p.address)).toEqual(['/la/playctrl/cue/9.9.9']);
    useApp.setState({ songs: [], activeSong: -1 });
  });

  it('TC CHASE mutes every transport message to that app (a command during chase puts LightAct into Ignoring TC)', () => {
    on(['tapp_lightact'], { chase: true });
    expect(transportPackets('play')).toEqual([]);
    expect(transportPackets('stop')).toEqual([]);
    expect(transportPackets('pause')).toEqual([]);
    on(['tapp_lightact'], { chase: false });
    expect(transportPackets('play')).toHaveLength(1);
  });

  it('PER-SONG: {song} takes the active song\'s value; songs without one are not sent', () => {
    const i = useApp.getState().addSong({ name: 'Opener', dur: 100, bpm: 120, nEv: 0, source: '' });
    const id = useApp.getState().songs[i].id;
    useApp.setState({ activeSong: i });
    on(['tapp_lightact'], { perSong: true, addr: lightactAddr(SONG_TOKEN), songValues: { [id]: '7' } });
    expect(transportPackets('play')[0].address).toBe('/la/playctrl/timeline/7/play');
    expect(transportPackets('stop', undefined, undefined, id)[0].address).toBe('/la/playctrl/timeline/7/stop');
    expect(transportPackets('play', undefined, undefined, 'song_other')).toEqual([]);
    on(['tapp_lightact'], { songValues: {} });
    expect(transportPackets('play')[0].address).toBe('/la/playctrl/timeline/opener/play'); // no value → the song's name token
    expect(songAddressToken('Bend and Break')).toBe('bendandbreak');
    expect(songAddressToken('INTRO LOVE LOVE_TC_01000000')).toBe('introlovelove');
    expect(songAddressToken('STRATA_TC_01150000')).toBe('strata');
    expect(songAddressToken('74 - Giant Love parade v1')).toBe('74-giantloveparadev1');
    expect(resolveSongAddress('/x/{song}/y', { songValues: {} }, 'a', 'tok')).toBe('/x/tok/y');
    expect(resolveSongAddress('/x/{song}/y', { songValues: { a: 'Z' } }, 'a', 'tok')).toBe('/x/Z/y');   // a typed value wins
    expect(resolveSongAddress('/x/{song}/y', { songValues: {} }, 'a', '')).toBe('');                  // neither → not sent
    expect(resolveSongAddress('/x/{song}/y', { songValues: { a: 'Z' } }, 'a')).toBe('/x/Z/y');
    expect(resolveSongAddress('/plain', { songValues: {} }, 'a')).toBe('/plain');
    useSettings.getState().setTransportPerSong('tapp_lightact', true);
    expect(useSettings.getState().set.transportApps.find((a) => a.id === 'tapp_lightact')!.addr.play).toBe('/la/playctrl/timeline/{song}/play');
    useSettings.getState().setTransportPerSong('tapp_lightact', false);
    expect(useSettings.getState().set.transportApps.find((a) => a.id === 'tapp_lightact')!.addr.play).toBe('/la/playctrl/timeline/1/play');
  });

  it('builds one packet per enabled app with the preset argument conventions', () => {
    on(['tapp_td', 'tapp_d3', 'tapp_resolume', 'tapp_qlab']);
    const play = transportPackets('play');
    expect(play.map((p) => `${p.host}:${p.port}${p.address}`)).toEqual([
      '127.0.0.1:9000/strukture/transport/play', '10.0.1.24:7000/composition/tempocontroller/play', '10.0.1.60:7401/d3/showcontrol/play', '127.0.0.1:53000/go',
    ]);
    expect(play[0].args).toEqual([1]);             // generic + resolume carry int 1
    expect(play[2].args).toEqual([]);              // d3 and QLab take no argument
    expect(play[3].args).toEqual([]);
    const seek = transportPackets('seek', 12.5);
    expect(seek).toHaveLength(1);                  // only the generic schema has a seek address
    expect(seek[0].args).toEqual([12.5]);
    const bpm = transportPackets('bpm', 128);
    expect(bpm.find((p) => p.address.includes('tempocontroller'))!.args[0]).toBeCloseTo((128 - 20) / 480);
    expect(bpm.find((p) => p.address.startsWith('/strukture'))!.args).toEqual([128]);
    expect(transportArgs('generic', 'song', 'Intro')).toEqual(['Intro']);
    // streamed time only goes to apps that asked for it
    expect(transportPackets('time', 3)).toEqual([]);
    on(['tapp_td'], { streamTime: true });
    expect(transportPackets('time', 3)).toHaveLength(1);
  });

  it('PER-SONG: a song change stops the previous song\'s timeline, never the new one, and starts the new one if the show keeps running', async () => {
    const a = useApp.getState().addSong({ name: 'A', dur: 100, bpm: 120, nEv: 0, source: '' });
    const b = useApp.getState().addSong({ name: 'B', dur: 100, bpm: 120, nEv: 0, source: '' });
    const ida = useApp.getState().songs[a].id;
    const idb = useApp.getState().songs[b].id;
    useApp.setState({ activeSong: a });
    on(['tapp_lightact'], { perSong: true, addr: lightactAddr(SONG_TOKEN), songValues: { [ida]: '3', [idb]: '4' } });
    const tick = () => new Promise((r) => setTimeout(r, 0));
    const addrs = () => sent.flat().map((p) => p.address);
    const stop = startTransportOut();
    play();
    await tick();
    expect(addrs()).toContain('/la/playctrl/timeline/3/play');
    sent = [];
    // FOLLOW (or a click) switches the song: the transport pauses and B becomes active in the same task
    pause();
    useApp.setState({ activeSong: b });
    await tick();
    expect(addrs()).toEqual(['/la/playctrl/timeline/3/stop']);         // timeline 3 stops; timeline 4 is left alone
    sent = [];
    play();
    await tick();
    expect(addrs()).toEqual(['/la/playctrl/timeline/4/play']);         // LightAct has no seek: play only
    sent = [];
    useApp.setState({ activeSong: a });                                  // switch while the show keeps running
    await tick();
    expect(addrs()).toEqual(['/la/playctrl/timeline/4/stop', '/la/playctrl/timeline/3/play']);
    sent = [];
    seekTo(5);
    await tick();
    pause();
    await tick();
    expect(addrs()).toEqual(['/la/playctrl/timeline/3/pause']);        // only the running song's timeline pauses
    sent = [];
    useApp.setState({ activeSong: b });                                  // a switch while stopped sends nothing to LightAct
    await tick();
    expect(addrs()).toEqual([]);
    play();                                                              // LightAct draws a paused timeline over the one that plays: it stops now
    await tick();
    expect(addrs()).toEqual(['/la/playctrl/timeline/3/stop', '/la/playctrl/timeline/4/play']);
    pause();
    useApp.setState({ activeSong: a });
    await tick();
    useApp.setState({ activeSong: b });
    await tick();
    sent = [];
    play();                                                              // ... but never the song that plays again itself
    await tick();
    expect(addrs()).toEqual(['/la/playctrl/timeline/4/play']);
    stop();
    useApp.setState({ songs: [], activeSong: -1 });
  });

  it('PER-SONG: a paused song is stopped for the next one in LightAct only, on its own timeline, and never under TC CHASE', async () => {
    const [a, b] = ['A', 'B'].map((name) => useApp.getState().addSong({ name, dur: 100, bpm: 120, nEv: 0, source: '' }));
    const tick = () => new Promise((r) => setTimeout(r, 0));
    const pausedThenNext = async () => {
      useApp.setState({ activeSong: a }); play(); await tick(); seekTo(5); await tick(); pause(); await tick();
      useApp.setState({ activeSong: b }); await tick(); sent = [];
      play(); await tick();
      const out = sent.flat().map((p) => p.address); seekTo(5); await tick(); pause(); await tick(); useApp.setState({ activeSong: a }); await tick(); play(); await tick(); pause(); await tick();
      return out.filter((x) => x.endsWith('/stop'));
    };
    const stop = startTransportOut();
    on(['tapp_lightact'], { perSong: true, addr: lightactAddr(SONG_TOKEN) });
    expect(await pausedThenNext()).toEqual(['/la/playctrl/timeline/a/stop']);
    on(['tapp_lightact'], { perSong: true, addr: lightactAddr('1') });      // one timeline for the whole show
    expect(await pausedThenNext()).toEqual([]);
    on(['tapp_lightact'], { perSong: true, addr: lightactAddr(SONG_TOKEN), chase: true });
    expect(await pausedThenNext()).toEqual([]);
    on(['tapp_td'], { perSong: true, addr: { play: '/td/{song}/play', stop: '/td/{song}/stop' } });
    expect(await pausedThenNext()).toEqual([]);
    stop();
    useApp.setState({ songs: [], activeSong: -1 });
  });

  it('mirrors play, pause and seek from the transport (one seek for a seek while playing)', async () => {
    on(['tapp_td']);
    const tick = () => new Promise((r) => setTimeout(r, 0));
    const stop = startTransportOut();
    play();
    await tick();
    const addrs = () => sent.flat().map((p) => p.address);
    expect(addrs()).toContain('/strukture/transport/play');
    expect(addrs()).toContain('/strukture/transport/seek');      // position is sent before play
    sent = [];
    seekTo(5);                                                    // pause + play inside one call
    await tick();
    expect(addrs()).toEqual(['/strukture/transport/seek']);
    expect(sent[0][0].args[0]).toBeCloseTo(5, 1);
    sent = [];
    pause();
    await tick();
    expect(addrs()).toEqual(['/strukture/transport/pause']);
    stop();
    sent = [];
    play();
    await tick();
    expect(sent).toEqual([]);                                     // unsubscribed
    expect(useTransport.getState().playing).toBe(true);
    expect(sendTransport('stop')).toBe(1);
  });

  it('Notch: play / pause as OSC true, stop = pause then reset, seek as a typed float, the layer from the PER-SONG value', () => {
    const i = useApp.getState().addSong({ name: 'Opener', dur: 100, bpm: 120, nEv: 0, source: '' });
    const id = useApp.getState().songs[i].id;
    useApp.setState({ activeSong: i });
    on(['tapp_notch'], { perSong: true, songValues: { [id]: '2' } });
    expect(transportPackets('play')).toEqual([{ host: '10.0.1.40', port: 9001, address: '/notch/transport/play', args: [1] }]);   // 1 by default, as TouchDesigner sends it
    expect(transportPackets('pause')[0].args).toEqual([1]);
    expect(transportPackets('stop').map((p) => [p.address, p.args])).toEqual([['/notch/transport/pause', [1]], ['/notch/transport/reset', [1]]]);
    on(['tapp_notch'], { bools: 'osc' });                                  // OSC BOOLEANS: the true type tag
    expect(transportPackets('play')[0].args).toEqual([true]);
    expect(transportPackets('stop').map((p) => p.args)).toEqual([[true], [true]]);
    on(['tapp_notch'], { bools: 'int' });
    expect(transportPackets('seek', 12)).toEqual([{ host: '10.0.1.40', port: 9001, address: '/notch/transport/time', args: [{ f: 12 }] }]);
    expect(transportPackets('time', 3)).toEqual([]);                       // the streamed position is opt-in
    on(['tapp_notch'], { streamTime: true });
    expect(transportPackets('time', 3)[0].args).toEqual([{ f: 3 }]);
    expect(transportPackets('layer')).toEqual([{ host: '10.0.1.40', port: 9001, address: '/notch/transport/layer', args: [2] }]);
    expect(transportPackets('layer', undefined, undefined, 'song_other')).toEqual([]);   // no index typed for that song
    on(['tapp_notch'], { songValues: { [id]: 'two' } });
    expect(transportPackets('layer')).toEqual([]);                          // not a number: Notch keeps its layer
    expect(transportPackets('bpm', 120)).toEqual([]);                       // Notch has no tempo address
    expect(transportPackets('song', 'Opener')).toEqual([]);
    // the generic preset is untouched: int 1 and plain numbers
    on(['tapp_td']);
    expect(transportPackets('play').find((p) => p.host === '127.0.0.1')!.args).toEqual([1]);
    expect(transportPackets('seek', 12).find((p) => p.host === '127.0.0.1')!.args).toEqual([12]);
  });

  it('a project saved before the Notch preset: an untouched Generic Notch row moves to it on load, edited rows and other apps stay', () => {
    const generic = { ...TRANSPORT_PRESETS.generic.addr } as Record<string, string>;
    delete generic.layer;   // the field did not exist yet
    const old = { ...defaultSettings(), transportApps: [
      { id: 'tapp_notch', on: true, name: 'Notch', preset: 'generic', host: '192.168.2.100', port: '9001', addr: generic, streamTime: false },
      { id: 'tapp_x', on: true, name: 'Notch media server', preset: 'generic', host: '10.0.0.9', port: '9002', addr: { ...generic, play: '/my/play' }, streamTime: false },
      { id: 'tapp_td', on: true, name: 'TouchDesigner', preset: 'generic', host: '127.0.0.1', port: '9000', addr: generic, streamTime: false },
    ] as never };
    useSettings.getState().replace(old);
    const apps = useSettings.getState().set.transportApps;
    const notch = apps.find((a) => a.id === 'tapp_notch')!;
    expect(notch.preset).toBe('notch');
    expect(notch.addr.play).toBe('/notch/transport/play');
    expect(notch.host).toBe('192.168.2.100');               // host, port and on survive
    expect(notch.on).toBe(true);
    expect(apps.find((a) => a.id === 'tapp_x')!.preset).toBe('generic');   // hand-edited addresses: untouched
    expect(apps.find((a) => a.id === 'tapp_x')!.addr.play).toBe('/my/play');
    expect(apps.find((a) => a.id === 'tapp_td')!.preset).toBe('generic');
    expect(apps.find((a) => a.id === 'tapp_td')!.addr.layer).toBe('');    // the new field is filled in
    expect(transportPackets('play').map((p) => p.address).sort()).toEqual(['/my/play', '/notch/transport/play', '/strukture/transport/play']);
  });
});
