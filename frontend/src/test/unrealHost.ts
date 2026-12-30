/**
 * A pretend native host for the UNREAL BRIDGE page tests [0.41.0]: window.__JUCE__ answering the 16 unrealBridge*
 * functions of the page ↔ native contract (docs/UNREAL_BRIDGE_PROTOCOL.md, Appendix C.2) the way UnrealBridgeServer does —
 * a status shaped as scripts/tests/unreal_bridge_status.json, requests with the host's ids (`u` + a counter), stored
 * answers to take, an event ring with seq numbers. Tests drive what Unreal "says" with its helpers.
 * installBlenderHost [0.72.0]: the same host's blenderBridge* functions, beside an Unreal one when that is installed,
 * and what Blender asks StruKture to do.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { UnrealBridgeStatus, UnrealInterface, UnrealRequestState } from '@/engine/unrealProtocol';
import { BLENDER, UNREAL, type BridgeProduct } from '@/engine/bridgeProduct';

/** The protocol's test token (spec 2.4). */
export const TEST_TOKEN = 'TEST-2345-6789-ABCD-EFGH';

/** scripts/tests/unreal_bridge_status.json — the golden status with every key. */
export function goldenStatus(): UnrealBridgeStatus {
  return JSON.parse(readFileSync(resolve(process.cwd(), '..', 'scripts/tests/unreal_bridge_status.json'), 'utf8')) as UnrealBridgeStatus;
}

const clone = <T,>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

export interface FakeUnrealHost {
  status: UnrealBridgeStatus;
  /** every call, in order */
  calls: [string, unknown[]][];
  /** request bodies as the page sent them */
  sent: { id: string; type: string; body: Record<string, unknown> }[];
  takes: Record<string, Record<string, { data: unknown; origin: string; fake: boolean }>>;
  interfaces: UnrealInterface[];
  offers: unknown[];
  lockoutsCleared: number;
  /** a start fails with this code and LOG line (the adapter not up, the port held) until set back to null */
  failStart: { code: UnrealBridgeStatus['errorCode']; text: string } | null;
  /** the adapter asked for is found by its name at this address (DHCP, APIPA): the host listens there and says so */
  rebindTo: string | null;
  /** the native function names an older host lacks */
  calledNames(): string[];
  event(level: 'info' | 'warn' | 'error', text: string): void;
  /** the request's state as Unreal's answer leaves it */
  settle(id: string, state: UnrealRequestState['state'], patch?: Partial<UnrealRequestState>): void;
  /** Unreal answers a RE-READ (or sends its level unasked: id null) */
  inspect(id: string | null, data: Record<string, unknown>, o?: { fake?: boolean }): void;
  bindings(data: Record<string, unknown>, o?: { fake?: boolean }): void;
  bakeReport(id: string | null, data: Record<string, unknown>, o?: { fake?: boolean }): void;
  /** Unreal's ack of an openAsset or a bakeCancel, in time or after the deadline; an ok one of a bakeCancel ends the bake
   *  it names as cancelled, as the host does */
  ack(id: string, ok: boolean, error?: string): void;
  /** Blender asks StruKture to do something (docs/BLENDER_BRIDGE_PROTOCOL.md): handed out once, its key returned */
  ask(what: string, body?: Record<string, unknown>): string;
  answers: Record<string, { ok: boolean; [k: string]: unknown }>;
}

export const installBlenderHost = (o: { running?: boolean; primary?: boolean } = {}): FakeUnrealHost => installUnrealHost({ ...o, product: BLENDER });

/**
 * Install the host. `running` starts it listening on 192.168.1.5 with STAGE-PC driving the panel (`primary: false`
 * leaves it waiting); `older` installs a host without the bridge.
 */
