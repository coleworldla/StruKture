import { beforeEach, describe, expect, it } from 'vitest';
import { OSC_SOURCE_ARENA, oscCommands, oscCommandsText, oscSources, sourceMatches, transportHint } from './oscCommands';
import { DEFAULT_MAPPINGS, mappings, setMappings, setRouteArgType } from './routing';
import { RT_LANES } from './realtime';
import { E } from './state';
import { defaultSettings, useSettings } from '@/settings/settings';
import { useApp, type Song } from '@/store/app';
import { lightactAddr, SONG_TOKEN, type TransportApp } from '@/settings/transportPresets';

beforeEach(() => {
  useSettings.getState().replace(defaultSettings());
  setMappings(DEFAULT_MAPPINGS());
  E.songId = null;
});

const on = (ids: string[], patch: Partial<TransportApp> = {}) => {
  const set = useSettings.getState().set;
  useSettings.getState().replace({ ...set, transportApps: set.transportApps.map((a) => (ids.includes(a.id) ? { ...a, on: true, ...patch } : a)) });
};

describe('OSC COMMANDS — every address StruKture sends [0.17.36]', () => {
  it('lists the routes with their destinations, the transport apps (off by default) and the realtime lanes', () => {
    const cmds = oscCommands();
    const routes = cmds.filter((c) => c.group === 'route');
    expect(routes).toHaveLength(DEFAULT_MAPPINGS().length);
    const osc = routes.find((c) => c.kind === 'OSC')!;
    expect(osc.host).toBeTruthy();
    expect(osc.hint).toBe('float 0–1');
    setRouteArgType(mappings().find((m) => m.kind === 'OSC')!.id, 'i');  // the INT chip shows in the list
    expect(oscCommands().find((c) => c.group === 'route' && c.kind === 'OSC')!.hint).toContain('int 0 / 1');
    expect(osc.song).toBe('every song');
    expect(routes.find((c) => c.kind === 'MIDI')!.hint).toContain('MIDI CC');
    const rt = cmds.filter((c) => c.group === 'realtime');
    expect(rt).toHaveLength(RT_LANES.length);
    expect(rt[0].on).toBe(false);                                     // Publish all realtime lanes is off by default
    expect(rt.map((c) => c.address)).toContain('/strukture/realtime/energy');
    expect(cmds.some((c) => c.group === 'transport' && c.address === '/strukture/transport/play' && c.app === 'TouchDesigner' && !c.on)).toBe(true);
    expect(oscCommandsText(rt).split('\n')).toHaveLength(RT_LANES.length);
  });

  it('transport commands resolve per app and per song, with what each carries', () => {
    useApp.setState({ songs: [{ id: 's1', name: 'Opener' } as Song, { id: 's2', name: 'Closer' } as Song], activeSong: 0 });
    E.songId = 's1';
    on(['tapp_td'], { streamTime: true });
    on(['tapp_notch'], { bools: 'osc', perSong: true, songValues: { s1: '2' } });
    // PER-SONG in Settings rewrites the LightAct addresses to the {song} template; the test does it by hand
    on(['tapp_lightact'], { perSong: true, addr: lightactAddr(SONG_TOKEN), songValues: { s1: '3', s2: '4' }, songCues: { s1: [{ id: 'c1', cue: '1.2.3', at: 65, name: 'Drop' }] } });
    const cmds = oscCommands();
    const td = cmds.filter((c) => c.app === 'TouchDesigner');
    expect(td.find((c) => c.address === '/strukture/transport/play')).toMatchObject({ hint: 'int 1', on: true, host: '127.0.0.1', port: 9000, song: 'every song' });
    expect(td.find((c) => c.address === '/strukture/transport/time')).toMatchObject({ hint: 'float seconds · streamed while playing', on: true });
    const notch = cmds.filter((c) => c.app === 'Notch');
    expect(notch.find((c) => c.address === '/notch/transport/play')!.hint).toBe('OSC true');
    expect(notch.find((c) => c.address === '/notch/transport/layer')).toMatchObject({ song: 'Opener', hint: 'int 2 (the PER-SONG value)' });
    expect(notch.filter((c) => c.address === '/notch/transport/layer')).toHaveLength(1);   // Closer has no layer typed
    const la = cmds.filter((c) => c.app === 'LightAct');
    expect(la.find((c) => c.address === '/la/playctrl/timeline/3/play')).toMatchObject({ song: 'Opener', on: true });
    expect(la.find((c) => c.address === '/la/playctrl/timeline/4/play')).toMatchObject({ song: 'Closer' });
    expect(la.find((c) => c.group === 'cue')).toMatchObject({ address: '/la/playctrl/cue/1.2.3', song: 'Opener', label: 'LightAct · CUE Drop at 1:05', hint: 'int 1 when the playhead reaches it' });
    on(['tapp_lightact'], { chase: true });                            // TC CHASE: nothing goes to it
    expect(oscCommands().filter((c) => c.app === 'LightAct').every((c) => !c.on)).toBe(true);
    useApp.setState({ songs: [], activeSong: 0 });
    E.songId = null;
  });

  it('the SOURCE dropdown: one app shows its transport, cues, the routes aimed at it and the lanes going to its host', () => {
    useApp.setState({ songs: [{ id: 's1', name: 'Opener' } as Song], activeSong: 0 });
    E.songId = 's1';
    on(['tapp_notch'], { host: '10.0.1.40' });
    const set = useSettings.getState().set;
    useSettings.getState().replace({ ...set, natOsc: true, dests: set.dests.map((d, i) => (i === 0 ? { ...d, on: true, host: '10.0.1.40', port: '9000' } : d)) });
    const apps = useSettings.getState().set.transportApps;
    const src = oscSources(apps);
    expect(src[0].v).toBe('outgoing');                                                     // live first
    expect(src[1]).toEqual({ v: 'all', name: 'STRUKTURE · everything it can send' });
    expect(src.some((s) => s.v === 'app:tapp_notch' && s.name === '→ Notch')).toBe(true);
    expect(src.some((s) => s.v === 'app:tapp_td' && s.name.endsWith('· off'))).toBe(true);
    expect(src[src.length - 1].v).toBe(OSC_SOURCE_ARENA);
    const all = oscCommands();
    const notch = all.filter((c) => sourceMatches(c, 'app:tapp_notch', apps));
    expect(notch.some((c) => c.group === 'transport' && c.address === '/notch/transport/play')).toBe(true);
    expect(notch.some((c) => c.group === 'route' && c.app === 'Notch')).toBe(true);          // the MIDI route aimed at Notch
    expect(notch.some((c) => c.group === 'transport' && c.app === 'TouchDesigner')).toBe(false);
    expect(notch.filter((c) => c.group === 'realtime')).toHaveLength(RT_LANES.length);      // the first destination is that host
    expect(all.filter((c) => sourceMatches(c, 'app:tapp_td', apps)).some((c) => c.group === 'realtime')).toBe(false);
    expect(all.every((c) => sourceMatches(c, 'all', apps))).toBe(true);
    expect(all.some((c) => sourceMatches(c, OSC_SOURCE_ARENA, apps))).toBe(false);
    useApp.setState({ songs: [], activeSong: 0 });
    E.songId = null;
  });

  it('tells what a command carries per preset', () => {
    expect(transportHint({ preset: 'disguise', streamTime: false }, 'play')).toBe('no arguments');
    expect(transportHint({ preset: 'resolume', streamTime: false }, 'bpm')).toContain('(bpm − 20) / 480');
    expect(transportHint({ preset: 'generic', streamTime: false }, 'time')).toContain('STREAM POSITION is off');
    expect(transportHint({ preset: 'notch', streamTime: false }, 'seek')).toBe('float seconds');
  });
});
