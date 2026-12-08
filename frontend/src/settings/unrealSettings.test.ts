/**
 * Settings › UNREAL BRIDGE [0.41.0] — its rows in order, the network list, the port refusals, the masked token that COPY
 * copies whole, 👁 SHOW for 10 s, NEW TOKEN's second click, every control's help in the rendered tab, `show
 * { settings: 'unreal' }`, and the Settings › MCP status naming its clients.
 */
import { createElement } from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installUnrealHost, removeUnrealHost, TEST_TOKEN, goldenStatus } from '@/test/unrealHost';
import { SETTINGS_TABS, settingsRows, useSettings, type SettingsRow } from './settings';
import { SettingsOverlay } from './SettingsOverlay';
import { usePrefs } from '@/persist/prefs';
import { useApp } from '@/store/app';
import { clearLog, logEntries } from '@/log/log';
import { useMcp } from '@/engine/mcpStore';
import { handleMcpRequest } from '@/engine/mcp';
import { resetUnrealLinkForTest, useUnrealLink } from '@/engine/unrealLink';
import { resetUnrealStoreForTest, useUnreal } from '@/engine/unrealStore';
import { auditHoverHelp } from '@/shell/hoverHelpContent';
import type { UnrealInterface } from '@/engine/unrealProtocol';

const rows = () => settingsRows('unreal', useSettings.getState());
const row = <K extends SettingsRow['kind']>(label: string, kind?: K) => rows().find((r) => 'label' in r && r.label === label && (!kind || r.kind === kind)) as Extract<SettingsRow, { kind: K }>;
const lines = () => logEntries().map((e) => `${e.level}: ${e.msg}`);

const NETS: UnrealInterface[] = [
  { name: 'vEthernet (WSL)', address: '172.20.0.1', prefix: 20, broadcast: '172.20.15.255', kind: 'virtual', gateway: '', linkLocal: false, suggested: false },
  { name: 'Wi-Fi', address: '10.0.0.3', prefix: 24, broadcast: '10.0.0.255', kind: 'wifi', gateway: '10.0.0.1', linkLocal: false, suggested: false },
  { name: 'Ethernet 2', address: '192.168.1.5', prefix: 24, broadcast: '192.168.1.255', kind: 'ethernet', gateway: '', linkLocal: false, suggested: true },
  { name: 'Ethernet 3', address: '169.254.3.4', prefix: 16, broadcast: '169.254.255.255', kind: 'ethernet', gateway: '', linkLocal: true, suggested: false },
];

beforeEach(() => {
  resetUnrealLinkForTest();
  resetUnrealStoreForTest();
  removeUnrealHost();
  usePrefs.setState({ unrealBridge: { on: false, iface: '', ifaceName: '', port: 47930, beacon: true, allowRouted: false } });
  clearLog();
});
afterEach(() => { resetUnrealLinkForTest(); removeUnrealHost(); vi.unstubAllGlobals(); });

