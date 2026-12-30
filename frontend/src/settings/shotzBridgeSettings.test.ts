/**
 * Settings › SHOTZ BRIDGE [0.51.0]: the tab after UNREAL BRIDGE and BLENDER BRIDGE, this computer's (a STANDBY keeps it open, the header says
 * so), its rows in order, the token only as its last 4 characters until SHOW, every control's hover in the rendered tab,
 * BACKUP's "not copied" note naming the bridge, and no MCP surface (decision 10).
 */
import { createElement, act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SETTINGS_TABS, settingsRows, useSettings, type SettingsRow } from './settings';
import { SettingsOverlay } from './SettingsOverlay';
import { setShotzBridgePrefs } from '@/persist/prefs';
import { useApp } from '@/store/app';
import { clearLog, logEntries } from '@/log/log';
import { resetShotzLinkForTest, useShotzLink } from '@/engine/shotzBridgeLink';
import { showShotzToken, useShotzBridge } from '@/engine/shotzBridgeStore';
import { STANDBY_OPEN_TABS } from '@/engine/standbyPolicy';
import { auditHoverHelp } from '@/shell/hoverHelpContent';
import type { ShotzBridgeStatus } from '@/engine/shotzBridgeProtocol';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const rows = () => settingsRows('shotz', useSettings.getState());
const row = <K extends SettingsRow['kind']>(label: string, kind?: K) => rows().find((r) => 'label' in r && r.label === label && (!kind || r.kind === kind)) as Extract<SettingsRow, { kind: K }>;
const TOKEN = 'TEST-2345-6789-ABCD-EFGH';

function running(): ShotzBridgeStatus {
  return {
    running: true, port: 47970, interface: '127.0.0.1', interfaceName: '', interfaceKind: '', interfaceCategory: '', adapterDown: false, allowRouted: false,
    listening: ['127.0.0.1:47970'], addresses: ['127.0.0.1'], host: 'FOH-A', error: '', errorCode: '', session: '5f2c9a1e', tokenTail: 'EFGH', tokenId: 'ac9544bf',
    tokenFiles: [], tokenError: '', computerId: '3f1c9a2e7b5d4c60', project: 'Tour 26',
    role: { role: 'off', from: 'off', epoch: 0, claimsTerm: true, held: false, serves: 'transport', cause: 'start', designation: null },
    transport: { seq: 9, state: 'paused', playing: false, positionSec: 10, song: 'song_a', sha256: null, incoming: null, failed: false, pushAgoSec: 0.1, lagMs: 1.2, outputLatencyMs: null, clockSkew: 0, pushesDropped: 0, pushGaps: 0, stale: false },
    show: { rev: 1, bytes: 300, error: '' }, plugin: { present: false, on: false },
    connections: [{ id: 1, clientId: 'fake-test', address: '127.0.0.1', via: '127.0.0.1', port: 51544, host: 'FOH-SHOTZ', app: 'SHOTZ', version: '0.11.0', show: 'Tour 26',
      fake: true, feeder: true, asksFeed: true, pairedAgoSec: 4, helloAgoSec: 0.4, connected: true,
      follow: { state: 'following', thisComputer: true, why: '', songId: 'song_a', errMs: 0.2 }, clock: { offsetMs: 86111110.9, rttMs: 0.42, samples: 9 },
      statusPerSec: 6, statusIn: 12, cuts: 3, noDelay: true, queuedBytes: 0 }],
    pending: 0, feeder: { id: 1, host: 'FOH-SHOTZ', fake: true }, lastRefused: null,
    statusIn: { lines: 12, msgs: 40, dropped: 0, notFeeder: 0, bad: 0, overCap: 0 }, events: [], eventSeq: 0, eventsDropped: 0, counters: {},
  };
}
function installHost(): void {
  window.__JUCE__ = { backend: {
    emitEvent: () => undefined, addEventListener: () => undefined,
    invoke: (name: string) => (name === 'shotzBridgeToken' ? { token: TOKEN } : name === 'shotzBridgeStatus' ? running() : name === 'unrealBridgeInterfaces' ? [] : true),
  } } as unknown as typeof window.__JUCE__;
}

beforeEach(() => {
  resetShotzLinkForTest();
  useShotzBridge.setState({ shownToken: '', tokenShownUntil: 0, tokenConfirmUntil: 0 });
  delete (window as { __JUCE__?: unknown }).__JUCE__;
  setShotzBridgePrefs({ on: false, port: 47970, iface: '127.0.0.1', ifaceName: '', allowRouted: false });
  clearLog();
});
afterEach(() => { resetShotzLinkForTest(); delete (window as { __JUCE__?: unknown }).__JUCE__; });

