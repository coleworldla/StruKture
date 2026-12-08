/**
 * WEB REMOTE [0.44.0] — the page side: the settings read back, the port rule, which phone buttons exist and what they may
 * send, a phone's press through the MCP layer (its LOG line names the phone, no view moves, a STANDBY refuses it, VIEW
 * ONLY refuses it), PERFORM's tool, the snapshot, the start / stop / FORGET PHONES with a pretend host.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readWebRemotePrefs, remoteCall, webRemotePortProblem, WEB_REMOTE_DEFAULT_PORT, newRemoteSecret } from './webRemoteProtocol';
import { forgetWebRemotePhones, handleRemoteCall, resetWebRemoteForTest, setWebRemoteAccess, setWebRemotePort, startWebRemote, stopWebRemote, useWebRemote } from './webRemote';
import { buildRemoteSnapshot } from './webRemoteSnapshot';
import { handleMcpRequest } from './mcp';
import { resetBackupGateForTest, setPageHolds } from './backupGate';
import { resetBackupStoreForTest } from './backupStore';
import { installBackupHost, uninstallBackupHost } from '@/test/backupTestKit';
import { usePerform } from './perform';
import { usePrefs, setWebRemotePrefs } from '@/persist/prefs';
import { useApp } from '@/store/app';
import { hasPanel } from '@/dock/tree';
import { clearLog, logEntries } from '@/log/log';

const lines = () => logEntries().map((e) => `${e.level} ${e.src}: ${e.msg}`);

interface FakeRemoteHost { calls: [string, unknown[]][]; status: Record<string, unknown> }
function installRemoteHost(): FakeRemoteHost {
  const h: FakeRemoteHost = {
    calls: [],
    status: { running: false, port: 0, address: '', error: '', errorCode: '', pin: '', pinRetired: false, access: 'view', phones: [], calls: 0, urls: [], pageMissing: false, events: [], eventSeq: 0 },
  };
  window.__JUCE__ = {
    backend: {
      emitEvent: () => undefined,
      addEventListener: () => undefined,
      invoke: (name: string, args: unknown[]) => {
        h.calls.push([name, args]);
        if (name === 'webRemoteStart') {
          const c = args[0] as { port: number; address: string; control: boolean };
          h.status = { ...h.status, running: true, port: c.port, address: c.address === 'all' ? '0.0.0.0' : c.address, pin: '123456', access: c.control ? 'control' : 'view', urls: [`http://192.168.1.5:${c.port}/`] };
        }
        if (name === 'webRemoteStop') h.status = { ...h.status, running: false, port: 0 };
        if (name === 'webRemoteNewPin') h.status = { ...h.status, pin: '654321' };
        if (name === 'webRemoteAccess') h.status = { ...h.status, access: args[0] ? 'control' : 'view' };
        return name === 'webRemotePublish' || name === 'webRemoteRespond' ? true : { ...h.status };
      },
    },
  } as unknown as typeof window.__JUCE__;
  return h;
}

beforeEach(() => {
  resetWebRemoteForTest();
  resetBackupGateForTest();
  resetBackupStoreForTest();
  delete (window as { __JUCE__?: unknown }).__JUCE__;
  setWebRemotePrefs({ on: false, port: WEB_REMOTE_DEFAULT_PORT, iface: 'all', ifaceName: '', allowRouted: false, access: 'view', secret: '' });
  usePerform.setState({ blackout: false });
  clearLog();
});
afterEach(() => {
  resetWebRemoteForTest();
  uninstallBackupHost();
  resetBackupGateForTest();
  delete (window as { __JUCE__?: unknown }).__JUCE__;
});

describe('the settings, read back', () => {
  it('defaults: off, 47440, all adapters, VIEW ONLY, no secret yet', () => {
    expect(readWebRemotePrefs(undefined)).toEqual({ on: false, port: 47440, iface: 'all', ifaceName: '', allowRouted: false, access: 'view', secret: '' });
  });
  it('a bad value falls back; a good one stays', () => {
    expect(readWebRemotePrefs({ on: true, port: 80, iface: 'not-an-ip', access: 'admin', secret: 'XYZ' }))
      .toMatchObject({ on: true, port: 47440, iface: 'all', access: 'view', secret: '' });
    const secret = newRemoteSecret();
    expect(secret).toMatch(/^[0-9a-f]{64}$/);
    expect(readWebRemotePrefs({ port: 48000, iface: '192.168.1.5', ifaceName: 'Ethernet 2', access: 'control', allowRouted: true, secret }))
      .toEqual({ on: false, port: 48000, iface: '192.168.1.5', ifaceName: 'Ethernet 2', allowRouted: true, access: 'control', secret });
  });
});

describe('the port', () => {
  it('its own range is fine; every port another part uses is refused, the UNREAL BRIDGE\'s too', () => {
    expect(webRemotePortProblem(47440)).toBe('');
    expect(webRemotePortProblem(47449)).toBe('');
    expect(webRemotePortProblem(47420)).toBe('the NETWORK VIEWER uses 47420 to 47429');
    expect(webRemotePortProblem(47930)).toBe('the UNREAL BRIDGE uses 47930');
    expect(webRemotePortProblem(47950)).toBe('the BACKUP uses 47950 and 47959');
    expect(webRemotePortProblem(6454)).toBe('Art-Net uses 6454');
    expect(webRemotePortProblem(80)).toMatch(/whole number/);
  });
  it('a refused port is a LOG line and is not kept', async () => {
    expect(await setWebRemotePort(47410)).toBe(false);
    expect(lines()).toContain('warn remote: Settings › WEB REMOTE — port 47410 not taken: the MCP server uses 47410 to 47419');
    expect(usePrefs.getState().webRemote.port).toBe(47440);
    expect(await setWebRemotePort(48010)).toBe(true);
    expect(usePrefs.getState().webRemote.port).toBe(48010);
  });
});

describe('the phone\'s buttons', () => {
  it('only PLAY / PAUSE / STOP / seek, a song, BLACKOUT and PANIC — with exactly their arguments', () => {
    expect(remoteCall('transport', { action: 'play' })).toEqual({ tool: 'transport', args: { action: 'play' } });
    expect(remoteCall('transport', { action: 'seek', t: 12.5 })).toEqual({ tool: 'transport', args: { action: 'seek', t: 12.5 } });
    expect(remoteCall('activate_song', { song: 's2' })).toEqual({ tool: 'activate_song', args: { song: 's2' } });
    expect(remoteCall('perform', { action: 'blackout', on: true })).toEqual({ tool: 'perform', args: { action: 'blackout', on: true } });
    expect(remoteCall('perform', { action: 'panic' })).toEqual({ tool: 'perform', args: { action: 'panic' } });
    for (const [tool, args] of [
      ['transport', { action: 'loop', a: 1, b: 2 }], ['transport', { action: 'play', t: 3 }], ['transport', { action: 'seek', t: -1 }],
      ['transport', { action: 'seek', t: Number.NaN }], ['activate_song', {}], ['activate_song', { song: 'x', extra: 1 }],
      ['perform', { action: 'blackout' }], ['perform', { action: 'panic', on: true }], ['add_cue', { t: 1 }], ['set_mood', {}], ['dev_eval', {}], [42, {}],
    ] as [unknown, unknown][]) expect([tool, 'refused' in remoteCall(tool, args)]).toEqual([tool, true]);
  });

  it('VIEW ONLY: refused before the MCP layer, a LOG line naming the phone', async () => {
    const r = await handleRemoteCall({ id: 'r1', tool: 'transport', args: { action: 'play' }, device: 'abcd', name: 'iPhone' });
    expect(r.ok).toBe(false);
    expect(lines().at(-1)).toBe('warn mcp: transport · refused: phones are VIEW ONLY (Settings › WEB REMOTE) — WEB REMOTE · iPhone');
  });

  it('CONTROL: through the MCP layer — its LOG line ends with the phone; nothing opens on the desktop', async () => {
    setWebRemotePrefs({ access: 'control' });
    usePrefs.setState({ mcpFollow: true });
    const before = { settings: useApp.getState().settingsOpen };
    const logShown = () => { const d = useApp.getState().dock; return hasPanel(d.layout, 'log') || !!d.floats.log; };
    const logBefore = logShown();
    const r = await handleRemoteCall({ id: 'r1', tool: 'perform', args: { action: 'blackout', on: true }, device: 'abcd', name: 'Stage iPad' });
    expect(r.ok).toBe(true);
    expect(usePerform.getState().blackout).toBe(true);
    expect(lines()).toContain('warn perform: BLACKOUT · all outputs held at zero');
    expect(lines().some((l) => /^info mcp: perform \{"action":"blackout","on":true\} · \d+ ms — WEB REMOTE · Stage iPad$/.test(l))).toBe(true);
    expect(useApp.getState().settingsOpen).toBe(before.settings);
    await new Promise((r) => setTimeout(r, 20));
    expect(logShown()).toBe(logBefore);   // review [2]: a press raised the LOG on the show screen
    const off = await handleRemoteCall({ id: 'r2', tool: 'perform', args: { action: 'blackout', on: false }, device: 'abcd', name: 'Stage iPad' });
    expect(off.ok).toBe(true);
    expect(usePerform.getState().blackout).toBe(false);
  });

  it('a button the page does not have is refused and logged', async () => {
    setWebRemotePrefs({ access: 'control' });
    const r = await handleRemoteCall({ id: 'r1', tool: 'add_cue', args: { t: 1, name: 'x' }, device: 'abcd', name: 'iPhone' });
    expect(r).toEqual({ ok: false, text: 'the phone page has no add_cue button' });
    expect(lines().at(-1)).toBe('warn mcp: add_cue · refused: the phone page has no add_cue button — WEB REMOTE · iPhone');
  });

  it('a STANDBY refuses a phone\'s press like a model\'s write', async () => {
    setWebRemotePrefs({ access: 'control' });
    installBackupHost({ role: 'standby', designation: 'BACKUP' });
    setPageHolds({}, 'standby', 3);
    const r = await handleRemoteCall({ id: 'r1', tool: 'perform', args: { action: 'panic' }, device: 'abcd', name: 'iPhone' });
    expect(r.ok).toBe(false);
    expect(r.text).toMatch(/STANDBY/);
    expect(lines().at(-1)).toMatch(/^warn mcp: perform \{"action":"panic"\} · refused: this computer is STANDBY \(BACKUP\).* — WEB REMOTE · iPhone$/);
    expect(buildRemoteSnapshot().standby).toBe(true);
  });
});

describe('PERFORM over MCP', () => {
  const call = async (args: Record<string, unknown>) => {
    const r = await handleMcpRequest('tools/call', { name: 'perform', arguments: args }) as { content: { text: string }[]; isError: boolean };
    return { isError: r.isError, text: r.content[0].text };
  };
  it('blackout on and off, panic, and the argument checks', async () => {
    expect(await call({ action: 'blackout', on: true })).toEqual({ isError: false, text: '{"blackout":true}' });
    expect(await call({ action: 'blackout', on: true })).toEqual({ isError: false, text: '{"blackout":true}' });
    expect(await call({ action: 'blackout', on: false })).toEqual({ isError: false, text: '{"blackout":false}' });
    expect((await call({ action: 'panic' })).isError).toBe(false);
    expect(lines().some((l) => l.startsWith('warn perform: PANIC'))).toBe(true);
    expect(await call({ action: 'blackout' })).toEqual({ isError: true, text: 'blackout needs on: true or false' });
    expect(await call({ action: 'panic', on: true })).toEqual({ isError: true, text: 'panic takes no on' });
    expect(await call({ action: 'strobe' })).toEqual({ isError: true, text: 'action is blackout or panic' });
  });
});

describe('the snapshot', () => {
  it('the transport, set list and chips; nothing native needed', () => {
    useApp.setState({ songs: [{ id: 's1', name: 'Opener', dur: 180, bpm: 120 } as never, { id: 's2', name: 'Closer', dur: 200, bpm: 128 } as never], activeSong: 0 });
    const s = buildRemoteSnapshot();
    expect(s.v).toBe(1);
    expect(s.songs).toEqual([{ id: 's1', name: 'Opener', durationSec: 180, bpm: 120 }, { id: 's2', name: 'Closer', durationSec: 200, bpm: 128 }]);
    expect(s.active).toBe(0);
    expect(s.standby).toBe(false);
    expect(s.blackout).toBe(false);
    expect(s.decks).toEqual([]);
    expect(s.tcIn).toEqual({ state: 'none', tc: '' });
    expect(JSON.stringify(s)).not.toMatch(/secret|token|pin/i);
  });
});

describe('with the desktop host', () => {
  it('start: a secret is made once, the host gets the settings, the LOG says where to open it', async () => {
    const h = installRemoteHost();
    expect(await startWebRemote()).toBe(true);
    const secret = usePrefs.getState().webRemote.secret;
    expect(secret).toMatch(/^[0-9a-f]{64}$/);
    expect(h.calls.find((c) => c[0] === 'webRemoteStart')![1][0]).toEqual({ port: 47440, address: 'all', routed: false, control: false, secret });
    expect(lines()).toContain('info remote: WEB REMOTE on — open http://192.168.1.5:47440/ on a phone and type the PIN from Settings › WEB REMOTE · phones VIEW ONLY');
    expect(lines().join('\n')).not.toContain(secret);
    expect(lines().join('\n')).not.toContain('123456');
    expect(useWebRemote.getState()).toMatchObject({ running: true, pin: '123456' });
    await stopWebRemote();
    expect(useWebRemote.getState().running).toBe(false);
  });

  it('a saved port another part of StruKture uses is not started on', async () => {
    const h = installRemoteHost();
    setWebRemotePrefs({ port: 47910 });
    expect(await startWebRemote()).toBe(false);
    expect(h.calls.some((c) => c[0] === 'webRemoteStart')).toBe(false);
    expect(lines().at(-1)).toBe('warn remote: WEB REMOTE did not start — port 47910: the NOTCH BRIDGE uses 47910; choose another Port in Settings › WEB REMOTE');
  });

  it('CONTROL is a warning line and reaches the host at once', async () => {
    const h = installRemoteHost();
    await startWebRemote();
    await setWebRemoteAccess('control');
    expect(h.calls.at(-1)).toEqual(['webRemoteAccess', [true, false]]);
    expect(lines()).toContain('warn remote: WEB REMOTE — paired phones can CONTROL the show now (PLAY, STOP, songs, BLACKOUT, PANIC)');
  });

  it('FORGET PHONES: the first click arms, the second within 4 s makes a new secret and a new PIN', async () => {
    const h = installRemoteHost();
    await startWebRemote();
    const old = usePrefs.getState().webRemote.secret;
    expect(await forgetWebRemotePhones(1000)).toBe(false);
    expect(usePrefs.getState().webRemote.secret).toBe(old);
    expect(await forgetWebRemotePhones(9000)).toBe(false);   // too late: armed again
    expect(await forgetWebRemotePhones(10000)).toBe(true);
    expect(usePrefs.getState().webRemote.secret).not.toBe(old);
    expect(h.calls.map((c) => c[0])).toContain('webRemoteNewPin');
    expect(lines()).toContain('warn remote: WEB REMOTE — every phone forgotten; each must pair again with the new PIN');
  });
});
