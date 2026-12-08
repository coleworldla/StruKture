/**
 * Settings › WEB REMOTE [0.44.0]: the tab is listed and belongs to this computer (a STANDBY keeps it open), its rows in
 * order, the PIN hidden until SHOW PIN, every control's hover in the rendered tab (browser and desktop), the Port field
 * commits on blur, the alert token never printed, and `show { settings: 'remote' }`.
 */
import { createElement, act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SETTINGS_TABS, settingsRows, useSettings, type SettingsRow } from './settings';
import { SettingsOverlay } from './SettingsOverlay';
import { setPhoneAlertPrefs, setWebRemotePrefs, usePrefs } from '@/persist/prefs';
import { useApp } from '@/store/app';
import { clearLog, logEntries } from '@/log/log';
import { resetWebRemoteForTest, useWebRemote } from '@/engine/webRemote';
import { handleMcpRequest } from '@/engine/mcp';
import { STANDBY_OPEN_TABS } from '@/engine/standbyPolicy';
import { auditHoverHelp } from '@/shell/hoverHelpContent';

const rows = () => settingsRows('remote', useSettings.getState());
const row = <K extends SettingsRow['kind']>(label: string, kind?: K) => rows().find((r) => 'label' in r && r.label === label && (!kind || r.kind === kind)) as Extract<SettingsRow, { kind: K }>;
const lines = () => logEntries().map((e) => `${e.level} ${e.src}: ${e.msg}`);

function installHost(): void {
  window.__JUCE__ = {
    backend: {
      emitEvent: () => undefined,
      addEventListener: () => undefined,
      invoke: (name: string) => (name === 'netInterfaces' ? [] : name === 'webRemoteStatus' ? { ...useWebRemote.getState() } : null),
    },
  } as unknown as typeof window.__JUCE__;
}

beforeEach(() => {
  resetWebRemoteForTest();
  delete (window as { __JUCE__?: unknown }).__JUCE__;
  setWebRemotePrefs({ on: false, port: 47440, iface: 'all', ifaceName: '', allowRouted: false, access: 'view', secret: '' });
  setPhoneAlertPrefs({ on: false, server: 'https://ntfy.sh', topic: '', token: '', showCheck: true, backup: true, tcIn: false, tcOut: false });
  clearLog();
});
afterEach(() => { resetWebRemoteForTest(); delete (window as { __JUCE__?: unknown }).__JUCE__; });