export function installUnrealHost(o: { running?: boolean; primary?: boolean; older?: boolean; product?: BridgeProduct } = {}): FakeUnrealHost {
  const P = o.product ?? UNREAL;
  if (o.older) {
    window.__JUCE__ = { backend: { emitEvent: () => undefined, addEventListener: () => undefined } };
    return null as unknown as FakeUnrealHost;
  }
  const g = goldenStatus();
  const primary = clone(g.primary!);
  if (P === BLENDER) {
    Object.assign(g, { port: P.port, interface: '127.0.0.1', interfaceName: 'this computer', interfaceCategory: '', listening: [`127.0.0.1:${P.port}`], addresses: ['127.0.0.1'] });
    g.beacon.port = P.beaconPort;
    Object.assign(primary, { host: 'EDIT-PC', address: '127.0.0.1', project: 'paper_moons.blend', level: 'Stage', engine: '5.2.1', plugin: '0.1.0' });
  }
  const status: UnrealBridgeStatus = {
    ...g, token: TEST_TOKEN, tokenId: '260fd394', running: !!o.running, live: false, liveCause: 'startup', lastExit: 'clean',
    listening: o.running ? g.listening : [], addresses: o.running ? g.addresses : [], session: o.running ? 'sess1' : '',
    primary: o.running && o.primary !== false ? primary : null, watchers: [], lastRefused: null, requests: [], revs: { inspect: 0, bindings: 0, bake: 0 },
    summaries: { inspect: null, bindings: null, bake: null }, events: [], eventSeq: 0, eventsDropped: 0, audio: { offered: [], transfer: null },
  };
  let ring: { seq: number; level: 'info' | 'warn' | 'error'; text: string }[] = [];
  let next = 0, sessions = o.running ? 1 : 0;
  let asks: { key: string; what: string; body: Record<string, unknown> }[] = [];
  const h: FakeUnrealHost = {
    status, calls: [], sent: [], takes: { inspect: {}, bindings: {}, bake: {} }, interfaces: [], offers: [], lockoutsCleared: 0, failStart: null, rebindTo: null, answers: {},
    ask(what, body = {}) {
      const key = `c1/a${++next}`;
      asks.push({ key, what, body: { type: 'ask', id: key.slice(3), what, ...body } });
      status.revs.ask = (status.revs.ask ?? 0) + 1;
      return key;
    },
    calledNames: () => h.calls.map((c) => c[0]),
    event(level, text) { status.eventSeq += 1; ring.push({ seq: status.eventSeq, level, text }); if (ring.length > 1000) ring = ring.slice(-1000); },
    settle(id, state, patch = {}) {
      const r = status.requests.find((x) => x.id === id);
      if (r) Object.assign(r, { state, rev: r.rev + 1 }, patch);
    },
    inspect(id, data, x = {}) {
      const key = id ?? `unreal${++next}`;
      h.takes.inspect[key] = h.takes.inspect.latest = { data: { ...data, id }, origin: id ? 'request' : 'unreal', fake: !!x.fake };
      status.revs.inspect += 1;
      status.summaries.inspect = { id, origin: id ? 'request' : 'unreal', fake: !!x.fake, ok: data.ok !== false, actors: Array.isArray(data.actors) ? data.actors.length : 0, properties: 0, truncated: false, bytes: 100, agoSec: 0 };
      if (id) h.settle(id, 'done');
    },
    bindings(data, x = {}) {
      h.takes.bindings.latest = { data, origin: 'unreal', fake: !!x.fake };
      status.revs.bindings += 1;
      status.summaries.bindings = { rev: Number(data.rev ?? 0), fake: !!x.fake, rows: 0, ok: 0, noActor: 0, problem: 0, noKeys: 0, unbound: 0, lanesVersion: String(data.lanesVersion ?? ''), song: String(data.song ?? ''), agoSec: 0.5 };
    },
    bakeReport(id, data, x = {}) {
      const key = id ?? `unreal${++next}`;
      h.takes.bake[key] = h.takes.bake.latest = { data: { ...data, id }, origin: id ? 'request' : 'unreal', fake: !!x.fake };
      status.revs.bake += 1;
      status.summaries.bake = { id: key, origin: id ? 'request' : 'unreal', fake: !!x.fake, ok: data.ok === true, code: String(data.code ?? ''), assetPath: String(data.assetPath ?? ''), worstError: null, notes: 0, lanesVersion: String(data.lanesVersion ?? ''), moods: String(data.moods ?? ''), audioIncluded: false, agoSec: 0 };
      if (id) h.settle(id, 'done', { progress: 1 });
    },
    ack(id, ok, error = '') {
      const r = status.requests.find((x) => x.id === id);
      // an ack after the host's deadline still counts (the host writes that it came late) [0.41.0]
      if (!r || (r.state !== 'sent' && r.state !== 'progress' && !(r.state === 'failed' && r.code === 'timeout'))) return;
      if (!ok) { h.settle(id, 'failed', { code: 'refused', error }); return; }
      h.settle(id, 'done', { code: '', error: '' });
      const bake = r.type === 'bakeCancel' ? String(h.sent.find((s) => s.id === id)?.body.bake ?? '') : '';
      const b = status.requests.find((x) => x.id === bake && x.type === 'bakeRequest' && (x.state === 'sent' || x.state === 'progress'));
      if (b) h.settle(b.id, 'failed', { code: 'cancelled', error: 'cancelled' });
    },
  };
  const snapshot = (since = 0): UnrealBridgeStatus => ({ ...clone(status), events: ring.filter((e) => e.seq > since).slice(0, 200) });
  // the other product's host, when a test installed it first: each answers its own functions
  const beside = window.__JUCE__?.backend.invoke as ((name: string, args: unknown[]) => unknown) | undefined;
  const handle = (called: string, args: unknown[]): unknown => {
    if (!called.startsWith(P.native) && beside) return beside(called, args);
    h.calls.push([called, args]);
    const name = called.startsWith(P.native) ? `unrealBridge${called.slice(P.native.length)}` : called;
    switch (name) {
      case 'unrealBridgeTakeAsks': { const out = asks; asks = []; return clone(out); }
      case 'unrealBridgeAnswer': h.answers[String(args[0])] = clone(args[1] as { ok: boolean }); return true;
      case 'unrealBridgeStatus': return snapshot(Number(args[0]) || 0);
      case 'unrealBridgeStart': {
        const cfg = (args[0] ?? {}) as Record<string, unknown>;
        if (!cfg.interface) { status.running = false; status.errorCode = 'no-interface'; status.error = 'no network is chosen'; h.event('error', 'UNREAL BRIDGE could not start — no network is chosen. Pick the show network in Settings › UNREAL BRIDGE › Network.'); return snapshot(); }
        if (h.failStart) {
          Object.assign(status, { running: false, primary: null, watchers: [], listening: [], addresses: [], session: '', errorCode: h.failStart.code, error: h.failStart.text });
          h.event('error', h.failStart.text);
          return snapshot();
        }
        const rebound = h.rebindTo && cfg.interface !== 'all' && cfg.interface !== '127.0.0.1' && cfg.interface !== h.rebindTo ? h.rebindTo : null;
        const at = rebound ?? cfg.interface;
        const same = status.running && status.port === cfg.port && status.interface === cfg.interface;
        if (rebound) h.event('info', `UNREAL BRIDGE — ${String(cfg.interfaceName)} now has ${rebound} (it had ${String(cfg.interface)}) — listening there; StruKture Link may need the new address`);
        Object.assign(status, { running: true, port: cfg.port, interface: at, interfaceName: cfg.interfaceName, error: '', errorCode: '', allowRouted: !!cfg.allowRouted, live: !!cfg.live, liveCause: String(cfg.cause ?? 'startup') });
        status.beacon.on = cfg.beacon !== false;
        status.beacon.running = cfg.beacon !== false;
        if (!same) {
          sessions += 1;
          status.session = `sess${sessions}`;
          status.listening = [`${String(cfg.interface)}:${String(cfg.port)}`];
          status.addresses = cfg.interface === '127.0.0.1' || cfg.interface === 'all' ? ['192.168.1.5'] : [String(cfg.interface)];
          h.event('info', `UNREAL BRIDGE on — listening on ${String(cfg.interfaceName)} ${String(cfg.interface)} and this computer, port ${String(cfg.port)}`);
        }
        return snapshot();
      }
      case 'unrealBridgeStop': {
        const told = status.primary ? 1 : 0;
        Object.assign(status, { running: false, primary: null, watchers: [], listening: [], addresses: [], session: '' });
        for (const r of status.requests) if (r.state === 'sent' || r.state === 'progress') Object.assign(r, { state: 'failed', code: 'stopped' });
        h.event('info', told ? `UNREAL BRIDGE off — ${told} Unreal was told and let go` : 'UNREAL BRIDGE off');
        return snapshot();
      }
      case 'unrealBridgeSetLive': status.live = !!args[0]; status.liveCause = String(args[1]) as UnrealBridgeStatus['liveCause']; return true;
      case 'unrealBridgeOfferAudio': h.offers = (args[0] as unknown[]) ?? []; return true;
      case 'unrealBridgeRequest': {
        const [type, body] = args as [string, Record<string, unknown>];
        if (!status.primary) return { ok: false, code: P.noneCode, error: `no ${P.app} drives the ${P.bridge} panel — connect StruKture Link first` };
        if (type === 'bakeRequest' && status.requests.some((r) => r.type === 'bakeRequest' && (r.state === 'sent' || r.state === 'progress'))) return { ok: false, code: 'busy', error: 'a BAKE is already running' };
        const id = `u${++next}`;
        status.requests.push({ id, type: type as UnrealRequestState['type'], state: 'sent', code: '', error: '', progress: 0, stage: '', agoSec: 0, rev: 1 });
        h.sent.push({ id, type, body: clone(body) });
        return { ok: true, id };
      }
      case 'unrealBridgeTake': {
        const [kind, id] = args as [string, string];
        const t = h.takes[kind]?.[id] ?? (id === 'latest' ? undefined : undefined);
        if (!t) return { ok: false, error: 'nothing to take' };
        return { ok: true, kind, id: id === 'latest' ? String((t.data as { id?: unknown }).id ?? 'latest') : id, origin: t.origin, fake: t.fake, data: clone(t.data) };
      }
      case 'unrealBridgeNewToken':
        status.token = 'NEWT-0KEN-2345-6789-ABCD';
        h.event('warn', 'UNREAL BRIDGE — new token: every Unreal must pair again with it (0 were closed)');
        return snapshot();
      case 'unrealBridgeSetToken': {
        const t = String(args[0] ?? '').toUpperCase().replace(/[- _]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1');
        if (!/^[0-9A-HJKMNP-TV-Z]{20}$/.test(t)) return { ok: false, error: 'not a bridge token' };
        status.token = (t.match(/.{4}/g) ?? []).join('-');
        h.event('warn', 'UNREAL BRIDGE — the token was set by hand: every Unreal must pair again with it (0 were closed)');
        return snapshot();
      }
      case 'unrealBridgeInterfaces': return clone(h.interfaces);
      case 'unrealBridgeClock': return { monoSec: 1 };
      case 'unrealBridgeClearLockouts': h.lockoutsCleared += 1; return true;
      case 'unrealBridgeSetLanes': case 'unrealBridgeSetMoods': return { ok: true, bytes: 10 };
      default: return name.startsWith('unrealBridge') ? true : {};
    }
  };
  window.__JUCE__ = { backend: { emitEvent: () => undefined, addEventListener: () => undefined, invoke: (name: string, args: unknown[]) => handle(name, args) } };
  return h;
}

export function removeUnrealHost(): void {
  delete window.__JUCE__;
}
