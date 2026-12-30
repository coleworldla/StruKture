import { describe, expect, it } from 'vitest';
import { OUTPUTS_CHECKS } from './outputs';
import { factoryRoutes, fxApp, fxRoute, fxSong, FX_NOW, FX_PERF, FX_SONG_ID, NATIVE_SENTINEL, nativeSentinels, showCtx, type DeepPartial } from './fixtures';
import { isSkip } from './util';
import type { RawFinding, ShowCtx, Skip } from './types';
import { itemKey, SHOW_ACTIONS, verdictOf, type ShowFix } from '../showCheckStore';
import { evaluateShowChecks } from '../showCheck';
import type { NetInterface } from '../oscViewerStore';
import type { TransportCmd } from '@/settings/transportPresets';
import { SETTINGS_TABS } from '@/settings/settings';
import { PANEL_KEYS } from '@/dock/tree';
import { isGenericHelp } from '@/shell/hoverHelpContent';

/** 0.39.0 SHOW CHECK › OUTPUTS — receivers, networks, ports, DMX, MIDI and the TRANSPORT apps. */

const TARGET_KEYS = ['panel', 'lane', 'cue', 'fromBeat', 'toBeat', 'settings', 'logFilter', 'move', 'route', 'guide', 'setList', 'setListTc', 'unrealRow'];

function expectFix(f: ShowFix): void {
  expect(f.label).toBe(f.label.toUpperCase());
  expect(f.help.length).toBeGreaterThanOrEqual(30);
  expect(isGenericHelp(f.help)).toBe(false);
  expect(!!f.show || !!f.act).toBe(true);
  for (const k of Object.keys(f.show ?? {})) expect(TARGET_KEYS).toContain(k);
  if (f.show?.settings) expect(SETTINGS_TABS.map(([t]) => t)).toContain(f.show.settings);
  if (f.show?.panel) expect(PANEL_KEYS).toContain(f.show.panel);
  if (f.act) expect(SHOW_ACTIONS).toContain(f.act);
  if (f.disabledWhilePlaying !== undefined) expect(f.disabledWhilePlaying.length).toBeGreaterThan(0);
}