describe('Settings › SHOTZ BRIDGE rows', () => {
  it('the tab comes after UNREAL BRIDGE and BLENDER BRIDGE and stays open on a STANDBY', () => {
    const keys = SETTINGS_TABS.map((t) => t[0]);
    expect(keys.indexOf('shotz')).toBe(keys.indexOf('unreal') + 2);
    expect(SETTINGS_TABS.find((t) => t[0] === 'shotz')?.[1]).toBe('SHOTZ BRIDGE');
    expect(STANDBY_OPEN_TABS).toContain('shotz');
  });

  it('in order; THIS COMPUTER ONLY first on the network list', () => {
    expect(rows().map((r) => ('label' in r ? `${r.kind}:${r.label}` : r.kind)).filter((x) => !x.startsWith('note:'))).toEqual([
      'head:SHOTZ BRIDGE — SHOTZ follows the playhead and sends its camera cuts back',
      'toggle:SHOTZ bridge', 'select:Network', 'text:Port', 'toggle:Allow routed computers',
      'status:Token', 'action:⧉ COPY TOKEN', 'action:👁 SHOW TOKEN', 'action:↻ NEW TOKEN', 'text:Set token', 'action:⊘ CLEAR LOCKOUTS',
      'status:Status', 'status:SHOTZ', 'status:Reach it at',
    ]);
    expect(row('Network', 'select').opts[0]).toEqual({ v: '127.0.0.1', name: 'THIS COMPUTER ONLY' });
    expect(row('SHOTZ bridge', 'toggle').desc).toBe('runs in the desktop app');
    expect(rows().some((r) => r.kind === 'note' && r.label.includes('With BACKUP: switch the bridge on on both computers, with the same token (SET TOKEN).'))).toBe(true);
  });

  it('the token: its last 4 characters until SHOW, the whole one for 10 s, never in the LOG; a connection as one line', async () => {
    installHost();
    useShotzLink.setState({ status: running() });
    expect(row('Token', 'status').val).toBe('••••-••••-••••-••••-EFGH');
    await showShotzToken();
    expect(row('Token', 'status').val).toBe(TOKEN);
    expect(logEntries().map((e) => e.msg).join('\n')).not.toContain('6789');
    expect(row('SHOTZ', 'status').val).toBe('FOH-SHOTZ · 127.0.0.1 · SHOTZ 0.11.0 · FEEDER · TEST CLIENT · follows this computer · CLOCK RTT 0.4 ms · 6 status/s · 3 cuts');
    expect(row('Status', 'status').val).toBe('LISTENING · 127.0.0.1:47970 · 1 SHOTZ connected · serves the playhead');
  });

  it('BACKUP\'s note says the SHOTZ BRIDGE is not copied', () => {
    const notes = settingsRows('backup', useSettings.getState()).filter((r) => r.kind === 'note').map((r) => (r as { label: string }).label);
    expect(notes.some((n) => n.includes('the SHOTZ BRIDGE (switch it on on both computers with the same token)'))).toBe(true);
  });
});

describe('Settings › SHOTZ BRIDGE rendered', () => {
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
    useApp.setState({ settingsOpen: true, stTab: 'shotz' });
    await act(async () => { root.render(createElement(SettingsOverlay)); });
    expect(host.querySelector('.st-hd .c')!.textContent).toBe('These settings belong to this computer, not the project');
    expect(auditHoverHelp(host).map((x) => `${x.help.title}: ${x.help.description}`)).toEqual([]);
    installHost();
    useShotzLink.setState({ status: running() });
    await act(async () => { root.render(createElement(SettingsOverlay)); });
    expect(host.textContent).toContain('FOH-SHOTZ · 127.0.0.1');
    expect(host.textContent).not.toContain('6789');
    expect(auditHoverHelp(host).map((x) => `${x.help.title}: ${x.help.description}`)).toEqual([]);
  });
});

describe('the boot order [0.51.0]', () => {
  it('no settings module loads engine/mcp: settings.ts loads them while it loads itself, and mcp.ts reaches routing.ts, which reads useSettings at load (the 0.51.0 test build died on it: "Cannot access … before initialization")', () => {
    const dir = dirname(fileURLToPath(import.meta.url));
    const files = readdirSync(dir).filter((f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f));
    expect(files).toContain('shotzBridgeSettings.ts');
    // a value import of the MCP tool module (useMcp and the snippets come from engine/mcpStore, a leaf)
    const loads = files.filter((f) => /^import (?!type )[^;]*from '(?:@\/engine\/mcp|\.\.\/engine\/mcp)';/m.test(readFileSync(join(dir, f), 'utf8')));
    expect(loads).toEqual([]);
  });
});