describe('Settings › UNREAL BRIDGE rows', () => {
  it('in order; the tab is listed', () => {
    expect(SETTINGS_TABS.map((t) => t[0])).toContain('unreal');
    installUnrealHost();
    expect(rows().map((r) => ('label' in r ? `${r.kind}:${r.label}` : r.kind)).filter((x) => !x.startsWith('note:'))).toEqual([
      'head:UNREAL BRIDGE — Unreal Engine follows StruKture over the network',
      'toggle:Unreal bridge', 'select:Network', 'text:Port', 'toggle:Beacon', 'toggle:Allow routed computers', 'code:Bridge token',
      'action:👁 SHOW TOKEN', 'action:↻ NEW TOKEN', 'text:Set token',
      'status:Status', 'status:Unreal', 'status:Reach it at', 'status:Beacon',
      'action:→ UNREAL BRIDGE', 'action:📁 REVEAL TEST KIT', 'action:↻ REFRESH NETWORKS',
    ]);
    expect(rows().filter((r) => r.kind === 'note')).toHaveLength(3);
    expect(row('Unreal bridge', 'toggle').desc).toBe('off — switching it on takes the suggested show network, else THIS COMPUTER ONLY; pick another under Network');
    removeUnrealHost();
    expect(row('Unreal bridge', 'toggle').desc).toBe('runs in the desktop app');
    expect(rows().some((r) => 'label' in r && r.label === '📁 REVEAL TEST KIT')).toBe(false);
  });

  it('the network list: pick first while none is, the suggested one first, virtual last, ALL ADAPTERS, THIS COMPUTER ONLY, a missing one not up', () => {
    useUnrealLink.setState({ interfaces: NETS });
    expect(row('Network', 'select').opts).toEqual([
      { v: '', name: '— pick the show network —' },
      { v: '192.168.1.5', name: 'Ethernet 2 — 192.168.1.5 (suggested)' },
      { v: '10.0.0.3', name: 'Wi-Fi — 10.0.0.3 (Wi-Fi) · has a gateway' },
      { v: '169.254.3.4', name: 'Ethernet 3 — 169.254.3.4 (link-local)' },
      { v: '172.20.0.1', name: 'vEthernet (WSL) — 172.20.0.1 (virtual)' },
      { v: 'all', name: 'ALL ADAPTERS' },
      { v: '127.0.0.1', name: 'THIS COMPUTER ONLY' },
    ]);
    usePrefs.setState({ unrealBridge: { ...usePrefs.getState().unrealBridge, iface: '192.168.9.9' } });
    const opts = row('Network', 'select').opts;
    expect(opts[0]).toEqual({ v: '192.168.1.5', name: 'Ethernet 2 — 192.168.1.5 (suggested)' });
    expect(opts.at(-1)).toEqual({ v: '192.168.9.9', name: '192.168.9.9 (not up)' });
    row('Network', 'select').set('10.0.0.3');
    expect(usePrefs.getState().unrealBridge).toMatchObject({ iface: '10.0.0.3', ifaceName: 'Wi-Fi' });
  });

  it('the port: refuses 47910 and 47939 with the LOG line; a free one is taken', async () => {
    row('Port', 'text').set('47910');
    row('Port', 'text').set('47939');
    await new Promise((r) => setTimeout(r, 0));
    expect(lines()).toContain('warn: Settings › UNREAL BRIDGE — port 47910 not taken: the NOTCH BRIDGE uses 47910');
    expect(lines()).toContain("warn: Settings › UNREAL BRIDGE — port 47939 not taken: the bridge's beacon uses 47939");
    expect(row('Port', 'text').commit).toBe('blur');
    row('Port', 'text').set('50010');
    await vi.waitFor(() => expect(usePrefs.getState().unrealBridge.port).toBe(50010));
  });

  it('the token: masked, COPY copies it whole (and lifts the lockouts), SHOW shows it for 10 s, NEW TOKEN asks twice', async () => {
    const host = installUnrealHost({ running: true });
    useUnrealLink.setState({ status: { ...goldenStatus(), token: TEST_TOKEN } });
    const code = row('Bridge token', 'code');
    expect(code.text).toBe('••••-••••-••••-••••-EFGH');
    expect(code.copyText).toBe(TEST_TOKEN);
    code.onCopy?.();
    await vi.waitFor(() => expect(host.lockoutsCleared).toBe(1));
    row('👁 SHOW TOKEN', 'action').act();
    expect(row('Bridge token', 'code').text).toBe(TEST_TOKEN);
    useUnreal.setState({ tokenShownUntil: Date.now() - 1 });
    expect(row('Bridge token', 'code').text).toBe('••••-••••-••••-••••-EFGH');
    row('↻ NEW TOKEN', 'action').act();
    await vi.waitFor(() => expect(rows().some((r) => 'label' in r && r.label === '↻ NEW TOKEN — CLICK AGAIN TO CONFIRM')).toBe(true));
    expect(host.calledNames()).not.toContain('unrealBridgeNewToken');
    row('↻ NEW TOKEN — CLICK AGAIN TO CONFIRM', 'action').act();
    await vi.waitFor(() => expect(host.calledNames()).toContain('unrealBridgeNewToken'));
    expect(logEntries().map((e) => e.msg).join('\n')).not.toContain(TEST_TOKEN);
  });

  it('the status lines: listening, the Unreal paired, where to reach it, the beacon', () => {
    installUnrealHost();
    usePrefs.setState({ unrealBridge: { on: true, iface: '192.168.1.5', ifaceName: 'Ethernet 2', port: 47930, beacon: true, allowRouted: false } });
    useUnrealLink.setState({ status: goldenStatus() });
    expect(row('Status', 'status')).toMatchObject({ val: 'LISTENING · 192.168.1.5:47930 · 127.0.0.1:47930 · beacon UDP 47939 · 1 Unreal paired', fg: '#6ee7b7' });
    expect(row('Unreal', 'status').val).toBe('STAGE-PC · Poptober › /Game/Maps/Main · Unreal 5.8.3 · StruKture Link 1.2.0 · heard 0.4 s ago');
    expect(row('Reach it at', 'status').val).toBe('192.168.1.5:47930 · 127.0.0.1:47930 from this computer');
    expect(row('Beacon', 'status').val).toBe('sending to 192.168.1.255 · 127.0.0.1');
    expect(row('Unreal bridge', 'toggle').desc).toBe('listening on Ethernet 2 192.168.1.5 · port 47930 · 1 Unreal connected');
    useUnrealLink.setState({ status: { ...goldenStatus(), running: false, error: 'port 47930 is already in use', primary: null } });
    expect(row('Status', 'status')).toMatchObject({ val: 'NOT LISTENING · port 47930 is already in use', fg: '#f36f7c' });
    // a failure that can clear by itself is tried again: the line says so
    useUnrealLink.setState({ status: { ...goldenStatus(), running: false, errorCode: 'port-in-use', error: 'port 47930 is already in use', primary: null } });
    expect(row('Status', 'status').val).toBe('NOT LISTENING · port 47930 is already in use · trying again every 5 s — ↻ REFRESH NETWORKS tries now');
    expect(row('Unreal', 'status').val).toBe('none paired yet · last refused 192.168.1.30: wrong bridge token (copy it again from Settings › UNREAL BRIDGE)');
    expect(row('Reach it at', 'status').val).toBe('—');
  });

  it('↻ REFRESH NETWORKS lists the adapters and starts a bridge that is on but not listening', async () => {
    const host = installUnrealHost();
    host.interfaces = NETS;
    host.failStart = { code: 'interface-missing', text: 'UNREAL BRIDGE could not start — the network adapter Ethernet 2 (192.168.1.5) is not up.' };
    usePrefs.setState({ unrealBridge: { on: true, iface: '192.168.1.5', ifaceName: 'Ethernet 2', port: 47930, beacon: true, allowRouted: false } });
    const { startUnrealBridge } = await import('@/engine/unrealLink');
    await startUnrealBridge();
    host.failStart = null;
    row('↻ REFRESH NETWORKS', 'action').act();
    await vi.waitFor(() => expect(useUnrealLink.getState().status?.running).toBe(true));
    expect(host.calls.filter((c) => c[0] === 'unrealBridgeStart')).toHaveLength(2);
    expect(useUnrealLink.getState().interfaces).toEqual(NETS);
  });

  it('📁 REVEAL TEST KIT says it also opens StruKture Link, the plugin to copy into the Unreal project [0.41.1]', () => {
    installUnrealHost();
    const help = row('📁 REVEAL TEST KIT', 'action').help ?? '';
    for (const must of ['Helpers\\unreal', 'StruKtureLink', 'StruKture Link plugin', 'with Unreal closed', 'Plugins folder', 'INSTALL.md', 'unreal_bridge_fake.py', 'UNREAL_BRIDGE_PROTOCOL.md'])
      expect([must, help.includes(must)]).toEqual([must, true]);
  });

  it('→ UNREAL BRIDGE closes Settings and opens the panel', async () => {
    useApp.getState().choosePreset('STUDIO');
    useApp.getState().openSettings(true);
    row('→ UNREAL BRIDGE', 'action').act();
    expect(useApp.getState().settingsOpen).toBe(false);
    await vi.waitFor(() => { const d = useApp.getState().dock; expect(!!d.floats.unreal || JSON.stringify(d.layout).includes('"unreal"')).toBe(true); });
  });

  it('show { settings: "unreal" } opens the tab', async () => {
    const r = (await handleMcpRequest('tools/call', { name: 'show', arguments: { settings: 'unreal' } })) as { isError: boolean };
    expect(r.isError).toBe(false);
    expect(useApp.getState()).toMatchObject({ settingsOpen: true, stTab: 'unreal' });
    useApp.getState().openSettings(false);
  });
});