/** §6.1's shape rules, and no native text in anything a finding shows. */
function expectShape(f: RawFinding): void {
  expect(f.detail.length).toBeGreaterThanOrEqual(40);
  expect(f.detail).not.toMatch(/#[0-9a-f]{3,8}\b/i);
  for (const x of [f.fix, f.also, ...(f.subjects ?? []).map((s) => s.fix)]) if (x) expectFix(x);
  for (const s of f.subjects ?? []) expect(s.id).toMatch(/^[a-z]+:./);
  expect(JSON.stringify(f)).not.toContain(NATIVE_SENTINEL);
}

const def = (id: string) => {
  const d = OUTPUTS_CHECKS.find((x) => x.id === id);
  if (!d) throw new Error(`no check ${id}`);
  return d;
};
/** 'n/a' when the gate says the feature is not in use, else what the check returns. */
function result(id: string, c: ShowCtx): RawFinding | Skip | null | 'n/a' {
  const d = def(id);
  return d.gate(c) ? d.run(c) : 'n/a';
}
function finding(id: string, c: ShowCtx): RawFinding & { severity: string; title: string } {
  const r = result(id, c);
  if (r === 'n/a' || r === null || isSkip(r)) throw new Error(`${id}: expected a finding, got ${JSON.stringify(r)}`);
  expectShape(r);
  return { ...r, severity: r.severity ?? def(id).severity, title: r.title ?? def(id).title };
}
function skipped(id: string, c: ShowCtx): Skip {
  const r = result(id, c);
  if (r === 'n/a' || r === null || !isSkip(r)) throw new Error(`${id}: expected NOT CHECKED, got ${JSON.stringify(r)}`);
  if (r.fix) expectFix(r.fix);
  return r;
}
const grace = (id: string, f: RawFinding) => { const g = def(id).graceMs; return typeof g === 'function' ? g(f) : g ?? 0; };

const DESTS = [{ on: true, name: 'Wall', host: '10.0.0.9', port: '7000' }, { on: true, name: 'Floor', host: '10.0.0.10', port: '7001' }];
const show = (...overs: DeepPartial<ShowCtx>[]) => showCtx({ S: { dests: DESTS } }, ...overs);
const routes = (...rs: ReturnType<typeof fxRoute>[]): DeepPartial<ShowCtx> => ({ routes: { all: [...factoryRoutes(), ...rs] } });
/** a user OSC route to Wall: 10.0.0.9:7000 is in use */
const toWall = () => routes(fxRoute({ target: 'Wall' }));
const net = (address: string, prefix: number, over: Partial<NetInterface> = {}): NetInterface => ({ name: 'Ethernet', description: '', address, prefix, gateway: '', up: true, kind: 'ethernet', linkLocal: false, ...over });
const sender = (host: string, port: number, lastError: string, ago = 5000) => ({ host, port, msgsSent: 10, lastError, lastErrorMs: FX_NOW - ago });
const SONG_B = fxSong({ id: 'song_b', name: 'Song B', source: 'C:\\Music\\Song B.wav' });
const CMDS: TransportCmd[] = ['play', 'pause', 'stop', 'seek', 'time', 'bpm', 'song', 'layer'];
const addresses = (over: Partial<Record<TransportCmd, string>> = {}) => ({ ...Object.fromEntries(CMDS.map((c) => [c, ''])), ...over }) as Record<TransportCmd, string>;

describe('OUTPUTS checks', () => {
  it('are thirteen, in OUTPUTS, each reading its slices; a fresh show has none in use', () => {
    expect(OUTPUTS_CHECKS.map((d) => d.id)).toEqual(['out-osc-unreachable', 'out-dest-off-network', 'out-port-invalid', 'out-dmx', 'out-midi', 'out-midi-notes', 'out-app-not-reaching', 'out-lightact-play-address', 'out-lightact-api-timelines', 'out-lightact-sync-lock', 'sys-ui-stall', 'sys-ui-slow', 'sys-host-slow']);
    for (const d of OUTPUTS_CHECKS) {
      expect(d.area).toBe('OUTPUTS');
      expect(d.reads.length).toBeGreaterThan(0);
      expect(d.gate(showCtx())).toBe(false);
    }
  });

  it('never show a native text, even when the host\'s words decide the branch', () => {
    const c = show(nativeSentinels(), toWall(), {
      needs: { oscSenders: [sender('10.0.0.9', 7000, `OSCSender.connect failed for ${NATIVE_SENTINEL}`)], nets: [net('192.168.1.5', 24)] },
      routes: { all: [...factoryRoutes(), fxRoute({ target: 'Wall' }), fxRoute({ kind: 'DMX' })] },
    });
    let fired = 0;
    for (const d of OUTPUTS_CHECKS) {
      const r = d.gate(c) ? d.run(c) : null;
      if (r && !isSkip(r)) fired++;
      if (r) expect(JSON.stringify(r)).not.toContain(NATIVE_SENTINEL);
    }
    expect(fired).toBeGreaterThanOrEqual(3);
  });
});

describe('out-osc-unreachable', () => {
  it('is not in use without a receiver, in the browser, or on a host without the senders list', () => {
    expect(result('out-osc-unreachable', show())).toBe('n/a');
    expect(result('out-osc-unreachable', show({ native: false }, toWall()))).toBe('n/a');
    expect(result('out-osc-unreachable', show({ hostHas: { oscListSenders: false } }, toWall()))).toBe('n/a');
    expect(def('out-osc-unreachable').needs).toEqual(['oscSenders']);
  });

  it('NOT CHECKED when the host did not answer, or nothing went to any receiver yet', () => {
    expect(skipped('out-osc-unreachable', show(toWall(), { needs: { oscSenders: null } })).skip).toBe('the host did not answer in time — CHECK NOW again');
    expect(skipped('out-osc-unreachable', show(toWall())).skip).toBe('nothing has been sent yet — press play once, then CHECK NOW');
    expect(skipped('out-osc-unreachable', show(toWall(), { needs: { oscSenders: [sender('10.0.0.99', 7000, '')] } })).skip).toMatch(/^nothing has been sent yet/);
  });

  it('a name the network cannot resolve, tried within the last minute: a problem', () => {
    for (const ago of [5000, 59_000]) {
      const c = show(toWall(), { needs: { oscSenders: [sender('10.0.0.9', 7000, `host not resolvable: ${NATIVE_SENTINEL}`, ago)] } });
      const f = finding('out-osc-unreachable', c);
      expect(f).toMatchObject({ severity: 'problem', title: 'OSC to Wall is not getting out', fix: { label: 'OPEN SETTINGS › OSC & NETWORK', show: { settings: 'osc' } } });
      expect(f.detail).toBe('Wall (10.0.0.9:7000) is a name the network cannot resolve, so every packet to it is dropped. Use the receiver\'s IP address.');
      expect(f.subjects).toEqual([expect.objectContaining({ id: 'osc:10.0.0.9:7000', label: 'Wall (10.0.0.9:7000)' })]);
    }
    // a host that gives no time: still a problem
    expect(finding('out-osc-unreachable', show(toWall(), { needs: { oscSenders: [{ ...sender('10.0.0.9', 7000, 'host not resolvable: x'), lastErrorMs: 0 }] } })).severity).toBe('problem');
  });

  it('a name not tried for over a minute (nothing sent, so no retry): a warning that says so, never a standing problem', () => {
    // OscRouter looks the name up again only on a send, at most every 30 s: while anything goes out the error stays fresh
    const f = finding('out-osc-unreachable', show(toWall(), { needs: { oscSenders: [sender('10.0.0.9', 7000, `host not resolvable: ${NATIVE_SENTINEL}`, 3_600_000)] } }));
    expect(f.severity).toBe('warning');
    expect(f.detail).toBe('Wall (10.0.0.9:7000) could not be resolved when StruKture last tried, 60 min ago, and nothing has been sent to it since: the first packets of the next send are dropped while the name is looked up again, and every one after if it still does not resolve. Use the receiver\'s IP address.');
    expect(finding('out-osc-unreachable', show(toWall(), { needs: { oscSenders: [sender('10.0.0.9', 7000, 'host not resolvable: x', 90_000)] } })).detail).toContain('when StruKture last tried, 90 s ago');
    // a TRANSPORT app gets one-shot commands: its next play / stop is the one dropped
    const app = fxApp({ name: 'Cue App', host: 'cue-pc', port: 8000, portText: '8000' });
    const g = finding('out-osc-unreachable', show({ routes: { apps: [app] }, needs: { oscSenders: [sender('cue-pc', 8000, 'host not resolvable: cue-pc', 600_000)] } }));
    expect(g.detail).toContain('the next play or stop sent to it is dropped while the name is looked up again');
    expect(g.fix?.show).toEqual({ settings: 'transport' });
    // a fresh one leads a stale one
    const both = finding('out-osc-unreachable', show(toWall(), { routes: { apps: [app] }, needs: { oscSenders: [sender('cue-pc', 8000, 'host not resolvable: cue-pc', 600_000), sender('10.0.0.9', 7000, 'host not resolvable: x')] } }));
    expect(both.severity).toBe('problem');
    expect(both.subjects?.map((s) => s.id)).toEqual(['osc:10.0.0.9:7000', 'osc:cue-pc:8000']);
  });

  it('packets refused within the last minute: a warning; older ones, resolving and dropped-while-resolving: nothing', () => {
    for (const e of ['OSCSender.connect failed for x', 'DatagramSocket.write failed', 'OSCSender.send returned false']) {
      const f = finding('out-osc-unreachable', show(toWall(), { needs: { oscSenders: [sender('10.0.0.9', 7000, e)] } }));
      expect(f.severity).toBe('warning');
      expect(f.detail).toBe('The network refused packets to Wall (10.0.0.9:7000) 5 s ago — no adapter reaches it, or the address is wrong.');
    }
    expect(result('out-osc-unreachable', show(toWall(), { needs: { oscSenders: [sender('10.0.0.9', 7000, 'DatagramSocket.write failed', 61_000)] } }))).toBeNull();
    expect(result('out-osc-unreachable', show(toWall(), { needs: { oscSenders: [sender('10.0.0.9', 7000, 'resolving host x…')] } }))).toBeNull();
    expect(result('out-osc-unreachable', show(toWall(), { needs: { oscSenders: [sender('10.0.0.9', 7000, '3 packets were dropped while x resolved')] } }))).toBeNull();
    expect(result('out-osc-unreachable', show(toWall(), { needs: { oscSenders: [sender('10.0.0.9', 7000, '', 0)] } }))).toBeNull();
  });

  it('a TRANSPORT app opens Settings › TRANSPORT; the worst receiver leads, the other kind\'s tab beside it', () => {
    const app = fxApp({ name: 'Cue App', host: '10.0.0.30', port: 8000, portText: '8000' });
    const c = show(toWall(), { routes: { apps: [app] }, needs: { oscSenders: [sender('10.0.0.30', 8000, 'OSCSender.send returned false'), sender('10.0.0.9', 7000, 'host not resolvable: x')] } });
    const f = finding('out-osc-unreachable', c);
    expect(f.severity).toBe('problem');
    expect(f.title).toBe('OSC to Wall and Cue App is not getting out');
    expect(f.fix?.show).toEqual({ settings: 'osc' });
    expect(f.also).toMatchObject({ label: 'OPEN SETTINGS › TRANSPORT', show: { settings: 'transport' } });
  });
});

describe('out-dest-off-network', () => {
  const lan = { needs: { nets: [net('192.168.1.5', 24)] } };

  it('is not in use on a Mac (no masks there), in the browser, or without a receiver by IP address', () => {
    expect(result('out-dest-off-network', show(lan))).toBe('n/a');
    expect(result('out-dest-off-network', show(lan, toWall(), { mac: true }))).toBe('n/a');
    expect(result('out-dest-off-network', show(lan, toWall(), { native: false }))).toBe('n/a');
    expect(result('out-dest-off-network', show(lan, { S: { dests: [{ on: true, name: 'Wall', host: 'wall.local', port: '7000' }] } }, toWall()))).toBe('n/a');
    expect(def('out-dest-off-network')).toMatchObject({ needs: ['nets'], graceMs: 15_000 });
  });

  it('a receiver on no subnet of this computer: a warning, after 15 s', () => {
    const f = finding('out-dest-off-network', show(lan, toWall()));
    expect(f).toMatchObject({ severity: 'warning', title: 'Wall (10.0.0.9) is on no network of this computer', fix: { label: 'OPEN SETTINGS › OSC & NETWORK', show: { settings: 'osc' } } });
    expect(f.detail).toBe('This computer has no network on 10.0.0.9\'s subnet, so the routes to Wall go nowhere — is the show network cable in, or the Wi-Fi on another network? ACKNOWLEDGE it if a router reaches it.');
    expect(f.fix?.help).toContain('DETECT NETWORKS');
    expect(f.subjects).toEqual([expect.objectContaining({ id: 'net:10.0.0.9', label: 'Wall (10.0.0.9)' })]);
    expect(grace('out-dest-off-network', f)).toBe(15_000);
  });

  it('the show network\'s adapter down (cable out) while another is up: flagged', () => {
    const c = show(toWall(), { needs: { nets: [net('10.0.0.5', 24, { up: false }), net('192.168.1.5', 24, { kind: 'wifi' })] } });
    expect(finding('out-dest-off-network', c).severity).toBe('warning');
  });

  it('nothing for a receiver on a subnet, loopback, broadcasts, multicast or this computer itself', () => {
    expect(result('out-dest-off-network', show(toWall(), { needs: { nets: [net('10.0.0.5', 24)] } }))).toBeNull();
    for (const host of ['127.0.0.1', '255.255.255.255', '192.168.1.5', '192.168.1.255', '239.1.1.1']) {
      expect(result('out-dest-off-network', show(lan, { S: { dests: [{ on: true, name: 'Wall', host, port: '7000' }] } }, toWall()))).toBeNull();
    }
    // a down adapter's own broadcast is still this computer's
    expect(result('out-dest-off-network', show({ needs: { nets: [net('10.0.0.5', 24, { up: false }), net('192.168.1.5', 24)] } }, { S: { dests: [{ on: true, name: 'Wall', host: '10.0.0.255', port: '7000' }] } }, toWall()))).toBeNull();
  });

  it('NOT CHECKED when the host did not answer, or no adapter is up with an address and a mask', () => {
    expect(skipped('out-dest-off-network', show(toWall(), { needs: { nets: null } })).skip).toBe('the host did not answer in time — CHECK NOW again');
    const none = show(toWall(), { needs: { nets: [net('169.254.3.4', 16, { linkLocal: true, up: false }), net('10.0.0.5', 24, { up: false }), net('10.1.0.5', 0)] } });
    expect(skipped('out-dest-off-network', none).skip).toMatch(/^no network adapter of this computer is up/);
  });

  it('a self-assigned 169.254.x.x receiver is on the network of a self-assigned adapter — beside Wi-Fi, alone, whatever mask it reports', () => {
    // a direct cable to the media server, no DHCP: both ends pick 169.254/16
    const cabled = { S: { dests: [{ on: true, name: 'Wall', host: '169.254.12.7', port: '7000' }] } };
    const ll = (over: Partial<NetInterface> = {}) => net('169.254.3.4', 16, { linkLocal: true, ...over });
    expect(result('out-dest-off-network', show(cabled, toWall(), { needs: { nets: [net('192.168.1.10', 24, { kind: 'wifi' }), ll()] } }))).toBeNull();
    expect(result('out-dest-off-network', show(cabled, toWall(), { needs: { nets: [ll()] } }))).toBeNull();
    expect(result('out-dest-off-network', show(cabled, toWall(), { needs: { nets: [ll({ prefix: 0 })] } }))).toBeNull();
    // the self-assigned adapter's cable out: nothing reaches it
    const f = finding('out-dest-off-network', show(cabled, toWall(), { needs: { nets: [net('192.168.1.10', 24, { kind: 'wifi' }), ll({ up: false })] } }));
    expect(f.title).toBe('Wall (169.254.12.7) is on no network of this computer');
    // only a self-assigned address while the receiver is on 10.0.0.x (the show network's DHCP gave none): flagged, not NOT CHECKED
    expect(finding('out-dest-off-network', show(toWall(), { needs: { nets: [ll()] } })).title).toBe('Wall (10.0.0.9) is on no network of this computer');
    // the self-assigned subnet's broadcast is this computer's own
    expect(result('out-dest-off-network', show({ S: { dests: [{ on: true, name: 'Wall', host: '169.254.255.255', port: '7000' }] } }, toWall(), { needs: { nets: [ll({ prefix: 0 })] } }))).toBeNull();
  });

  it('Art-Net timecode and DMX by IP address: each opens its own tab', () => {
    const tc = finding('out-dest-off-network', show(lan, { S: { anTcOut: true, anHost: '2.0.0.10' } }));
    expect(tc.title).toBe('Art-Net timecode (2.0.0.10) is on no network of this computer');
    expect(tc.fix).toMatchObject({ label: 'OPEN SETTINGS › TIMECODE', show: { settings: 'tc' } });
    // without a sending Generator, Art-Net timecode is not going out at all
    expect(result('out-dest-off-network', show(lan, { S: { anTcOut: true, anHost: '2.0.0.10' }, tc: { gen: -1 } }))).toBe('n/a');
    const dmx = { routes: { all: [fxRoute({ kind: 'DMX' })], artnet: { host: '2.255.255.255', port: 6454, problem: '' } } };
    expect(finding('out-dest-off-network', show(lan, dmx)).title).toBe('ART-NET DMX OUT (2.255.255.255) is on no network of this computer');
    expect(result('out-dest-off-network', show({ needs: { nets: [net('2.0.0.5', 8)] } }, dmx))).toBeNull();
  });

  it('several receivers: one finding, one subject per address', () => {
    const app = fxApp({ name: 'Cue App', host: '172.16.0.4', port: 8000 });
    const f = finding('out-dest-off-network', show(lan, toWall(), { routes: { apps: [app] } }));
    expect(f.title).toBe('Wall (10.0.0.9) and Cue App (172.16.0.4) are on no network of this computer');
    expect(f.detail).toContain('the subnets of 10.0.0.9 and 172.16.0.4, so the routes to Wall and play / stop for Cue App go nowhere');
    expect(f.subjects?.map((s) => s.id)).toEqual(['net:10.0.0.9', 'net:172.16.0.4']);
    expect(f.subjects?.[1].fix?.show).toEqual({ settings: 'transport' });
  });
});

describe('out-port-invalid', () => {
  const wallPort = (port: string) => show({ S: { dests: [{ on: true, name: 'Wall', host: '10.0.0.9', port }] } }, toWall());

  it('is not in use without a destination in use or a TRANSPORT app that sends', () => {
    expect(result('out-port-invalid', show())).toBe('n/a');
    expect(result('out-port-invalid', show({ routes: { apps: [fxApp({ chase: true, portText: 'abc' })] } }))).toBe('n/a');
  });

  it('"abc" sends to port 9000 instead; "70000" is not a UDP port', () => {
    const nan = finding('out-port-invalid', wallPort('abc'));
    expect(nan).toMatchObject({ severity: 'warning', title: 'Wall has a port that is not 1–65535', fix: { label: 'OPEN SETTINGS › OSC & NETWORK', show: { settings: 'osc' }, mcp: 'set_destination {"destination":"Wall"}' } });
    expect(nan.detail).toBe('Wall\'s port is "abc": not a number, so StruKture sends to port 9000 instead. Type the receiver\'s port.');
    expect(nan.subjects).toEqual([expect.objectContaining({ id: 'port:dest:Wall', label: 'Wall · port abc' })]);
    expect(finding('out-port-invalid', wallPort('70000')).detail).toBe('Wall\'s port is "70000": not a UDP port, so packets to it fail. Type the receiver\'s port.');
    expect(finding('out-port-invalid', wallPort('')).detail).toContain('port is "": not a number');
  });

  it('a TRANSPORT app\'s port too, with its own tab', () => {
    const f = finding('out-port-invalid', show({ routes: { apps: [fxApp({ name: 'Cue App', portText: '0' })] } }));
    expect(f.title).toBe('Cue App has a port that is not 1–65535');
    expect(f.fix).toMatchObject({ label: 'OPEN SETTINGS › TRANSPORT', show: { settings: 'transport' }, mcp: 'set_transport_app {"app":"fx_app"}' });
    expect(f.detail).toContain('Cue App\'s port is "0": not a number, so StruKture sends to port 9000 instead.');
  });

  it('nothing for ports 1–65535', () => {
    expect(result('out-port-invalid', wallPort('7000'))).toBeNull();
    expect(result('out-port-invalid', show({ routes: { apps: [fxApp({ portText: '65535' })] } }))).toBeNull();
  });
});

describe('out-dmx', () => {
  const dmxOn = (...over: DeepPartial<ShowCtx>[]) => show(routes(fxRoute({ kind: 'DMX' })), ...over);

  it('is not in use without a user DMX route — the example DMX route ships off; switched on, it is the user\'s', () => {
    expect(result('out-dmx', show({ routes: { artnet: { host: '', port: 6454, problem: 'no host' } } }))).toBe('n/a');
    const kickOn = show({ routes: { all: factoryRoutes().map((r) => (r.kind === 'DMX' ? { ...r, on: true } : r)), artnet: { host: '', port: 6454, problem: 'no host' } } });
    expect(finding('out-dmx', kickOn).severity).toBe('problem');
  });

  it('the ART-NET DMX OUT host empty or incomplete: a problem at once', () => {
    const f = finding('out-dmx', dmxOn({ routes: { artnet: { host: '10.0', port: 6454, problem: 'IP address incomplete — four numbers 0–255, like 192.168.1.50' } } }));
    expect(f).toMatchObject({ severity: 'problem', title: 'DMX is not going out', reason: 'host', fix: { label: 'OPEN ART-NET DMX OUT', show: { settings: 'osc' }, mcp: 'set_setting {"key":"artnetHost"}' } });
    expect(f.detail).toBe('1 DMX route is on, but the ART-NET DMX OUT host is empty or incomplete, so the fixtures get no levels from StruKture. 255.255.255.255 reaches every node on the network.');
    expect(grace('out-dmx', f)).toBe(0);
  });

  it('the last Art-Net send failed (desktop only): a problem once it holds 3 s; its text never shown', () => {
    const f = finding('out-dmx', dmxOn({ routes: { artnetStats: { frames: 0, lastAt: 0, error: `DMX: ${NATIVE_SENTINEL}` } } }));
    expect(f.reason).toBe('send');
    expect(f.detail).toContain('the last Art-Net send failed');
    expect(grace('out-dmx', f)).toBe(3000);
    expect(result('out-dmx', dmxOn({ native: false, routes: { artnetStats: { frames: 0, lastAt: 0, error: 'x' } } }))).toBeNull();
  });

  it('nothing while the host is sendable and the sender is fine', () => {
    expect(result('out-dmx', dmxOn())).toBeNull();
  });

  it('a send error left from before the stop (only a send clears it): a host changed since is not judged, a long-idle one is a warning', () => {
    const target = { host: '10.0.0.50', port: 6454, problem: '' };
    const failed = (agoMs: number) => ({ frames: 40, lastAt: FX_PERF - agoMs, error: `DMX: ${NATIVE_SENTINEL}` });
    const at = (seenTarget: string, agoMs: number, streaming = false): DeepPartial<ShowCtx> => ({ routes: { streaming, artnet: target, artnetStats: failed(agoMs), artnetErrorSeen: { target: seenTarget, ageMs: agoMs } } });
    // sending now: the error is the current send's, wherever it went before
    expect(finding('out-dmx', dmxOn(at('10.0.0.40:6454', 300_000, true)))).toMatchObject({ severity: 'problem', reason: 'send' });
    // stopped, ART-NET DMX OUT changed since the failing send: the new host is not tried until something is sent
    const moved = skipped('out-dmx', dmxOn(at('10.0.0.40:6454', 5000)));
    expect(moved.skip).toBe('the last Art-Net send failed, but ART-NET DMX OUT has been changed since — 10.0.0.50:6454 is tried on the next send: press play, then CHECK NOW');
    // stopped a moment ago, same host: still a problem
    expect(finding('out-dmx', dmxOn(at('10.0.0.50:6454', 5000)))).toMatchObject({ severity: 'problem', reason: 'send' });
    // stopped over a minute, same host: the cause may be gone (the network back), only the next send tells
    const idle = finding('out-dmx', dmxOn(at('10.0.0.50:6454', 90_000)));
    expect([idle.severity, idle.reason]).toEqual(['warning', 'stale']);
    expect(idle.detail).toBe('1 DMX route is on, and the last Art-Net send, 90 s ago, failed. Nothing has been sent since the transport stopped, so the next play shows whether the fixtures get levels now — a network or receiver that is back clears this then. 255.255.255.255 reaches every node on the network.');
    expect(grace('out-dmx', idle)).toBe(0);
    expect(finding('out-dmx', dmxOn(at('10.0.0.50:6454', 600_000))).detail).toContain('the last Art-Net send, 10 min ago, failed');
  });
});

describe('out-midi', () => {
  const midiOn = (...over: DeepPartial<ShowCtx>[]) => show(routes(fxRoute({ kind: 'MIDI' })), ...over);
  const started = (outputs: string[], status = 'no MIDI inputs connected') => ({ midi: { started: true, outputs, status } });

  it('is not in use without a user MIDI route — the example MIDI route is not judged', () => {
    expect(result('out-midi', show())).toBe('n/a');
    expect(show().routes.all.some((r) => r.kind === 'MIDI' && r.on && r.factory)).toBe(true);
  });

  it('NOT CHECKED until MIDI starts (START MIDI), and while its ports are still opening', () => {
    const s = skipped('out-midi', midiOn());
    expect(s.skip).toBe('MIDI ports are listed once MIDI starts');
    expect(s.fix).toMatchObject({ label: 'START MIDI', act: 'midi-start' });
    expect(skipped('out-midi', midiOn(started([], 'requesting MIDI access…'))).skip).toMatch(/^MIDI is still opening/);
  });

  it('no MIDI output, or MIDI not available: a problem', () => {
    const f = finding('out-midi', midiOn(started([])));
    expect(f).toMatchObject({ severity: 'problem', title: 'MIDI routes have no MIDI output', fix: { label: 'OPEN SETTINGS › MIDI', show: { settings: 'midi' } } });
    expect(f.detail).toBe('1 MIDI route is on, but no MIDI output exists, so the CCs go nowhere — connect the interface or make a virtual MIDI port.');
    expect(finding('out-midi', midiOn(started(['Port A'], 'MIDI access denied'))).detail).toContain('MIDI access was denied');
    expect(finding('out-midi', midiOn(started([], 'Web MIDI unavailable in this browser'))).detail).toContain('this browser has no Web MIDI');
  });

  it('a chosen port that is gone: a warning, the CCs go to the first port', () => {
    const f = finding('out-midi', midiOn(started(['Port A', 'Port C']), { S: { midiOut: 'Port B' } }));
    expect(f).toMatchObject({ severity: 'warning', title: 'MIDI routes have another port than chosen' });
    expect(f.detail).toBe('The CCs go to Port A, not Port B, which is not connected — possibly a port another program listens on.');
  });

  it('None with one port: nothing; None with two: a warning', () => {
    expect(result('out-midi', midiOn(started(['Port A'])))).toBeNull();
    const f = finding('out-midi', midiOn(started(['Port A', 'Port B'])));
    expect(f).toMatchObject({ severity: 'warning', title: 'MIDI routes have no MIDI output chosen' });
    expect(f.detail).toContain('The CCs go to Port A, the first of 2 MIDI ports, because MIDI output is None');
  });

  it('nothing when the chosen port is there', () => {
    expect(result('out-midi', midiOn(started(['Port A', 'Port B']), { S: { midiOut: 'Port B' } }))).toBeNull();
  });
});

describe('out-app-not-reaching', () => {
  const apps = (...a: ReturnType<typeof fxApp>[]) => show({ routes: { apps: a } });

  it('is not in use without an app that is on and not chasing timecode', () => {
    expect(result('out-app-not-reaching', show())).toBe('n/a');
    expect(result('out-app-not-reaching', apps(fxApp({ on: false, hostProblem: 'x' }), fxApp({ id: 'b', chase: true, hostProblem: 'x' })))).toBe('n/a');
  });

  it('a host that cannot be sent to: a problem', () => {
    const half = 'IP address incomplete — four numbers 0–255, like 192.168.1.50';
    const f = finding('out-app-not-reaching', apps(fxApp({ name: 'Cue App', host: '192.168', hostProblem: half })));
    expect(f).toMatchObject({ severity: 'problem', title: 'Cue App will not get play / stop', fix: { label: 'OPEN SETTINGS › TRANSPORT', show: { settings: 'transport' }, mcp: 'set_transport_app {"app":"fx_app"}' } });
    expect(f.detail).toBe(`Cue App's host "192.168" cannot be sent to (${half}), so play, pause, stop, seek and cues never reach it.`);
    expect(f.subjects).toEqual([expect.objectContaining({ id: 'app:fx_app', label: 'Cue App' })]);
    expect(finding('out-app-not-reaching', apps(fxApp({ name: 'Cue App', host: ' ', hostProblem: 'no host' }))).detail).toBe('Cue App has no host, so play, pause, stop, seek and cues never reach it.');
  });

  it('every address empty: a warning; a Custom app with only time and STREAM POSITION gets something', () => {
    const empty = fxApp({ name: 'Cue App', preset: 'custom', sends: [{ songId: FX_SONG_ID, addresses: addresses() }] });
    const f = finding('out-app-not-reaching', apps(empty));
    expect(f.severity).toBe('warning');
    expect(f.detail).toBe('Cue App is on, but every address it sends is empty, so it gets nothing.');
    const timeOnly = { preset: 'custom' as const, sends: [{ songId: FX_SONG_ID, addresses: addresses({ time: '/pos' }) }] };
    expect(result('out-app-not-reaching', apps(fxApp({ ...timeOnly, streamTime: true })))).toBeNull();
    // time goes out only with STREAM POSITION on
    expect(finding('out-app-not-reaching', apps(fxApp({ ...timeOnly, streamTime: false }))).severity).toBe('warning');
    // a timeline that owns the app's transport sends instead
    expect(result('out-app-not-reaching', apps({ ...empty, owned: true }))).toBeNull();
  });

  it('PER-SONG: names the songs whose addresses are all empty', () => {
    const per = fxApp({ name: 'Cue App', perSong: true, sends: [{ songId: FX_SONG_ID, addresses: addresses({ play: '/play/one' }) }, { songId: 'song_b', addresses: addresses() }] });
    const f = finding('out-app-not-reaching', show({ songs: { list: [fxSong(), SONG_B] }, routes: { apps: [per] } }));
    expect(f.detail).toBe('Cue App is on, but every address it sends is empty for Song B, so it gets nothing.');
  });

  it('several apps: the problem leads; nothing for an app that gets its addresses', () => {
    const f = finding('out-app-not-reaching', apps(fxApp({ id: 'a', name: 'First', preset: 'custom', sends: [{ songId: FX_SONG_ID, addresses: addresses() }] }), fxApp({ id: 'b', name: 'Second', host: '', hostProblem: 'no host' })));
    expect(f.severity).toBe('problem');
    expect(f.title).toBe('Second and First will not get play / stop');
    expect(f.subjects?.map((s) => s.id)).toEqual(['app:b', 'app:a']);
    expect(result('out-app-not-reaching', apps(fxApp()))).toBeNull();
  });
});

describe('a LightAct row set to API', () => {
  const row = (over: Partial<ReturnType<typeof fxApp>> = {}) => fxApp({ name: 'LightAct', preset: 'lightact', api: true, sends: [], ...over });
  const blocked = (why: string) => ({ integrations: { lightactApiBlocked: [{ appId: 'fx_app', name: 'LightAct', why }] } });

  it('that nothing can go to is a problem, with why, once it lasts', () => {
    const f = finding('out-app-not-reaching', show({ routes: { apps: [row()] } }, blocked('not connected — LightAct closed the connection')));
    expect(f).toMatchObject({ severity: 'problem', title: 'LightAct will not get play / stop', fix: { show: { settings: 'transport' } } });
    expect(f.detail).toBe('LightAct is set to API and gets no play, pause, stop or seek: not connected — LightAct closed the connection.');
    const grace = def('out-app-not-reaching').graceMs as (f: RawFinding) => number;
    expect(grace(f)).toBe(5000);
    // an app that cannot be reached at all is said at once, as ever
    expect(grace(finding('out-app-not-reaching', show({ routes: { apps: [fxApp({ host: '', hostProblem: 'no host' })] } })))).toBe(0);
  });
  it('that is connected is fine: no address, port or OSC host of it is judged', () => {
    const c = show({ routes: { apps: [row({ port: 9000, portText: 'x', host: '10.0.0.9' })] } });
    expect(result('out-app-not-reaching', c)).toBeNull();
    expect(result('out-port-invalid', show({ S: { dests: [] }, routes: { apps: [row({ portText: 'x' })] } }))).toBe('n/a');
    expect(result('out-lightact-play-address', c)).toBe('n/a');
  });
});

describe('out-lightact-play-address', () => {
  const la = (lightact: { read: boolean; mismatched: string[] } | null, ...over: DeepPartial<ShowCtx>[]) =>
    show({ routes: { apps: [fxApp({ preset: 'lightact' })] }, integrations: { lightact } }, ...over);

  it('is not in use without a LightAct app that sends', () => {
    expect(result('out-lightact-play-address', show())).toBe('n/a');
    expect(result('out-lightact-play-address', show({ routes: { apps: [fxApp({ preset: 'lightact', chase: true })] } }))).toBe('n/a');
    expect(result('out-lightact-play-address', show({ routes: { apps: [fxApp()] } }))).toBe('n/a');
  });

  it('NOT CHECKED until the LightAct project is read this session, with OPEN LIGHTACT BRIDGE', () => {
    for (const s of [skipped('out-lightact-play-address', la(null)), skipped('out-lightact-play-address', la({ read: false, mismatched: [] }))]) {
      expect(s.skip).toBe('LightAct play addresses — read the LightAct project in LIGHTACT BRIDGE (↻) to check them');
      expect(s.fix).toMatchObject({ label: 'OPEN LIGHTACT BRIDGE', show: { panel: 'lightact' } });
    }
  });

  it('songs whose timeline listens elsewhere: a problem naming them', () => {
    const f = finding('out-lightact-play-address', la({ read: true, mismatched: [FX_SONG_ID] }));
    expect(f).toMatchObject({ severity: 'problem', title: 'LightAct will not hear play / stop for 1 song', fix: { label: 'OPEN SETTINGS › TRANSPORT', show: { settings: 'transport' } }, also: { label: 'OPEN LIGHTACT BRIDGE' } });
    expect(f.detail).toBe('For Song One, the LightAct timeline listens on a different play / pause / stop address than StruKture sends, so that timeline stays stopped. This reads the LightAct project as it was last saved.');
    expect(f.subjects).toEqual([expect.objectContaining({ id: `song:${FX_SONG_ID}`, songId: FX_SONG_ID, fix: expect.objectContaining({ show: { setList: FX_SONG_ID } }) })]);
    const two = finding('out-lightact-play-address', la({ read: true, mismatched: [FX_SONG_ID, 'song_b'] }, { songs: { list: [fxSong(), SONG_B] } }));
    expect(two.title).toBe('LightAct will not hear play / stop for 2 songs');
    expect(two.detail).toMatch(/^For Song One and Song B, .* so those timelines stay stopped/);
  });

  it('nothing when every timeline listens where StruKture sends', () => {
    expect(result('out-lightact-play-address', la({ read: true, mismatched: [] }))).toBeNull();
  });
});

describe('out-lightact-api-timelines', () => {
  const SONG_C = fxSong({ id: 'song_c', name: 'Song C' });
  const api = (over: Partial<{ none: string[]; several: string[]; confirm: string[]; cues: string[]; drives: boolean }> | null, ...overs: DeepPartial<ShowCtx>[]) =>
    show({ songs: { list: [fxSong(), SONG_B, SONG_C] }, integrations: { lightactApi: over && { none: [], several: [], confirm: [], cues: [], drives: false, ...over } } }, ...overs);

  it('is not in use until LightAct\'s API answered with an open project', () => {
    expect(result('out-lightact-api-timelines', show())).toBe('n/a');
    expect(result('out-lightact-api-timelines', api(null))).toBe('n/a');
  });
  it('nothing when every song has its timeline', () => { expect(result('out-lightact-api-timelines', api({}))).toBeNull(); });
  it('names the songs with no timeline, with several and to confirm — as information: OSC goes out as always', () => {
    const f = finding('out-lightact-api-timelines', api({ none: [FX_SONG_ID], several: ['song_b'], confirm: ['song_c'] }));
    expect(f.severity).toBe('info');
    expect(f.title).toBe('3 songs have no sure LightAct timeline');
    expect(f.detail).toBe('In the project LightAct has open, no timeline is named like Song One, more than one is named like Song B and only part of a name fits Song C. What StruKture sends LightAct does not depend on it.');
    expect(f.subjects?.map((s) => s.id)).toEqual([`song:${FX_SONG_ID}`, 'song:song_b', 'song:song_c']);
    expect(f.fix).toMatchObject({ label: 'OPEN SETTINGS › TRANSPORT', show: { settings: 'transport' } });
  });
  it('a warning on a row set to API: such a song plays nothing in LightAct', () => {
    const f = finding('out-lightact-api-timelines', api({ none: [FX_SONG_ID], drives: true }));
    expect(f.severity).toBe('warning');
    expect(f.detail).toBe('In the project LightAct has open, no timeline is named like Song One. The LightAct row is set to API, so nothing plays in LightAct for this song.');
    expect(finding('out-lightact-api-timelines', api({ none: [FX_SONG_ID], several: ['song_b'], drives: true })).detail).toContain('nothing plays in LightAct for these songs.');
  });
  it('a cue trigger that fires no section: a warning, beside the songs with no timeline or alone', () => {
    const f = finding('out-lightact-api-timelines', api({ cues: ['song_b'], drives: true }));
    expect(f.severity).toBe('warning');
    expect(f.title).toBe('1 song has a cue trigger that fires nothing in LightAct');
    expect(f.detail).toBe('The LightAct row is set to API, where a cue trigger fires the one section with its cue number. In the project LightAct has open, no single section fits a cue trigger of Song B.');
    expect(f.subjects?.map((s) => s.id)).toEqual(['song:song_b']);
    expect(f.fix!.help).toContain('▾ CUES');
    const both = finding('out-lightact-api-timelines', api({ none: [FX_SONG_ID], cues: [FX_SONG_ID, 'song_b'], drives: true }));
    expect(both.title).toBe('1 song has no sure LightAct timeline');
    expect(both.detail).toContain('so nothing plays in LightAct for this song. A cue trigger fires the one section with its cue number');
    expect(both.fix!.help).toContain('▾ CUES');
    expect(both.subjects?.map((s) => s.id)).toEqual([`song:${FX_SONG_ID}`, 'song:song_b']);
  });
  it('one kind only: one sentence', () => {
    const f = finding('out-lightact-api-timelines', api({ several: ['song_b'] }));
    expect(f.title).toBe('1 song has no sure LightAct timeline');
    expect(f.detail).toBe('In the project LightAct has open, more than one timeline is named like Song B. What StruKture sends LightAct does not depend on it.');
  });
});

describe('out-lightact-sync-lock', () => {
  type Lock = ShowCtx['integrations']['lightactLock'][number];
  const lock = (over: Partial<Lock> | null, ...overs: DeepPartial<ShowCtx>[]) =>
    show({ integrations: { lightactLock: over ? [{ appId: 'fx_app', name: 'LightAct', phase: 'in', timeline: 'Song One', off: 0.01, ...over }] : [] } }, ...overs);
  it('is not in use without STRUKTURE SYNC LOCK, and has nothing to say while it holds', () => {
    expect(result('out-lightact-sync-lock', lock(null))).toBe('n/a');
    for (const phase of ['in', 'out', 'starting', 'ended', ''] as const) expect(result('out-lightact-sync-lock', lock({ phase }))).toBeNull();
  });
  it('LightAct does not stay in step: how far off, and what it means', () => {
    const f = finding('out-lightact-sync-lock', lock({ phase: 'lost', off: -0.42 }));
    expect(f).toMatchObject({ severity: 'warning', title: 'LightAct does not stay in step with the song', fix: { label: 'OPEN SETTINGS › TRANSPORT', show: { settings: 'transport' } } });
    expect(f.detail).toBe('STRUKTURE SYNC LOCK put "Song One" right three times and it is off again, now 0.42 s behind the song. It is left alone until the next play or jump, so that the picture does not keep jumping.');
  });
  it('its timeline stands while the song plays', () => {
    const f = finding('out-lightact-sync-lock', lock({ phase: 'still', off: null }));
    expect(f.title).toBe('LightAct stands still while the song plays');
    expect(f.detail).toContain('"Song One"');
    expect(f.detail).toContain('PAUSE and PLAY in StruKture start it again');   // a jump alone does not
  });
  it('LightAct says nothing: once, not beside the finding that nothing can go to it', () => {
    expect(finding('out-lightact-sync-lock', lock({ phase: 'silent', off: null })).title).toBe('LightAct does not say where it is');
    expect(result('out-lightact-sync-lock', lock({ phase: 'silent', off: null }, { integrations: { lightactApiBlocked: [{ appId: 'fx_app', name: 'LightAct', why: 'not connected' }] } }))).toBeNull();
  });
});

// ---------- this computer [0.40.0] ----------

type Pause = ShowCtx['machine']['pauses'][number];
/** a pause that ended `ago` ms before the read */
const pause = (ms: number, ago = 5000, over: Partial<Pause> = {}): Pause => ({ at: FX_PERF - ago, ms, playing: true, cause: '', label: '', ...over });
const pauses = (...ps: Pause[]): DeepPartial<ShowCtx> => ({ machine: { pauses: ps, longestMs: Math.max(0, ...ps.map((p) => p.ms)) } });
/** the show streams, StruKture's own transport plays */
const LIVE: DeepPartial<ShowCtx> = { routes: { streaming: true }, transport: { playing: true } };
const STALL_END = ' The music keeps playing. Close programs the show does not need, and leave big edits — a long KEYFRAMES lane, opening a project — for between songs.';
const HOLD = 'While it pauses, routes without their own RATE send nothing: the lights and video that follow them hold, then jump';

describe('sys-ui-stall', () => {
  it('in use in the desktop app while something sends: routes, a TRANSPORT app, the realtime lanes, FOLLOW', () => {
    expect(result('sys-ui-stall', show(pauses(pause(600))))).toBe('n/a');
    expect(result('sys-ui-stall', show({ native: false }, toWall(), pauses(pause(600))))).toBe('n/a');
    expect(result('sys-ui-stall', show(toWall(), pauses(pause(600))))).not.toBe('n/a');
    expect(result('sys-ui-stall', show({ routes: { apps: [fxApp()] } }, pauses(pause(600))))).not.toBe('n/a');
    expect(def('sys-ui-stall')).toMatchObject({ graceMs: 0, holdMs: 0, live: true, reads: ['machine', 'routes', 'timecode', 'settings', 'transport'] });
  });

  it('a quiet minute, or two short pauses: nothing; three, or one of half a second: a warning', () => {
    expect(result('sys-ui-stall', show(toWall()))).toBeNull();
    expect(result('sys-ui-stall', show(toWall(), pauses(pause(300), pause(320))))).toBeNull();
    const three = finding('sys-ui-stall', show(toWall(), pauses(pause(300), pause(320), pause(450))));
    expect([three.severity, three.title, three.reason]).toEqual(['warning', 'StruKture paused while the show was running', 'pauses']);
    expect(three.detail).toBe(`In the last minute StruKture paused 3 times while the show ran — the longest for 450 ms. ${HOLD}.${STALL_END}`);
    expect(three.fix).toMatchObject({ label: 'GUIDE', show: { guide: 'machine-health' } });
    expect(three.also).toBeUndefined();
    const one = finding('sys-ui-stall', show(toWall(), pauses(pause(600))));
    expect(one.detail).toMatch(/^In the last minute StruKture paused once while the show ran — the longest for 600 ms\./);
    expect(finding('sys-ui-stall', show(toWall(), pauses(pause(300), pause(700)))).detail).toMatch(/paused twice/);
  });

  it('a NOT READY needs two pauses of a second or more within 30 s while the transport plays — one is a warning', () => {
    const two = finding('sys-ui-stall', show(toWall(), LIVE, pauses(pause(1200, 4000), pause(1500, 20_000))));
    expect([two.severity, two.title, two.reason]).toEqual(['problem', 'StruKture keeps pausing while the show runs', 'long']);
    expect(finding('sys-ui-stall', show(toWall(), LIVE, pauses(pause(1200)))).severity).toBe('warning');
    // the second one more than 30 s ago: not a pattern
    expect(finding('sys-ui-stall', show(toWall(), LIVE, pauses(pause(1200, 4000), pause(1500, 40_000)))).severity).toBe('warning');
    // ten pauses while playing: a pattern too
    const many = finding('sys-ui-stall', show(toWall(), LIVE, pauses(...Array.from({ length: 10 }, (_, k) => pause(300, 2000 + k * 3000)))));
    expect([many.severity, many.reason]).toEqual(['problem', 'many']);
  });

  it('pauses from an edit or a song loading stay a warning, and the detail names them', () => {
    const f = finding('sys-ui-stall', show(toWall(), LIVE, pauses(pause(1200, 4000, { cause: 'edit', label: 'your edit' }), pause(1500, 9000, { cause: 'load', label: 'loading "Song One"' }), pause(400, 12_000, { cause: 'check', label: 'SHOW CHECK run' }))));
    expect(f.severity).toBe('warning');
    expect(f.detail).toContain(' The music keeps playing. 1 of them while you edited, 1 while loading "Song One" and 1 while SHOW CHECK ran — those alone never make the show NOT READY. Close programs');
  });

  it('streaming from DECK SYNC or the capture alone, with the transport stopped: a warning; after the stop, what happened stays a warning', () => {
    const decks = finding('sys-ui-stall', show(toWall(), { routes: { streaming: true }, transport: { playing: false } }, pauses(pause(1200, 4000, { playing: false }), pause(1500, 9000, { playing: false }))));
    expect(decks.severity).toBe('warning');
    const after = finding('sys-ui-stall', show(toWall(), pauses(pause(1200, 4000), pause(1500, 9000))));
    expect(after.severity).toBe('warning');
  });

  it('a pause of a second or more: WHY (LOG) opens the LOG at the pauses, the guide second', () => {
    const f = finding('sys-ui-stall', show(toWall(), pauses(pause(1300))));
    expect(f.fix).toMatchObject({ label: 'WHY (LOG)', show: { logFilter: 'paused for' } });
    expect(f.also).toMatchObject({ label: 'GUIDE', show: { guide: 'machine-health' } });
  });

  it('destinations with their own RATE skipped sends too; FOLLOW reacts late; StruKture\'s own heavy jobs are named', () => {
    const f = finding('sys-ui-stall', show(toWall(), { ds: { on: true, follow: true }, machine: { heavy: ['importing songs'], rateSkips: [{ dest: 'Wall', hz: 60, skipped: 36, longestMs: 600 }, { dest: 'Floor', hz: 30, skipped: 2, longestMs: 120 }] } }, pauses(pause(300))));
    expect(f.detail).toBe(`In the last minute StruKture paused once while the show ran — the longest for 600 ms. ${HOLD}, and FOLLOW reacts late. Destinations with their own RATE (Wall) skipped 36 sends as well. The music keeps playing. StruKture itself is importing songs right now. Close programs the show does not need, and leave big edits — a long KEYFRAMES lane, opening a project — for between songs.`);
  });

  it('the title carries no number; ACKNOWLEDGE keys stay the same while the pauses change', () => {
    const a = finding('sys-ui-stall', show(toWall(), pauses(pause(600))));
    const b = finding('sys-ui-stall', show(toWall(), pauses(pause(300), pause(310), pause(900))));
    expect(a.title).not.toMatch(/\d/);
    expect(itemKey('sys-ui-stall', a.severity as 'warning', a.subjects ?? [])).toBe(itemKey('sys-ui-stall', b.severity as 'warning', b.subjects ?? []));
  });
});

describe('sys-ui-slow', () => {
  const slow = (slowMs: number, streamedMs = 60_000): DeepPartial<ShowCtx> => ({ machine: { streamedMs, slowMs } });

  it('in use where sys-ui-stall is: the desktop app while something sends', () => {
    expect(result('sys-ui-slow', show(slow(58_000)))).toBe('n/a');
    expect(result('sys-ui-slow', show({ native: false }, toWall(), slow(58_000)))).toBe('n/a');
    expect(result('sys-ui-slow', show(toWall(), slow(58_000)))).not.toBe('n/a');
    expect(def('sys-ui-slow')).toMatchObject({ graceMs: 0, holdMs: 0, live: true, reads: ['machine', 'routes', 'timecode', 'settings'] });
  });

  it('drawing under 10 frames a second for half the time the show ran: a warning, which says the engine is not measured meanwhile [0.40.0]', () => {
    // an overloaded computer: 8 frames a second all minute, no pause, every answer of the engine masked (host samples 0)
    const f = finding('sys-ui-slow', show(toWall(), LIVE, slow(58_000)));
    expect([f.severity, f.title]).toEqual(['warning', 'StruKture draws slowly while the show runs']);
    expect(f.detail).toBe('In the last minute StruKture drew fewer than 10 frames a second for 58.0 s of the 60.0 s the show ran. Routes without their own RATE send once a frame, so the lights and video that follow them step instead of moving smoothly. The engine\'s answer times cannot be measured meanwhile: the window itself holds every answer up. Close programs the show does not need, and leave big edits — a long KEYFRAMES lane, opening a project — for between songs.');
    expect(f.fix).toMatchObject({ label: 'GUIDE', show: { guide: 'machine-health' } });
    expect(result('sys-ui-stall', show(toWall(), LIVE, slow(58_000)))).toBeNull();
    // under half the time, or under 10 s of streaming: nothing
    expect(result('sys-ui-slow', show(toWall(), LIVE, slow(29_000)))).toBeNull();
    expect(result('sys-ui-slow', show(toWall(), LIVE, slow(9_000, 9_000)))).toBeNull();
    // with pauses as well: two findings, each about its own
    const c = show(toWall(), LIVE, slow(40_000), pauses(pause(600)));
    expect(finding('sys-ui-slow', c).detail).toMatch(/^In the last minute StruKture drew fewer than 10 frames a second for 40\.0 s of the 60\.0 s the show ran\./);
    const stall = finding('sys-ui-stall', c);
    expect([stall.title, stall.reason]).toEqual(['StruKture paused while the show was running', 'pauses']);
    expect(stall.detail).not.toContain('fewer than 10 frames');
  });

  it('ACKNOWLEDGE leaves the slow drawing or the pauses for tonight, never both: a pause after an acknowledged slow warning counts [0.40.0]', () => {
    const defs = OUTPUTS_CHECKS.filter((d) => d.id === 'sys-ui-stall' || d.id === 'sys-ui-slow');
    const pass = (acks: Record<string, true>, ...over: DeepPartial<ShowCtx>[]) => evaluateShowChecks(defs, show(toWall(), LIVE, ...over), { mem: new Map(), acks }).items;
    const slowItem = pass({}, slow(58_000));
    expect(slowItem.map((i) => [i.id, i.title, i.state])).toEqual([['sys-ui-slow', 'StruKture draws slowly while the show runs', 'counted']]);
    // the operator leaves the slow drawing for tonight; later StruKture really pauses
    const later = pass({ [slowItem[0].key]: true }, slow(20_000), pauses(pause(700)));
    expect(later.map((i) => [i.id, i.state])).toEqual([['sys-ui-stall', 'counted']]);
    expect(verdictOf(later)).toBe('NEEDS ATTENTION');
    // and the other way: the pauses left for tonight, the slow drawing still counts
    const stallItem = pass({}, pauses(pause(700)));
    const both = pass({ [stallItem[0].key]: true }, slow(58_000), pauses(pause(700)));
    expect(both.map((i) => [i.id, i.state]).sort()).toEqual([['sys-ui-slow', 'counted'], ['sys-ui-stall', 'acknowledged']]);
    expect(verdictOf(both)).toBe('NEEDS ATTENTION');
  });
});

describe('sys-host-slow', () => {
  type Host = ShowCtx['machine']['host'];
  const host = (over: Partial<Host> = {}, streamedMs = 30_000): DeepPartial<ShowCtx> => ({ machine: { streamedMs, host: { samples: 40, medianMs: 8, p95Ms: 30, maxMs: 60, tcSlowShare: 0, ...over } } });
  const SLOW = (max: string, p95: string) => `StruKture's engine — the desktop side that sends every OSC packet and reads the timecode — took up to ${max} to answer in the last minute, and ${p95} or more one time in twenty. OSC leaves late and in bunches meanwhile, and FOLLOW and the timecode readouts lag.`;

  it('in use while something sends, or incoming OSC or AudioSlice listens', () => {
    expect(result('sys-host-slow', show(host({ p95Ms: 200 })))).toBe('n/a');
    expect(result('sys-host-slow', show({ native: false }, toWall(), host({ p95Ms: 200 })))).toBe('n/a');
    expect(result('sys-host-slow', show({ integrations: { oscIn: { on: true } } }, host({ p95Ms: 200 })))).not.toBe('n/a');
    expect(result('sys-host-slow', show({ integrations: { audioSlice: { on: true } } }, host({ p95Ms: 200 })))).not.toBe('n/a');
    expect(def('sys-host-slow')).toMatchObject({ graceMs: 10000, holdMs: 30000, live: true });
  });

  it('quick answers, fewer than 20 of them, or under 10 s of streaming in the minute: nothing', () => {
    expect(result('sys-host-slow', show(toWall(), host()))).toBeNull();
    expect(result('sys-host-slow', show(toWall(), host({ samples: 19, p95Ms: 900, maxMs: 3000 }), LIVE))).toBeNull();
    // SHOW CHECK's own reads while nothing streams are not the show's (X43)
    expect(result('sys-host-slow', show(toWall(), host({ p95Ms: 900, maxMs: 3000 }, 9_000), LIVE))).toBeNull();
  });

  it('one answer in twenty at 150 ms or more, or one of a second: a warning', () => {
    const f = finding('sys-host-slow', show(toWall(), host({ p95Ms: 180, maxMs: 310 })));
    expect([f.severity, f.title, f.reason]).toEqual(['warning', 'StruKture\'s engine is answering late', 'slow']);
    expect(f.detail).toBe(`${SLOW('310 ms', '180 ms')} Close programs the show does not need.`);
    expect(f.fix).toMatchObject({ label: 'GUIDE', show: { guide: 'machine-health' } });
    expect(finding('sys-host-slow', show(toWall(), host({ maxMs: 1000 }))).severity).toBe('warning');
  });

  it('400 ms one time in twenty, or 2 s once, while the show streams: a problem; after the stop a warning', () => {
    const bad = finding('sys-host-slow', show(toWall(), LIVE, host({ p95Ms: 450, maxMs: 1200 })));
    expect([bad.severity, bad.title, bad.reason]).toEqual(['problem', 'StruKture\'s engine is answering late while the show runs', 'bad']);
    expect(finding('sys-host-slow', show(toWall(), LIVE, host({ maxMs: 2100 }))).severity).toBe('problem');
    expect(finding('sys-host-slow', show(toWall(), host({ p95Ms: 450, maxMs: 1200 }))).severity).toBe('warning');
  });

  it('the share of timecode answers too slow for timecode out\'s drift correction, and StruKture\'s heavy jobs', () => {
    const f = finding('sys-host-slow', show(toWall(), host({ p95Ms: 180, maxMs: 310, tcSlowShare: 0.12 }), { machine: { heavy: ['transcribing lyrics'] } }));
    expect(f.detail).toBe(`${SLOW('310 ms', '180 ms')} 12 % of its timecode answers took longer than 60 ms, which timecode out's drift correction needs (the TIMECODE panel's IN SYNC dot shows it). StruKture itself is transcribing lyrics right now. Close programs the show does not need.`);
    expect(finding('sys-host-slow', show(toWall(), host({ p95Ms: 180, tcSlowShare: 0.04 }))).detail).not.toContain('timecode answers');
  });

  it('incoming OSC dropped: a warning of its own, OPEN OSC COMMANDS on INCOMING', () => {
    const f = finding('sys-host-slow', show({ integrations: { oscIn: { on: true } }, machine: { oscInDropped: 12 } }));
    expect([f.severity, f.title, f.reason]).toEqual(['warning', 'Incoming OSC was dropped', 'dropped']);
    expect(f.detail).toBe('StruKture\'s engine dropped 12 incoming OSC messages — more arrived at once than it could pass on, so OSC COMMANDS › INCOMING may have missed commands. A sender that floods StruKture causes it — OSC COMMANDS › INCOMING lists what arrives.');
    expect(f.fix).toMatchObject({ label: 'OPEN OSC COMMANDS', act: 'osc-incoming-view' });
    expect(f.also).toMatchObject({ label: 'GUIDE' });
    // AudioSlice alone: its lanes missed values, and the guide
    const as = finding('sys-host-slow', show({ integrations: { audioSlice: { on: true } }, machine: { oscInDropped: 1 } }));
    expect(as.detail).toMatch(/^StruKture's engine dropped 1 incoming OSC message — more arrived at once than it could pass on, so AudioSlice lanes missed values\. /);
    expect(as.fix).toMatchObject({ label: 'GUIDE' });
    // both
    expect(finding('sys-host-slow', show({ integrations: { oscIn: { on: true }, audioSlice: { on: true } }, machine: { oscInDropped: 3 } })).detail).toContain(', so OSC COMMANDS › INCOMING may have missed commands and AudioSlice lanes missed values.');
    // nothing listens: the drops are nobody's
    expect(result('sys-host-slow', show(toWall(), { machine: { oscInDropped: 5 } }))).toBeNull();
  });

  it('slow and dropping: one finding that says both', () => {
    const f = finding('sys-host-slow', show(toWall(), { integrations: { oscIn: { on: true } } }, host({ p95Ms: 180, maxMs: 310 }), { machine: { oscInDropped: 2 } }));
    expect(f.reason).toBe('slow+dropped');
    expect(f.detail).toBe(`${SLOW('310 ms', '180 ms')} It also dropped 2 incoming OSC messages — more arrived at once than it could pass on, so OSC COMMANDS › INCOMING may have missed commands. Close programs the show does not need.`);
    expect(f.fix).toMatchObject({ act: 'osc-incoming-view' });
  });

  it('the title carries no number; ACKNOWLEDGE keys stay the same while the times move', () => {
    const a = finding('sys-host-slow', show(toWall(), host({ p95Ms: 180 })));
    const b = finding('sys-host-slow', show(toWall(), host({ p95Ms: 260, maxMs: 900 })));
    expect(a.title).not.toMatch(/\d/);
    expect(itemKey('sys-host-slow', 'warning', a.subjects ?? [])).toBe(itemKey('sys-host-slow', 'warning', b.subjects ?? []));
  });
});

describe('the machine checks in OUTPUTS', () => {
  it('never show the NATIVE_SENTINEL, and minimised they are NOT CHECKED', () => {
    const c = show(nativeSentinels(), toWall(), LIVE, pauses(pause(1200, 4000), pause(1500, 9000)), host2(), { machine: { slowMs: 25_000 } });
    for (const id of ['sys-ui-stall', 'sys-ui-slow', 'sys-host-slow']) {
      const r = result(id, c);
      expect(r).not.toBeNull();
      expect(JSON.stringify(r)).not.toContain(NATIVE_SENTINEL);
    }
    const ev = evaluateShowChecks(OUTPUTS_CHECKS.filter((d) => d.id.startsWith('sys-')), show(toWall(), { hidden: true }, pauses(pause(1200))), { mem: new Map(), acks: {} });
    expect(ev.notChecked.map((n) => [n.id, n.why])).toEqual([
      ['sys-ui-stall', 'the window is minimised — live readings pause while it is'],
      ['sys-ui-slow', 'the window is minimised — live readings pause while it is'],
      ['sys-host-slow', 'the window is minimised — live readings pause while it is'],
    ]);
  });
});

function host2(): DeepPartial<ShowCtx> {
  return { machine: { streamedMs: 30_000, host: { samples: 40, medianMs: 8, p95Ms: 450, maxMs: 2500, tcSlowShare: 0.2 }, oscInDropped: 3 }, integrations: { oscIn: { on: true } } };
}
