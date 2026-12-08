/**
 * UNREAL BRIDGE's place in the app [0.41.0]: `show { unrealRow }` opens the panel at a row (what SHOW CHECK's Unreal
 * fixes point at), Settings › UNREAL BRIDGE is a tab `show` can open, and a song argument is read one way (songRef.ts).
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { handleMcpRequest } from './mcp';
import { useViewFocus } from './viewFocus';
import { resolveSongRef } from './songRef';
import { useApp } from '@/store/app';
import { usePrefs } from '@/persist/prefs';
import { hasPanel, PANEL_NAMES } from '@/dock/tree';
import { PANELS } from '@/panels/registry';
import { SETTINGS_TABS, SETTINGS_TITLES } from '@/settings/settings';

const call = async (name: string, args: Record<string, unknown> = {}) => {
  const r = (await handleMcpRequest('tools/call', { name, arguments: args })) as { content: { text: string }[]; isError: boolean };
  return { isError: r.isError, value: r.isError ? r.content[0].text : JSON.parse(r.content[0].text) };
};
const isOpen = (key: Parameters<typeof hasPanel>[1]) => { const d = useApp.getState().dock; return !!d.floats[key] || hasPanel(d.layout, key); };

beforeEach(() => {
  useApp.getState().choosePreset('STUDIO');
  usePrefs.setState({ mcpFollow: false });
  useViewFocus.setState({ unreal: null });
});

describe('UNREAL BRIDGE in the dock and Settings [0.41.0]', () => {
  it('is a panel and a Settings tab under its own name', () => {
    expect(PANEL_NAMES.unreal).toBe('UNREAL BRIDGE');
    expect(PANELS.unreal.title).toBe('UNREAL BRIDGE');
    expect(SETTINGS_TABS.map(([k]) => k as string)).toContain('unreal');
    expect(SETTINGS_TABS.find(([k]) => k === 'unreal')?.[1]).toBe('UNREAL BRIDGE');
    expect(SETTINGS_TITLES.unreal[0]).toBe('Unreal Bridge');
  });

  it('show { unrealRow } opens the panel at that row', async () => {
    expect(isOpen('unreal')).toBe(false);
    const r = (await call('show', { unrealRow: 'bake' })).value;
    expect(r).toMatchObject({ unrealRow: 'bake' });
    expect(isOpen('unreal')).toBe(true);
    expect(useViewFocus.getState().unreal).toEqual({ row: 'bake' });
    const again = (await call('show', { panel: 'UNREAL BRIDGE', unrealRow: 'live' })).value;
    expect(again.focused).toContain('unreal');
    expect(useViewFocus.getState().unreal).toEqual({ row: 'live' });
  });

  it('refuses a row it does not have, and names unrealRow among what it shows', async () => {
    const bad = await call('show', { unrealRow: 'audio' });
    expect(bad).toEqual({ isError: true, value: 'unrealRow must be one of connection, live, bindings, create, bake' });
    expect((await call('show', {})).value).toContain('unrealRow');
    expect(useViewFocus.getState().unreal).toBeNull();
  });

  it('show { settings: "unreal" } opens Settings › UNREAL BRIDGE', async () => {
    const r = (await call('show', { settings: 'unreal' })).value;
    expect(r).toMatchObject({ settings: 'unreal' });
  });
});

describe('a song argument [0.41.0]', () => {
  it('says what is missing in plain words', () => {
    useApp.setState({ songs: [], activeSong: 0 });
    expect(() => resolveSongRef('')).toThrow('no song is loaded — add one to the set list');
    expect(() => resolveSongRef('Miss You')).toThrow('no song matches "Miss You"');
  });
});