describe('the rendered tab', () => {
  let host: HTMLDivElement;
  let root: Root;
  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
  });
  afterEach(() => { act(() => root.unmount()); host.remove(); useApp.getState().openSettings(false); });

  it('every control says what it does, in the browser and the desktop app', async () => {
    useApp.setState({ settingsOpen: true, stTab: 'unreal' });
    await act(async () => { root.render(createElement(SettingsOverlay)); });
    expect(host.textContent).toContain('UNREAL BRIDGE — Unreal Engine follows StruKture over the network');
    expect(auditHoverHelp(host).map((x) => `${x.help.title}: ${x.help.description}`)).toEqual([]);
    installUnrealHost({ running: true });
    useUnrealLink.setState({ status: goldenStatus(), interfaces: NETS });
    await act(async () => { root.render(createElement(SettingsOverlay)); });
    expect(host.textContent).toContain('REVEAL TEST KIT');
    expect(host.textContent).toContain('••••-••••-••••-••••-ZB8R');
    expect(host.textContent).not.toContain('7K3Q-9XWM');
    expect(auditHoverHelp(host).map((x) => `${x.help.title}: ${x.help.description}`)).toEqual([]);
  });

  it('the Set token field commits on Enter, never per keystroke', async () => {
    useApp.setState({ settingsOpen: true, stTab: 'unreal' });
    await act(async () => { root.render(createElement(SettingsOverlay)); });
    const field = [...host.querySelectorAll('.st-row')].find((r) => r.querySelector('.lbl')?.textContent === 'Set token')!.querySelector('input')!;
    const type = (v: string) => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, v); field.dispatchEvent(new Event('input', { bubbles: true })); };
    act(() => field.focus());
    act(() => type('ab'));
    act(() => type('abc'));
    expect(lines().filter((l) => l.includes('not a bridge token'))).toEqual([]);
    act(() => field.blur());
    await vi.waitFor(() => expect(lines().filter((l) => l.includes('that is not a bridge token'))).toHaveLength(1));
    expect(field.value).toBe('');
  });
});

describe('Settings › MCP', () => {
  it('the status names the clients that keep their connection', () => {
    useMcp.setState({ running: true, port: 47410, clients: 2, requests: 40, clientList: [{ serial: 1, name: 'StruKture Link (Unreal)', requests: 30, inFlight: 0, connectedSec: 5, lastRequestAgoSec: 0.1 }, { serial: 2, name: '', requests: 10, inFlight: 0, connectedSec: 1, lastRequestAgoSec: null }] });
    const status = settingsRows('mcp', useSettings.getState()).find((r) => r.kind === 'status' && r.label === 'Status');
    expect(status && 'val' in status && status.val).toBe('RUNNING · port 47410 · 2 connected — StruKture Link (Unreal), client 2 · 40 requests');
    useMcp.setState({ running: false, clients: 0, clientList: [] });
  });
});
