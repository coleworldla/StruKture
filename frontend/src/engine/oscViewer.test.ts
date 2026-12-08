import { beforeEach, describe, expect, it } from 'vitest';
import { viewerSnapshot } from './oscViewer';
import { activeMappings, addMapping, DEFAULT_MAPPINGS, setMappings, setRouteArgType, updateMapping } from './routing';
import { lastTransportPackets, sendTransport, setTransportSender } from './transportOut';
import { E } from './state';
import { defaultSettings, useSettings } from '@/settings/settings';

interface Snap { routes: { address: string; host: string; port: number; kind: string; song: string; type: string }[]; transport: { address: string; app: string; args: unknown[] }[]; destinations: { name: string; host: string; port: number }[]; song: string; playing: boolean }

beforeEach(() => {
  useSettings.getState().replace(defaultSettings());
  setMappings(DEFAULT_MAPPINGS());
  lastTransportPackets.clear();
  E.songId = null;
});

describe('network OSC viewer snapshot [0.17.35]', () => {
  it('lists the active enabled routes with their destination, every-song routes marked "all"', () => {
    const snap = viewerSnapshot() as unknown as Snap;
    const on = activeMappings().filter((m) => m.on);
    expect(snap.routes).toHaveLength(on.length);
    for (const r of snap.routes) { expect(r.address).toBeTruthy(); expect(r.song).toBe('all'); }
    const osc = snap.routes.find((r) => r.kind === 'OSC')!;
    expect(osc.host).toBeTruthy();                       // destFor resolved the target to a host
    expect(osc.port).toBeGreaterThan(0);
    expect(snap.destinations.length).toBeGreaterThan(0);
    expect(snap.playing).toBe(false);
  });

  it('every route carries the OSC type it is sent as: f by default, i once INT is chosen, none for MIDI / DMX', () => {
    const first = activeMappings().find((m) => m.on && m.kind === 'OSC')!;
    let snap = viewerSnapshot() as unknown as Snap;
    expect(snap.routes.filter((r) => r.kind === 'OSC').every((r) => r.type === 'f')).toBe(true);
    expect(snap.routes.filter((r) => r.kind !== 'OSC').every((r) => r.type === '')).toBe(true);
    setRouteArgType(first.id, 'i');
    snap = viewerSnapshot() as unknown as Snap;
    expect(snap.routes.find((r) => r.address === first.addr)!.type).toBe('i');
  });

  it('a route pinned to another song is not on the page; the last transport packet per app is', () => {
    E.songId = 'song-a';
    const m = addMapping();                              // pinned to song-a
    updateMapping(m.id, { addr: '/only/a' });
    expect((viewerSnapshot() as unknown as Snap).routes.some((r) => r.address === '/only/a')).toBe(true);
    E.songId = 'song-b';
    expect((viewerSnapshot() as unknown as Snap).routes.some((r) => r.address === '/only/a')).toBe(false);

    const set = useSettings.getState().set;
    useSettings.getState().replace({ ...set, transportApps: set.transportApps.map((a) => (a.id === 'tapp_td' ? { ...a, on: true, host: '10.0.0.5' } : a)) });
    setTransportSender(() => undefined);
    sendTransport('play');
    setTransportSender(null);
    const snap = viewerSnapshot() as unknown as Snap;
    const play = snap.transport.find((t) => t.address.endsWith('/play'));
    expect(play).toBeTruthy();
    expect(play!.app).toBeTruthy();
    expect(play!.args).toEqual([1]);
  });
});