describe('Settings › WEB REMOTE rows', () => {
  it('the tab is listed, and stays open on a STANDBY', () => {
    expect(SETTINGS_TABS.find((t) => t[0] === 'remote')?.[1]).toBe('WEB REMOTE');
    expect(STANDBY_OPEN_TABS).toContain('remote');
  });

  it('in order', () => {
    expect(rows().map((r) => ('label' in r ? `${r.kind}:${r.label}` : r.kind)).filter((x) => !x.startsWith('note:'))).toEqual([
      'head:WEB REMOTE — a phone or tablet shows the show and presses the big buttons',
      'toggle:Web remote', 'select:Network', 'text:Port', 'seg:Phones may', 'toggle:Allow routed phones',
      'status:Status', 'status:PIN', 'action:👁 SHOW PIN', 'action:↻ NEW PIN', 'status:Phones', 'action:✕ FORGET PHONES',
      'head:PHONE ALERTS — a push to your phone when the show needs you',
      'toggle:Phone alerts', 'text:Alert server', 'text:Topic', 'action:⚄ MAKE TOPIC', 'text:Access token',
      'toggle:SHOW CHECK turns NOT READY', 'toggle:BACKUP changes hands', 'toggle:Timecode input lost', 'toggle:Timecode out of sync', 'action:🔔 SEND TEST',
    ]);
    expect(row('Web remote', 'toggle').desc).toBe('runs in the desktop app');
  });

  it('the PIN is hidden until SHOW PIN', () => {
    useWebRemote.setState({ running: true, pin: '482913', port: 47440, address: '0.0.0.0' });
    expect(row('PIN', 'status').val).toBe('••• •••');
    row('👁 SHOW PIN', 'action').act();
    expect(row('PIN', 'status').val).toBe('482 913');
    expect(lines().join('\n')).not.toContain('482');
  });

  it('a topic and a token: checked, and the token never printed', () => {
    row('Topic', 'text').set('a b');
    expect(lines().at(-1)).toBe('warn remote: Settings › WEB REMOTE — topic not taken: letters, digits, - and _ only, at most 64');
    row('⚄ MAKE TOPIC', 'action').act();
    expect(usePrefs.getState().phoneAlerts.topic).toMatch(/^strukture-/);
    expect(rows().some((r) => r.kind === 'code' && r.label === 'Subscribe on the phone')).toBe(true);
    row('Access token', 'text').set('tk_secretsecret1234');
    expect(usePrefs.getState().phoneAlerts.token).toBe('tk_secretsecret1234');
    expect(lines().join('\n')).not.toContain('tk_secret');
    expect(row('Access token', 'text').desc).toContain('…1234');
    expect(row('Access token', 'text').val).toBe('');
    row('Access token', 'text').set('-');
    expect(usePrefs.getState().phoneAlerts.token).toBe('');
  });

  it('show { settings: "remote" } opens it', async () => {
    await handleMcpRequest('tools/call', { name: 'show', arguments: { settings: 'remote' } });
    expect(useApp.getState()).toMatchObject({ settingsOpen: true, stTab: 'remote' });
    useApp.getState().openSettings(false);
  });
});

describe('Settings › WEB REMOTE rendered', () => {
  let host: HTMLDivElement;
  let root: Root;
  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
  });
  afterEach(() => { act(() => root.unmount()); host.remove(); useApp.getState().openSettings(false); vi.unstubAllGlobals(); });

  it('every control says what it does, in the browser and the desktop app; the header says it is this computer\'s', async () => {
    useApp.setState({ settingsOpen: true, stTab: 'remote' });
    await act(async () => { root.render(createElement(SettingsOverlay)); });
    expect(host.textContent).toContain('These settings belong to this computer, not the project');
    expect(auditHoverHelp(host).map((x) => `${x.help.title}: ${x.help.description}`)).toEqual([]);
    installHost();
    useWebRemote.setState({ running: true, pin: '482913', port: 47440, address: '0.0.0.0', urls: ['http://192.168.1.5:47440/'], phones: [{ id: 'a', name: 'iPhone', address: '192.168.1.40', agoMs: 2000 }] });
    setPhoneAlertPrefs({ topic: 'strukture-abcdefghjkmn' });
    await act(async () => { root.render(createElement(SettingsOverlay)); });
    expect(host.textContent).toContain('http://192.168.1.5:47440/');
    expect(host.textContent).toContain('iPhone · 192.168.1.40 · 2 s ago');
    expect(host.textContent).not.toContain('482913');
    expect(auditHoverHelp(host).map((x) => `${x.help.title}: ${x.help.description}`)).toEqual([]);
  });

  it('the Port field commits on Enter, never per keystroke', async () => {
    useApp.setState({ settingsOpen: true, stTab: 'remote' });
    await act(async () => { root.render(createElement(SettingsOverlay)); });
    const field = [...host.querySelectorAll('.st-row')].find((r) => r.querySelector('.lbl')?.textContent === 'Port')!.querySelector('input')!;
    const type = (v: string) => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, v); field.dispatchEvent(new Event('input', { bubbles: true })); };
    act(() => field.focus());
    await act(async () => { type('4'); type('47'); type('474'); });
    expect(usePrefs.getState().webRemote.port).toBe(47440);
    await act(async () => { type('48010'); field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
    await vi.waitFor(() => expect(usePrefs.getState().webRemote.port).toBe(48010));
  });
});
