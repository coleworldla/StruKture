/**
 * Settings › BLENDER BRIDGE [0.72.0] — what a Blender on this computer needs comes first (the switch, the add-on), what
 * one on another computer needs is under its own heading; the masked token, the port refusals, every control's help.
 */
import { createElement } from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { goldenStatus, installBlenderHost, removeUnrealHost } from '@/test/unrealHost';
import { SETTINGS_TABS, settingsRows, useSettings, type SettingsRow } from './settings';
import { SettingsOverlay } from './SettingsOverlay';
import { usePrefs } from '@/persist/prefs';
import { useApp } from '@/store/app';
import { clearLog, logEntries } from '@/log/log';
import { resetBlenderLinkForTest, useBlenderLink } from '@/engine/blenderLink';
import { resetBlenderStoreForTest } from '@/engine/blenderStore';
import { auditHoverHelp } from '@/shell/hoverHelpContent';

const rows = () => settingsRows('blender', useSettings.getState());
const row = <K extends SettingsRow['kind']>(label: string, kind: K) => rows().find((r) => 'label' in r && r.label === label && r.kind === kind) as Extract<SettingsRow, { kind: K }>;

beforeEach(() => {
  resetBlenderLinkForTest(); resetBlenderStoreForTest(); removeUnrealHost();
  usePrefs.setState({ blenderBridge: { on: false, iface: '', ifaceName: '', port: 47980, beacon: true, allowRouted: false } });
  clearLog();
});
afterEach(() => { resetBlenderLinkForTest(); removeUnrealHost(); vi.unstubAllGlobals(); });

describe('Settings › BLENDER BRIDGE', () => {
  it('in order: the switch and the add-on first, the other computer\'s things under their own heading', () => {
    expect(SETTINGS_TABS.map((t) => t[0])).toContain('blender');
    installBlenderHost();
    expect(rows().map((r) => ('label' in r ? `${r.kind}:${r.label}` : r.kind)).filter((x) => !x.startsWith('note'))).toEqual([
      'head:BLENDER BRIDGE — Blender follows StruKture', 'toggle:Blender bridge', 'action:📁 REVEAL ADD-ON', 'action:→ BLENDER BRIDGE', 'status:Status', 'status:Blender',
      'head:A BLENDER ON ANOTHER COMPUTER', 'select:Network', 'code:Bridge token', 'action:👁 SHOW TOKEN', 'action:↻ NEW TOKEN', 'text:Set token', 'text:Port', 'toggle:Beacon',
      'toggle:Allow routed computers', 'status:Reach it at', 'status:Beacon', 'action:↻ REFRESH NETWORKS',
    ]);
    expect(row('📁 REVEAL ADD-ON', 'action').help).toContain('Install from Disk');
  });

  it('the token stays masked', () => {
    installBlenderHost({ running: true });
    useBlenderLink.setState({ status: { ...goldenStatus(), port: 47980 } });
    const code = row('Bridge token', 'code');
    expect(code.text).not.toBe(goldenStatus().token);
    expect(code.copyText).toBe(goldenStatus().token);
  });

  it('a refused Blender is told of this bridge\'s token, not of Unreal\'s', () => {
    installBlenderHost({ running: true });
    useBlenderLink.setState({ status: { ...goldenStatus(), port: 47980, primary: null, lastRefused: { address: '192.168.1.30', code: 'auth', agoSec: 3, count: 1 } } });
    const line = JSON.stringify(rows().find((r) => 'label' in r && r.label === 'Blender' && r.kind === 'status'));
    expect(line).toContain('BLENDER BRIDGE');
    expect(line).not.toMatch(/unreal/i);
  });

  it('refuses the port of another part of StruKture and keeps its own', async () => {
    installBlenderHost();
    row('Port', 'text').set('47930');
    await vi.waitFor(() => expect(logEntries().some((e) => /47930/.test(e.msg))).toBe(true));
    expect(usePrefs.getState().blenderBridge.port).toBe(47980);
  });

  it('every control in the rendered page says what it does', () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    installBlenderHost();
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    useApp.getState().setSettingsTab('blender'); useApp.getState().openSettings(true);
    act(() => root.render(createElement(SettingsOverlay)));
    expect(host.textContent).toContain('A BLENDER ON ANOTHER COMPUTER');
    expect(auditHoverHelp(host).map((x) => `${x.help.title}: ${x.help.description}`)).toEqual([]);
    act(() => root.unmount()); host.remove(); useApp.getState().openSettings(false);
  });
});
