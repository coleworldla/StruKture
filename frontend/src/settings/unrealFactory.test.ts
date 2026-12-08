/**
 * The factory Unreal rows move off port 8000 [0.41.0] — Unreal Editor's own MCP server listens there — to 8100, with an
 * Unreal Editor row on 127.0.0.1 beside them: a project made before 0.41.0 gets them when it opens, only where the rows
 * are as the factory made them, once.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { defaultSettings, useSettings, type OscDest, type Settings } from './settings';
import { defaultTransportApps, migrateUnrealApps, migrateUnrealDests, newTransportApp, TRANSPORT_PRESETS, type TransportApp } from './transportPresets';
import { clearLog, logEntries } from '@/log/log';
import { destFor } from '@/engine/routing';

const OLD_DEST: OscDest = { on: false, name: 'Unreal nDisplay', host: '10.0.1.30', port: '8000' };
const OLD_APP = (): TransportApp => ({ ...newTransportApp('Unreal Engine', 'generic', '10.0.1.30', '8000'), id: 'tapp_ue' });
const older = (): Settings => {
  const s = defaultSettings();
  return { ...s, dests: s.dests.filter((d) => d.name !== 'Unreal Editor').map((d) => (d.name === 'Unreal nDisplay' ? { ...OLD_DEST } : d)), transportApps: s.transportApps.filter((a) => a.id !== 'tapp_ue_local').map((a) => (a.id === 'tapp_ue' ? OLD_APP() : a)) };
};
const moved = () => logEntries().filter((e) => e.msg.startsWith('the factory Unreal rows moved off port 8000'));

beforeEach(() => { clearLog(); });

describe('the factory Unreal rows', () => {
  it('a fresh project has them on 8100, off, with Unreal Editor on this computer', () => {
    const d = defaultSettings().dests;
    const i = d.findIndex((x) => x.name === 'Unreal nDisplay');
    expect(d.slice(i, i + 2)).toEqual([{ on: false, name: 'Unreal nDisplay', host: '10.0.1.30', port: '8100' }, { on: false, name: 'Unreal Editor', host: '127.0.0.1', port: '8100' }]);
    const apps = defaultTransportApps();
    const j = apps.findIndex((a) => a.id === 'tapp_ue');
    expect(apps[j]).toMatchObject({ name: 'Unreal Engine', host: '10.0.1.30', port: '8100', on: false, preset: 'generic' });
    expect(apps[j + 1]).toMatchObject({ id: 'tapp_ue_local', name: 'Unreal Editor', host: '127.0.0.1', port: '8100', on: false, preset: 'generic', addr: TRANSPORT_PRESETS.generic.addr });
  });

  it('an older project\'s untouched rows move, with one LOG line, once', () => {
    useSettings.getState().replace(older());
    const s = useSettings.getState().set;
    expect(s.dests.filter((d) => d.name.startsWith('Unreal'))).toEqual([{ on: false, name: 'Unreal nDisplay', host: '10.0.1.30', port: '8100' }, { on: false, name: 'Unreal Editor', host: '127.0.0.1', port: '8100' }]);
    expect(s.transportApps.filter((a) => a.id.startsWith('tapp_ue')).map((a) => [a.id, a.host, a.port])).toEqual([['tapp_ue', '10.0.1.30', '8100'], ['tapp_ue_local', '127.0.0.1', '8100']]);
    expect(moved()).toHaveLength(1);
    expect(moved()[0].msg).toBe('the factory Unreal rows moved off port 8000 (Unreal Editor uses it for its own MCP server) to 8100, and an Unreal Editor row on 127.0.0.1 was added — all off');
    useSettings.getState().replace(useSettings.getState().set);
    expect(moved()).toHaveLength(1);
    useSettings.getState().replace(defaultSettings());
    expect(moved()).toHaveLength(1);
  });

  it('leaves an edited row alone: another host, another port, switched on, other addresses', () => {
    const edits: Partial<OscDest>[] = [{ host: '10.0.1.31' }, { port: '9000' }, { on: true }, { name: 'Unreal Wall' }];
    for (const e of edits) expect(migrateUnrealDests([{ ...OLD_DEST, ...e }])).toEqual({ list: [{ ...OLD_DEST, ...e }], changed: false });
    const apps: Partial<TransportApp>[] = [{ host: '10.0.1.31' }, { port: '9001' }, { on: true }, { addr: { ...TRANSPORT_PRESETS.generic.addr, play: '/ue/play' } }, { preset: 'custom' }];
    for (const e of apps) expect(migrateUnrealApps([{ ...OLD_APP(), ...e }]).changed).toBe(false);
  });

  it('leaves a row alone whose other settings were set — the user uses it (an nDisplay may listen on 8000)', () => {
    const dests: Partial<OscDest>[] = [{ rateHz: 60 }, { allLevel: 'all' }, { timestamp: true }];
    for (const e of dests) expect([e, migrateUnrealDests([{ ...OLD_DEST, ...e }]).changed]).toEqual([e, false]);
    // set back to nothing: still the factory's row
    for (const e of [{ rateHz: 0 }, { allLevel: '' }, { timestamp: false }] as Partial<OscDest>[]) expect([e, migrateUnrealDests([{ ...OLD_DEST, ...e }]).changed]).toEqual([e, true]);
    const apps: Partial<TransportApp>[] = [
      { streamTime: true }, { bools: 'osc' }, { perSong: true }, { chase: true }, { songValues: { song_a: '3' } },
      { songAddr: { song_a: { play: '/ue/a/play' } } }, { songCues: { song_a: [{ id: 'c1', cue: '1.2.3', at: 4 }] } },
    ];
    for (const e of apps) expect([e, migrateUnrealApps([{ ...OLD_APP(), ...e }]).changed]).toEqual([e, false]);
    for (const e of [{ streamTime: false }, { bools: 'int' }, { songValues: {} }, { songValues: { song_a: '' } }] as Partial<TransportApp>[]) {
      expect([e, migrateUnrealApps([{ ...OLD_APP(), ...e }]).changed]).toEqual([e, true]);
    }
  });

  it('adds no second Unreal Editor row, and is idempotent', () => {
    const withEditor = [{ ...OLD_DEST }, { on: true, name: 'Unreal Editor', host: '127.0.0.1', port: '9100' }];
    expect(migrateUnrealDests(withEditor).list).toEqual([{ ...OLD_DEST, port: '8100' }, { on: true, name: 'Unreal Editor', host: '127.0.0.1', port: '9100' }]);
    const once = migrateUnrealDests([OLD_DEST]).list;
    expect(migrateUnrealDests(once)).toEqual({ list: once, changed: false });
    const a = migrateUnrealApps([OLD_APP()]).list;
    expect(a.map((x) => x.id)).toEqual(['tapp_ue', 'tapp_ue_local']);
    expect(migrateUnrealApps(a).changed).toBe(false);
  });

  it('destFor("Unreal Engine") still finds an Unreal row once one is on', () => {
    useSettings.getState().replace(defaultSettings());
    useSettings.setState((s) => ({ set: { ...s.set, dests: s.set.dests.map((d) => (d.name === 'Unreal nDisplay' ? { ...d, on: true } : d)) } }));
    expect(destFor('Unreal Engine')).toMatchObject({ name: 'Unreal nDisplay', port: 8100, byName: true });
    useSettings.getState().replace(defaultSettings());
  });
});
