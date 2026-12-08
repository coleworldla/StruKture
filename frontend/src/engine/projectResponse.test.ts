import { beforeEach, describe, expect, it } from 'vitest';
import { loadProject, serializeProject } from './project';
import { defaultRouteResponse } from './routeResponse';
import { routeOutputValue, setMappings, useRouting } from './routing';
import { setFileStore } from '@/persist/fs';
import { MemoryFileStore } from '@/persist/fsMemory';
import { useApp } from '@/store/app';
import { usePrefs } from '@/persist/prefs';
import { logEntries } from '@/log/log';

beforeEach(() => {
  setFileStore(new MemoryFileStore());
  usePrefs.setState({ home: '/fixture', recent: [], lastProject: '' });
  useApp.setState({ songs: [], activeSong: 0 });
  setMappings([{ id: 'response', src: 'ENERGY', curve: 'energy', color: '#fff', target: 'Custom', kind: 'OSC', addr: '/energy', on: true, songId: null }]);
});
describe('project response persistence', () => {
  it('reopens a frozen response and compiles it before the first output', async () => {
    const f = serializeProject();
    f.strukture.mappings[0].response = { ...defaultRouteResponse(), invert: true, min: 0.2, max: 0.8 };
    await loadProject(f);
    expect(serializeProject().strukture.mappings[0].response).toEqual(f.strukture.mappings[0].response);
    expect(routeOutputValue(useRouting.getState().mappings[0], 0)).toBe(0.8);
  });
  it('drops a malformed response with a visible warning while loading the route', async () => {
    const f = serializeProject();
    f.strukture.mappings[0].response = { ...defaultRouteResponse(), deadband: 1 };
    const before = logEntries().length;
    await loadProject(f);
    expect(useRouting.getState().mappings[0].response).toBeUndefined();
    expect(useRouting.getState().mappings[0].addr).toBe('/energy');
    expect(logEntries().slice(before).some(x => JSON.stringify(x).includes('invalid RESPONSE'))).toBe(true);
  });
});
